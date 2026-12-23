/**
 * デスクトップ版(押下はRustが読み続ける)でも、Vialでの編集に気付くか(docs/design/keymap-watch.md)。
 * 規則の細かいところはkeymapWatch.test.tsで確かめ、ここでは経路が違っても動くことだけを見る。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeHidDevice } from '@/hid/nativeHid'
import { NativeTransport } from '@/hid/nativeTransport'
import { KeyboardSession, WATCH_IDLE_MS, WATCH_INTERVAL_MS } from '@/session/keyboardSession'
import { FakeNativeBackend, USB_CORNIX } from './fixtures/fakeNativeLink'

const KC_Z = 0x001d
const ONE_ROUND_MS = WATCH_IDLE_MS + 45 * WATCH_INTERVAL_MS + 1000
const advance = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

async function nativeSession(roundTripMs: number) {
  const backend = new FakeNativeBackend()
  backend.roundTripMs = roundTripMs
  const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
  const session = new KeyboardSession(transport, { now: () => Date.now() })
  await session.start()
  await advance(10)
  await backend.emitMatrix(0)
  const loaded = backend.sends.length
  const keymapReads = () => backend.sends.slice(loaded).filter(({ request }) => request[0] === 0x12)
  return { backend, session, keymapReads }
}

it('Rustが押下を読み続けていても気付き、読み続けるのを新しいエンジンへ差し替える', async () => {
  const { backend, session, keymapReads } = await nativeSession(2)
  backend.firmware.setKeycode(0, 0, 1, KC_Z)
  await advance(ONE_ROUND_MS)
  expect(session.state.snapshot?.keymap[0][0][1]).toBe(KC_Z)
  expect(session.state.editedAt).not.toBeNull()
  expect(backend.polls).toHaveLength(2)
  // 速い接続なので間引かない(paceを付けると、押下を読むのを待つ)
  expect(keymapReads().every(({ options }) => options.pace === 0)).toBe(true)
  await session.dispose()
})

it('押しているあいだは読まない(押下はRustの知らせで分かる)', async () => {
  const { backend, session, keymapReads } = await nativeSession(2)
  backend.firmware.press(0, 1)
  await backend.emitMatrix(10)
  const before = keymapReads().length
  await advance(ONE_ROUND_MS)
  expect(keymapReads()).toHaveLength(before)
  await session.dispose()
})

it('遅い接続では読まない', async () => {
  const { session, keymapReads } = await nativeSession(470)
  await advance(ONE_ROUND_MS)
  expect(keymapReads()).toEqual([])
  await session.dispose()
})
