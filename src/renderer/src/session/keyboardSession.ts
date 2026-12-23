/**
 * 1台のキーボードとの接続1回分。
 *
 *   open → 読み込み → (ロックなら)アンロック → matrixポーリング
 *                                                  ‖ 止めずに並べて読む
 *                                              reload(変わっていたらポーリングを入れ替える)
 *                                              watchKeymap(速い接続で、Vialでの編集を見張る)
 *
 * matrixポーリングは2通り。デスクトップ版(Transport.startPollingがある)ではRustが読み続け、
 * 押下が変わったときだけ知らせてくる(runNativePolling)。ブラウザとモックでは、ここで1往復ずつ
 * 読み続ける(runPolling)。
 *
 * Reactから切り離してあるのは、非同期の後始末を確実にするため。フックの中でsetIntervalと
 * refを組み合わせると、次のことが起きやすい。
 *
 *   - 切断・再接続の直後に、古い接続の応答が遅れて届き、新しい画面に書き込む
 *   - アンロックの応答が重なり、ポーリングが二重に始まる
 *   - 接続を連打すると、片方の接続が閉じられずに残る
 *
 * ここでは次の2つで防ぐ。
 *
 *   1. 接続ごとに別のインスタンスを作り、破棄したら以後の通知を一切出さない
 *   2. ループはsetIntervalではなくawaitで回し、世代番号(generation)で止める。
 *      世代を進めると、古いループは次の確認で抜ける。応答待ちの途中でも、
 *      戻ってきた時点で自分が古いと分かるので、状態を書き換えない。
 */

import type { ReportLevel } from '../../../shared/ipc'
import { emptyMatrix, LayerEngine, type LayerSnapshot } from '../engine/layerState'
import { type PollEvent, type PollHandle, type Transport, TransportError } from '../hid/transport'
import {
  type DefinitionCache,
  decodeMatrixState,
  getMatrixState,
  getUnlockStatus,
  type KeyboardSnapshot,
  type KeymapCache,
  keymapChunkCount,
  keymapChunkMatches,
  keymapUnchanged,
  type LoadProgress,
  loadCachedKeyboard,
  loadKeyboard,
  matrixPollSpec,
  nextUnlockAction,
  reloadKeymap,
  toCachedKeymap,
  unlockPoll,
  unlockStart
} from '../hid/vial'
import { buildGeometry, type KeyboardGeometry } from '../layout/geometry'
import { messages } from '../messages'
import { ClockBridge } from './clockBridge'
import { LatencyStats } from './latencyStats'
import { FAST_LINK_LEAVE_MS, PollInterval } from './pollInterval'
import { matrixKey, RoundTripStats, SLOW_LINK_MS } from './roundTripStats'

// 定義はpollInterval.tsにある(あちらからこのファイルを読むと循環するため)
export { MATRIX_POLL_MS } from './pollInterval'
/** アンロックのポーリング間隔。vial-guiと同じ。 */
export const UNLOCK_POLL_MS = 200
/**
 * 応答が返らないまま、これだけ続いたら切れたと見なす(ms)。
 *
 * 短くすると、Bluetoothの一瞬の途切れや、OS・ファームの省電力で詰まったときに切断される
 * (切断 → 再接続 → キーマップの丸ごと読み直し、になる)。ブラウザでは、ウィンドウのドラッグ中に
 * 応答が画面に届かなくなることもある。
 *
 * 回数ではなく時間で数えるのは、往復が遅いほど1回の失敗に時間がかかるため
 * (USBは600ms/回、BTではもっと)。待っているあいだは最後の表示のまま読み続ける。
 *
 * 長く待てるのは、**タイムアウト以外の失敗は待たずに切る**から(isTimeout)。ケーブルが抜けた・
 * デバイスが消えたときは書き込みそのものが失敗し、タイムアウトを待たずにすぐ返る。
 */
export const STALL_LIMIT_MS = 15_000
/** 読み取りに失敗したあと、次を投げるまでの待ち。詰まっている相手に間を置く。 */
export const POLL_RETRY_MS = 100
/** 往復時間を画面に知らせる間隔(ms)。 */
export const ROUND_TRIP_PUBLISH_MS = 2000
/** 押下を読む往復の時間をログに残す間隔(ms)。遅い接続のときだけ残す。 */
export const ROUND_TRIP_LOG_MS = 60_000
/**
 * 遅い接続で、接続直後の裏の確認(キーマップの読み直し)の要求1つにつき、先に押下を何回読むか。
 * 要求は1本の列に並ぶので、間引かないと押下の読み取りと交互になり、BTでは1分ほど押下を約1秒に
 * 1回しか読めない。3回にすると、押下は0.6秒ほどに1回読め、確認は2分ほどで終わる。
 */
export const BACKGROUND_PACE_READS = 3
/** 押下を読むのを待つ上限(ms)。ポーリングが止まっていても、裏の確認が止まったままにならないように。 */
const BACKGROUND_PACE_TIMEOUT_MS = 2000

