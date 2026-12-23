/**
 * キーマップにある働き(F5・音量・マクロ・レイヤーの切り替えなど)を一覧にして、名前で絞り込む。
 *
 * 1つの働き(キーコード)を1件にし、置き場所を打ち方(経路)として並べる。同じキーが何か所に
 * あっても件は増やさない(「Ctrlはどこ?」には、2つの打ち方を出せばよい)。経路の形は記号と同じ
 * (engine/symbolRoutes.ts)なので、選んだあとの図の見せ方も記号と共通になる。
 *
 * 記号はfindSymbolRoutesの結果をそのまま先頭の群にし、記号を出すキーはほかの群に入れない
 * (同じものが2か所に出ると、どちらを見ればよいか迷う)。コンボで出るキーは探さない
 * (「レイヤー → Shift → 1つのキー」という経路の形に乗らない)。
 */
import { decodeKeycode, KC_NO, KC_TRNS, type Keycode, QK_MOMENTARY } from '../keycodes/decode'
import {
  type KeyLabel,
  type LabelContext,
  type LabelMode,
  labelForKeycode
} from '../keycodes/labels'
import type { KnobButton } from '../layout/knobButtons'
import { findSymbolRoutes, SYMBOLS, type SymbolRoute } from './symbolRoutes'

export type FinderGroup =
  | 'symbol'
  | 'fn'
  | 'nav'
  | 'special'
  | 'media'
  | 'mouse'
  | 'mod'
  | 'layer'
  | 'macro'
  | 'custom'
  | 'alnum'
  | 'other'

/**
 * 一覧に並べる群の順。記号が先頭なのは、いちばんよく探すため。英数字が後ろなのは、
 * たいていベースレイヤーにあって探すことが少ないため。
 */
export const FINDER_GROUPS: readonly FinderGroup[] = [
  'symbol',
  'fn',
  'nav',
  'special',
  'media',
  'mouse',
  'mod',
  'layer',
  'macro',
  'custom',
  'alnum',
  'other'
]

export interface FinderEntry {
  /** 一覧の中で一意。記号は`sym:<文字>`、ほかは`kc:<生のキーコード(10進)>`。Reactのkeyにも使う。 */
  id: string
  group: FinderGroup
  /** 読み上げ・ツールチップ・縁のラベルに使う名前。 */
  name: string
  /** いまの表記のラベル。記号はmainがその文字、レイヤーの切り替えはmainが`L<n>`。 */
  label: KeyLabel
  /** レイヤーの切り替えだけ: 行き先のレイヤー。 */
  targetLayer?: number
  /** 絞り込みに当てる文字。NFKCで正規化して小文字にし、改行でつないだもの。 */
  searchText: string
  /** 打ち方(手数の少ない順)。記号以外は1つ以上ある。 */
  routes: SymbolRoute[]
}

