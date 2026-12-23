// 自動生成ファイル — 直接編集しないこと。
// 生成元: src/shared/settings.source.json
// 再生成: npm run gen:settings

import type { Bounds, Settings } from './settings'

/** ウィンドウの位置と大きさの既定(論理ピクセル)。 */
export const DEFAULT_BOUNDS: Bounds = { x: 80, y: 80, width: 1180, height: 620 }
/** レイヤー名の長さの上限(文字数)。ツールバーやキーの色帯に収まるように。 */
export const LAYER_NAME_MAX_LENGTH = 12
/** 用意しているレイヤーの色の数(styles.cssの--layer-palette-N)。番号の意味は変えない(保存してあるため)。 */
export const LAYER_COLOR_COUNT = 10

/** 下限より薄くすると、操作パネルごと見えなくなって戻せなくなる。 */
export const OVERLAY_OPACITY_MIN = 0.2
export const OVERLAY_OPACITY_MAX = 1
/** 上限より濃いと薄くした意味が無い。薄くするのは図だけで操作パネルは残るので、下限は0でよい。 */
export const OVERLAY_FADED_OPACITY_MIN = 0
export const OVERLAY_FADED_OPACITY_MAX = 0.8
/** 長押しの判定時間(ms)。範囲はQMKのTAPPING_TERMとしてふつうに使われる幅、既定はQMKの既定値。 */
export const TAPPING_TERM_MIN = 100
export const TAPPING_TERM_MAX = 500

export const DEFAULT_SETTINGS: Settings = {
  mode: 'normal',
  labelMode: 'jis',
  theme: 'dark',
  normalBounds: DEFAULT_BOUNDS,
  overlayBounds: DEFAULT_BOUNDS,
  overlayOpacity: 0.82,
  overlayAutoFade: true,
  overlayFadedOpacity: 0.2,
  overlayBlur: false,
  overlayHand: 'both',
  overlayView: 'keys',
  showLayerTriggers: false,
  showCombos: true,
  tappingTerm: 200,
  toggleShortcut: 'Ctrl+Alt+K',
  keyHeatmap: false,
  chromaKey: 'off',
  // もらった設定のファイルを読み込むだけで、打ったキーが画面に出始めないように、ファイルに含めない。
  keyHistory: false,
  grantedDevices: [],
  layerNames: {},
  layerColors: {}
}

/** 画面から変えてよい項目。ほかはRustが専用の手順で書く。 */
export const RENDERER_SETTINGS_KEYS = [
  'labelMode',
  'theme',
  'overlayOpacity',
  'overlayAutoFade',
  'overlayFadedOpacity',
  'overlayBlur',
  'overlayHand',
  'overlayView',
  'showLayerTriggers',
  'showCombos',
  'tappingTerm',
  'toggleShortcut',
  'keyHeatmap',
  'chromaKey',
  'keyHistory'
] as const satisfies ReadonlyArray<keyof Settings>

/** 設定を書き出すファイルに含めない項目(PCごとに違うものと、打鍵を数えるかどうか)。 */
export const LOCAL_SETTINGS_KEYS = [
  'mode',
  'normalBounds',
  'overlayBounds',
  'keyHeatmap',
  'keyHistory',
  'grantedDevices'
] as const satisfies ReadonlyArray<keyof Settings>
