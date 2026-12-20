/**
 * 押下が変わったキーだけを描き直す(KeyCapのメモ化。docs/ARCHITECTURE.md §6)。
 *
 * テストはDOMの無いところで動くので、描き直しそのものは数えられない。代わりに、
 *   1. KeyCapがReact.memoで、比べ方がkeyCapPropsEqualであること
 *   2. KeyboardViewが2回描いたときにKeyCapへ渡すpropsを、その比べ方で比べて、
 *      押下が変わったキーのほかは「同じ」と出ること
 * を確かめる。2つがそろえば、Reactは押下が変わったキーのほかを描き直さない。
 *
 * propsはKeyCapを差し替えて受け取る。描くたびにlabelやheatのオブジェクトは作り直されるので、
 * 参照で比べる作りだとここで全キーが「違う」と出る。
 */
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { KeyboardView, type KeyboardViewProps } from '@/components/KeyboardView'
import type { KeyCapProps } from '@/components/KeyCap'
import { emptyMatrix, LayerEngine, type LayerSnapshot } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { buildGeometry, type KeyboardGeometry } from '@/layout/geometry'

const { captured } = vi.hoisted(() => ({ captured: new Map<string, unknown>() }))

// KeyboardViewが描くKeyCapだけを、propsを受け取るものに差し替える。ほかの書き出し(比べ方)は本物のまま
vi.mock('@/components/KeyCap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/KeyCap')>()
  return {
    ...actual,
    KeyCap: (props: KeyCapProps) => {
      captured.set(`${props.physical.row},${props.physical.col}`, props)
      return null
    }
  }
})

/** 差し替えていない本物のKeyCapと比べ方。 */
const real = await vi.importActual<typeof import('@/components/KeyCap')>('@/components/KeyCap')
const { keyCapPropsEqual } = real

let snapshot: KeyboardSnapshot
let geometry: KeyboardGeometry

beforeAll(async () => {
  const transport = new MockTransport({ unlocked: true })
  await transport.open()
  snapshot = await loadKeyboard(transport)
  geometry = buildGeometry(snapshot.definition.layouts.keymap, {
    rows: snapshot.rows,
    cols: snapshot.cols
  })
})

function newEngine(): LayerEngine {
  return new LayerEngine({
    layers: snapshot.layers,
    rows: snapshot.rows,
    cols: snapshot.cols,
    keymap: snapshot.keymap,
    tapDance: snapshot.tapDance
  })
}

/** 押しているキー(`row,col`)を並べたmatrix。 */
function matrixOf(...pressed: Array<[number, number]>): boolean[][] {
  const matrix = emptyMatrix(snapshot.rows, snapshot.cols)
  for (const [row, col] of pressed) matrix[row][col] = true
  return matrix
}

/** KeyboardViewを1回描き、キーごとにKeyCapへ渡したpropsを返す。 */
function capture(
  engine: LayerEngine,
  layers: LayerSnapshot,
  extra: Partial<KeyboardViewProps> = {}
): Map<string, KeyCapProps> {
  captured.clear()
  renderToStaticMarkup(
    <KeyboardView
      geometry={geometry}
      snapshot={snapshot}
      engine={engine}
      layers={layers}
      labelMode="jis"
      {...extra}
    />
  )
  return new Map(captured as Map<string, KeyCapProps>)
}

/** 比べ方で「違う」と出たキー(描き直されるキー)。 */
function redrawn(before: Map<string, KeyCapProps>, after: Map<string, KeyCapProps>): string[] {
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort())
  return [...after.keys()]
    .filter((id) => {
      const previous = before.get(id)
      const next = after.get(id)
      return !(previous && next && keyCapPropsEqual(previous, next))
    })
    .sort()
}

describe('KeyCap: メモ化', () => {
  it('React.memoで包み、比べ方はkeyCapPropsEqual', () => {
    const memo = real.KeyCap as unknown as { $$typeof: symbol; compare: unknown }
    expect(memo.$$typeof).toBe(Symbol.for('react.memo'))
    expect(memo.compare).toBe(keyCapPropsEqual)
  })
})

