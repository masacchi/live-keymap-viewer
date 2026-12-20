/**
 * デスクトップ版の送り口(hid/nativeTransport.ts)。要求はすべてRustの1本のキュー(src-tauri/src/link.rs)に並べ、
 * 押下はRustが読み続けて、変わったときだけ知らせてくる(docs/design/native-polling.md)。
 *
 * Rustの側は偽物(tests/fixtures/fakeNativeLink.ts)。ここでは、画面の側が「何をRustに頼み、
 * 返ってきたものをどう受け取るか」を確かめる。
 */
import { describe, expect, it } from 'vitest'
import { pickResponsiveDevice } from '@/hid/deviceProbe'
import { type NativeHidBackend, NativeHidDevice } from '@/hid/nativeHid'
import { NativeTransport, openTransport } from '@/hid/nativeTransport'
import {
  matchesEcho,
  type PollEvent,
  type PollStats,
  type SendOptions,
  type Transport,
  TransportError,
  WebHidTransport
} from '@/hid/transport'
import { echoLength, getMatrixState, loadKeyboard, matrixPollSpec } from '@/hid/vial'
import { asHid, FirmwareBackedDevice } from './fixtures/fakeHid'
import { FakeNativeBackend, USB_CORNIX } from './fixtures/fakeNativeLink'

async function openNative(backend = new FakeNativeBackend()) {
  const device = new NativeHidDevice(USB_CORNIX, backend)
  const transport = new NativeTransport(device, backend.queue)
  await transport.open()
  return { backend, device, transport }
}

const EMPTY_BINS = { counts: [], max: null }

function stats(patch: Partial<PollStats> = {}): PollStats {
  return {
    reads: 0,
    changes: 0,
    switches: 0,
    targetMs: 4,
    roundTripMs: null,
    interval: EMPTY_BINS,
    roundTripChanged: EMPTY_BINS,
    roundTripUnchanged: EMPTY_BINS,
    ...patch
  }
}

describe('openTransport: デバイスに合う送り口を選ぶ', () => {
  it('デスクトップ版のデバイスはRustのキューを通す', () => {
    const backend = new FakeNativeBackend()
    const device = new NativeHidDevice(USB_CORNIX, backend)
    expect(openTransport(asHid(device))).toBeInstanceOf(NativeTransport)
  })

  it('ブラウザのWebHIDと、キューを持たないRustの側(古い偽物)はWebHidTransportのまま', () => {
    expect(openTransport(asHid(new FirmwareBackedDevice(true)))).toBeInstanceOf(WebHidTransport)
    const withoutQueue: NativeHidBackend = {
      devices: async () => [],
      remember: async () => undefined,
      choose: async () => null,
      open: async () => 1,
      write: async () => undefined,
      close: async () => undefined,
      subscribe: () => () => undefined
    }
    const device = new NativeHidDevice(USB_CORNIX, withoutQueue)
    expect(openTransport(asHid(device))).toBeInstanceOf(WebHidTransport)
  })
})

