/** Vialでの編集を反映したことの知らせ方(docs/design/keymap-watch.md)。 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OverlayControls, type OverlayControlsProps } from '@/components/OverlayControls'
import { Toolbar, type ToolbarProps } from '@/components/Toolbar'
import { messages } from '@/messages'

const noop = (): void => undefined

describe('反映の知らせ: ツールバー', () => {
  const toolbar = (props: Partial<ToolbarProps>): string =>
    renderToStaticMarkup(
      <Toolbar
        status="ready"
        deviceLabel="Cornix"
        settings={null}
        mods={null}
        stalled={false}
        labelMode="jis"
        windowMode="normal"
        reloading={false}
        onReload={noop}
        onDisconnect={noop}
        onLabelMode={noop}
        onToggleWindowMode={noop}
        {...props}
      />
    )

  it('状態の文字の代わりに出し、丸は接続済みの緑のまま', () => {
    expect(toolbar({})).not.toContain(messages.status.edited)
    const html = toolbar({ edited: true })
    expect(html).toContain(messages.status.edited)
    expect(html).not.toContain(messages.status.ready)
    expect(html).toContain('bg-ok')
    expect(html).toContain(messages.status.editedHint) // 幅が狭くて文字が隠れても、説明で分かる
  })

  it('応答待ちと読み直し中が先(いま起きていることを隠さない)', () => {
    expect(toolbar({ edited: true, stalled: true })).not.toContain(messages.status.edited)
    expect(toolbar({ edited: true, reloading: true })).not.toContain(messages.status.edited)
  })
})

describe('反映の知らせ: オーバーレイ', () => {
  const controls = (props: Partial<OverlayControlsProps> = {}): string =>
    renderToStaticMarkup(
      <OverlayControls
        displayLayer={0}
        settings={{
          overlayOpacity: 0.8,
          overlayAutoFade: true,
          overlayFadedOpacity: 0,
          overlayBlur: false
        }}
        onChange={noop}
        blurSupported={false}
        onExit={noop}
        {...props}
      />
    )

  it('畳んでいても左上のパネルに出し、そのあいだパネルを濃くする', () => {
    expect(controls()).not.toContain(messages.status.edited)
    const html = controls({ edited: true })
    expect(html).toContain(messages.status.edited)
    expect(html).toContain('opacity-100')
    expect(html).not.toContain('opacity-45')
  })

  it('応答待ちのあいだは出さない', () => {
    const html = controls({ edited: true, stalled: true })
    expect(html).toContain(messages.status.stalled)
    expect(html).not.toContain(messages.status.edited)
  })
})
