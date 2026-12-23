/**
 * デスクトップ版の送り口。要求はすべてRustの1本のキュー(src-tauri/src/link.rs)に並べ、押下はRustが
 * 読み続けて、変わったときだけ知らせてくる(startPolling)。
 *
 * 直列化・タイムアウト・応答の照合・往復時間に合わせたタイムアウトの延長・諦めた要求への遅れた応答を
 * 捨てる処理は、Rustの側にある(ブラウザではWebHidTransportが同じことをする)。ここは結果を
 * WebHidTransportと同じ形(時間切れはTransportError、ほかはError)に直すだけ。
 */
import { NativeHidDevice, type NativePollEvent, type NativeQueueBackend } from './nativeHid'
import {
  describeCommand,
  type PollEvent,
  type PollHandle,
  type PollSpec,
  pad,
  type SendOptions,
  type Transport,
  TransportError,
  WebHidTransport
} from './transport'

/** 開いていないときに送ったら。TransportErrorにしない(待っても直らないので、セッションはすぐ切る)。 */
const NOT_OPEN = 'デバイスが開かれていない'

export class NativeTransport implements Transport {
  /** Rustが覚えている往復時間(ms)。結果と集計に載ってくる。 */
  private roundTrip: number | null = null
  /** 読み続けているもの。閉じたら、以後の知らせは渡さない。 */
  private readonly polls = new Set<{ active: boolean }>()

  constructor(
    private readonly device: NativeHidDevice,
    private readonly queue: NativeQueueBackend
  ) {}

  get label(): string {
    return this.device.productName || 'Vial keyboard'
  }

  get opened(): boolean {
    return this.device.opened
  }

  get roundTripMs(): number | null {
    return this.roundTrip
  }

  async open(): Promise<void> {
    await this.device.open()
  }

  /** 閉じる。Rustは、送ったままの要求の応答を待ってから閉じる(src-tauri/src/hid.rsのclose)。 */
  async close(): Promise<void> {
    for (const poll of this.polls) poll.active = false
    this.polls.clear()
    await this.device.close()
  }

  async send(request: Uint8Array, options: SendOptions = {}): Promise<Uint8Array> {
    // validateは関数なのでRustに渡せない。照合はechoで行う(protocol.tsのsend()が両方を付ける)
    const { timeoutMs = 500, retries = 1, echo = 0, pace = 0 } = options
    const payload = pad(request)
    const handle = this.device.openHandle
    if (handle === null) throw new Error(NOT_OPEN)
    const outcome = await this.queue.send(handle, payload, { timeoutMs, retries, echo, pace })
    if (outcome.kind === 'failed') throw new Error(outcome.message)
    if (outcome.roundTripMs !== null) this.roundTrip = outcome.roundTripMs
    if (outcome.kind === 'timeout') throw timeoutError(payload)
    return outcome.data
  }

  async startPolling(spec: PollSpec, listener: (event: PollEvent) => void): Promise<PollHandle> {
    const handle = this.device.openHandle
    if (handle === null) throw new Error(NOT_OPEN)
    const request = pad(spec.request)
    const entry = { active: true }
    this.polls.add(entry)
    // 知らせは、番号が返るより先に届くことがある(最初の応答はすぐ来る)。entryは先に有効にしておく
    const id = await this.queue.startPolling(handle, { ...spec, request }, (event) => {
      if (!entry.active) return
      listener(this.convert(event, request))
    })
    return {
      stop: async () => {
        if (!entry.active) return
        entry.active = false
        this.polls.delete(entry)
        const current = this.device.openHandle
        if (current !== null) await this.queue.stopPolling(current, id)
      }
    }
  }

  private convert(event: NativePollEvent, request: Uint8Array): PollEvent {
    switch (event.kind) {
      case 'data':
        return { kind: 'data', data: event.data, at: event.atMs }
      case 'timeout':
        return { kind: 'timeout', at: event.atMs, error: timeoutError(request) }
      case 'failed':
        return { kind: 'failed', error: new Error(event.message) }
      case 'stats':
        if (event.stats.roundTripMs !== null) this.roundTrip = event.stats.roundTripMs
        return { kind: 'stats', at: event.atMs, stats: event.stats }
    }
  }
}

/** WebHidTransportの時間切れと同じ文言(どのコマンドで止まったかを含める)。 */
function timeoutError(payload: Uint8Array): TransportError {
  return new TransportError(`デバイスが応答しません(コマンド${describeCommand(payload)})`)
}

/**
 * デバイスに合う送り口を作る。デスクトップ版(Rustのキューを持つNativeHidDevice)ならNativeTransport、
 * ブラウザのWebHIDならWebHidTransport。接続(session/keyboardConnection.ts)と候補の確認(deviceProbe.ts)が使う。
 */
export function openTransport(device: HIDDevice): Transport {
  if (device instanceof NativeHidDevice && device.queue) {
    return new NativeTransport(device, device.queue)
  }
  return new WebHidTransport(device)
}
