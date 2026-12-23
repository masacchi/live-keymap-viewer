/**
 * 設定の範囲と既定値の元(src/shared/settings.source.json)と、そこから作ったTS・Rustが合っていること
 * (docs/ARCHITECTURE.md §6)。
 *
 * 生成のスクリプトは通さず、生成物の中身を元と突き合わせる。スクリプトが間違えていれば、
 * 作り直しても直らずにここで落ちる。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_TAPPING_TERM } from '@/engine/layerState'
import * as settings from '../src/shared/settings'
import source from '../src/shared/settings.source.json'
import rust from '../src-tauri/src/settings.generated.rs?raw'

interface Item {
  type: string
  default: unknown
  renderer: boolean
  rust?: string
  min?: number
  max?: number
}

const ITEMS = Object.entries(source.settings as Record<string, Item>)
const TS = settings as unknown as Record<string, unknown>

/** 元の名前から、定数の名前に使う形にする(overlayOpacity → OVERLAY_OPACITY)。 */
const constantName = (key: string) => key.replace(/[A-Z]/g, '_$&').toUpperCase()

/** Rustの定数の、型と値の文字列。無ければundefined。 */
function rustConst(name: string): { type: string; value: string } | undefined {
  const found = rust.match(new RegExp(`^pub const ${name}: ([^=]+) = (.+);$`, 'm'))
  return found ? { type: found[1]!, value: found[2]! } : undefined
}

