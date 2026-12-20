/**
 * 片手だけの表示(docs/ARCHITECTURE.md §6)の描画と操作。
 *
 * - KeyboardViewに`hand`を渡すと、その側のキーだけを、位置を変えずに描き、viewBoxを切り詰める
 * - ノブ・ヒートマップ・押下の表示は、出している側でいまと同じに動く
 * - 分かれていないキーボードでは、渡しても両手で描く
 * - 操作パネルと設定パネルに「両手 / 左手 / 右手」を出す(分かれたキーボードのときだけ)
 *
 * ブラウザは要らないのでreact-dom/serverで静的に描く(tests/keyboardView.test.tsxと同じ)。
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { HandPicker } from '@/components/HandPicker'
import { KeyboardView, type KeyboardViewProps } from '@/components/KeyboardView'
import { OverlayControls } from '@/components/OverlayControls'
import { SettingsPanel } from '@/components/SettingsPanel'
import { emptyMatrix, LayerEngine } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { buildGeometry, type KeyboardGeometry, keyId } from '@/layout/geometry'
import { capTextWidth, KNOB_FONT } from '@/layout/knobLabel'
import { findHandSplit, planHandView } from '@/layout/oneHand'
import { PLAIN60 } from './fixtures/boards'

const UNIT = 58

let snapshot: KeyboardSnapshot
let geometry: KeyboardGeometry

async function load(keyboard?: typeof PLAIN60) {
  const transport = new MockTransport({ unlocked: true, ...(keyboard ? { keyboard } : {}) })
  await transport.open()
  const loaded = await loadKeyboard(transport)
  await transport.close()
  return {
    snapshot: loaded,
    geometry: buildGeometry(loaded.definition.layouts.keymap, {
      rows: loaded.rows,
      cols: loaded.cols
    })
  }
}

beforeAll(async () => {
  ;({ snapshot, geometry } = await load())
})

function newEngine(board = snapshot): LayerEngine {
  return new LayerEngine({
    layers: board.layers,
    rows: board.rows,
    cols: board.cols,
    keymap: board.keymap,
    tapDance: board.tapDance
  })
}

/** 何も押していない状態、または指定のキーを押してから`at`ms後の状態で描く。 */
function render(
  props: Partial<KeyboardViewProps> = {},
  pressed: Array<[number, number]> = [],
  at = 0
): string {
  const engine = newEngine()
  const matrix = emptyMatrix(snapshot.rows, snapshot.cols)
  for (const [row, col] of pressed) matrix[row][col] = true
  engine.update(matrix, 0)
  const layers = engine.update(matrix, at)
  return renderToStaticMarkup(
    <KeyboardView
      geometry={geometry}
      snapshot={snapshot}
      engine={engine}
      layers={layers}
      labelMode="jis"
      {...props}
    />
  )
}

function viewBoxOf(html: string): number[] {
  return /viewBox="([^"]+)"/.exec(html)![1].split(' ').map(Number)
}

/** 描いたキーの数(ノブの押し込みキーも1つと数える)。 */
function keyCount(html: string): number {
  return (html.match(/<g class="key[ "]/g) ?? []).length
}

/** キーごとの「回転 + キーキャップの矩形」。位置・大きさ・回転が変わっていないかを比べる。 */
function capsOf(html: string): string[] {
  return [
    ...html.matchAll(
      /<g class="key[^"]*"( transform="[^"]*")?[^>]*><rect class="skirt"[^>]*>(?:<\/rect>)?<g class="key-body">(<rect class="cap"[^>]*>)/g
    )
  ].map(([, transform = '', cap]) => `${transform}${cap}`)
}

