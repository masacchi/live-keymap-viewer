/**
 * 配信向けの単色の背景(クロマキー)。通常ウィンドウの図のまわりを塗り、OBSの側で抜く。
 * オーバーレイは最前面にあって配信する本人の画面を覆うので、塗らない。
 */
import type { ChromaKey } from '../../../shared/settings'
import { type LayerColors, layerColorIndex } from './theme'

type KeyColor = Exclude<ChromaKey, 'off'>

/** 彩度がいちばん高く、画面のほかの色と離れている2色にする(青は文字の白やキーの面まで抜けかける)。 */
const BACKGROUNDS: Record<KeyColor, string> = { green: '#00ff00', magenta: '#ff00ff' }

/**
 * 背景といっしょに抜けやすい色の番号(styles.cssの--layer-palette-N)。OBSのクロマキーと同じく、
 * 明るさを除いた色の平面(CbCr)での距離を見積もり、OBSの既定(類似性400・滑らかさ80)で透けかける
 * 0.48以下になるもの。ダークとライトで同じ番号になる。レイヤーの色の値を変えたら計算し直す。
 */
const CLOSE_COLORS: Record<KeyColor, readonly number[]> = {
  green: [2, 5, 9],
  magenta: [3, 4, 6]
}

/** 図のまわりを塗る色。オフかオーバーレイならnull。 */
export function chromaBackground(key: ChromaKey, overlay: boolean): string | null {
  return key === 'off' || overlay ? null : BACKGROUNDS[key]
}

/** 背景といっしょに抜けやすい色のレイヤー(渡した順)。 */
export function chromaConflicts(
  key: ChromaKey,
  layers: readonly number[],
  colors: LayerColors
): number[] {
  if (key === 'off') return []
  return layers.filter((layer) => CLOSE_COLORS[key].includes(layerColorIndex(layer, colors)))
}