/**
 * 編集の見張りで、キーマップの1かけらを読む間隔(ms)。Cornixは40かけらなので1周は約4秒で、Vialから
 * 目を移すまでに間に合う。これより縮めても得は無く、遅れのログ(読む間隔の95%点)に見張りの分が載る。
 */
export const WATCH_INTERVAL_MS = 100
/**
 * 見た目が最後に変わってから、見張りを始めるまでの時間(ms)。打鍵の合間に挟まないため
 * (続けて打つ人の間隔は1秒より短い)。
 */
export const WATCH_IDLE_MS = 1000
/** 見張りの要求が失敗した・違いを反映できなかったあと、次に読むまでの待ち(ms)。 */
export const WATCH_RETRY_MS = 2000

/**
 * タイムアウト(相手が詰まっているだけかもしれない)か、それ以外の失敗か。
 *
 * WebHidTransportとNativeTransportはタイムアウトだけをTransportErrorにし、書き込みそのものの失敗
 * (デバイスが消えた・開けていない)はほかの例外を投げる(hid/transport.ts・nativeTransport.ts)。
 */
function isTimeout(error: unknown): boolean {
  return error instanceof TransportError
}

export type SessionStatus = 'connecting' | 'loading' | 'unlocking' | 'ready' | 'error'

export interface UnlockState {
  /** 押し続けるべき物理キー。 */
  keys: Array<{ row: number; col: number }>
  /** 0に向かって減る。 */
  counter: number
  /**
   * 進み具合のバーの最大値。これまでに見たカウンタの最大値で、0ならまだポーリングしていない。
   * 始まりの値はファームで違う(vial-qmkは50、RMKはアンロックキーの数。docs/BLUETOOTH.md §2.5)ので、
   * 決め打ちせずに見た値から取る(vial-guiのunlocker.pyと同じ)
   */
  max: number
}

export interface SessionState {
  status: SessionStatus
  error: string | null
  deviceLabel: string
  snapshot: KeyboardSnapshot | null
  geometry: KeyboardGeometry | null
  engine: LayerEngine | null
  layers: LayerSnapshot | null
  unlock: UnlockState | null
  /** キーマップを読み直している最中か。 */
  reloading: boolean
  /**
   * 応答が途切れているが、まだ切れたとは見なしていない(省電力で一瞬詰まることがある)。
   * 画面は最後の状態のままにして、状態の丸だけで知らせる。
   */
  stalled: boolean
  /**
   * 往復時間(ms、整数)。押下を読んでいるあいだだけ、ROUND_TRIP_PUBLISH_MSに1回まで更新する
   * (読むたびに変わるのを画面に渡して描き直さないため)。測らないトランスポートではnull。
   */
  roundTripMs: number | null
  /** 最初の読み込みの進み具合。読み込み中だけ入る。 */
  loading: LoadProgress | null
  /**
   * layersを作った応答を受けた時刻(長押しのタイマーで変わったときは、判定した時刻)。セッションの時計
   * (既定はperformance.now)。画面に出るまでの時間を測るのに使う(lib/paintTiming.ts)。まだ無ければnull。
   */
  layersAt: number | null
  /** 見張りがキーボード側の編集に気付いて反映した時刻(セッションの時計)。まだ無ければnull。 */
  editedAt: number | null
}

export interface SessionOptions {
  /** 画面の側で読み続けるときの、ふだんの間隔(ms)。往復が速い接続では縮める(pollInterval.ts)。 */
  matrixPollMs?: number
  unlockPollMs?: number
  /** 時計。テストで差し替える。 */
  now?: () => number
  /** 待ち。テストで差し替える。 */
  sleep?: (ms: number) => Promise<void>
  /** キーボード定義のキャッシュ。無ければ接続するたびに読む。 */
  definitionCache?: DefinitionCache
  /** キーマップのキャッシュ。定義のキャッシュと両方あるときだけ、接続した直後の表示に使う。 */
  keymapCache?: KeymapCache
  /** 長押しと見なすまでの時間(ms、LTの既定)。無ければエンジンの既定(200ms)。 */
  tappingTerm?: number
  /**
   * ログに残す。遅い接続(Bluetooth)では、押下を読む往復の時間を1分ごとに残す(roundTripStats.ts)。
   * どの接続でも、押下が変わった窓の遅れを残す(latencyStats.ts)。
   * 無ければ残さない(モック)。
   */
  log?: (level: ReportLevel, message: string) => void
}

export interface ReloadOptions {
  /**
   * 定義もキャッシュを使わずに読み直す。手動の再読み込みで使う。
   * ファームを焼き直して、定義のバイト数が変わらないまま中身だけ変わったときの逃げ道。
   */
  full?: boolean
}

export type SessionListener = (state: SessionState) => void

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 押下・表示レイヤー・モディファイアだけを見た指紋。これが同じなら画面は変わらない。
 * モディファイアも入れるのは、MT(Shift)が時間だけで長押し確定したときに、押下の並びは
 * 変わらないままShiftの強調だけが変わるため。
 */
