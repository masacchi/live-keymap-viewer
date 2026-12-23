/**
 * 遅い接続で、裏の確認を押下の読み取りより後回しにする。画面の側で読むときは、押下を読んだ回数をここで数える。
 */

import type { Transport } from '../hid/transport'
import { SLOW_LINK_MS } from './roundTripStats'

/**
 * 遅い接続で、接続直後の裏の確認(キーマップの読み直し)の要求1つにつき、先に押下を何回読むか。
 * 要求は1本の列に並ぶので、間引かないと押下の読み取りと交互になり、BTでは1分ほど押下を約1秒に
 * 1回しか読めない。3回にすると、押下は0.6秒ほどに1回読め、確認は2分ほどで終わる。
 */
export const BACKGROUND_PACE_READS = 3
/** 押下を読むのを待つ上限(ms)。ポーリングが止まっていても、裏の確認が止まったままにならないように。 */
const BACKGROUND_PACE_TIMEOUT_MS = 2000

export class ReadPacer {
  /** 押下を読んだ回数。裏の確認を間引くのに使う(pacedTransport)。 */
  private matrixReads = 0
  /** 押下を読んだら起こす、待っている裏の確認。 */
  private readWaiters: Array<() => void> = []

  constructor(private readonly now: () => number) {}

  /** 押下を1回読んだ。 */
  countRead(): void {
    this.matrixReads++
    for (const wake of this.readWaiters.splice(0)) wake()
  }

  /**
   * 裏の確認に使う送り口。遅い接続(Bluetooth)では、要求の前に押下をBACKGROUND_PACE_READS回読むのを待つ。
   * 押下の読み取りが優先され、確認は時間をかけて進む(速い接続ではそのまま送る)。閉じても
   * セッションのトランスポートは閉じない。
   */
  pacedTransport(base: Transport, alive: () => boolean): Transport {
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
        if (slow) await this.waitForReads(readsAtLastSend + BACKGROUND_PACE_READS, alive)
        readsAtLastSend = this.matrixReads
        return base.send(request, options)
      }
    }
  }

  /** 押下の読んだ回数がtargetになるまで待つ。セッションが終わるか、上限の時間を過ぎたら待たない。 */
  private async waitForReads(target: number, alive: () => boolean): Promise<void> {
    const deadline = this.now() + BACKGROUND_PACE_TIMEOUT_MS
    while (this.matrixReads < target && alive() && this.now() < deadline) {
      await new Promise<void>((resolve) => {
        this.readWaiters.push(resolve)
        setTimeout(resolve, 200)
      })
    }
  }
}
