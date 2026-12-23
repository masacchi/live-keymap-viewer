/**
 * Key Overrideを読んで、キーの説明とkeymap.jsonに出す。設計はdocs/design/key-override-combo.md §2。
 */
import { describe, expect, it } from 'vitest'
import { type MockOptions, MockTransport } from '@/hid/mockTransport'
import {
  type CachedKeymap,
  type CacheSet,
  keymapUnchanged,
  loadCachedKeyboard,
  loadKeyboard,
  reloadKeymap,
  type VialDefinition
} from '@/hid/vial'
import { decodeKeycode } from '@/keycodes/decode'
import { formatKeyOverride, type KeyOverrideEntry } from '@/keycodes/dynamicEntries'
import { keyNameFor, labelForKeycode, outputNameFor } from '@/keycodes/labels'
import { buildKeymapExport } from '@/lib/keymapExport'

const KC_BSPACE = 0x2a
const KC_DELETE = 0x4c
const KC_LSHIFT = 0xe1
/** LT1(KC_BSPACE)。 */
const LT1_BSPACE = 0x412a

// モディファイアは8ビット(左のCtrl / Shift / Alt / Win、右の同じ順)。キーコードの中の5ビットとは違う
const L_CTRL = 0x01
const L_SHIFT = 0x02
const L_ALT = 0x04
const SHIFTS = 0x22
const CTRLS = 0x11

const ENABLED = 0x80
const ONE_MOD = 0x08
/** 効く時の3つ(ko_options_all_activations)とオン。Vialで足したときのふつうの値。 */
const NORMAL = ENABLED | 0x07

type Slot = NonNullable<MockOptions['keyOverrides']>[number]

/** Shift + BS → Del。すべてのレイヤーで効き、Shiftは消す。 */
const SHIFT_BS: Slot = [KC_BSPACE, KC_DELETE, 0xffff, SHIFTS, 0, SHIFTS, NORMAL]
const EMPTY: Slot = [0, 0, 0, 0, 0, 0, 0]

const isKeyOverrideGet = (r: Uint8Array) => r[0] === 0xfe && r[1] === 0x0d && r[2] === 0x05

async function opened(options: MockOptions): Promise<MockTransport> {
  const transport = new MockTransport({ unlocked: true, ...options })
  await transport.open()
  return transport
}

const entry = (patch: Partial<KeyOverrideEntry> = {}): KeyOverrideEntry => ({
  index: 0,
  trigger: KC_BSPACE,
  replacement: KC_DELETE,
  layers: null,
  triggerMods: SHIFTS,
  negativeMods: 0,
  suppressedMods: SHIFTS,
  anyMod: false,
  ...patch
})

const text = (patch: Partial<KeyOverrideEntry> = {}) =>
  formatKeyOverride(entry(patch), keyNameFor('us', {}), outputNameFor('us', {}))