export function signatureOf(layers: LayerSnapshot): string {
  const held: string[] = []
  for (const [id, key] of layers.held) held.push(`${id}:${key.holdActive ? 1 : 0}`)
  held.sort()
  return `${layers.displayLayer}|${layers.activeLayers.join(',')}|${layers.mods}|${held.join(' ')}`
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class KeyboardSession {
  private current: SessionState
  private readonly listeners = new Set<SessionListener>()
  private disposed = false
  private started = false
  /** 動いているループの世代。進めると古いループは次の確認で抜ける。 */
  private generation = 0
  /** 前回通知した画面の指紋。読むたびの無駄な再描画を避ける。 */
  private lastSignature = ''

  /** 押下を読む間隔。ループを入れ替えても、速いかどうかと戻した時刻を引き継ぐ。 */
  private readonly pollInterval: PollInterval
  /** 遅れの集計。接続ごとに窓を数えるので、ループを入れ替えても引き継ぐ。 */
  private readonly latency = new LatencyStats()
  private readonly unlockPollMs: number
  private readonly log: SessionOptions['log']
  /** 次に長押しが確定する時刻に掛けたタイマー(scheduleDecision)。 */
  private decisionTimer: ReturnType<typeof setTimeout> | null = null
  /** 押下を読んだ回数。裏の確認を間引くのに使う(pacedTransport)。 */
  private matrixReads = 0
  /** 押下を読んだら起こす、待っている裏の確認。 */
  private readWaiters: Array<() => void> = []
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly definitionCache: DefinitionCache | undefined
  private readonly keymapCache: KeymapCache | undefined
  /** キャッシュで始めたときに、裏で確認するキーマップ。ポーリングに入ったら消える。 */
  private pendingVerify: KeyboardSnapshot | null = null
  /** Rustが読み続けているもの(デスクトップ版)。止めるとき・差し替えるときに使う。 */
  private nativePoll: PollHandle | null = null
  private tappingTerm: number | undefined

  constructor(
    private readonly transport: Transport,
    options: SessionOptions = {}
  ) {
    this.log = options.log
    this.pollInterval = new PollInterval({ normalMs: options.matrixPollMs })
    this.unlockPollMs = options.unlockPollMs ?? UNLOCK_POLL_MS
    this.now = options.now ?? (() => performance.now())
    this.sleep = options.sleep ?? defaultSleep
    this.definitionCache = options.definitionCache
    this.keymapCache = options.keymapCache
    this.tappingTerm = options.tappingTerm
    this.current = {
      status: 'connecting',
      error: null,
      deviceLabel: transport.label,
      snapshot: null,
      geometry: null,
      engine: null,
      layers: null,
      unlock: null,
      reloading: false,
      stalled: false,
      roundTripMs: null,
      loading: null,
      layersAt: null,
      editedAt: null
    }
  }

  get state(): SessionState {
    return this.current
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  /** 状態の変化を受け取る。登録した時点の状態もすぐに1回渡す。 */
  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener)
    listener(this.current)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 開いて読み込み、アンロックかポーリングへ進む。読み込みが終わった時点でresolveする。 */
  async start(): Promise<void> {
    if (this.started) throw new Error('KeyboardSession.start()は1回しか呼べない')
    this.started = true
    const gen = ++this.generation
    try {
      await this.transport.open()
      if (!this.alive(gen)) return
      this.update({ status: 'loading' })

      // キャッシュが使えるなら、3往復で図を出してしまう。全部読むのは70〜95往復で、
      // USBでも数秒、Bluetoothでは30秒ほど画面に何も出ない。読み直しは裏でやる
      const cached = await loadCachedKeyboard(this.transport, {
        definitionCache: this.definitionCache,
        keymapCache: this.keymapCache
      })
      if (!this.alive(gen)) return

      const snapshot =
        cached ??
        (await loadKeyboard(this.transport, {
          definitionCache: this.definitionCache,
          onProgress: (loading) => {
            if (this.alive(gen)) this.update({ loading })
          }
        }))
      if (!this.alive(gen)) return
      this.update({ loading: null })
      this.pendingVerify = cached
      const engine = this.install(snapshot, false)

      if (!snapshot.matrixTestSupported) {
        this.update({
          status: 'error',
          error: messages.connection.noMatrix
        })
        return
      }

      const lock = await getUnlockStatus(this.transport)
      if (!this.alive(gen)) return
      if (lock.unlocked) {
        void this.runPolling(gen, snapshot, engine)
      } else {
        this.update({
          unlock: { keys: lock.keys, counter: 0, max: 0 }
        })
        void this.runUnlock(gen, snapshot, engine)
      }
    } catch (error) {
      if (this.alive(gen)) this.fail(error)
    }
  }

  /**
   * キーマップを読み直す。Vialで編集したあとに呼ぶ(USBでは見張り(watchKeymap)が先に気付く)。
   *
   * **ポーリングは止めない。**裏の確認(verifyCached)と同じく、要求は1本のキューに並ぶので、
   * 読んでいるあいだはmatrixの間隔が延びるだけで、押下の表示は生きたままになる。
   * 止めてしまうと、BT(1往復 約470ms)では読み直しの68往復に30秒ほどかかり、
   * そのあいだ押下が出なくなる。
   *
   * 定義(物理配置)は読み直さない。ファームを焼き直さない限り変わらないため。
   * 中身が変わっていなければ、エンジンも画面もそのまま使う。変わっていれば新しいキーマップで
   * エンジンを作り直してポーリングを入れ替え、TGの固定や押しているキーは前のエンジンから
   * 引き継ぐ(キーボード側は覚えたままなので、捨てると表示がずれる)。
   * ポーリング中でなければ何もしない(アンロック中はVIAコマンドが通らない)。
   *
   * fullのときは定義もキャッシュを使わずに読み直し、変わっていれば物理配置も組み直す。
   */
  async reload({ full = false }: ReloadOptions = {}): Promise<void> {
    const previous = this.current.snapshot
    if (this.disposed || !previous) return
    if (this.current.status !== 'ready' || this.current.reloading) return

    // 動いているポーリングの世代。読んでいるあいだに止まったら(切れた・破棄した)結果は使わない
    const gen = this.generation
    this.update({ reloading: true })
    try {
      const next = full
        ? await loadKeyboard(this.transport, {
            definitionCache: this.definitionCache,
            refreshDefinition: true
          })
        : await reloadKeymap(this.transport, previous)
      if (!this.alive(gen)) return
      const sameDefinition =
        next.definition === previous.definition ||
        JSON.stringify(next.definition) === JSON.stringify(previous.definition)
      if (sameDefinition && keymapUnchanged(previous, next)) {
        this.update({ reloading: false })
        return
      }
      this.replaceKeymap(next, sameDefinition)
    } catch (error) {
      if (!this.alive(gen)) return
      // 読み直しの失敗でセッションまで落とさない。タイムアウトなら、前のキーマップのまま続ける
      // (ポーリングは止めていないので表示もそのまま。また手動で読み直せる)。
      // ここでerrorにすると、1回詰まっただけで接続が切れ、再接続で丸ごと読み直すことになる
      if (isTimeout(error)) {
        this.update({ reloading: false })
        return
      }
      this.fail(error)
    }
  }

  /**
   * 画面に出るまでの時間を受け取り、遅れのログに載せる(hooks/useVialKeyboard.ts → KeyboardConnection)。
   * 破棄したあとは何もしない。
   */
  recordRender(reflectMs: number, paintMs: number): void {
    if (this.disposed) return
    this.latency.addRender(reflectMs, paintMs)
  }

  /** ループを止めて閉じる。以後、通知は一切出さない。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    this.listeners.clear()
    if (this.decisionTimer !== null) clearTimeout(this.decisionTimer)
    this.nativePoll = null // 閉じればRustも読み続けるのをやめる
    await this.transport.close().catch(() => undefined)
  }

  // --- 内部 ---

  /**
   * 裏の確認に使う送り口。遅い接続(Bluetooth)では、要求の前に押下をBACKGROUND_PACE_READS回読むのを待つ。
   * 押下の読み取りが優先され、確認は時間をかけて進む(速い接続ではそのまま送る)。閉じても
   * セッションのトランスポートは閉じない。
   */
  private pacedTransport(gen: number): Transport {
    const base = this.transport
    let readsAtLastSend = this.matrixReads
    return {
      get label() {
        return base.label
      },
      get opened() {
        return base.opened
      },
      open: () => base.open(),
      close: async () => undefined,
      send: async (request, options) => {
        const slow = (base.roundTripMs ?? 0) >= SLOW_LINK_MS
        // Rustが読み続けているときは、押下を読んだ回数が画面に届かないので、間引くのもRustに任せる
        if (base.startPolling) {
          return base.send(request, slow ? { ...options, pace: BACKGROUND_PACE_READS } : options)
        }
        if (slow) await this.waitForReads(readsAtLastSend + BACKGROUND_PACE_READS, gen)
        readsAtLastSend = this.matrixReads
        return base.send(request, options)
      }
    }
  }

  /** 押下の読んだ回数がtargetになるまで待つ。セッションが終わるか、上限の時間を過ぎたら待たない。 */
  private async waitForReads(target: number, gen: number): Promise<void> {
    const deadline = this.now() + BACKGROUND_PACE_TIMEOUT_MS
    while (this.matrixReads < target && this.alive(gen) && this.now() < deadline) {
      await new Promise<void>((resolve) => {
        this.readWaiters.push(resolve)
        setTimeout(resolve, 200)
      })
    }
  }

  /**
   * 見た目が変わったときだけ知らせる(読むたびに同じ図を描き直さないように)。
   * atは変わったもとの時刻で、画面に出るまでを測るために添える(layersAt)。
   * 通知と一緒にしか変わらないので、図が変わらない読み取りでは測りも始まらない。
   */
  private publishLayers(layers: LayerSnapshot, at: number): void {
    const signature = signatureOf(layers)
    if (signature === this.lastSignature) return
    this.lastSignature = signature
    this.update({ layers, layersAt: at })
  }

  /**
   * 次に長押しが確定する時刻にタイマーを掛け、押下を読むのを待たずに表示を切り替える。
   *
   * Bluetoothでは押下を読む1往復に0.5秒ほどかかるので、読んだときにしか判定しないと、押してから
   * レイヤーが出るまで「判定時間」ではなく「応答2回分」(0.5〜1秒)かかる。離したことは、BLEでは
   * キーを離したときに通信が起きてすぐ分かるはずなので、それまでは押したままとみなす
   * (LayerEngine.advance。前提はログで確かめる。session/roundTripStats.ts)。
   * USB(数msごと)でも、判定が次の読み取りを待たなくなるだけで、害は無い。
   */
  private scheduleDecision(gen: number, engine: LayerEngine): void {
    if (this.decisionTimer !== null) clearTimeout(this.decisionTimer)
    this.decisionTimer = null
    const at = engine.nextDecisionAt()
    if (at === null) return
    this.decisionTimer = setTimeout(
      () => {
        this.decisionTimer = null
        if (!this.alive(gen) || this.current.engine !== engine) return
        const now = this.now()
        this.publishLayers(engine.advance(now), now)
        this.scheduleDecision(gen, engine)
      },
      Math.max(0, at - this.now())
    )
  }

  private alive(gen: number): boolean {
    return !this.disposed && gen === this.generation
  }

  /**
   * 長押しと見なすまでの時間(アプリの設定)を変える。動いているエンジンにもすぐ効かせる
   * (これから押すキーから)。キーボードから判定時間を読めているあいだは、そちらを使うので効かない。
   */
  setTappingTerm(ms: number): void {
    this.tappingTerm = ms
    if (this.current.snapshot?.tappingTerm == null) this.current.engine?.setTappingTerm(ms)
  }

  /**
   * 判定に使う長押しの時間。キーボードに設定されている値を読めたらそれを、読めなければアプリの設定を使う。
   * キーボードと合っていないと、表示だけ早く / 遅く切り替わるため(設定で合わせてもらうのは予備)。
   */
  private tappingTermFor(snapshot: KeyboardSnapshot): number | undefined {
    return snapshot.tappingTerm ?? this.tappingTerm
  }

  private update(patch: Partial<SessionState>): void {
    if (this.disposed) return
    this.current = { ...this.current, ...patch }
    for (const listener of this.listeners) listener(this.current)
  }

  private fail(error: unknown): void {
    this.generation++ // 動いているループを止める
    // Rustにも読み続けるのをやめさせる(再接続までのあいだ、キーボードに話しかけ続けないように)
    const poll = this.nativePoll
    this.nativePoll = null
    void poll?.stop().catch(() => undefined)
    this.update({
      status: 'error',
      reloading: false,
      stalled: false,
      loading: null,
      error: describeError(error)
    })
  }

  /**
   * 読んだキーマップでエンジンを作り直し、状態に載せる。
   * previousを渡すと、レイヤーの状態をそこから引き継ぐ(読み直しのとき)。
   */
  private install(
    snapshot: KeyboardSnapshot,
    reuseGeometry: boolean,
    previous: LayerEngine | null = null
  ): LayerEngine {
    const engine = new LayerEngine({
      layers: snapshot.layers,
      rows: snapshot.rows,
      cols: snapshot.cols,
      keymap: snapshot.keymap,
      tapDance: snapshot.tapDance,
      tappingTerm: this.tappingTermFor(snapshot),
      // 長押しの判定のしかたも、キーボードの設定に合わせる(読めなければエンジンの既定)
      holdMode: snapshot.holdMode ?? undefined
    })
    if (previous) engine.inheritFrom(previous)
    const geometry =
      reuseGeometry && this.current.geometry
        ? this.current.geometry
        : buildGeometry(snapshot.definition.layouts.keymap, {
            rows: snapshot.rows,
            cols: snapshot.cols
          })
    // 次に接続したとき(モードの切り替え・再接続)に、すぐ図を出せるようにしておく
    if (this.keymapCache && snapshot.definitionSize > 0) {
      this.keymapCache.set(snapshot.uid, toCachedKeymap(snapshot))
    }
    this.update({
      snapshot,
      geometry,
      engine,
      // 引き継いだときは押しているキーを離したことにしない(次のポーリングで押し直しになる)
      layers: previous
        ? engine.snapshot()
        : engine.update(emptyMatrix(snapshot.rows, snapshot.cols), this.now()),
      error: null
    })
    return engine
  }

  /**
   * アンロック手順。ロックを見つけたら自動で始める(押下を読むには他に道が無い)。
   * 進行中はVIAコマンドが通らない(docs/PROTOCOL.md §2)ので、ポーリングはしない。
   */
  private async runUnlock(
    gen: number,
    snapshot: KeyboardSnapshot,
    engine: LayerEngine
  ): Promise<void> {
    this.update({ status: 'unlocking' })
    try {
      await unlockStart(this.transport)
      while (this.alive(gen)) {
        await this.sleep(this.unlockPollMs)
        if (!this.alive(gen)) return
        const progress = await unlockPoll(this.transport)
        if (!this.alive(gen)) return

        const unlock = this.current.unlock
        this.update({
          unlock: {
            keys: unlock?.keys ?? [],
            max: Math.max(unlock?.max ?? 0, progress.counter),
            counter: progress.counter
          }
        })

        const action = nextUnlockAction(progress)
        if (action === 'done') {
          void this.runPolling(gen, snapshot, engine)
          return
        }
        if (action === 'restart') await unlockStart(this.transport)
      }
    } catch (error) {
      if (this.alive(gen)) this.fail(error)
    }
  }

  /**
   * キャッシュで出した表示を、裏で読み直して確認する。
   *
   * ポーリングは止めない。要求は1本のキューに並ぶ(デスクトップ版はRustのlink.rs、ブラウザは
   * hid/transport.ts)ので、確認しているあいだはmatrixの間隔が延びるだけで、押下の表示は生きたままになる。
   * 違っていたら新しいキーマップでエンジンを作り直し、ポーリングを入れ替える。
   *
   * 失敗しても表示は壊さない。キャッシュのまま使い続け、手動の読み直しに任せる。
   */
  private async verifyCached(gen: number, cached: KeyboardSnapshot): Promise<void> {
    this.update({ reloading: true })
    try {
      const next = await reloadKeymap(this.pacedTransport(gen), cached)
      if (!this.alive(gen)) return
      if (keymapUnchanged(cached, next)) {
        this.update({ reloading: false })
        return
      }
      this.replaceKeymap(next, true)
    } catch {
      if (this.alive(gen)) this.update({ reloading: false })
    }
  }

  /**
   * 裏で読み直したキーマップに差し替え、ポーリングを入れ替える(読み直し・裏の確認・編集の見張り)。
   * レイヤーの状態は、それまで動いていたエンジンから引き継ぐ。
   * patchは差し替えと一緒に知らせるもの。ここで世代が進むので、呼んだ側があとから入れようとしても、
   * 自分が古いと判断して捨てることになる。
   */
  private replaceKeymap(
    next: KeyboardSnapshot,
    reuseGeometry: boolean,
    patch: Partial<SessionState> = {}
  ): void {
    const engine = this.install(next, reuseGeometry, this.current.engine)
    this.update({ ...patch, reloading: false })
    const replaced = ++this.generation // 動いているポーリングを止めて入れ替える
    void this.runPolling(replaced, next, engine)
  }

  /**
   * Vialでの編集に気付く。キーを押していないあいだに、キーマップを1かけら(1往復)ずつ読んで手元と
   * 比べ、違っていたら全体を読み直す。要求は1本のキューに並ぶので、1往復ずつなら、押下を待たせるのも
   * 1往復まで。見るのは応答を照合できるキーマップだけにして、Vialを開いたままでも取り違えないようにする。
   *
   * ポーリングの世代ごとに1本動く。待ちにsleepを使わないのは、あれが押下を読む間隔の待ちで、
   * 混ぜると間隔が狂って見えるため(テストは呼ばれた長さを数えて、偽の時計を進める)。
   */
  private async watchKeymap(gen: number): Promise<void> {
    const startedAt = this.now()
    let index = 0
    let wait = WATCH_INTERVAL_MS
    while (this.alive(gen)) {
      await defaultSleep(wait)
      wait = WATCH_INTERVAL_MS
      const { snapshot } = this.current
      if (!this.alive(gen) || !snapshot || !this.canWatch(startedAt)) continue
      try {
        const same = await keymapChunkMatches(this.transport, snapshot, index)
        // 応答を待つあいだに手動の読み直しが始まっていたら、結果は使わない
        if (!this.alive(gen) || this.current.reloading) continue
        if (same) index = (index + 1) % keymapChunkCount(snapshot)
        else if (!(await this.applyEdit(gen))) wait = WATCH_RETRY_MS
      } catch {
        // 見張りの失敗ではセッションを落とさない。デバイスが消えたことは押下の読み取りが見つける
        wait = WATCH_RETRY_MS
      }
    }
  }

  /**
   * いま見張りの要求を送ってよいか。
   *
   * 往復が遅い(Bluetoothは450ms前後)と1往復で押下が半秒遅れるので、速い接続でだけ読む。
   * PollInterval.fastで見ないのは、デスクトップ版では間隔をRustが決め、画面の側のPollIntervalが
   * 動かないため。境目を縮め始め(10ms)でなく戻す側にするのは、ハブなどで10msを少し超えるUSBで、
   * 何も言わずに効かなくなるのを避けるため。
   */
  private canWatch(startedAt: number): boolean {
    const roundTrip = this.transport.roundTripMs
    if (roundTrip == null || roundTrip >= FAST_LINK_LEAVE_MS) return false
    const { layers, layersAt, reloading, stalled } = this.current
    if (reloading || stalled) return false
    // 押しているあいだは、離したことを早く知りたい
    if (layers && layers.held.size > 0) return false
    return this.now() - Math.max(startedAt, layersAt ?? startedAt) >= WATCH_IDLE_MS
  }

  /**
   * 全体を2回読み、2回とも同じで手元と違えば差し替える。差し替えたらtrue。例外は投げない。
   *
   * 気付くのはVialで編集している最中なので、1回だけでは、書いている途中の半分だけ新しいキーマップや、
   * Vial宛ての応答を取り違えた0xFE系(ノブ・Tap Danceなど)を出し得る。レイヤー数が違えば読めていないと
   * みなす(vial-qmkはアンロックの進行中、VIAコマンドを要求のまま返すので、照合を通ったまま中身が0に
   * なる。docs/PROTOCOL.md §2)。
   */
  private async applyEdit(gen: number): Promise<boolean> {
    const previous = this.current.snapshot
    if (!previous) return false
    // 最初のawaitより前に立てて、手動の読み直しと重ならないようにする
    this.update({ reloading: true })
    try {
      const first = await reloadKeymap(this.transport, previous)
      if (!this.alive(gen)) return false
      if (first.layers === previous.layers) {
        const second = await reloadKeymap(this.transport, previous)
        if (!this.alive(gen)) return false
        if (keymapUnchanged(first, second) && !keymapUnchanged(previous, second)) {
          this.log?.('info', 'キーマップ: 編集に気付いて反映した')
          this.replaceKeymap(second, true, { editedAt: this.now() })
          return true
        }
      }
    } catch {
      // 時間切れでも取り違え(ProtocolError)でも、前のキーマップのまま見張りに戻る
    }
    if (this.alive(gen)) this.update({ reloading: false })
    return false
  }

  /**
   * matrixを読み続ける。1往復 → 残りの時間だけ待つ、の繰り返し。間隔は往復の速さで決める(pollInterval.ts)。
   * 応答が遅いときは自然に間隔が延びる(要求を積み上げない)。
   */
  private async runPolling(
    gen: number,
    snapshot: KeyboardSnapshot,
    engine: LayerEngine
  ): Promise<void> {
    this.lastSignature = ''
    this.update({ status: 'ready', unlock: null, stalled: false })
    // キャッシュで始めていたら、ここから裏で読み直して確認する
    // (アンロックが要るキーボードでは、それが済んでここに来る)
    const verify = this.pendingVerify
    this.pendingVerify = null
    // 押下をどちらが読み続けるかによらず、見張りは画面の側で行う
    void this.watchKeymap(gen)
    if (this.transport.startPolling) {
      // Rustが読み続けるのを受け付けてから確認を始める。先に確認の要求が届くと、paceが効かない
      await this.runNativePolling(gen, snapshot, engine)
      if (verify && this.alive(gen)) void this.verifyCached(gen, verify)
      return
    }
    if (verify) void this.verifyCached(gen, verify)
    /** 応答が返らなくなった時刻。1回でも読めたらnullに戻る。 */
    let stalledSince: number | null = null
    /** 往復時間を最後に知らせた時刻。 */
    let roundTripPublishedAt = Number.NEGATIVE_INFINITY
    /** 押下が変わった回と変わらなかった回の往復。ROUND_TRIP_LOG_MSごとにログに残す。 */
    const stats = new RoundTripStats()
    let statsLoggedAt = this.now()
    let previousMatrix: string | null = null
    /** 前の要求を出した時刻。読む間隔の計測に使う。 */
    let previousStarted: number | null = null
    try {
      while (this.alive(gen)) {
        const started = this.now()
        let matrix: boolean[][]
        try {
          matrix = await getMatrixState(this.transport, snapshot.rows, snapshot.cols)
        } catch (error) {
          if (!this.alive(gen)) return
          // タイムアウト以外(デバイスが消えた・書き込みに失敗した)は待っても直らない
          if (!isTimeout(error)) throw error
          if (stalledSince === null) stalledSince = started
          if (started - stalledSince >= STALL_LIMIT_MS) throw error
          if (!this.current.stalled) this.update({ stalled: true })
          await this.sleep(POLL_RETRY_MS)
          continue
        }
        if (!this.alive(gen)) return
        this.matrixReads++
        for (const wake of this.readWaiters.splice(0)) wake()
        const answered = this.now()
        const key = matrixKey(matrix)
        const changed = previousMatrix !== null && key !== previousMatrix
        if (previousMatrix !== null) stats.add(answered - started, changed)
        previousMatrix = key
        // 読めなかった回(タイムアウト)は数えず、previousStartedも進めない。次に読めた回の間隔に
        // 詰まっていた分が入るが、それも実際の間隔
        this.latency.addRead(
          previousStarted === null ? null : started - previousStarted,
          answered - started,
          changed
        )
        previousStarted = started
        if (answered - statsLoggedAt >= ROUND_TRIP_LOG_MS) {
          statsLoggedAt = answered
          const line = stats.flush()
          if (line) this.log?.('info', line)
        }
        const latencyLine = this.latency.flushIfDue(answered, this.pollInterval.ms)
        if (latencyLine) this.log?.('info', latencyLine)
        if (stalledSince !== null) {
          stalledSince = null
          this.update({ stalled: false })
        }
        const roundTrip = this.transport.roundTripMs
        if (roundTrip != null && started - roundTripPublishedAt >= ROUND_TRIP_PUBLISH_MS) {
          roundTripPublishedAt = started
          const rounded = Math.round(roundTrip)
          if (rounded !== this.current.roundTripMs) this.update({ roundTripMs: rounded })
        }

        this.publishLayers(engine.update(matrix, this.now()), answered)
        this.scheduleDecision(gen, engine)

        if (this.pollInterval.update(this.transport.roundTripMs, answered)) this.latency.addSwitch()
        const rest = this.pollInterval.ms - (this.now() - started)
        await this.sleep(Math.max(0, rest))
      }
    } catch (error) {
      if (this.alive(gen)) this.fail(error)
    }
  }

  /**
   * Rustに押下を読み続けてもらう(デスクトップ版)。Rustは押下が変わったときなどだけ知らせてくるので、
   * 画面の側では読みに行かない。読み続けているのを受け付けたらresolveする(知らせはそのあとも届く)。
   *
   * 「応答待ち」と切断の決め方(STALL_LIMIT_MS)・長押しのタイマー・遅れのログは、runPollingと同じ。
   * 時刻はRustで応答を受けた時刻を自分の時計に直して使う(ClockBridge)。layersAt(画面に出るまでを
   * 測る始まり)だけは、知らせを受けた時刻にする(runPollingで応答を受けた時刻に当たる)。
   */
  private async runNativePolling(
    gen: number,
    snapshot: KeyboardSnapshot,
    engine: LayerEngine
  ): Promise<void> {
    const startPolling = this.transport.startPolling?.bind(this.transport)
    if (!startPolling) return
    const clock = new ClockBridge()
    /** 押下が変わった回と変わらなかった回の往復。ROUND_TRIP_LOG_MSごとにログに残す。 */
    const roundTrips = new RoundTripStats()
    let statsLoggedAt = this.now()
    /** 応答が返らなくなった時刻(Rustの時刻を直したもの)。1回でも読めたらnullに戻る。 */
    let stalledSince: number | null = null
    let roundTripPublishedAt = Number.NEGATIVE_INFINITY

    const onEvent = (event: PollEvent): void => {
      if (!this.alive(gen)) return
      const received = this.now()
      if (event.kind === 'failed') {
        // 書けない・デバイスが消えた。待っても直らない
        this.fail(event.error)
        return
      }
      const at = clock.toLocal(event.at, received)
      switch (event.kind) {
        case 'timeout': {
          stalledSince ??= at
          if (at - stalledSince >= STALL_LIMIT_MS) {
            this.fail(event.error)
            return
          }
          if (!this.current.stalled) this.update({ stalled: true })
          return
        }
        case 'data': {
          if (stalledSince !== null) {
            stalledSince = null
            this.update({ stalled: false })
          }
          const matrix = decodeMatrixState(event.data, snapshot.rows, snapshot.cols)
          this.publishLayers(engine.update(matrix, at), received)
          this.scheduleDecision(gen, engine)
          return
        }
        case 'stats': {
          const { stats } = event
          this.latency.addReadBatch(stats)
          roundTrips.addBins(stats.roundTripChanged, true)
          roundTrips.addBins(stats.roundTripUnchanged, false)
          if (received - statsLoggedAt >= ROUND_TRIP_LOG_MS) {
            statsLoggedAt = received
            const line = roundTrips.flush()
            if (line) this.log?.('info', line)
          }
          const latencyLine = this.latency.flushIfDue(received, stats.targetMs)
          if (latencyLine) this.log?.('info', latencyLine)
          if (
            stats.roundTripMs !== null &&
            received - roundTripPublishedAt >= ROUND_TRIP_PUBLISH_MS
          ) {
            roundTripPublishedAt = received
            const rounded = Math.round(stats.roundTripMs)
            if (rounded !== this.current.roundTripMs) this.update({ roundTripMs: rounded })
          }
          return
        }
      }
    }

    // 差し替えるとき(読み直しでキーマップが変わった)は、前のものを止めてから始める
    const previous = this.nativePoll
    this.nativePoll = null
    void previous?.stop().catch(() => undefined)
    try {
      const handle = await startPolling(matrixPollSpec(POLL_RETRY_MS), onEvent)
      if (!this.alive(gen)) {
        void handle.stop().catch(() => undefined)
        return
      }
      this.nativePoll = handle
    } catch (error) {
      if (this.alive(gen)) this.fail(error)
    }
  }
}
