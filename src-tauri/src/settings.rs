//! 設定の検証と、settings.jsonの読み書き。
//!
//! 設定ファイルは人が手で直すこともあるし、古い版のアプリが書いたものが残っていることもある。
//! 読み込んだ値は信用せず、項目ごとに検証し、不正な項目だけ既定値に戻す。
//!
//! 範囲と既定値はsrc/shared/settings.source.jsonから作る(画面もそれで表示とスライダーの範囲を
//! 決めるので、同じ値を使う)。検証そのものはこちらだけが行う。
//!
//! **ディスクへの書き込みはまとめる。**設定はスライダーからも来るので、つまみを1回動かすだけで
//! 十数回届く。値はその場でメモリに反映し、ファイルにはFLUSH_DELAYごとにまとめて書く。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri_plugin_global_shortcut::{Modifiers, Shortcut};

use crate::logfile;

/// 範囲・既定値・画面から変えてよい項目(src/shared/settings.source.jsonから作る)。
#[rustfmt::skip]
#[path = "settings.generated.rs"]
mod generated;
pub use generated::LOCAL_SETTINGS_KEYS;
use generated::*;

pub const MIN_WINDOW_WIDTH: f64 = 420.0;
pub const MIN_WINDOW_HEIGHT: f64 = 240.0;
/// 名前を持てるレイヤーの数。Vialの上限(32)に合わせる。
pub const MAX_LAYERS: usize = 32;
/// ディスクへの書き込みをまとめる間隔。
const FLUSH_DELAY: Duration = Duration::from_millis(400);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowMode {
    Normal,
    Overlay,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelMode {
    Jis,
    Us,
}

/// 通常ウィンドウの配色(src/shared/settings.tsのThemeMode)。オーバーレイは設定によらずダーク。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    System,
    Dark,
    Light,
}

/// ウィンドウの位置と大きさ(論理ピクセル)。
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// オーバーレイで出す手(画面から変える。src/shared/settings.tsのOverlayHand)。
/// 左右に分かれたキーボードのときだけ効く。片手にするかは画面が決め、幅はOverlayCropで届く。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OverlayHand {
    Both,
    Left,
    Right,
}

/// オーバーレイの見せ方(画面から変える。src/shared/settings.tsのOverlayView)。
/// ウィンドウの大きさは変えず、描くものは画面が決める。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OverlayView {
    Keys,
    Layer,
}

/// 通常ウィンドウの図の背景を、配信で抜くための単色にするか(src/shared/settings.tsのChromaKey)。
/// 塗るのは画面。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChromaKey {
    Off,
    Green,
    Magenta,
}

/// オーバーレイの図を片手に切り取ったときの、ウィンドウの幅の決め方(画面から送られる。
/// src/shared/ipc.tsのOverlayCrop)。ウィンドウの幅のうち図の部分だけをratio倍にすると、
/// SVGの倍率が変わらず、キーの大きさが保たれる。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct OverlayCrop {
    /// 図の幅のうち、出している側の割合(0より大きく1以下)。両手なら1。
    pub ratio: f64,
    /// 図の左右にある、幅の変わらない部分(余白と枠。論理px)。
    pub chrome: f64,
}

/// 片手に切り取ったときに動かさない端。両手のときのウィンドウが作業領域の左右どちらに近いかで決める
/// (nearer_edge)。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CropAnchor {
    Left,
    Right,
}

/// 片手の図の割合の下限。これより小さい値は丸める。
const CROP_RATIO_MIN: f64 = 0.1;
/// 図のまわりの、幅の変わらない部分の上限(論理px)。
const CROP_CHROME_MAX: f64 = 200.0;

impl OverlayCrop {
    /// 切り取らない(両手)。ウィンドウを作り直したときもこれから始める。
    pub const NONE: OverlayCrop = OverlayCrop { ratio: 1.0, chrome: 0.0 };

    /// 画面から来た値を使える範囲にする。1以上(切り取らない)と、数でない・0以下の値はNONE
    /// (壊れた値で縮めない)。小さすぎる比と範囲外の余白は丸める。
    pub fn sanitized(self) -> OverlayCrop {
        if !self.ratio.is_finite()
            || !self.chrome.is_finite()
            || self.ratio <= 0.0
            || self.ratio >= 1.0
        {
            return OverlayCrop::NONE;
        }
        OverlayCrop {
            ratio: self.ratio.max(CROP_RATIO_MIN),
            chrome: self.chrome.clamp(0.0, CROP_CHROME_MAX),
        }
    }
}

/// 両手で出すときのウィンドウ(base)を、片手に切り取ったときのウィンドウにする。
/// 幅は図の部分(base.width - chrome)だけをratio倍にし、動かさない端はanchor。高さと縦の位置は変えない。
pub fn crop_bounds(base: Bounds, crop: OverlayCrop, anchor: CropAnchor) -> Bounds {
    if crop == OverlayCrop::NONE {
        return base;
    }
    let chrome = crop.chrome.min(f64::from(base.width));
    let width = (chrome + (f64::from(base.width) - chrome) * crop.ratio).round() as i32;
    let x = match anchor {
        CropAnchor::Left => base.x,
        CropAnchor::Right => base.x + base.width - width,
    };
    Bounds { x, width, ..base }
}

/// crop_boundsの逆。切り取ったいまのウィンドウから、両手で出すときのウィンドウを出す。
/// overlayBoundsにはこちらを保存する(次に開くとき・通常ウィンドウへ引き継ぐときは両手の幅で出すため)。
pub fn uncrop_bounds(actual: Bounds, crop: OverlayCrop, anchor: CropAnchor) -> Bounds {
    if crop == OverlayCrop::NONE {
        return actual;
    }
    let chrome = crop.chrome.min(f64::from(actual.width));
    let width = (chrome + (f64::from(actual.width) - chrome) / crop.ratio).round() as i32;
    let x = match anchor {
        CropAnchor::Left => actual.x,
        CropAnchor::Right => actual.x + actual.width - width,
    };
    Bounds { x, width, ..actual }
}

/// 片手に切り取っているときの、ウィンドウの幅の下限。両手のときの下限(MIN_WINDOW_WIDTH)を切り取った幅。
/// 420pxのままだと、片手でウィンドウが広がってキーが大きくなる。切り取った幅にしておけば、
/// 両手に戻したときに420pxを割ることも無い。
pub fn cropped_min_width(crop: OverlayCrop) -> f64 {
    let base =
        Bounds { x: 0, y: 0, width: MIN_WINDOW_WIDTH as i32, height: MIN_WINDOW_HEIGHT as i32 };
    f64::from(crop_bounds(base, crop, CropAnchor::Left).width)
}

