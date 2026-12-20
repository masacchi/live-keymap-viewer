/**
 * 遅れの集計(session/latencyStats.ts、docs/ARCHITECTURE.md §6)。
 *
 * 押下を読む流れを重くしないよう、値は1ms刻みの箱に数えるだけにしてある(取っておいて並べ替えない)。
 * 点(中央値・95%点)は、小さい方から数えてその割合に届いた箱の値(nearest-rank)。
 */
import { describe, expect, it } from 'vitest'
import {
  LATENCY_HISTOGRAM_MAX_MS,
  LATENCY_LOG_FAST_LINES,
  LATENCY_LOG_LATER_MS,
  LATENCY_LOG_MS,
  LatencyHistogram,
  LatencyStats
} from '@/session/latencyStats'

describe('LatencyHistogram', () => {
  it('空なら点も最大も無い', () => {
    const histogram = new LatencyHistogram()
    expect(histogram.count).toBe(0)
    expect(histogram.percentile(0.5)).toBeNull()
    expect(histogram.max).toBeNull()
  })

  it('点は、小さい方から数えてその割合に届いた値(1〜100なら中央値50・95%点95)', () => {
    const histogram = new LatencyHistogram()
    for (let ms = 100; ms >= 1; ms--) histogram.add(ms)
    expect(histogram.count).toBe(100)
    expect(histogram.percentile(0.5)).toBe(50)
    expect(histogram.percentile(0.95)).toBe(95)
    expect(histogram.percentile(1)).toBe(100)
    expect(histogram.max).toBe(100)
  })

  it('数が少なくても、点はどれかの値になる(2個なら中央値は小さい方)', () => {
    const histogram = new LatencyHistogram()
    histogram.add(20)
    histogram.add(40)
    expect(histogram.percentile(0.5)).toBe(20)
    expect(histogram.percentile(0.95)).toBe(40)
  })

  it('1ms刻みに丸めて数える(値を取っておかない)', () => {
    const histogram = new LatencyHistogram()
    histogram.add(7.4)
    expect(histogram.percentile(0.5)).toBe(7)
    histogram.reset()
    histogram.add(7.6)
    expect(histogram.percentile(0.5)).toBe(8)
  })

  it('上限を超える値は上限の箱に数えるが、最大はそのまま覚える', () => {
    const histogram = new LatencyHistogram()
    histogram.add(5)
    histogram.add(LATENCY_HISTOGRAM_MAX_MS + 3000.4)
    expect(histogram.percentile(1)).toBe(LATENCY_HISTOGRAM_MAX_MS)
    expect(histogram.max).toBe(LATENCY_HISTOGRAM_MAX_MS + 3000.4)
  })

  it('負の値(時計の揺れ)は0として数える', () => {
    const histogram = new LatencyHistogram()
    histogram.add(-0.3)
    expect(histogram.percentile(0.5)).toBe(0)
  })

  it('reset()で空に戻る', () => {
    const histogram = new LatencyHistogram()
    histogram.add(3)
    histogram.reset()
    expect(histogram.count).toBe(0)
    expect(histogram.max).toBeNull()
    expect(histogram.percentile(0.5)).toBeNull()
  })
})

/** 窓を始めた集計。最初のflushIfDueは窓を始めるだけで、何も出さない。 */
function startedAt(at: number): LatencyStats {
  const stats = new LatencyStats()
  expect(stats.flushIfDue(at, 8)).toBeNull()
  return stats
}

