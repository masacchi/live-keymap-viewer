/**
 * 設定の型。**範囲・既定値・画面から変えてよい項目・ファイルに含めない項目はsettings.source.jsonに書き**、`npm run gen:settings`で
 * settings.generated.tsとRustのsettings.generated.rsを作る(両方で同じ値を使うため)。
 *
 * 検証と保存はRustの側(src-tauri/src/settings.rs)。画面はRustが確認して返した値をそのまま使う。
 * 設定を足す手順はdocs/DEVELOPMENT.md「設定の項目を足す」。
 */

import {
  DEFAULT_SETTINGS,
  type LOCAL_SETTINGS_KEYS,
  type RENDERER_SETTINGS_KEYS
} from './settings.generated'

// 項目を足してもここを触らずに済むように、まとめて出す
export * from './settings.generated'

export type WindowMode = 'normal' | 'overlay'
export type LabelMode = 'jis' | 'us'
/** 通常ウィンドウの配色。オーバーレイはいつもダーク(後ろのぼかしの色味をそろえるため)。 */
export type ThemeMode = 'system' | 'dark' | 'light'
/** 選ぶ順。 */
export const THEME_MODES = ['system', 'dark', 'light'] as const satisfies ReadonlyArray<ThemeMode>
/**
 * オーバーレイで出す手。左右に分かれたキーボードで、片側だけを出す(layout/oneHand.ts)。
 * 通常ウィンドウはいつも両手。分かれていないキーボードでは効かない。
 */
export type OverlayHand = 'both' | 'left' | 'right'
/** 選ぶ順(操作パネルと設定パネルのボタンの並び)。 */
export const OVERLAY_HANDS = ['both', 'left', 'right'] as const satisfies ReadonlyArray<OverlayHand>

/** オーバーレイの見せ方。layerは図を出さず、レイヤーが変わったときに名前だけを短く出す。 */
export type OverlayView = 'keys' | 'layer'
/** 選ぶ順。 */
export const OVERLAY_VIEWS = ['keys', 'layer'] as const satisfies ReadonlyArray<OverlayView>

/** 通常ウィンドウの図の背景を、配信で抜くための単色にするか(lib/chromaKey.ts)。 */
export type ChromaKey = 'off' | 'green' | 'magenta'
/** 選ぶ順。 */
export const CHROMA_KEYS = ['off', 'green', 'magenta'] as const satisfies ReadonlyArray<ChromaKey>

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface GrantedDevice {
  vendorId: number
  productId: number
  /** デバイス名。人が見て分かるように持っておく。 */
  name?: string
}

export interface Settings {
  mode: WindowMode
  labelMode: LabelMode
  /** 通常ウィンドウの配色(`system`はOSに合わせる)。 */
  theme: ThemeMode
  normalBounds: Bounds
  overlayBounds: Bounds
  /** オーバーレイの不透明度(OVERLAY_OPACITY_MIN〜OVERLAY_OPACITY_MAX)。 */
  overlayOpacity: number
  /** オーバーレイで、ベースレイヤーのあいだは図を薄くするか(ふだんの入力の邪魔にならないように)。 */
  overlayAutoFade: boolean
  /**
   * 薄くしたときに残す濃さ(OVERLAY_FADED_OPACITY_MIN〜OVERLAY_FADED_OPACITY_MAX)。
   * 全体の濃さ(overlayOpacity)に掛かる。
   */
  overlayFadedOpacity: number
  /**
   * オーバーレイの後ろの画面をすりガラスのようにぼかすか(Windows 11のアクリル)。
   * ぼかしの強さはOSが決めるので、オン/オフだけ。薄くしているあいだは外す。
   */
  overlayBlur: boolean
  /**
   * オーバーレイで、左右に分かれたキーボードの片側だけを出すか。選んだ側の幅に合わせてウィンドウの幅を変え、
   * キーの大きさは保つ。押下を読めていないあいだ(アンロック中など)は両手で出す。
   */
  overlayHand: OverlayHand
  /** オーバーレイの見せ方(図 / レイヤー名だけ。lib/overlayView.ts)。 */
  overlayView: OverlayView
  /**
   * ツールバーのレイヤー一覧で、番号の横に行き方(「BS長押し」など)を出すか。
   * 既定では出さない ― 常に並べるとツールバーが詰まり、狭いウィンドウでは横に流れてしまう。
   * 出さなくても、チップにポインタを乗せればツールチップで分かる。
   */
  showLayerTriggers: boolean
  /** 成立したとみなしたコンボの結果を、構成キーの中に出すか(推測なので、オフにできる)。 */
  showCombos: boolean
  /**
   * 長押しと見なすまでの時間(ms)。LTのレイヤーが出るのを表示するのに使う(アプリの推定)。
   * キーボードのファームの設定(tapping term / hold timeout)と合わせる。ずれると、表示だけ
   * 早く / 遅くレイヤーが切り替わる。Tap Danceはキーボードに設定された時間を使う。
   */
  tappingTerm: number
  /**
   * 通常ウィンドウとオーバーレイを切り替えるショートカット(`Ctrl+Alt+K`の形)。
   * Ctrl・Alt・Winのどれかを含むものだけ(ふだんの入力を奪わないように)。検証はRustのsettings.rs。
   */
  toggleShortcut: string
  /**
   * 打鍵のヒートマップのために、キーごとに押した回数を数えるか(既定はオフ)。数えるのは回数だけで、
   * 打った順番は残さない。数はlocalStorageに持つ(lib/heatmap.ts)。
   */
  keyHeatmap: boolean
  /** 通常ウィンドウの図のまわりを塗る、配信で抜くための色。オーバーレイには効かない。 */
  chromaKey: ChromaKey
  /**
   * 通常ウィンドウの図の下に、直前に押したキーを数個だけ出すか(既定はオフ。lib/keyHistory.ts)。
   * オンにしても止まった状態で始まり、保存するのはこのオン/オフだけ。
   */
  keyHistory: boolean
  /** 一度許可したHIDデバイス。次回から自動で接続する。 */
  grantedDevices: GrantedDevice[]
  /**
   * レイヤーの名前。キーボードのUIDごとに、レイヤー番号の順に並べる(''は名前なし)。
   * Vialにはレイヤー名が無いので、アプリ側で持つ。
   */
  layerNames: Record<string, string[]>
  /** レイヤーの色。UID → 色の番号の並び(添字がレイヤー番号、nullは既定の色)。 */
  layerColors: Record<string, Array<number | null>>
}

export type RendererSettingsKey = (typeof RENDERER_SETTINGS_KEYS)[number]
export type SettingsPatch = Partial<Pick<Settings, RendererSettingsKey>>
/** 設定を書き出すファイルに含める項目。 */
export type PortableSettingsKey = Exclude<keyof Settings, (typeof LOCAL_SETTINGS_KEYS)[number]>
/** オーバーレイの見え方の設定(操作パネルと設定パネルの両方で変える)。 */
export type OverlaySettings = Pick<
  Settings,
  'overlayOpacity' | 'overlayAutoFade' | 'overlayFadedOpacity' | 'overlayBlur'
>

/** 切り替えのショートカットの既定(「既定に戻す」で使う)。 */
export const DEFAULT_TOGGLE_SHORTCUT = DEFAULT_SETTINGS.toggleShortcut
