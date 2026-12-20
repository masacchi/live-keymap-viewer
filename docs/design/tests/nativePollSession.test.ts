/**
 * デスクトップ版のセッション。押下はRustが読み続け、変わったときだけ知らせてくる
 * (Transport.startPolling。docs/design/native-polling.md)。画面の側のループ(runPolling)は回さない。
 *
 * Rustの側は偽物(tests/fixtures/fakeNativeLink.ts)で、知らせはテストが流す。ブラウザとモックは
 * startPollingを持たないので、いままでのループのまま(tests/keyboardSession.test.tsなど)。
 */
import { describe, expect, it } from 'vitest'
import { type MockOptions, MockTransport } from '@/hid/mockTransport'
import { NativeHidDevice } from '@/hid/nativeHid'
import { NativeTransport } from '@/hid/nativeTransport'
import type { LatencyBins, PollStats } from '@/hid/transport'
import type { CachedKeymap, VialDefinition } from '@/hid/vial'
import { formatKeycode } from '@/keycodes/decode'
import {
  KeyboardSession,
  ROUND_TRIP_LOG_MS,
  type SessionOptions,
  type SessionState,
  STALL_LIMIT_MS
} from '@/session/keyboardSession'
import { LATENCY_LOG_MS } from '@/session/latencyStats'
import { FakeNativeBackend, USB_CORNIX } from './fixtures/fakeNativeLink'

/** ループが毎回イベントループに制御を返すようにする(でないとテスト側が進めない)。 */
const yieldSleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function waitFor(
  session: KeyboardSession,
  predicate: (state: SessionState) => boolean,
  timeoutMs = 3000
): Promise<SessionState> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error(`待ちきれなかった。最後の状態: ${session.state.status}`))
    }, timeoutMs)
    const unsubscribe = session.subscribe((state) => {
      if (!predicate(state)) return
      clearTimeout(timer)
      queueMicrotask(() => unsubscribe())
      resolve(state)
    })
  })
}

async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('待ちきれなかった')
    await new Promise((r) => setTimeout(r, 1))
  }
}

const isMatrixRead = (request: Uint8Array): boolean => request[0] === 0x02 && request[1] === 0x03

/** 押しているキーのキーコードの名前。押していなければnull。 */
function heldName(state: SessionState, id: string): string | null {
  const key = state.layers?.held.get(id)
  return key ? formatKeycode(key.keycode) : null
}

interface Setup {
  backend: FakeNativeBackend
  session: KeyboardSession
  clock: { t: number }
  lines: string[]
}

/** デスクトップ版のセッションを作って、押下を読み続けるところまで進める。 */
async function nativeSession(
  mockOptions: MockOptions = { unlocked: true },
  extra: SessionOptions = {}
): Promise<Setup> {
  const backend = new FakeNativeBackend(mockOptions)
  const clock = { t: 0 }
  const lines: string[] = []
  const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
  const session = new KeyboardSession(transport, {
    now: () => clock.t,
    sleep: yieldSleep,
    log: (_level, line) => lines.push(line),
    ...extra
  })
  await session.start()
  await waitFor(session, (s) => s.status === 'ready')
  await until(() => backend.activePoll() !== undefined)
  return { backend, session, clock, lines }
}

const EMPTY: LatencyBins = { counts: [], max: null }

function stats(patch: Partial<PollStats>): PollStats {
  return {
    reads: 0,
    changes: 0,
    switches: 0,
    targetMs: 4,
    roundTripMs: null,
    interval: EMPTY,
    roundTripChanged: EMPTY,
    roundTripUnchanged: EMPTY,
    ...patch
  }
}

