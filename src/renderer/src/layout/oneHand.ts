/**
 * 片手だけの表示(オーバーレイ)。左右に分かれたキーボードで、片側のキーだけを元の位置のまま描く。
 * 並べ替えたり詰めたりはしない(図の値打ちは手元のキーボードと同じ形にある。ROADMAP.md §2)。
 * 境目はキーボードごとに持たず、物理配置の隙間から求める。描画(SVG)から切り離して単体テストする。
 */
import { VIEW_PAD } from './encoderStrip'
import { type Bounds, boundsOf, keyCorners, keyId, type PhysicalKey } from './geometry'
import { knobLabelBounds } from './knobLabel'

export type HandSide = 'left' | 'right'

/** 左右の手のあいだと見なす隙間の下限(1u)。Cornix LPは0.5u、ふつうの配列の塊のあいだは0.25u。 */
export const MIN_HAND_GAP = 0.5
/** 片側に要るキーの割合の下限。離して置いたテンキーのような小さい塊を、片手と見なさない。 */
export const MIN_HAND_SHARE = 1 / 3
/** 浮動小数の誤差で、ちょうど下限の隙間を取りこぼさないための緩め。 */
const EPSILON = 1e-6

export interface HandSplit {
  /** 境目のx(1u。隙間の真ん中)。 */
  x: number
  /** 隙間の幅(1u)。 */
  gap: number
}

/** ノブの押し込みキーと、全レイヤーぶんの割り当ての文字(片手の図の範囲に、はみ出す分を入れる)。 */
export interface KnobLabelSpan {
  key: PhysicalKey
  /** 文字を伸ばす向き(キーボード全体の中央の側。KeyCapと同じ)。 */
  inward: 'left' | 'right'
  /** レイヤーごとの上下の文字。一番はみ出すもので数える。 */
  labels: ReadonlyArray<{ cw: string; ccw: string }>
}

export interface HandViewInput {
  /** 図に出すキー(レイアウトの選択で隠れているものを除いたもの)。 */
  keys: readonly PhysicalKey[]
  /** キーボード全体のキーの外接矩形(geometry.keyBounds)。両手の図の範囲で、幅の比の分母。 */
  keyBounds: Bounds
  /** 左右の境目。分かれていなければnull(両手で描く)。 */
  split: HandSplit | null
  /** 出す側。両手ならnull。 */
  side: HandSide | null
  /** ノブの押し込みキーの文字。隠れている側のものは数えない。 */
  knobLabels?: readonly KnobLabelSpan[]
  /** 1uのpx(ノブの文字の幅をuに直すのに使う)。 */
  unit: number
}

export interface HandView {
  /** 実際に片手で描く側。分かれていないか両手ならnull。 */
  side: HandSide | null
  /** 描くキー。 */
  keys: PhysicalKey[]
  /** 図の範囲(1u)。viewBoxと、図の下の帯の中央合わせに使う。両手ならkeyBoundsそのもの。 */
  bounds: Bounds
  /** 図の幅のうち、出している側の割合(両手なら1)。オーバーレイのウィンドウの幅を合わせるのに使う。 */
  widthRatio: number
}

/** 回転後のキーのx方向の範囲。 */
function spanX(key: PhysicalKey): [number, number] {
  const xs = keyCorners(key).map(([x]) => x)
  return [Math.min(...xs), Math.max(...xs)]
}

function merge(a: Bounds, b: Bounds): Bounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY)
  }
}

/** 左右に分かれていれば境目を返す。分かれていなければ(キーが2つ未満も)null。 */
export function findHandSplit(keys: readonly PhysicalKey[]): HandSplit | null {
  if (keys.length < 2) return null
  const spans = keys.map(spanX).sort((a, b) => a[0] - b[0])
  let best: HandSplit | null = null
  let reach = spans[0][1] // ここまでのキーの右端の最大
  for (let i = 1; i < spans.length; i++) {
    const [min, max] = spans[i]
    const gap = min - reach
    if (gap >= MIN_HAND_GAP - EPSILON) {
      const smaller = Math.min(i, spans.length - i) // 隙間の左にi個、右に残り
      if (smaller >= spans.length * MIN_HAND_SHARE - EPSILON && (!best || gap > best.gap)) {
        best = { x: (reach + min) / 2, gap }
      }
    }
    reach = Math.max(reach, max)
  }
  return best
}

/** キーがどちらの手か。回転後のx方向の範囲の真ん中が、境目より左なら左手。 */
export function handOf(key: PhysicalKey, split: HandSplit): HandSide {
  const [min, max] = spanX(key)
  return (min + max) / 2 < split.x ? 'left' : 'right'
}

/** その手のキーだけ(元の物理キーをそのまま返す。写しを作らない)。 */
export function keysOfHand(
  keys: readonly PhysicalKey[],
  side: HandSide,
  split: HandSplit
): PhysicalKey[] {
  return keys.filter((key) => handOf(key, split) === side)
}

/** 描くキー・図の範囲・幅の比を決める。 */
export function planHandView(input: HandViewInput): HandView {
  const { keys, keyBounds, split, side, knobLabels = [], unit } = input
  const both: HandView = { side: null, keys: [...keys], bounds: keyBounds, widthRatio: 1 }
  if (!split || !side) return both
  const shown = keysOfHand(keys, side, split)
  if (shown.length === 0) return both // レイアウトの選択で片側が全部隠れた、などのときは両手
  const ids = new Set(shown.map((k) => keyId(k.row, k.col)))
  let bounds = boundsOf(shown)
  for (const span of knobLabels) {
    if (!ids.has(keyId(span.key.row, span.key.col))) continue
    for (const labels of span.labels) {
      const box = knobLabelBounds(span.key, labels, span.inward, unit)
      if (box) bounds = merge(bounds, box)
    }
  }
  return { side, keys: shown, bounds, widthRatio: handWidthRatio(bounds, keyBounds) }
}

/** viewBoxの幅の比(余白VIEW_PADを含めて数える。viewBoxForと同じ)。1を超えない。 */
export function handWidthRatio(shown: Bounds, full: Bounds, pad = VIEW_PAD): number {
  return Math.min(1, (shown.maxX - shown.minX + 2 * pad) / (full.maxX - full.minX + 2 * pad))
}

/**
 * オーバーレイで実際に描く側。nullは両手。
 * 押下を読んでいる(ready)ときだけ片手にする。アンロック中は押すキーが隠れている側にあると押せなくなり、
 * 読み込み中とエラーも押下を読めていないので両手にする。応答待ち(stalled)はstatusがreadyのままなので
 * 戻さない(ウィンドウのドラッグ中にも起きるので、戻すとドラッグのたびに幅が跳ねる)。
 */
export function effectiveOverlayHand(state: {
  /** 設定(overlayHand)。 */
  setting: 'both' | HandSide
  overlay: boolean
  /** 左右に分かれたキーボードか(findHandSplitがnullでない)。 */
  split: boolean
  /** 接続の状態('ready'のときだけ片手にする)。 */
  status: string
}): HandSide | null {
  if (!state.overlay || !state.split || state.status !== 'ready') return null
  return state.setting === 'left' || state.setting === 'right' ? state.setting : null
}
