/** 配信向けの単色の背景: 設定、効かせる場所、レイヤーの色とのぶつかり。 */
import { describe, expect, it } from 'vitest'
import { chromaBackground, chromaConflicts } from '@/lib/chromaKey'
import { CHROMA_KEYS, DEFAULT_SETTINGS, RENDERER_SETTINGS_KEYS } from '../src/shared/settings'

describe('設定chromaKey', () => {
  it('既定はオフ。緑とマゼンタから選ぶ。画面から変えられる', () => {
    expect(DEFAULT_SETTINGS.chromaKey).toBe('off')
    expect(CHROMA_KEYS).toEqual(['off', 'green', 'magenta'])
    expect(RENDERER_SETTINGS_KEYS).toContain('chromaKey')
  })
})

describe('chromaBackground', () => {
  it('通常ウィンドウで、選んだ色を返す', () => {
    expect(chromaBackground('green', false)).toBe('#00ff00')
    expect(chromaBackground('magenta', false)).toBe('#ff00ff')
  })

  it('オフとオーバーレイではnull(塗らない)', () => {
    expect(chromaBackground('off', false)).toBeNull()
    expect(chromaBackground('green', true)).toBeNull()
  })
})

describe('chromaConflicts(背景といっしょに抜けやすい色のレイヤー)', () => {
  const layers = [0, 1, 2, 3, 4]

  it('既定の色では、緑はL2、マゼンタはL3とL4', () => {
    expect(chromaConflicts('green', layers, [])).toEqual([2])
    expect(chromaConflicts('magenta', layers, [])).toEqual([3, 4])
  })

  it('選んだ色で数える', () => {
    // L2を紫(3)に変え、L1を緑(5)にした
    const colors = [null, 5, 3]
    expect(chromaConflicts('green', layers, colors)).toEqual([1])
    expect(chromaConflicts('magenta', layers, colors)).toEqual([2, 3, 4])
  })

  it('渡したレイヤーだけを数え、10以上は繰り返しの色で数える', () => {
    expect(chromaConflicts('green', [0, 1], [])).toEqual([])
    expect(chromaConflicts('green', [12], [])).toEqual([12])
  })

  it('オフなら無い', () => {
    expect(chromaConflicts('off', layers, [])).toEqual([])
  })
})