describe('デスクトップ版: 押下はRustが読み続ける', () => {
  it('画面の側では押下を読みに行かず、Rustに読み続けるよう1回だけ頼む', async () => {
    const { backend, session } = await nativeSession()
    await new Promise((r) => setTimeout(r, 30)) // 画面の側のループが回っていれば、何度も読みに行く
    expect(backend.sends.filter(({ request }) => isMatrixRead(request))).toEqual([])
    expect(backend.polls).toHaveLength(1)
    const { spec } = backend.polls[0]
    expect([...spec.request.subarray(0, 2)]).toEqual([0x02, 0x03])
    expect({ echo: spec.echo, timeoutMs: spec.timeoutMs, retries: spec.retries }).toEqual({
      echo: 2,
      timeoutMs: 200,
      retries: 3
    })
    expect(spec.retryDelayMs).toBe(100) // POLL_RETRY_MS
    await session.dispose()
  })

  it('知らせが来たら押下を反映する。layersAtは知らせを受けた時刻', async () => {
    const { backend, session, clock } = await nativeSession()
    await backend.emitMatrix(0)
    clock.t = 1234
    backend.firmware.press(0, 1) // Q
    await backend.emitMatrix(1200)
    const state = session.state
    expect(state.layers?.held.has('0,1')).toBe(true)
    expect(heldName(state, '0,1')).toBe('KC_Q')
    expect(state.layersAt).toBe(1234)
    await session.dispose()
  })

  it('エンジンには、Rustで応答を受けた時刻を渡す(届くのが遅れても、押した間隔は崩れない)', async () => {
    // 時間だけで長押しを決めるキーボード。Spaceを押して300ms後にQを押したなら、Qを押した時点で
    // Spaceは長押し(L2)に決まっている。2つの知らせがまとめて遅れて届いても(ドラッグ中など)、
    // Rustの時刻で並べれば、受け取った瞬間にL2が出る
    const { backend, session, clock } = await nativeSession(
      { unlocked: true, holdMode: 'tapping-term' },
      { tappingTerm: 200 }
    )
    clock.t = 0
    await backend.emitMatrix(0) // 時計の差を覚える(届くまでの時間がほぼ0の知らせ)
    backend.firmware.press(7, 5) // Space(LT2)
    const spaceDown = await backend.matrixResponse()
    backend.firmware.press(0, 1) // Q
    const qDown = await backend.matrixResponse()

    clock.t = 5000 // 5秒遅れて、まとめて届いた
    backend.emit({ kind: 'data', data: spaceDown, atMs: 1000 })
    backend.emit({ kind: 'data', data: qDown, atMs: 1300 })
    // 受け取った時刻(どちらも5000)で渡すと、Spaceは押して0msなのでまだL0
    expect(session.state.layers?.displayLayer).toBe(2)
    expect(session.state.layersAt).toBe(5000)
    await session.dispose()
  })

  it('知らせが来ないあいだは、長押しをタイマーで決める(画面に残る)', async () => {
    const { backend, session, clock } = await nativeSession(
      { unlocked: true },
      { tappingTerm: 100 }
    )
    await backend.emitMatrix(0)
    backend.firmware.press(7, 5) // Space(LT2)
    await backend.emitMatrix(0)
    expect(session.state.layers?.displayLayer).toBe(0)
    clock.t = 150 // 判定時間を過ぎた。押下は変わらないので、Rustからは何も来ない
    await waitFor(session, (s) => s.layers?.displayLayer === 2)
    await session.dispose()
  })
})

describe('デスクトップ版: 応答が途切れたとき', () => {
  it('時間切れの知らせで「応答待ち」にし、読めたら(押下が同じでも)戻す', async () => {
    const { backend, session, clock } = await nativeSession()
    await backend.emitMatrix(0)
    clock.t = 300
    backend.emit({ kind: 'timeout', atMs: 300 })
    expect(session.state.stalled).toBe(true)
    expect(session.state.status).toBe('ready') // 図は最後の表示のまま
    clock.t = 800
    await backend.emitMatrix(800) // Rustは、戻ったときは押下が変わっていなくても知らせる
    expect(session.state.stalled).toBe(false)
    expect(session.state.error).toBeNull()
    await session.dispose()
  })

  it('応答が返らない時間がSTALL_LIMIT_MSを超えたら切る', async () => {
    const { backend, session, clock } = await nativeSession()
    await backend.emitMatrix(0)
    clock.t = 100
    backend.emit({ kind: 'timeout', atMs: 100 })
    clock.t = 100 + STALL_LIMIT_MS - 1
    backend.emit({ kind: 'timeout', atMs: 100 + STALL_LIMIT_MS - 1 })
    expect(session.state.status).toBe('ready')
    clock.t = 100 + STALL_LIMIT_MS
    backend.emit({ kind: 'timeout', atMs: 100 + STALL_LIMIT_MS })
    expect(session.state.status).toBe('error')
    expect(session.state.error).toBe('デバイスが応答しません(コマンド0x02 0x03)')
    // Rustにも読み続けるのをやめさせる(再接続までのあいだ、キーボードに話しかけ続けない)
    await until(() => backend.polls[0].stopped)
    await session.dispose()
  })

  it('書けない・読めないの知らせは、待たずに切る', async () => {
    const { backend, session } = await nativeSession()
    backend.emit({ kind: 'failed', message: 'デバイスから読めなかった: 消えた' })
    expect(session.state.status).toBe('error')
    expect(session.state.error).toBe('デバイスから読めなかった: 消えた')
    expect(session.state.stalled).toBe(false)
    await session.dispose()
  })
})

