/** レイヤーの色を選ぶ部品(LayerColorPicker)と、設定パネル・PDFの1枚への組み込み。 */
import { isValidElement, type JSX, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { LayerColorPicker } from '@/components/LayerColorPicker'
import { PrintSheet } from '@/components/PrintSheet'
import { SettingsPanel } from '@/components/SettingsPanel'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { useKeymapGuide } from '@/hooks/useKeymapGuide'
import { buildGeometry } from '@/layout/geometry'
import { LAYER_COLOR_CHOICES } from '@/lib/theme'
import { messages } from '@/messages'

const noop = () => undefined

type Props = Record<string, unknown>

/** 要素の木を、展開せずに平らに並べる(フックを使わない部品を関数として呼んだ結果に使う)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Props>> {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode) => elementsIn(child))
  if (!isValidElement<Props>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

describe('LayerColorPicker', () => {
  const picker = (props: Partial<Parameters<typeof LayerColorPicker>[0]> = {}) =>
    renderToStaticMarkup(
      <LayerColorPicker layer={2} colors={[]} layers={[0, 1, 2, 3]} onPick={noop} {...props} />
    )
  const swatch = (color: number, usedBy: number[] = []) =>
    `aria-label="${messages.layerColor.swatch(messages.layerColor.names[color] ?? '', usedBy)}"`

  it('選べる色を1つのまとまりに並べ、いまの色だけaria-pressedにする', () => {
    const html = picker()
    expect(html).toContain(`aria-label="${messages.layerColor.pick(2)}"`)
    expect(html.match(/aria-pressed=/g)).toHaveLength(LAYER_COLOR_CHOICES.length)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    // 見本は、レイヤーへの割り当てではなく色そのものを出す
    for (const color of LAYER_COLOR_CHOICES) {
      expect(html).toContain(`background-color:var(--layer-palette-${color})`)
    }
    expect(html).not.toContain('--color-layer-')
  })

  it('ほかのレイヤーが使っている色は、選べるままにして、どのレイヤーかを添える', () => {
    // L0は灰、L3は紫(既定)。L1は緑を選んでいる
    const html = picker({ colors: [null, 5] })
    expect(html).toContain(swatch(0, [0]))
    expect(html).toContain(swatch(3, [3]))
    expect(html).toContain(swatch(5, [1]))
    expect(html).toContain(swatch(2)) // 自分だけが使っている色には添えない
    expect(html).toContain(swatch(4))
    expect(messages.layerColor.swatch('緑', [1, 3])).toBe('緑(L1・L3で使用中)')
    expect(messages.layerColor.swatch('緑', [])).toBe('緑')
    // disabledになり得るのは「既定に戻す」だけ
    expect(picker({ colors: [null, 5, 5] })).not.toContain('disabled=""')
  })

  it('クリックした色を知らせる。「既定に戻す」はnull', () => {
    const onPick = vi.fn()
    const buttons = elementsIn(
      LayerColorPicker({ layer: 2, colors: [null, null, 5], layers: [0, 2], onPick })
    ).filter((element) => typeof element.props.onClick === 'function')
    expect(buttons).toHaveLength(LAYER_COLOR_CHOICES.length + 1)
    for (const button of buttons) (button.props.onClick as () => void)()
    expect(onPick.mock.calls).toEqual([...LAYER_COLOR_CHOICES.map((color) => [color]), [null]])
  })

  it('選んでいなければ「既定に戻す」は押せない', () => {
    expect(picker()).toContain('disabled=""')
    expect(picker()).toContain(messages.layerColor.reset)
  })

  it('既定の色が選べない色(L1)でも、どれも選んでいないとして出す', () => {
    expect(picker({ layer: 1 })).not.toContain('aria-pressed="true"')
  })
})

describe('SettingsPanel: レイヤーの色', () => {
  const panel = (props: Partial<Parameters<typeof SettingsPanel>[0]> = {}) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[
          { layer: 0, how: null },
          { layer: 2, how: 'Space長押し' }
        ]}
        names={[]}
        onRename={noop}
        settings={{
          tappingTerm: 200,
          toggleShortcut: 'Ctrl+Alt+K',
          keyHeatmap: false,
          grantedDevices: [],
          overlayOpacity: 0.6,
          overlayAutoFade: false,
          overlayFadedOpacity: 0.2,
          overlayBlur: false,
          showLayerTriggers: false
        }}
        onChange={noop}
        blurSupported={false}
        {...props}
      />
    )

  it('名前の欄の横の番号が、色を選ぶボタンになる。開くまでは色を並べない', () => {
    const html = panel({ onColor: noop })
    for (const layer of [0, 2]) {
      const button = html.match(
        new RegExp(`<button[^>]*aria-label="${messages.layerColor.pick(layer)}"[^>]*>`)
      )?.[0]
      expect(button).toContain('aria-expanded="false"')
      expect(button).toContain(`background-color:var(--color-layer-${layer})`)
    }
    expect(html).not.toContain('--layer-palette-')
  })

  it('保存できないとき(onColorが無い)は、ボタンにしない', () => {
    const html = panel()
    expect(html).not.toContain(messages.layerColor.pick(2))
    expect(html).toContain('background-color:var(--color-layer-2)')
  })
})

describe('印刷用の1枚: レイヤーの色', () => {
  let snapshot: KeyboardSnapshot
  beforeAll(async () => {
    const transport = new MockTransport({ unlocked: true })
    await transport.open()
    snapshot = await loadKeyboard(transport)
  })

  function Sheet({ colors }: { colors?: ReadonlyArray<number | null> }): JSX.Element {
    return (
      <PrintSheet
        snapshot={snapshot}
        geometry={buildGeometry(snapshot.definition.layouts.keymap, {
          rows: snapshot.rows,
          cols: snapshot.cols
        })}
        guide={useKeymapGuide(snapshot, 'jis')}
        labelMode="jis"
        names={[]}
        colors={colors}
        keyboardName="Cornix LP"
        appVersion="0.2.0"
        printedAt={new Date('2026-09-27T10:00:00+09:00')}
      />
    )
  }
  /** いちばん外の要素の開始タグ。 */
  const root = (html: string) => html.slice(0, html.indexOf('>') + 1)

  it('選んだ色を、.print-sheet自身に割り当てる(配色もここで上書きしているため)', () => {
    const tag = root(renderToStaticMarkup(<Sheet colors={[null, null, 5]} />))
    expect(tag).toContain('class="print-sheet"')
    expect(tag).toContain('--color-layer-2:var(--layer-palette-5)')
    expect(tag).toContain('--color-layer-3:var(--layer-palette-3)')
  })

  it('選んでいなくても割り当てる(無いと、画面の暗い側の色を引き継ぐ)', () => {
    const tag = root(renderToStaticMarkup(<Sheet />))
    expect(tag).toContain('--color-layer-2:var(--layer-palette-2)')
  })
})
