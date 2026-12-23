/** 成立したコンボの結果を、構成キーの中に出す。設計はdocs/design/key-override-combo.md §3。 */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { KeyboardView, type KeyboardViewProps } from '@/components/KeyboardView'
import type { KeyCapProps } from '@/components/KeyCap'
import { SettingsPanel } from '@/components/SettingsPanel'
import { emptyMatrix, LayerEngine } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { buildGeometry, type KeyboardGeometry } from '@/layout/geometry'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

const { captured } = vi.hoisted(() => ({ captured: new Map<string, unknown>() }))

// 本物を描きながら、渡されたpropsも残す
vi.mock('@/components/KeyCap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/KeyCap')>()
  return {
    ...actual,
    KeyCap: (props: KeyCapProps) => {
      captured.set(`${props.physical.row},${props.physical.col}`, props)
      return <actual.KeyCap {...props} />
    }
  }
})

const { keyCapPropsEqual } =
  await vi.importActual<typeof import('@/components/KeyCap')>('@/components/KeyCap')

const Q: [number, number] = [0, 1]
const W: [number, number] = [0, 2]

let snapshot: KeyboardSnapshot
let geometry: KeyboardGeometry

beforeAll(async () => {
  // Q + W → Ctrl+C
  const transport = new MockTransport({ unlocked: true, combos: [[0x14, 0x1a, 0, 0, 0x0106]] })
  await transport.open()
  snapshot = await loadKeyboard(transport)
  geometry = buildGeometry(snapshot.definition.layouts.keymap, {
    rows: snapshot.rows,
    cols: snapshot.cols
  })
})

function board() {
  const engine = new LayerEngine({
    layers: snapshot.layers,
    rows: snapshot.rows,
    cols: snapshot.cols,
    keymap: snapshot.keymap,
    tapDance: snapshot.tapDance,
    combos: snapshot.combos
  })
  return (
    now: number,
    pressed: Array<[number, number]>,
    extra: Partial<KeyboardViewProps> = {}
  ) => {
    const matrix = emptyMatrix(snapshot.rows, snapshot.cols)
    for (const [row, col] of pressed) matrix[row][col] = true
    const layers = engine.update(matrix, now)
    captured.clear()
    const html = renderToStaticMarkup(
      <KeyboardView
        geometry={geometry}
        snapshot={snapshot}
        engine={engine}
        layers={layers}
        labelMode="jis"
        {...extra}
      />
    )
    return { html, props: new Map(captured as Map<string, KeyCapProps>) }
  }
}

const comboKeys = (html: string) => html.match(/class="key[^"]*key-combo/g) ?? []

describe('コンボの結果の表示', () => {
  it('構成キーの両方に、出るキーと「コンボ」を出す。キーの数も図の範囲も変えない', () => {
    const draw = board()
    const before = draw(1000, [Q])
    const fired = draw(1020, [Q, W])
    expect(comboKeys(before.html)).toHaveLength(0)
    expect(comboKeys(fired.html)).toHaveLength(2)
    expect(fired.html.match(/>Ctrl\+C</g)).toHaveLength(2)
    expect(fired.html.match(/>コンボ</g)).toHaveLength(2)
    const viewBox = (html: string) => html.match(/viewBox="[^"]*"/)?.[0]
    expect(viewBox(fired.html)).toBe(viewBox(before.html))
    expect(fired.props.size).toBe(before.props.size)
  })

  it('離したあともしばらく残り、押下の塗りは消える', () => {
    const draw = board()
    draw(1000, [Q])
    draw(1020, [Q, W])
    const { html } = draw(1080, [])
    expect(comboKeys(html)).toHaveLength(2)
    expect(html).not.toMatch(/class="key[^"]*key-pressed/)
  })

  it('設定でオフなら、ふだんの文字のまま', () => {
    const draw = board()
    draw(1000, [Q])
    const { html } = draw(1020, [Q, W], { showCombos: false })
    expect(comboKeys(html)).toHaveLength(0)
    expect(html).not.toContain('>Ctrl+C<')
  })

  it('描き直すのは構成キーだけ(KeyCapには文字列で渡す)', () => {
    const draw = board()
    draw(1000, [Q])
    const fired = draw(1020, [Q, W]).props
    const released = draw(1080, []).props
    const changed = (a: Map<string, KeyCapProps>, b: Map<string, KeyCapProps>) =>
      [...a].flatMap(([id, props]) => {
        const next = b.get(id)
        return next && keyCapPropsEqual(props, next) ? [] : [id]
      })
    expect(changed(fired, released).sort()).toEqual(['0,1', '0,2'])
    // 出しているあいだに描き直しても、同じと出る
    expect(changed(released, draw(1090, []).props)).toEqual([])
  })
})

describe('設定パネル', () => {
  const panel = (showCombos: boolean) =>
    renderToStaticMarkup(
      <SettingsPanel
        layers={[]}
        names={[]}
        settings={DEFAULT_SETTINGS}
        showCombos={showCombos}
        onChange={() => undefined}
        blurSupported={false}
      />
    )

  it('既定はオン。近似であることを添える', () => {
    expect(DEFAULT_SETTINGS.showCombos).toBe(true)
    expect(panel(true)).toContain('押したタイミングからの推測')
    const box = (html: string) =>
      html.match(/<input type="checkbox"[^>]*>(?=[^<]*<span>コンボの結果をキーに出す)/)?.[0]
    expect(box(panel(true))).toContain('checked')
    expect(box(panel(false))).not.toContain('checked')
  })
})