describe('デスクトップ版: 遅れのログ', () => {
  it('Rustの集計を遅れの行に足す。行の形は画面で読んでいたときと同じ', async () => {
    const { backend, session, clock, lines } = await nativeSession()
    backend.emit({
      kind: 'stats',
      atMs: 0,
      stats: stats({
        reads: 15000,
        changes: 0,
        interval: { counts: [[4, 14999]], max: 4.3 },
        roundTripUnchanged: { counts: [[2, 15000]], max: 2.2 }
      })
    })
    clock.t = 30_000
    backend.firmware.press(0, 1)
    await backend.emitMatrix(30_000)
    session.recordRender(2, 9) // 画面が描き終えたら、フックが時間を知らせてくる
    clock.t = LATENCY_LOG_MS
    backend.emit({
      kind: 'stats',
      atMs: LATENCY_LOG_MS,
      stats: stats({ reads: 1, changes: 1, roundTripChanged: { counts: [[2, 1]], max: 2 } })
    })
    expect(lines.filter((line) => line.startsWith('遅れ:'))).toEqual([
      '遅れ: 読む間隔 14999回(中央値4ms・95%点4ms・最大4ms) 目標4ms・切り替え0回 / 往復(中央値2ms・95%点2ms・最大2ms) / 応答から反映 1回(中央値2ms・95%点2ms・最大2ms) / 反映から描画 1回(中央値9ms・95%点9ms・最大9ms)'
    ])
    await session.dispose()
  })

  it('遅い接続では、往復を「変わった回」と「変わらなかった回」に分けて1分ごとに残す', async () => {
    const { backend, session, clock, lines } = await nativeSession()
    backend.emit({
      kind: 'stats',
      atMs: 0,
      stats: stats({
        targetMs: 20,
        roundTripMs: 470,
        roundTripChanged: { counts: [[180, 12]], max: 180 },
        roundTripUnchanged: {
          counts: [
            [470, 100],
            [480, 20]
          ],
          max: 480
        }
      })
    })
    clock.t = ROUND_TRIP_LOG_MS
    backend.emit({ kind: 'stats', atMs: ROUND_TRIP_LOG_MS, stats: stats({ targetMs: 20 }) })
    expect(lines.filter((line) => line.startsWith('往復:'))).toEqual([
      '往復: 押下が変わった回 12回(中央値180ms・最大180ms) / 変わらなかった回 120回(中央値470ms・最大480ms)'
    ])
    await session.dispose()
  })

  it('集計に載った往復時間を、2秒に1回まで画面に知らせる', async () => {
    const { backend, session, clock } = await nativeSession()
    expect(session.state.roundTripMs).toBeNull()
    backend.emit({ kind: 'stats', atMs: 0, stats: stats({ roundTripMs: 3.4 }) })
    expect(session.state.roundTripMs).toBe(3)
    clock.t = 1000
    backend.emit({ kind: 'stats', atMs: 1000, stats: stats({ roundTripMs: 9.6 }) })
    expect(session.state.roundTripMs).toBe(3) // 2秒たっていない
    clock.t = 2000
    backend.emit({ kind: 'stats', atMs: 2000, stats: stats({ roundTripMs: 9.6 }) })
    expect(session.state.roundTripMs).toBe(10)
    await session.dispose()
  })
})

describe('デスクトップ版: ほかの要求と並べる', () => {
  it('読み直しのあいだも、押下の知らせを反映し続ける', async () => {
    const { backend, session } = await nativeSession()
    await backend.emitMatrix(0)
    backend.holdSend = (request) => request[0] === 0x12 // キーマップの読み出しを途中で止めておく
    const reloading = session.reload()
    await until(() => backend.sends.some(({ request }) => request[0] === 0x12))
    backend.firmware.press(0, 1)
    await backend.emitMatrix(10)
    expect(session.state.layers?.held.has('0,1')).toBe(true)
    expect(session.state.reloading).toBe(true)
    backend.holdSend = null
    backend.releaseSends()
    await reloading
    expect(session.state.reloading).toBe(false)
    await session.dispose()
  })

  it('キーマップが変わっていたら、読み続ける先を差し替える。前のものからの知らせは使わない', async () => {
    const { backend, session } = await nativeSession()
    await backend.emitMatrix(0)
    const first = backend.polls[0]
    backend.firmware.setKeycode(0, 0, 1, 0x001d) // Q → Z
    await session.reload()
    await until(() => backend.polls.length === 2)
    expect(first.stopped).toBe(true)

    backend.firmware.press(0, 1)
    const pressed = await backend.matrixResponse()
    first.onEvent({ kind: 'data', data: pressed, atMs: 20 }) // 止める前に送られて、遅れて届いたもの
    expect(session.state.layers?.held.size).toBe(0)
    backend.emit({ kind: 'data', data: pressed, atMs: 21 })
    expect(heldName(session.state, '0,1')).toBe('KC_Z')
    await session.dispose()
  })

  it('アンロックが済むまでは読み続けない(VIAコマンドが通らない)', async () => {
    const backend = new FakeNativeBackend({ unlocked: false })
    const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
    const session = new KeyboardSession(transport, { sleep: yieldSleep })
    await session.start()
    await waitFor(session, (s) => s.status === 'unlocking')
    expect(backend.polls).toEqual([])
    backend.firmware.press(0, 0)
    backend.firmware.press(0, 1)
    await waitFor(session, (s) => s.status === 'ready')
    await until(() => backend.polls.length === 1)
    await session.dispose()
  })
})

