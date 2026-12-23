/** 押したキーの履歴: 図の下の行と、設定パネルの欄。 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { KeyHistoryRow, KeyHistoryView } from '@/components/KeyHistory'
import { SettingsPanel } from '@/components/SettingsPanel'
import { LayerEngine } from '@/engine/layerState'

const noop = () => undefined

/** 要素の木から、要素をすべて取り出す(関数の部品は展開しない)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

const entries = [
  { id: 1, text: 'Ctrl+C', at: 0 },
  { id: 2, text: '英数', at: 10 }
]

describe('KeyHistoryView', () => {
  it('流しているあいだは、古い順に左から並べ、止めるボタンを出す', () => {
    const html = renderToStaticMarkup(
      <KeyHistoryView entries={entries} paused={false} onToggle={noop} />
    )
    expect(html).toContain('aria-label="押したキーの履歴"')
    expect(html.indexOf('Ctrl+C')).toBeGreaterThan(-1)
    expect(html.indexOf('Ctrl+C')).toBeLessThan(html.indexOf('英数'))
    expect(html).toMatch(/<button[^>]*>止める<\/button>/)
    expect(html).not.toContain('停止中')
  })

  it('止めているあいだは、履歴を出さず、停止中と流すボタンを出す', () => {
    const html = renderToStaticMarkup(
      <KeyHistoryView entries={entries} paused={true} onToggle={noop} />
    )
    expect(html).toContain('停止中')
    expect(html).toMatch(/<button[^>]*>流す<\/button>/)
    expect(html).not.toContain('Ctrl+C')
  })

  it('履歴が空でも行は残す(出るたびに図の大きさが変わらないように)', () => {
    const html = renderToStaticMarkup(
      <KeyHistoryView entries={[]} paused={false} onToggle={noop} />
    )
    expect(html).toContain('aria-label="押したキーの履歴"')
  })

  it('ボタンのクリックで、止める / 流すを切り替える', () => {
    const onToggle = vi.fn()
    const buttons = elementsIn(KeyHistoryView({ entries: [], paused: true, onToggle })).filter(
      (element) => typeof element.props.onClick === 'function'
    )
    expect(buttons).toHaveLength(1)
    for (const button of buttons) (button.props.onClick as () => void)()
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe('KeyHistoryRow', () => {
  it('出した時点では止まっている(流し始めるのは、いつも自分でクリックしてから)', () => {
    const engine = new LayerEngine({
      layers: 1,
      rows: 1,
      cols: 1,
      keymap: [[[0x04]]],
      tapDance: []
    })
    const html = renderToStaticMarkup(
      <KeyHistoryRow
        layers={engine.update([[true]], 0)}
        engine={engine}
        labelMode="jis"
        labelContext={{}}
      />
    )
    expect(html).toContain('停止中')
    expect(html).not.toContain('>A<')
  })
})

describe('SettingsPanel: 押したキーの履歴', () => {
  const panel = (keyHistory?: boolean) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[]}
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
        keyHistory={keyHistory}
      />
    )

  it('keyHistoryを渡したときだけ、配信の節に出す', () => {
    expect(panel()).not.toContain('押したキーの履歴を出す')
    const html = panel(false)
    expect(html.indexOf('押したキーの履歴を出す')).toBeGreaterThan(html.indexOf('>配信<'))
  })

  it('保存しないことと、パスワードの前に止めることを書く', () => {
    const html = panel(true)
    expect(html).toContain('保存しません')
    expect(html).toContain('パスワード')
  })
})
