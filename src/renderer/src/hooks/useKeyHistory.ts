/**
 * 押したキーの履歴を持つ(規則はlib/keyHistory.ts)。
 *
 * **いつも止まった状態で始まる。** 止めたことを忘れて出るより、流し忘れる方が害が無い。
 * 持つのはこのフックのstateにある数件だけで、保存もログもしない。止めたらその場で捨てる。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LayerEngine, LayerSnapshot } from '../engine/layerState'
import type { LabelContext, LabelMode } from '../keycodes/labels'
import {
  addHistory,
  dropExpired,
  type HistoryEntry,
  historyText,
  keysToShow,
  nextExpiry
} from '../lib/keyHistory'

const EMPTY: readonly HistoryEntry[] = []

export function useKeyHistory({
  layers,
  engine,
  labelMode,
  labelContext
}: {
  layers: LayerSnapshot
  engine: LayerEngine
  labelMode: LabelMode
  labelContext: LabelContext
}): { entries: readonly HistoryEntry[]; paused: boolean; toggle: () => void } {
  const [paused, setPaused] = useState(true)
  const [entries, setEntries] = useState(EMPTY)
  const previous = useRef(layers)

  useEffect(() => {
    const before = previous.current
    // 止めているあいだも進める(進めないと、流し始めたときに、止めているあいだに押したキーが出る)
    previous.current = layers
    if (paused || before === layers) return
    const texts = keysToShow(
      before,
      layers,
      (row, col) => engine.resolveKey(row, col, layers).effective
    ).flatMap(({ keycode, mods }) => historyText(keycode, mods, labelMode, labelContext) ?? [])
    if (texts.length === 0) return
    const now = performance.now()
    setEntries((current) => addHistory(current, texts, now))
  }, [layers, engine, labelMode, labelContext, paused])

  // いちばん古いものが消える時刻に合わせて、タイマーを1本だけ掛ける
  useEffect(() => {
    const at = nextExpiry(entries)
    if (at === null) return
    const timer = setTimeout(
      // タイマーはわずかに早く呼ばれることがある。消えずに残ると次のタイマーが掛からないので、atで消す
      () => setEntries((current) => dropExpired(current, Math.max(at, performance.now()))),
      Math.max(0, at - performance.now())
    )
    return () => clearTimeout(timer)
  }, [entries])

  const toggle = useCallback(() => {
    setEntries(EMPTY)
    setPaused((value) => !value)
  }, [])

  return { entries, paused, toggle }
}
