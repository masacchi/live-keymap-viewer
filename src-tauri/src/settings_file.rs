//! 設定を書き出す・読み込むファイルの形。ダイアログを出すのはcommands.rs(export.rs)。
//!
//! 読み込むファイルは信用しない。含めない項目(LOCAL_SETTINGS_KEYS)は書いてあっても捨て、値の検証は
//! settings.jsonと同じsanitize(settings.rsのmerged)に任せる。

use std::io::Read;
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::logfile;
use crate::settings::{LOCAL_SETTINGS_KEYS, Settings, merged};

pub const FORMAT: &str = "live-keymap-viewer/settings";
/// 知っているより新しいファイルは読まない。項目を足すだけなら上げない(過不足は読める)。
/// 上げるのは、項目の意味が変わったとき。
pub const VERSION: u64 = 1;
/// これより大きいファイルは読まない(選び間違い)。
pub const MAX_BYTES: u64 = 1024 * 1024;

/// 読み込めない理由(src/shared/ipc.tsのSettingsImportのreason)。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Invalid {
    Unreadable,
    Format,
    Newer,
}

/// 選んだファイルを読んだ結果(src/shared/ipc.tsのSettingsImport)。
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum SettingsImport {
    Ready { file_name: String, text: String, settings: Box<Settings> },
    Invalid { reason: Invalid },
}

/// 書き出す中身(LOCAL_SETTINGS_KEYSを除いた設定)。
pub fn build(settings: &Settings, app_version: &str) -> Value {
    let mut object = match serde_json::to_value(settings) {
        Ok(Value::Object(object)) => object,
        _ => Map::new(),
    };
    for key in LOCAL_SETTINGS_KEYS {
        object.remove(key);
    }
    json!({ "format": FORMAT, "version": VERSION, "app": app_version, "settings": object })
}

/// 読んだ文字列を、いまの設定に重ねる変更(SettingsStore::saveに渡す形)にする。先頭のBOMは読み飛ばす
/// (メモ帳で保存すると付くことがある)。含めない項目は、書いてあっても捨てる。layerNames / layerColorsは
/// キーボードごとに重ね、形が違うものは捨てる(捨てないと、いまの名前が消える)。
pub fn parse(text: &str, current: &Settings) -> Result<Map<String, Value>, Invalid> {
    if text.len() as u64 > MAX_BYTES {
        return Err(Invalid::Unreadable);
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let file: Value = serde_json::from_str(text).map_err(|_| Invalid::Unreadable)?;
    if file.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err(Invalid::Format);
    }
    let version = file.get("version").and_then(Value::as_u64).ok_or(Invalid::Format)?;
    if version > VERSION {
        return Err(Invalid::Newer);
    }
    let mut patch =
        file.get("settings").and_then(Value::as_object).cloned().ok_or(Invalid::Format)?;
    for key in LOCAL_SETTINGS_KEYS {
        patch.remove(key);
    }
    let current = serde_json::to_value(current).unwrap_or_default();
    for key in ["layerNames", "layerColors"] {
        let Some(value) = patch.remove(key) else { continue };
        let Value::Object(entries) = value else { continue };
        let mut all = current.get(key).and_then(Value::as_object).cloned().unwrap_or_default();
        all.extend(entries.into_iter().filter(|(_, list)| list.is_array()));
        patch.insert(key.to_owned(), Value::Object(all));
    }
    Ok(patch)
}

/// ファイルを読む。大きすぎる・UTF-8でないものは読まない。
fn read(path: &Path) -> Result<String, Invalid> {
    let unreadable = |error: std::io::Error| {
        logfile::warn("設定のファイルを読めなかった", Some(&error.to_string()));
        Invalid::Unreadable
    };
    let mut bytes = Vec::new();
    // 上限の1バイト先まで読めば、大きすぎるかが分かる(全部をメモリに読まない)
    std::fs::File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(unreadable)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(Invalid::Unreadable);
    }
    String::from_utf8(bytes).map_err(|_| Invalid::Unreadable)
}

