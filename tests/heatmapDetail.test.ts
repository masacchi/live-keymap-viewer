/** ヒートマップを詳しくする: レイヤーごとの数え方・保存・左右の手・使っていないキー・CSV。 */
import { beforeAll, describe, expect, it } from 'vitest'
import { emptyMatrix, type HoldMode, LayerEngine, type LayerSnapshot } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { buildGeometry, keyId, type PhysicalKey } from '@/layout/geometry'
import { findHandSplit } from '@/layout/oneHand'
import {
  addPresses,
  countsFor,
  type HeatmapData,
  HeatmapStore,
  handShare,
  type KeyPress,
  newPresses,
  unknownCounts,
  unusedKeys
} from '@/lib/heatmap'
import { buildHeatmapCsv } from '@/lib/heatmapCsv'

const SINCE = '2026-09-27T00:00:00.000Z'
const SPACE = '7,5' // LT2(KC_SPACE)
const Q = '0,1' // L2にも割り当てがある
const CTRL = '1,0' // L2では透過

let snapshot: KeyboardSnapshot
let keys: PhysicalKey[]
beforeAll(async () => {
  const transport = new MockTransport({ unlocked: true })
  await transport.open()
  snapshot = await loadKeyboard(transport)
  keys = buildGeometry(snapshot.definition.layouts.keymap, {
    rows: snapshot.rows,
    cols: snapshot.cols
  }).keys
})

/** 押しているキーの一覧を時刻順に流し、数えた打鍵を並べる。 */
function replay(holdMode: HoldMode, steps: Array<[at: number, held: string[]]>): KeyPress[] {
  const engine = new LayerEngine({ ...snapshot, holdMode, tappingTerm: 200 })
  let previous: LayerSnapshot['held'] = new Map()
  return steps.flatMap(([at, held]) => {
    const matrix = emptyMatrix(snapshot.rows, snapshot.cols).map((row, r) =>
      row.map((_, c) => held.includes(keyId(r, c)))
    )
    const layers = engine.update(matrix, at)
    const presses = newPresses(
      previous,
      layers.held,
      (row, col) => engine.resolveKey(row, col, layers).sourceLayer
    )
    previous = layers.held
    return presses
  })
}

describe('どのレイヤーの割り当てを押したかで数える', () => {
  it('レイヤーに入ってから押したキーはそのレイヤー、透過ならたどった先のレイヤー', () => {
    const presses = replay('hold-on-other-key-press', [
      [0, [SPACE]],
      [250, [SPACE]],
      [260, [SPACE, Q]],
      [300, [SPACE, Q]], // 押しっぱなしは数え直さない
      [310, [SPACE]],
      [320, [SPACE, CTRL]]
    ])
    expect(presses).toEqual([
      { id: SPACE, layer: 0 },
      { id: Q, layer: 2 },
      { id: CTRL, layer: 0 }
    ])
  })

  it('長押しかタップか決まるまでは数えず、決まったレイヤーで1回数える', () => {
    // Spaceを先に離した(タップだった)ので、QはL0
    const tapped = replay('permissive-hold', [
      [0, [SPACE]],
      [30, [SPACE, Q]],
      [60, [Q]],
      [90, []]
    ])
    expect(tapped).toEqual([
      { id: SPACE, layer: 0 },
      { id: Q, layer: 0 }
    ])
    // 押し続けて長押しに決まったので、QはL2
    const held = replay('permissive-hold', [
      [0, [SPACE]],
      [30, [SPACE, Q]],
      [250, [SPACE, Q]],
      [260, [SPACE]]
    ])
    expect(held.at(-1)).toEqual({ id: Q, layer: 2 })
    expect(held).toHaveLength(2)
  })

  it('決まる前に離したキーも落とさない(Permissive Holdでは、離したことで長押しに決まる)', () => {
    const presses = replay('permissive-hold', [
      [0, [SPACE]],
      [30, [SPACE, Q]],
      [60, [SPACE]],
      [90, []]
    ])
    expect(presses).toEqual([
      { id: SPACE, layer: 0 },
      { id: Q, layer: 2 }
    ])
  })
})

describe('数を足す・取り出す', () => {
  const old: HeatmapData = { since: SINCE, counts: { [Q]: 5 } } // レイヤーを数えていない版の保存

  it('合計とレイヤーごとの両方に足す。数えるものが無ければ同じものを返す', () => {
    const next = addPresses(old, [
      { id: Q, layer: 2 },
      { id: Q, layer: 2 },
      { id: SPACE, layer: 0 }
    ])
    expect(next).toEqual({
      since: SINCE,
      counts: { [Q]: 7, [SPACE]: 1 },
      layers: { 0: { [SPACE]: 1 }, 2: { [Q]: 2 } }
    })
    expect(old.counts).toEqual({ [Q]: 5 })
    expect(addPresses(next, [])).toBe(next)
  })

  it('全部はこれまでの合計のまま、前の版で数えたぶんは「レイヤー不明」になる', () => {
    const data = addPresses(old, [{ id: Q, layer: 2 }])
    expect(countsFor(data, null)).toBe(data.counts)
    expect(countsFor(data, 2)).toEqual({ [Q]: 1 })
    expect(countsFor(data, 4)).toEqual({})
    expect(countsFor(old, 0)).toEqual({})
    expect(unknownCounts(data)).toEqual({ [Q]: 5 })
    expect(unknownCounts({ since: SINCE, counts: { [Q]: 1 }, layers: { 0: { [Q]: 1 } } })).toEqual(
      {}
    )
  })
})

