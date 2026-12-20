/**
 * 押下を読む間隔の決め方(session/pollInterval.ts、docs/ARCHITECTURE.md §6)。
 *
 * 往復が速い接続(USB)だけ間隔を縮める。遅い接続(Bluetooth)と、往復を測らないモックは
 * ふだんの20msのまま(往復を増やさない。ROADMAP.md §2)。
 */
import { describe, expect, it } from 'vitest'
import {
  FAST_LINK_ENTER_MS,
  FAST_LINK_LEAVE_MS,
  FAST_MATRIX_POLL_MS,
  FAST_POLL_HOLD_MS,
  MATRIX_POLL_MS,
  PollInterval
} from '@/session/pollInterval'

describe('PollInterval: 決めた値', () => {
  it('値を変えるなら、設計書(§3.2)の理由も直す', () => {
    expect(MATRIX_POLL_MS).toBe(20)
    expect(FAST_MATRIX_POLL_MS).toBe(8)
    expect(FAST_LINK_ENTER_MS).toBe(10)
    expect(FAST_LINK_LEAVE_MS).toBe(30)
    expect(FAST_POLL_HOLD_MS).toBe(2000)
  })
})

describe('PollInterval', () => {
  it('はじめはふだんの間隔', () => {
    const poll = new PollInterval()
    expect(poll.ms).toBe(MATRIX_POLL_MS)
    expect(poll.fast).toBe(false)
  })

  it('往復を測っていない(モック・まだ応答が無い)ならふだんの間隔のまま', () => {
    const poll = new PollInterval()
    expect(poll.update(undefined, 0)).toBe(false)
    expect(poll.update(null, 10)).toBe(false)
    expect(poll.ms).toBe(MATRIX_POLL_MS)
    expect(poll.fast).toBe(false)
  })

  it('往復が速ければ(USB)、最初の1回から縮める。最初に決めた分は切り替えに数えない', () => {
    const poll = new PollInterval()
    expect(poll.update(3, 0)).toBe(false)
    expect(poll.fast).toBe(true)
    expect(poll.ms).toBe(FAST_MATRIX_POLL_MS)
  })

  it('境目ちょうど(10ms)なら縮める', () => {
    const poll = new PollInterval()
    poll.update(FAST_LINK_ENTER_MS, 0)
    expect(poll.ms).toBe(FAST_MATRIX_POLL_MS)
  })

  it('遅い接続(Bluetooth)では縮めない(往復を増やさない)', () => {
    const poll = new PollInterval()
    for (let t = 0; t <= 60_000; t += 470) {
      expect(poll.update(470, t)).toBe(false)
      expect(poll.ms).toBe(MATRIX_POLL_MS)
    }
  })

  it('境目のあいだ(10〜30ms)では、いまの間隔を保つ', () => {
    const fast = new PollInterval()
    fast.update(3, 0)
    expect(fast.update(25, 100)).toBe(false)
    expect(fast.update(FAST_LINK_LEAVE_MS - 0.1, 200)).toBe(false)
    expect(fast.ms).toBe(FAST_MATRIX_POLL_MS)

    const normal = new PollInterval()
    normal.update(25, 0)
    expect(normal.update(FAST_LINK_ENTER_MS + 0.5, 10_000)).toBe(false)
    expect(normal.ms).toBe(MATRIX_POLL_MS)
  })

  it('速い間隔のあいだに往復が延びたら、待たずにすぐ戻す', () => {
    const poll = new PollInterval()
    poll.update(3, 0)
    expect(poll.update(FAST_LINK_LEAVE_MS, 50)).toBe(true)
    expect(poll.fast).toBe(false)
    expect(poll.ms).toBe(MATRIX_POLL_MS)
  })

  it('戻したあとは、往復が速く戻っても2秒は縮めない(境目でばたつかないように)', () => {
    const poll = new PollInterval()
    poll.update(3, 0)
    poll.update(60, 1000) // 一瞬詰まった
    expect(poll.update(3, 1001)).toBe(false)
    expect(poll.update(3, 1000 + FAST_POLL_HOLD_MS - 1)).toBe(false)
    expect(poll.ms).toBe(MATRIX_POLL_MS)
    expect(poll.update(3, 1000 + FAST_POLL_HOLD_MS)).toBe(true)
    expect(poll.ms).toBe(FAST_MATRIX_POLL_MS)
  })

  it('縮めるのは待ちだけで、縮めたあと戻すのは待たない(続けて詰まったらすぐ戻る)', () => {
    const poll = new PollInterval()
    poll.update(3, 0)
    poll.update(60, 1000)
    poll.update(3, 1000 + FAST_POLL_HOLD_MS) // 縮めた
    expect(poll.update(45, 1000 + FAST_POLL_HOLD_MS + 1)).toBe(true) // すぐ戻す
    expect(poll.ms).toBe(MATRIX_POLL_MS)
  })

  it('速い間隔のあいだに往復が測れなくなったら、ふだんの間隔に倒す', () => {
    const poll = new PollInterval()
    poll.update(3, 0)
    expect(poll.update(null, 10)).toBe(true)
    expect(poll.ms).toBe(MATRIX_POLL_MS)
  })

  it('ふだんの間隔は変えられる(SessionOptions.matrixPollMs)', () => {
    const poll = new PollInterval({ normalMs: 25 })
    expect(poll.ms).toBe(25)
    poll.update(3, 0)
    expect(poll.ms).toBe(FAST_MATRIX_POLL_MS)
    poll.update(470, 10)
    expect(poll.ms).toBe(25)
  })
})
