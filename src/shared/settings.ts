/**
 * 設定の型・既定値・範囲。画面が表示とスライダーの範囲を決めるのに使う。
 *
 * **検証と保存はRustの側**(src-tauri/src/settings.rs)。範囲や既定値はそちらにも同じものが
 * あるので、**変えるときは両方を直す。**画面はRustが確認して返した値をそのまま使う。
 */

export type WindowMode = 'normal' | 'overlay'
export type LabelMode = 'jis' | 'us'
/**
 * オーバーレイで出す手。左右に分かれたキーボードで、片側だけを出す(layout/oneHand.ts)。
 * 通常ウィンドウはいつも両手。分かれていないキーボードでは効かない。
 */
export type OverlayHand = 'both' | 'left' | 'right'
/** 選ぶ順(操作パネルと設定パネルのボタンの並び)。 */
export const OVERLAY_HANDS = ['both', 'left', 'right'] as const satisfies ReadonlyArray<OverlayHand>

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
  normalBounds: Bounds
  overlayBounds: Bounds
  /** オーバーレイの不透明度(OVERLAY_OPACITY_MIN〜1)。 */
  overlayOpacity: number
  /** オーバーレイで、ベースレイヤーのあいだは図を薄くするか(ふだんの入力の邪魔にならないように)。 */
  overlayAutoFade: boolean
  /** 薄くしたときに残す濃さ(0〜OVERLAY_FADED_OPACITY_MAX)。全体の濃さ(overlayOpacity)に掛かる。 */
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
  /**
   * ツールバーのレイヤー一覧で、番号の横に行き方(「BS長押し」など)を出すか。
   * 既定では出さない ― 常に並べるとツールバーが詰まり、狭いウィンドウでは横に流れてしまう。
   * 出さなくても、チップにポインタを乗せればツールチップで分かる。
   */
  showLayerTriggers: boolean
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
  /** 一度許可したHIDデバイス。次回から自動で接続する。 */
  grantedDevices: GrantedDevice[]
  /**
   * レイヤーの名前。キーボードのUIDごとに、レイヤー番号の順に並べる(''は名前なし)。
   * Vialにはレイヤー名が無いので、アプリ側で持つ。
   */
  layerNames: Record<string, string[]>
}

/**
 * 画面から変えてよい項目。設定パネルやオーバーレイの操作パネルから変えるもの。
 * ウィンドウの位置・モード・許可したデバイス・レイヤー名はRustが(専用の手順で)書く。
 * Rustの側(settings.rsのRENDERER_SETTINGS_KEYS)も同じ一覧で絞る。
 *
 * 設定を1つ足すときは、Settings・既定値とこの一覧、それにsettings.rsの型・検証・一覧を触る。
 */
export const RENDERER_SETTINGS_KEYS = [
  'labelMode',
  'tappingTerm',
  'toggleShortcut',
  'keyHeatmap',
  'overlayOpacity',
  'overlayAutoFade',
  'overlayFadedOpacity',
  'overlayBlur',
  'overlayHand',
  'showLayerTriggers'
] as const satisfies ReadonlyArray<keyof Settings>

export type RendererSettingsKey = (typeof RENDERER_SETTINGS_KEYS)[number]
export type SettingsPatch = Partial<Pick<Settings, RendererSettingsKey>>
/** オーバーレイの見え方の設定(操作パネルと設定パネルの両方で変える)。 */
export type OverlaySettings = Pick<
  Settings,
  'overlayOpacity' | 'overlayAutoFade' | 'overlayFadedOpacity' | 'overlayBlur'
>

/** これより薄くすると、操作パネルごと見えなくなって戻せなくなる。 */
export const OVERLAY_OPACITY_MIN = 0.2
/**
 * 薄くしたときの濃さの上限。これより濃いと薄くした意味が無い。下限は0(見えなくなる)でよい。
 * 薄くするのは図だけで、操作パネルは残るので戻せる。
 */
export const OVERLAY_FADED_OPACITY_MAX = 0.8
/** 長押しの判定時間の範囲(ms)。QMKのTAPPING_TERMとしてふつうに使われる幅。 */
export const TAPPING_TERM_MIN = 100
export const TAPPING_TERM_MAX = 500
/** レイヤー名の長さの上限(文字数)。ツールバーやキーの色帯に収まるように。 */
export const LAYER_NAME_MAX_LENGTH = 12
/** 切り替えのショートカットの既定(settings.rsのDEFAULT_TOGGLE_SHORTCUTと同じ)。 */
export const DEFAULT_TOGGLE_SHORTCUT = 'Ctrl+Alt+K'

export const DEFAULT_BOUNDS: Bounds = { x: 80, y: 80, width: 1180, height: 620 }

export const DEFAULT_SETTINGS: Settings = {
  mode: 'normal',
  labelMode: 'jis',
  normalBounds: DEFAULT_BOUNDS,
  overlayBounds: DEFAULT_BOUNDS,
  overlayOpacity: 0.82,
  overlayAutoFade: true,
  overlayFadedOpacity: 0.2,
  overlayBlur: false,
  overlayHand: 'both',
  showLayerTriggers: false,
  // QMKのTAPPING_TERMの既定値(engine/layerState.tsのDEFAULT_TAPPING_TERMと同じ)
  tappingTerm: 200,
  toggleShortcut: DEFAULT_TOGGLE_SHORTCUT,
  keyHeatmap: false,
  grantedDevices: [],
  layerNames: {}
}
