/**
 * 押下を読む間隔の切り替えと遅れの計測を、セッションと接続を通して確かめる
 * (docs/ARCHITECTURE.md §6)。
 *
 * 時計はテストの側で持つ。押下を読む要求で往復の分、待ち(sleep)で待った分だけ進めると、
 * 本物の時間を待たずに1分ぶんのポーリングを回せる。
 */
import { describe, expect, it } from 'vitest'
import { MockTransport } from '@/hid/mockTransport'
import { type HidLike, KeyboardConnection } from '@/session/keyboardConnection'
import { KeyboardSession, type SessionState } from '@/session/keyboardSession'
import { LATENCY_LOG_MS } from '@/session/latencyStats'
import { FAST_MATRIX_POLL_MS, FAST_POLL_HOLD_MS, MATRIX_POLL_MS } from '@/session/pollInterval'

/** ループが毎回イベントループに制御を返すようにする(でないとテスト側が進めない)。 */
const yieldSleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * 待った分だけ時計を進める待ち。本物の時間は待たず、100回に1回だけイベントループに制御を返す
 * (毎回setTimeoutで返すと、1分ぶん(8msごとなら7500回)回すのに何秒もかかる)。
 */
function simulatedSleep(clock: { t: number }): (ms: number) => Promise<void> {
  let calls = 0
  return (ms) => {
    clock.t += ms
    calls++
    return calls % 100 === 0 ? yieldSleep() : Promise.resolve()
  }
}

const isMatrixRead = (request: Uint8Array): boolean => request[0] === 0x02 && request[1] === 0x03

/** モックに往復時間を持たせる(WebHidTransportと同じく、覚えている往復時間を返す)。 */
function setRoundTrip(mock: MockTransport, read: () => number | null): void {
  Object.defineProperty(mock, 'roundTripMs', { get: read, configurable: true })
}

/** 状態が条件を満たすまで待つ。 */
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

/** 状態通知に依らず、条件が真になるまで待つ。 */
async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('待ちきれなかった')
    await new Promise((r) => setTimeout(r, 1))
  }
}

/**
 * 押下を読むたびの待ち(sleep)の長さを記録するセッション。時計は止めておくので、
 * 待ちは「間隔 - 0」= そのときの間隔そのものになる。
 */
async function pollingSession(mock: MockTransport, clock = { t: 0 }) {
  const sleeps: number[] = []
  const session = new KeyboardSession(mock, {
    now: () => clock.t,
    sleep: (ms) => {
      sleeps.push(ms)
      return yieldSleep()
    }
  })
  await session.start()
  await waitFor(session, (s) => s.status === 'ready')
  return { session, sleeps, clock }
}

describe('KeyboardSession: 押下を読む間隔', () => {
  it('往復が速い接続(USB)では、8msごとに読む', async () => {
    const mock = new MockTransport({ unlocked: true })
    setRoundTrip(mock, () => 3)
    const { session, sleeps } = await pollingSession(mock)
    await until(() => sleeps.length >= 10)
    expect(new Set(sleeps)).toEqual(new Set([FAST_MATRIX_POLL_MS]))
    await session.dispose()
  })

  it('往復が遅い接続(Bluetooth)では、ふだんの20msのまま(往復を増やさない)', async () => {
    const mock = new MockTransport({ unlocked: true })
    setRoundTrip(mock, () => 470)
    const { session, sleeps } = await pollingSession(mock)
    await until(() => sleeps.length >= 10)
    expect(new Set(sleeps)).toEqual(new Set([MATRIX_POLL_MS]))
    await session.dispose()
  })

  it('往復を測らないトランスポート(モック)では、ふだんの20msのまま', async () => {
    const { session, sleeps } = await pollingSession(new MockTransport({ unlocked: true }))
    await until(() => sleeps.length >= 10)
    expect(new Set(sleeps)).toEqual(new Set([MATRIX_POLL_MS]))
    await session.dispose()
  })

  it('往復が延びたらすぐ20msに戻し、速く戻っても2秒は縮めない', async () => {
    const mock = new MockTransport({ unlocked: true })
    let roundTrip = 3
    setRoundTrip(mock, () => roundTrip)
    const { session, sleeps, clock } = await pollingSession(mock)
    await until(() => sleeps.includes(FAST_MATRIX_POLL_MS))

    roundTrip = 60 // 一瞬詰まった
    const stretched = sleeps.length
    await until(() => sleeps.slice(stretched).includes(MATRIX_POLL_MS))

    roundTrip = 3 // すぐ戻ったが、時計は進んでいない
    const recovered = sleeps.length
    await until(() => sleeps.length >= recovered + 10)
    expect(sleeps.slice(recovered)).not.toContain(FAST_MATRIX_POLL_MS)

    clock.t += FAST_POLL_HOLD_MS
    const held = sleeps.length
    await until(() => sleeps.slice(held).includes(FAST_MATRIX_POLL_MS))
    await session.dispose()
  })

  it('速い間隔でも、要求を重ねて送らない(1往復 → 残りを待つ、のまま)', async () => {
    // 本物の時間で回す(待ちも本物のsetTimeout)。1往復3msのUSBくらいの相手
    const mock = new MockTransport({ unlocked: true, latencyMs: 3 })
    setRoundTrip(mock, () => 3)
    const session = new KeyboardSession(mock)
    await session.start()
    await waitFor(session, (s) => s.status === 'ready', 5000)

    let inFlight = 0
    let maxInFlight = 0
    let reads = 0
    const original = mock.send.bind(mock)
    mock.send = async (request, options) => {
      if (!isMatrixRead(request)) return original(request, options)
      inFlight++
      reads++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        return await original(request, options)
      } finally {
        inFlight--
      }
    }
    await new Promise((r) => setTimeout(r, 150))
    expect(reads).toBeGreaterThan(3)
    expect(maxInFlight).toBe(1)
    await session.dispose()
  })
})

