// 自動生成ファイル — 直接編集しないこと。
// 生成元: src/shared/settings.source.json
// 再生成: npm run gen:settings

use super::{Bounds, ChromaKey, LabelMode, OverlayHand, OverlayView, ThemeMode, WindowMode};

/// ウィンドウの位置と大きさの既定(論理ピクセル)。
pub const DEFAULT_BOUNDS: Bounds = Bounds { x: 80, y: 80, width: 1180, height: 620 };
/// レイヤー名の長さの上限(文字数)。ツールバーやキーの色帯に収まるように。
pub const LAYER_NAME_MAX_LENGTH: usize = 12;
/// 用意しているレイヤーの色の数(styles.cssの--layer-palette-N)。番号の意味は変えない(保存してあるため)。
pub const LAYER_COLOR_COUNT: usize = 10;

pub const DEFAULT_MODE: WindowMode = WindowMode::Normal;
pub const DEFAULT_LABEL_MODE: LabelMode = LabelMode::Jis;
pub const DEFAULT_THEME: ThemeMode = ThemeMode::Dark;
pub const DEFAULT_NORMAL_BOUNDS: Bounds = DEFAULT_BOUNDS;
pub const DEFAULT_OVERLAY_BOUNDS: Bounds = DEFAULT_BOUNDS;
/// 下限より薄くすると、操作パネルごと見えなくなって戻せなくなる。
pub const OVERLAY_OPACITY_MIN: f64 = 0.2;
pub const OVERLAY_OPACITY_MAX: f64 = 1.0;
pub const DEFAULT_OVERLAY_OPACITY: f64 = 0.82;
pub const DEFAULT_OVERLAY_AUTO_FADE: bool = true;
/// 上限より濃いと薄くした意味が無い。薄くするのは図だけで操作パネルは残るので、下限は0でよい。
pub const OVERLAY_FADED_OPACITY_MIN: f64 = 0.0;
pub const OVERLAY_FADED_OPACITY_MAX: f64 = 0.8;
pub const DEFAULT_OVERLAY_FADED_OPACITY: f64 = 0.2;
pub const DEFAULT_OVERLAY_BLUR: bool = false;
pub const DEFAULT_OVERLAY_HAND: OverlayHand = OverlayHand::Both;
pub const DEFAULT_OVERLAY_VIEW: OverlayView = OverlayView::Keys;
pub const DEFAULT_SHOW_LAYER_TRIGGERS: bool = false;
pub const DEFAULT_SHOW_COMBOS: bool = true;
/// 長押しの判定時間(ms)。範囲はQMKのTAPPING_TERMとしてふつうに使われる幅、既定はQMKの既定値。
pub const TAPPING_TERM_MIN: f64 = 100.0;
pub const TAPPING_TERM_MAX: f64 = 500.0;
pub const DEFAULT_TAPPING_TERM: i64 = 200;
pub const DEFAULT_TOGGLE_SHORTCUT: &str = "Ctrl+Alt+K";
pub const DEFAULT_KEY_HEATMAP: bool = false;
pub const DEFAULT_CHROMA_KEY: ChromaKey = ChromaKey::Off;
/// もらった設定のファイルを読み込むだけで、打ったキーが画面に出始めないように、ファイルに含めない。
pub const DEFAULT_KEY_HISTORY: bool = false;

/// 画面から変えてよい項目。ほかは専用の手順で書く。
pub const RENDERER_SETTINGS_KEYS: [&str; 15] = [
    "labelMode",
    "theme",
    "overlayOpacity",
    "overlayAutoFade",
    "overlayFadedOpacity",
    "overlayBlur",
    "overlayHand",
    "overlayView",
    "showLayerTriggers",
    "showCombos",
    "tappingTerm",
    "toggleShortcut",
    "keyHeatmap",
    "chromaKey",
    "keyHistory",
];

/// 設定を書き出すファイルに含めない項目。
pub const LOCAL_SETTINGS_KEYS: [&str; 6] = [
    "mode",
    "normalBounds",
    "overlayBounds",
    "keyHeatmap",
    "keyHistory",
    "grantedDevices",
];

/// 既定値の全体。Settings::default()と同じことをテストで確かめる。
#[cfg(test)]
pub const DEFAULTS_JSON: &str = r#"{
  "mode": "normal",
  "labelMode": "jis",
  "theme": "dark",
  "normalBounds": { "x": 80, "y": 80, "width": 1180, "height": 620 },
  "overlayBounds": { "x": 80, "y": 80, "width": 1180, "height": 620 },
  "overlayOpacity": 0.82,
  "overlayAutoFade": true,
  "overlayFadedOpacity": 0.2,
  "overlayBlur": false,
  "overlayHand": "both",
  "overlayView": "keys",
  "showLayerTriggers": false,
  "showCombos": true,
  "tappingTerm": 200,
  "toggleShortcut": "Ctrl+Alt+K",
  "keyHeatmap": false,
  "chromaKey": "off",
  "keyHistory": false,
  "grantedDevices": [],
  "layerNames": {},
  "layerColors": {}
}"#;
