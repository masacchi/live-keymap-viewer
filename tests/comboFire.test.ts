/**
 * コンボが成立したかの判定(engine/comboTracker.ts)と、エンジン・セッションへのつなぎ。
 * 設計はdocs/design/key-override-combo.md §3。
 */
import { describe, expect, it } from 'vitest'
import {
  COMBO_SHOW_MS,
  type ComboKey,
  DEFAULT_COMBO_TERM,
  type ShownCombo,
  updateShownCombos
} from '@/engine/comboTracker'
import { emptyMatrix, type HoldMode, LayerEngine } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { NativeHidDevice } from '@/hid/nativeHid'
import { NativeTransport } from '@/hid/nativeTransport'
import { getComboTerm, loadKeyboard } from '@/hid/vial'
import type { ComboEntry } from '@/keycodes/dynamicEntries'
import { KeyboardSession } from '@/session/keyboardSession'
import { FakeNativeBackend, USB_CORNIX } from './fixtures/fakeNativeLink'

const A = 0x04
const S = 0x16
const D = 0x07
const F = 0x09
const ESC = 0x29
const TAB = 0x2b
const LT1_SPACE = 0x412c

const AS: ComboEntry = { index: 0, keys: [A, S], output: ESC }
const ASD: ComboEntry = { index: 1, keys: [A, S, D], output: TAB }

/** 押しているキー。`{ '0,0': [キーコード, 押した時刻] }` */
const held = (keys: Record<string, [number, number]>): Map<string, ComboKey> =>
  new Map(Object.entries(keys).map(([id, [comboRaw, pressedAt]]) => [id, { comboRaw, pressedAt }]))

const update = (
  keys: Record<string, [number, number]>,
  now: number,
  shown: readonly ShownCombo[] = [],
  combos: readonly ComboEntry[] = [AS, ASD]
) => updateShownCombos({ shown, held: held(keys), combos, termMs: 50, now })

const outputs = (shown: readonly ShownCombo[]) => shown.map((combo) => combo.output)

describe('コンボの判定', () => {
  it('構成キーが猶予時間のうちにそろったら出す', () => {
    expect(update({ '0,0': [A, 1000], '0,1': [S, 1050] }, 1050)).toEqual([
      { index: 0, output: ESC, keys: ['0,0', '0,1'], firedAt: 1050, until: null }
    ])
    expect(update({ '0,0': [A, 1000], '0,1': [S, 1051] }, 1051)).toEqual([])
    expect(update({ '0,0': [A, 1000] }, 1000)).toEqual([])
  })

  it('3つ以上のキーは、最初に押したキーから数える', () => {
    const keys: Record<string, [number, number]> = {
      '0,0': [A, 1000],
      '0,1': [S, 1040],
      '0,2': [D, 1080]
    }
    expect(update(keys, 1080, [], [ASD])).toEqual([])
  })

  it('キーを共有するコンボは、キーの多い方だけを出す', () => {
    expect(outputs(update({ '0,0': [A, 1000], '0,1': [S, 1010], '0,2': [D, 1020] }, 1020))).toEqual(
      [TAB]
    )
  })

  it('少ない方が先にそろっても、多い方がそろったら入れ替える', () => {
    const first = update({ '0,0': [A, 1000], '0,1': [S, 1010] }, 1010)
    expect(outputs(first)).toEqual([ESC])
    const second = update({ '0,0': [A, 1000], '0,1': [S, 1010], '0,2': [D, 1020] }, 1020, first)
    expect(outputs(second)).toEqual([TAB])
    // Dを先に離しても、少ない方には戻らない
    expect(outputs(update({ '0,0': [A, 1000], '0,1': [S, 1010] }, 1100, second))).toEqual([TAB])
  })

  it('キーを共有しないコンボは、両方出す', () => {
    const other: ComboEntry = { index: 2, keys: [D, F], output: TAB }
    const keys: Record<string, [number, number]> = {
      '0,0': [A, 1000],
      '0,1': [S, 1010],
      '0,2': [D, 1020],
      '0,3': [F, 1030]
    }
    expect(outputs(update(keys, 1030, [], [AS, other])).sort()).toEqual([ESC, TAB])
  })
})