describe('KeyboardView: 片手だけ', () => {
  it('handを渡さない・nullなら、いまと同じ図(両手)', () => {
    expect(render({ hand: null })).toBe(render())
    expect(keyCount(render())).toBe(50)
  })

  it('左手: 左手の25キーだけを描き、viewBoxを左手の外接矩形(+余白)に合わせる', () => {
    const html = render({ hand: 'left' })
    expect(keyCount(html)).toBe(25)
    for (const label of ['Tab', 'Q', 'Ctrl', 'Shift', '英数', 'BS', '消音']) {
      expect(html).toContain(`>${label}<`)
    }
    for (const label of ['P', 'Enter', 'Space', 'かな', '中']) {
      expect(html).not.toContain(`>${label}<`)
    }
    const [x, y, w, h] = viewBoxOf(html)
    expect(x).toBeCloseTo(-0.2 * UNIT)
    expect(y).toBeCloseTo(-0.2 * UNIT)
    expect(w).toBeCloseTo((7 + 0.4) * UNIT) // 0〜7u(左のノブの右端)
    expect(h).toBeCloseTo((geometry.keyBounds.maxY + 0.4) * UNIT) // 高さは両手と同じ
  })

  it('右手: 右手の25キーを描き、ホイールの文字が切れないよう文字の左端までviewBoxを広げる', () => {
    const html = render({ hand: 'right' })
    expect(keyCount(html)).toBe(25)
    for (const label of ['P', 'Enter', 'Space', 'かな', '中']) {
      expect(html).toContain(`>${label}<`)
    }
    expect(html).not.toContain('>Tab<')

    // ホイールの文字は、両手のときと同じく右端で揃えて図の中央の側(左)へ伸ばす
    const label = /<text class="encoder-label"([^>]*)>↻ ↓ホイール</.exec(html)
    expect(label).not.toBeNull()
    expect(label![1]).toContain('text-anchor:end')
    const end = Number(/ x="([-\d.]+)"/.exec(label![1])![1])
    const start = end - capTextWidth('↻ ↓ホイール', KNOB_FONT)

    const [x, , w] = viewBoxOf(html)
    expect(start).toBeGreaterThanOrEqual(x) // 文字の左端がviewBoxの中
    expect(x).toBeCloseTo(start - 0.2 * UNIT) // そこから余白ぶんだけ
    expect(x + w).toBeCloseTo((14.5 + 0.2) * UNIT)
  })

  it('切り取るだけ: 描いたキーの位置・大きさ・回転は、両手のときとまったく同じ', () => {
    const both = new Set(capsOf(render()))
    expect(both.size).toBe(50)
    for (const hand of ['left', 'right'] as const) {
      const caps = capsOf(render({ hand }))
      expect(caps).toHaveLength(25)
      for (const cap of caps) expect(both).toContain(cap)
    }
    // 親指の傾き(右手は-23度と-11.93度)もそのまま
    const right = render({ hand: 'right' })
    expect(right).toContain('rotate(-23 ')
    expect(right).toContain('rotate(-11.93 ')
    expect(right).not.toContain('rotate(23 ')
  })

  it('出している側で押したキーは、いまと同じく光る。隠れている側のキーは描かない', () => {
    // Q(0,1)は左手
    expect(render({ hand: 'left' }, [[0, 1]])).toContain('key-pressed')
    expect(render({ hand: 'right' }, [[0, 1]])).not.toContain('key-pressed')
  })

  it('隠れている側でレイヤーキーを長押しすると、出している側がそのレイヤーに変わる(押しているキーは出さない)', () => {
    // Space(7,5。右手の親指)はLT2。左手だけを出しているとき
    const html = render({ hand: 'left' }, [[7, 5]], 300)
    expect(html).toContain('レイヤー2のキーマップ')
    expect(html).toContain('>!<') // L2の(0,1)
    expect(html).not.toContain('key-pressed')
    expect(html).not.toContain('key-holding')
    expect(html).not.toContain('長押し中')
    // 右手を出していれば、押しているキーはいまと同じくレイヤーの色で塗る
    const right = render({ hand: 'right' }, [[7, 5]], 300)
    expect(right).toContain('key-holding')
    expect(right).toContain('--hold:var(--color-layer-2)')
  })

  it('ヒートマップは出している側のキーにだけ重ね、濃さは両手のときと同じ(全体の最大に対する割合)', () => {
    const heat = {
      counts: { '0,1': 42, '4,1': 10 },
      levels: new Map([
        ['0,1', 1],
        ['4,1', 0.25]
      ])
    }
    const left = render({ hand: 'left', heat })
    expect(left.match(/class="key[^"]*key-heat/g)).toHaveLength(25)
    expect(left).toContain('押した回数 42')
    expect(left).toContain('--heat:50%')
    expect(left).not.toContain('押した回数 10')
    const right = render({ hand: 'right', heat })
    expect(right).toContain('押した回数 10')
    expect(right).toContain('--heat:13%') // 0.25 × 50% を丸めたもの。右手だけで最大にし直さない
  })

  it('ノブの押し込みキーが隠れている側にあれば、そのノブは描かない(図の下にも回さない)', () => {
    const left = render({ hand: 'left' })
    expect(left).toContain('↻ 音量+')
    expect(left).not.toContain('ホイール')
    expect(left).not.toContain('class="encoder"')
    const right = render({ hand: 'right' })
    expect(right).toContain('↻ ↓ホイール')
    expect(right).not.toContain('音量')
  })

  it('押し込みキーが分からないノブは、片手でも図の下に並べ、出している側の真ん中に揃える', () => {
    // 対応表(layout/knobButtons.ts)に無いキーボードの体にする
    const unknown: KeyboardSnapshot = {
      ...snapshot,
      definition: { ...snapshot.definition, vendorId: '0x1234' }
    }
    for (const [hand, center] of [
      ['left', 3.5],
      ['right', 11]
    ] as const) {
      const html = render({ hand, snapshot: unknown })
      expect(html).not.toContain('key-knob')
      const circles = [...html.matchAll(/<circle class="encoder" cx="([\d.]+)" cy="([\d.]+)"/g)]
      expect(circles).toHaveLength(2)
      const mid = (Number(circles[0][1]) + Number(circles[1][1])) / 2
      // 帯は左右の文字幅が違うので、丸の中点ではなく帯全体の中央が揃う。丸の中点はその近く
      expect(Math.abs(mid - center * UNIT)).toBeLessThan(0.5 * UNIT)
      // 帯のぶんだけ下に伸ばす
      const [, , , h] = viewBoxOf(html)
      expect(h).toBeGreaterThan((geometry.keyBounds.maxY + 1.4) * UNIT)
    }
  })

  it('viewBoxの幅の比は、planHandViewの比(Rustに渡してウィンドウの幅を合わせるもの)と同じ', () => {
    const full = viewBoxOf(render())[2]
    const split = findHandSplit(geometry.keys)
    const wheel = geometry.keys.find((k) => keyId(k.row, k.col) === '5,6')!
    const knobLabels = [
      { key: wheel, inward: 'left' as const, labels: [{ cw: '↻ ↓ホイール', ccw: '↺ ↑ホイール' }] }
    ]
    for (const hand of ['left', 'right'] as const) {
      const plan = planHandView({
        keys: geometry.keys,
        keyBounds: geometry.keyBounds,
        split,
        side: hand,
        knobLabels,
        unit: UNIT
      })
      expect(viewBoxOf(render({ hand }))[2] / full).toBeCloseTo(plan.widthRatio)
    }
  })

  it('分かれていないキーボード(Plain60)では、handを渡しても両手で描く', async () => {
    const plain = await load(PLAIN60)
    const engine = newEngine(plain.snapshot)
    const layers = engine.update(emptyMatrix(plain.snapshot.rows, plain.snapshot.cols), 0)
    const draw = (hand?: 'left' | 'right') =>
      renderToStaticMarkup(
        <KeyboardView
          geometry={plain.geometry}
          snapshot={plain.snapshot}
          engine={engine}
          layers={layers}
          labelMode="jis"
          hand={hand}
        />
      )
    expect(draw('left')).toBe(draw())
    expect(draw('right')).toBe(draw())
    expect(keyCount(draw('left'))).toBe(70)
  })
})