describe('keyCapPropsEqual', () => {
  const physical = {
    row: 0,
    col: 1,
    x: 1,
    y: 0,
    width: 1,
    height: 1,
    rotationAngle: 0,
    rotationX: 0,
    rotationY: 0,
    layoutIndex: -1,
    layoutOption: 0
  }
  const base = (): KeyCapProps => ({
    physical,
    label: { main: 'Q', category: 'alpha' },
    raw: 0x14,
    holdLayer: null,
    pressed: false,
    holding: false,
    transparent: false,
    unlockHint: false,
    heat: { count: 3, level: 0.5 },
    knob: { ccw: '↺ 音量−', cw: '↻ 音量+', inward: 'left' },
    unit: 58
  })

  it('中身が同じなら、オブジェクト(label・heat・knob)を作り直していても同じ', () => {
    expect(keyCapPropsEqual(base(), base())).toBe(true)
  })

  it('押下が変われば違う', () => {
    expect(keyCapPropsEqual(base(), { ...base(), pressed: true })).toBe(false)
  })

  it('ラベルの中身が変われば違う(レイヤーが変わった)', () => {
    expect(keyCapPropsEqual(base(), { ...base(), label: { main: '!', category: 'sym' } })).toBe(
      false
    )
  })

  it('ヒートマップの回数が変われば違う', () => {
    expect(keyCapPropsEqual(base(), { ...base(), heat: { count: 4, level: 0.5 } })).toBe(false)
    expect(keyCapPropsEqual(base(), { ...base(), heat: undefined })).toBe(false)
  })

  it('関数は参照で比べる(新しく作った関数は違う)', () => {
    const click = (): void => undefined
    expect(
      keyCapPropsEqual({ ...base(), onKeyClick: click }, { ...base(), onKeyClick: click })
    ).toBe(true)
    expect(
      keyCapPropsEqual({ ...base(), onKeyClick: click }, { ...base(), onKeyClick: () => undefined })
    ).toBe(false)
  })

  it('片方にしか無いpropがあれば違う', () => {
    expect(keyCapPropsEqual(base(), { ...base(), flash: true })).toBe(false)
    expect(keyCapPropsEqual({ ...base(), flash: true }, base())).toBe(false)
  })
})

describe('KeyboardView: KeyCapに渡すprops', () => {
  it('オブジェクトは1段だけにする(中にオブジェクトを持つと、比べ方で毎回違って見える)', () => {
    const engine = newEngine()
    const props = capture(engine, engine.update(matrixOf([7, 5], [2, 0]), 0), {
      heat: { counts: { '0,1': 1 }, levels: new Map([['0,1', 1]]) },
      onKeyClick: () => undefined
    })
    for (const [id, keyProps] of props) {
      for (const [name, value] of Object.entries(keyProps)) {
        if (typeof value !== 'object' || value === null) continue
        for (const inner of Object.values(value)) {
          expect(typeof inner === 'object' && inner !== null, `${id}の${name}`).toBe(false)
        }
      }
    }
  })

  it('Qを押した・離したときに描き直すのはQだけ', () => {
    const engine = newEngine()
    const idle = capture(engine, engine.update(matrixOf(), 0))
    const pressed = capture(engine, engine.update(matrixOf([0, 1]), 10))
    expect(redrawn(idle, pressed)).toEqual(['0,1'])
    const released = capture(engine, engine.update(matrixOf(), 20))
    expect(redrawn(pressed, released)).toEqual(['0,1'])
  })

  it('長押しキー(LT)やノブの押し込みキーも、押していなければ描き直さない', () => {
    // Space / BS / DelはLT、消音・中クリックはノブの押し込み(割り当てを上下に挟む)
    const engine = newEngine()
    const idle = capture(engine, engine.update(matrixOf(), 0))
    const pressed = capture(engine, engine.update(matrixOf([1, 1]), 10)) // A
    const changed = redrawn(idle, pressed)
    for (const id of ['7,5', '3,5', '3,4', '2,6', '5,6']) expect(changed).not.toContain(id)
  })

  it('Shiftを押しても、Shiftで文字が変わらないキーは描き直さない', () => {
    const engine = newEngine()
    const idle = capture(engine, engine.update(matrixOf(), 0))
    const shifted = capture(engine, engine.update(matrixOf([2, 0]), 10)) // KC_LSHIFT
    const changed = redrawn(idle, shifted)
    expect(changed).toContain('2,0') // Shiftそのもの
    const withShiftText = [...idle].filter(([, props]) => props.label.shift).map(([id]) => id)
    expect(withShiftText.length).toBeGreaterThan(0)
    for (const id of withShiftText) expect(changed).toContain(id) // 入れ替えて目立たせる
    for (const id of changed) expect(id === '2,0' || withShiftText.includes(id)).toBe(true)
  })

  it('レイヤーが変わったら、中身の変わったキーを描き直す(比べ方が甘すぎない)', () => {
    const engine = newEngine()
    const idle = capture(engine, engine.update(matrixOf(), 0))
    engine.update(matrixOf([7, 5]), 10) // Space(LT2)
    const layer2 = capture(engine, engine.advance(1000)) // 長押しが確定してL2
    expect(layer2.get('7,5')?.holding).toBe(true)
    expect(redrawn(idle, layer2).length).toBeGreaterThan(10)
  })

  it('クリックの関数は、受け取ったものをそのまま渡す(キーごとに作らない)', () => {
    const engine = newEngine()
    const onKeyClick = vi.fn()
    const idle = capture(engine, engine.update(matrixOf(), 0), { onKeyClick })
    const pressed = capture(engine, engine.update(matrixOf([0, 1]), 10), { onKeyClick })
    for (const props of pressed.values()) expect(props.onKeyClick).toBe(onKeyClick)
    expect(redrawn(idle, pressed)).toEqual(['0,1'])
  })

  it('ヒートマップは、回数と濃さが同じなら作り直されていても描き直さない', () => {
    const engine = newEngine()
    const layers = engine.update(matrixOf(), 0)
    const heat = (count: number) => ({
      counts: { '0,1': count, '1,1': 2 },
      levels: new Map([
        ['0,1', 1],
        ['1,1', 0.4]
      ])
    })
    const first = capture(engine, layers, { heat: heat(5) })
    expect(redrawn(first, capture(engine, layers, { heat: heat(5) }))).toEqual([])
    expect(redrawn(first, capture(engine, layers, { heat: heat(6) }))).toEqual(['0,1'])
  })
})

