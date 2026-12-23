/**
 * キーを探すの一覧(components/KeyFinder.tsx)と、ツールバーの入口を静的に描いて確かめる。
 * 記号のカードの項目は、いまのSymbolFinderのテスト(tests/panels.test.tsx)から移したもの。
 * 設計の理由はdocs/ARCHITECTURE.md §6。
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FinderList, KeyFinder } from '@/components/KeyFinder'
import { Toolbar, type ToolbarProps } from '@/components/Toolbar'
import type { FinderEntry, FinderGroup } from '@/engine/keyFinder'
import { routeSteps, type SymbolRoute } from '@/engine/symbolRoutes'
import type { KeyLabel } from '@/keycodes/labels'

const noop = () => undefined

const route = (layer: number, over: Partial<SymbolRoute> = {}): SymbolRoute => ({
  layer,
  row: 0,
  col: 1,
  shift: false,
  tap: false,
  cost: (layer > 0 ? 1 : 0) + (over.shift ? 1 : 0),
  ...over
})

/** 一覧の1件。FinderListは絞り込まないので、searchTextは何でもよい。 */
function entry(
  group: FinderGroup,
  name: string,
  routes: SymbolRoute[],
  label: Partial<KeyLabel> = {},
  targetLayer?: number
): FinderEntry {
  return {
    id: `${group}:${name}`,
    group,
    name,
    label: { main: name, category: group === 'symbol' ? 'sym' : 'named', ...label },
    searchText: name.toLowerCase(),
    routes,
    ...(targetLayer === undefined ? {} : { targetLayer })
  }
}

/** L2はSpace長押し、L3はDel長押しで入る。キーの名前は、L2ならW、Shift付きなら2、ほかはT。 */
const stepsOf = (r: SymbolRoute) =>
  routeSteps(
    r,
    r.layer === 2 ? 'W' : r.shift ? '2' : 'T',
    r.layer === 2 ? 'Space長押し' : r.layer === 3 ? 'Del長押し' : null
  )

const list = (entries: FinderEntry[], query = ''): string =>
  renderToStaticMarkup(
    <FinderList entries={entries} query={query} stepsOf={stepsOf} onPick={noop} />
  )

const at = entry('symbol', '@', [route(2)])
const f5 = entry('fn', 'F5', [route(3, { row: 0, col: 5 })], { category: 'fn' })
const volumeUp = entry('media', '音量+', [
  route(0, { row: 2, col: 6, knob: { index: 0, direction: 1 } })
])

describe('FinderList: 記号のカード(いまの記号の出し方と同じ)', () => {
  it('記号ごとに1枚のカードにし、記号と押すキーの組み合わせを対で出す', () => {
    const html = list([at])
    // 読み上げでも「@ はSpace長押し + W」と分かる
    expect(html).toContain('aria-label="@: Space長押し + W"')
    // レイヤーは番号ではなく行き方で言う
    expect(html).toMatch(/background-color:var\(--color-layer-2\)">Space長押し</)
    expect(html).toMatch(/>W<\/span>/)
  })

  it('2番目の打ち方を「または」で小さく添える', () => {
    const html = list([entry('symbol', '"', [route(2), route(0, { shift: true })])])
    expect(html).toContain('または')
    expect(html).toContain('>Shift<')
    expect(html).toContain('title="Space長押し + W、またはShift + 2"')
  })

  it('出せない記号のカードは押せなくし、そう書く', () => {
    const html = list([entry('symbol', '¥', [])])
    expect(html).toContain('disabled=""')
    expect(html).toContain('aria-label="¥: このキーマップでは出せません"')
  })
})

describe('FinderList: 記号以外のカード', () => {
  it('名前と押すキーの組み合わせを対で出す(F5はDel長押し + T)', () => {
    const html = list([f5])
    expect(html).toContain('aria-label="F5: Del長押し + T"')
    expect(html).toContain('>F5<')
  })

  it('ノブの割り当ては、回す向きで言う', () => {
    expect(list([volumeUp])).toContain('>ノブを右に回す<')
  })

  it('説明(カスタムキーのtitle・マクロの中身)を添える', () => {
    const bt0 = entry('custom', 'BT0', [route(4, { col: 0, row: 1 })], {
      category: 'user',
      description: 'Bluetooth Channel 0'
    })
    expect(list([bt0])).toContain('Bluetooth Channel 0')
  })

  it('レイヤーの切り替えのカードだけ、左のキーを行き先のレイヤーの色で塗る', () => {
    const l2 = entry(
      'layer',
      'L2(押している間)',
      [route(0, { row: 7, col: 5, hold: true, cost: 0.5 })],
      { main: 'L2', sub: '押している間', category: 'layer' },
      2
    )
    const html = list([l2])
    expect(html).toContain('background-color:var(--color-layer-2)')
    expect(html).toContain('>L2<')
  })

  it('ほかのカードはレイヤーの色を使わない(色相はレイヤーだけ)', () => {
    const mute = entry('media', '消音(ミュート)', [route(0, { row: 2, col: 6 })], {
      main: '消音',
      sub: 'ミュート'
    })
    expect(list([mute])).not.toMatch(/--color-layer-/)
  })
})

describe('FinderList: 並べ方', () => {
  it('打っていなければ、群ごとに見出しを付けて決まった順に並べる。中身の無い群は見出しも出さない', () => {
    const html = list([at, f5, volumeUp])
    const symbol = html.indexOf('>記号<')
    const fn = html.indexOf('>ファンクションキー<')
    const media = html.indexOf('>メディア・音量<')
    expect(symbol).toBeGreaterThanOrEqual(0)
    expect(fn).toBeGreaterThan(symbol)
    expect(media).toBeGreaterThan(fn)
    expect(html).not.toContain('>マクロ<')
  })

  it('打ったら、見出しを付けずに当たったものだけを並べる', () => {
    const html = list([f5], 'f')
    expect(html).not.toContain('>ファンクションキー<')
    expect(html).toContain('aria-label="F5: Del長押し + T"')
  })

  it('当たるものが無ければ、そう書く', () => {
    expect(list([], 'F13')).toContain('「F13」に当たるキーは、このキーマップにありません')
  })
})

describe('KeyFinder', () => {
  it('入力欄と説明を出し、打つ前は群ごとに並べる', () => {
    const html = renderToStaticMarkup(
      <KeyFinder entries={[at, f5]} stepsOf={stepsOf} layerNames={[]} onPick={noop} />
    )
    expect(html).toContain('type="search"')
    expect(html).toContain('aria-label="キーを名前で絞り込む"')
    expect(html).toContain('placeholder="F5・音量・マクロの中身などで絞り込み"')
    expect(html).toContain('選ぶと、そのキーの打ち方を図で示します')
    expect(html).toContain('>ファンクションキー<')
  })
})

describe('Toolbarの入口', () => {
  const toolbar = (props: Partial<ToolbarProps>): string =>
    renderToStaticMarkup(
      <Toolbar
        status="ready"
        deviceLabel="Cornix"
        settings={null}
        mods={null}
        stalled={false}
        labelMode="jis"
        windowMode="normal"
        reloading={false}
        onReload={noop}
        onDisconnect={noop}
        onLabelMode={noop}
        onToggleWindowMode={noop}
        {...props}
      />
    )

  it('読み込んだら「キーを探す」のボタンを出す。読み込む前は出さない', () => {
    const html = toolbar({ finder: () => null })
    expect(html).toContain('title="キーを探す"')
    expect(html).not.toContain('記号の出し方')
    expect(toolbar({})).not.toContain('キーを探す')
  })
})
