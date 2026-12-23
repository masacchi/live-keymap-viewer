/** 図を画像にする: 画面のSVGを、単体で開けるSVGにするところ(DOMの代わりに、同じ形の小さな木を渡す)。 */
import { describe, expect, it } from 'vitest'
import { emptyMatrix, LayerEngine } from '@/engine/layerState'
import {
  imageSize,
  plainColor,
  type SvgElementLike,
  type SvgNodeLike,
  standaloneSvg,
  stillLayers,
  svgDataUrl
} from '@/lib/keyboardImage'

const text = (value: string): SvgNodeLike => ({ nodeType: 3, nodeValue: value, childNodes: [] })

function element(
  localName: string,
  attributes: Record<string, string>,
  childNodes: SvgNodeLike[] = []
): SvgElementLike {
  return {
    nodeType: 1,
    nodeValue: null,
    localName,
    attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
    childNodes
  }
}

/** getComputedStyleの代わり。クラスごとに、計算済みの値を返す(無いものは空)。 */
function stylesOf(byClass: Record<string, Record<string, string>>) {
  return (node: SvgElementLike) => {
    const name = Array.from(node.attributes).find((a) => a.name === 'class')?.value ?? ''
    return { getPropertyValue: (property: string) => byClass[name]?.[property] ?? '' }
  }
}

describe('plainColor(計算済みの色を、どのビューアでも読める形にする)', () => {
  it.each([
    ['rgb(18, 21, 24)', '#121518', 1],
    ['rgba(0, 0, 0, 0.5)', '#000000', 0.5],
    // color-mix()の結果は、Chromiumではこの形で返る
    ['color(srgb 1 0.5 0)', '#ff8000', 1],
    ['color(srgb 0 0 1 / 0.25)', '#0000ff', 0.25],
    ['none', 'none', 1]
  ])('%s', (value, color, opacity) => {
    expect(plainColor(value)).toEqual({ color, opacity })
  })
})

describe('standaloneSvg', () => {
  const styleOf = stylesOf({
    root: { 'font-family': '"Yu Gothic UI", sans-serif' },
    cap: {
      fill: 'rgb(29, 34, 38)',
      stroke: 'rgb(58, 66, 71)',
      'stroke-width': '1px',
      'stroke-dasharray': 'none'
    },
    skirt: { display: 'none', fill: 'rgb(1, 2, 3)' },
    band: { fill: 'rgb(61, 181, 193)', stroke: 'none', opacity: '0.9' },
    main: {
      fill: 'rgb(228, 231, 232)',
      'font-size': '20px',
      'font-weight': '600',
      'text-anchor': 'middle',
      'dominant-baseline': 'middle',
      opacity: '1'
    }
  })
  const root = element(
    'svg',
    { class: 'root', viewBox: '-10 -20 300 100', 'aria-label': 'レイヤー2のキーマップ' },
    [
      element('g', { class: 'key', transform: 'rotate(15 10 20)', style: '--heat: 3%' }, [
        element('rect', { class: 'skirt', x: '0', y: '3', width: '50', height: '50' }),
        element('rect', { class: 'cap', x: '0', y: '0', width: '50', height: '50', rx: '7' }),
        element('rect', { class: 'band', x: '2', y: '30', fill: 'var(--color-layer-2)' }),
        element('text', { class: 'main', x: '25', y: '25' }, [text('<&')]),
        element('title', {}, [text('M0: 秘密の文字列 / 押した回数 42')])
      ])
    ]
  )
  const svg = standaloneSvg(root, styleOf, 'rgb(18, 21, 24)')

  it('大きさと地の色を持ち、いちばん下に地を敷く', () => {
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    expect(svg).toContain('viewBox="-10 -20 300 100"')
    expect(svg).toMatch(/^<svg[^>]* width="300" height="100"/)
    expect(svg).toMatch(
      /^<svg[^>]*><rect x="-10" y="-20" width="300" height="100" fill="#121518"\/>/
    )
  })

  it('色と字は計算済みの値を属性に書き、CSSの変数・クラス・styleを残さない', () => {
    expect(svg).toContain('fill="#1d2226"')
    expect(svg).toContain('stroke="#3a4247"')
    expect(svg).toContain('fill="#3db5c1"')
    expect(svg).toContain('opacity="0.9"')
    expect(svg).toContain('font-size="20px"')
    expect(svg).toContain('text-anchor="middle"')
    expect(svg).toContain('font-family="&quot;Yu Gothic UI&quot;, sans-serif"')
    expect(svg).not.toMatch(/var\(|class=|style=|--heat/)
  })

  it('キーの位置と回転はそのまま、表示していないものは出さない', () => {
    expect(svg).toContain('transform="rotate(15 10 20)"')
    expect(svg).toMatch(/<rect x="0" y="0" width="50" height="50" rx="7"/)
    expect(svg).not.toContain('#010203')
  })

  it('キーの説明(マクロの中身や押した回数が入る)は出さない。文字は逃がす', () => {
    expect(svg).not.toContain('<title')
    expect(svg).not.toContain('秘密')
    expect(svg).toContain('&lt;&amp;')
  })
})

describe('PNGにする材料', () => {
  it('画面の大きさによらず図の2倍。大きすぎる図は、比を保って長い辺を4096pxに収める', () => {
    expect(imageSize('-10 -20 300 100')).toEqual({ width: 600, height: 200 })
    expect(imageSize('0 0 8192 1024')).toEqual({ width: 4096, height: 512 })
  })

  it('data:のURLにする(CSPのimg-srcはblob:を許していない)', () => {
    const url = svgDataUrl('<svg>記号 #</svg>')
    expect(url).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)
    expect(url).not.toContain('#')
    expect(decodeURIComponent(url.slice(url.indexOf(',') + 1))).toBe('<svg>記号 #</svg>')
  })
})

describe('stillLayers', () => {
  it('押しているキーと修飾キーだけを外し、出しているレイヤーはそのままにする', () => {
    const MO1 = 0x5221
    const engine = new LayerEngine({
      layers: 2,
      rows: 1,
      cols: 2,
      keymap: [[[MO1, 0x04]], [[0x01, 0x05]]],
      tapDance: []
    })
    const matrix = emptyMatrix(1, 2)
    matrix[0] = [true, false]
    const live = engine.update(matrix, 0)
    const still = stillLayers(live)
    expect(live.displayLayer).toBe(1)
    expect(still.held.size).toBe(0)
    expect(still.mods).toBe(0)
    expect(still.displayLayer).toBe(1)
    expect(still.activeLayers).toEqual(live.activeLayers)
    expect(live.held.size).toBe(1) // 元は変えない
  })
})