/// ウィンドウの真ん中がある作業領域。どれにも無ければ主画面(先頭)。作業領域が無ければNone。
pub fn work_area_of(bounds: Bounds, work_areas: &[Bounds]) -> Option<Bounds> {
    let (cx, cy) = (bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    work_areas
        .iter()
        .find(|a| cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height)
        .or(work_areas.first())
        .copied()
}

/// 作業領域の左右どちらの端に近いか(同じなら左)。片手に切り取るときは近い方の端を動かさない。
/// オーバーレイは画面の隅に寄せて使うことが多く、出す側の端を固定すると隅から離れてしまうため。
pub fn nearer_edge(bounds: Bounds, area: Bounds) -> CropAnchor {
    let left = bounds.x - area.x;
    let right = (area.x + area.width) - (bounds.x + bounds.width);
    if right < left { CropAnchor::Right } else { CropAnchor::Left }
}

/// 作業領域から横にはみ出していれば、はみ出さないところまでずらす。幅と縦は変えない。
/// 作業領域より広ければ左端をそろえる(snap_boundsと同じ)。
pub fn fit_horizontally(bounds: Bounds, area: Bounds) -> Bounds {
    let max_x = area.x + area.width - bounds.width;
    let x = if max_x < area.x { area.x } else { bounds.x.clamp(area.x, max_x) };
    Bounds { x, ..bounds }
}

/// 切り取り方を変えたときの、新しいウィンドウの位置と大きさと、動かさない端。
///
/// いまのウィンドウ(`old`で切り取った状態)から両手のときのものを出し、`next`で切り直す。
/// 片手の幅から掛け直すと、左手 → 右手のように続けて変えたときに狭くなっていくので、いつも両手から出す。
/// 動かさない端は両手のときの位置から決め直し、はみ出せばいまの作業領域の中へ横にずらす。
pub fn recrop_bounds(
    actual: Bounds,
    old: (OverlayCrop, CropAnchor),
    next: OverlayCrop,
    work_areas: &[Bounds],
) -> (Bounds, CropAnchor) {
    let base = uncrop_bounds(actual, old.0, old.1);
    let area = work_area_of(actual, work_areas);
    let anchor = area.map_or(CropAnchor::Left, |area| nearer_edge(base, area));
    let target = crop_bounds(base, next, anchor);
    (area.map_or(target, |area| fit_horizontally(target, area)), anchor)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantedDevice {
    pub vendor_id: i64,
    pub product_id: i64,
    /// デバイス名。人が見て分かるように持っておく。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub mode: WindowMode,
    pub label_mode: LabelMode,
    pub theme: ThemeMode,
    pub normal_bounds: Bounds,
    pub overlay_bounds: Bounds,
    pub overlay_opacity: f64,
    pub overlay_auto_fade: bool,
    pub overlay_faded_opacity: f64,
    pub overlay_blur: bool,
    /// オーバーレイで出す手(左右に分かれたキーボードのときだけ効く。src/shared/settings.tsのOverlayHand)。
    pub overlay_hand: OverlayHand,
    /// オーバーレイの見せ方(図 / レイヤー名だけ。src/shared/settings.tsのOverlayView)。
    pub overlay_view: OverlayView,
    pub show_layer_triggers: bool,
    /// 成立したとみなしたコンボの結果を、構成キーの中に出すか。
    pub show_combos: bool,
    pub tapping_term: i64,
    /// 通常ウィンドウとオーバーレイを切り替えるショートカット(`Ctrl+Alt+K`の形。shortcut.rs)。
    pub toggle_shortcut: String,
    /// 打鍵のヒートマップのために、キーごとに押した回数を数えるか(既定はオフ。数は画面が持つ)。
    pub key_heatmap: bool,
    /// 通常ウィンドウの図のまわりを塗る色(src/shared/settings.tsのChromaKey)。
    pub chroma_key: ChromaKey,
    /// 通常ウィンドウに、直前に押したキーを出すか(src/shared/settings.tsのkeyHistory)。
    /// 持つのはオン/オフだけで、押したキーは画面も保存しない。
    pub key_history: bool,
    pub granted_devices: Vec<GrantedDevice>,
    pub layer_names: BTreeMap<String, Vec<String>>,
    /// レイヤーの色の番号(UIDごとに、レイヤー番号の順。Noneは既定の色)。
    pub layer_colors: BTreeMap<String, Vec<Option<u8>>>,
}

impl Default for Settings {
    fn default() -> Self {
        sanitize(&Value::Null)
    }
}

fn number(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn clamp_opacity(value: Option<&Value>) -> f64 {
    number(value)
        .map_or(DEFAULT_OVERLAY_OPACITY, |n| n.clamp(OVERLAY_OPACITY_MIN, OVERLAY_OPACITY_MAX))
}

fn clamp_faded_opacity(value: Option<&Value>) -> f64 {
    number(value).map_or(DEFAULT_OVERLAY_FADED_OPACITY, |n| {
        n.clamp(OVERLAY_FADED_OPACITY_MIN, OVERLAY_FADED_OPACITY_MAX)
    })
}

fn clamp_tapping_term(value: Option<&Value>) -> i64 {
    number(value).map_or(DEFAULT_TAPPING_TERM, |n| {
        n.clamp(TAPPING_TERM_MIN, TAPPING_TERM_MAX).round() as i64
    })
}

/// 真偽値でなければ既定値。
fn flag(value: Option<&Value>, default: bool) -> bool {
    value.and_then(Value::as_bool).unwrap_or(default)
}

/// ショートカットとして使えるなら、そのまま返す。使えなければ既定。
///
/// Ctrl・Alt・Winのどれかを含むものだけを受け付ける。Shiftと文字だけ、キー1つだけを登録すると、
/// ふだんの入力(大文字など)をアプリが奪ってしまうため。
fn sanitize_shortcut(value: Option<&Value>) -> String {
    let usable = |text: &str| {
        Shortcut::from_str(text).is_ok_and(|shortcut| {
            shortcut.mods.intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER)
        })
    };
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| usable(text))
        .map_or_else(|| DEFAULT_TOGGLE_SHORTCUT.to_owned(), str::to_owned)
}

/// 4つとも数値ならBoundsにする(幅と高さは最小サイズまで広げる)。数値でなければNone。
fn sanitize_bounds(value: Option<&Value>) -> Option<Bounds> {
    let object = value?.as_object()?;
    let x = number(object.get("x"))?;
    let y = number(object.get("y"))?;
    let width = number(object.get("width"))?;
    let height = number(object.get("height"))?;
    Some(Bounds {
        x: x.round() as i32,
        y: y.round() as i32,
        width: width.round().max(MIN_WINDOW_WIDTH) as i32,
        height: height.round().max(MIN_WINDOW_HEIGHT) as i32,
    })
}

fn sanitize_devices(value: Option<&Value>) -> Vec<GrantedDevice> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let object = item.as_object()?;
            Some(GrantedDevice {
                vendor_id: object.get("vendorId")?.as_i64()?,
                product_id: object.get("productId")?.as_i64()?,
                name: object.get("name").and_then(Value::as_str).map(str::to_owned),
            })
        })
        .collect()
}

