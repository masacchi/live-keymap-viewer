//! 保存先を選んで書き出すところ(ダイアログと、画面が作ったテキストの書き込み)。
//!
//! PDF(pdf.rs)、図のSVGなどのテキスト、設定のファイル(settings_file.rs)で使う。

use std::path::PathBuf;

use serde::Deserialize;
use tauri::AppHandle;
use tauri::async_runtime::spawn_blocking;
use tauri_plugin_dialog::DialogExt;

/// 画面から受け取って書くテキストの上限(バイト)。図のSVGは数十KB。
const MAX_TEXT: usize = 8 * 1024 * 1024;

/// 画面が作ったテキストの種類(src/shared/ipc.tsのTextFileKind)。
/// 種類は決め打ちにする。画面が拡張子や場所を選べると、任意のファイルを書けてしまう。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TextFileKind {
    Svg,
    Csv,
}

impl TextFileKind {
    /// ダイアログの絞り込みの名前と、拡張子。
    fn filter(self) -> (&'static str, &'static str) {
        match self {
            Self::Svg => ("SVG", "svg"),
            Self::Csv => ("CSV", "csv"),
        }
    }
}

/// ファイル名に使えない文字を外す(Windowsで使えないものと、パスの区切り)。
fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '-' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() { "keymap".into() } else { trimmed.chars().take(80).collect() }
}

/// 保存先を聞く。やめたらNone。待つので別のスレッドで動かす(メインスレッドを止めないように)。
/// `file_name`は勧めるファイル名(拡張子なし)。
pub async fn choose_save_path(
    app: &AppHandle,
    name: &str,
    extension: &str,
    file_name: &str,
) -> Result<Option<PathBuf>, String> {
    let dialog = app
        .dialog()
        .file()
        .add_filter(name, &[extension])
        .set_file_name(format!("{}.{extension}", safe_file_name(file_name)));
    let chosen =
        spawn_blocking(move || dialog.blocking_save_file()).await.map_err(|e| e.to_string())?;
    chosen.map(|path| path.into_path().map_err(|e| e.to_string())).transpose()
}

/// 読むファイルを聞く。やめたらNone。choose_save_pathと同じく、待つので別のスレッドで動かす。
pub async fn choose_open_path(
    app: &AppHandle,
    name: &str,
    extension: &str,
) -> Result<Option<PathBuf>, String> {
    let dialog = app.dialog().file().add_filter(name, &[extension]);
    let chosen =
        spawn_blocking(move || dialog.blocking_pick_file()).await.map_err(|e| e.to_string())?;
    chosen.map(|path| path.into_path().map_err(|e| e.to_string())).transpose()
}

/// 保存先を選んでテキストを書く。書いた場所を返す(やめたらNone)。8MBを超えるテキストは断る。
pub async fn save_text(
    app: AppHandle,
    kind: TextFileKind,
    file_name: String,
    text: String,
) -> Result<Option<String>, String> {
    if text.len() > MAX_TEXT {
        return Err("書き出す内容が大きすぎる".into());
    }
    let (name, extension) = kind.filter();
    let Some(path) = choose_save_path(&app, name, extension, &file_name).await? else {
        return Ok(None);
    };
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ファイル名に使えない文字を外す() {
        assert_eq!(safe_file_name("Cornix/LP: キーマップ?"), "Cornix-LP- キーマップ-");
        assert_eq!(safe_file_name("  "), "keymap");
    }

    #[test]
    fn 保存できる種類は_svgとcsvだけ() {
        let kind = |text: &str| serde_json::from_str::<TextFileKind>(text).ok();
        assert_eq!(kind(r#""svg""#), Some(TextFileKind::Svg));
        assert_eq!(kind(r#""csv""#), Some(TextFileKind::Csv));
        assert_eq!(kind(r#""exe""#), None);
    }
}