// --- 操作 ---

const noop = () => undefined

/** 要素の木から、要素をすべて取り出す(関数の部品は展開しない)。 */
function elementsIn(node: ReactNode): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

describe('HandPicker(両手 / 左手 / 右手)', () => {
  it('3つを1つのまとまり(fieldset)に並べ、選んでいるものだけaria-pressedにする', () => {
    const html = renderToStaticMarkup(<HandPicker value="left" onChange={noop} />)
    // 読み上げで「表示する手」のまとまりと分かるように。divにrole="group"はBiomeが止める
    expect(html).toMatch(/^<fieldset[^>]*aria-label="表示する手"/)
    expect(html.match(/<button/g)).toHaveLength(3)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>両手<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>左手<\/button>/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>右手<\/button>/)
    // 並びは 両手 → 左手 → 右手
    expect(html.indexOf('>両手<')).toBeLessThan(html.indexOf('>左手<'))
    expect(html.indexOf('>左手<')).toBeLessThan(html.indexOf('>右手<'))
  })

  it('選んでいる表示にレイヤーの色を使わない(レイヤーの表示と見分けが付かなくなる)', () => {
    expect(renderToStaticMarkup(<HandPicker value="right" onChange={noop} />)).not.toMatch(
      /layer-\d/
    )
  })

  it('クリックすると、その手を知らせる', () => {
    const onChange = vi.fn()
    const buttons = elementsIn(HandPicker({ value: 'both', onChange })).filter(
      (element) => typeof element.props.onClick === 'function'
    )
    expect(buttons.map((button) => textOf(button.props.children as ReactNode))).toEqual([
      '両手',
      '左手',
      '右手'
    ])
    ;(buttons[2].props.onClick as () => void)()
    expect(onChange).toHaveBeenCalledWith('right')
  })
})