export interface KeyFinderInput {
  /** [layer][row][col]の生キーコード。 */
  keymap: number[][][]
  /** [layer][encoder][direction]の生キーコード(KeyboardSnapshot.encoders)。 */
  encoders: number[][][]
  /** 押し込みキーの分かるノブ(layout/knobButtons.ts)。 */
  knobButtons: readonly KnobButton[]
  /** 表示の表記。絞り込みには両方の表記を使う。 */
  labelMode: LabelMode
  /** 名前を引く材料(useKeymapGuideのlabelContext)。コンボはこの中で外す。 */
  labelContext: LabelContext
  /** そのレイヤーに入れるか(findSymbolRoutesと同じ)。 */
  reachable: (layer: number) => boolean
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

/** 打った文字を、空白を1つに詰めた形にする(全角の空白はNFKCで半角になる)。 */
function normalizeQuery(query: string): string {
  return normalize(query).trim().replace(/\s+/g, ' ')
}

function groupOf(keycode: Keycode, label: KeyLabel): FinderGroup {
  switch (keycode.kind) {
    case 'macro':
      return 'macro'
    case 'user':
      return 'custom'
    case 'layer':
    case 'layerMod':
      return 'layer'
    case 'mods':
    case 'oneShotMod':
      return 'mod'
    case 'basic': {
      if (label.category === 'alpha' || label.category === 'num') return 'alnum'
      if (label.category === 'fn') return 'fn'
      if (label.category === 'mod') return 'mod'
      if (/^KC_(HOME|END|PGUP|PGDOWN|LEFT|RIGHT|UP|DOWN)$/.test(keycode.name)) return 'nav'
      if (keycode.raw >= 0xcd && keycode.raw <= 0xdf) return 'mouse'
      if (keycode.raw >= 0xa5 && keycode.raw <= 0xbe) return 'media'
      if (keycode.raw < 0xa5) return 'special'
      return 'other'
    }
    default:
      return 'other'
  }
}

/** 画面で呼ぶ名前。モディファイア付きは「Ctrl+C」、ほかは補足があれば「消音(ミュート)」。 */
function nameOf(keycode: Keycode, label: KeyLabel): string {
  if (!label.sub) return label.main
  if (keycode.kind === 'mods') return `${label.sub}+${label.main}`
  return `${label.main}(${label.sub})`
}

/** 1件ぶん(経路は後から足す)。 */
function createEntry(raw: number, input: KeyFinderInput, context: LabelContext): FinderEntry {
  const keycode = decodeKeycode(raw)
  const targetLayer =
    keycode.kind === 'layer' || keycode.kind === 'layerMod' ? keycode.layer : undefined
  // レイヤーの切り替えは、図のキーの「MO2」ではなく、ツールバーの一覧と同じ「L2」で呼ぶ
  const labelIn = (mode: LabelMode): KeyLabel => {
    const label = labelForKeycode(keycode, mode, context)
    return targetLayer === undefined ? label : { ...label, main: `L${targetLayer}` }
  }
  const label = labelIn(input.labelMode)
  // いまの表記がJISでも「vol」で見つかるように、両方の表記を当てる。Shift側の文字は入れない
  // (「@」でUSの数字の2まで出る)。QMKの名前も入れない(「bt」でKC_BTN1まで当たる)
  const texts = (['jis', 'us'] as const).flatMap((mode) => {
    const { main, sub, description } = labelIn(mode)
    return [main, sub, description]
  })
  return {
    id: `kc:${raw}`,
    group: groupOf(keycode, label),
    name: nameOf(keycode, label),
    label,
    ...(targetLayer === undefined ? {} : { targetLayer }),
    searchText: normalize([...new Set(texts.filter(Boolean))].join('\n')),
    routes: []
  }
}

/** 手数 → レイヤー → 行 → 列の順。同じならキーをノブより先にする。 */
function compareRoutes(a: SymbolRoute, b: SymbolRoute): number {
  return (
    a.cost - b.cost ||
    a.layer - b.layer ||
    a.row - b.row ||
    a.col - b.col ||
    Number(a.knob !== undefined) - Number(b.knob !== undefined)
  )
}

/** idの中の生キーコード(群の中の並びに使う)。 */
function rawOf(entry: FinderEntry): number {
  return Number(entry.id.slice('kc:'.length))
}

function compareEntries(a: FinderEntry, b: FinderEntry): number {
  return (
    FINDER_GROUPS.indexOf(a.group) - FINDER_GROUPS.indexOf(b.group) ||
    // レイヤーの切り替えだけは行き先の順(MO・TGなどが混ざっても、レイヤーでまとまる)
    (a.targetLayer ?? 0) - (b.targetLayer ?? 0) ||
    rawOf(a) - rawOf(b)
  )
}

export function buildKeyFinder(input: KeyFinderInput): FinderEntry[] {
  const { keymap, encoders, labelMode, reachable } = input
  // コンボの説明は使わない(Escで探すと、コンボの構成キーのSまで当たる)
  const context: LabelContext = { ...input.labelContext, combos: undefined }

  const symbolRoutes = findSymbolRoutes({
    keymap,
    labelOf: (keycode) => labelForKeycode(keycode, labelMode, context),
    reachable
  })
  const symbols = SYMBOLS.map<FinderEntry>((symbol) => ({
    id: `sym:${symbol}`,
    group: 'symbol',
    name: symbol,
    label: { main: symbol, category: 'sym' },
    searchText: normalize(symbol),
    routes: symbolRoutes.get(symbol) ?? []
  }))

  const others = new Map<number, FinderEntry>()
  const add = (raw: number, route: SymbolRoute): void => {
    if (raw === KC_NO || raw === KC_TRNS) return
    let entry = others.get(raw)
    if (!entry) {
      entry = createEntry(raw, input, context)
      // 記号を出すキーは記号のカードで出す
      if (SYMBOLS.includes(entry.label.main)) return
      others.set(raw, entry)
    }
    entry.routes.push(route)
  }

  keymap.forEach((rows, layer) => {
    if (layer !== 0 && !reachable(layer)) return
    const layerCost = layer > 0 ? 1 : 0

    rows.forEach((cols, row) => {
      cols.forEach((raw, col) => {
        if (raw === KC_NO || raw === KC_TRNS) return
        // ベースと同じキーを置いただけの場所は、打ち方にしない(レイヤーに入る意味が無い)
        if (layer > 0 && keymap[0]?.[row]?.[col] === raw) return
        const at = { layer, row, col, shift: false }
        const plain: SymbolRoute = { ...at, tap: false, cost: layerCost }
        const tap: SymbolRoute = { ...at, tap: true, cost: layerCost + 0.5 }
        const hold: SymbolRoute = { ...at, tap: false, hold: true, cost: layerCost + 0.5 }

        const keycode = decodeKeycode(raw)
        switch (keycode.kind) {
          case 'layerTap':
            add(keycode.inner.raw, tap)
            // 長押し側はMO(n)として入れる。押しているあいだ入る働きは同じなので、1件にまとまる
            add(QK_MOMENTARY + keycode.layer, hold)
            break
          case 'modTap':
            // 長押し側のモディファイアは入れない(単独のキーがたいていベースにある)
            add(keycode.inner.raw, tap)
            break
          case 'tapDance': {
            const dance = context.tapDance?.[keycode.index]
            if (dance) {
              add(dance.onTap, tap)
              add(dance.onHold, hold)
            } else {
              add(raw, plain)
            }
            break
          }
          default:
            add(raw, plain)
        }
      })
    })

    // ノブの割り当て。押し込みキーの分からないノブは、光らせる場所が無いので入れない
    for (const { index, row, col } of input.knobButtons) {
      for (const direction of [0, 1] as const) {
        const raw = encoders[layer]?.[index]?.[direction]
        if (raw === undefined) continue
        if (layer > 0 && encoders[0]?.[index]?.[direction] === raw) continue
        add(raw, {
          layer,
          row,
          col,
          shift: false,
          tap: false,
          cost: layerCost,
          knob: { index, direction }
        })
      }
    }
  })

  const rest = [...others.values()].sort(compareEntries)
  for (const entry of rest) entry.routes.sort(compareRoutes)
  return [...symbols, ...rest]
}

/**
 * 打った文字で絞り込む。空白で区切った語をすべて含むものを残し、名前が打った文字と同じもの →
 * それで始まるもの → ほか、の順に並べる(同じ段の中は一覧の順のまま。「f1」でF1が先)。
 * レイヤー名は設定にあって一覧を作り直さずに済むよう、ここで受け取る。
 */
export function filterFinderEntries(
  entries: readonly FinderEntry[],
  query: string,
  layerNames: readonly string[] = []
): FinderEntry[] {
  const wanted = normalizeQuery(query)
  if (!wanted) return [...entries]
  const words = wanted.split(' ')
  const rank = (entry: FinderEntry): number => {
    const main = normalize(entry.label.main)
    if (main === wanted) return 0
    return main.startsWith(wanted) ? 1 : 2
  }
  return entries
    .filter((entry) => {
      const layerName =
        entry.targetLayer === undefined ? '' : normalize(layerNames[entry.targetLayer] ?? '')
      const text = `${entry.searchText}\n${layerName}`
      return words.every((word) => text.includes(word))
    })
    .sort((a, b) => rank(a) - rank(b))
}
