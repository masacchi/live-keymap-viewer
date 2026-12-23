/**
 * キーを探す(engine/keyFinder.ts)。モックのCornixで、記号以外のキーの打ち方と絞り込みを確かめる。
 * 設計の理由はdocs/ARCHITECTURE.md §6。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import {
  buildKeyFinder,
  FINDER_GROUPS,
  type FinderEntry,
  filterFinderEntries,
  type KeyFinderInput
} from '@/engine/keyFinder'
import { summarizeLayers } from '@/engine/layerSummary'
import { routeSteps, SYMBOLS, type SymbolRoute } from '@/engine/symbolRoutes'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import type { LabelMode } from '@/keycodes/labels'
import { knobButtonsFor } from '@/layout/knobButtons'

const KC_VOLU = 0xa9
const QK_MACRO_0 = 0x7700
const LCTL_C = 0x0106

/** マクロ0: 「lgtm」を打ってEnter(Vialの形式。tests/dynamicEntries.test.tsと同じ書き方)。 */
const LGTM = [0x6c, 0x67, 0x74, 0x6d, 0x01, 0x01, 0x28]

/** モックのCornixそのまま。 */
let cornix: KeyboardSnapshot
/** L0のQをM0に、WをCtrl+Cにしたもの(Cornixのキーマップにはマクロもモディファイア付きのキーも無い)。 */
let edited: KeyboardSnapshot

async function load(transport: MockTransport): Promise<KeyboardSnapshot> {
  await transport.open()
  return loadKeyboard(transport)
}

beforeAll(async () => {
  cornix = await load(new MockTransport({ unlocked: true }))
  const transport = new MockTransport({
    unlocked: true,
    macros: { count: 4, buffer: new Uint8Array([...LGTM, 0]), bufferSize: 256 }
  })
  transport.setKeycode(0, 0, 1, QK_MACRO_0)
  transport.setKeycode(0, 0, 2, LCTL_C)
  edited = await load(transport)
})

/** useKeymapGuideと同じ材料で一覧を作る。overrideで一部を差し替える。 */
function entries(
  snapshot: KeyboardSnapshot = cornix,
  mode: LabelMode = 'jis',
  override: Partial<KeyFinderInput> = {}
): FinderEntry[] {
  const summary = summarizeLayers(snapshot)
  return buildKeyFinder({
    keymap: snapshot.keymap,
    encoders: snapshot.encoders,
    knobButtons: knobButtonsFor(snapshot.definition),
    labelMode: mode,
    labelContext: {
      customKeycodes: snapshot.definition.customKeycodes,
      tapDance: snapshot.tapDance,
      macros: snapshot.macros,
      combos: snapshot.combos
    },
    reachable: (layer) => summary[layer].triggers.length > 0,
    ...override
  })
}

function named(list: readonly FinderEntry[], name: string): FinderEntry {
  const found = list.find((entry) => entry.name === name)
  if (!found) throw new Error(`${name}が一覧に無い: ${list.map((entry) => entry.name).join(', ')}`)
  return found
}

const names = (list: readonly FinderEntry[]): string[] => list.map((entry) => entry.name)

const F_KEYS = Array.from({ length: 12 }, (_, i) => `F${i + 1}`)

describe('buildKeyFinder: 記号はいまの記号の出し方のまま', () => {
  it('記号は先頭に、SYMBOLSの順で全部並ぶ(出せないものも残す)', () => {
    const list = entries()
    const symbols = list.filter((entry) => entry.group === 'symbol')
    expect(names(symbols)).toEqual([...SYMBOLS])
    expect(list.slice(0, SYMBOLS.length)).toEqual(symbols)
    expect(named(list, '@').routes[0]).toMatchObject({
      layer: 2,
      row: 0,
      col: 2,
      shift: false,
      cost: 1
    })
  })

  it('記号を出すキーは記号のカードだけで出し、ほかの群に重ねない', () => {
    for (const entry of entries()) {
      if (entry.group !== 'symbol') expect(SYMBOLS).not.toContain(entry.label.main)
    }
  })
})

