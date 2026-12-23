/**
 * 表示中の図を、画像にする材料にする(単体で開けるSVGと、PNGの大きさ)。
 *
 * 画面のSVGは、色も字の大きさもスタイルシート(CSSの変数・`color-mix()`・クラス)で決まっていて、
 * そのまま取り出すと、ほかのビューアでは黒く塗りつぶされる。そこで計算済みの値を属性に書き写す。
 * DOMのうち使うところの形だけに頼るので、ブラウザ無しでテストできる(DOMを使う側はcopyImage.ts)。
 */
import type { LayerSnapshot } from '../engine/layerState'

export interface SvgNodeLike {
  readonly nodeType: number // 1 = 要素、3 = 文字
  readonly nodeValue: string | null
  readonly childNodes: ArrayLike<SvgNodeLike>
}

export interface SvgElementLike extends SvgNodeLike {
  readonly localName: string
  readonly attributes: ArrayLike<{ readonly name: string; readonly value: string }>
}

interface StyleLike {
  getPropertyValue(name: string): string
}

const ELEMENT_NODE = 1
const TEXT_NODE = 3

/** 形と位置を決める属性。ほか(class・style・元のfillなど)は、計算済みの値に置き換わるので捨てる。 */
const KEPT_ATTRIBUTES = new Set([
  'x',
  'y',
  'width',
  'height',
  'rx',
  'cx',
  'cy',
  'r',
  'dx',
  'dy',
  'transform'
])

/** PNGの長い辺の上限(px)。 */
const MAX_IMAGE_SIDE = 4096

const hex = (channel: number): string =>
  Math.round(Math.min(255, Math.max(0, channel)))
    .toString(16)
    .padStart(2, '0')

/** 計算済みの色を、#rrggbbと不透明度に分ける。`color(srgb …)`(color-mixの結果)も読む。読めない値はそのまま。 */
export function plainColor(value: string): { color: string; opacity: number } {
  const match = /^(rgba?|color)\((.*)\)$/.exec(value.trim())
  if (!match) return { color: value, opacity: 1 }
  const [, kind, body] = match
  const parts = body.split(/[\s,/]+/).filter(Boolean)
  // color()は色の空間の名前が先頭に付き、値は0〜1
  const srgb = kind === 'color'
  if (srgb && parts.shift() !== 'srgb') return { color: value, opacity: 1 }
  const numbers = parts.map(Number)
  if (numbers.length < 3 || numbers.some(Number.isNaN)) return { color: value, opacity: 1 }
  const [r, g, b, a = 1] = numbers
  const scale = srgb ? 255 : 1
  return { color: `#${hex(r * scale)}${hex(g * scale)}${hex(b * scale)}`, opacity: a }
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const attribute = (name: string, value: string | number): string =>
  value === '' ? '' : ` ${name}="${escapeXml(String(value))}"`

const attributeOf = (element: SvgElementLike, name: string): string =>
  Array.from(element.attributes).find((item) => item.name === name)?.value ?? ''

/** 色の属性。不透明度が1でなければ分けて書く(色の書き方で不透明度を読めないビューアがある)。 */
function paint(name: 'fill' | 'stroke', value: string): string {
  if (value === '') return ''
  const { color, opacity } = plainColor(value)
  return attribute(name, color) + (opacity === 1 ? '' : attribute(`${name}-opacity`, opacity))
}

/** 計算済みの値のうち、書き写すもの。 */
function paintedAttributes(element: SvgElementLike, style: StyleLike): string {
  const value = (name: string) => style.getPropertyValue(name)
  let out = ''
  if (element.localName === 'rect' || element.localName === 'circle') {
    const stroke = value('stroke')
    out += paint('fill', value('fill')) + paint('stroke', stroke)
    if (stroke !== '' && stroke !== 'none') {
      out += attribute('stroke-width', value('stroke-width'))
      const dashes = value('stroke-dasharray')
      if (dashes !== 'none') out += attribute('stroke-dasharray', dashes)
    }
  } else if (element.localName === 'text') {
    out += paint('fill', value('fill'))
    for (const name of ['font-size', 'font-weight', 'text-anchor', 'dominant-baseline']) {
      out += attribute(name, value(name))
    }
  }
  const opacity = value('opacity')
  if (opacity !== '1') out += attribute('opacity', opacity)
  return out
}

/** 単体で開けるSVGにする。backgroundは地の色(計算済みの値)。 */
export function standaloneSvg(
  root: SvgElementLike,
  styleOf: (element: SvgElementLike) => StyleLike,
  background: string
): string {
  const children = (element: SvgElementLike): string =>
    Array.from(element.childNodes, (node) => {
      if (node.nodeType === TEXT_NODE) return escapeXml(node.nodeValue ?? '')
      return node.nodeType === ELEMENT_NODE ? write(node as SvgElementLike) : ''
    }).join('')

  const write = (element: SvgElementLike): string => {
    // キーの説明には、マクロの中身(パスワードのこともある)と押した回数が入っている。図には
    // 見えていないので、貼った人が気付かずに渡してしまわないように落とす
    if (element.localName === 'title') return ''
    const style = styleOf(element)
    if (style.getPropertyValue('display') === 'none') return ''
    const kept = Array.from(element.attributes)
      .filter(({ name }) => KEPT_ATTRIBUTES.has(name))
      .map(({ name, value }) => attribute(name, value))
      .join('')
    const name = element.localName
    const inner = children(element)
    const open = `<${name}${kept}${paintedAttributes(element, style)}`
    return inner === '' ? `${open}/>` : `${open}>${inner}</${name}>`
  }

  const viewBox = attributeOf(root, 'viewBox')
  const [x, y, width, height] = viewBox.trim().split(/\s+/).map(Number)
  const head = [
    attribute('xmlns', 'http://www.w3.org/2000/svg'),
    attribute('viewBox', viewBox),
    attribute('width', width),
    attribute('height', height),
    attribute('role', attributeOf(root, 'role')),
    attribute('aria-label', attributeOf(root, 'aria-label')),
    // フォントは名前だけを書く(日本語のフォントは数MBあるので埋め込まない)
    attribute('font-family', styleOf(root).getPropertyValue('font-family'))
  ].join('')
  // 地の色も塗る。透明のままだと、白い画面に貼ったときにダークの明るい字が読めない
  const ground =
    `<rect${attribute('x', x)}${attribute('y', y)}` +
    `${attribute('width', width)}${attribute('height', height)}${paint('fill', background)}/>`
  return `<svg${head}>${ground}${children(root)}</svg>`
}

/** PNGの大きさ。viewBoxの2倍で、長い辺は4096pxまで。 */
export function imageSize(viewBox: string, scale = 2): { width: number; height: number } {
  const [, , width, height] = viewBox.trim().split(/\s+/).map(Number)
  const fit = Math.min(scale, MAX_IMAGE_SIDE / Math.max(width, height))
  return { width: Math.round(width * fit), height: Math.round(height * fit) }
}

/** 画像として読むためのURL。CSPのimg-srcはblob:を許していないので、data:にする。 */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** 押しているキー・修飾キー・出しているコンボを外した状態(レイヤーはそのまま)。 */
export function stillLayers(layers: LayerSnapshot): LayerSnapshot {
  return { ...layers, held: new Map(), mods: 0, combos: [] }
}