describe('Key Overrideを読む', () => {
  it('枠を全部読み、使っている枠だけを番号付きで取り出す', async () => {
    const transport = await opened({ keyOverrides: [EMPTY, SHIFT_BS] })
    const snapshot = await loadKeyboard(transport)
    expect(transport.requests.filter(isKeyOverrideGet).map((r) => r[3])).toEqual([0, 1])
    expect(snapshot.keyOverrides).toEqual([entry({ index: 1 })])
  })

  it('値は、status・u16 LEが3つ・u8が4つの順に並ぶ', async () => {
    const transport = await opened({
      keyOverrides: [[0x0102, 0x0304, 0x0005, 0x11, 0x22, 0x44, ENABLED | ONE_MOD]]
    })
    const data = await transport.send(new Uint8Array([0xfe, 0x0d, 0x05, 0]))
    expect([...data.subarray(0, 12)]).toEqual([
      0x00, 0x02, 0x01, 0x04, 0x03, 0x05, 0x00, 0x11, 0x22, 0x44, 0x88, 0x00
    ])
    expect((await loadKeyboard(transport)).keyOverrides).toEqual([
      {
        index: 0,
        trigger: 0x0102,
        replacement: 0x0304,
        layers: [0, 2],
        triggerMods: 0x11,
        negativeMods: 0x22,
        suppressedMods: 0x44,
        anyMod: true
      }
    ])
  })

  it('オフの枠・どのレイヤーでも効かない枠・きっかけの無い枠は除く', async () => {
    const transport = await opened({
      keyOverrides: [
        [KC_BSPACE, KC_DELETE, 0xffff, SHIFTS, 0, SHIFTS, 0x07],
        [KC_BSPACE, KC_DELETE, 0, SHIFTS, 0, SHIFTS, NORMAL],
        // Cornixは10レイヤーなので、L10〜L15だけにチェックがあっても効かない
        [KC_BSPACE, KC_DELETE, 0xfc00, SHIFTS, 0, SHIFTS, NORMAL],
        [0, KC_DELETE, 0xffff, 0, 0, 0, NORMAL]
      ]
    })
    expect((await loadKeyboard(transport)).keyOverrides).toEqual([])
  })

  it('キーボードにあるレイヤーすべてで効くなら、レイヤーの条件は無い(null)', async () => {
    const transport = await opened({
      keyOverrides: [[KC_BSPACE, KC_DELETE, 0x03ff, SHIFTS, 0, SHIFTS, NORMAL]]
    })
    expect((await loadKeyboard(transport)).keyOverrides[0].layers).toBeNull()
  })

  it('出るキーが無い枠(そのキーを効かなくする)は、使っている枠として残す', async () => {
    const transport = await opened({
      keyOverrides: [[KC_BSPACE, 0, 0xffff, SHIFTS, 0, SHIFTS, NORMAL]]
    })
    expect((await loadKeyboard(transport)).keyOverrides).toHaveLength(1)
  })

  it('枠が0なら1回も読みに行かない(往復を増やさない)', async () => {
    const transport = await opened({})
    expect((await loadKeyboard(transport)).keyOverrides).toEqual([])
    expect(transport.requests.filter(isKeyOverrideGet)).toEqual([])
  })

  it('RMKは枠の数を0と答えるので読まない。読んでも0で埋めて返す', async () => {
    const transport = await opened({ firmware: 'rmk', keyOverrides: [SHIFT_BS] })
    expect((await loadKeyboard(transport)).keyOverrides).toEqual([])
    expect(transport.requests.filter(isKeyOverrideGet)).toEqual([])
    const data = await transport.send(new Uint8Array([0xfe, 0x0d, 0x05, 0]))
    expect([...data]).toEqual(new Array(32).fill(0))
  })
})

describe('読み直しとキャッシュ', () => {
  it('読み直しでも読み、変わっていれば「変わった」と判断する', async () => {
    const before = await loadKeyboard(await opened({ keyOverrides: [EMPTY] }))
    const after = await reloadKeymap(await opened({ keyOverrides: [SHIFT_BS] }), before)
    expect(after.keyOverrides).toHaveLength(1)
    expect(keymapUnchanged(before, after)).toBe(false)
  })

  it('キャッシュから戻す。Key Overrideを持たないキャッシュなら空にする', async () => {
    const transport = await opened({ keyOverrides: [SHIFT_BS] })
    const loaded = await loadKeyboard(transport)
    const caches = (keyOverrides: CachedKeymap['keyOverrides']): CacheSet => ({
      definitionCache: { get: (): VialDefinition => loaded.definition, set: () => undefined },
      keymapCache: { get: (): CachedKeymap => ({ ...loaded, keyOverrides }), set: () => undefined }
    })
    const restored = await loadCachedKeyboard(transport, caches(loaded.keyOverrides))
    expect(restored?.keyOverrides).toEqual(loaded.keyOverrides)
    const old = await loadCachedKeyboard(transport, caches(undefined))
    expect(old?.keyOverrides).toEqual([])
  })
})

