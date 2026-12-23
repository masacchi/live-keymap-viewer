/** 配色(ライト / ダーク)を、ウィンドウの配色(prefers-color-scheme)に合わせる処理と、設定の項目。 */
import { describe, expect, it } from 'vitest'
import { type ColorSchemeQuery, followColorScheme } from '@/lib/theme'
import * as settings from '../src/shared/settings'

/** `matchMedia('(prefers-color-scheme: light)')`の代わり。 */
class FakeQuery implements ColorSchemeQuery {
  readonly listeners = new Set<() => void>()
  constructor(public matches: boolean) {}
  addEventListener(_type: 'change', listener: () => void): void {
    this.listeners.add(listener)
  }
  removeEventListener(_type: 'change', listener: () => void): void {
    this.listeners.delete(listener)
  }
  change(matches: boolean): void {
    this.matches = matches
    for (const listener of this.listeners) listener()
  }
}

const rootElement = (): { dataset: { theme?: string } } => ({ dataset: {} })

describe('followColorScheme', () => {
  it('呼んだ時点で配色を決める(描く前に呼べば、違う配色が一瞬出ない)', () => {
    const light = rootElement()
    followColorScheme(new FakeQuery(true), light)
    expect(light.dataset.theme).toBe('light')

    const dark = rootElement()
    followColorScheme(new FakeQuery(false), dark)
    expect(dark.dataset.theme).toBe('dark')
  })

  it('ウィンドウの配色が変わったら(設定を変えた・OSが切り替わった)、付いていく', () => {
    const query = new FakeQuery(false)
    const root = rootElement()
    followColorScheme(query, root)
    query.change(true)
    expect(root.dataset.theme).toBe('light')
    query.change(false)
    expect(root.dataset.theme).toBe('dark')
  })

  it('戻り値を呼ぶと、付いていくのをやめる', () => {
    const query = new FakeQuery(false)
    const root = rootElement()
    const stop = followColorScheme(query, root)
    stop()
    expect(query.listeners.size).toBe(0)
    query.change(true)
    expect(root.dataset.theme).toBe('dark')
  })
})

describe('設定', () => {
  it('既定はダーク(更新しただけで見た目が変わらないように)', () => {
    expect(settings.DEFAULT_SETTINGS.theme).toBe('dark')
  })

  it('選ぶ順は、OSに合わせる → ダーク → ライト', () => {
    expect([...settings.THEME_MODES]).toEqual(['system', 'dark', 'light'])
  })

  it('画面から変えられる', () => {
    expect([...settings.RENDERER_SETTINGS_KEYS]).toContain('theme')
  })
})
