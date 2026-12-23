/** 配信向けの単色の背景: 図の枠と、設定パネルの選択・注意。 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ChromaKeyPicker } from '@/components/ChromaKeyPicker'
import { KeyboardFrame } from '@/components/KeyboardFrame'
import { SettingsPanel } from '@/components/SettingsPanel'

const noop = () => undefined

/** 要素の木から、要素をすべて取り出す(関数の部品は展開しない)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

describe('KeyboardFrame: flat', () => {
  const frame = (flat?: boolean) =>
    renderToStaticMarkup(
      <KeyboardFrame shownLayer={2} preview={false} flat={flat}>
        図
      </KeyboardFrame>
    )

  it('レイヤーの色を薄く敷かない(単色と混ざると、その色で抜けなくなる)。縁は残す', () => {
    expect(frame(true)).toContain('background-color:transparent')
    expect(frame(true)).not.toContain('color-mix')
    expect(frame(true)).toContain('border-color:var(--color-layer-2)')
  })

  it('渡さなければ、いまと同じ', () => {
    expect(frame()).toContain('color-mix')
    expect(frame()).toBe(frame(false))
  })
})

describe('ChromaKeyPicker(なし / 緑 / マゼンタ)', () => {
  it('選んでいるものだけaria-pressedにする', () => {
    const html = renderToStaticMarkup(<ChromaKeyPicker value="green" onChange={noop} />)
    expect(html).toMatch(/^<fieldset[^>]*aria-label="図の背景"/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>なし<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>緑<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>マゼンタ<\/button>/)
  })

  it('クリックすると、選んだものを知らせる', () => {
    const onChange = vi.fn()
    const buttons = elementsIn(ChromaKeyPicker({ value: 'off', onChange })).filter(
      (element) => typeof element.props.onClick === 'function'
    )
    for (const button of buttons) (button.props.onClick as () => void)()
    expect(onChange.mock.calls).toEqual([['off'], ['green'], ['magenta']])
  })
})

describe('SettingsPanel: 配信', () => {
  const panel = (props: Partial<Parameters<typeof SettingsPanel>[0]> = {}) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[0, 1, 2, 3, 4].map((layer) => ({ layer, how: null }))}
        names={[]}
        settings={{
          tappingTerm: 250,
          toggleShortcut: 'Ctrl+Alt+K',
          keyHeatmap: false,
          grantedDevices: [],
          showLayerTriggers: false,
          overlayOpacity: 0.6,
          overlayAutoFade: false,
          overlayFadedOpacity: 0.2,
          overlayBlur: false
        }}
        onChange={noop}
        blurSupported={false}
        {...props}
      />
    )

  it('chromaKeyを渡したときだけ、配信の節に出す', () => {
    expect(panel()).not.toContain('図の背景')
    const html = panel({ chromaKey: 'off' })
    expect(html.indexOf('図の背景')).toBeGreaterThan(html.indexOf('>配信<'))
    expect(html).not.toContain('いっしょに抜けることがあります')
  })

  it('背景に近い色のレイヤーがあれば、番号を挙げて知らせる', () => {
    expect(panel({ chromaKey: 'green' })).toContain(
      'L2の色は背景に近く、いっしょに抜けることがあります'
    )
    expect(panel({ chromaKey: 'magenta' })).toContain(
      'L3・L4の色は背景に近く、いっしょに抜けることがあります'
    )
  })

  it('色を変えてぶつからなくなれば、知らせない', () => {
    expect(panel({ chromaKey: 'green', colors: [null, null, 3] })).not.toContain(
      'いっしょに抜けることがあります'
    )
  })
})
