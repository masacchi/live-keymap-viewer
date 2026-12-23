/** 図を画像にする: 画像にするために裏で描く図(ImageSheet)。 */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { ImageSheet, type ImageSheetProps } from '@/components/ImageSheet'
import { emptyMatrix, LayerEngine } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { buildGeometry } from '@/layout/geometry'
import { messages } from '@/messages'

let snapshot: KeyboardSnapshot
beforeAll(async () => {
  const transport = new MockTransport({ unlocked: true })
  await transport.open()
  snapshot = await loadKeyboard(transport)
})

/** Space(LT2)とWを押している状態で、画像用の図を描く。 */
function sheet(props: Partial<ImageSheetProps> = {}): string {
  const engine = new LayerEngine({
    layers: snapshot.layers,
    rows: snapshot.rows,
    cols: snapshot.cols,
    keymap: snapshot.keymap,
    tapDance: snapshot.tapDance
  })
  const matrix = emptyMatrix(snapshot.rows, snapshot.cols)
  matrix[7] = matrix[7].map((_, col) => col === 5)
  engine.update(matrix, 0)
  matrix[0] = matrix[0].map((_, col) => col === 2)
  const layers = engine.update(matrix, 500)
  expect(layers.displayLayer).toBe(2)
  return renderToStaticMarkup(
    <ImageSheet
      geometry={buildGeometry(snapshot.definition.layouts.keymap, {
        rows: snapshot.rows,
        cols: snapshot.cols
      })}
      snapshot={snapshot}
      engine={engine}
      layers={layers}
      labelMode="jis"
      previewLayer={null}
      layerNames={['基本', '', '記号']}
      highlightKeys={[]}
      {...props}
    />
  )
}

describe('ImageSheet', () => {
  it('画面には出さず、読み上げもしない', () => {
    expect(sheet()).toMatch(/^<div(?=[^>]*aria-hidden="true")(?=[^>]*class="[^"]*\bhidden\b)/)
  })

  it('いま出しているレイヤーを、押しているキー抜きで描く', () => {
    const html = sheet()
    expect(html).toContain(messages.keyboardView.label(2, '記号'))
    expect(html).not.toContain('key-pressed')
    expect(html).not.toContain('key-holding')
  })

  it('プレビュー中なら、そのレイヤーと、入るキーの縁取りを描く', () => {
    const html = sheet({ previewLayer: 3, highlightKeys: [{ row: 3, col: 4 }] })
    expect(html).toContain(messages.keyboardView.label(3))
    expect(html.match(/key-trigger/g)).toHaveLength(1)
  })

  it('ヒートマップは、渡したときだけ重ねる', () => {
    expect(sheet()).not.toContain('key-heat')
    const heat = { counts: { '0,1': 42 }, levels: new Map([['0,1', 1]]) }
    expect(sheet({ heat })).toContain('--heat:50%')
  })
})
