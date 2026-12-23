/** Key Overrideを、図のキーの説明(ツールチップ)とPDFの最後のページに出す。設計はdocs/design/key-override-combo.md §2。 */
import type { JSX } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { KeyboardView } from '@/components/KeyboardView'
import { PrintSheet } from '@/components/PrintSheet'
import { LayerEngine } from '@/engine/layerState'
import { MockTransport } from '@/hid/mockTransport'
import { type KeyboardSnapshot, loadKeyboard } from '@/hid/vial'
import { useKeymapGuide } from '@/hooks/useKeymapGuide'
import { buildGeometry } from '@/layout/geometry'

/** L0のQ(0行1列)。 */
const KC_Q = 0x14
const HEADING = 'Key Override(モディファイアとの組み合わせ)'

let snapshot: KeyboardSnapshot
let plain: KeyboardSnapshot

beforeAll(async () => {
  const load = async (transport: MockTransport) => {
    await transport.open()
    return loadKeyboard(transport)
  }
  plain = await load(new MockTransport({ unlocked: true }))
  snapshot = await load(
    new MockTransport({
      unlocked: true,
      // Shift + Q → Esc
      keyOverrides: [[KC_Q, 0x29, 0xffff, 0x22, 0, 0x22, 0x87]]
    })
  )
})

const geometryOf = (source: KeyboardSnapshot) =>
  buildGeometry(source.definition.layouts.keymap, { rows: source.rows, cols: source.cols })

function Sheet({ source }: { source: KeyboardSnapshot }): JSX.Element {
  return (
    <PrintSheet
      snapshot={source}
      geometry={geometryOf(source)}
      guide={useKeymapGuide(source, 'jis')}
      labelMode="jis"
      names={[]}
      keyboardName="Cornix LP"
      appVersion="0.2.0"
      printedAt={new Date('2026-09-27T10:00:00+09:00')}
    />
  )
}

describe('Key Overrideの表示', () => {
  it('図のきっかけのキーの説明に出す', () => {
    const { layers, rows, cols, keymap, tapDance } = snapshot
    const engine = new LayerEngine({ layers, rows, cols, keymap, tapDance })
    const html = renderToStaticMarkup(
      <KeyboardView
        geometry={geometryOf(snapshot)}
        snapshot={snapshot}
        engine={engine}
        layers={engine.snapshot()}
        labelMode="jis"
      />
    )
    expect(html.match(/Key Override: Shift \+ Q → Esc/g)).toHaveLength(1)
  })

  it('使っていれば、PDFの最後のページに並べる', () => {
    const html = renderToStaticMarkup(<Sheet source={snapshot} />)
    expect(html).toContain(HEADING)
    expect(html).toContain('>Shift + Q → Esc<')
  })

  it('使っていなければ、PDFに見出しも出さない', () => {
    expect(renderToStaticMarkup(<Sheet source={plain} />)).not.toContain('Key Override')
  })
})
