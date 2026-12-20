/**
 * 片手だけの表示(docs/ARCHITECTURE.md §6)の、DOMの要らない計算。
 *
 * - 左右の境目を物理配置(回転後のキーの位置)から求める(findHandSplit)
 * - 出す側のキーと、図の範囲・幅の比を決める(planHandView)
 * - ノブの割り当ての文字の置き方と、はみ出す範囲(layout/knobLabel.ts。KeyCapと共用)
 * - オーバーレイで実際に片手にするか(effectiveOverlayHand)
 * - 設定の項目
 *
 * 実機のCornix LPの配置はreference/cornix-vial-definition.jsonから組む。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { MockTransport } from '@/hid/mockTransport'
import { loadKeyboard } from '@/hid/vial'
import { VIEW_PAD, viewBoxFor } from '@/layout/encoderStrip'
import { buildGeometry, type KeyboardGeometry, keyId, type PhysicalKey } from '@/layout/geometry'
import {
  capTextWidth,
  KEY_GAP,
  KEY_SKIRT,
  KNOB_FONT,
  KNOB_LABEL_OFFSET,
  knobLabelBounds,
  placeKnobLabel
} from '@/layout/knobLabel'
import {
  effectiveOverlayHand,
  findHandSplit,
  handOf,
  handWidthRatio,
  type KnobLabelSpan,
  keysOfHand,
  MIN_HAND_GAP,
  planHandView
} from '@/layout/oneHand'
import definition from '../reference/cornix-vial-definition.json'
import { DEFAULT_SETTINGS, OVERLAY_HANDS, RENDERER_SETTINGS_KEYS } from '../src/shared/settings'
import { PLAIN60 } from './fixtures/boards'

const UNIT = 58

/** 実機のCornix LP(V1.12の定義)。 */
const cornix = buildGeometry(definition.layouts.keymap, definition.matrix)

/** 1u角の傾いていないキー。 */
function key(row: number, col: number, x: number, y = 0, extra: Partial<PhysicalKey> = {}) {
  return {
    row,
    col,
    x,
    y,
    width: 1,
    height: 1,
    rotationAngle: 0,
    rotationX: 0,
    rotationY: 0,
    layoutIndex: -1,
    layoutOption: -1,
    ...extra
  } satisfies PhysicalKey
}

/** x0から右へn個、1uずつ並べる(行はrow、列はcol0から)。 */
function run(n: number, x0: number, row = 0, col0 = 0): PhysicalKey[] {
  return Array.from({ length: n }, (_, i) => key(row, col0 + i, x0 + i))
}

const ids = (keys: readonly PhysicalKey[]) => new Set(keys.map((k) => keyId(k.row, k.col)))

/** rows行 × 0〜5列と、足すキー。 */
function block(rows: number[], extra: string[]): Set<string> {
  return new Set([
    ...rows.flatMap((row) => [0, 1, 2, 3, 4, 5].map((col) => `${row},${col}`)),
    ...extra
  ])
}

/** 右のノブ(5,6)の割り当て。モックのキーマップと同じく、どのレイヤーもホイール。 */
const WHEEL = { cw: '↻ ↓ホイール', ccw: '↺ ↑ホイール' }
/** 左のノブ(2,6)の割り当て。キーの幅に収まる。 */
const VOLUME = { cw: '↻ 音量+', ccw: '↺ 音量−' }

function cornixKey(id: string): PhysicalKey {
  const found = cornix.keys.find((k) => keyId(k.row, k.col) === id)
  if (!found) throw new Error(`Cornixに${id}が無い`)
  return found
}