/// キーボードのUID(64ビットの10進数)か。layerNamesとlayerColorsのキーにはこれしか使わない。
pub fn is_keyboard_uid(value: &str) -> bool {
    (1..=20).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit())
}

/// 名前を1つ整える。前後の空白を落とし、長すぎれば切る(文字の途中では切らない)。
fn sanitize_layer_name(value: &Value) -> String {
    value
        .as_str()
        .map(|name| name.trim().chars().take(LAYER_NAME_MAX_LENGTH).collect())
        .unwrap_or_default()
}

/// キーボード1台ぶんの名前の並びを整える。末尾の名前なしは落とす。何も残らなければNone。
fn sanitize_name_list(value: &Value) -> Option<Vec<String>> {
    let mut names: Vec<String> =
        value.as_array()?.iter().take(MAX_LAYERS).map(sanitize_layer_name).collect();
    while names.last().is_some_and(String::is_empty) {
        names.pop();
    }
    (!names.is_empty()).then_some(names)
}

/// 色の番号を1つ整える。用意していない番号は「選んでいない」にする。
/// 画面で選べる色より広く受け付ける(ほかの番号も既定で出ている色なので、手で書いて使える)。
fn sanitize_layer_color(value: &Value) -> Option<u8> {
    let color = value.as_u64().filter(|&color| color < LAYER_COLOR_COUNT as u64)?;
    u8::try_from(color).ok()
}

/// キーボード1台ぶんの色の並びを整える。末尾の「選んでいない」は落とす。何も残らなければNone。
fn sanitize_color_list(value: &Value) -> Option<Vec<Option<u8>>> {
    let mut colors: Vec<Option<u8>> =
        value.as_array()?.iter().take(MAX_LAYERS).map(sanitize_layer_color).collect();
    while colors.last().is_some_and(Option::is_none) {
        colors.pop();
    }
    (!colors.is_empty()).then_some(colors)
}

/// UIDごとの表を整える。レイヤー名と色で共用する。
fn sanitize_per_keyboard<T>(
    value: Option<&Value>,
    list: fn(&Value) -> Option<Vec<T>>,
) -> BTreeMap<String, Vec<T>> {
    let Some(object) = value.and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    object
        .iter()
        .filter(|(uid, _)| is_keyboard_uid(uid))
        .filter_map(|(uid, value)| Some((uid.clone(), list(value)?)))
        .collect()
}

/// 何が入っていても、使えるSettingsにして返す。
pub fn sanitize(raw: &Value) -> Settings {
    let empty = Map::new();
    let value = raw.as_object().unwrap_or(&empty);
    Settings {
        mode: match value.get("mode").and_then(Value::as_str) {
            Some("normal") => WindowMode::Normal,
            Some("overlay") => WindowMode::Overlay,
            _ => DEFAULT_MODE,
        },
        label_mode: match value.get("labelMode").and_then(Value::as_str) {
            Some("jis") => LabelMode::Jis,
            Some("us") => LabelMode::Us,
            _ => DEFAULT_LABEL_MODE,
        },
        theme: match value.get("theme").and_then(Value::as_str) {
            Some("system") => ThemeMode::System,
            Some("dark") => ThemeMode::Dark,
            Some("light") => ThemeMode::Light,
            _ => DEFAULT_THEME,
        },
        normal_bounds: sanitize_bounds(value.get("normalBounds")).unwrap_or(DEFAULT_NORMAL_BOUNDS),
        overlay_bounds: sanitize_bounds(value.get("overlayBounds"))
            .unwrap_or(DEFAULT_OVERLAY_BOUNDS),
        overlay_opacity: clamp_opacity(value.get("overlayOpacity")),
        overlay_auto_fade: flag(value.get("overlayAutoFade"), DEFAULT_OVERLAY_AUTO_FADE),
        overlay_faded_opacity: clamp_faded_opacity(value.get("overlayFadedOpacity")),
        overlay_blur: flag(value.get("overlayBlur"), DEFAULT_OVERLAY_BLUR),
        overlay_hand: match value.get("overlayHand").and_then(Value::as_str) {
            Some("both") => OverlayHand::Both,
            Some("left") => OverlayHand::Left,
            Some("right") => OverlayHand::Right,
            _ => DEFAULT_OVERLAY_HAND,
        },
        overlay_view: match value.get("overlayView").and_then(Value::as_str) {
            Some("keys") => OverlayView::Keys,
            Some("layer") => OverlayView::Layer,
            _ => DEFAULT_OVERLAY_VIEW,
        },
        show_layer_triggers: flag(value.get("showLayerTriggers"), DEFAULT_SHOW_LAYER_TRIGGERS),
        show_combos: flag(value.get("showCombos"), DEFAULT_SHOW_COMBOS),
        tapping_term: clamp_tapping_term(value.get("tappingTerm")),
        toggle_shortcut: sanitize_shortcut(value.get("toggleShortcut")),
        key_heatmap: flag(value.get("keyHeatmap"), DEFAULT_KEY_HEATMAP),
        chroma_key: match value.get("chromaKey").and_then(Value::as_str) {
            Some("off") => ChromaKey::Off,
            Some("green") => ChromaKey::Green,
            Some("magenta") => ChromaKey::Magenta,
            _ => DEFAULT_CHROMA_KEY,
        },
        key_history: flag(value.get("keyHistory"), DEFAULT_KEY_HISTORY),
        granted_devices: sanitize_devices(value.get("grantedDevices")),
        layer_names: sanitize_per_keyboard(value.get("layerNames"), sanitize_name_list),
        layer_colors: sanitize_per_keyboard(value.get("layerColors"), sanitize_color_list),
    }
}

/// 画面から来た変更を、変えてよい項目だけに絞る。値そのものの検証は、保存するときの
/// sanitizeに任せる(手で直したファイルと同じ扱い)。
pub fn pick_renderer_patch(value: &Value) -> Map<String, Value> {
    let Some(object) = value.as_object() else {
        return Map::new();
    };
    RENDERER_SETTINGS_KEYS
        .iter()
        .filter_map(|key| Some((key.to_string(), object.get(*key)?.clone())))
        .collect()
}

/// 1つのレイヤーの名前を変えたlayerNamesを返す(元は変えない)。空にすると名前を消す。
pub fn with_layer_name(
    all: &BTreeMap<String, Vec<String>>,
    uid: &str,
    layer: usize,
    name: &str,
) -> BTreeMap<String, Vec<String>> {
    let mut list = all.get(uid).cloned().unwrap_or_default();
    if list.len() <= layer {
        list.resize(layer + 1, String::new());
    }
    list[layer] = name.to_owned();
    let mut next = all.clone();
    match sanitize_name_list(&json!(list)) {
        Some(cleaned) => next.insert(uid.to_owned(), cleaned),
        None => next.remove(uid),
    };
    next
}

