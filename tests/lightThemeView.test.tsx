/** 配色の選択(ThemePicker)と設定パネルへの組み込み、ライトでも読める主ボタン。 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPanel } from '@/components/SettingsPanel'
import { ThemePicker } from '@/components/ThemePicker'
import { Button } from '@/components/ui/Button'
import { messages } from '@/messages'

const noop = () => undefined

type Props = Record<string, unknown>

/** 要素の木を、展開せずに平らに並べる(フックを使わない部品を関数として呼んだ結果に使う)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Props>> {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode) => elementsIn(child))
  if (!isValidElement<Props>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

describe('ThemePicker(OSに合わせる / ダーク / ライト)', () => {
  it('3つを1つのまとまり(fieldset)に並べ、選んでいるものだけaria-pressedにする', () => {
    const html = renderToStaticMarkup(<ThemePicker value="system" onChange={noop} />)
    expect(html).toMatch(/^<fieldset[^>]*aria-label="配色"/)
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>OSに合わせる<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>ダーク<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>ライト<\/button>/)
  })

  it('クリックすると、その配色を知らせる', () => {
    const onChange = vi.fn()
    const buttons = elementsIn(ThemePicker({ value: 'system', onChange })).filter(
      (element) => typeof element.props.onClick === 'function'
    )
    for (const button of buttons) (button.props.onClick as () => void)()
    expect(onChange.mock.calls).toEqual([['system'], ['dark'], ['light']])
  })
})

describe('SettingsPanel: 配色', () => {
  const panel = (props: Partial<Parameters<typeof SettingsPanel>[0]> = {}) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[]}
        names={[]}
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

  it('いまの配色を出し、オーバーレイは暗いままだと添える', () => {
    const html = panel({ theme: 'light' })
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>ライト<\/button>/)
    expect(html).toContain(messages.settings.themeHint)
    expect(messages.settings.themeHint).toContain('オーバーレイ')
  })

  it('変えられないとき(ブラウザで開いたとき)は出さない', () => {
    expect(panel()).not.toContain('aria-label="配色"')
  })
})

describe('主ボタン', () => {
  it('文字は、レイヤーの色の上に載せる色(ink-inverse)を使わない', () => {
    // ink-inverseはライトでも暗い(明るい色の上に載せるため)。ライトの主ボタンは地が暗いので読めなくなる
    const html = renderToStaticMarkup(<Button variant="primary">接続</Button>)
    expect(html).toContain('text-on-ink')
    expect(html).not.toContain('text-ink-inverse')
    expect(html).not.toContain('hover:bg-white')
  })
})