describe('findHandSplit: 左右の境目を物理配置から求める', () => {
  let plain60: KeyboardGeometry

  beforeAll(async () => {
    const transport = new MockTransport({ keyboard: PLAIN60, unlocked: true })
    await transport.open()
    const snapshot = await loadKeyboard(transport)
    plain60 = buildGeometry(snapshot.definition.layouts.keymap, {
      rows: snapshot.rows,
      cols: snapshot.cols
    })
    await transport.close()
  })

  it('実機のCornix LPは、左右のノブの押し込みキーのあいだ(0.5u)で分かれる', () => {
    // 左のノブ(2,6)の右端が7.0u、右のノブ(5,6)の左端が7.5u。ほかのキーはその外側にある
    const split = findHandSplit(cornix.keys)
    expect(split).not.toBeNull()
    expect(split!.x).toBeCloseTo(7.25)
    expect(split!.gap).toBeCloseTo(0.5)
  })

  it('Cornixの左手は0〜3行と左のノブ、右手は4〜7行と右のノブ(傾いた親指キーも正しい側に入る)', () => {
    const split = findHandSplit(cornix.keys)!
    const left = keysOfHand(cornix.keys, 'left', split)
    const right = keysOfHand(cornix.keys, 'right', split)
    expect(ids(left)).toEqual(block([0, 1, 2, 3], ['2,6']))
    expect(ids(right)).toEqual(block([4, 5, 6, 7], ['5,6']))
    // 親指の傾いたキー(±11.93度・±23度)
    expect(handOf(cornixKey('3,5'), split)).toBe('left')
    expect(handOf(cornixKey('3,4'), split)).toBe('left')
    expect(handOf(cornixKey('7,5'), split)).toBe('right')
    expect(handOf(cornixKey('7,4'), split)).toBe('right')
  })

  it('分かれていないキーボード(Plain60)ではnull', () => {
    expect(plain60.keys).toHaveLength(70)
    expect(findHandSplit(plain60.keys)).toBeNull()
  })

  it('塊のあいだが0.25uのふつうの配列(矢印やテンキーの塊)では分けない', () => {
    expect(MIN_HAND_GAP).toBe(0.5)
    const keys = [...run(4, 0), ...run(4, 4.25, 0, 4)]
    expect(findHandSplit(keys)).toBeNull()
  })

  it('隙間が広くても、片側にキーの3分の1が無ければ分けない(離して置いたテンキーなど)', () => {
    const keys = [...run(9, 0), ...run(3, 10, 0, 9)]
    expect(findHandSplit(keys)).toBeNull()
  })

  it('隙間が0.5u以上あり、両側にキーがあれば、隙間の真ん中で分ける', () => {
    const keys = [...run(3, 0), ...run(3, 5, 0, 3)]
    expect(findHandSplit(keys)).toEqual({ x: 4, gap: 2 })
    // ちょうど0.5uでも分ける(Cornix LPがそう)
    expect(findHandSplit([...run(3, 0), ...run(3, 3.5, 0, 3)])).toEqual({ x: 3.25, gap: 0.5 })
  })

  it('傾いたキーは回転後の位置で数える。隙間にはみ出して0.5uを切れば分けない', () => {
    // 左の塊(0〜3u)と右の塊(3.6〜6.6u)。そのままなら0.6uの隙間で分かれる
    const left = run(3, 0)
    const right = run(3, 3.6, 0, 3)
    const upright = key(1, 0, 2, 1)
    expect(findHandSplit([...left, ...right, upright])).not.toBeNull()
    // 同じキーを左下の角を中心に60度傾けると、右端が3.37uまで出て、隙間が0.23uになる
    const tilted = { ...upright, rotationAngle: 60, rotationX: 2, rotationY: 2 }
    expect(findHandSplit([...left, ...right, tilted])).toBeNull()
  })

  it('分けられる隙間が2つあれば、広い方で分ける', () => {
    // 4個 | 0.6u | 3個 | 1.0u | 4個。どちらで分けても両側に3分の1以上ある
    const keys = [...run(4, 0), ...run(3, 4.6, 0, 4), ...run(4, 8.6, 0, 7)]
    const split = findHandSplit(keys)!
    expect(split.x).toBeCloseTo(8.1)
    expect(split.gap).toBeCloseTo(1)
  })

  it('キーが1つも無いか1つだけならnull', () => {
    expect(findHandSplit([])).toBeNull()
    expect(findHandSplit([key(0, 0, 0)])).toBeNull()
  })
})

