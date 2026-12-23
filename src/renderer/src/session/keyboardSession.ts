/**
 * 1台のキーボードとの接続1回分。
 *
 *   open → 読み込み → (ロックなら)アンロック → matrixポーリング
 *                                                  ‖ 止めずに並べて読む
 *                                              reload(変わっていたらポーリングを入れ替える)
 *                                              watchKeymap(速い接続で、Vialでの編集を見張る)
 *
 * matrixポーリングは2通り。デスクトップ版(Transport.startPollingがある)ではRustが読み続け、
 * 押下が変わったときだけ知らせてくる(runNativePolling)。ブラウザとモックでは、画面の側で1往復ずつ
 * 読み続ける(matrixPolling.tsのrunScreenPolling)。
 *
 * 状態と世代番号はこのクラスだけが持つ。切り出したループ(matrixPolling.ts・keymapWatch.ts)には、
 * 世代ごとに必要な口だけを渡す。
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

import { emptyMatrix, LayerEngine, type LayerSnapshot } from '../engine/layerState'
import type { PollHandle, Transport } from '../hid/transport'
import {
  type DefinitionCache,
  getUnlockStatus,
  type KeyboardSnapshot,
  type KeymapCache,
  keymapUnchanged,
  loadCachedKeyboard,
  loadKeyboard,
  matrixPollSpec,
  nextUnlockAction,
  reloadKeymap,
  toCachedKeymap,
  unlockPoll,
  unlockStart
} from '../hid/vial'
import { buildGeometry } from '../layout/geometry'
import { messages } from '../messages'
import { type WatchPort, watchKeymap } from './keymapWatch'
import { LatencyStats } from './latencyStats'
import {
  createPollEventHandler,
  POLL_RETRY_MS,
  type PollingPort,
  runScreenPolling
} from './matrixPolling'
import { PollInterval } from './pollInterval'
import { ReadPacer } from './readPacer'
import type { ReloadOptions, SessionListener, SessionOptions, SessionState } from './sessionState'
import { defaultSleep, isTimeout } from './sessionUtil'

export { WATCH_IDLE_MS, WATCH_INTERVAL_MS, WATCH_RETRY_MS } from './keymapWatch'
export {
  POLL_RETRY_MS,
  ROUND_TRIP_LOG_MS,
  ROUND_TRIP_PUBLISH_MS,
  STALL_LIMIT_MS
} from './matrixPolling'
// 定義はpollInterval.tsにある(あちらからこのファイルを読むと循環するため)
export { MATRIX_POLL_MS } from './pollInterval'
export { BACKGROUND_PACE_READS } from './readPacer'
export type {
  ReloadOptions,
  SessionListener,
  SessionOptions,
  SessionState,
  SessionStatus,
  UnlockState
} from './sessionState'

/** アンロックのポーリング間隔。vial-guiと同じ。 */
export const UNLOCK_POLL_MS = 200

/**
 * 押下・表示レイヤー・モディファイア・出しているコンボだけを見た指紋。これが同じなら画面は変わらない。
 * モディファイアも入れるのは、MT(Shift)が時間だけで長押し確定したときに、押下の並びは
 * 変わらないままShiftの強調だけが変わるため。コンボは、時間が来て消えるときに押下が変わらない。
 */
export function signatureOf(layers: LayerSnapshot): string {
  const held: string[] = []
  for (const [id, key] of layers.held) held.push(`${id}:${key.holdActive ? 1 : 0}`)
  held.sort()
  const combos = layers.combos.map((combo) => `${combo.index}:${combo.firedAt}`).join(' ')
  return `${layers.displayLayer}|${layers.activeLayers.join(',')}|${layers.mods}|${held.join(' ')}|${combos}`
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
  /** 次に長押しの確定かコンボの表示の終わりが来る時刻に掛けたタイマー(scheduleDecision)。 */
  private decisionTimer: ReturnType<typeof setTimeout> | null = null
  /** 遅い接続で、裏の確認を間引く。 */
  private readonly pacer: ReadPacer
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
    this.pacer = new ReadPacer(this.now)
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
   * 次に長押しが確定する(かコンボの表示が終わる)時刻にタイマーを掛け、押下を読むのを待たずに
   * 表示を切り替える。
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

  /** 世代genの押下を読む側に渡す口。 */
  private pollingPort(gen: number): PollingPort {
    return {
      transport: this.transport,
      latency: this.latency,
      log: this.log,
      now: this.now,
      sleep: this.sleep,
      alive: () => this.alive(gen),
      state: () => this.current,
      update: (patch) => this.update(patch),
      publishLayers: (layers, at) => this.publishLayers(layers, at),
      scheduleDecision: (engine) => this.scheduleDecision(gen, engine),
      fail: (error) => this.fail(error)
    }
  }

  /** 世代genの見張りに渡す口。 */
  private watchPort(gen: number): WatchPort {
    return {
      transport: this.transport,
      log: this.log,
      now: this.now,
      alive: () => this.alive(gen),
      state: () => this.current,
      update: (patch) => this.update(patch),
      replaceKeymap: (next, reuseGeometry, patch) => this.replaceKeymap(next, reuseGeometry, patch)
    }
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
      holdMode: snapshot.holdMode ?? undefined,
      combos: snapshot.combos,
      comboTerm: snapshot.comboTerm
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
      const next = await reloadKeymap(
        this.pacer.pacedTransport(this.transport, () => this.alive(gen)),
        cached
      )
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
    void watchKeymap(this.watchPort(gen))
    if (this.transport.startPolling) {
      // Rustが読み続けるのを受け付けてから確認を始める。先に確認の要求が届くと、paceが効かない
      await this.runNativePolling(gen, snapshot, engine)
      if (verify && this.alive(gen)) void this.verifyCached(gen, verify)
      return
    }
    if (verify) void this.verifyCached(gen, verify)
    await runScreenPolling(
      { ...this.pollingPort(gen), countRead: () => this.pacer.countRead() },
      this.pollInterval,
      snapshot,
      engine
    )
  }

  /**
   * Rustに押下を読み続けてもらう(デスクトップ版)。Rustは押下が変わったときなどだけ知らせてくるので、
   * 画面の側では読みに行かない。読み続けているのを受け付けたらresolveする(知らせはそのあとも届く)。
   * 知らせの受け方はmatrixPolling.tsのcreatePollEventHandler。
   */
  private async runNativePolling(
    gen: number,
    snapshot: KeyboardSnapshot,
    engine: LayerEngine
  ): Promise<void> {
    const startPolling = this.transport.startPolling?.bind(this.transport)
    if (!startPolling) return
    const onEvent = createPollEventHandler(this.pollingPort(gen), snapshot, engine)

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
