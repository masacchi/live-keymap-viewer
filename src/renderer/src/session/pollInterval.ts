/**
 * 押下(matrix)を読む間隔を、往復の速さで決める(docs/ARCHITECTURE.md §6)。画面の側で読み続ける
 * ブラウザとモックで使う(デスクトップ版はRustが読み続け、間隔はsrc-tauri/src/poll.rsが決める)。
 *
 * 間隔は「往復 + 残りの待ち」で、往復が目標より長ければ待たずに次を読む。往復が目標の半分より
 * 長い接続で目標を縮めても、待ちが0になるだけで読む回数は増えない。縮めて意味があるのは、
 * 往復がふだんの間隔の半分以下の接続(USB)だけ。Bluetooth(往復450ms前後)は縮めない。
 *
 * 循環を避けるため、keyboardSession.tsではなくここに定義を置く(向こうからは出し直す)。
 */

/** ふだんの間隔(ms)。vial-guiも20ms(docs/PROTOCOL.md §8)。遅い接続と、往復を測らないモックはこれ。 */
export const MATRIX_POLL_MS = 20
/** 往復が速い接続(USB)で、押下を読む間隔(ms)。 */
export const FAST_MATRIX_POLL_MS = 8
/** 往復がこれ以下(ms)なら、速い接続とみなして間隔を縮める。 */
export const FAST_LINK_ENTER_MS = 10
/** 縮めているあいだに往復がこれ以上(ms)になったら、すぐふだんの間隔に戻す。 */
export const FAST_LINK_LEAVE_MS = 30
/** ふだんの間隔に戻したあと、次に縮めるまで待つ時間(ms)。境目の近くで揺れても切り替えを減らす。 */
export const FAST_POLL_HOLD_MS = 2000

export interface PollIntervalOptions {
  /** ふだんの間隔(ms)。無ければMATRIX_POLL_MS(SessionOptions.matrixPollMsから渡す)。 */
  normalMs?: number
}

export class PollInterval {
  private readonly normalMs: number
  private isFast = false
  /** 往復を一度でも見たか。最初に決めた分は、切り替えに数えない。 */
  private seen = false
  private revertedAt = Number.NEGATIVE_INFINITY

  constructor(options: PollIntervalOptions = {}) {
    this.normalMs = options.normalMs ?? MATRIX_POLL_MS
  }

  /** いまの間隔(ms)。縮めていればFAST_MATRIX_POLL_MS、でなければふだんの間隔。 */
  get ms(): number {
    return this.isFast ? FAST_MATRIX_POLL_MS : this.normalMs
  }

  /** 縮めているか。 */
  get fast(): boolean {
    return this.isFast
  }

  /**
   * 覚えている往復時間(Transport.roundTripMs)を渡して、間隔を決め直す。切り替えたらtrue。
   * nowは戻した時刻を覚えるのに使う(セッションの時計)。
   *
   * 戻すのは待たず(往復が延びたのに縮めたままだと、待たずに要求を出し続ける)、縮めるのは
   * 戻して2秒たってから。往復を測れなくなったときも、往復を増やさない側(ふだん)に倒す。
   */
  update(roundTripMs: number | null | undefined, now: number): boolean {
    if (roundTripMs == null) return this.revert(now)
    if (!this.seen) {
      this.seen = true
      this.isFast = roundTripMs <= FAST_LINK_ENTER_MS
      return false
    }
    if (this.isFast) return roundTripMs >= FAST_LINK_LEAVE_MS ? this.revert(now) : false
    if (roundTripMs <= FAST_LINK_ENTER_MS && now - this.revertedAt >= FAST_POLL_HOLD_MS) {
      this.isFast = true
      return true
    }
    return false
  }

  private revert(now: number): boolean {
    if (!this.isFast) return false
    this.isFast = false
    this.revertedAt = now
    return true
  }
}