/// 1つのレイヤーの色を変えたlayerColorsを返す(元は変えない)。Noneで既定に戻す。
pub fn with_layer_color(
    all: &BTreeMap<String, Vec<Option<u8>>>,
    uid: &str,
    layer: usize,
    color: Option<i64>,
) -> BTreeMap<String, Vec<Option<u8>>> {
    let mut list = all.get(uid).cloned().unwrap_or_default();
    if list.len() <= layer {
        list.resize(layer + 1, None);
    }
    list[layer] = color.and_then(|color| u8::try_from(color).ok());
    let mut next = all.clone();
    match sanitize_color_list(&json!(list)) {
        Some(cleaned) => next.insert(uid.to_owned(), cleaned),
        None => next.remove(uid),
    };
    next
}

/// ウィンドウがどの画面にも十分に見えていなければ、主画面の中央に移す。
///
/// モニターを外したあとに起動すると、保存した位置が画面の外になることがある。
/// オーバーレイはクリックが透過するので、そうなると設定ファイルを手で直すしか
/// なくなる。タイトルバー相当(上端40pxほど)が見えていれば良しとする。
/// `work_areas`の先頭が主画面。
pub fn ensure_on_screen(bounds: Bounds, work_areas: &[Bounds]) -> Bounds {
    const GRIP: i32 = 40;
    let visible = work_areas.iter().any(|area| {
        let left = bounds.x.max(area.x);
        let right = (bounds.x + bounds.width).min(area.x + area.width);
        let top = bounds.y.max(area.y);
        let bottom = (bounds.y + GRIP).min(area.y + area.height);
        right - left >= GRIP && bottom - top >= GRIP / 2
    });
    let Some(primary) = work_areas.first().filter(|_| !visible) else {
        return bounds;
    };
    let width = bounds.width.min(primary.width);
    let height = bounds.height.min(primary.height);
    Bounds {
        x: primary.x + (primary.width - width) / 2,
        y: primary.y + (primary.height - height) / 2,
        width,
        height,
    }
}

/// オーバーレイを寄せる先(画面から送られる。src/shared/ipc.tsのSnapTarget)。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum SnapTarget {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
    /// 次のモニターへ。いまのモニターの中での位置の割合を保つ(右下にあれば、次でも右下)
    NextMonitor,
}

/// 画面の端から離す幅(論理px)。ぴったり付けると、タスクバーやほかのウィンドウの縁と紛れる。
const SNAP_MARGIN: i32 = 12;

/// オーバーレイを寄せた先の位置と大きさ。`work_areas`の先頭が主画面(ensure_on_screenと同じ)。
///
/// いまいるモニターは、ウィンドウの真ん中が入っている作業領域(無ければ主画面)。大きさは、
/// 寄せた先の作業領域に収まらなければ縮める。
pub fn snap_bounds(bounds: Bounds, target: SnapTarget, work_areas: &[Bounds]) -> Bounds {
    let (cx, cy) = (bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    let Some(index) = work_areas
        .iter()
        .position(|a| cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height)
        .or((!work_areas.is_empty()).then_some(0))
    else {
        return bounds;
    };
    let current = work_areas[index];
    let area = match target {
        SnapTarget::NextMonitor => work_areas[(index + 1) % work_areas.len()],
        _ => current,
    };
    let width = bounds.width.min(area.width);
    let height = bounds.height.min(area.height);
    let (left, right) = (area.x + SNAP_MARGIN, area.x + area.width - width - SNAP_MARGIN);
    let (top, bottom) = (area.y + SNAP_MARGIN, area.y + area.height - height - SNAP_MARGIN);
    let (x, y) = match target {
        SnapTarget::TopLeft => (left, top),
        SnapTarget::TopRight => (right, top),
        SnapTarget::BottomLeft => (left, bottom),
        SnapTarget::BottomRight => (right, bottom),
        SnapTarget::NextMonitor => {
            // いまのモニターの中で、動ける幅のどのあたりにいるか(0〜1)を、次のモニターでも保つ
            let ratio = |offset: i32, room: i32| {
                if room <= 0 { 0.0 } else { (f64::from(offset) / f64::from(room)).clamp(0.0, 1.0) }
            };
            let rx = ratio(bounds.x - current.x, current.width - bounds.width);
            let ry = ratio(bounds.y - current.y, current.height - bounds.height);
            (
                area.x + (rx * f64::from(area.width - width)).round() as i32,
                area.y + (ry * f64::from(area.height - height)).round() as i32,
            )
        }
    };
    // 作業領域より大きいときは、左上をそろえる(はみ出すのは右下)
    Bounds { x: x.max(area.x), y: y.max(area.y), width, height }
}

/// いまの設定にpatchを重ねて、検証した設定にする。
pub fn merged(current: &Settings, patch: Map<String, Value>) -> Settings {
    let mut raw = match serde_json::to_value(current) {
        Ok(Value::Object(object)) => object,
        _ => Map::new(),
    };
    raw.extend(patch);
    sanitize(&Value::Object(raw))
}

/// settings.jsonの読み書き。値はメモリに持ち、ファイルにはまとめて書く。
pub struct SettingsStore {
    path: PathBuf,
    state: Mutex<StoreState>,
}

struct StoreState {
    cached: Option<Settings>,
    /// まだディスクに書いていない変更があるか。
    unsaved: bool,
    /// 書き込みの予約が入っているか。
    flush_scheduled: bool,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            path,
            state: Mutex::new(StoreState { cached: None, unsaved: false, flush_scheduled: false }),
        })
    }

    pub fn load(&self) -> Settings {
        let mut state = self.state.lock().unwrap();
        state.cached.get_or_insert_with(|| self.read()).clone()
    }

    fn read(&self) -> Settings {
        // ファイルが無い・壊れているときは既定値で始める
        let raw = std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(Value::Null);
        sanitize(&raw)
    }

    /// いまの設定にpatchを重ねて、検証してから保存する。保存した設定を返す。
    pub fn save(self: &Arc<Self>, patch: Map<String, Value>) -> Settings {
        let mut state = self.state.lock().unwrap();
        let current = state.cached.get_or_insert_with(|| self.read());
        let next = merged(current, patch);
        state.cached = Some(next.clone());
        state.unsaved = true;
        if !state.flush_scheduled {
            state.flush_scheduled = true;
            let store = Arc::clone(self);
            std::thread::spawn(move || {
                std::thread::sleep(FLUSH_DELAY);
                store.flush();
            });
        }
        next
    }

    /// 溜めていた変更をディスクに書く。終了時にも呼ぶ(最後の400msぶんを失わないため)。
    /// 書けなくてもアプリは止めない。設定が1回保存されないだけなので、ログに残して次に任せる。
    pub fn flush(&self) {
        let snapshot = {
            let mut state = self.state.lock().unwrap();
            state.flush_scheduled = false;
            if !state.unsaved {
                return;
            }
            state.unsaved = false;
            state.cached.clone()
        };
        let Some(settings) = snapshot else { return };
        if let Err(error) = self.write(&settings) {
            logfile::warn("設定を保存できなかった", Some(&error.to_string()));
        }
    }

    fn write(&self, settings: &Settings) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // 書き込み途中で落ちても壊れたファイルが残らないよう、別名に書いてから差し替える
        let temp = self.path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(settings).map_err(std::io::Error::other)?;
        std::fs::write(&temp, format!("{text}\n"))?;
        std::fs::rename(&temp, &self.path)
    }

    /// 選ばれたキーボードを覚える。覚えているものなら、名前が無いときだけ名前を足す
    /// (Bluetoothで先に許可すると名前が取れず空になるので、あとでUSBで選んだときに埋める)。
    pub fn remember_device(self: &Arc<Self>, vendor_id: i64, product_id: i64, name: &str) {
        let settings = self.load();
        let mut devices = settings.granted_devices;
        match devices.iter_mut().find(|d| d.vendor_id == vendor_id && d.product_id == product_id) {
            Some(known) => {
                if name.is_empty() || known.name.as_deref().is_some_and(|n| !n.is_empty()) {
                    return;
                }
                known.name = Some(name.to_owned());
            }
            None => {
                devices.push(GrantedDevice { vendor_id, product_id, name: Some(name.to_owned()) })
            }
        }
        self.save(patch("grantedDevices", json!(devices)));
    }

    pub fn forget_device(self: &Arc<Self>, vendor_id: i64, product_id: i64) -> Vec<GrantedDevice> {
        let devices: Vec<GrantedDevice> = self
            .load()
            .granted_devices
            .into_iter()
            .filter(|d| d.vendor_id != vendor_id || d.product_id != product_id)
            .collect();
        self.save(patch("grantedDevices", json!(devices))).granted_devices
    }
}

