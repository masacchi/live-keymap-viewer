/**
 * 設定の範囲・既定値・画面から変えてよい項目・設定ファイルに含めない項目を、src/shared/settings.source.jsonからTSとRustに作る。
 *
 *   npm run gen:settings
 *
 * 画面(スライダーの範囲と、読み込むまでの表示)とRust(検証)の両方で同じ値が要るので、元を1つにする。
 * 生成物はコミットする。元と食い違っていないことは、tests/settingsSourceGen.test.tsが
 * このファイルのgenerateで作り直した全文と比べて確かめる。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = 'src/shared/settings.source.json'
const OUT_TS = 'src/shared/settings.generated.ts'
const OUT_RUST = 'src-tauri/src/settings.generated.rs'

const HEADER = `// 自動生成ファイル — 直接編集しないこと。
// 生成元: ${SOURCE}
// 再生成: npm run gen:settings
`

/** 項目の型ごとの、書ける欄(どの型にも共通のtype / default / renderer / portable / noteのほか)。 */
const EXTRA_FIELDS = {
  enum: ['rust'],
  bounds: [],
  float: ['min', 'max'],
  int: ['min', 'max'],
  bool: [],
  string: [],
  list: [],
  map: []
}

const BOUNDS_FIELDS = ['x', 'y', 'width', 'height']

