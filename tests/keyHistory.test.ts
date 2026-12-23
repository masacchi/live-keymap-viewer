/** 押したキーの履歴: 何を1件とするか、何個・何秒で消すか。 */
import { describe, expect, it } from 'vitest'
import { emptyMatrix, type HoldMode, LayerEngine } from '@/engine/layerState'
import { decodeKeycode, type Keycode, MOD_SHIFT } from '@/keycodes/decode'
import {
  addHistory,
  dropExpired,
  HISTORY_MAX,
  HISTORY_MS,
  type HistoryEntry,
  historyText,
  keysToShow,
  nextExpiry
} from '@/lib/keyHistory'
import { DEFAULT_SETTINGS, RENDERER_SETTINGS_KEYS } from '../src/shared/settings'

const KC_A = 0x04
const KC_1 = 0x1e
const KC_LSHIFT = 0xe1
const TRNS = 0x0001
const LT1_SPACE = 0x412c
const CTRL_T_C = 0x2106
const LSFT_1 = 0x021e

/** 列: 0 = LT1(Space)、1 = A(L1では!)、2 = Shift、3 = 長押しでCtrlのC、4 = 1。 */
const KEYMAP = [[[LT1_SPACE, KC_A, KC_LSHIFT, CTRL_T_C, KC_1]], [[TRNS, LSFT_1, TRNS, TRNS, TRNS]]]

/** 押している列と時刻を順に流し、履歴に出る文字を順に集める。 */
function play(
  steps: ReadonlyArray<[pressed: number[], at: number]>,
  holdMode: HoldMode = 'hold-on-other-key-press'
): string[] {
  const engine = new LayerEngine({
    layers: 2,
    rows: 1,
    cols: 5,
    keymap: KEYMAP,
    tapDance: [],
    holdMode
  })
  let previous = engine.snapshot()
  const texts: string[] = []
  for (const [pressed, at] of steps) {
    const matrix = emptyMatrix(1, 5)
    for (const col of pressed) matrix[0][col] = true
    const next = engine.update(matrix, at)
    const shown = keysToShow(previous, next, (row, col) => {
      return engine.resolveKey(row, col, next).effective
    })
    for (const { keycode, mods } of shown) {
      const text = historyText(keycode, mods, 'jis', {})
      if (text !== null) texts.push(text)
    }
    previous = next
  }
  return texts
}

describe('設定keyHistory', () => {
  it('既定はオフ。画面から変えられる', () => {
    expect(DEFAULT_SETTINGS.keyHistory).toBe(false)
    expect(RENDERER_SETTINGS_KEYS).toContain('keyHistory')
  })
})

describe('keysToShow: 何を1件とするか', () => {
  it('ふつうのキーは、押したときに1件。押しっぱなしと、離したときは数えない', () => {
    expect(
      play([
        [[1], 0],
        [[1], 500],
        [[], 600]
      ])
    ).toEqual(['A'])
  })

  it('モディファイアだけでは出さず、いっしょに押したキーにまとめる', () => {
    expect(
      play([
        [[2], 0],
        [[2, 1], 10],
        [[2], 20],
        [[], 30]
      ])
    ).toEqual(['Shift+A'])
  })

  it('長押しと兼ねるキーは、短く押して離したときにタップ側の文字を出す', () => {
    expect(
      play([
        [[0], 0],
        [[], 100]
      ])
    ).toEqual(['Space'])
  })

  it('レイヤーやモディファイアを出しただけのキーは出さない', () => {
    for (const col of [0, 3]) {
      expect(
        play([
          [[col], 0],
          [[col], 250],
          [[], 400]
        ])
      ).toEqual([])
    }
  })

  it('長押しで出したレイヤーのキーは、そのレイヤーの文字だけを出す', () => {
    expect(
      play([
        [[0], 0],
        [[0, 1], 50],
        [[0], 80],
        [[], 100]
      ])
    ).toEqual(['!'])
  })

  it('長押しで効いたCtrlも、いっしょに押したキーにまとめる', () => {
    expect(
      play([
        [[3], 0],
        [[3, 1], 50],
        [[3], 80],
        [[], 100]
      ])
    ).toEqual(['Ctrl+A'])
  })

  it('Permissive Hold: 決まる前に離したキーも、決まったレイヤーの文字で出す', () => {
    expect(
      play(
        [
          [[0], 0],
          [[0, 1], 50],
          [[0], 80],
          [[], 100]
        ],
        'permissive-hold'
      )
    ).toEqual(['!'])
  })

  it('Permissive Hold: 重ねて打っただけなら、押した順に出す', () => {
    expect(
      play(
        [
          [[0], 0],
          [[0, 1], 50],
          [[1], 80],
          [[], 100]
        ],
        'permissive-hold'
      )
    ).toEqual(['Space', 'A'])
  })
})

