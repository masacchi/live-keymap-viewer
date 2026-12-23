/**
 * 印刷(PDFの書き出し)のあいだは、配色に付いていかない(lib/theme.tsのfollowColorScheme)。
 * Chromiumは印刷のあいだprefers-color-schemeをライトにするので、付いていくと画面まで明るくなる。
 */
import { describe, expect, it } from 'vitest'
import { followColorScheme } from '@/lib/theme'

describe('followColorScheme: 印刷のあいだ', () => {
  it('配色の変化を無視し、終わったあとの変化には付いていく', () => {
    let printing = false
    const query = {
      matches: false,
      listener: () => {},
      addEventListener(_type: 'change', listener: () => void) {
        this.listener = listener
      },
      removeEventListener() {}
    }
    const root: { dataset: { theme?: string } } = { dataset: {} }
    followColorScheme(query, root, () => printing)

    printing = true
    query.matches = true
    query.listener()
    expect(root.dataset.theme).toBe('dark')

    printing = false
    query.listener()
    expect(root.dataset.theme).toBe('light')
  })
})