describe('NativeTransport: 1つ送る', () => {
  it('32バイトに詰めて、待ち方と照合のバイト数と一緒にRustに渡す', async () => {
    const { backend, transport } = await openNative()
    const data = await transport.send(new Uint8Array([0x02, 0x03]), {
      timeoutMs: 200,
      retries: 3,
      echo: 2
    })
    expect(data[0]).toBe(0x02)
    expect(backend.sends).toHaveLength(1)
    const [sent] = backend.sends
    expect(sent.request).toHaveLength(32)
    expect([...sent.request.subarray(0, 3)]).toEqual([0x02, 0x03, 0])
    expect(sent.options).toEqual({ timeoutMs: 200, retries: 3, echo: 2, pace: 0 })
  })

  it('何も指定しなければ、WebHidTransportと同じ既定(500ms・1回・照合なし)', async () => {
    const { backend, transport } = await openNative()
    await transport.send(new Uint8Array([0xfe, 0x00]))
    expect(backend.sends[0].options).toEqual({ timeoutMs: 500, retries: 1, echo: 0, pace: 0 })
  })

  it('validateは見ない(関数はRustに渡せない)。照合はechoで行う', async () => {
    const { backend, transport } = await openNative()
    let called = false
    const options: SendOptions = {
      echo: 1,
      validate: () => {
        called = true
        return false
      }
    }
    await transport.send(new Uint8Array([0x01]), options)
    expect(called).toBe(false)
    expect(backend.sends[0].options.echo).toBe(1)
  })

  it('キーボードを最後まで読み込める。どの要求にも、vial.tsの照合と同じechoが付いている', async () => {
    // 偽物はechoで照合してMockTransportに渡す。echoが照合の条件とずれていれば、MockTransportが投げる
    const { backend, transport } = await openNative()
    const keyboard = await loadKeyboard(transport)
    expect(keyboard.layers).toBe(10)
    expect(backend.sends.length).toBeGreaterThan(50)
    for (const { request, options } of backend.sends) {
      expect(options.echo).toBe(echoLength([...request]))
    }
  })

  it('時間切れはTransportError(どのコマンドかを含める)。測れた往復時間は覚える', async () => {
    const { backend, transport } = await openNative()
    expect(transport.roundTripMs).toBeNull()
    backend.nextOutcomes.push({ kind: 'timeout', roundTripMs: 470 })
    const failure = transport.send(new Uint8Array([0x02, 0x03]), { echo: 2 })
    await expect(failure).rejects.toBeInstanceOf(TransportError)
    await expect(failure).rejects.toThrow('デバイスが応答しません(コマンド0x02 0x03)')
    expect(transport.roundTripMs).toBe(470)

    await transport.send(new Uint8Array([0x01]), { echo: 1 })
    expect(transport.roundTripMs).toBe(2)
  })

  it('書けない・読めない・閉じたは、TransportErrorでないError(待たずに切る)', async () => {
    const { backend, transport } = await openNative()
    backend.nextOutcomes.push({
      kind: 'failed',
      message: 'デバイスに書き込めなかった: ケーブルが抜けた'
    })
    const failure = transport.send(new Uint8Array([0x01]))
    await expect(failure).rejects.toThrow('デバイスに書き込めなかった: ケーブルが抜けた')
    await expect(failure).rejects.not.toBeInstanceOf(TransportError)
  })

  it('開く前に送ったら、TransportErrorでないError', async () => {
    const backend = new FakeNativeBackend()
    const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
    const failure = transport.send(new Uint8Array([0x01]))
    await expect(failure).rejects.toThrow('開かれていない')
    await expect(failure).rejects.not.toBeInstanceOf(TransportError)
    expect(backend.sends).toEqual([])
  })

  it('32バイトを超える要求はRustに渡さずに失敗する', async () => {
    const { backend, transport } = await openNative()
    await expect(transport.send(new Uint8Array(33))).rejects.toBeInstanceOf(TransportError)
    expect(backend.sends).toEqual([])
  })

  it('paceはRustに渡す(遅い接続での裏の確認)', async () => {
    const { backend, transport } = await openNative()
    await transport.send(new Uint8Array([0x11]), { echo: 1, pace: 3 })
    expect(backend.sends[0].options.pace).toBe(3)
  })
})

describe('NativeTransport: 読み続ける', () => {
  it('頼んだものを32バイトに詰めてRustに渡す', async () => {
    const { backend, transport } = await openNative()
    await transport.startPolling(matrixPollSpec(100), () => undefined)
    expect(backend.polls).toHaveLength(1)
    const { spec, handle } = backend.polls[0]
    expect(handle).toBe(1)
    expect(spec.request).toHaveLength(32)
    expect([...spec.request.subarray(0, 3)]).toEqual([0x02, 0x03, 0])
    expect({ ...spec, request: undefined }).toEqual({
      request: undefined,
      echo: 2,
      timeoutMs: 200,
      retries: 3,
      retryDelayMs: 100
    })
  })

  it('Rustからの知らせを、画面の形にして渡す', async () => {
    const { backend, transport } = await openNative()
    const events: PollEvent[] = []
    await transport.startPolling(matrixPollSpec(100), (event) => events.push(event))

    const data = await backend.matrixResponse()
    backend.emit({ kind: 'data', data, atMs: 12.5 })
    backend.emit({ kind: 'timeout', atMs: 300 })
    backend.emit({ kind: 'stats', atMs: 1000, stats: stats({ reads: 250, roundTripMs: 2.4 }) })
    backend.emit({ kind: 'failed', message: 'デバイスから読めなかった: 消えた' })

    expect(events[0]).toEqual({ kind: 'data', data, at: 12.5 })
    const timeout = events[1]
    expect(timeout.kind).toBe('timeout')
    if (timeout.kind !== 'timeout') return
    expect(timeout.at).toBe(300)
    expect(timeout.error).toBeInstanceOf(TransportError)
    expect(timeout.error.message).toBe('デバイスが応答しません(コマンド0x02 0x03)')
    expect(events[2]).toEqual({
      kind: 'stats',
      at: 1000,
      stats: stats({ reads: 250, roundTripMs: 2.4 })
    })
    const failed = events[3]
    expect(failed.kind).toBe('failed')
    if (failed.kind !== 'failed') return
    expect(failed.error).not.toBeInstanceOf(TransportError)
    expect(failed.error.message).toBe('デバイスから読めなかった: 消えた')
  })

  it('集計に載った往復時間を覚える(遅い接続かどうかの判断に使う)', async () => {
    const { backend, transport } = await openNative()
    await transport.startPolling(matrixPollSpec(100), () => undefined)
    backend.emit({ kind: 'stats', atMs: 1000, stats: stats({ roundTripMs: 470 }) })
    expect(transport.roundTripMs).toBe(470)
  })

  it('止めたら、Rustに番号を渡して止めさせ、以後の知らせは渡さない', async () => {
    const { backend, transport } = await openNative()
    const events: PollEvent[] = []
    const handle = await transport.startPolling(matrixPollSpec(100), (event) => events.push(event))
    const poll = backend.polls[0]
    await handle.stop()
    expect(poll.stopped).toBe(true)
    poll.onEvent({ kind: 'timeout', atMs: 5 }) // 止める前に送られて、遅れて届いたもの
    expect(events).toEqual([])
    await expect(handle.stop()).resolves.toBeUndefined() // 二重に止めても安全
  })

  it('始め直したあとで前のものを止めても、新しい方は止まらない', async () => {
    const { backend, transport } = await openNative()
    const first = await transport.startPolling(matrixPollSpec(100), () => undefined)
    const events: PollEvent[] = []
    await transport.startPolling(matrixPollSpec(100), (event) => events.push(event))
    await first.stop()
    expect(backend.activePoll()?.id).toBe(2)
    backend.emit({ kind: 'timeout', atMs: 5 })
    expect(events).toHaveLength(1)
  })

  it('閉じたら、読み続けているものの知らせはもう渡さない', async () => {
    const { backend, device, transport } = await openNative()
    const events: PollEvent[] = []
    await transport.startPolling(matrixPollSpec(100), (event) => events.push(event))
    const poll = backend.polls[0]
    await transport.close()
    expect(device.opened).toBe(false)
    expect(backend.closed).toEqual([1])
    poll.onEvent({ kind: 'timeout', atMs: 5 })
    expect(events).toEqual([])
  })

  it('開く前は読み続けられない', async () => {
    const backend = new FakeNativeBackend()
    const transport = new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue)
    await expect(transport.startPolling(matrixPollSpec(100), () => undefined)).rejects.toThrow(
      '開かれていない'
    )
  })
})

