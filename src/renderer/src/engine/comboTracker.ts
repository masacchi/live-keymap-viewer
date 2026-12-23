/**
 * コンボが成立したかを、押しているキーと押した時刻から推測する(純粋な関数だけ)。
 *
 * ファームの中で決まることはVialから読めないので、表示のための近似(docs/ARCHITECTURE.md §4)。
 * レイヤーの判定には使わない。
 */
import type { ComboEntry } from '../keycodes/dynamicEntries'

/** 猶予時間を読めないときの値(ms)。vial-qmkもRMKも既定は50。 */
export const DEFAULT_COMBO_TERM = 50
/**
 * そろってから、最短で出しておく時間(ms)。コンボは0.1秒ほどで離すことが多く、
 * 押しているあいだだけだと読めない。
 */
export const COMBO_SHOW_MS = 800

/** 判定に使う、押しているキー(HeldKeyの一部)。 */
export interface ComboKey {
  /** 押した瞬間の、決まっていない長押しを除いたキーコード。 */
  comboRaw: number
  pressedAt: number
}

/** 出しているコンボ。 */
export interface ShownCombo {
  index: number
  output: number
  /** 構成キーの物理キー(`row,col`)。ComboEntry.keysの順。 */
  keys: readonly string[]
  /** そろった時刻(最後に押した構成キーの時刻)。 */
  firedAt: number
  /** 消す時刻。構成キーのどれかを押しているあいだはnull。 */
  until: number | null
}

const shares = (a: ShownCombo, b: ShownCombo): boolean => a.keys.some((key) => b.keys.includes(key))

/**
 * いまそろっているコンボ。キーの多い方を優先し(同数は番号順)、1つの物理キーは1つのコンボにだけ使う。
 * 最初に押したキーから最後のキーまでが、猶予時間に収まるものを成立とする(RMKの数え方)。
 */
function completeCombos(
  held: ReadonlyMap<string, ComboKey>,
  combos: readonly ComboEntry[],
  termMs: number
): ShownCombo[] {
  if (held.size === 0) return []
  const used = new Set<string>()
  const found: ShownCombo[] = []
  const ordered = [...combos].sort((a, b) => b.keys.length - a.keys.length || a.index - b.index)
  for (const combo of ordered) {
    const keys: string[] = []
    let first = Number.POSITIVE_INFINITY
    let last = Number.NEGATIVE_INFINITY
    for (const raw of combo.keys) {
      for (const [id, key] of held) {
        if (key.comboRaw !== raw || used.has(id) || keys.includes(id)) continue
        keys.push(id)
        first = Math.min(first, key.pressedAt)
        last = Math.max(last, key.pressedAt)
        break
      }
    }
    if (keys.length !== combo.keys.length || last - first > termMs) continue
    for (const id of keys) used.add(id)
    found.push({ index: combo.index, output: combo.output, keys, firedAt: last, until: null })
  }
  return found
}

/** 出しているコンボを、いまの押下と時刻に合わせる。変わらなければ`shown`をそのまま返す。 */
export function updateShownCombos({
  shown,
  held,
  combos,
  termMs,
  now
}: {
  shown: readonly ShownCombo[]
  held: ReadonlyMap<string, ComboKey>
  combos: readonly ComboEntry[]
  termMs: number
  now: number
}): readonly ShownCombo[] {
  const complete = completeCombos(held, combos, termMs)
  const next: ShownCombo[] = []
  let changed = false
  for (const combo of shown) {
    // 押し直されたら、すぐやめる(次に打った文字が、前の結果に隠れないように)
    const pressedAgain = combo.keys.some((id) => {
      const key = held.get(id)
      return key !== undefined && key.pressedAt > combo.firedAt
    })
    const replaced = complete.some((other) => other.firedAt > combo.firedAt && shares(other, combo))
    // ここまでで残るものは、押している構成キーがあれば、そろった時から押し続けている
    const holding = combo.keys.some((id) => held.has(id))
    const until = holding ? null : combo.firedAt + COMBO_SHOW_MS
    if (pressedAgain || replaced || (until !== null && until <= now)) {
      changed = true
      continue
    }
    if (until === combo.until) next.push(combo)
    else {
      next.push({ ...combo, until })
      changed = true
    }
  }
  // 残っているコンボとキーを共有するものは足さない。3つのコンボから1つ離したときに、
  // 残り2つのコンボへ戻らないように
  for (const combo of complete) {
    if (next.some((other) => shares(other, combo))) continue
    next.push(combo)
    changed = true
  }
  return changed ? next : shown
}