describe('buildKeyFinder: 記号以外', () => {
  it('ファンクションキー: F5はL3のTの位置(Del長押し + T)', () => {
    const f5 = named(entries(), 'F5')
    expect(f5.group).toBe('fn')
    expect(f5.routes[0]).toMatchObject({
      layer: 3,
      row: 0,
      col: 5,
      shift: false,
      tap: false,
      cost: 1
    })
  })

  it('群の中は生のキーコードの順(F1 → F12)', () => {
    expect(names(entries().filter((entry) => entry.group === 'fn'))).toEqual(F_KEYS)
  })

  it('キーマップに無いもの(PrtSc)は一覧に出さない', () => {
    expect(entries().some((entry) => entry.label.main === 'PrtSc')).toBe(false)
  })

  it('ノブの割り当ても探す。音量+は左のノブ(0番)の右回しで、押し込みキーの位置を光らせる', () => {
    const up = named(entries(), '音量+')
    expect(up.group).toBe('media')
    expect(up.routes[0]).toMatchObject({
      layer: 0,
      row: 2,
      col: 6,
      cost: 0,
      knob: { index: 0, direction: 1 }
    })
    expect(named(entries(), '音量−').routes[0].knob).toEqual({ index: 0, direction: 0 })
  })

  it('上のレイヤーの同じ位置にL0と同じキーがあれば、経路にしない(消音・音量+はL0の1つだけ)', () => {
    const mute = named(entries(), '消音(ミュート)')
    expect(mute.group).toBe('media')
    expect(mute.routes).toHaveLength(1)
    expect(mute.routes[0]).toMatchObject({ layer: 0, row: 2, col: 6, cost: 0 })
    expect(mute.routes[0].knob).toBeUndefined()
    expect(named(entries(), '音量+').routes).toHaveLength(1)
  })

  it('押し込みキーの分からないノブの割り当ては探さない(光らせる場所が無い)', () => {
    const list = entries(cornix, 'jis', { knobButtons: [] })
    expect(list.some((entry) => entry.name === '音量+')).toBe(false)
    // 押し込みキーそのもの(消音)は行列のキーなので残る
    expect(list.some((entry) => entry.name === '消音(ミュート)')).toBe(true)
  })

  it('マウス: 左クリックはL3のNの位置、ホイールの↑は右のノブ(1番)の左回し', () => {
    const click = named(entries(), '左(クリック)')
    expect(click.group).toBe('mouse')
    expect(click.routes[0]).toMatchObject({ layer: 3, row: 6, col: 5, cost: 1 })
    expect(named(entries(), '↑(ホイール)').routes[0]).toMatchObject({
      layer: 0,
      row: 5,
      col: 6,
      knob: { index: 1, direction: 0 }
    })
  })

  it('カスタムキー: BT0はL4にあり、titleを説明に持つ', () => {
    const bt0 = named(entries(), 'BT0')
    expect(bt0).toMatchObject({ group: 'custom', label: { description: 'Bluetooth Channel 0' } })
    expect(bt0.routes[0]).toMatchObject({ layer: 4, row: 1, col: 0, cost: 1 })
  })

  it('LT・Tap Danceの長押し側は、行き先のレイヤーの切り替えとして出す(L2はSpace長押し)', () => {
    const list = entries()
    expect(names(list.filter((entry) => entry.group === 'layer'))).toEqual([
      'L1(押している間)',
      'L2(押している間)',
      'L3(押している間)',
      'L4(押している間)'
    ])
    const l2 = named(list, 'L2(押している間)')
    expect(l2).toMatchObject({ targetLayer: 2, label: { main: 'L2', sub: '押している間' } })
    expect(l2.routes[0]).toMatchObject({
      layer: 0,
      row: 7,
      col: 5,
      tap: false,
      hold: true,
      cost: 0.5
    })
    // L4は右下のTD(3)の長押し
    expect(named(list, 'L4(押している間)').routes[0]).toMatchObject({
      layer: 0,
      row: 7,
      col: 0,
      hold: true,
      cost: 0.5
    })
  })

  it('タップ側はそのキーとして出す(SpaceはLT2のタップ)', () => {
    const space = named(entries(), 'Space')
    expect(space.group).toBe('special')
    expect(space.routes[0]).toMatchObject({ layer: 0, row: 7, col: 5, tap: true, cost: 0.5 })
    expect(space.routes[0].hold).toBeFalsy()
  })

  it('数字はL1にある(Cornixには数字の段が無い)', () => {
    const one = named(entries(), '1')
    expect(one.group).toBe('alnum')
    expect(one.routes[0]).toMatchObject({ layer: 1, row: 0, col: 1, cost: 1 })
  })

  it('群はFINDER_GROUPSの順に並ぶ', () => {
    const order = entries().map((entry) => FINDER_GROUPS.indexOf(entry.group))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('記号以外は、打ち方のあるものだけ', () => {
    const others = entries().filter((entry) => entry.group !== 'symbol')
    expect(others.length).toBeGreaterThan(0)
    expect(others.every((entry) => entry.routes.length > 0)).toBe(true)
  })

  it('入れないレイヤーのキーは出さない(L3に入れなければF5は無い)', () => {
    const list = entries(cornix, 'jis', { reachable: (layer) => layer !== 3 })
    expect(list.some((entry) => entry.name === 'F5')).toBe(false)
    expect(list.some((entry) => entry.name === '1')).toBe(true)
  })

  it('名前は表記に合わせる(USでは音量+がVol+)', () => {
    const volumeUp = entries(cornix, 'us').find((entry) => entry.id === `kc:${KC_VOLU}`)
    expect(volumeUp?.name).toBe('Vol+')
  })

  it('マクロ: M0は置いた位置にあり、中身を説明に持つ', () => {
    const m0 = named(entries(edited), 'M0')
    expect(m0).toMatchObject({ group: 'macro', label: { description: 'マクロ: "lgtm" Enter' } })
    expect(m0.routes[0]).toMatchObject({ layer: 0, row: 0, col: 1, cost: 0 })
  })

  it('Shiftで記号にならないモディファイア付きのキーは「Ctrl+C」と呼び、モディファイアの群に入れる', () => {
    const copy = named(entries(edited), 'Ctrl+C')
    expect(copy.group).toBe('mod')
    expect(copy.routes[0]).toMatchObject({ layer: 0, row: 0, col: 2, cost: 0 })
  })

  it('読めていないTap Danceは、そのまま「TD3」として出す', () => {
    const list = entries(cornix, 'jis', {
      labelContext: { customKeycodes: cornix.definition.customKeycodes }
    })
    const td3 = named(list, 'TD3')
    expect(td3.group).toBe('other')
    expect(td3.routes[0]).toMatchObject({ layer: 0, row: 7, col: 0, tap: false, cost: 0 })
  })
})

describe('filterFinderEntries', () => {
  it('空(空白だけ)なら、全部を一覧の順のまま返す', () => {
    const list = entries()
    expect(filterFinderEntries(list, '')).toEqual(list)
    expect(filterFinderEntries(list, '  ')).toEqual(list)
  })

  it('名前と同じものを先に、次に名前がそれで始まるものを並べる(f1 → F1、F10〜F12)', () => {
    expect(names(filterFinderEntries(entries(), 'f1'))).toEqual(['F1', 'F10', 'F11', 'F12'])
  })

  it('全角で打っても当たる(Ｆ５)', () => {
    expect(names(filterFinderEntries(entries(), 'Ｆ５'))).toEqual(['F5'])
  })

  it('日本語の表示で当たる(音量)', () => {
    expect(names(filterFinderEntries(entries(), '音量'))).toEqual(['音量+', '音量−'])
  })

  it('いまの表記がJISでも、USの表示で当たる(vol)', () => {
    expect(names(filterFinderEntries(entries(), 'vol'))).toEqual(['音量+', '音量−'])
  })

  it('空白で区切ると、すべてを含むものだけ残す(補足と組み合わせる)', () => {
    expect(names(filterFinderEntries(entries(), 'マウス ←'))).toEqual(['←(マウス移動)'])
  })

  it('カスタムキーの説明(title)で当たる', () => {
    expect(names(filterFinderEntries(entries(), 'bluetooth'))).toEqual(['BT0', 'BT1', 'BT2'])
  })

  it('マクロの中身で当たる', () => {
    expect(names(filterFinderEntries(entries(edited), 'lgtm'))).toEqual(['M0'])
  })

  it('記号はその文字で当たる。Shift側の文字では、ほかのキーに当てない', () => {
    // USではKC_2のShift側が@だが、数字の2は出さない
    expect(names(filterFinderEntries(entries(), '@'))).toEqual(['@'])
    expect(names(filterFinderEntries(entries(cornix, 'us'), '@'))).toEqual(['@'])
  })

  it('レイヤーの切り替えは番号と、付けた名前で当たる', () => {
    const list = entries()
    expect(filterFinderEntries(list, 'l2')[0].name).toBe('L2(押している間)')
    expect(names(filterFinderEntries(list, '記号', ['', '', '記号']))).toEqual(['L2(押している間)'])
    expect(filterFinderEntries(list, '記号')).toEqual([])
  })

  it('コンボの説明では当たらない(Escで探して、コンボの構成キーのSまで出さない)', () => {
    const list = entries(cornix, 'jis', {
      labelContext: {
        customKeycodes: cornix.definition.customKeycodes,
        tapDance: cornix.tapDance,
        combos: [{ index: 0, keys: [0x16, 0x07], output: 0x29 }] // S + D → Esc
      }
    })
    expect(names(filterFinderEntries(list, 'esc'))).toEqual(['Esc'])
  })
})

describe('routeSteps: 長押し・ノブ・タップ', () => {
  const route = (over: Partial<SymbolRoute>): SymbolRoute => ({
    layer: 0,
    row: 0,
    col: 0,
    shift: false,
    tap: false,
    cost: 0,
    ...over
  })

  it('長押しは「Space長押し」と言う', () => {
    expect(routeSteps(route({ hold: true, cost: 0.5 }), 'Space', null)).toEqual([
      { kind: 'key', text: 'Space長押し' }
    ])
  })

  it('ノブは回す向きで言い、ほかのレイヤーなら先にレイヤーを書く', () => {
    expect(routeSteps(route({ knob: { index: 0, direction: 1 } }), '消音', null)).toEqual([
      { kind: 'key', text: 'ノブを右に回す' }
    ])
    expect(
      routeSteps(
        route({ layer: 3, cost: 1, knob: { index: 0, direction: 0 } }),
        '消音',
        'Del長押し'
      )
    ).toEqual([
      { kind: 'layer', layer: 3, text: 'Del長押し' },
      { kind: 'key', text: 'ノブを左に回す' }
    ])
  })

  it('タップと長押しを兼ねるキーのタップは「タップ」と添える(いまのまま)', () => {
    expect(routeSteps(route({ tap: true, cost: 0.5 }), '`', null)).toEqual([
      { kind: 'key', text: '`タップ' }
    ])
  })
})
