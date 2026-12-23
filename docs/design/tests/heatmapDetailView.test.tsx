/** ヒートマップを詳しくする: 図の印・図の上の帯・PDFのページ。 */
import { isValidElement, type JSX, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { HeatmapBar, type HeatmapBarProps } from '@/components/HeatmapBar'
import { KeyboardView } from '@/components/KeyboardView'
import { PrintSheet } from '@/components/PrintSheet'
import { LayerEngine } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { useKeymapGuide } from '@/hooks/useKeymapGuide'
import { buildGeometry, type KeyboardGeometry } from '@/layout/geometry'
import type { HeatmapData } from '@/lib/heatmap'
import { messages } from '@/messages'

type Props = Record<string, unknown>

/** 要素の木を、展開せずに平らに並べる(フックを使わない部品を関数として呼んだ結果に使う)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Props>> {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode) => elementsIn(child))
  if (!isValidElement<Props>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

let snapshot: KeyboardSnapshot
let geometry: KeyboardGeometry
beforeAll(async () => {
  const transport = new MockTransport({ unlocked: true })
  await transport.open()
  snapshot = await loadKeyboard(transport)
  geometry = buildGeometry(snapshot.definition.layouts.keymap, {
    rows: snapshot.rows,
    cols: snapshot.cols
  })
})

describe('図: 使っていないキー', () => {
  it('使っていないキーにだけ印のクラスを付ける。ヒートマップを出していなければ付けない', () => {
    const engine = new LayerEngine({
      layers: snapshot.layers,
      rows: snapshot.rows,
      cols: snapshot.cols,
      keymap: snapshot.keymap,
      tapDance: snapshot.tapDance
    })
    const draw = (heat?: Parameters<typeof KeyboardView>[0]['heat']) =>
      renderToStaticMarkup(
        <KeyboardView
          geometry={geometry}
          snapshot={snapshot}
          engine={engine}
          layers={engine.snapshot()}
          labelMode="jis"
          heat={heat}
        />
      )
    const heat = { counts: { '0,1': 3 }, levels: new Map([['0,1', 1]]) }
    const marked = draw({ ...heat, unused: new Set(['0,2', '0,3']) })
    expect(marked.match(/key-unused/g)).toHaveLength(2)
    expect(draw(heat)).not.toContain('key-unused')
    expect(draw()).not.toContain('key-unused')
  })
})

describe('HeatmapBar(図の上の帯)', () => {
  const base: HeatmapBarProps = {
    total: 1234,
    since: new Date(2026, 8, 27),
    layer: null,
    unknown: 0,
    hands: { left: 600, right: 634, leftPercent: 49 },
    unused: 12,
    onByLayer: () => undefined,
    onSaveCsv: () => undefined,
    onHide: () => undefined
  }
  const bar = (props: Partial<HeatmapBarProps> = {}) =>
    renderToStaticMarkup(<HeatmapBar {...base} {...props} />)

  it('合計・左右の割合・使っていないキーの数を出す', () => {
    const html = bar()
    expect(html).toContain('2026/9/27から1,234回')
    expect(html).toContain('左手49% / 右手51%')
    expect(html).toContain(messages.heatmap.unused(12))
  })

  it('分かれていないキーボードでは左右を出さず、使っていないキーが無ければその欄も出さない', () => {
    const html = bar({ hands: null, unused: 0 })
    expect(html).not.toContain('左手')
    expect(html).not.toContain(messages.heatmap.unused(0))
  })

  it('全部と、図に出しているレイヤーを切り替える', () => {
    const pressed = (html: string) => html.match(/aria-pressed="true"[^>]*>([^<]*)</)?.[1]
    expect(pressed(bar())).toBe(messages.heatmap.scope.all)
    const html = bar({ layer: 2, layerName: '記号' })
    expect(pressed(html)).toBe(messages.heatmap.scope.layer)
    expect(html).toContain('L2記号')

    const onByLayer = vi.fn()
    const toggles = elementsIn(HeatmapBar({ ...base, onByLayer })).filter(
      (item) => item.props['aria-pressed'] !== undefined
    )
    for (const toggle of toggles) (toggle.props.onClick as () => void)()
    expect(onByLayer.mock.calls).toEqual([[false], [true]])
  })

  it('レイヤーを数えていなかったぶんは、レイヤーごとのときだけ断る', () => {
    expect(bar({ unknown: 1000 })).not.toContain(messages.heatmap.unknown(1000))
    expect(bar({ unknown: 1000, layer: 2 })).toContain(messages.heatmap.unknown(1000))
    expect(bar({ unknown: 0, layer: 2 })).not.toContain(messages.heatmap.unknown(0))
  })

  it('保存できないとき(ブラウザで開いたとき)は、CSVのボタンを出さない', () => {
    expect(bar()).toContain(messages.heatmap.saveCsv)
    expect(bar({ onSaveCsv: undefined })).not.toContain(messages.heatmap.saveCsv)
  })
})

describe('PDFのヒートマップのページ', () => {
  function Sheet({ heatmap }: { heatmap?: HeatmapData }): JSX.Element {
    return (
      <PrintSheet
        snapshot={snapshot}
        geometry={geometry}
        guide={useKeymapGuide(snapshot, 'jis')}
        labelMode="jis"
        names={['基本', '', '記号']}
        keyboardName="Cornix LP"
        appVersion="0.5.0"
        printedAt={new Date('2026-09-27T10:00:00+09:00')}
        heatmap={heatmap}
      />
    )
  }
  const pages = (html: string) => html.split('class="print-page"').slice(1)

  it('渡さなければ足さない', () => {
    const html = renderToStaticMarkup(<Sheet />)
    expect(pages(html)).toHaveLength(4)
    expect(html).not.toContain('key-heat')
  })

  it('最後に1ページ足し、全部の図と、レイヤーごとの回数・左右・使っていないキーを並べる', () => {
    const html = renderToStaticMarkup(
      <Sheet
        heatmap={{
          since: '2026-09-27T00:00:00.000Z',
          counts: { '0,1': 7, '4,1': 1 },
          layers: { 0: { '0,1': 3, '4,1': 1 }, 2: { '0,1': 2 } }
        }}
      />
    )
    const all = pages(html)
    expect(all).toHaveLength(5)
    const last = all.at(-1) ?? ''
    expect(last).toContain('5/5')
    expect(last).toContain(messages.print.heatmap)
    expect(last).toContain('key-heat')
    expect(last).toContain('左手75% / 右手25%') // L0
    expect(last).toContain('左手100% / 右手0%') // L2
    expect(last).toContain(messages.heatmap.unknown(2))
    expect(last).toContain(messages.print.unusedKeys)
    // ほかのページの図には重ねない
    expect(all.slice(0, -1).join('')).not.toContain('key-heat')
  })
})
