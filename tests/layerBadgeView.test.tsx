/** レイヤー名だけの表示(オーバーレイ): 描いた結果と、操作パネル・設定パネルの選択。 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LayerBadge } from '@/components/LayerBadge'
import { OverlayControls } from '@/components/OverlayControls'
import { OverlayViewPicker } from '@/components/OverlayViewPicker'
import { SettingsPanel } from '@/components/SettingsPanel'

const noop = () => undefined

/** 要素の木から、要素をすべて取り出す(関数の部品は展開しない)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

const overlaySettings = {
  overlayOpacity: 0.8,
  overlayAutoFade: true,
  overlayFadedOpacity: 0.35,
  overlayBlur: false
}

describe('LayerBadge', () => {
  it('番号と名前を、そのレイヤーの色で出す', () => {
    const html = renderToStaticMarkup(<LayerBadge layer={2} name="記号" />)
    expect(html).toContain('L2')
    expect(html).toContain('記号')
    expect(html).toContain('var(--color-layer-2)')
    expect(html).toContain('layer-badge')
  })

  it('名前が無ければ番号だけ', () => {
    const html = renderToStaticMarkup(<LayerBadge layer={3} />)
    expect(html.replace(/<[^>]*>/g, '')).toBe('L3')
  })

  it('L0では何も出さない', () => {
    expect(renderToStaticMarkup(<LayerBadge layer={0} name="基本" />)).toBe('')
  })

  it('レイヤーが変わるたびに要素を作り直す(消える動きを最初から始める)', () => {
    expect(LayerBadge({ layer: 1 })?.key).toBe('1')
    expect(LayerBadge({ layer: 2 })?.key).toBe('2')
  })

  it('クリックは下に抜けるまま(data-interactiveを付けない)', () => {
    expect(renderToStaticMarkup(<LayerBadge layer={2} />)).not.toContain('data-interactive')
  })
})

describe('OverlayViewPicker(図 / 名前だけ)', () => {
  it('選んでいるものだけaria-pressedにし、レイヤーの色は使わない', () => {
    const html = renderToStaticMarkup(<OverlayViewPicker value="layer" onChange={noop} />)
    expect(html).toMatch(/^<fieldset[^>]*aria-label="見せ方"/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>図<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>名前だけ<\/button>/)
    expect(html).not.toMatch(/layer-\d/)
  })

  it('クリックすると、選んだ方を知らせる', () => {
    const onChange = vi.fn()
    const buttons = elementsIn(OverlayViewPicker({ value: 'keys', onChange })).filter(
      (element) => typeof element.props.onClick === 'function'
    )
    expect(buttons).toHaveLength(2)
    for (const button of buttons) (button.props.onClick as () => void)()
    expect(onChange.mock.calls).toEqual([['keys'], ['layer']])
  })
})

describe('OverlayControls: 見せ方の選択', () => {
  const controls = (props: Partial<Parameters<typeof OverlayControls>[0]> = {}) =>
    renderToStaticMarkup(
      <OverlayControls
        displayLayer={0}
        settings={overlaySettings}
        onChange={noop}
        blurSupported={true}
        hand="both"
        onExit={noop}
        {...props}
      />
    )

  it('図のときは、選択が増えるだけで、ほかの操作はそのまま', () => {
    const html = controls({ view: 'keys' })
    for (const text of ['見せ方', 'L0で薄く', '後ろをぼかす', '表示する手', '左上に寄せる']) {
      expect(html).toContain(text)
    }
    expect(html).toContain('ドラッグで大きさを変える')
  })

  it('名前だけのときは、図にしか効かない操作を出さない', () => {
    const html = controls({ view: 'layer' })
    for (const text of [
      'L0で薄く',
      'L0の濃さ',
      '後ろをぼかす',
      '表示する手',
      '左上に寄せる',
      '右下に寄せる',
      'ドラッグで大きさを変える'
    ]) {
      expect(html).not.toContain(text)
    }
  })

  it('名前だけのときも、図に戻す・動かす・濃さ・次のモニター・通常ウィンドウに戻すは残す', () => {
    const html = controls({ view: 'layer' })
    for (const text of [
      '見せ方',
      'ドラッグでウィンドウを移動',
      '濃さ',
      '次のモニターへ移す',
      '通常ウィンドウに戻す'
    ]) {
      expect(html).toContain(text)
    }
  })
})

describe('SettingsPanel: 見せ方の選択', () => {
  it('オーバーレイの節に出す', () => {
    const html = renderToStaticMarkup(
      <SettingsPanel
        layers={[]}
        names={[]}
        settings={{
          tappingTerm: 250,
          toggleShortcut: 'Ctrl+Alt+K',
          keyHeatmap: false,
          grantedDevices: [],
          showLayerTriggers: false,
          ...overlaySettings
        }}
        onChange={noop}
        blurSupported={false}
        view="layer"
      />
    )
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>名前だけ<\/button>/)
    expect(html.indexOf('見せ方')).toBeGreaterThan(html.indexOf('>オーバーレイ<'))
  })
})
