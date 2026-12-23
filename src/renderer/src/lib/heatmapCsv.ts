/**
 * ヒートマップの数をCSVにする。レイヤーとキーの組ごとに1行にする(表計算で絞り込みや集計がしやすい)。
 */
import { decodeKeycode, formatKeycode } from '../keycodes/decode'
import { keyId, type PhysicalKey } from '../layout/geometry'
import { type HandSplit, handOf } from '../layout/oneHand'
import { messages } from '../messages'
import { type HeatmapData, isAssigned, unknownCounts } from './heatmap'

/** 区切りや引用符、改行を含む欄は引用符で囲む。 */
function field(value: string | number): string {
  const text = String(value)
  return /[,"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function buildHeatmapCsv({
  data,
  keys,
  keymap,
  layerNames,
  split,
  labelOf
}: {
  data: HeatmapData
  /** 図に出ているキー(レイアウトの選択で隠れているものは除く)。 */
  keys: readonly PhysicalKey[]
  keymap: number[][][]
  layerNames: readonly string[]
  split: HandSplit | null
  /** キーの表示名(keycodes/labels.tsのkeyNameFor)。 */
  labelOf: (raw: number) => string
}): string {
  const rows: Array<Array<string | number>> = [[...messages.heatmapCsv.columns]]
  const handName = (key: PhysicalKey): string =>
    split ? messages.heatmapCsv.hands[handOf(key, split)] : ''
  // 数えたあとでキーマップのレイヤーが減っても、回数は落とさない
  const layerCount = Math.max(keymap.length, ...Object.keys(data.layers ?? {}).map((l) => +l + 1))
  for (let layer = 0; layer < layerCount; layer++) {
    for (const key of keys) {
      const raw = keymap[layer]?.[key.row]?.[key.col] ?? 0
      const count = data.layers?.[layer]?.[keyId(key.row, key.col)] ?? 0
      // 割り当てを消したキーも、数えた回数があれば残す(行の合計が全体の回数と合うように)
      if (!isAssigned(raw) && count === 0) continue
      rows.push([
        `L${layer}`,
        layerNames[layer] ?? '',
        key.row,
        key.col,
        handName(key),
        labelOf(raw),
        formatKeycode(decodeKeycode(raw)),
        count
      ])
    }
  }
  const unknown = unknownCounts(data)
  for (const key of keys) {
    const count = unknown[keyId(key.row, key.col)]
    if (!count) continue
    // レイヤーが分からないので、キーの名前はベースレイヤーのもの、キーコードは空にする
    const label = labelOf(keymap[0]?.[key.row]?.[key.col] ?? 0)
    rows.push([messages.heatmapCsv.unknown, '', key.row, key.col, handName(key), label, '', count])
  }
  // 先頭のBOMが無いと、ExcelはUTF-8と分からず日本語が文字化けする
  return `\ufeff${rows.map((row) => `${row.map(field).join(',')}\r\n`).join('')}`
}