/// 許可したときに覚えた名前。覚えていない・空ならNone。
pub fn remembered_name(settings: &Settings, vendor_id: i64, product_id: i64) -> Option<&str> {
    settings
        .granted_devices
        .iter()
        .find(|d| d.vendor_id == vendor_id && d.product_id == product_id)
        .and_then(|d| d.name.as_deref())
        .filter(|name| !name.is_empty())
}

pub fn is_granted(settings: &Settings, vendor_id: i64, product_id: i64) -> bool {
    settings.granted_devices.iter().any(|d| d.vendor_id == vendor_id && d.product_id == product_id)
}

/// 1項目だけのpatchを作る。
pub fn patch(key: &str, value: Value) -> Map<String, Value> {
    Map::from_iter([(key.to_owned(), value)])
}

#[cfg(test)]
mod tests {
    use super::*;

    const UID: &str = "16882930253541522617";

    #[test]
    fn 壊れた入力は既定値になる() {
        let defaults = Settings::default();
        assert_eq!(sanitize(&json!("garbage")), defaults);
        assert_eq!(sanitize(&json!([])), defaults);
        assert_eq!(defaults.mode, WindowMode::Normal);
        assert_eq!(defaults.label_mode, LabelMode::Jis);
        assert_eq!(defaults.normal_bounds, DEFAULT_BOUNDS);
        assert_eq!(defaults.overlay_opacity, 0.82);
        assert!(defaults.overlay_auto_fade);
        assert_eq!(defaults.tapping_term, 200);
    }

    #[test]
    fn 正しい値はそのまま通す() {
        let raw = json!({
            "mode": "overlay",
            "labelMode": "us",
            "theme": "light",
            "normalBounds": { "x": 10, "y": 20, "width": 800, "height": 400 },
            "overlayBounds": { "x": -1200, "y": 0, "width": 600, "height": 300 },
            "overlayOpacity": 0.5,
            "overlayAutoFade": false,
            "overlayFadedOpacity": 0.3,
            "overlayBlur": true,
            "overlayHand": "left",
            "overlayView": "layer",
            "showLayerTriggers": true,
            "showCombos": false,
            "tappingTerm": 250,
            "toggleShortcut": "Ctrl+Shift+F9",
            "keyHeatmap": true,
            "chromaKey": "magenta",
            "keyHistory": true,
            "grantedDevices": [{ "vendorId": 0xE118, "productId": 1, "name": "Cornix" }],
            "layerNames": { UID: ["基本", "", "記号"] },
            "layerColors": { UID: [null, 5] }
        });
        let settings = sanitize(&raw);
        // 書き出したものを読み直しても同じになる(ファイルの往復で値が変わらない)
        assert_eq!(serde_json::to_value(&settings).unwrap(), raw);
    }

    #[test]
    fn 単色の背景は_green_magentaのほかはオフ() {
        let key = |value: Value| sanitize(&json!({ "chromaKey": value })).chroma_key;
        assert_eq!(Settings::default().chroma_key, ChromaKey::Off);
        assert_eq!(key(json!("green")), ChromaKey::Green);
        assert_eq!(key(json!("magenta")), ChromaKey::Magenta);
        assert_eq!(key(json!("blue")), ChromaKey::Off);
        assert_eq!(key(json!(true)), ChromaKey::Off);
    }

    #[test]
    fn 押したキーの履歴は既定でオフ() {
        let on = |value: Value| sanitize(&json!({ "keyHistory": value })).key_history;
        assert!(!Settings::default().key_history);
        assert!(on(json!(true)));
        assert!(!on(json!("true")));
    }

    #[test]
    fn コンボの結果は既定でオン() {
        let on = |raw: Value| sanitize(&raw).show_combos;
        assert!(Settings::default().show_combos);
        assert!(on(json!({})));
        assert!(on(json!({ "showCombos": "false" })));
        assert!(!on(json!({ "showCombos": false })));
    }

    #[test]
    fn 配色は_system_lightのほかはダーク() {
        for (value, expected) in [
            (json!("system"), ThemeMode::System),
            (json!("light"), ThemeMode::Light),
            (json!("dark"), ThemeMode::Dark),
            (json!("Light"), ThemeMode::Dark),
            (json!(1), ThemeMode::Dark),
        ] {
            assert_eq!(sanitize(&json!({ "theme": value })).theme, expected);
        }
    }

    #[test]
    fn 片手の表示は_left_rightのほかは両手() {
        let hand = |value: Value| sanitize(&json!({ "overlayHand": value })).overlay_hand;
        assert_eq!(Settings::default().overlay_hand, OverlayHand::Both);
        assert_eq!(hand(json!("left")), OverlayHand::Left);
        assert_eq!(hand(json!("right")), OverlayHand::Right);
        assert_eq!(hand(json!("both")), OverlayHand::Both);
        // 知らない値・型が違うものは両手に戻す
        assert_eq!(hand(json!("LEFT")), OverlayHand::Both);
        assert_eq!(hand(json!(1)), OverlayHand::Both);
    }

