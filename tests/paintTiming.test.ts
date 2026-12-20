/**
 * 応答から画面に出るまでを測る(lib/paintTiming.ts、docs/ARCHITECTURE.md §6)。
 *
 * 画面の更新が済んだとき(useLayoutEffect)に呼ばれ、次のフレームの描画が済んだ時刻
 * (requestAnimationFrame → その中から掛けたsetTimeout 0)までを測る。DOMの無いところで
 * 確かめられるよう、時計・フレーム・タスクは差し替えられる。
 */
import { describe, expect, it, vi } from 'vitest'
import { measurePaint, type PaintClock, RENDER_SAMPLE_LIMIT_MS } from '@/lib/paintTiming'

/** 時計・フレーム・タスクを手で進める偽物。 */
function fakeClock() {
  const state = { t: 0, hidden: false }
  const frames: Array<() => void> = []
  const tasks: Array<() => void> = []
  const clock: PaintClock = {
    now: () => state.t,
    requestFrame: (callback) => {
      frames.push(callback)
    },
    afterFrame: (callback) => {
      tasks.push(callback)
    },
    hidden: () => state.hidden
  }
  return {
    clock,
    state,
    frames,
    tasks,
    /** 次のフレームを始める(requestAnimationFrameのコールバックを呼ぶ)。 */
    runFrame: () => {
      for (const callback of frames.splice(0)) callback()
    },
    /** フレームのあとのタスクを動かす。 */
    runTasks: () => {
      for (const callback of tasks.splice(0)) callback()
    }
  }
}

describe('measurePaint', () => {
  it('応答から反映まで(呼ばれた時刻まで)と、反映から次のフレームを描き終えるまでを渡す', () => {
    const fake = fakeClock()
    const onSample = vi.fn()
    fake.state.t = 103 // 応答は100、画面の更新が済んだのが103
    measurePaint(100, onSample, fake.clock)
    expect(onSample).not.toHaveBeenCalled()

    fake.state.t = 110 // 次のフレームが始まる
    fake.runFrame()
    expect(onSample).not.toHaveBeenCalled() // まだ描いていない
    fake.state.t = 112 // 描き終えて、次のタスク
    fake.runTasks()
    expect(onSample).toHaveBeenCalledTimes(1)
    expect(onSample).toHaveBeenCalledWith(3, 9)
  })

  it('ウィンドウが隠れていたら測らない(フレームが来ないので、戻したときに何秒にもなる)', () => {
    const fake = fakeClock()
    const onSample = vi.fn()
    fake.state.hidden = true
    measurePaint(100, onSample, fake.clock)
    expect(fake.frames).toHaveLength(0)
    fake.runFrame()
    fake.runTasks()
    expect(onSample).not.toHaveBeenCalled()
  })

  it('描き終える前に隠れたら捨てる', () => {
    const fake = fakeClock()
    const onSample = vi.fn()
    measurePaint(0, onSample, fake.clock)
    fake.state.hidden = true
    fake.state.t = 30
    fake.runFrame()
    fake.runTasks()
    expect(onSample).not.toHaveBeenCalled()
  })

  it('応答から描き終えるまでが上限(1秒)を超えたものは捨てる(ドラッグ中などで止まっていた)', () => {
    expect(RENDER_SAMPLE_LIMIT_MS).toBe(1000)
    const fake = fakeClock()
    const onSample = vi.fn()
    fake.state.t = 400
    measurePaint(0, onSample, fake.clock)
    fake.state.t = RENDER_SAMPLE_LIMIT_MS + 1
    fake.runFrame()
    fake.runTasks()
    expect(onSample).not.toHaveBeenCalled()

    // ちょうど上限なら数える
    fake.state.t = 400
    measurePaint(0, onSample, fake.clock)
    fake.state.t = RENDER_SAMPLE_LIMIT_MS
    fake.runFrame()
    fake.runTasks()
    expect(onSample).toHaveBeenCalledWith(400, RENDER_SAMPLE_LIMIT_MS - 400)
  })

  it('続けて呼ばれたら、それぞれを測る(前の分を取り消さない)', () => {
    const fake = fakeClock()
    const samples: Array<[number, number]> = []
    fake.state.t = 2
    measurePaint(0, (reflect, paint) => samples.push([reflect, paint]), fake.clock)
    fake.state.t = 6
    measurePaint(5, (reflect, paint) => samples.push([reflect, paint]), fake.clock)
    fake.state.t = 10
    fake.runFrame()
    fake.runTasks()
    expect(samples).toEqual([
      [2, 8],
      [1, 4]
    ])
  })
})
