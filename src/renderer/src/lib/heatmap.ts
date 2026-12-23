/**
 * 打鍵のヒートマップ。どの物理キーを何回押したかを数える(設定の「打鍵を数える」をオンにしたときだけ)。
 *
 * 数えるのはキーとレイヤーごとの回数だけで、打った順番や時刻は残さない(何を打ったかは分からない)。
 * キーボード(UID)ごとに、このPCのlocalStorageに持つ。押すたびには書かず、まとめて書く
 * (hooks/useKeyHeatmap.ts)。
 */

import type { HeldKey } from '../engine/layerState'
import { keyId, type PhysicalKey } from '../layout/geometry'
import { type HandSplit, handOf } from '../layout/oneHand'

const KEY_PREFIX = 'lkv.heatmap.'

export interface HeatmapData {
  /** 数え始めた日時(ISO)。 */
  since: string
  /** `row,col` → 押した回数(全部のレイヤーの合計)。 */
  counts: Record<string, number>
  /**
   * レイヤー番号 → `row,col` → 回数。無いこともある(合計だけを数えた保存)。合計は別に持つので、
   * ここに無い分は「レイヤーが分からない回数」になる(unknownCounts)。
   */
  layers?: Record<string, Record<string, number>>
}

export interface KeyPress {
  id: string
  layer: number
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null // 使えない環境(テストのnodeなど)
  }
}

/** `row,col` → 回数の表か。 */
function looksLikeCounts(value: unknown): value is Record<string, number> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((n) => Number.isInteger(n) && n >= 0)
  )
}

function looksLikeLayers(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.entries(value).every(
    ([layer, counts]) => /^\d+$/.test(layer) && looksLikeCounts(counts)
  )
}

function looksLikeHeatmap(value: unknown): value is HeatmapData {
  if (typeof value !== 'object' || value === null) return false
  const data = value as Partial<HeatmapData>
  return typeof data.since === 'string' && looksLikeCounts(data.counts)
}

export class HeatmapStore {
  constructor(private readonly storage: StorageLike | null = defaultStorage()) {}

  load(uid: string): HeatmapData | null {
    try {
      const raw = this.storage?.getItem(KEY_PREFIX + uid)
      if (!raw) return null
      const parsed: unknown = JSON.parse(raw)
      if (!looksLikeHeatmap(parsed)) return null
      const { layers, ...total } = parsed
      // レイヤーごとの数だけが壊れていたら、それだけを捨てる(長く数えた合計は失わない)
      return looksLikeLayers(layers) ? parsed : total
    } catch {
      return null
    }
  }

  save(uid: string, data: HeatmapData): void {
    try {
      this.storage?.setItem(KEY_PREFIX + uid, JSON.stringify(data))
    } catch {
      // 容量不足など。数えた分は次に書くときにまた試す
    }
  }

  clear(uid: string): void {
    try {
      this.storage?.removeItem(KEY_PREFIX + uid)
    } catch {
      // 消せなくても、画面の数は空に戻る
    }
  }
}

/**
 * 回数を塗りの濃さ(0〜1)にする。対数で縮める(よく押すキーは何百倍も押すので、そのままだと
 * ほかのキーがみな薄くなって違いが見えない)。押していないキーは入れない。
 */
export function heatLevels(counts: Readonly<Record<string, number>>): Map<string, number> {
  const max = Math.max(0, ...Object.values(counts))
  const levels = new Map<string, number>()
  if (max === 0) return levels
  for (const [id, count] of Object.entries(counts)) {
    if (count > 0) levels.set(id, Math.log1p(count) / Math.log1p(max))
  }
  return levels
}

/**
 * 押しているキーを前回と比べて、新しく数える打鍵を返す(押しっぱなしは1回)。
 *
 * 長押しかタップか決まるまで(pending)はレイヤーが仮なので数えず、次のどちらかで1回数える。
 * (a) 決まっていて、前回は無かったか未決だったもの
 * (b) 前回は未決で、決まる前に離されたもの。Permissive Holdでは離したこと自体で長押しに決まり、
 *     同時にheldから消えるので、離したあとの状態(layerAt)でレイヤーを引く
 */
