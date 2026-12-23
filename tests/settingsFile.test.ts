/** 設定を書き出す・読み込む: 含める項目と、読み込む前に見せる「変わるところ」。 */
import { describe, expect, it } from 'vitest'
import { settingsChanges } from '@/lib/settingsFile'
import { messages } from '@/messages'
import { DEFAULT_SETTINGS, LOCAL_SETTINGS_KEYS, type Settings } from '../src/shared/settings'
import source from '../src/shared/settings.source.json'
import rust from '../src-tauri/src/settings.generated.rs?raw'

const UID = '16882930253541522617'
const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...patch })

describe('ファイルに含めない項目', () => {
  it('PCごとに違うものと、打鍵を数えるかどうか', () => {
    expect([...LOCAL_SETTINGS_KEYS].sort()).toEqual(
      ['mode', 'normalBounds', 'overlayBounds', 'keyHeatmap', 'keyHistory', 'grantedDevices'].sort()
    )
  })

  it('元のJSON・TS・Rustで同じ', () => {
    const marked = Object.entries(
      source.settings as Record<string, { type: string; portable?: boolean }>
    )
      .filter(([, item]) => item.portable === false)
      .map(([key]) => key)
    expect([...LOCAL_SETTINGS_KEYS]).toEqual(marked)
    const list = rust.match(/LOCAL_SETTINGS_KEYS: \[&str; (\d+)\] = \[([^\]]*)\]/)
    expect([...(list?.[2] ?? '').matchAll(/"(\w+)"/g)].map((found) => found[1])).toEqual(marked)
    expect(Number(list?.[1])).toBe(marked.length)
  })

  it('含める項目には、確かめる欄に出す名前がすべてある', () => {
    const local: readonly string[] = LOCAL_SETTINGS_KEYS
    const portable = Object.keys(DEFAULT_SETTINGS).filter((key) => !local.includes(key))
    expect(Object.keys(messages.settingsFile.names).sort()).toEqual(portable.sort())
  })
})

describe('settingsChanges', () => {
  it('同じなら空', () => {
    expect(settingsChanges(settings(), settings())).toEqual([])
  })

  it('変わる項目だけを、画面と同じ書き方の値で並べる', () => {
    const next = settings({
      labelMode: 'us',
      overlayOpacity: 0.5,
      overlayFadedOpacity: 0,
      overlayBlur: true,
      overlayHand: 'left',
      tappingTerm: 250,
      toggleShortcut: 'Ctrl+Super+F9'
    })
    expect(settingsChanges(settings(), next)).toEqual([
      { key: 'labelMode', from: 'JIS', to: 'US' },
      { key: 'overlayOpacity', from: '82%', to: '50%' },
      { key: 'overlayFadedOpacity', from: '20%', to: messages.settings.fadedHidden },
      { key: 'overlayBlur', from: 'オフ', to: 'オン' },
      { key: 'overlayHand', from: '両手', to: '左手' },
      { key: 'tappingTerm', from: '200ms', to: '250ms' },
      { key: 'toggleShortcut', from: 'Ctrl+Alt+K', to: 'Ctrl+Win+F9' }
    ])
  })

  it('レイヤーの名前と色は、キーボードごとに、変わるレイヤーの番号を並べる', () => {
    const current = settings({ layerNames: { [UID]: ['基本', '', '記号'], '1': ['a'] } })
    const next = settings({
      layerNames: { [UID]: ['基本', '数字'], '1': ['a'], '2': ['', 'b'] },
      layerColors: { [UID]: [null, null, 5] }
    })
    const changes = settingsChanges(current, next)
    expect(changes).toHaveLength(3)
    expect(changes).toContainEqual({ key: 'layerNames', uid: UID, layers: [1, 2] })
    expect(changes).toContainEqual({ key: 'layerNames', uid: '2', layers: [1] })
    expect(changes).toContainEqual({ key: 'layerColors', uid: UID, layers: [2] })
  })

  it('含めない項目が違っていても、変わるところには出さない', () => {
    expect(settingsChanges(settings(), settings({ mode: 'overlay', keyHeatmap: true }))).toEqual([])
  })
})