describe('KeyboardSession: 遅れの計測', () => {
  it('速い接続でも、押下が変わった1分ごとに、読む間隔・往復・応答から描画までをログに残す', async () => {
    const clock = { t: 0 }
    const mock = new MockTransport({ unlocked: true })
    setRoundTrip(mock, () => 3)
    const lines: string[] = []
    let reads = 0
    let session: KeyboardSession | null = null
    const send = mock.send.bind(mock)
    mock.send = async (request, options) => {
      if (isMatrixRead(request)) {
        reads++
        if (reads === 100) mock.press(0, 1)
        if (reads === 110) mock.release(0, 1)
        // 画面が描き終えたら、フックが時間を知らせてくる(hooks/useVialKeyboard.ts)
        if (reads === 120) session?.recordRender(2, 9)
        clock.t += 3 // 往復3ms
      }
      return send(request, options)
    }
    session = new KeyboardSession(mock, {
      now: () => clock.t,
      sleep: simulatedSleep(clock),
      log: (_level, line) => lines.push(line)
    })
    await session.start()
    await until(() => lines.some((line) => line.startsWith('遅れ:')), 20_000)

    const line = lines.find((l) => l.startsWith('遅れ:')) ?? ''
    expect(line).toMatch(
      /^遅れ: 読む間隔 \d+回\(中央値8ms・95%点8ms・最大8ms\) 目標8ms・切り替え0回 \/ 往復\(中央値3ms・95%点3ms・最大3ms\) \/ 応答から反映 1回\(中央値2ms・95%点2ms・最大2ms\) \/ 反映から描画 1回\(中央値9ms・95%点9ms・最大9ms\)$/
    )
    // 1分ぶん(8msごとなら7500回)
    const count = Number(/読む間隔 (\d+)回/.exec(line)?.[1])
    expect(count).toBeGreaterThanOrEqual(LATENCY_LOG_MS / FAST_MATRIX_POLL_MS - 2)
    expect(count).toBeLessThanOrEqual(LATENCY_LOG_MS / FAST_MATRIX_POLL_MS + 1)
    // USBでは、往復を変わった回と変わらなかった回に分けるログ(BLUETOOTH.md §5)は残さないまま
    expect(lines.filter((l) => l.startsWith('往復:'))).toEqual([])
    await session.dispose()
  }, 30_000)

  it('押下が変わらなければ残さない', async () => {
    const clock = { t: 0 }
    const mock = new MockTransport({ unlocked: true })
    const lines: string[] = []
    const send = mock.send.bind(mock)
    mock.send = async (request, options) => {
      if (isMatrixRead(request)) clock.t += 500
      return send(request, options)
    }
    const session = new KeyboardSession(mock, {
      now: () => clock.t,
      sleep: simulatedSleep(clock),
      log: (_level, line) => lines.push(line)
    })
    await session.start()
    await until(() => clock.t >= LATENCY_LOG_MS * 2 + 10_000, 10_000)
    expect(lines.some((l) => l.startsWith('往復:'))).toBe(true) // 1分の窓は過ぎている
    expect(lines.filter((l) => l.startsWith('遅れ:'))).toEqual([])
    await session.dispose()
  })

  it('押下を知らせるとき、もとになった応答を受けた時刻を添える(layersAt)', async () => {
    const clock = { t: 0 }
    const mock = new MockTransport({ unlocked: true })
    const session = new KeyboardSession(mock, { now: () => clock.t, sleep: yieldSleep })
    expect(session.state.layersAt).toBeNull()
    await session.start()
    await waitFor(session, (s) => s.status === 'ready')

    clock.t = 1234
    mock.press(0, 1) // Q
    const pressed = await waitFor(session, (s) => s.layers?.held.has('0,1') === true)
    expect(pressed.layersAt).toBe(1234)
    mock.release(0, 1)
    await waitFor(session, (s) => s.layers?.held.size === 0)

    // 長押しの判定で変わったときは、判定した時刻
    clock.t = 2000
    mock.press(7, 5) // Space(LT2)
    const held = await waitFor(session, (s) => s.layers?.held.has('7,5') === true)
    expect(held.layersAt).toBe(2000)
    clock.t = 2300 // 判定時間(200ms)を過ぎた
    const layer = await waitFor(session, (s) => s.layers?.displayLayer === 2)
    expect(layer.layersAt).toBe(2300)
    await session.dispose()
  })

  it('破棄したあとに描画の知らせが届いても、何もしない', async () => {
    const session = new KeyboardSession(new MockTransport({ unlocked: true }), {
      sleep: yieldSleep
    })
    await session.start()
    await session.dispose()
    expect(() => session.recordRender(1, 8)).not.toThrow()
  })
})

