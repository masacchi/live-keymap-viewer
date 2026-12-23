/**
 * 押したキーの履歴(配信向け): 何を1件とするか、どんな文字で出すか、何個・何秒で消すか。
 * Reactにも時計にも触らない。
 *
 * 打った順番が残ると何を打ったかが分かるので、持つのは画面に出している数個だけにする。
 * 保存もログもしない(docs/ARCHITECTURE.md §6)。
 */
import type { HeldKey, LayerSnapshot } from '../engine/layerState'
import {
  decodeKeycode,
  type Keycode,
  MOD_ALT,
  MOD_CTRL,
  MOD_GUI,
  MOD_SHIFT,
  modifierBitsOf
} from '../keycodes/decode'
import { type LabelContext, type LabelMode, labelForKeycode } from '../keycodes/labels'
import { joinWords } from '../messages'

/** 出す数の上限。見て読める数にする。 */
export const HISTORY_MAX = 5
/** 1件を出しておく時間(ms)。 */
export const HISTORY_MS = 3000

/** idは続き番号(同じキーを続けて打っても見分ける)。atは出した時刻(ms)。 */
export interface HistoryEntry {
  id: number
  text: string
  at: number
}

/** 長押しでも何かが効くキー(LT・MT・Tap Danceなど)。押した時点では、どちらになるか決まらない。 */
const isDualRole = (key: HeldKey): boolean => key.holdLayer !== null || key.holdMods !== 0

/**
 * 前後の状態を比べ、履歴に出す候補を打った順に返す。resolveはnextのレイヤーでのキーコード。
 *
 * - ふつうのキーは、押したとき(どのレイヤーかが決まったとき)に出す
 * - 長押しと兼ねるキーは、短く押して離したときに出す。長押しに決まったら出さない
 * - 保留のまま離したキー(Permissive Hold)は、離したあとのレイヤーで解決し直して出す
 */
export function keysToShow(
  previous: LayerSnapshot,
  next: LayerSnapshot,
  resolve: (row: number, col: number) => Keycode
): Array<{ keycode: Keycode; mods: number }> {
  const shown: Array<{ keycode: Keycode; mods: number }> = []
  // 同じ位置でも、押した時刻が違えば別の押下
  for (const [id, key] of previous.held) {
    if (next.held.get(id)?.pressedAt === key.pressedAt) continue
    if (key.pending) {
      shown.push({ keycode: resolve(key.row, key.col), mods: next.mods })
    } else if (isDualRole(key) && key.heldSince === null) {
      shown.push({ keycode: key.keycode, mods: previous.mods })
    }
  }
  for (const [id, key] of next.held) {
    if (key.pending || isDualRole(key)) continue
    const before = previous.held.get(id)
    if (before?.pressedAt === key.pressedAt && !before.pending) continue
    shown.push({ keycode: key.keycode, mods: next.mods })
  }
  return shown
}

const MOD_NAMES = [
  [MOD_CTRL, 'Ctrl'],
  [MOD_SHIFT, 'Shift'],
  [MOD_ALT, 'Alt'],
  [MOD_GUI, 'Win']
] as const

/** 履歴に出す文字。文字にならないキー(空き・レイヤーの切り替え・モディファイアだけなど)はnull。 */
export function historyText(
  keycode: Keycode,
  mods: number,
  mode: LabelMode,
  context: LabelContext
): string | null {
  switch (keycode.kind) {
    case 'none':
    case 'trns':
    case 'layer':
    case 'layerMod':
    case 'oneShotMod':
      return null
    case 'mods':
      // 左右は区別しない(下位4ビットだけ)
      return historyText(keycode.inner, mods | (keycode.mods & 0x0f), mode, context)
    case 'modTap':
    case 'layerTap':
      return historyText(keycode.inner, mods, mode, context)
    case 'tapDance': {
      const entry = context.tapDance?.[keycode.index]
      if (entry) return historyText(decodeKeycode(entry.onTap), mods, mode, context)
      break
    }
  }
  if (modifierBitsOf(keycode) !== 0) return null

  const label = labelForKeycode(keycode, mode, context)
  // Shiftだけを足した記号は、出る文字で書く(「Shift+1」より「!」の方が読める)
  if (mods === MOD_SHIFT && label.shift) return label.shift
  // 1文字だけでは何か分からない名前(「右」など)には、補足を足す
  const name = label.main.length === 1 && label.sub ? joinWords(label.main, label.sub) : label.main
  const held = MOD_NAMES.filter(([bit]) => mods & bit).map(([, modName]) => `${modName}+`)
  return held.join('') + name
}

/** 後ろに足して、新しい方からHISTORY_MAX件だけ残す。足すものが無ければ、同じ配列を返す。 */
export function addHistory(
  entries: readonly HistoryEntry[],
  texts: readonly string[],
  now: number
): readonly HistoryEntry[] {
  if (texts.length === 0) return entries
  const last = entries.at(-1)?.id ?? 0
  const added = texts.map((text, i) => ({ id: last + 1 + i, text, at: now }))
  return [...entries, ...added].slice(-HISTORY_MAX)
}

/** 出してからHISTORY_MSがたったものを消す。消すものが無ければ、同じ配列を返す。 */
export function dropExpired(
  entries: readonly HistoryEntry[],
  now: number
): readonly HistoryEntry[] {
  const kept = entries.filter((entry) => entry.at + HISTORY_MS > now)
  return kept.length === entries.length ? entries : kept
}

/** 次に消す時刻。空ならnull。 */
export function nextExpiry(entries: readonly HistoryEntry[]): number | null {
  const oldest = entries[0]
  return oldest ? oldest.at + HISTORY_MS : null
}
