/**
 * デスクトップ版の「Rustの1本のキュー」(src-tauri/src/link.rs)の偽物。
 * tests/nativePollTransport.test.tsとtests/nativePollSession.test.tsで使う。
 *
 * 要求(send)はMockTransportのファーム模擬にそのまま答えさせる。照合はRustと同じく`echo`で行い、
 * 合わなければ(vial.tsが付けるechoが間違っていれば)MockTransportが例外を投げてテストが落ちる。
 * 読み続ける側(startPolling)は勝手には回さない。テストが`emit` / `emitMatrix`で、Rustが送るのと
 * 同じ形の知らせを流す(時刻も含めてテストが決める)。
 *
 * WebHIDの形の書き込み(write)は使われないはず(デスクトップ版の要求はすべてキューを通す)なので、
 * 呼ばれたら投げる。
 */

import { type MockOptions, MockTransport } from '@/hid/mockTransport'
import type {
  NativeHidBackend,
  NativeHidInfo,
  NativePollEvent,
  NativeQueueBackend,
  NativeSendOptions,
  NativeSendOutcome
} from '@/hid/nativeHid'
import { matchesEcho, type PollSpec } from '@/hid/transport'
import type { HidCandidate } from '../../src/shared/ipc'

export const USB_CORNIX: NativeHidInfo = {
  path: '\\\\?\\HID#VID_E118&PID_0001&MI_01#usb',
  vendorId: 0xe118,
  productId: 0x0001,
  productName: 'Cornix',
  usagePage: 0xff60,
  usage: 0x61,
  bluetooth: false
}

export interface SentRequest {
  handle: number
  request: Uint8Array
  options: NativeSendOptions
}

export interface StartedPoll {
  handle: number
  id: number
  spec: PollSpec
  onEvent: (event: NativePollEvent) => void
  /** stopPollingで止められたか(番号が合ったときだけ)。 */
  stopped: boolean
}

export class FakeNativeBackend implements NativeHidBackend {
  readonly firmware: MockTransport
  list: NativeHidInfo[] = [USB_CORNIX]
  readonly sends: SentRequest[] = []
  readonly polls: StartedPoll[] = []
  readonly closed: number[] = []
  /** Rustが覚えている往復時間として返す値(ms)。 */
  roundTripMs: number | null = 2
  /** 次の送信の結果を差し替える(先頭から1つずつ使う)。時間切れ・失敗の再現。 */
  readonly nextOutcomes: NativeSendOutcome[] = []
  /** 答えないデバイスのパス。送ると時間切れが返る。 */
  readonly silent = new Set<string>()
  /** trueを返す要求は、releaseSendsを呼ぶまで答えない(読み直しの途中を作る)。 */
  holdSend: ((request: Uint8Array) => boolean) | null = null
  private held: Array<() => void> = []
  private nextHandle = 0
  private nextPollId = 0
  private readonly paths = new Map<number, string>()

  constructor(options: MockOptions = { unlocked: true }) {
    this.firmware = new MockTransport(options)
    void this.firmware.open()
  }

  readonly queue: NativeQueueBackend = {
    send: async (handle, request, options) => {
      this.sends.push({ handle, request: request.slice(), options })
      if (!this.paths.has(handle)) return { kind: 'failed', message: 'デバイスが開かれていない' }
      if (this.holdSend?.(request)) {
        await new Promise<void>((resolve) => this.held.push(resolve))
      }
      const replaced = this.nextOutcomes.shift()
      if (replaced) return replaced
      if (this.silent.has(this.paths.get(handle) ?? '')) {
        return { kind: 'timeout', roundTripMs: null }
      }
      const echo = options.echo
      const data = await this.firmware.send(request, {
        validate: echo > 0 ? (response) => matchesEcho(request, response, echo) : undefined
      })
      return { kind: 'ok', data, roundTripMs: this.roundTripMs }
    },
    startPolling: async (handle, spec, onEvent) => {
      const id = ++this.nextPollId
      // Rustは差し替える(前のものには、以後何も送らない)
      for (const poll of this.polls) if (poll.handle === handle) poll.stopped = true
      this.polls.push({ handle, id, spec, onEvent, stopped: false })
      return id
    },
    stopPolling: async (handle, id) => {
      const poll = this.polls.find((p) => p.handle === handle && p.id === id)
      if (poll) poll.stopped = true
    }
  }

  /** いま読み続けている(止められていない)もの。 */
  activePoll(): StartedPoll | undefined {
    return this.polls.findLast((poll) => !poll.stopped)
  }

  /** Rustが送るのと同じ知らせを、いま読み続けている先へ流す。 */
  emit(event: NativePollEvent): void {
    const poll = this.activePoll()
    if (!poll) throw new Error('読み続けているものが無い')
    poll.onEvent(event)
  }

  /** ファーム模擬に押下を読ませて、その応答をdataとして流す(Rustが変化を見つけたのと同じ)。 */
  async matrixResponse(): Promise<Uint8Array> {
    return this.firmware.send(new Uint8Array([0x02, 0x03]))
  }

  async emitMatrix(atMs: number): Promise<void> {
    const data = await this.matrixResponse()
    this.emit({ kind: 'data', data, atMs })
  }

  releaseSends(): void {
    for (const resolve of this.held.splice(0)) resolve()
  }

  // --- NativeHidBackend(WebHIDの形) ---

  async devices(): Promise<NativeHidInfo[]> {
    return this.list
  }
  async remember(): Promise<void> {}
  async choose(_candidates: HidCandidate[]): Promise<string | null> {
    return null
  }
  async open(path: string): Promise<number> {
    const handle = ++this.nextHandle
    this.paths.set(handle, path)
    return handle
  }
  async write(): Promise<void> {
    throw new Error(
      'WebHIDの形の書き込みは使わない(デスクトップ版の要求はすべてRustのキューを通す)'
    )
  }
  async close(handle: number): Promise<void> {
    this.closed.push(handle)
    this.paths.delete(handle)
    for (const poll of this.polls) if (poll.handle === handle) poll.stopped = true
  }
  subscribe(): () => void {
    return () => undefined
  }
}
