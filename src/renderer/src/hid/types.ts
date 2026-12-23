/** キーボードから読んだ内容の型。コマンドの読み取りと、読み込みの段取りの両方が使う。 */

import type { ComboEntry, MacroAction } from '../keycodes/dynamicEntries'
import type { HoldMode, TapDanceEntry } from '../keycodes/tapDance'

/** 定義JSONのうち、このアプリが使う部分。 */
export interface VialDefinition {
  name?: string
  matrix: { rows: number; cols: number }
  layouts: { keymap: unknown[]; labels?: unknown[] }
  customKeycodes?: Array<{ name?: string; title?: string; shortName?: string }>
  [key: string]: unknown
}

export interface UnlockStatus {
  unlocked: boolean
  inProgress: boolean
  /** アンロックのために押し続ける必要がある物理キー。 */
  keys: Array<{ row: number; col: number }>
}

export interface UnlockProgress {
  unlocked: boolean
  inProgress: boolean
  /**
   * 0に向かって減る。始まりはファームで違う(vial-qmkはVIAL_UNLOCK_COUNTER_MAX、
   * RMKはまだ押していないアンロックキーの数。docs/BLUETOOTH.md §2.5)。
   */
  counter: number
}

/** 読み込んだキーボードの全体像。 */
export interface KeyboardSnapshot {
  viaProtocol: number
  vialProtocol: number
  uid: string
  definition: VialDefinition
  /** 圧縮した定義のバイト数。キャッシュを引くときの鍵にする。 */
  definitionSize: number
  layers: number
  rows: number
  cols: number
  /** [layer][row][col]の生キーコード。 */
  keymap: number[][][]
  /** 枠の数だけ並ぶ。読んでいない枠はundefined(tapDanceToRead)。 */
  tapDance: Array<TapDanceEntry | undefined>
  /** [layer][encoder][direction]の生キーコード。 */
  encoders: number[][][]
  layoutOptions: number
  /**
   * キーボードに設定されている長押しの判定時間(ms)。読めなければnull(QMK設定が無いファーム、
   * RMKで設定していない)。nullなら、アプリの設定の値で判定する。
   */
  tappingTerm: number | null
  /** キーボードに設定されている長押しの判定のしかた。読めなければnull(既定の判定を使う)。 */
  holdMode: HoldMode | null
  /** マクロの中身(番号順)。キーマップにM(n)のキーが無ければ読まないので空。 */
  macros: MacroAction[][]
  /** 使っているコンボ(押すキーと出るキーが入っている枠だけ)。 */
  combos: ComboEntry[]
  /** コンボの猶予時間(ms)。使っているコンボが無いとき(読まない)と、読めないときはnull。 */
  comboTerm: number | null
  /** matrix stateを読めるか(vial protocolとパケットサイズの条件)。 */
  matrixTestSupported: boolean
}
