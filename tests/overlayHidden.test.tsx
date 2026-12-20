/**
 * 「L0の濃さ」を0にしたとき、値の表示が「隠す」になる。
 * 薄くしているあいだに板や縁が残らないこと(opacityをmain1つにだけ掛ける。docs/ARCHITECTURE.md §7)は、
 * 描いた結果でしか確かめられないので、実機で見る(docs/STATUS.md §2)。
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OverlayControls } from '@/components/OverlayControls'
import { SettingsPanel } from '@/components/SettingsPanel'

const noop = () => undefined

const overlaySettings = {
  overlayOpacity: 0.8,
  overlayAutoFade: true,
  overlayFadedOpacity: 0,
  overlayBlur: false
}

const controls = (overlayFadedOpacity: number) =>
  renderToStaticMarkup(
    <OverlayControls
      displayLayer={0}
      settings={{ ...overlaySettings, overlayFadedOpacity }}
      onChange={noop}
      blurSupported={true}
      onExit={noop}
    />
  )

const panel = (overlayFadedOpacity: number) =>
  renderToStaticMarkup(
    <SettingsPanel
      layers={[{ layer: 0, how: null }]}
      names={['']}
      onRename={noop}
      settings={{
        tappingTerm: 250,
        toggleShortcut: 'Ctrl+Alt+K',
        keyHeatmap: false,
        grantedDevices: [],
        ...overlaySettings,
        overlayFadedOpacity,
        showLayerTriggers: false
      }}
      onChange={noop}
      blurSupported={false}
    />
  )

describe('L0の濃さを0にしたとき', () => {
  it('操作パネルでは、値を「0%」ではなく「隠す」と出す', () => {
    const html = controls(0)
    expect(html).toMatch(/type="range"[^>]*value="0"/)
    expect(html).toContain('>隠す<')
    expect(html).not.toContain('>0%<')
    // 0以外はこれまでどおり%で出す
    expect(controls(0.35)).toContain('>35%<')
    expect(controls(0.35)).not.toContain('>隠す<')
  })

  it('設定パネルでも「隠す」と出す', () => {
    expect(panel(0)).toContain('>隠す<')
    expect(panel(0)).not.toContain('>0%<')
    expect(panel(0.2)).toContain('>20%<')
  })

  it('ヒントに、0にすると隠れることを書く', () => {
    expect(controls(0)).toContain('0%(隠す)にすると')
    expect(panel(0)).toContain('0%(隠す)にすると')
  })

  it('濃さ(「濃さ」の方)は0%のままで、「隠す」にならない', () => {
    const html = controls(0.35)
    expect(html).toContain('>80%<')
  })
})
