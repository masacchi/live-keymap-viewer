/**
 * Vialでの編集に自分で気付く(docs/design/keymap-watch.md)。
 *
 * 時計は偽物(vi.useFakeTimers)で、待ちはすべてadvanceで進める。見張りはセッションの`sleep`ではなく
 * setTimeoutで待つ(`sleep`は押下を読む間隔のためのもので、ほかのテストがその長さを数えている)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CORNIX_MOCK, MockTransport } from '@/hid/mockTransport'
import { type SendOptions, TransportError } from '@/hid/transport'
import { keymapChunkCount, keymapChunkMatches, loadKeyboard } from '@/hid/vial'
import {
  KeyboardSession,
  type SessionState,
  WATCH_IDLE_MS,
  WATCH_INTERVAL_MS,
  WATCH_RETRY_MS
} from '@/session/keyboardSession'

const KC_Q = 0x0014
const KC_Z = 0x001d
const KC_X = 0x001b
const KC_C = 0x0006

/** Cornixのキーマップ(1120バイト)を28バイトずつ読むと40回。 */
const CORNIX_CHUNKS = 40
/** 何もしていない状態から、キーマップを1周読み終えて、違いがあれば反映も済む時間。 */
const ONE_ROUND_MS = WATCH_IDLE_MS + (CORNIX_CHUNKS + 5) * WATCH_INTERVAL_MS + 1000

const isKeymapRead = (r: Uint8Array): boolean => r[0] === 0x12
const isMatrixRead = (r: Uint8Array): boolean => r[0] === 0x02 && r[1] === 0x03

const advance = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** 往復がroundTripMsの接続として、押下を読み始めるところまで進める。 */
async function readySession(roundTripMs: number | null = 3, mock = newMock()) {
  Object.defineProperty(mock, 'roundTripMs', { value: roundTripMs, configurable: true })
  const session = new KeyboardSession(mock, { now: () => Date.now() })
  await session.start()
  await advance(50)
  expect(session.state.status).toBe('ready')
  /** ここまでの要求(最初の読み込み)は数えない。 */
  const loaded = mock.requests.length
  const since = (): Uint8Array[] => mock.requests.slice(loaded)
  return { session, mock, since }
}

function newMock(): MockTransport {
  return new MockTransport({ unlocked: true })
}

/** モックの応答に手を加える。 */
function intercept(
  mock: MockTransport,
  handler: (
    request: Uint8Array,
    send: () => Promise<Uint8Array>,
    options?: SendOptions
  ) => Promise<Uint8Array>
): void {
  const original = mock.send.bind(mock)
  mock.send = (request, options) => handler(request, () => original(request, options), options)
}

/** 画面に渡った図(スナップショット)を、変わった順に集める。 */
function collectSnapshots(session: KeyboardSession): Array<SessionState['snapshot']> {
  const seen: Array<SessionState['snapshot']> = []
  session.subscribe(({ snapshot }) => {
    if (seen.at(-1) !== snapshot) seen.push(snapshot)
  })
  return seen
}

const keyQ = (session: KeyboardSession): number | undefined =>
  session.state.snapshot?.keymap[0][0][1]

