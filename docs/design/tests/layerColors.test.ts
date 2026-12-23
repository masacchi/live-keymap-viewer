/**
 * レイヤーの色(lib/theme.ts)。どのレイヤーにどの色を割り当てるかと、CSS変数の上書きの作り方。
 *
 * 色の値そのもの(コントラスト・色の差)はstyles.cssにあり、ここでは見ない(docs/ARCHITECTURE.md §6)。
 */
import { describe, expect, it } from 'vitest'
import {
  LAYER_COLOR_CHOICES,
  LAYER_COLOR_COUNT,
  layerColor,
  layerColorIndex,
  layerColorVars
} from '@/lib/theme'
import { messages } from '@/messages'
import * as settings from '../src/shared/settings'

describe('選べる色', () => {
  it('押下の黄と紛れる色(1・8)と、ほかの選べる色に近い色(7・9)は入れない', () => {
    expect([...LAYER_COLOR_CHOICES]).toEqual([0, 2, 3, 4, 5, 6])
  })

  it('どれも用意した色で、読み上げに使う名前が重ならずに付いている', () => {
    for (const color of LAYER_COLOR_CHOICES) expect(color).toBeLessThan(LAYER_COLOR_COUNT)
    const names = LAYER_COLOR_CHOICES.map((color) => messages.layerColor.names[color])
    expect(names.every((name) => name.length > 0)).toBe(true)
    expect(new Set(names).size).toBe(LAYER_COLOR_CHOICES.length)
  })
})

describe('layerColorIndex(レイヤーに割り当てた色の番号)', () => {
  it('選んでいなければ、レイヤーの番号で決まる(10より上は繰り返す)', () => {
    expect(layerColorIndex(2, [])).toBe(2)
    expect(layerColorIndex(12, [])).toBe(2)
    expect(layerColorIndex(2, [5, null, null])).toBe(2)
  })

  it('選んでいれば、その色', () => {
    expect(layerColorIndex(2, [null, null, 5])).toBe(5)
    expect(layerColorIndex(0, [0])).toBe(0) // 0を「選んでいない」と取り違えない
  })

  it('用意していない番号は、選んでいないのと同じに扱う', () => {
    expect(layerColorIndex(2, [null, null, LAYER_COLOR_COUNT])).toBe(2)
    expect(layerColorIndex(2, [null, null, -1])).toBe(2)
    expect(layerColorIndex(2, [null, null, 1.5])).toBe(2)
  })
})

describe('layerColorVars(図やツールバーを囲む要素に付けるCSS変数)', () => {
  const vars = (colors: ReadonlyArray<number | null>) =>
    layerColorVars(colors) as Record<string, string>

  it('選んでいなければ、10色をそのままの番号で割り当てる', () => {
    expect(vars([])).toEqual(
      Object.fromEntries(
        Array.from({ length: LAYER_COLOR_COUNT }, (_, n) => [
          `--color-layer-${n}`,
          `var(--layer-palette-${n})`
        ])
      )
    )
  })

  it('選んだレイヤーだけが変わり、同じ色を既定に持つレイヤーは変わらない', () => {
    const picked = vars([null, null, 5])
    expect(picked['--color-layer-2']).toBe('var(--layer-palette-5)')
    expect(picked['--color-layer-5']).toBe('var(--layer-palette-5)')
    expect({ ...picked, '--color-layer-2': 'var(--layer-palette-2)' }).toEqual(vars([]))
  })

  it('2つのレイヤーの色を入れ替えられる(変数どうしが指し合わない)', () => {
    const swapped = vars([null, null, 3, 2])
    expect(swapped['--color-layer-2']).toBe('var(--layer-palette-3)')
    expect(swapped['--color-layer-3']).toBe('var(--layer-palette-2)')
    for (const value of Object.values(swapped)) expect(value).toMatch(/^var\(--layer-palette-\d\)$/)
  })

  it('10より上のレイヤーは、選んだときだけ変数を足す(L12を変えてもL2は変わらない)', () => {
    const colors = Array.from({ length: 13 }, (_, layer) => (layer === 12 ? 4 : null))
    expect(vars(colors)).toEqual({ ...vars([]), '--color-layer-12': 'var(--layer-palette-4)' })
  })
})

describe('layerColor(部品が使う色)', () => {
  it('レイヤーの変数を指すだけで、選んだ色によらず同じ文字列(キーを描き直さずに色が変わる)', () => {
    expect(layerColor(0)).toBe('var(--color-layer-0)')
    expect(layerColor(9)).toBe('var(--color-layer-9)')
  })

  it('10より上は、選んでいないときの色も添える(L2の色を変えても、L12は既定のまま)', () => {
    expect(layerColor(12)).toBe('var(--color-layer-12, var(--layer-palette-2))')
  })
})

describe('設定', () => {
  it('既定では何も選んでいない。画面から自由には書かせない(専用のコマンドで1つずつ変える)', () => {
    expect(settings.DEFAULT_SETTINGS.layerColors).toEqual({})
    expect([...settings.RENDERER_SETTINGS_KEYS]).not.toContain('layerColors')
  })
})
