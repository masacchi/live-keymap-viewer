/**
 * 押下の応答から、画面に描き終えるまでを測る(docs/ARCHITECTURE.md §6)。
 *
 * 図のDOMが書き換わったとき(useLayoutEffect)に呼ぶ。その時刻を「反映」とし、次のフレームの頭
 * (requestAnimationFrame)の中からsetTimeout(0)を掛ける。これはそのフレームのスタイル・レイアウト・
 * ペイントが済んだあとに走るので、その時刻を「描画」とする。ラスタライズ・GPUの分は、JSからは
 * 時刻が取れないので入らない。
 */

/**
 * 応答から描き終えるまでがこれ(ms)を超えたら捨てる。ウィンドウの枠をドラッグしているあいだなど、
 * メッセージループが止まっていた分で、描画の重さではない。
 */
export const RENDER_SAMPLE_LIMIT_MS = 1000

/** 時計・フレーム・タスク。テストで差し替える。 */
export interface PaintClock {
  now(): number
  /** 次のフレームの頭で呼ぶ(requestAnimationFrame)。 */
  requestFrame(callback: () => void): void
  /** いまのタスクのあとで呼ぶ(setTimeout 0)。フレームの中から掛けると、そのフレームを描き終えたあとに走る。 */
  afterFrame(callback: () => void): void
  /** ウィンドウが隠れているか(document.visibilityState === 'hidden')。 */
  hidden(): boolean
}

/** ブラウザの本物。window / documentには呼ばれたときに初めて触る(DOMの無いテストで読み込んでも落ちない)。 */
export const browserPaintClock: PaintClock = {
  now: () => performance.now(),
  requestFrame: (callback) => {
    window.requestAnimationFrame(callback)
  },
  afterFrame: (callback) => {
    setTimeout(callback, 0)
  },
  hidden: () => document.visibilityState === 'hidden'
}

/**
 * 図の書き換えが済んだとき(useLayoutEffect)に呼ぶ。atは応答を受けた時刻(SessionState.layersAt)。
 * 呼ばれた時刻を「反映」として覚え、次のフレームを描き終えたら`onSample(反映 - at, 描き終えた時刻 - 反映)`を呼ぶ。
 *
 * 呼ばれた時点か描き終えた時点で隠れていたら呼ばない(隠れているとフレームが来ず、戻したときに
 * 何秒・何分という値になる)。「描き終えた時刻 - at」がRENDER_SAMPLE_LIMIT_MSを超えたときも呼ばない
 * (ちょうどなら呼ぶ)。続けて呼ばれたときは、それぞれを測る。
 */
export function measurePaint(
  at: number,
  onSample: (reflectMs: number, paintMs: number) => void,
  clock: PaintClock = browserPaintClock
): void {
  if (clock.hidden()) return
  const reflected = clock.now()
  clock.requestFrame(() => {
    clock.afterFrame(() => {
      if (clock.hidden()) return
      const painted = clock.now()
      if (painted - at > RENDER_SAMPLE_LIMIT_MS) return
      onSample(reflected - at, painted - reflected)
    })
  })
}