describe('OverlayControls: 片手の選択', () => {
  const overlaySettings = {
    overlayOpacity: 0.8,
    overlayAutoFade: true,
    overlayFadedOpacity: 0.35,
    overlayBlur: false
  }
  const controls = (props: Partial<Parameters<typeof OverlayControls>[0]> = {}) =>
    renderToStaticMarkup(
      <OverlayControls
        displayLayer={0}
        settings={overlaySettings}
        onChange={noop}
        blurSupported={true}
        onExit={noop}
        {...props}
      />
    )

  it('分かれたキーボードのとき(handを渡したとき)だけ、両手 / 左手 / 右手を出す', () => {
    expect(controls()).not.toContain('表示する手')
    const html = controls({ hand: 'right' })
    expect(html).toContain('aria-label="表示する手"')
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>右手<\/button>/)
  })

  it('説明はツールチップに出す(パネルには文を置く場所が無い)', () => {
    expect(controls({ hand: 'left' })).toMatch(/title="[^"]*ウィンドウの幅が変わります[^"]*"/)
  })
})

describe('SettingsPanel: 片手の選択', () => {
  const panelSettings = {
    tappingTerm: 250,
    toggleShortcut: 'Ctrl+Alt+K',
    keyHeatmap: false,
    grantedDevices: [],
    overlayOpacity: 0.6,
    overlayAutoFade: false,
    overlayFadedOpacity: 0.2,
    overlayBlur: false,
    showLayerTriggers: false
  }
  const panel = (props: Partial<Parameters<typeof SettingsPanel>[0]> = {}) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[]}
        names={[]}
        settings={panelSettings}
        onChange={noop}
        blurSupported={false}
        {...props}
      />
    )

  it('分かれたキーボードに繋いでいるとき(handを渡したとき)だけ、オーバーレイの節に出す', () => {
    expect(panel()).not.toContain('表示する手')
    const html = panel({ hand: 'left' })
    expect(html).toContain('表示する手')
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>左手<\/button>/)
    // オーバーレイの節(見出しの後)にある
    expect(html.indexOf('表示する手')).toBeGreaterThan(html.indexOf('>オーバーレイ<'))
  })

  it('通常ウィンドウはいつも両手であることを添える', () => {
    expect(panel({ hand: 'both' })).toContain('通常ウィンドウはいつも両手です')
  })
})
