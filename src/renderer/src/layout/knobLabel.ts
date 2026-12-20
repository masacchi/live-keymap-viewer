/**
 * ノブの押し込みキーに付ける、回したときの割り当ての文字の置き方。
 *
 * KeyCapが文字を描くのに使い、片手の図(layout/oneHand.ts)が文字のはみ出す範囲を数えるのに使う。
 * 同じ規則を2か所に持つと、片方だけ直したときに片手の図で文字が切れるので、ここにまとめる。
 * 文字の位置はキーキャップの矩形から決まるので、キーの隙間と厚みの値もここに置く。
 */
import { type Bounds, keyCorners, type PhysicalKey } from './geometry'

/** キーどうしの隙間(1u単位)。キーはこの半分ずつ内側に描く。 */
export const KEY_GAP = 0.08
/** キーの厚みとして下に覗かせる縁(px)。押したときの沈み(styles.cssの.key-body)より少し深く。 */
export const KEY_SKIRT = 3
/** ノブの割り当ての文字の大きさ(px)。styles.cssの.encoder-labelと揃える。 */
export const KNOB_FONT = 13
/** ノブの割り当ての文字の縦中心を、キーの縁(下は厚みの縁)からどれだけ離すか(px)。 */
export const KNOB_LABEL_OFFSET = 11

/** おおよその文字幅。全角(矢印を含む)は字の大きさ、半角はその6割として数える。KeyCapの文字すべてに使う。 */
export function capTextWidth(text: string, fontSize: number): number {
  let width = 0
  for (const ch of text) width += /[←-⇿　-鿿＀-￯]/.test(ch) ? fontSize : fontSize * 0.6
  return width
}

export interface KnobLabelPlacement {
  /** 文字の基準のx(px)。 */
  x: number
  /** 揃え方。middleはキーの真上・真下に中央揃え。 */
  anchor: 'middle' | 'start' | 'end'
}

/**
 * 割り当ての文字の横の置き方。キーの幅(+隙間)に収まればキーの真ん中、収まらなければ図の中央の側(inward)へ
 * 伸ばす(外側は隣のキーとぶつかりやすい)。capX / capWidthはキーキャップの矩形(px。隙間を除いたもの)。
 */
export function placeKnobLabel(
  text: string,
  capX: number,
  capWidth: number,
  inward: 'left' | 'right',
  unit: number
): KnobLabelPlacement {
  if (capTextWidth(text, KNOB_FONT) <= capWidth + KEY_GAP * unit) {
    return { x: capX + capWidth / 2, anchor: 'middle' }
  }
  return inward === 'left' ? { x: capX + capWidth, anchor: 'end' } : { x: capX, anchor: 'start' }
}

/**
 * ノブの押し込みキーに付ける上下の文字が占める範囲(1u単位)。傾いたキーでは、文字の矩形を同じだけ回した
 * 外接矩形。縦は文字の中心(KeyCapと同じ位置)から上下にKNOB_FONTの半分。空の文字は数えず、どちらも空ならnull。
 */
export function knobLabelBounds(
  key: PhysicalKey,
  labels: { cw: string; ccw: string },
  inward: 'left' | 'right',
  unit: number
): Bounds | null {
  const capX = (key.x + KEY_GAP / 2) * unit
  const capY = (key.y + KEY_GAP / 2) * unit
  const capWidth = (key.width - KEY_GAP) * unit
  const capHeight = (key.height - KEY_GAP) * unit
  const rows: Array<[string, number]> = [
    [labels.cw, capY - KNOB_LABEL_OFFSET], // 右回りはキーの上
    [labels.ccw, capY + capHeight + KEY_SKIRT + KNOB_LABEL_OFFSET] // 左回りは厚みの縁の下
  ]
  let result: Bounds | null = null
  for (const [text, centerY] of rows) {
    if (text === '') continue
    const width = capTextWidth(text, KNOB_FONT)
    const { x, anchor } = placeKnobLabel(text, capX, capWidth, inward, unit)
    const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x
    // 文字の矩形を、キーと同じ中心・角度で回す(KeyCapはキーの<g>ごと回している)
    for (const [px, py] of keyCorners({
      x: left / unit,
      y: (centerY - KNOB_FONT / 2) / unit,
      width: width / unit,
      height: KNOB_FONT / unit,
      rotationAngle: key.rotationAngle,
      rotationX: key.rotationX,
      rotationY: key.rotationY
    })) {
      result = result
        ? {
            minX: Math.min(result.minX, px),
            minY: Math.min(result.minY, py),
            maxX: Math.max(result.maxX, px),
            maxY: Math.max(result.maxY, py)
          }
        : { minX: px, minY: py, maxX: px, maxY: py }
    }
  }
  return result
}