describe('LatencyStats: ログの1行', () => {
  it('読む間隔・往復・応答から反映・反映から描画を1行にする', () => {
    const stats = startedAt(0)
    for (const ms of [8, 8, 9, 8, 30]) stats.addRead(ms, 3, false)
    stats.addRead(8, 4, true)
    stats.addRender(2, 9)
    stats.addRender(4, 15)
    stats.addSwitch()
    expect(stats.flushIfDue(LATENCY_LOG_MS, 8)).toBe(
      '遅れ: 読む間隔 6回(中央値8ms・95%点30ms・最大30ms) 目標8ms・切り替え1回' +
        ' / 往復(中央値3ms・95%点4ms・最大4ms)' +
        ' / 応答から反映 2回(中央値2ms・95%点4ms・最大4ms)' +
        ' / 反映から描画 2回(中央値9ms・95%点15ms・最大15ms)'
    )
  })

  it('ループで最初に読んだ回(前の要求が無い)は、間隔には数えず往復には数える', () => {
    const stats = startedAt(0)
    stats.addRead(null, 3, true)
    expect(stats.flushIfDue(LATENCY_LOG_MS, 20)).toBe(
      '遅れ: 読む間隔 0回 目標20ms・切り替え0回 / 往復(中央値3ms・95%点3ms・最大3ms)' +
        ' / 応答から反映 0回 / 反映から描画 0回'
    )
  })

  it('最大は丸めて出す', () => {
    const stats = startedAt(0)
    stats.addRead(8.4, 2.6, true)
    expect(stats.flushIfDue(LATENCY_LOG_MS, 8)).toContain(
      '読む間隔 1回(中央値8ms・95%点8ms・最大8ms) 目標8ms・切り替え0回 / 往復(中央値3ms・95%点3ms・最大3ms)'
    )
  })

  it('ログの1行は300文字に収まる(Rustのlog_reportが300文字で切る)', () => {
    const stats = startedAt(0)
    const big = LATENCY_HISTOGRAM_MAX_MS + 12_345
    for (let i = 0; i < 75_000; i++) stats.addRead(big, big, true)
    for (let i = 0; i < 99_999; i++) stats.addRender(big, big)
    for (let i = 0; i < 999; i++) stats.addSwitch()
    const line = stats.flushIfDue(LATENCY_LOG_MS, 20)
    expect(line).not.toBeNull()
    expect([...(line ?? '')].length).toBeLessThanOrEqual(300)
  })
})

describe('LatencyStats: いつ残すか', () => {
  it('決めた値', () => {
    expect(LATENCY_LOG_MS).toBe(60_000)
    expect(LATENCY_LOG_LATER_MS).toBe(600_000)
    expect(LATENCY_LOG_FAST_LINES).toBe(5)
  })

  it('窓(1分)が過ぎるまでは出さない', () => {
    const stats = startedAt(1000)
    stats.addRead(8, 3, true)
    expect(stats.flushIfDue(1000 + LATENCY_LOG_MS - 1, 8)).toBeNull()
    expect(stats.flushIfDue(1000 + LATENCY_LOG_MS, 8)).not.toBeNull()
  })

  it('出したら空に戻り、次の窓を始める', () => {
    const stats = startedAt(0)
    stats.addRead(8, 3, true)
    expect(stats.flushIfDue(LATENCY_LOG_MS, 8)).not.toBeNull()
    stats.addRead(9, 4, true)
    expect(stats.flushIfDue(LATENCY_LOG_MS * 2 - 1, 8)).toBeNull()
    expect(stats.flushIfDue(LATENCY_LOG_MS * 2, 8)).toContain(
      '読む間隔 1回(中央値9ms・95%点9ms・最大9ms) 目標8ms・切り替え0回 / 往復(中央値4ms・'
    )
  })

  it('押下が1回も変わらなかった窓は残さない(打っていないあいだにログが埋まらないように)。中身は捨てる', () => {
    const stats = startedAt(0)
    for (let i = 0; i < 100; i++) stats.addRead(30, 3, false)
    stats.addRender(1, 8)
    stats.addSwitch()
    expect(stats.flushIfDue(LATENCY_LOG_MS, 8)).toBeNull()
    // 捨てたので、次の窓には前の分が混ざらない
    stats.addRead(8, 3, true)
    expect(stats.flushIfDue(LATENCY_LOG_MS * 2, 8)).toBe(
      '遅れ: 読む間隔 1回(中央値8ms・95%点8ms・最大8ms) 目標8ms・切り替え0回' +
        ' / 往復(中央値3ms・95%点3ms・最大3ms) / 応答から反映 0回 / 反映から描画 0回'
    )
  })

  it('はじめの5行は1分ごと、そのあとは10分ごと(ログは500行で古い方から消えるので、埋めないように)', () => {
    const stats = startedAt(0)
    const loggedAt: number[] = []
    for (let t = 1000; t <= 1_600_000; t += 1000) {
      stats.addRead(1000, 3, t % 10_000 === 0)
      if (stats.flushIfDue(t, 20)) loggedAt.push(t)
    }
    expect(loggedAt).toEqual([60_000, 120_000, 180_000, 240_000, 300_000, 900_000, 1_500_000])
  })

  it('残さなかった窓は、1分ごとの5行に数えない', () => {
    const stats = startedAt(0)
    const loggedAt: number[] = []
    for (let t = 1000; t <= 1_100_000; t += 1000) {
      // 3分までは何も押さない
      stats.addRead(1000, 3, t > 180_000 && t % 10_000 === 0)
      if (stats.flushIfDue(t, 20)) loggedAt.push(t)
    }
    expect(loggedAt).toEqual([240_000, 300_000, 360_000, 420_000, 480_000, 1_080_000])
  })
})