describe('照合のバイト数(echo)と、読み続ける要求', () => {
  it('VIAコマンドはコマンドIDまで、値の取得はサブIDまで、バッファはオフセットと大きさまで。0xFE系は照合しない', () => {
    expect(echoLength([0xfe, 0x00])).toBe(0)
    expect(echoLength([0x01])).toBe(1)
    expect(echoLength([0x11])).toBe(1)
    expect(echoLength([0x0c])).toBe(1)
    expect(echoLength([0x02, 0x03])).toBe(2)
    expect(echoLength([0x02, 0x02])).toBe(2)
    expect(echoLength([0x12, 0x00, 0x1c, 0x1c])).toBe(4)
    expect(echoLength([0x0e, 0x00, 0x00, 0x1c])).toBe(4)
  })

  it('応答の先頭のechoバイトが要求と同じなら自分宛て', () => {
    const request = new Uint8Array([0x12, 0x00, 0x1c, 0x1c])
    expect(matchesEcho(request, new Uint8Array([0x12, 0x00, 0x1c, 0x1c, 0xab]), 4)).toBe(true)
    expect(matchesEcho(request, new Uint8Array([0x12, 0x00, 0x00, 0x1c, 0xab]), 4)).toBe(false)
    expect(matchesEcho(request, new Uint8Array([0x99]), 0)).toBe(true)
    expect(matchesEcho(request, new Uint8Array([0x12]), 4)).toBe(false)
  })

  it('押下を読み続ける要求は、1回ずつ読むとき(getMatrixState)と同じ待ち方', async () => {
    const seen: SendOptions[] = []
    const recording: Transport = {
      label: 'rec',
      opened: true,
      open: async () => undefined,
      close: async () => undefined,
      send: async (request, options = {}) => {
        seen.push(options)
        const response = new Uint8Array(32)
        response.set(request)
        return response
      }
    }
    await getMatrixState(recording, 8, 7)
    const spec = matrixPollSpec(100)
    expect({ timeoutMs: seen[0].timeoutMs, retries: seen[0].retries, echo: seen[0].echo }).toEqual({
      timeoutMs: spec.timeoutMs,
      retries: spec.retries,
      echo: spec.echo
    })
    expect([...spec.request]).toEqual([0x02, 0x03])
  })
})

describe('答えるインターフェースを選ぶ(デスクトップ版)', () => {
  it('確認の問い合わせもRustのキューを通す(WebHIDの形の書き込みは使わない)', async () => {
    const backend = new FakeNativeBackend()
    const silent = new NativeHidDevice({ ...USB_CORNIX, path: 'bt', bluetooth: true }, backend)
    const live = new NativeHidDevice(USB_CORNIX, backend)
    backend.silent.add('bt')
    const { device, results } = await pickResponsiveDevice([asHid(silent), asHid(live)])
    expect(device).toBe(live)
    expect(results.map((r) => r.latencyMs === null)).toEqual([true, false])
    expect(backend.sends.every(({ request }) => request[0] === 0xfe && request[1] === 0x00)).toBe(
      true
    )
    // 確認したあとは閉じてある(このあとセッションが開き直す)
    expect(silent.opened).toBe(false)
    expect(live.opened).toBe(false)
  })
})
