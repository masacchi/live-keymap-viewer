/**
 * 設定のファイルを読み込む前に見せる「変わるところ」。ファイルを読んで検証するのはRust
 * (src-tauri/src/settings_file.rs)で、ここは返ってきた設定といまの設定を比べて、画面の言葉にする。
 */
import {
  DEFAULT_SETTINGS,
  LOCAL_SETTINGS_KEYS,
  type PortableSettingsKey,
  type Settings
} from '../../../shared/settings'
import { messages } from '../messages'
import { formatShortcut } from './shortcut'

type PerKeyboardKey = 'layerNames' | 'layerColors'
type ValueKey = Exclude<PortableSettingsKey, PerKeyboardKey>

export type SettingsChange =
  | { key: ValueKey; from: string; to: string }
  | { key: PerKeyboardKey; uid: string; layers: number[] }

const onOff = (value: boolean): string =>
  value ? messages.settingsFile.on : messages.settingsFile.off
const percent = (value: number): string => `${Math.round(value * 100)}%`

/** 値の書き方は、設定パネルに合わせる。項目を足して書き忘れると、型検査で落ちる。 */
const VALUE_TEXT: { [K in ValueKey]: (value: Settings[K]) => string } = {
  labelMode: (value) => value.toUpperCase(),
  theme: (value) => messages.theme.options[value],
  overlayOpacity: percent,
  overlayAutoFade: onOff,
  overlayFadedOpacity: (value) => (value === 0 ? messages.settings.fadedHidden : percent(value)),
  overlayBlur: onOff,
  overlayHand: (value) => messages.hand.options[value],
  overlayView: (value) => messages.overlayView.options[value],
  chromaKey: (value) => messages.chromaKey.options[value],
  showLayerTriggers: onOff,
  showCombos: onOff,
  tappingTerm: messages.settings.tappingTermValue,
  toggleShortcut: formatShortcut
}

/** 2つの並びで違うレイヤーの番号。''・null・要素が無いのは、どれも「付けていない」。 */
function changedLayers(
  from: ReadonlyArray<string | number | null> = [],
  to: ReadonlyArray<string | number | null> = []
): number[] {
  const length = Math.max(from.length, to.length)
  return Array.from({ length }, (_, layer) => layer).filter(
    (layer) => (from[layer] ?? '') !== (to[layer] ?? '')
  )
}

/** 含める項目だけを、設定の並びの順に比べる。名前と色はキーボードごとに分ける。 */
export function settingsChanges(current: Settings, next: Settings): SettingsChange[] {
  const local: readonly string[] = LOCAL_SETTINGS_KEYS
  const keys = Object.keys(DEFAULT_SETTINGS).filter(
    (key): key is PortableSettingsKey => !local.includes(key)
  )
  return keys.flatMap((key): SettingsChange[] => {
    if (key === 'layerNames' || key === 'layerColors') {
      const uids = new Set([...Object.keys(current[key]), ...Object.keys(next[key])])
      return [...uids].flatMap((uid) => {
        const layers = changedLayers(current[key][uid], next[key][uid])
        return layers.length > 0 ? [{ key, uid, layers }] : []
      })
    }
    const text = VALUE_TEXT[key] as (value: Settings[ValueKey]) => string
    const from = text(current[key])
    const to = text(next[key])
    return from === to ? [] : [{ key, from, to }]
  })
}

/**
 * ファイルを読み込むと変わるところ。`next`はファイルを開いたときの設定に重ねたものなので、確かめている
 * あいだに設定を変えると、ファイルに無い項目まで違って見える。読み込んでも変わらないものは出さないように、
 * ファイル(`text`。Rustが読めたもの)にある項目とキーボードに絞る。
 */
export function fileChanges(current: Settings, next: Settings, text: string): SettingsChange[] {
  const file = (JSON.parse(text.replace(/^\uFEFF/, '')) as { settings: Record<string, unknown> })
    .settings
  return settingsChanges(current, next).filter((change) =>
    'uid' in change
      ? Object.hasOwn(Object(file[change.key]), change.uid)
      : Object.hasOwn(file, change.key)
  )
}