    #[test]
    fn オーバーレイの見せ方は_layerのほかは図() {
        let view = |value: Value| sanitize(&json!({ "overlayView": value })).overlay_view;
        assert_eq!(Settings::default().overlay_view, OverlayView::Keys);
        assert_eq!(view(json!("layer")), OverlayView::Layer);
        assert_eq!(view(json!("keys")), OverlayView::Keys);
        assert_eq!(view(json!("Layer")), OverlayView::Keys);
        assert_eq!(view(json!(1)), OverlayView::Keys);
    }

    #[test]
    fn 画面から片手の表示を変えられる() {
        let patch = pick_renderer_patch(&json!({ "overlayHand": "right", "overlayBounds": {} }));
        assert_eq!(Value::Object(patch), json!({ "overlayHand": "right" }));
    }

    /// 図の部分を半分にし、まわりの36px(余白と枠)はそのまま。
    const CROP: OverlayCrop = OverlayCrop { ratio: 0.5, chrome: 36.0 };

    #[test]
    fn 片手に切り取ると_図の部分だけが縮み_高さと縦の位置は変わらない() {
        let base = Bounds { x: 100, y: 200, width: 1036, height: 300 };
        // 1036 - 36 = 1000の図の部分だけを半分にする
        assert_eq!(
            crop_bounds(base, CROP, CropAnchor::Left),
            Bounds { x: 100, y: 200, width: 536, height: 300 }
        );
        // 右端を動かさないときは、左端が右へ寄る
        assert_eq!(
            crop_bounds(base, CROP, CropAnchor::Right),
            Bounds { x: 600, y: 200, width: 536, height: 300 }
        );
        // 両手(NONE)なら何も変えない
        assert_eq!(crop_bounds(base, OverlayCrop::NONE, CropAnchor::Right), base);
    }

    #[test]
    fn 切り取ったウィンドウから_両手のときの位置と大きさに戻せる() {
        let base = Bounds { x: 100, y: 200, width: 1036, height: 300 };
        for anchor in [CropAnchor::Left, CropAnchor::Right] {
            let cropped = crop_bounds(base, CROP, anchor);
            assert_eq!(uncrop_bounds(cropped, CROP, anchor), base);
        }
        assert_eq!(uncrop_bounds(base, OverlayCrop::NONE, CropAnchor::Left), base);
    }

    #[test]
    fn 割り切れない比でも_切り替えるたびに幅がずれていかない() {
        // 丸めの誤差で、両手 → 片手 → 両手のたびに1pxずつ変わると、使ううちに大きさが変わってしまう
        let crop = OverlayCrop { ratio: 0.4966, chrome: 36.0 };
        let base = Bounds { x: 0, y: 0, width: 1181, height: 300 };
        let cropped = crop_bounds(base, crop, CropAnchor::Right);
        let back = uncrop_bounds(cropped, crop, CropAnchor::Right);
        assert!((back.width - base.width).abs() <= 1);
        // 一度戻したあとは、何度切り替えても同じ位置と大きさに落ち着く
        assert_eq!(crop_bounds(back, crop, CropAnchor::Right), cropped);
        assert_eq!(
            uncrop_bounds(crop_bounds(back, crop, CropAnchor::Right), crop, CropAnchor::Right),
            back
        );
    }

    #[test]
    fn 片手のときの幅の下限は_両手のときの下限を切り取った幅() {
        assert_eq!(cropped_min_width(OverlayCrop::NONE), MIN_WINDOW_WIDTH);
        // 36 + (420 - 36) * 0.5 = 228
        assert_eq!(cropped_min_width(CROP), 228.0);
    }

    #[test]
    fn 画面から来た切り取り方は_使える範囲にする() {
        let crop = |ratio: f64, chrome: f64| OverlayCrop { ratio, chrome }.sanitized();
        assert_eq!(crop(0.5, 36.0), CROP);
        // 1以上(切り取らない)と壊れた値は両手
        assert_eq!(crop(1.0, 36.0), OverlayCrop::NONE);
        assert_eq!(crop(1.5, 36.0), OverlayCrop::NONE);
        assert_eq!(crop(0.0, 36.0), OverlayCrop::NONE);
        assert_eq!(crop(-0.5, 36.0), OverlayCrop::NONE);
        assert_eq!(crop(f64::NAN, 36.0), OverlayCrop::NONE);
        assert_eq!(crop(0.5, f64::INFINITY), OverlayCrop::NONE);
        // 小さすぎる比と、範囲外の余白は丸める
        assert_eq!(crop(0.01, 36.0).ratio, 0.1);
        assert_eq!(crop(0.5, -5.0).chrome, 0.0);
        assert_eq!(crop(0.5, 1000.0).chrome, 200.0);
    }

    #[test]
    fn 作業領域の左右で_近い方の端を動かさない() {
        let area = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let right = Bounds { x: 1920 - 600 - 12, y: 700, width: 600, height: 300 };
        assert_eq!(nearer_edge(right, area), CropAnchor::Right);
        let left = Bounds { x: 12, y: 700, width: 600, height: 300 };
        assert_eq!(nearer_edge(left, area), CropAnchor::Left);
        // 真ん中なら左
        let middle = Bounds { x: 660, y: 0, width: 600, height: 300 };
        assert_eq!(nearer_edge(middle, area), CropAnchor::Left);
    }

    #[test]
    fn 横にはみ出したら_はみ出さないところまでずらす() {
        let area = Bounds { x: 1920, y: 0, width: 1280, height: 1000 };
        let off_left = Bounds { x: 1800, y: 50, width: 600, height: 300 };
        assert_eq!(fit_horizontally(off_left, area), Bounds { x: 1920, ..off_left });
        let off_right = Bounds { x: 2900, y: 50, width: 600, height: 300 };
        assert_eq!(fit_horizontally(off_right, area), Bounds { x: 1920 + 1280 - 600, ..off_right });
        let inside = Bounds { x: 2000, y: 50, width: 600, height: 300 };
        assert_eq!(fit_horizontally(inside, area), inside);
        // 作業領域より広ければ左端をそろえる(snap_boundsと同じ)
        let wide = Bounds { x: 1500, y: 50, width: 2000, height: 300 };
        assert_eq!(fit_horizontally(wide, area), Bounds { x: 1920, ..wide });
    }

    #[test]
    fn ウィンドウの真ん中がある作業領域を選び_無ければ主画面() {
        let primary = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let second = Bounds { x: 1920, y: 0, width: 1280, height: 1000 };
        let on_second = Bounds { x: 2000, y: 100, width: 600, height: 300 };
        assert_eq!(work_area_of(on_second, &[primary, second]), Some(second));
        let nowhere = Bounds { x: 5000, y: 100, width: 600, height: 300 };
        assert_eq!(work_area_of(nowhere, &[primary, second]), Some(primary));
        assert_eq!(work_area_of(on_second, &[]), None);
    }

