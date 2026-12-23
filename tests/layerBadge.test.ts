/** レイヤー名だけの表示(オーバーレイ): 設定と、図に戻す条件。 */
import { describe, expect, it } from 'vitest'
import { effectiveOverlayView } from '@/lib/overlayView'
import { DEFAULT_SETTINGS, OVERLAY_VIEWS, RENDERER_SETTINGS_KEYS } from '../src/shared/settings'

const reading = { setting: 'layer', overlay: true, status: 'ready', error: null } as const

describe('設定overlayView', () => {
  it('既定は図。選ぶ順は 図 → レイヤー名だけ。画面から変えられる', () => {
    expect(DEFAULT_SETTINGS.overlayView).toBe('keys')
    expect(OVERLAY_VIEWS).toEqual(['keys', 'layer'])
    expect(RENDERER_SETTINGS_KEYS).toContain('overlayView')
  })
})

describe('effectiveOverlayView', () => {
  it('オーバーレイで押下を読んでいるときだけ、レイヤー名だけにする', () => {
    expect(effectiveOverlayView(reading)).toBe('layer')
    expect(effectiveOverlayView({ ...reading, setting: 'keys' })).toBe('keys')
  })

  it('通常ウィンドウはいつも図', () => {
    expect(effectiveOverlayView({ ...reading, overlay: false })).toBe('keys')
  })

  it('アンロック中・未接続・読み込み中・エラーは図の画面に戻す(押すキーや案内が見えるように)', () => {
    for (const status of ['unlocking', 'idle', 'connecting', 'loading', 'error']) {
      expect(effectiveOverlayView({ ...reading, status })).toBe('keys')
    }
    expect(effectiveOverlayView({ ...reading, error: 'キーボードが外れました' })).toBe('keys')
  })
})