describe('knobLabel: ノブの割り当ての文字の置き方(KeyCapと片手の図の範囲が共用する)', () => {
  const capX = (cornixKey('5,6').x + KEY_GAP / 2) * UNIT
  const capWidth = (1 - KEY_GAP) * UNIT

  it('文字幅は、全角(矢印を含む)を字の大きさ、半角をその6割として見積もる', () => {
    expect(capTextWidth('↻ ↓ホイール', 13)).toBeCloseTo(13 + 7.8 + 13 + 13 * 4)
    expect(capTextWidth('ab', 10)).toBeCloseTo(12)
  })

  it('キーの幅(と隙間)に収まれば、キーの真上・真下に中央揃え', () => {
    expect(capTextWidth(VOLUME.cw, KNOB_FONT)).toBeLessThanOrEqual(capWidth + KEY_GAP * UNIT)
    expect(placeKnobLabel(VOLUME.cw, capX, capWidth, 'left', UNIT)).toEqual({
      x: capX + capWidth / 2,
      anchor: 'middle'
    })
  })

  it('収まらなければ、図の中央の側へ伸ばす(外側は隣のキーとぶつかる)', () => {
    expect(placeKnobLabel(WHEEL.cw, capX, capWidth, 'left', UNIT)).toEqual({
      x: capX + capWidth,
      anchor: 'end'
    })
    expect(placeKnobLabel(WHEEL.cw, capX, capWidth, 'right', UNIT)).toEqual({
      x: capX,
      anchor: 'start'
    })
  })

  it('右のノブ(5,6)のホイールの文字は、キーの左端より0.5uほど左まで出る', () => {
    const bounds = knobLabelBounds(cornixKey('5,6'), WHEEL, 'left', UNIT)!
    const right = (capX + capWidth) / UNIT
    expect(bounds.maxX).toBeCloseTo(right)
    expect(bounds.minX).toBeCloseTo(right - capTextWidth(WHEEL.cw, KNOB_FONT) / UNIT)
    expect(bounds.minX).toBeCloseTo(6.9807, 3)
    // 上の文字はキーの上縁からKNOB_LABEL_OFFSET上、下の文字は厚みの縁からKNOB_LABEL_OFFSET下が縦の中心
    const capY = (cornixKey('5,6').y + KEY_GAP / 2) * UNIT
    expect(bounds.minY).toBeCloseTo((capY - KNOB_LABEL_OFFSET - KNOB_FONT / 2) / UNIT)
    expect(bounds.maxY).toBeCloseTo(
      (capY + capWidth + KEY_SKIRT + KNOB_LABEL_OFFSET + KNOB_FONT / 2) / UNIT
    )
  })

  it('左のノブ(2,6)の音量の文字はキーの幅に収まり、横にははみ出さない', () => {
    const knob = cornixKey('2,6')
    const bounds = knobLabelBounds(knob, VOLUME, 'right', UNIT)!
    expect(bounds.minX).toBeGreaterThanOrEqual(knob.x - KEY_GAP)
    expect(bounds.maxX).toBeLessThanOrEqual(knob.x + knob.width + KEY_GAP)
  })

  it('傾いたキーでは、文字の範囲も同じだけ回して外接矩形を取る', () => {
    // 中心のまわりに180度回すと、左へ伸ばした文字は右へ伸びる
    const turned = key(0, 0, 0, 0, { rotationAngle: 180, rotationX: 0.5, rotationY: 0.5 })
    const bounds = knobLabelBounds(turned, WHEEL, 'left', UNIT)!
    const reach = capTextWidth(WHEEL.cw, KNOB_FONT) / UNIT
    expect(bounds.minX).toBeCloseTo(KEY_GAP / 2)
    expect(bounds.maxX).toBeCloseTo(KEY_GAP / 2 + reach)
  })

  it('割り当てが無い(どちらも空の)ノブはnull', () => {
    expect(knobLabelBounds(cornixKey('5,6'), { cw: '', ccw: '' }, 'left', UNIT)).toBeNull()
  })
})