export function newPresses(
  previous: ReadonlyMap<string, HeldKey>,
  held: ReadonlyMap<string, HeldKey>,
  layerAt: (row: number, col: number) => number
): KeyPress[] {
  const presses: KeyPress[] = []
  for (const [id, key] of held) {
    if (key.pending) continue
    const before = previous.get(id)
    if (!before || before.pending) presses.push({ id, layer: key.layer })
  }
  for (const [id, key] of previous) {
    if (key.pending && !held.has(id)) presses.push({ id, layer: layerAt(key.row, key.col) })
  }
  return presses
}

/** 打鍵を足す。数えるものが無ければ同じdataを返す(画面を描き直さなくて済むように)。 */
export function addPresses(data: HeatmapData, presses: readonly KeyPress[]): HeatmapData {
  if (presses.length === 0) return data
  const counts = { ...data.counts }
  const layers = { ...data.layers }
  for (const { id, layer } of presses) {
    counts[id] = (counts[id] ?? 0) + 1
    layers[layer] = { ...layers[layer], [id]: (layers[layer]?.[id] ?? 0) + 1 }
  }
  return { ...data, counts, layers }
}

/** nullなら合計(data.countsそのもの)、番号ならそのレイヤーの回数。 */
export function countsFor(
  data: HeatmapData,
  layer: number | null
): Readonly<Record<string, number>> {
  return layer === null ? data.counts : (data.layers?.[layer] ?? {})
}

/** 合計のうち、どのレイヤーか分からない分(0のキーは入れない)。 */
export function unknownCounts(data: HeatmapData): Record<string, number> {
  const byLayer = Object.values(data.layers ?? {})
  const unknown: Record<string, number> = {}
  for (const [id, total] of Object.entries(data.counts)) {
    const rest = byLayer.reduce((left, counts) => left - (counts[id] ?? 0), total)
    if (rest > 0) unknown[id] = rest
  }
  return unknown
}

export interface HandShare {
  left: number
  right: number
  /** 左手の割合(四捨五入)。右手は100から引く。 */
  leftPercent: number
}

/** 左右の手ごとの回数。分かれていないか、1回も押していなければnull。 */
export function handShare(
  counts: Readonly<Record<string, number>>,
  keys: readonly PhysicalKey[],
  split: HandSplit | null
): HandShare | null {
  if (!split) return null
  const sum = { left: 0, right: 0 }
  for (const key of keys) sum[handOf(key, split)] += counts[keyId(key.row, key.col)] ?? 0
  const total = sum.left + sum.right
  if (total === 0) return null
  return { ...sum, leftPercent: Math.round((sum.left / total) * 100) }
}

/** 割り当てのあるキーコードか。無効(KC_NO)と透過(KC_TRNS)は、何も割り当てていない。 */
export function isAssigned(raw: number | undefined): boolean {
  return raw !== undefined && raw !== 0x0000 && raw !== 0x0001
}

/**
 * 使っていないキーの`row,col`(keysの順)。全部(layerがnull)ではどこかのレイヤーに割り当てがあって
 * 合計0のキー、レイヤーごとではそのレイヤーに割り当てがあって0のキー。
 */
export function unusedKeys(
  keys: readonly PhysicalKey[],
  keymap: number[][][],
  data: HeatmapData,
  layer: number | null
): string[] {
  const counts = countsFor(data, layer)
  const layers = layer === null ? keymap : [keymap[layer] ?? []]
  return keys.flatMap(({ row, col }) => {
    const id = keyId(row, col)
    const unused = !counts[id] && layers.some((rows) => isAssigned(rows[row]?.[col]))
    return unused ? [id] : []
  })
}

/** 押した回数の合計。 */
export function totalPresses(counts: Readonly<Record<string, number>>): number {
  return Object.values(counts).reduce((sum, n) => sum + n, 0)
}