describe('保存', () => {
  const memory = (saved: unknown) => {
    const map = new Map([['lkv.heatmap.uid1', JSON.stringify(saved)]])
    return new HeatmapStore({
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key)
    })
  }

  it('前の版が保存したものを、そのまま読む', () => {
    expect(memory({ since: SINCE, counts: { [Q]: 5 } }).load('uid1')?.counts).toEqual({ [Q]: 5 })
  })

  it('レイヤーごとの数も読み書きできる', () => {
    const data: HeatmapData = { since: SINCE, counts: { [Q]: 5 }, layers: { 2: { [Q]: 3 } } }
    const store = memory(null)
    store.save('uid1', data)
    expect(store.load('uid1')).toEqual(data)
  })

  it('レイヤーごとの数だけが壊れていたら、合計は残す', () => {
    for (const layers of ['x', { 2: { [Q]: -1 } }, { abc: { [Q]: 1 } }, { 2: null }]) {
      const loaded = memory({ since: SINCE, counts: { [Q]: 5 }, layers }).load('uid1')
      expect(loaded?.counts).toEqual({ [Q]: 5 })
      expect(loaded?.layers).toBeUndefined()
    }
  })
})

describe('左右の手', () => {
  it('左右の回数と割合を出す。割合は合わせて100になる', () => {
    const split = findHandSplit(keys)
    expect(handShare({ '0,1': 2, '4,1': 1 }, keys, split)).toEqual({
      left: 2,
      right: 1,
      leftPercent: 67
    })
  })

  it('分かれていないキーボードと、まだ何も数えていないときは出さない', () => {
    expect(handShare({ '0,1': 2 }, keys, null)).toBeNull()
    expect(handShare({}, keys, findHandSplit(keys))).toBeNull()
  })
})

describe('使っていないキー', () => {
  it('全部: どこかのレイヤーに割り当てがあって、一度も押していないキー', () => {
    const data = { since: SINCE, counts: { [Q]: 1 } }
    const unused = unusedKeys(keys, snapshot.keymap, data, null)
    expect(unused).toHaveLength(keys.length - 1)
    expect(unused).not.toContain(Q)
  })

  it('レイヤーごと: そのレイヤーの割り当てだけを見る。透過と無効は数えない', () => {
    // L0のQを何度押していても、L2のその位置は使っていない
    const data = { since: SINCE, counts: { [Q]: 9 }, layers: { 0: { [Q]: 9 } } }
    expect(unusedKeys(keys, snapshot.keymap, data, 0)).not.toContain(Q)
    const onL2 = unusedKeys(keys, snapshot.keymap, data, 2)
    expect(onL2).toContain(Q)
    expect(onL2).not.toContain(CTRL)
    const blank = snapshot.keymap.map((rows) => rows.map((row) => row.map(() => 0)))
    expect(unusedKeys(keys, blank, data, null)).toEqual([])
  })
})

describe('CSV', () => {
  const key = (row: number, col: number, x: number): PhysicalKey => ({
    row,
    col,
    x,
    y: 0,
    width: 1,
    height: 1,
    rotationAngle: 0,
    rotationX: 0,
    rotationY: 0,
    layoutIndex: -1,
    layoutOption: -1
  })

  it('レイヤーとキーの組ごとに1行。回数0は使っていない割り当て、前の版のぶんは「不明」', () => {
    const labels = new Map([
      [0x04, 'A'],
      [0x05, 'B'],
      [0x06, 'C'],
      [0x36, ',']
    ])
    const csv = buildHeatmapCsv({
      data: {
        since: SINCE,
        counts: { '0,0': 7, '0,1': 1 },
        layers: { 0: { '0,0': 2, '0,1': 1 }, 1: { '0,0': 1 } }
      },
      keys: [key(0, 0, 0), key(0, 1, 3)],
      // L1の(0,1)は透過なので行を作らない
      keymap: [[[0x04, 0x36]], [[0x05, 0x01]], [[0x06, 0x00]]],
      layerNames: ['基本', '記号,"数字"'],
      split: { x: 2, gap: 2 },
      labelOf: (raw) => labels.get(raw) ?? '?'
    })
    // ExcelがUTF-8と分かるようにBOMを付け、改行はCRLFにする
    expect(csv.startsWith('\ufeff')).toBe(true)
    expect(csv.slice(1).split('\r\n')).toEqual([
      'レイヤー,レイヤー名,行,列,手,キー,キーコード,回数',
      'L0,基本,0,0,左,A,KC_A,2',
      'L0,基本,0,1,右,",",KC_COMMA,1',
      'L1,"記号,""数字""",0,0,左,B,KC_B,1',
      'L2,,0,0,左,C,KC_C,0',
      '不明,,0,0,左,A,,4',
      ''
    ])
  })

  it('割り当てを消したキーも、数えた回数は残す(行の合計が全体の回数と合うように)', () => {
    const csv = buildHeatmapCsv({
      data: { since: SINCE, counts: { '0,0': 3 }, layers: { 1: { '0,0': 3 } } },
      keys: [key(0, 0, 0)],
      keymap: [[[0x04]], [[0x01]]],
      layerNames: [],
      split: null,
      labelOf: () => 'x'
    })
    expect(csv).toContain('L1,,0,0,,x,KC_TRNS,3')
  })
})