class FakeHid extends EventTarget {
  devices: HIDDevice[] = []

  async getDevices(): Promise<HIDDevice[]> {
    return [...this.devices]
  }

  async requestDevice(): Promise<HIDDevice[]> {
    return this.devices.slice(0, 1)
  }
}

function fakeDevice(): HIDDevice {
  return {
    productName: 'Cornix',
    vendorId: 0xe118,
    productId: 0x0001,
    collections: [{ usagePage: 0xff60, usage: 0x61 }]
  } as unknown as HIDDevice
}

describe('KeyboardConnection: 描画までの時間', () => {
  it('画面から受け取った時間を、いまのセッションのログに載せる。Bluetoothでは目標20msのまま', async () => {
    const clock = { t: 0 }
    const lines: string[] = []
    let reads = 0
    const hid = new FakeHid()
    hid.devices = [fakeDevice()]
    const connection = new KeyboardConnection({
      hid: hid as unknown as HidLike,
      openTransport: () => {
        const mock = new MockTransport({ unlocked: true })
        setRoundTrip(mock, () => 470) // Bluetoothくらい
        const send = mock.send.bind(mock)
        mock.send = async (request, options) => {
          if (isMatrixRead(request)) {
            reads++
            if (reads % 10 === 0) mock.press(0, 1)
            if (reads % 10 === 5) mock.release(0, 1)
            clock.t += 470
          }
          return send(request, options)
        }
        return mock
      },
      pickDevice: async (candidates) => ({ device: candidates[0] ?? null, results: [] }),
      sessionOptions: { now: () => clock.t, sleep: simulatedSleep(clock) },
      log: (_level, line) => lines.push(line)
    })
    connection.start()
    await until(() => connection.state.status === 'ready')
    connection.recordRender(2, 9)
    await until(() => lines.some((l) => l.startsWith('遅れ:')), 10_000)

    const line = lines.find((l) => l.startsWith('遅れ:')) ?? ''
    // 往復が470msなら、間隔は往復そのもの(縮めないので、要求は増えていない)
    expect(line).toMatch(/^遅れ: 読む間隔 \d+回\(中央値470ms・95%点470ms・最大470ms\) 目標20ms・/)
    expect(line).toContain(
      '応答から反映 1回(中央値2ms・95%点2ms・最大2ms) / 反映から描画 1回(中央値9ms・95%点9ms・最大9ms)'
    )
    await connection.dispose()
  })
})