    #[test]
    fn 右下に寄せたまま片手にすると右端が動かず_両手に戻すと元の位置と大きさになる() {
        let area = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let both = Bounds { x: 1920 - 1036 - 12, y: 1040 - 300 - 12, width: 1036, height: 300 };
        let (one, anchor) =
            recrop_bounds(both, (OverlayCrop::NONE, CropAnchor::Left), CROP, &[area]);
        assert_eq!(anchor, CropAnchor::Right);
        assert_eq!(one, Bounds { x: 1920 - 536 - 12, y: both.y, width: 536, height: 300 });
        let (back, _) = recrop_bounds(one, (CROP, anchor), OverlayCrop::NONE, &[area]);
        assert_eq!(back, both);
    }

    #[test]
    fn 左上に寄せたまま片手にすると左端が動かない() {
        let area = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let both = Bounds { x: 12, y: 12, width: 1036, height: 300 };
        let (one, anchor) =
            recrop_bounds(both, (OverlayCrop::NONE, CropAnchor::Left), CROP, &[area]);
        assert_eq!(anchor, CropAnchor::Left);
        assert_eq!(one, Bounds { x: 12, y: 12, width: 536, height: 300 });
    }

    #[test]
    fn 片手のまま反対の端へ動かしてから両手に戻すと_はみ出さないようにずらす() {
        let area = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        // 右端を動かさない切り取り方のまま、画面の左端へ寄せた
        let one = Bounds { x: 12, y: 12, width: 536, height: 300 };
        let (back, _) = recrop_bounds(one, (CROP, CropAnchor::Right), OverlayCrop::NONE, &[area]);
        // そのまま戻すとx = 12 + 536 - 1036 = -488で、左へはみ出す
        assert_eq!(back, Bounds { x: 0, y: 12, width: 1036, height: 300 });
    }

    #[test]
    fn 左手から右手へ直接切り替えても_両手のときの幅から出し直す() {
        let area = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let both = Bounds { x: 12, y: 12, width: 1036, height: 300 };
        let (left, anchor) =
            recrop_bounds(both, (OverlayCrop::NONE, CropAnchor::Left), CROP, &[area]);
        let wider = OverlayCrop { ratio: 0.6, chrome: 36.0 };
        let (right, _) = recrop_bounds(left, (CROP, anchor), wider, &[area]);
        // 36 + 1000 * 0.6 = 636(片手の幅に掛けると36 + 500 * 0.6 = 336になってしまう)
        assert_eq!(right, Bounds { x: 12, y: 12, width: 636, height: 300 });
    }

    #[test]
    fn 作業領域が分からなければ_左端を動かさずずらしもしない() {
        let both = Bounds { x: 872, y: 728, width: 1036, height: 300 };
        let (one, anchor) = recrop_bounds(both, (OverlayCrop::NONE, CropAnchor::Left), CROP, &[]);
        assert_eq!(anchor, CropAnchor::Left);
        assert_eq!(one, Bounds { x: 872, y: 728, width: 536, height: 300 });
    }

    #[test]
    fn 範囲外の値は丸め_型が違えば既定値() {
        let settings = sanitize(&json!({
            "overlayOpacity": 0,
            "overlayFadedOpacity": 5,
            "tappingTerm": 233.4,
            "overlayAutoFade": "no",
            "overlayBlur": "yes",
            "normalBounds": { "x": 0, "y": 0, "width": 10, "height": 10 },
            "overlayBounds": { "x": 0, "y": 0 }
        }));
        assert_eq!(settings.overlay_opacity, OVERLAY_OPACITY_MIN);
        assert_eq!(settings.overlay_faded_opacity, OVERLAY_FADED_OPACITY_MAX);
        assert_eq!(settings.tapping_term, 233);
        assert!(settings.overlay_auto_fade);
        assert!(!settings.overlay_blur);
        assert_eq!(settings.normal_bounds, Bounds { x: 0, y: 0, width: 420, height: 240 });
        assert_eq!(settings.overlay_bounds, DEFAULT_BOUNDS);
        assert_eq!(sanitize(&json!({ "tappingTerm": 9999 })).tapping_term, 500);
        assert_eq!(sanitize(&json!({ "tappingTerm": "300" })).tapping_term, 200);
    }

    #[test]
    fn 知らない項目は落とす() {
        let value = serde_json::to_value(sanitize(&json!({ "evil": true }))).unwrap();
        assert!(value.get("evil").is_none());
    }

    #[test]
    fn 許可したデバイスは整数の_vid_pid_だけ残す() {
        let settings = sanitize(&json!({
            "grantedDevices": [
                { "vendorId": 1, "productId": 2 },
                { "vendorId": "1", "productId": 2 },
                "junk"
            ]
        }));
        assert_eq!(
            settings.granted_devices,
            vec![GrantedDevice { vendor_id: 1, product_id: 2, name: None }]
        );
    }

    #[test]
    fn レイヤー名を整える() {
        let long = "あ".repeat(20);
        let settings = sanitize(&json!({
            "layerNames": { UID: [format!(" {long} "), 42, "", ""], "not-a-uid": ["x"], "123": [] }
        }));
        assert_eq!(settings.layer_names.len(), 1);
        assert_eq!(settings.layer_names[UID], vec!["あ".repeat(12)]);
    }

    #[test]
    fn レイヤー名を付け外しする() {
        let named = with_layer_name(&BTreeMap::new(), UID, 2, "記号");
        assert_eq!(named[UID], vec!["", "", "記号"]);
        assert_eq!(with_layer_name(&named, UID, 0, "基本")[UID], vec!["基本", "", "記号"]);
        assert!(with_layer_name(&named, UID, 2, "  ").is_empty());
    }

    #[test]
    fn レイヤーの色を整える() {
        let settings = sanitize(&json!({
            "layerColors": { UID: [null, 5, 10, -1, "3", 2.5, 0, null], "not-a-uid": [1], "123": [null] }
        }));
        assert_eq!(settings.layer_colors.len(), 1);
        assert_eq!(
            settings.layer_colors[UID],
            vec![None, Some(5), None, None, None, None, Some(0)]
        );
    }

    #[test]
    fn レイヤーの色を選び_既定に戻す() {
        let picked = with_layer_color(&BTreeMap::new(), UID, 2, Some(5));
        assert_eq!(picked[UID], vec![None, None, Some(5)]);
        assert_eq!(with_layer_color(&picked, UID, 0, Some(0))[UID], vec![Some(0), None, Some(5)]);
        // 用意していない番号は、選んでいないのと同じ
        assert!(with_layer_color(&picked, UID, 2, Some(10)).is_empty());
        assert!(with_layer_color(&picked, UID, 2, None).is_empty());
    }