describe('出しておく時間', () => {
  const fired = update({ '0,0': [A, 1000], '0,1': [S, 1010] }, 1010)

  it('すぐ離しても、そろってからCOMBO_SHOW_MSは出す', () => {
    const released = update({}, 1060, fired)
    expect(released[0].until).toBe(1010 + COMBO_SHOW_MS)
    expect(update({}, 1010 + COMBO_SHOW_MS - 1, released)).toHaveLength(1)
    expect(update({}, 1010 + COMBO_SHOW_MS, released)).toEqual([])
  })

  it('構成キーのどれかを押しているあいだは出し続け、全部離したら消す', () => {
    const later = 1010 + COMBO_SHOW_MS * 3
    const one = update({ '0,1': [S, 1010] }, later, fired)
    expect(outputs(one)).toEqual([ESC])
    expect(update({}, later + 10, one)).toEqual([])
  })

  it('構成キーを押し直したら、時間が残っていてもすぐやめる(押したキーの文字を隠さない)', () => {
    const released = update({}, 1060, fired)
    expect(update({ '0,0': [A, 1200] }, 1200, released)).toEqual([])
  })

  it('同じコンボをもう一度打ったら、時間を数え直す', () => {
    const released = update({}, 1060, fired)
    const again = update({ '0,0': [A, 1200], '0,1': [S, 1205] }, 1205, released)
    expect(again).toHaveLength(1)
    expect(again[0].firedAt).toBe(1205)
  })

  it('変わらなければ同じ配列を返す', () => {
    expect(update({ '0,0': [A, 1000], '0,1': [S, 1010] }, 1300, fired)).toBe(fired)
  })
})

describe('LayerEngine', () => {
  /** L0: A S D LT1(Space) F / L1: 1 2 3 透過 4 */
  const board = (combos: ComboEntry[], holdMode?: HoldMode, comboTerm?: number) => {
    const engine = new LayerEngine({
      layers: 2,
      rows: 1,
      cols: 5,
      keymap: [[[A, S, D, LT1_SPACE, F]], [[0x1e, 0x1f, 0x20, 0x01, 0x21]]],
      tapDance: [],
      combos,
      comboTerm,
      holdMode
    })
    const at = (now: number, ...cols: number[]) => {
      const matrix = emptyMatrix(1, 5)
      for (const col of cols) matrix[0][col] = true
      return engine.update(matrix, now)
    }
    return { engine, at }
  }

  it('そろったら出し、消す時刻をnextDecisionAtで知らせ、advanceで消す', () => {
    const { engine, at } = board([AS])
    at(1000, 0)
    expect(at(1020, 0, 1).combos.map((c) => c.keys)).toEqual([['0,0', '0,1']])
    expect(engine.nextDecisionAt()).toBeNull() // 押しているあいだは、待つものが無い
    at(1080)
    expect(engine.nextDecisionAt()).toBe(1020 + COMBO_SHOW_MS)
    expect(engine.advance(1020 + COMBO_SHOW_MS).combos).toEqual([])
    expect(engine.nextDecisionAt()).toBeNull()
  })

  it('猶予時間は渡した値、無ければ既定', () => {
    const late = 1000 + DEFAULT_COMBO_TERM + 20
    const usual = board([AS])
    usual.at(1000, 0)
    expect(usual.at(late, 0, 1).combos).toEqual([])
    const longer = board([AS], undefined, 100)
    longer.at(1000, 0)
    expect(longer.at(late, 0, 1).combos).toHaveLength(1)
  })

  it('1回の読み取りで一緒に押されていたら、そろったとみなす(Bluetooth)', () => {
    const { at } = board([AS])
    expect(at(1450, 0, 1).combos).toHaveLength(1)
  })

  it.each<HoldMode>(['hold-on-other-key-press', 'permissive-hold', 'tapping-term'])(
    '長押しがまだ決まっていないLTとのコンボは、下のレイヤーのキーで比べる(%s)',
    (holdMode) => {
      const { at } = board([{ index: 0, keys: [LT1_SPACE, F], output: ESC }], holdMode)
      at(1000, 3)
      expect(at(1020, 3, 4).combos.map((c) => c.output)).toEqual([ESC])
    }
  )

  it('長押しが決まったあとは、そのレイヤーのキーで比べる', () => {
    const { at } = board([
      { index: 0, keys: [A, S], output: ESC },
      { index: 1, keys: [0x1e, 0x1f], output: TAB }
    ])
    at(1000, 3)
    at(1300, 3)
    at(1400, 3, 0)
    expect(at(1410, 3, 0, 1).combos.map((c) => c.output)).toEqual([TAB])
  })

  it('コンボが成立しても、レイヤーの判定は変えない', () => {
    const { at } = board([{ index: 0, keys: [A, S], output: 0x5221 }]) // MO(1)
    at(1000, 0)
    const layers = at(1020, 0, 1)
    expect(layers.combos).toHaveLength(1)
    expect(layers.activeLayers).toEqual([0])
  })

  it('読み直しでは引き継ぎ、resetで消す', () => {
    const before = board([AS])
    before.at(1000, 0)
    before.at(1020, 0, 1)
    const after = board([AS])
    after.engine.inheritFrom(before.engine)
    expect(after.engine.snapshot().combos).toHaveLength(1)
    after.engine.reset()
    expect(after.engine.snapshot().combos).toEqual([])
  })
})