describe('Vialでの編集に気付く: 速い接続(USB)', () => {
  it('キーマップが変わったら、頼まれなくても読み直して反映し、反映した時刻を知らせる', async () => {
    const { session, mock } = await readySession()
    const { geometry } = session.state
    expect(session.state.editedAt).toBeNull()

    mock.setKeycode(0, 0, 1, KC_Z) // Q → Z
    await advance(ONE_ROUND_MS)
    expect(keyQ(session)).toBe(KC_Z)
    expect(session.state.editedAt).not.toBeNull()
    expect(session.state.reloading).toBe(false)
    expect(session.state.geometry).toBe(geometry) // 物理配置は組み直さない

    // 反映したあとも押下を読み続け、次の編集にも気付く
    mock.press(0, 1)
    await advance(50)
    expect(session.state.layers?.held.get('0,1')).toBeDefined()
    mock.release(0, 1)
    const first = session.state.editedAt
    mock.setKeycode(9, 7, 6, KC_X) // 最後のレイヤーの最後のキー
    await advance(ONE_ROUND_MS)
    expect(session.state.snapshot?.keymap[9][7][6]).toBe(KC_X)
    expect(session.state.editedAt).not.toBe(first)
    await session.dispose()
  })

  it('変わっていなければ何も通知せず、照合できる要求(キーマップ)しか送らない', async () => {
    const { session, since } = await readySession()
    let notified = 0
    session.subscribe(() => notified++)
    const afterSubscribe = notified // 登録した直後の1回
    await advance(ONE_ROUND_MS * 2)
    expect(notified).toBe(afterSubscribe)

    const extra = since().filter((r) => !isMatrixRead(r))
    expect(extra.length).toBeGreaterThan(CORNIX_CHUNKS)
    expect(extra.every(isKeymapRead)).toBe(true)
    // 1周で、キーマップの端から端まで読んでいる
    expect(new Set(extra.map((r) => (r[1] << 8) | r[2])).size).toBe(CORNIX_CHUNKS)
    await session.dispose()
  })

  it('1回に1往復だけ読み、間隔を空ける(続けて送って押下の読み取りを待たせない)', async () => {
    const { session, mock } = await readySession()
    const at: number[] = []
    const seen: Array<SendOptions | undefined> = []
    intercept(mock, (request, send, options) => {
      if (isKeymapRead(request)) {
        at.push(Date.now())
        seen.push(options)
      }
      return send()
    })
    await advance(ONE_ROUND_MS)
    expect(at.length).toBeGreaterThan(10)
    const gaps = at.slice(1).map((t, i) => t - at[i])
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(WATCH_INTERVAL_MS)
    // 答えないときに送り直し続けると、そのあいだ押下を読めない
    expect(seen.every((o) => o?.retries === 1 && (o.timeoutMs ?? Infinity) <= 200)).toBe(true)
    await session.dispose()
  })

  it('TGで固定したレイヤーは、反映したあとも残る', async () => {
    const mock = newMock()
    mock.setKeycode(0, 0, 2, 0x5261) // L0のWをTG(1)に
    const { session } = await readySession(3, mock)
    mock.press(0, 2)
    await advance(50)
    mock.release(0, 2)
    await advance(50)
    expect(session.state.layers?.toggledLayers).toEqual([1])

    mock.setKeycode(0, 0, 1, KC_Z)
    await advance(ONE_ROUND_MS)
    expect(keyQ(session)).toBe(KC_Z)
    expect(session.state.layers?.toggledLayers).toEqual([1])
    await session.dispose()
  })

  it('手動の読み直しで変わったときは、知らせない(自分で頼んだので分かっている)', async () => {
    const { session, mock } = await readySession()
    mock.setKeycode(0, 0, 1, KC_Z)
    await session.reload()
    expect(keyQ(session)).toBe(KC_Z)
    await advance(ONE_ROUND_MS)
    expect(session.state.editedAt).toBeNull()
    await session.dispose()
  })
})

describe('Vialでの編集に気付く: 読まないとき', () => {
  it.each([
    ['Bluetoothくらいの往復', 470],
    ['速いとは言えない往復', 30],
    ['往復がまだ分からない', null]
  ])('%sでは、定期的に読まない', async (_name, roundTripMs) => {
    const { session, mock, since } = await readySession(roundTripMs)
    mock.setKeycode(0, 0, 1, KC_Z)
    await advance(ONE_ROUND_MS * 2)
    expect(since().filter(isKeymapRead)).toEqual([])
    expect(keyQ(session)).toBe(KC_Q)
    await session.dispose()
  })

  it('キーを押しているあいだと、離してしばらくは読まない', async () => {
    const { session, mock, since } = await readySession()
    await advance(WATCH_IDLE_MS + WATCH_INTERVAL_MS * 5)
    const reads = (): number => since().filter(isKeymapRead).length
    expect(reads()).toBeGreaterThan(0)

    mock.press(0, 1)
    await advance(50) // 押したことが読めるまで
    const whilePressed = reads()
    await advance(5000)
    expect(reads()).toBe(whilePressed)

    mock.release(0, 1)
    await advance(WATCH_IDLE_MS - 100)
    expect(reads()).toBe(whilePressed) // 打鍵の合間には挟まない

    await advance(100 + WATCH_INTERVAL_MS * 3)
    expect(reads()).toBeGreaterThan(whilePressed)
    await session.dispose()
  })

  it('読み直しているあいだは読まない', async () => {
    const { session, mock } = await readySession()
    let open = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    let keymapReads = 0
    intercept(mock, async (request, send) => {
      if (request[0] === 0x11) await gate // 手動の読み直しを、最初の要求で止めておく
      if (isKeymapRead(request)) keymapReads++
      return send()
    })
    const reloading = session.reload()
    await advance(ONE_ROUND_MS)
    expect(keymapReads).toBe(0)
    open()
    await reloading
    await session.dispose()
  })

  it('破棄したら、以後は送らない', async () => {
    const { session, mock } = await readySession()
    await advance(WATCH_IDLE_MS + WATCH_INTERVAL_MS * 3)
    await session.dispose()
    const before = mock.requests.length
    let attempts = 0
    intercept(mock, (_request, send) => {
      attempts++
      return send()
    })
    await advance(ONE_ROUND_MS)
    expect(attempts).toBe(0)
    expect(mock.requests.length).toBe(before)
  })
})