/** RustのDEFAULTS_JSON(Rustのテストが、実際の既定値と比べるもの)。 */
function rustDefaults(): unknown {
  const text = rust.match(/DEFAULTS_JSON: &str = r#"([\s\S]*?)"#;/)?.[1]
  return JSON.parse(text ?? 'null')
}

describe('いまの値から変えない', () => {
  it('既定値', () => {
    const bounds = { x: 80, y: 80, width: 1180, height: 620 }
    expect(settings.DEFAULT_SETTINGS).toEqual({
      mode: 'normal',
      labelMode: 'jis',
      theme: 'dark',
      normalBounds: bounds,
      overlayBounds: bounds,
      overlayOpacity: 0.82,
      overlayAutoFade: true,
      overlayFadedOpacity: 0.2,
      overlayBlur: false,
      overlayHand: 'both',
      overlayView: 'keys',
      showLayerTriggers: false,
      showCombos: true,
      tappingTerm: 200,
      toggleShortcut: 'Ctrl+Alt+K',
      keyHeatmap: false,
      chromaKey: 'off',
      keyHistory: false,
      grantedDevices: [],
      layerNames: {},
      layerColors: {}
    })
    expect(settings.DEFAULT_BOUNDS).toEqual(bounds)
    expect(settings.DEFAULT_TOGGLE_SHORTCUT).toBe('Ctrl+Alt+K')
  })

  it('範囲', () => {
    expect(settings.OVERLAY_OPACITY_MIN).toBe(0.2)
    expect(settings.OVERLAY_OPACITY_MAX).toBe(1)
    expect(settings.OVERLAY_FADED_OPACITY_MIN).toBe(0)
    expect(settings.OVERLAY_FADED_OPACITY_MAX).toBe(0.8)
    expect(settings.TAPPING_TERM_MIN).toBe(100)
    expect(settings.TAPPING_TERM_MAX).toBe(500)
    expect(settings.LAYER_NAME_MAX_LENGTH).toBe(12)
  })

  it('画面から変えてよい項目(ウィンドウの位置・モード・デバイス・レイヤー名は入れない)', () => {
    expect([...settings.RENDERER_SETTINGS_KEYS].sort()).toEqual(
      [
        'labelMode',
        'theme',
        'tappingTerm',
        'toggleShortcut',
        'keyHeatmap',
        'chromaKey',
        'keyHistory',
        'overlayOpacity',
        'overlayAutoFade',
        'overlayFadedOpacity',
        'overlayBlur',
        'overlayHand',
        'overlayView',
        'showLayerTriggers',
        'showCombos'
      ].sort()
    )
  })

  it('長押しの判定時間は、レイヤーの判定(engine)の既定と同じ', () => {
    expect(settings.DEFAULT_SETTINGS.tappingTerm).toBe(DEFAULT_TAPPING_TERM)
  })
})

describe('TSの生成物が元と合っている', () => {
  it('項目の並び', () => {
    expect(Object.keys(settings.DEFAULT_SETTINGS)).toEqual(ITEMS.map(([key]) => key))
    expect(settings.RENDERER_SETTINGS_KEYS).toEqual(
      ITEMS.filter(([, item]) => item.renderer).map(([key]) => key)
    )
  })

  it.each(ITEMS)('%s', (key, item) => {
    const value = (settings.DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key]
    // boundsの既定値は、constantsの名前で書いてある
    expect(value).toEqual(item.type === 'bounds' ? TS[item.default as string] : item.default)
    expect(TS[`${constantName(key)}_MIN`]).toBe(item.min)
    expect(TS[`${constantName(key)}_MAX`]).toBe(item.max)
  })
})

describe('Rustの生成物が元と合っている', () => {
  it('既定値の全体がTSと同じ', () => {
    expect(rustDefaults()).toEqual(settings.DEFAULT_SETTINGS)
  })

  it('画面から変えてよい項目がTSと同じ', () => {
    const list = rust.match(/RENDERER_SETTINGS_KEYS: \[&str; (\d+)\] = \[([^\]]*)\]/)
    const keys = [...(list?.[2] ?? '').matchAll(/"(\w+)"/g)].map((found) => found[1])
    expect(keys).toEqual([...settings.RENDERER_SETTINGS_KEYS])
    expect(Number(list?.[1])).toBe(keys.length)
  })

  it('共通の定数', () => {
    expect(rustConst('LAYER_NAME_MAX_LENGTH')).toEqual({
      type: 'usize',
      value: String(settings.LAYER_NAME_MAX_LENGTH)
    })
    const { x, y, width, height } = settings.DEFAULT_BOUNDS
    expect(rustConst('DEFAULT_BOUNDS')).toEqual({
      type: 'Bounds',
      value: `Bounds { x: ${x}, y: ${y}, width: ${width}, height: ${height} }`
    })
  })

  it.each(ITEMS)('%s', (key, item) => {
    const name = constantName(key)
    const found = rustConst(`DEFAULT_${name}`)
    switch (item.type) {
      case 'enum': {
        const value = item.default as string
        const variant = value.charAt(0).toUpperCase() + value.slice(1)
        expect(found).toEqual({ type: item.rust, value: `${item.rust}::${variant}` })
        break
      }
      case 'bounds':
        expect(found).toEqual({ type: 'Bounds', value: item.default })
        break
      case 'float':
      case 'int':
        expect(found?.type).toBe(item.type === 'float' ? 'f64' : 'i64')
        expect(Number(found?.value)).toBe(item.default)
        break
      case 'bool':
        expect(found).toEqual({ type: 'bool', value: String(item.default) })
        break
      case 'string':
        expect(found).toEqual({ type: '&str', value: JSON.stringify(item.default) })
        break
      default:
        // list / mapの既定は空で、sanitizeが空を返す。使わない定数はclippyで落ちるので出さない
        expect(found).toBeUndefined()
    }
    for (const [suffix, bound] of [
      ['MIN', item.min],
      ['MAX', item.max]
    ] as const) {
      const range = rustConst(`${name}_${suffix}`)
      if (bound === undefined) {
        expect(range).toBeUndefined()
      } else {
        // 範囲はいつもf64(JSONの数をf64で読み、丸める前に範囲に収めるため)。小数点が無いと通らない
        expect(range?.type).toBe('f64')
        expect(range?.value).toMatch(/^-?\d+\.\d+$/)
        expect(Number(range?.value)).toBe(bound)
      }
    }
  })
})
