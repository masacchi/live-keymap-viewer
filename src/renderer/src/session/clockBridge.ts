/**
 * 読み続ける側(Rust)の時計の時刻を、セッションの時計に直す。
 *
 * 原点が違うだけで進み方は同じ(Windowsではどちらも同じ高精度のカウンタ。Rustの`Instant`も
 * WebView2の`performance.now()`もQueryPerformanceCounterを元にしている)なので、原点の差だけを求める。
 * 差は「受け取った時刻 − 向こうの時刻」のこれまでの最小値にする。届くまでの時間(IPC)は0より大きく、
 * 最小のものが本当の差にいちばん近い。直した時刻は、受け取った時刻を超えない。
 *
 * 時刻を直すのは、エンジンに「押した時刻」として渡すため(長押しの判定時間)。ウィンドウのドラッグ中などに
 * 知らせがまとめて遅れて届いても、Rustが応答を受けた時刻で並べれば、押した間隔は崩れない。
 */
export class ClockBridge {
  private offset: number | null = null

  /** remoteMs(読み続ける側の時刻)を、receivedAt(受け取ったときのセッションの時刻)をもとに直す。 */
  toLocal(remoteMs: number, receivedAt: number): number {
    const sample = receivedAt - remoteMs
    if (this.offset === null || sample < this.offset) this.offset = sample
    return remoteMs + this.offset
  }
}