describe('Vialでの編集に気付く: Vialを開いたまま', () => {
  it('書き込みの途中を読んだら捨て、落ち着いてから1回だけ反映する', async () => {
    const { session, mock } = await readySession()
    const snapshots = collectSnapshots(session)
    // 読み直しはレイヤー数(0x11)から始まる。1回目と2回目の読み直しのたびに、Vialが次のキーを書く
    const writes = [KC_X, KC_C]
    intercept(mock, (request, send) => {
      if (request[0] === 0x11) {
        const next = writes.shift()
        if (next !== undefined) mock.setKeycode(0, 0, 1, next)
      }
      return send()
    })
    mock.setKeycode(0, 0, 1, KC_Z)
    await advance(ONE_ROUND_MS * 2 + WATCH_RETRY_MS)
    expect(writes).toEqual([])
    // 途中のX(1回目の読み直しで読めたもの)は出さない
    expect(snapshots.map((s) => s?.keymap[0][0][1])).toEqual([KC_Q, KC_C])
    await session.dispose()
  })

  it('照合できない応答(0xFE)を1回取り違えても、間違ったノブの割り当てを出さない', async () => {
    const { session, mock } = await readySession()
    const encoders = session.state.snapshot?.encoders
    const snapshots = collectSnapshots(session)
    let mixed = false
    intercept(mock, async (request, send) => {
      const response = await send()
      if (request[0] !== 0xfe || request[1] !== 0x03 || mixed) return response
      mixed = true
      return new Uint8Array(32).fill(0x05) // Vial宛ての応答を受け取った
    })
    mock.setKeycode(0, 0, 1, KC_Z)
    await advance(ONE_ROUND_MS * 2 + WATCH_RETRY_MS)
    expect(mixed).toBe(true)
    expect(keyQ(session)).toBe(KC_Z)
    expect(snapshots).toHaveLength(2)
    expect(session.state.snapshot?.encoders).toEqual(encoders)
    await session.dispose()
  })

  it('Vialがアンロックを始めて、キーマップが0で返ってきても、図を消さない', async () => {
    // vial-qmkは、アンロックの進行中はVIAコマンドを要求のまま返す。照合は通り、中身は0になる
    const { session, mock } = await readySession()
    const { snapshot } = session.state
    await mock.send(new Uint8Array([0xfe, 0x08])) // ロック
    await mock.send(new Uint8Array([0xfe, 0x06])) // アンロックの開始
    await advance(ONE_ROUND_MS * 2)
    expect(session.state.snapshot).toBe(snapshot)
    expect(session.state.status).toBe('ready')
    expect(session.state.reloading).toBe(false)

    mock.abortUnlock()
    await advance(ONE_ROUND_MS * 2)
    expect(session.state.snapshot).toBe(snapshot)
    expect(session.state.editedAt).toBeNull()
    await session.dispose()
  })

  it.each([
    ['時間切れ', () => new TransportError('デバイスが応答しません(コマンド0x12)')],
    ['ほかの失敗', () => new Error('読めなかった')]
  ])('見張りの要求が失敗しても(%s)、セッションは落とさず続ける', async (_name, failure) => {
    const { session, mock } = await readySession()
    let failing = true
    let failed = 0
    intercept(mock, (request, send) => {
      if (failing && isKeymapRead(request)) {
        failed++
        return Promise.reject(failure())
      }
      return send()
    })
    await advance(ONE_ROUND_MS)
    expect(failed).toBeGreaterThan(0)
    expect(session.state.status).toBe('ready')
    expect(session.state.stalled).toBe(false)

    failing = false
    mock.setKeycode(0, 0, 1, KC_Z)
    await advance(ONE_ROUND_MS + WATCH_RETRY_MS)
    expect(keyQ(session)).toBe(KC_Z)
    await session.dispose()
  })
})

describe('キーマップを1かけらずつ比べる(vial.ts)', () => {
  it('変えたキーの入っているかけらだけが、違うと出る', async () => {
    const mock = newMock()
    await mock.open()
    const snapshot = await loadKeyboard(mock)
    expect(keymapChunkCount(snapshot)).toBe(CORNIX_CHUNKS)

    const differing = async (): Promise<number[]> => {
      const out: number[] = []
      for (let i = 0; i < keymapChunkCount(snapshot); i++) {
        if (!(await keymapChunkMatches(mock, snapshot, i))) out.push(i)
      }
      return out
    }
    expect(await differing()).toEqual([])
    // 1かけらは14キー。L1の(0,0)は56番目 → 4、L9の(7,6)は559番目 → 39
    mock.setKeycode(1, 0, 0, KC_X)
    mock.setKeycode(9, 7, 6, KC_X)
    expect(await differing()).toEqual([4, 39])
  })

  it('最後のかけらが28バイトに満たなくても、はみ出さずに比べる', async () => {
    const keymap = Array.from({ length: 15 }, (_, i) => 0x0104 + i)
    const keyboard = { ...CORNIX_MOCK, layers: 1, rows: 1, cols: 15, keymap }
    const mock = new MockTransport({ unlocked: true, keyboard })
    await mock.open()
    const board = { layers: 1, rows: 1, cols: 15, keymap: [[keymap]] }
    expect(keymapChunkCount(board)).toBe(2)
    expect(await keymapChunkMatches(mock, board, 1)).toBe(true)
    expect([...(mock.requests.at(-1) ?? [])].slice(0, 4)).toEqual([0x12, 0, 28, 2])
    mock.setKeycode(0, 0, 14, KC_X)
    expect(await keymapChunkMatches(mock, board, 1)).toBe(false)
  })
})