describe('1行の文にする', () => {
  it('モディファイア + キー → 出るキー', () => {
    expect(text()).toBe('Shift + BS → Del')
    expect(text({ triggerMods: SHIFTS | CTRLS, suppressedMods: 0xff })).toBe(
      'Ctrl + Shift + BS → Del'
    )
  })

  it('片側だけなら左右を書く(反対側では効かないため)', () => {
    expect(text({ triggerMods: L_SHIFT })).toBe('左Shift + BS → Del')
    expect(text({ triggerMods: 0x20 })).toBe('右Shift + BS → Del')
  })

  it('どれか1つでよいときは「か」でつなぐ', () => {
    expect(text({ triggerMods: SHIFTS | CTRLS, suppressedMods: 0xff, anyMod: true })).toBe(
      'CtrlかShift + BS → Del'
    )
  })

  it('モディファイアだけ・キーだけのきっかけと、出るキーが無いもの', () => {
    expect(text({ trigger: 0, triggerMods: SHIFTS | CTRLS, suppressedMods: 0xff })).toBe(
      'Ctrl + Shift → Del'
    )
    expect(text({ triggerMods: 0 })).toBe('BS → Del')
    expect(text({ replacement: 0 })).toBe('Shift + BS → (なし)')
  })

  it('出るキーのモディファイアも書く', () => {
    expect(text({ replacement: 0x0106 })).toBe('Shift + BS → Ctrl+C')
  })

  it('条件はうしろの括弧にまとめる(レイヤー、押していないこと、消えないモディファイアの順)', () => {
    expect(text({ layers: [0, 2] })).toBe('Shift + BS → Del(L0・L2だけ)')
    expect(text({ negativeMods: L_CTRL | L_ALT })).toBe('Shift + BS → Del(左Ctrl・左Altなし)')
    expect(text({ suppressedMods: 0 })).toBe('Shift + BS → Del(Shiftは残る)')
    expect(text({ layers: [1], negativeMods: CTRLS, suppressedMods: 0 })).toBe(
      'Shift + BS → Del(L1だけ、Ctrlなし、Shiftは残る)'
    )
  })
})

describe('キーの説明に出す', () => {
  const describeKey = (raw: number, override = entry()) =>
    labelForKeycode(decodeKeycode(raw), 'us', { keyOverrides: [override] }).description

  it('きっかけのキーにだけ出し、出るキーには出さない', () => {
    expect(describeKey(KC_BSPACE)).toBe('Key Override: Shift + BS → Del')
    expect(describeKey(KC_DELETE)).toBeUndefined()
    // きっかけのキーがあるときは、モディファイアの側にも出さない(どのShiftにも並んでしまう)
    expect(describeKey(KC_LSHIFT)).toBeUndefined()
  })

  it('LTの中のキーには出さない(ファームはキーコード全体で比べるので効かない)', () => {
    expect(describeKey(LT1_BSPACE)).toBeUndefined()
    expect(describeKey(LT1_BSPACE, entry({ trigger: LT1_BSPACE }))).toContain('Key Override: ')
  })

  it('モディファイアだけのきっかけなら、そのモディファイアのキーに出す', () => {
    const modsOnly = entry({ trigger: 0, triggerMods: L_SHIFT })
    expect(describeKey(KC_LSHIFT, modsOnly)).toBe('Key Override: 左Shift → Del')
    expect(describeKey(0xe5, modsOnly)).toBeUndefined()
    expect(describeKey(KC_BSPACE, modsOnly)).toBeUndefined()
  })

  it('コンボの説明のうしろに並べる', () => {
    const label = labelForKeycode(decodeKeycode(KC_BSPACE), 'us', {
      combos: [{ index: 0, keys: [KC_BSPACE, KC_DELETE], output: 0x29 }],
      keyOverrides: [entry()]
    })
    expect(label.description).toBe('コンボ: BS + Del → Esc / Key Override: Shift + BS → Del')
  })
})

describe('keymap.json', () => {
  it('キーコードを名前にして、条件と一緒に入れる', async () => {
    const snapshot = await loadKeyboard(await opened({ keyOverrides: [SHIFT_BS] }))
    const exported = buildKeymapExport({
      snapshot,
      deviceLabel: 'Test',
      layerNames: [],
      labelMode: 'us',
      appVersion: '0.0.0',
      exportedAt: new Date('2026-09-27T10:00:00+09:00')
    })
    expect(exported.keyOverrides).toEqual([
      {
        index: 0,
        trigger: 'KC_BSPACE',
        replacement: 'KC_DELETE',
        layers: null,
        triggerMods: SHIFTS,
        negativeMods: 0,
        suppressedMods: SHIFTS,
        anyMod: false
      }
    ])
  })
})