/// 選んだファイルを読み、いまの設定に重ねた結果を返す(保存はしない)。
pub fn open(path: &Path, current: &Settings) -> SettingsImport {
    let file_name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let result = read(path).and_then(|text| parse(&text, current).map(|patch| (text, patch)));
    match result {
        Ok((text, patch)) => {
            SettingsImport::Ready { file_name, text, settings: Box::new(merged(current, patch)) }
        }
        Err(reason) => SettingsImport::Invalid { reason },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::sanitize;

    const UID: &str = "16882930253541522617";

    fn file(settings: Value) -> String {
        json!({ "format": FORMAT, "version": VERSION, "settings": settings }).to_string()
    }

    #[test]
    fn 書き出したものを読み込むと同じ設定になる_pcごとの項目は出さない() {
        let source = sanitize(&json!({
            "mode": "overlay", "keyHeatmap": true, "tappingTerm": 250, "overlayHand": "left",
            "grantedDevices": [{ "vendorId": 1, "productId": 2 }],
            "layerNames": { UID: ["基本", "", "記号"] }, "layerColors": { UID: [null, 5] }
        }));
        let built = build(&source, "0.5.0");
        for key in ["mode", "normalBounds", "overlayBounds", "grantedDevices", "keyHeatmap"] {
            assert!(built["settings"].get(key).is_none(), "{key}");
        }
        let current = Settings::default();
        let next = merged(&current, parse(&built.to_string(), &current).unwrap());
        let expected = Settings {
            mode: current.mode,
            key_heatmap: false,
            granted_devices: Vec::new(),
            ..source
        };
        assert_eq!(next, expected);
    }

    #[test]
    fn 無い項目はいまのまま_知らない項目と含めない項目は捨て_壊れた値は既定値() {
        let current =
            sanitize(&json!({ "labelMode": "us", "overlayOpacity": 0.5, "tappingTerm": 300 }));
        let text = file(json!({
            "overlayOpacity": 9, "tappingTerm": "x", "future": 1, "mode": "overlay", "keyHeatmap": true
        }));
        let next = merged(&current, parse(&text, &current).unwrap());
        assert_eq!(next, sanitize(&json!({ "labelMode": "us", "overlayOpacity": 1.0 })));
    }

    #[test]
    fn 細工したファイルから_含めない項目は入らない() {
        let current = sanitize(&json!({
            "normalBounds": { "x": 1, "y": 2, "width": 900, "height": 500 },
            "grantedDevices": [{ "vendorId": 1, "productId": 2 }]
        }));
        let bounds = json!({ "x": 9000, "y": 9000, "width": 4000, "height": 3000 });
        let text = file(json!({
            "mode": "overlay", "keyHeatmap": true,
            "normalBounds": bounds, "overlayBounds": bounds,
            "grantedDevices": [{ "vendorId": 3, "productId": 4 }]
        }));
        let patch = parse(&text, &current).unwrap();
        assert!(patch.is_empty(), "{patch:?}");
        assert_eq!(merged(&current, patch), current);
    }

    #[test]
    fn レイヤー名はキーボードごとに置き換え_ほかのキーボードのぶんは残す() {
        let current = sanitize(&json!({ "layerNames": { UID: ["a", "b"], "1": ["c"] } }));
        let read = |names: Value| {
            merged(&current, parse(&file(json!({ "layerNames": names })), &current).unwrap())
                .layer_names
        };
        let next = read(json!({ UID: ["x"], "2": ["y"], "not-a-uid": ["z"] }));
        assert_eq!(json!(next), json!({ UID: ["x"], "1": ["c"], "2": ["y"] }));
        // 表そのものや、キーボード1台ぶんが壊れていても、いまの名前を消さない
        assert_eq!(read(json!("junk")), current.layer_names);
        assert_eq!(read(json!({ UID: "junk" })), current.layer_names);
    }

    #[test]
    fn 読めないファイルは_理由を分けて断る() {
        let reason = |text: &str| parse(text, &Settings::default()).unwrap_err();
        assert_eq!(reason("{"), Invalid::Unreadable);
        assert_eq!(reason(&" ".repeat(MAX_BYTES as usize + 1)), Invalid::Unreadable);
        assert_eq!(reason(r#"{"labelMode":"us"}"#), Invalid::Format); // settings.jsonそのもの
        let other = json!({ "format": "live-keymap-viewer/keymap", "version": 1, "settings": {} });
        assert_eq!(reason(&other.to_string()), Invalid::Format);
        let newer = json!({ "format": FORMAT, "version": VERSION + 1, "settings": {} });
        assert_eq!(reason(&newer.to_string()), Invalid::Newer);
        assert!(parse(&format!("\u{feff}{}", file(json!({}))), &Settings::default()).is_ok());
    }

    #[test]
    fn 開いた結果は_画面の型の形になる() {
        let ready = SettingsImport::Ready {
            file_name: "a.json".into(),
            text: "t".into(),
            settings: Box::default(),
        };
        let value = serde_json::to_value(ready).unwrap();
        assert_eq!(value["kind"], "ready");
        assert_eq!(value["fileName"], "a.json");
        let invalid = SettingsImport::Invalid { reason: Invalid::Newer };
        assert_eq!(
            serde_json::to_value(invalid).unwrap(),
            json!({ "kind": "invalid", "reason": "newer" })
        );
    }
}