describe('planHandView: 出す側のキーと、図の範囲・幅の比', () => {
  const split = findHandSplit(cornix.keys)
  const wheel: KnobLabelSpan = { key: cornixKey('5,6'), inward: 'left', labels: [WHEEL] }
  const volume: KnobLabelSpan = { key: cornixKey('2,6'), inward: 'right', labels: [VOLUME] }
  const plan = (side: 'left' | 'right' | null, knobLabels: KnobLabelSpan[] = []) =>
    planHandView({
      keys: cornix.keys,
      keyBounds: cornix.keyBounds,
      split,
      side,
      knobLabels,
      unit: UNIT
    })

  it('両手なら、キーはそのまま・範囲はkeyBoundsそのもの・比は1(いまの図と同じ)', () => {
    const view = plan(null, [wheel, volume])
    expect(view.side).toBeNull()
    expect(view.keys).toEqual(cornix.keys)
    expect(view.bounds).toEqual(cornix.keyBounds)
    expect(view.widthRatio).toBe(1)
  })

  it('分かれていなければ、片手を頼まれても両手で描く', () => {
    const view = planHandView({
      keys: cornix.keys,
      keyBounds: cornix.keyBounds,
      split: null,
      side: 'left',
      unit: UNIT
    })
    expect(view.side).toBeNull()
    expect(view.keys).toEqual(cornix.keys)
    expect(view.widthRatio).toBe(1)
  })

  it('左手: 左手の25キーだけ。範囲はその回転後の外接矩形で、位置は動かさない', () => {
    const view = plan('left', [wheel, volume])
    expect(view.side).toBe('left')
    expect(view.keys).toHaveLength(25)
    // キーそのもの(位置・大きさ・回転)は元の配置と同じもの
    for (const k of view.keys) expect(cornix.keys).toContain(k)
    expect(view.bounds.minX).toBeCloseTo(0)
    expect(view.bounds.maxX).toBeCloseTo(7) // 左のノブの右端。音量の文字はキーの幅に収まる
    expect(view.bounds.minY).toBeCloseTo(0)
    expect(view.bounds.maxY).toBeCloseTo(5.244, 3) // 23度傾いた親指キー(3,5)の下の角
    expect(view.widthRatio).toBeCloseTo((7 + 2 * VIEW_PAD) / (14.5 + 2 * VIEW_PAD))
  })

  it('右手: ノブの割り当ての文字が左へはみ出す分まで範囲を広げる(切れないように)', () => {
    expect(plan('right').bounds.minX).toBeCloseTo(7.5)
    const view = plan('right', [wheel, volume])
    expect(view.keys).toHaveLength(25)
    expect(view.bounds.minX).toBeCloseTo(6.9807, 3)
    expect(view.bounds.maxX).toBeCloseTo(14.5)
    expect(view.widthRatio).toBeCloseTo(
      (14.5 - view.bounds.minX + 2 * VIEW_PAD) / (14.5 + 2 * VIEW_PAD)
    )
  })

  it('隠れている側のノブの文字は数えない', () => {
    expect(plan('left', [wheel]).bounds).toEqual(plan('left').bounds)
  })

  it('レイヤーごとの割り当てのうち、一番はみ出すもので数える(レイヤーで図の大きさが変わらない)', () => {
    const mixed: KnobLabelSpan = { ...wheel, labels: [{ cw: '↻ 中', ccw: '' }, WHEEL] }
    expect(plan('right', [mixed]).bounds).toEqual(plan('right', [wheel]).bounds)
  })

  it('比は、viewBox(viewBoxFor)の幅の比と同じ', () => {
    const width = (viewBox: string) => Number(viewBox.split(' ')[2])
    const full = width(viewBoxFor(cornix.keyBounds, null, UNIT))
    for (const side of ['left', 'right'] as const) {
      const view = plan(side, [wheel, volume])
      expect(view.widthRatio).toBeCloseTo(width(viewBoxFor(view.bounds, null, UNIT)) / full)
    }
  })
})

describe('handWidthRatio', () => {
  const full = { minX: 0, minY: 0, maxX: 14.5, maxY: 5 }

  it('余白(VIEW_PAD)を含めた幅の比にする', () => {
    expect(VIEW_PAD).toBe(0.2)
    const shown = { minX: 0, minY: 0, maxX: 7, maxY: 5 }
    expect(handWidthRatio(shown, full)).toBeCloseTo(7.4 / 14.9)
  })

  it('1を超えない', () => {
    expect(handWidthRatio({ minX: -1, minY: 0, maxX: 16, maxY: 5 }, full)).toBe(1)
    expect(handWidthRatio(full, full)).toBe(1)
  })
})

describe('effectiveOverlayHand: オーバーレイで実際に片手にするか', () => {
  const base = { setting: 'left', overlay: true, split: true, status: 'ready' } as const

  it('オーバーレイで、分かれたキーボードの押下を読んでいれば、設定の側', () => {
    expect(effectiveOverlayHand(base)).toBe('left')
    expect(effectiveOverlayHand({ ...base, setting: 'right' })).toBe('right')
  })

  it('両手の設定・通常ウィンドウ・分かれていないキーボードなら両手(null)', () => {
    expect(effectiveOverlayHand({ ...base, setting: 'both' })).toBeNull()
    expect(effectiveOverlayHand({ ...base, overlay: false })).toBeNull()
    expect(effectiveOverlayHand({ ...base, split: false })).toBeNull()
  })

  it('押下を読めていないあいだ(アンロック中・読み込み中・エラー)は両手に戻す', () => {
    // アンロックで押すキーが隠れている側にあると、押せなくなる
    for (const status of ['unlocking', 'loading', 'connecting', 'error', 'idle']) {
      expect(effectiveOverlayHand({ ...base, status })).toBeNull()
    }
  })
})

describe('設定: overlayHand', () => {
  it('既定は両手で、画面から変えられる', () => {
    expect(DEFAULT_SETTINGS.overlayHand).toBe('both')
    expect(RENDERER_SETTINGS_KEYS).toContain('overlayHand')
  })

  it('選ぶ順は 両手 → 左手 → 右手', () => {
    expect(OVERLAY_HANDS).toEqual(['both', 'left', 'right'])
  })
})