/** overlayOpacity → OVERLAY_OPACITY */
const constantName = (key) => key.replace(/[A-Z]/g, '_$&').toUpperCase()

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 引用符・\・改行は、逃がさずに書き写すと生成物が壊れるので受け付けない。 */
const isPlainString = (value) => typeof value === 'string' && !/["'\\\r\n]/.test(value)

function check(ok, name, message) {
  if (!ok) throw new Error(`${SOURCE}の${name}: ${message}`)
}

/** 値がundefinedの欄は、書いていないのと同じに扱う。 */
function checkFields(name, object, allowed) {
  for (const [field, value] of Object.entries(object)) {
    check(value === undefined || allowed.includes(field), name, `知らない欄「${field}」がある`)
  }
}

/** noteはコメントに書き写すので、1行で、コメントを閉じないものだけ。 */
function checkNote(name, note) {
  const ok = note === undefined || (typeof note === 'string' && !/[\r\n]|\*\//.test(note))
  check(ok, name, 'noteは1行の文字列にする')
}

function checkConstant(name, constant) {
  const { type, value, note } = constant
  checkFields(name, constant, ['type', 'value', 'note'])
  checkNote(name, note)
  if (type === 'bounds') {
    check(isObject(value), name, 'valueがオブジェクトでない')
    checkFields(name, value, BOUNDS_FIELDS)
    check(
      BOUNDS_FIELDS.every((field) => Number.isInteger(value[field])),
      name,
      'x / y / width / heightは整数で書く'
    )
  } else {
    check(type === 'usize', name, `知らないtype「${type}」`)
    check(Number.isInteger(value) && value >= 0, name, 'valueは0以上の整数にする')
  }
}

function checkItem(name, item, constants) {
  const { type, default: value, min, max, rust, renderer, portable, note } = item
  check(Object.hasOwn(EXTRA_FIELDS, type), name, `知らないtype「${type}」`)
  checkFields(name, item, [
    'type',
    'default',
    'renderer',
    'portable',
    'note',
    ...EXTRA_FIELDS[type]
  ])
  checkNote(name, note)
  check(typeof renderer === 'boolean', name, 'rendererをtrueかfalseで書く')
  // ほとんどの項目は含めるので、含めないときだけ書く
  check(portable === undefined || portable === false, name, 'portableは書くならfalseだけ')

  switch (type) {
    case 'enum':
      check(/^[A-Z][A-Za-z0-9]*$/.test(rust ?? ''), name, 'rustにenumの名前を書く')
      check(/^[a-z]+$/.test(typeof value === 'string' ? value : ''), name, '既定値は小文字の英字')
      break
    case 'bounds':
      check(
        Object.hasOwn(constants, value) && constants[value].type === 'bounds',
        name,
        `既定値の「${value}」はconstantsのboundsに無い`
      )
      break
    case 'float':
    case 'int': {
      const isNumber = type === 'int' ? Number.isInteger : Number.isFinite
      const kind = type === 'int' ? '整数' : '数'
      check(isNumber(value), name, `既定値は${kind}にする`)
      check((min === undefined) === (max === undefined), name, 'minとmaxは両方書く')
      if (min !== undefined) {
        check(isNumber(min) && isNumber(max), name, `minとmaxは${kind}にする`)
        check(min <= max, name, 'minがmaxより大きい')
        check(min <= value && value <= max, name, '既定値が範囲の外')
      }
      break
    }
    case 'bool':
      check(typeof value === 'boolean', name, '既定値はtrueかfalse')
      break
    case 'string':
      check(isPlainString(value), name, '既定値は引用符・\\・改行の無い文字列にする')
      break
    case 'list':
      check(Array.isArray(value) && value.length === 0, name, '既定値は[]だけ')
      break
    case 'map':
      check(isObject(value) && Object.keys(value).length === 0, name, '既定値は{}だけ')
      break
  }
}

/** Rustのf64は小数点が要る。serde_jsonも1と1.0を別の値と見る。 */
const float = (value) => (Number.isInteger(value) ? `${value}.0` : String(value))

const boundsFields = (value, key) =>
  BOUNDS_FIELDS.map((field) => `${key(field)}: ${value[field]}`).join(', ')

const tsDoc = (note) => (note === undefined ? [] : [`/** ${note} */`])
const rustDoc = (note) => (note === undefined ? [] : [`/// ${note}`])

function tsValue(item) {
  switch (item.type) {
    case 'bounds':
      return item.default
    case 'enum':
    case 'string':
      return `'${item.default}'`
    default:
      // 数と真偽値はそのまま、list / mapは空の[] / {}になる
      return JSON.stringify(item.default)
  }
}

function generateTs(constants, items) {
  const constantLines = constants.flatMap(([name, { type, value, note }]) => [
    ...tsDoc(note),
    type === 'bounds'
      ? `export const ${name}: Bounds = { ${boundsFields(value, (field) => field)} }`
      : `export const ${name} = ${value}`
  ])
  const rangeLines = items
    .filter(([, item]) => item.min !== undefined)
    .flatMap(([key, { min, max, note }]) => [
      ...tsDoc(note),
      `export const ${constantName(key)}_MIN = ${min}`,
      `export const ${constantName(key)}_MAX = ${max}`
    ])
  const settingLines = items.map(([key, item], index) => {
    // 範囲のある項目のnoteは、範囲の定数の上に出す
    const note = item.min === undefined && item.note !== undefined ? `  // ${item.note}\n` : ''
    const comma = index === items.length - 1 ? '' : ','
    return `${note}  ${key}: ${tsValue(item)}${comma}`
  })
  const keys = items.filter(([, item]) => item.renderer).map(([key]) => `  '${key}'`)
  const localKeys = items.filter(([, item]) => item.portable === false).map(([key]) => `  '${key}'`)

  const blocks = [
    HEADER,
    "import type { Bounds, Settings } from './settings'\n",
    `${constantLines.join('\n')}\n`,
    ...(rangeLines.length > 0 ? [`${rangeLines.join('\n')}\n`] : []),
    `export const DEFAULT_SETTINGS: Settings = {\n${settingLines.join('\n')}\n}\n`,
    `/** 画面から変えてよい項目。ほかはRustが専用の手順で書く。 */
export const RENDERER_SETTINGS_KEYS = [
${keys.join(',\n')}
] as const satisfies ReadonlyArray<keyof Settings>
`,
    `/** 設定を書き出すファイルに含めない項目(PCごとに違うものと、打鍵を数えるかどうか)。 */
export const LOCAL_SETTINGS_KEYS = [
${localKeys.join(',\n')}
] as const satisfies ReadonlyArray<keyof Settings>
`
  ]
  return blocks.join('\n')
}

/** 項目の既定値の定数。list / mapは検証が空を返すので、定数を持たない。 */
function rustDefault(item) {
  switch (item.type) {
    case 'enum': {
      const variant = item.default.charAt(0).toUpperCase() + item.default.slice(1)
      return [item.rust, `${item.rust}::${variant}`]
    }
    case 'bounds':
      return ['Bounds', item.default]
    case 'float':
      return ['f64', float(item.default)]
    case 'int':
      return ['i64', String(item.default)]
    case 'bool':
      return ['bool', String(item.default)]
    case 'string':
      return ['&str', `"${item.default}"`]
    default:
      return undefined
  }
}

function rustJsonValue(item, constants) {
  switch (item.type) {
    case 'bounds':
      return `{ ${boundsFields(constants[item.default].value, (field) => `"${field}"`)} }`
    case 'float':
      return float(item.default)
    default:
      return JSON.stringify(item.default)
  }
}

function generateRust(constants, items, source) {
  const enums = items.filter(([, item]) => item.type === 'enum').map(([, item]) => item.rust)
  const imports = [...new Set(['Bounds', ...enums])].sort()
  const constantLines = constants.flatMap(([name, { type, value, note }]) => [
    ...rustDoc(note),
    type === 'bounds'
      ? `pub const ${name}: Bounds = Bounds { ${boundsFields(value, (field) => field)} };`
      : `pub const ${name}: usize = ${value};`
  ])
  const itemLines = items.flatMap(([key, item]) => {
    const found = rustDefault(item)
    if (!found) return []
    const name = constantName(key)
    const range =
      item.min === undefined
        ? []
        : [
            `pub const ${name}_MIN: f64 = ${float(item.min)};`,
            `pub const ${name}_MAX: f64 = ${float(item.max)};`
          ]
    return [
      ...rustDoc(item.note),
      ...range,
      `pub const DEFAULT_${name}: ${found[0]} = ${found[1]};`
    ]
  })
  const keys = items.filter(([, item]) => item.renderer).map(([key]) => `    "${key}",`)
  const localKeys = items
    .filter(([, item]) => item.portable === false)
    .map(([key]) => `    "${key}",`)
  const json = items.map(([key, item]) => `  "${key}": ${rustJsonValue(item, source.constants)}`)

  const blocks = [
    HEADER,
    `use super::{${imports.join(', ')}};\n`,
    `${constantLines.join('\n')}\n`,
    `${itemLines.join('\n')}\n`,
    `/// 画面から変えてよい項目。ほかは専用の手順で書く。
pub const RENDERER_SETTINGS_KEYS: [&str; ${keys.length}] = [
${keys.join('\n')}
];
`,
    `/// 設定を書き出すファイルに含めない項目。
pub const LOCAL_SETTINGS_KEYS: [&str; ${localKeys.length}] = [
${localKeys.join('\n')}
];
`,
    `/// 既定値の全体。Settings::default()と同じことをテストで確かめる。
#[cfg(test)]
pub const DEFAULTS_JSON: &str = r#"{
${json.join(',\n')}
}"#;
`
  ]
  return blocks.join('\n')
}

/** 元(settings.source.jsonを読んだもの)から、2つの生成物の全文を作る。書き間違いは項目名を入れたErrorで止める。 */
export function generate(source) {
  const constants = Object.entries(source.constants)
  const items = Object.entries(source.settings)
  for (const [name, constant] of constants) checkConstant(name, constant)
  for (const [name, item] of items) checkItem(name, item, source.constants)
  return { ts: generateTs(constants, items), rust: generateRust(constants, items, source) }
}

// テストがimportしただけで書き換わらないように、直接動かしたときだけ書く
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = new URL('../', import.meta.url)
  const { ts, rust } = generate(JSON.parse(readFileSync(new URL(SOURCE, root), 'utf8')))
  writeFileSync(new URL(OUT_TS, root), ts)
  writeFileSync(new URL(OUT_RUST, root), rust)
  console.log(`${OUT_TS}と${OUT_RUST}を作った`)
}