describe('KeyCap: クリック(モック)', () => {
  /** memoの中の関数を直接呼んで、外側の<g>の要素を得る。KeyCapはフックを持たない。 */
  function renderInner(props: KeyCapProps): ReactElement<Record<string, unknown>> {
    const inner = (real.KeyCap as unknown as { type: (p: KeyCapProps) => ReactElement }).type
    return inner(props) as ReactElement<Record<string, unknown>>
  }

  it('クリック・Enter・Spaceで、そのキーの行と列を渡して呼ぶ', () => {
    const engine = newEngine()
    const onKeyClick = vi.fn()
    const props = capture(engine, engine.update(matrixOf(), 0), { onKeyClick }).get('0,1')
    expect(props).toBeDefined()
    const element = renderInner(props as KeyCapProps)
    expect(element.props.role).toBe('button')
    ;(element.props.onClick as () => void)()
    expect(onKeyClick).toHaveBeenLastCalledWith(0, 1)
    const preventDefault = vi.fn()
    ;(element.props.onKeyDown as (event: unknown) => void)({ key: 'Enter', preventDefault })
    ;(element.props.onKeyDown as (event: unknown) => void)({ key: ' ', preventDefault })
    ;(element.props.onKeyDown as (event: unknown) => void)({ key: 'a', preventDefault })
    expect(onKeyClick).toHaveBeenCalledTimes(3)
    expect(preventDefault).toHaveBeenCalledTimes(2)
  })

  it('クリックの関数が無ければ(実機)、ボタンとして振る舞わない', () => {
    const engine = newEngine()
    const props = capture(engine, engine.update(matrixOf(), 0)).get('0,1')
    const element = renderInner(props as KeyCapProps)
    expect(element.props.role).toBeUndefined()
    expect(element.props.onClick).toBeUndefined()
    // 押下の表示とツールチップは本物の描画で確かめる(raw 0x0014)
    const html = renderToStaticMarkup(<real.KeyCap {...(props as KeyCapProps)} />)
    expect(html).toContain('raw 0x0014')
    expect(html).not.toContain('key-clickable')
  })
})
