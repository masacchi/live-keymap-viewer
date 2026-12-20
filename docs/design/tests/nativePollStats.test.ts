/**
 * Rustが読み続けるときの、時刻の直し方と集計の受け取り方(docs/design/native-polling.md)。
 *
 * Rustは読むたびには画面に知らせず、1秒ごとに読む間隔と往復を1ms刻みの箱で送ってくる(PollStats)。
 * 画面はそれを遅れのログ(`遅れ:`の行)と往復のログ(`往復:`の行)に足す。行の形は、画面が1回ずつ
 * 読んでいたときと変えない。
 */
import { describe, expect, it } from 'vitest'
import type { LatencyBins, PollStats } from '@/hid/transport'
import { ClockBridge } from '@/session/clockBridge'
import {
  LATENCY_HISTOGRAM_MAX_MS,
  LATENCY_LOG_MS,
  LatencyHistogram,
  LatencyStats
} from '@/session/latencyStats'
import { RoundTripStats } from '@/session/roundTripStats'

function bins(counts: Array<[number, number]>, max: number | null): LatencyBins {
  return { counts, max }
}

const EMPTY = bins([], null)

function batch(patch: Partial<PollStats>): PollStats {
  return {
    reads: 0,
    changes: 0,
    switches: 0,
    targetMs: 4,
    roundTripMs: null,
    interval: EMPTY,
    roundTripChanged: EMPTY,
    roundTripUnchanged: EMPTY,
    ...patch
  }
}

describe('ClockBridge: Rustの時計をセッションの時計に直す', () => {
  it('受け取った時刻との差のうち、いちばん小さいものを原点の差にする', () => {
    const clock = new ClockBridge()
    // 1つ目は届くまでに5msかかった。まだそれしか分からないので、受け取った時刻に合わせる
    expect(clock.toLocal(100, 1005)).toBe(1005)
    // もっと早く届いたもの(差900)が来たら、そちらに合わせ直す
    expect(clock.toLocal(200, 1100)).toBe(1100)
    expect(clock.toLocal(150, 2000)).toBe(1050) // 遅れて届いても、向こうの時刻で並ぶ
  })

  it('直した時刻は、受け取った時刻を超えない', () => {
    const clock = new ClockBridge()
    clock.toLocal(0, 10)
    for (const [remote, received] of [
      [5, 12],
      [100, 105],
      [1000, 1000]
    ]) {
      expect(clock.toLocal(remote, received)).toBeLessThanOrEqual(received)
    }
  })
})

describe('LatencyHistogram.addBins', () => {
  it('箱ごとの回数をまとめて足す。最大は丸めない値の大きい方', () => {
    const histogram = new LatencyHistogram()
    histogram.add(3)
    histogram.addBins(
      bins(
        [
          [4, 98],
          [9, 1]
        ],
        9.4
      )
    )
    expect(histogram.count).toBe(100)
    expect(histogram.percentile(0.5)).toBe(4)
    expect(histogram.percentile(0.99)).toBe(4)
    expect(histogram.percentile(1)).toBe(9)
    expect(histogram.max).toBe(9.4)
    histogram.addBins(bins([[5, 1]], 5.2))
    expect(histogram.max).toBe(9.4)
  })

  it('上限を超える箱は上限に数え、空なら何もしない', () => {
    const histogram = new LatencyHistogram()
    histogram.addBins(EMPTY)
    expect(histogram.count).toBe(0)
    expect(histogram.max).toBeNull()
    histogram.addBins(bins([[LATENCY_HISTOGRAM_MAX_MS + 500, 2]], 2600))
    expect(histogram.percentile(0.5)).toBe(LATENCY_HISTOGRAM_MAX_MS)
    expect(histogram.max).toBe(2600)
  })
})

describe('LatencyStats.addReadBatch', () => {
  it('1回ずつ足したときと同じ行になる(行の形を変えない)', () => {
    const perRead = new LatencyStats()
    const batched = new LatencyStats()
    perRead.flushIfDue(0, 4)
    batched.flushIfDue(0, 4)

    // 4msごとに10回読み、往復は2ms、3回目で押下が変わった。1回は間隔を切り替えた
    perRead.addRead(null, 2, false)
    for (let i = 1; i < 10; i++) perRead.addRead(4, 2, i === 3)
    perRead.addSwitch()
    batched.addReadBatch(
      batch({
        reads: 10,
        changes: 1,
        switches: 1,
        interval: bins([[4, 9]], 4),
        roundTripChanged: bins([[2, 1]], 2),
        roundTripUnchanged: bins([[2, 9]], 2)
      })
    )
    perRead.addRender(1, 8)
    batched.addRender(1, 8)

    const expected = perRead.flushIfDue(LATENCY_LOG_MS, 4)
    expect(expected).toBe(
      '遅れ: 読む間隔 9回(中央値4ms・95%点4ms・最大4ms) 目標4ms・切り替え1回 / 往復(中央値2ms・95%点2ms・最大2ms) / 応答から反映 1回(中央値1ms・95%点1ms・最大1ms) / 反映から描画 1回(中央値8ms・95%点8ms・最大8ms)'
    )
    expect(batched.flushIfDue(LATENCY_LOG_MS, 4)).toBe(expected)
  })

  it('押下が変わらなかった窓は、まとめて足しても残さない', () => {
    const stats = new LatencyStats()
    stats.flushIfDue(0, 4)
    stats.addReadBatch(batch({ reads: 250, interval: bins([[4, 249]], 4.1) }))
    expect(stats.flushIfDue(LATENCY_LOG_MS, 4)).toBeNull()
  })
})

describe('RoundTripStats.addBins', () => {
  it('1回ずつ足したときと同じ行になる', () => {
    const perRead = new RoundTripStats()
    const batched = new RoundTripStats()
    for (let i = 0; i < 12; i++) perRead.add(180, true)
    for (let i = 0; i < 100; i++) perRead.add(470, false)
    for (let i = 0; i < 20; i++) perRead.add(480, false)
    batched.addBins(bins([[180, 12]], 180.4), true)
    batched.addBins(
      bins(
        [
          [470, 100],
          [480, 20]
        ],
        480.2
      ),
      false
    )
    const line = perRead.flush()
    expect(line).toBe(
      '往復: 押下が変わった回 12回(中央値180ms・最大180ms) / 変わらなかった回 120回(中央値470ms・最大480ms)'
    )
    expect(batched.flush()).toBe(line)
  })

  it('速い接続(USB)なら残さないまま', () => {
    const stats = new RoundTripStats()
    stats.addBins(bins([[2, 15000]], 2.3), false)
    expect(stats.flush()).toBeNull()
  })
})