    #[test]
    fn レイヤーの色は_画面から表ごと書き換えられない() {
        assert!(pick_renderer_patch(&json!({ "layerColors": { UID: [1] } })).is_empty());
    }

    #[test]
    fn 画面からは決めた項目しか変えられない() {
        let patch = pick_renderer_patch(&json!({
            "overlayOpacity": 0.5,
            "mode": "overlay",
            "grantedDevices": [],
            "normalBounds": { "x": 0, "y": 0, "width": 800, "height": 600 }
        }));
        assert_eq!(Value::Object(patch), json!({ "overlayOpacity": 0.5 }));
        assert!(pick_renderer_patch(&json!("junk")).is_empty());
    }

    #[test]
    fn 画面の中にあればそのまま() {
        let primary = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let secondary = Bounds { x: 1920, y: 0, width: 1280, height: 1000 };
        let bounds = Bounds { x: 2000, y: 100, width: 800, height: 400 };
        assert_eq!(ensure_on_screen(bounds, &[primary, secondary]), bounds);
        assert_eq!(ensure_on_screen(bounds, &[]), bounds);
    }

    #[test]
    fn 外したモニターの上なら主画面の中央に戻す() {
        let primary = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let bounds = Bounds { x: 3000, y: 100, width: 800, height: 400 };
        assert_eq!(
            ensure_on_screen(bounds, &[primary]),
            Bounds { x: 560, y: 320, width: 800, height: 400 }
        );
        // 画面より大きければ画面に収める
        let huge = Bounds { x: -5000, y: 0, width: 4000, height: 3000 };
        assert_eq!(ensure_on_screen(huge, &[primary]), primary);
    }

    #[test]
    fn まとめて書き_読み直せる() {
        let dir = std::env::temp_dir().join(format!("lkv-settings-{}", std::process::id()));
        let path = dir.join("settings.json");
        let store = SettingsStore::new(path.clone());
        store.save(patch("overlayOpacity", json!(0.5)));
        store.remember_device(1, 2, "Cornix");
        store.remember_device(1, 2, "Cornix"); // 同じものは足さない
        store.flush();
        let reread = SettingsStore::new(path);
        let settings = reread.load();
        assert_eq!(settings.overlay_opacity, 0.5);
        assert_eq!(settings.granted_devices.len(), 1);
        assert!(reread.forget_device(1, 2).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn ショートカットは_ctrl_alt_winのどれかを含むものだけ() {
        let shortcut = |value: Value| sanitize(&json!({ "toggleShortcut": value })).toggle_shortcut;
        assert_eq!(sanitize(&Value::Null).toggle_shortcut, "Ctrl+Alt+K");
        assert_eq!(shortcut(json!("Ctrl+Shift+F1")), "Ctrl+Shift+F1");
        assert_eq!(shortcut(json!(" Super+O ")), "Super+O");
        // ふだんの入力を奪うもの・読めないものは既定に戻す
        assert_eq!(shortcut(json!("Shift+K")), "Ctrl+Alt+K");
        assert_eq!(shortcut(json!("K")), "Ctrl+Alt+K");
        assert_eq!(shortcut(json!("Ctrl+Alt+NoSuchKey")), "Ctrl+Alt+K");
        assert_eq!(shortcut(json!(3)), "Ctrl+Alt+K");
    }

    #[test]
    fn 四隅に寄せる_端から少し離す() {
        let primary = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let window = Bounds { x: 500, y: 300, width: 600, height: 300 };
        assert_eq!(
            snap_bounds(window, SnapTarget::TopLeft, &[primary]),
            Bounds { x: 12, y: 12, width: 600, height: 300 }
        );
        assert_eq!(
            snap_bounds(window, SnapTarget::BottomRight, &[primary]),
            Bounds { x: 1920 - 600 - 12, y: 1040 - 300 - 12, width: 600, height: 300 }
        );
    }

    #[test]
    fn 次のモニターへ_位置の割合を保ち_大きすぎれば縮める() {
        let primary = Bounds { x: 0, y: 0, width: 1920, height: 1040 };
        let second = Bounds { x: 1920, y: 0, width: 1280, height: 700 };
        // 主画面の右下にある
        let window = Bounds { x: 1920 - 600, y: 1040 - 300, width: 600, height: 300 };
        assert_eq!(
            snap_bounds(window, SnapTarget::NextMonitor, &[primary, second]),
            Bounds { x: 1920 + 1280 - 600, y: 700 - 300, width: 600, height: 300 }
        );
        // 2つ目の画面から次へ行くと、主画面に戻る
        let on_second = Bounds { x: 1920, y: 0, width: 600, height: 300 };
        assert_eq!(snap_bounds(on_second, SnapTarget::NextMonitor, &[primary, second]).x, 0);
        // 画面が1つなら動かない
        assert_eq!(snap_bounds(window, SnapTarget::NextMonitor, &[primary]), window);
        // 作業領域より大きいウィンドウは縮める
        let huge = Bounds { x: 0, y: 0, width: 1900, height: 1000 };
        let moved = snap_bounds(huge, SnapTarget::NextMonitor, &[primary, second]);
        assert_eq!((moved.width, moved.height), (1280, 700));
    }

    #[test]
    fn 名前の無いまま覚えたキーボードは_あとで名前を埋める() {
        let dir = std::env::temp_dir().join(format!("lkv-settings-name-{}", std::process::id()));
        let store = SettingsStore::new(dir.join("settings.json"));
        // Bluetoothで先に選ぶと名前が取れない
        store.remember_device(1, 2, "");
        assert_eq!(remembered_name(&store.load(), 1, 2), None);
        // USBで選び直したら埋める。一度付いた名前は変えない
        store.remember_device(1, 2, "Cornix");
        store.remember_device(1, 2, "Other");
        assert_eq!(remembered_name(&store.load(), 1, 2), Some("Cornix"));
        assert_eq!(store.load().granted_devices.len(), 1);
        store.flush();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 既定の設定は_元に書いた既定値と同じ() {
        let source: Value = serde_json::from_str(DEFAULTS_JSON).unwrap();
        // 項目の過不足もここで分かる(structに足し忘れた・元に足し忘れた)
        assert_eq!(serde_json::to_value(Settings::default()).unwrap(), source);
        // 既定値そのものも検証を通る(ウィンドウの最小サイズや、使えるショートカットか)
        assert_eq!(sanitize(&source), Settings::default());
    }

    #[test]
    fn 真偽値でない値は_項目ごとの既定値になる() {
        let settings =
            sanitize(&json!({ "overlayAutoFade": 0, "overlayBlur": 1, "keyHeatmap": null }));
        assert!(settings.overlay_auto_fade);
        assert!(!settings.overlay_blur);
        assert!(!settings.key_heatmap);
    }
}
