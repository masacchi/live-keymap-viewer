/** 設定を書き出す・読み込む: 設定パネルの入口と、読み込む前に確かめる欄。 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SettingsImportReview } from '@/components/SettingsImportReview'
import { SettingsPanel } from '@/components/SettingsPanel'
import { messages } from '@/messages'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

const noop = () => undefined
const UID = '16882930253541522617'

type Props = Record<string, unknown>

/** 要素の木を、展開せずに平らに並べる(フックを使わない部品を関数として呼んだ結果に使う)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Props>> {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode) => elementsIn(child))
  if (!isValidElement<Props>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

describe('SettingsImportReview', () => {
  const props = {
    fileName: 'settings.json',
    changes: [
      { key: 'tappingTerm' as const, from: '200ms', to: '250ms' },
      { key: 'layerNames' as const, uid: UID, layers: [1, 2] },
      { key: 'layerColors' as const, uid: '1234567', layers: [0] }
    ],
    currentUid: UID,
    onApply: noop,
    onCancel: noop
  }

  it('ファイルの名前と、何がどう変わるかを出す', () => {
    const html = renderToStaticMarkup(<SettingsImportReview {...props} />)
    expect(html).toContain('settings.json')
    expect(html).toContain(messages.settingsFile.names.tappingTerm)
    expect(html).toContain('200ms → 250ms')
    // 接続しているキーボードはそう言い、ほかはUIDの末尾で見分ける
    expect(html).toContain(messages.settingsFile.thisKeyboard)
    expect(html).toContain('L1・L2')
    expect(html).toContain(messages.settingsFile.otherKeyboard('4567'))
  })

  it('「読み込む」と「やめる」を知らせる', () => {
    const onApply = vi.fn()
    const onCancel = vi.fn()
    const buttons = elementsIn(SettingsImportReview({ ...props, onApply, onCancel })).filter(
      (item) => typeof item.props.onClick === 'function'
    )
    expect(buttons).toHaveLength(2)
    for (const button of buttons) (button.props.onClick as () => void)()
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('変わるところが無ければ、そう言って「読み込む」を出さない', () => {
    const html = renderToStaticMarkup(<SettingsImportReview {...props} changes={[]} />)
    expect(html).toContain(messages.settingsFile.same)
    expect(html).not.toContain(`>${messages.settingsFile.apply}<`)
  })
})

describe('SettingsPanel: このアプリ', () => {
  const panel = (props: Partial<Parameters<typeof SettingsPanel>[0]> = {}) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[]}
        names={[]}
        settings={DEFAULT_SETTINGS}
        onChange={noop}
        blurSupported={false}
        appInfo={{ version: '0.5.0', runtime: 'WebView2', buildTime: '', logPath: 'log.txt' }}
        {...props}
      />
    )
  const file = { onExport: noop, onOpen: noop, notice: null, review: null }

  it('書き出しと読み込みを出し、含めないものを断る。保存できないときは出さない', () => {
    const html = panel({ settingsFile: file })
    expect(html).toContain(`>${messages.settingsFile.save}<`)
    expect(html).toContain(`>${messages.settingsFile.open}<`)
    expect(html).toContain(messages.settingsFile.hint)
    expect(panel()).not.toContain(messages.settingsFile.save)
  })

  it('ファイルを選んだら、確かめる欄をその場に出す', () => {
    const review = { fileName: 'a.json', changes: [], onApply: noop, onCancel: noop }
    expect(panel({ settingsFile: { ...file, review } })).toContain('a.json')
  })

  it('読めなかった理由を出す', () => {
    const notice = messages.settingsFile.invalid.newer
    expect(panel({ settingsFile: { ...file, notice } })).toContain(notice)
  })
})
