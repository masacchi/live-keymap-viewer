/**
 * 色トークンのうち、JSで扱うもの(レイヤーの色と、ライト / ダークの切り替え)。値そのものはstyles.cssにある。
 *
 * レイヤー色はレイヤー番号で決まるので、クラス名(`bg-layer-${n}`)にはできない
 * (Tailwindはソースに書かれたクラス名しか拾わない)。代わりにCSS変数をstyleに渡す。
 *
 * 選んだレイヤーの色は、部品に渡さず、囲む要素で`--color-layer-N`を上書きして効かせる
 * (layerColorVars)。layerColorの返す文字列が変わらないので、メモ化した部品を描き直さずに色が変わる。
 */
import type { CSSProperties } from 'react'
import { LAYER_COLOR_COUNT } from '../../../shared/settings'

export { LAYER_COLOR_COUNT }

/** 選べる色の番号。押下の黄や、ほかの色に近いものは入れない。 */
export const LAYER_COLOR_CHOICES = [0, 2, 3, 4, 5, 6] as const

/** レイヤーごとに選んだ色の番号(nullと、並びに無いレイヤーは既定)。 */
export type LayerColors = ReadonlyArray<number | null>

/** 用意している色の番号か。 */
function isColorIndex(color: number | null | undefined): color is number {
  return color != null && Number.isInteger(color) && color >= 0 && color < LAYER_COLOR_COUNT
}

/** レイヤーに割り当てた色の番号。用意していない番号なら既定(layer % LAYER_COLOR_COUNT)。 */
export function layerColorIndex(layer: number, colors: LayerColors): number {
  const picked = colors[layer]
  return isColorIndex(picked) ? picked : layer % LAYER_COLOR_COUNT
}

/**
 * 図やツールバーを囲む要素に付ける。0〜9はいつも、10以上は選んだものだけ。
 *
 * 0〜9をいつも付けるのは、`var()`が書いた要素で値に決まってから子に引き継がれるため。
 * その要素で`--layer-palette-N`を変えても、割り当て直さないと`--color-layer-N`は変わらない。
 */
export function layerColorVars(colors: LayerColors): CSSProperties {
  const vars: Record<string, string> = {}
  const assign = (layer: number): void => {
    vars[`--color-layer-${layer}`] = `var(--layer-palette-${layerColorIndex(layer, colors)})`
  }
  for (let layer = 0; layer < LAYER_COLOR_COUNT; layer++) assign(layer)
  for (let layer = LAYER_COLOR_COUNT; layer < colors.length; layer++) {
    if (isColorIndex(colors[layer])) assign(layer)
  }
  return vars as CSSProperties
}

/**
 * レイヤーnの色。10以上は、選んでいないときの色(繰り返し)をフォールバックに書く
 * (L2の色を変えても、L12は変わらないように)。
 */
export function layerColor(layer: number): string {
  if (layer < LAYER_COLOR_COUNT) return `var(--color-layer-${layer})`
  return `var(--color-layer-${layer}, var(--layer-palette-${layer % LAYER_COLOR_COUNT}))`
}

/** MediaQueryListのうち使うところ(テストで差し替えるため)。 */
export interface ColorSchemeQuery {
  readonly matches: boolean
  addEventListener(type: 'change', listener: () => void): void
  removeEventListener(type: 'change', listener: () => void): void
}

/**
 * ウィンドウの配色(`prefers-color-scheme: light`)を`data-theme`に写し、変わったら付いていく。
 * 戻り値を呼ぶとやめる。
 *
 * どちらの配色にするかはRustがウィンドウの配色で決めるので、画面は設定を読まない
 * (読み終わるまでの一瞬に、違う配色が出ないように)。
 *
 * `printing`がtrueのあいだの変化は無視する。Chromiumは印刷(PDFの書き出し)のあいだ
 * prefers-color-schemeをライトにするので、付いていくと画面まで明るくなる。
 */
export function followColorScheme(
  query: ColorSchemeQuery,
  root: { dataset: { theme?: string } },
  printing: () => boolean = () => false
): () => void {
  const apply = (): void => {
    root.dataset.theme = query.matches ? 'light' : 'dark'
  }
  const onChange = (): void => {
    if (!printing()) apply()
  }
  apply()
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
