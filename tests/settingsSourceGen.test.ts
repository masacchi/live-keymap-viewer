/**
 * 設定の生成スクリプト(scripts/gen-settings.mjs。docs/ARCHITECTURE.md §6)。
 *
 * 1つ目のdescribeが、元と生成物が食い違ったままコミットされるのを止める検査を兼ねる
 * (`npm run check`はテストも走らせるので、コミット時とCIの両方で効く)。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 型の無い.mjs。使うのはgenerateだけなので、下で型を付ける
import * as script from '../scripts/gen-settings.mjs'
import ts from '../src/shared/settings.generated.ts?raw'
import source from '../src/shared/settings.source.json'
import rust from '../src-tauri/src/settings.generated.rs?raw'

const generate = script.generate as (source: unknown) => { ts: string; rust: string }

type Item = Record<string, unknown>

/** 元の写しに、項目を1つ足すか書き換えたもの。 */
function withItem(key: string, item: Item) {
  const copy = structuredClone(source) as unknown as { settings: Record<string, Item> }
  copy.settings[key] = { ...copy.settings[key], ...item }
  return copy
}

describe('元と生成物が食い違っていない', () => {
  const hint = '「npm run gen:settings」で作り直して、生成物もコミットすること'

  it('TS', () => {
    expect(ts, hint).toBe(generate(source).ts)
  })

  it('Rust', () => {
    expect(rust, hint).toBe(generate(source).rust)
  })
})

describe('項目を足す', () => {
  it('範囲・既定値・画面から変えてよい項目が、両方に出る', () => {
    const out = generate(
      withItem('fontScale', { type: 'float', default: 1, min: 0.5, max: 2, renderer: true })
    )
    expect(out.ts).toContain('export const FONT_SCALE_MIN = 0.5\n')
    expect(out.ts).toContain('export const FONT_SCALE_MAX = 2\n')
    expect(out.ts).toContain('  fontScale: 1\n')
    expect(out.ts).toContain("  'fontScale'\n")
    expect(out.rust).toContain('pub const FONT_SCALE_MAX: f64 = 2.0;\n')
    expect(out.rust).toContain('pub const DEFAULT_FONT_SCALE: f64 = 1.0;\n')
    // serde_jsonは1と1.0を別の値として比べるので、f64の項目は小数点を付けて書く
    expect(out.rust).toContain('"fontScale": 1.0\n')
    expect(out.rust).toContain('    "fontScale",\n')
    // 一覧の長さは、いまの項目の数に足した1つ分(数を決め打ちにすると、設定を足すたびにここが落ちる)
    const before = Object.values(source.settings).filter(
      (item) => (item as { renderer?: boolean }).renderer
    ).length
    expect(out.rust).toContain(`RENDERER_SETTINGS_KEYS: [&str; ${before + 1}]`)
  })

  it('画面から変えない項目は、一覧に出さない', () => {
    const out = generate(withItem('lastSeen', { type: 'int', default: 0, renderer: false }))
    expect(out.ts).toContain('  lastSeen: 0\n')
    expect(out.ts).not.toContain("'lastSeen'")
    expect(out.rust).toContain('pub const DEFAULT_LAST_SEEN: i64 = 0;\n')
    expect(out.rust).not.toContain('    "lastSeen",\n')
  })
})

describe('元の書き間違いは、作らずに止める(どの項目かを言う)', () => {
  it.each([
    ['既定値が範囲の外', 'overlayOpacity', { default: 0.1 }],
    ['下限が上限より大きい', 'tappingTerm', { min: 600 }],
    ['上限が無い', 'tappingTerm', { max: undefined }],
    ['知らない型', 'keyHeatmap', { type: 'boolean' }],
    ['既定値の型が違う', 'keyHeatmap', { default: 'false' }],
    ['整数の項目に小数', 'tappingTerm', { default: 200.5 }],
    ['rendererの書き忘れ', 'overlayBlur', { renderer: undefined }],
    ['知らない欄(綴りの間違い)', 'overlayBlur', { defualt: true }],
    ['無い定数の名前', 'normalBounds', { default: 'NO_SUCH_BOUNDS' }],
    ['Rustの型の名前が無い', 'mode', { rust: undefined }]
  ] as Array<[string, string, Item]>)('%s', (_, key, item) => {
    expect(() => generate(withItem(key, item))).toThrow(key)
  })
})