describe('historyText', () => {
  const text = (raw: number, mods = 0) => historyText(decodeKeycode(raw), mods, 'jis', {})

  it('Shiftで文字が変わるキーは、出る文字にする。Ctrlなどもあれば組み合わせで書く', () => {
    expect(text(KC_1, MOD_SHIFT)).toBe('!')
    expect(text(LSFT_1)).toBe('!')
    expect(text(KC_1, 0x01 | MOD_SHIFT)).toBe('Ctrl+Shift+1')
  })

  it('モディファイア付きのキーコードと、押しているモディファイアを合わせる', () => {
    expect(text(0x0106)).toBe('Ctrl+C')
    expect(text(0x0106, MOD_SHIFT)).toBe('Ctrl+Shift+C')
    expect(text(KC_A, 0x0f)).toBe('Ctrl+Shift+Alt+Win+A')
  })

  it('文字にならないキー(空き・透過・レイヤーの切り替え・モディファイア)はnull', () => {
    // KC_NO、KC_TRNS、MO(1)、TG(1)、OSM(Shift)、左Shift
    for (const raw of [0x0000, TRNS, 0x5221, 0x5261, 0x52a2, KC_LSHIFT]) {
      expect(text(raw)).toBeNull()
    }
  })

  it('1文字だけでは何か分からない名前には、補足を足す', () => {
    const click: Keycode = { kind: 'basic', raw: 0x00d2, name: 'KC_BTN2' }
    expect(historyText(click, 0, 'jis', {})).toBe('右クリック')
    expect(historyText(click, 0, 'us', {})).toBe('R Click')
    const eisu: Keycode = { kind: 'basic', raw: 0x0091, name: 'KC_LANG2' }
    expect(historyText(eisu, 0, 'jis', {})).toBe('英数')
  })

  it('Tap Danceはタップ側の文字にする', () => {
    const context = { tapDance: [{ onTap: KC_A, onHold: 0x5221 }] }
    expect(historyText(decodeKeycode(0x5700), 0, 'jis', context)).toBe('A')
  })
})

describe('履歴の持ち方', () => {
  const none: readonly HistoryEntry[] = []

  it('新しいものを後ろに足し、決めた数より古いものは捨てる', () => {
    expect(HISTORY_MAX).toBe(5)
    const entries = addHistory(none, ['A', 'B', 'C', 'D', 'E', 'F', 'G'], 1000)
    expect(entries.map(({ text }) => text)).toEqual(['C', 'D', 'E', 'F', 'G'])
    const more = addHistory(entries, ['H'], 1100)
    expect(more.map(({ text }) => text)).toEqual(['D', 'E', 'F', 'G', 'H'])
    // 同じキーを続けて打っても別の件として見分けられる
    expect(new Set(more.map(({ id }) => id)).size).toBe(HISTORY_MAX)
    expect(more[0].id).toBe(entries[1].id)
  })

  it('足すものが無ければ同じ配列を返す(描き直さない)', () => {
    const entries = addHistory(none, ['A'], 0)
    expect(addHistory(entries, [], 10)).toBe(entries)
  })

  it('決めた時間がたったものから消す。消すものが無ければ同じ配列を返す', () => {
    expect(HISTORY_MS).toBe(3000)
    const entries = addHistory(addHistory(none, ['A'], 0), ['B'], 1000)
    expect(dropExpired(entries, HISTORY_MS - 1)).toBe(entries)
    expect(dropExpired(entries, HISTORY_MS).map(({ text }) => text)).toEqual(['B'])
    expect(dropExpired(entries, 1000 + HISTORY_MS)).toEqual([])
  })

  it('次に消す時刻は、いちばん古いもので決まる', () => {
    expect(nextExpiry(none)).toBeNull()
    const entries = addHistory(addHistory(none, ['A'], 200), ['B'], 1000)
    expect(nextExpiry(entries)).toBe(200 + HISTORY_MS)
  })
})