describe('デスクトップ版: キャッシュから始めたときの裏の確認', () => {
  function memoryCaches() {
    const definitions = new Map<string, { size: number; definition: VialDefinition }>()
    const keymaps = new Map<string, CachedKeymap>()
    return {
      definitionCache: {
        get: (uid: string, size: number) => {
          const entry = definitions.get(uid)
          return entry && entry.size === size ? entry.definition : null
        },
        set: (uid: string, size: number, definition: VialDefinition) => {
          definitions.set(uid, { size, definition })
        }
      },
      keymapCache: {
        get: (uid: string) => keymaps.get(uid) ?? null,
        set: (uid: string, value: CachedKeymap) => {
          keymaps.set(uid, value)
        }
      }
    }
  }

  async function warmUp(caches: ReturnType<typeof memoryCaches>): Promise<void> {
    const session = new KeyboardSession(new MockTransport({ unlocked: true }), {
      sleep: yieldSleep,
      ...caches
    })
    await session.start()
    await waitFor(session, (s) => s.status === 'ready')
    await session.dispose()
  }

  it('遅い接続では、確認の要求にpaceを付けてRustに間引かせる(画面の側では待たない)', async () => {
    // 画面の側で「押下を3回読むまで待つ」をすると、押下を読む回数が画面に届かないので、毎回2秒待って
    // 確認が何分もかかる
    const caches = memoryCaches()
    await warmUp(caches)
    const backend = new FakeNativeBackend({ unlocked: true })
    backend.roundTripMs = 470 // Bluetoothくらいの往復
    const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
    const session = new KeyboardSession(transport, { sleep: yieldSleep, ...caches })
    await session.start()
    await waitFor(session, (s) => s.status === 'ready')
    // 裏の確認は、Rustが読み続けるのを受け付けてから始める(paceが効くように)
    await until(() => backend.activePoll() !== undefined)
    await waitFor(session, (s) => !s.reloading, 1500)

    const verify = backend.sends.filter(({ request }) => request[0] === 0x12)
    expect(verify.length).toBeGreaterThan(10)
    expect(verify.every(({ options }) => options.pace === 3)).toBe(true)
    // 身元の確認(図を出す前)は間引かない
    const identity = backend.sends.filter(({ request }) => request[0] === 0x01)
    expect(identity.every(({ options }) => options.pace === 0)).toBe(true)
    await session.dispose()
  })

  it('速い接続(USB)では間引かない', async () => {
    const caches = memoryCaches()
    await warmUp(caches)
    const backend = new FakeNativeBackend({ unlocked: true })
    const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
    const session = new KeyboardSession(transport, { sleep: yieldSleep, ...caches })
    await session.start()
    await waitFor(session, (s) => s.status === 'ready')
    await until(() => backend.activePoll() !== undefined)
    await waitFor(session, (s) => !s.reloading)
    expect(backend.sends.filter(({ request }) => request[0] === 0x12).length).toBeGreaterThan(10)
    expect(backend.sends.every(({ options }) => options.pace === 0)).toBe(true)
    await session.dispose()
  })
})

describe('デスクトップ版: 破棄', () => {
  it('破棄したら閉じ、そのあとに届いた知らせでは状態を書き換えない', async () => {
    const { backend, session } = await nativeSession()
    await backend.emitMatrix(0)
    const poll = backend.polls[0]
    const frozen = session.state
    await session.dispose()
    expect(backend.closed).toEqual([1])
    backend.firmware.press(0, 1)
    poll.onEvent({ kind: 'data', data: await backend.matrixResponse(), atMs: 50 })
    poll.onEvent({ kind: 'failed', message: '閉じた' })
    expect(session.state).toBe(frozen)
  })
})
