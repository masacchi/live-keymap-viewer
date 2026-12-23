/**
 * 遅れ(読む間隔・往復・応答から反映・反映から描画)の集計と、ログの1行
 * (docs/ARCHITECTURE.md §6)。
 *
 * 押下を読むたびに呼ばれるので、値は1ms刻みの箱に数えるだけにする。値を取っておかないので、
 * 8msごとに読んでも配列は伸びず、残すときの並べ替えも無い。
 *
 * デスクトップ版では押下をRustが読むので、読む間隔と往復はRustが同じ1ms刻みの箱に数え、1秒ごとに
 * まとめて送ってくる(addReadBatch)。行の形は同じ。
 */
import type { LatencyBins, PollStats } from '../hid/transport'

/** 箱の上限(ms)。これを超える値はこの箱に数える(最大だけは正しい値を覚える)。タイムアウトの上限が2秒なので、それより先の分かれ方は要らない。 */
export const LATENCY_HISTOGRAM_MAX_MS = 2000
/** はじめの窓(ms)。接続してから、最初のLATENCY_LOG_FAST_LINES行はこの長さ。 */
export const LATENCY_LOG_MS = 60_000
/**
 * そのあとの窓(ms)。ログは500行で古い方から消えるので、いつも1分ごとに残すと、打ち続ける日に
 * 切断の理由のようなまれな出来事のログが流れてしまう。
 */
export const LATENCY_LOG_LATER_MS = 600_000
/** はじめの窓で残す行の数。実機で確かめるときにすぐ見られるように。 */
export const LATENCY_LOG_FAST_LINES = 5

/** 1ms刻みの箱に数えるだけの集計。値を取っておかない(押下を読む流れを重くしないため)。 */
export class LatencyHistogram {
  private readonly bins = new Uint32Array(LATENCY_HISTOGRAM_MAX_MS + 1)
  private total = 0
  private maximum: number | null = null

  /** Math.roundで丸め、0〜LATENCY_HISTOGRAM_MAX_MSに収めて箱を1つ増やす。最大は丸めずに覚える。 */
  add(ms: number): void {
    const bin = Math.min(LATENCY_HISTOGRAM_MAX_MS, Math.max(0, Math.round(ms)))
    this.bins[bin]++
    this.total++
    if (this.maximum === null || ms > this.maximum) this.maximum = ms
  }

  /**
   * 箱ごとの回数をまとめて足す(Rustが数えた分)。msは1ms刻みで来るが、念のためaddと同じく丸めて収める。
   * 最大は、来た最大(丸めない値)と比べて大きい方。
   */
  addBins(bins: LatencyBins): void {
    for (const [ms, count] of bins.counts) {
      const bin = Math.min(LATENCY_HISTOGRAM_MAX_MS, Math.max(0, Math.round(ms)))
      this.bins[bin] += count
      this.total += count
    }
    if (bins.max !== null && (this.maximum === null || bins.max > this.maximum)) {
      this.maximum = bins.max
    }
  }

  get count(): number {
    return this.total
  }

  /** 丸めない最大。空ならnull。 */
  get max(): number | null {
    return this.maximum
  }

  /**
   * p(0〜1)の点。小さい方から数えて、max(1, ceil(p × 個数))個目に届いた箱の値(nearest-rank)。空ならnull。
   * 箱からは平均が取れないので、2個のときの中央値は小さい方になる。
   */
  percentile(p: number): number | null {
    if (this.total === 0) return null
    const rank = Math.max(1, Math.ceil(p * this.total))
    let seen = 0
    for (let bin = 0; bin < this.bins.length; bin++) {
      seen += this.bins[bin]
      if (seen >= rank) return bin
    }
    return LATENCY_HISTOGRAM_MAX_MS
  }

  reset(): void {
    this.bins.fill(0)
    this.total = 0
    this.maximum = null
  }
}

/** 「(中央値Xms・95%点Yms・最大Zms)」。空なら括弧を付けない。 */
function summary(histogram: LatencyHistogram): string {
  const max = histogram.max
  if (max === null) return ''
  return `(中央値${histogram.percentile(0.5)}ms・95%点${histogram.percentile(0.95)}ms・最大${Math.round(max)}ms)`
}

/** 押下を読む間隔・往復・応答から反映・反映から描画を集め、窓ごとにログの1行にする。 */
export class LatencyStats {
  private readonly interval = new LatencyHistogram()
  private readonly roundTrip = new LatencyHistogram()
  private readonly reflect = new LatencyHistogram()
  private readonly paint = new LatencyHistogram()
  private changes = 0
  private switches = 0
  private windowStart: number | null = null
  private lines = 0

  /**
   * 押下を1回読んだ。intervalMsは前の要求を出してからの時間(ループの1回目はnullで、間隔には数えない)、
   * roundTripMsは要求を出してから応答を受けるまで、changedは押下が前の回から変わったか。
   */
  addRead(intervalMs: number | null, roundTripMs: number, changed: boolean): void {
    if (intervalMs !== null) this.interval.add(intervalMs)
    this.roundTrip.add(roundTripMs)
    if (changed) this.changes++
  }

  /**
   * Rustが読んだ分をまとめて足す(デスクトップ版)。往復は、変わった回と変わらなかった回を合わせて数える。
   * 読む間隔を切り替えた回数もここに載ってくる(addSwitchは呼ばない)。
   */
  addReadBatch(stats: PollStats): void {
    this.interval.addBins(stats.interval)
    this.roundTrip.addBins(stats.roundTripChanged)
    this.roundTrip.addBins(stats.roundTripUnchanged)
    this.changes += stats.changes
    this.switches += stats.switches
  }

  /** 押下が画面に出た。reflectMsは応答から反映まで、paintMsは反映から描画まで。 */
  addRender(reflectMs: number, paintMs: number): void {
    this.reflect.add(reflectMs)
    this.paint.add(paintMs)
  }

  /** 読む間隔を切り替えた。 */
  addSwitch(): void {
    this.switches++
  }

  /**
   * 窓が過ぎていれば、集めた分をログの1行にして空に戻す。最初の呼び出しは窓を始めるだけ。
   * 押下が1回も変わらなかった窓は、空に戻すだけでnullを返す(はじめの窓の行数にも数えない)。
   * 打っていないあいだは分かることが無く、残すとログが埋まるため。
   * targetMsは行に書く、いまの間隔の目標。
   */
  flushIfDue(now: number, targetMs: number): string | null {
    if (this.windowStart === null) {
      this.windowStart = now
      return null
    }
    const length = this.lines < LATENCY_LOG_FAST_LINES ? LATENCY_LOG_MS : LATENCY_LOG_LATER_MS
    if (now - this.windowStart < length) return null

    const line = this.changes > 0 ? this.format(targetMs) : null
    if (line !== null) this.lines++
    this.interval.reset()
    this.roundTrip.reset()
    this.reflect.reset()
    this.paint.reset()
    this.changes = 0
    this.switches = 0
    this.windowStart = now
    return line
  }

  private format(targetMs: number): string {
    const counted = (name: string, histogram: LatencyHistogram): string =>
      `${name} ${histogram.count}回${summary(histogram)}`
    return [
      `遅れ: ${counted('読む間隔', this.interval)} 目標${targetMs}ms・切り替え${this.switches}回`,
      `往復${summary(this.roundTrip)}`,
      counted('応答から反映', this.reflect),
      counted('反映から描画', this.paint)
    ].join(' / ')
  }
}