describe('猶予時間を読む(qsid 2)', () => {
  const isComboTermGet = (r: Uint8Array) => r[0] === 0xfe && r[1] === 0x0a && r[2] === 2
  const load = async (options: ConstructorParameters<typeof MockTransport>[0]) => {
    const transport = new MockTransport({ unlocked: true, ...options })
    await transport.open()
    return { transport, snapshot: await loadKeyboard(transport) }
  }

  it('コンボがあるときだけ読む', async () => {
    const used = await load({ combos: [[A, S, 0, 0, ESC]], comboTerm: 300 })
    expect(used.snapshot.comboTerm).toBe(300) // u16 LE
    expect(used.transport.requests.filter(isComboTermGet)).toHaveLength(1)
    const unused = await load({ combos: [[0, 0, 0, 0, 0]], comboTerm: 300 })
    expect(unused.snapshot.comboTerm).toBeNull()
    expect(unused.transport.requests.filter(isComboTermGet)).toEqual([])
  })

  it('答えないファームと0は、読めなかったことにする', async () => {
    const silent = await load({})
    expect(await getComboTerm(silent.transport)).toBeNull()
    const zero = await load({ comboTerm: 0 })
    expect(await getComboTerm(zero.transport)).toBeNull()
  })
})

describe('セッション(デスクトップ版)', () => {
  const until = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 3000
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('待ちきれなかった')
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
  }

  it('そろったら知らせ、時間が来たら、押下の知らせが無くても消す', async () => {
    // Q + W → Esc。猶予時間はキーボードから読んだ80ms(既定の50msなら成立しない間隔で押す)
    const backend = new FakeNativeBackend({
      unlocked: true,
      combos: [[0x14, 0x1a, 0, 0, ESC]],
      comboTerm: 80
    })
    const clock = { t: 0 }
    const session = new KeyboardSession(
      new NativeTransport(new NativeHidDevice(USB_CORNIX, backend), backend.queue),
      { now: () => clock.t, sleep: () => new Promise((resolve) => setTimeout(resolve, 0)) }
    )
    const combos = () => session.state.layers?.combos ?? []
    await session.start()
    await until(() => session.state.status === 'ready' && backend.activePoll() !== undefined)
    await backend.emitMatrix(0)

    clock.t = 1000
    backend.firmware.press(0, 1)
    await backend.emitMatrix(1000)
    clock.t = 1070
    backend.firmware.press(0, 2)
    await backend.emitMatrix(1070)
    expect(combos().map((combo) => combo.output)).toEqual([ESC])

    clock.t = 1070 + COMBO_SHOW_MS - 10
    backend.firmware.releaseAll()
    await backend.emitMatrix(clock.t)
    expect(combos()).toHaveLength(1)
    clock.t = 1070 + COMBO_SHOW_MS
    await until(() => combos().length === 0)
    await session.dispose()
  })
})
