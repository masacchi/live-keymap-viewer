//! アプリの入口。起動と終了の段取りだけを持つ。
//!
//!   windows.rs  … 通常ウィンドウ / クリック透過オーバーレイの作り分けと切り替え
//!   hid.rs      … キーボードとのraw HID(開く・閉じる・抜き差し。開いたデバイスごとにスレッドを動かす)
//!   link.rs     … 1つのデバイスへの要求を1本のキューで送るワーカー(照合・タイムアウト)
//!   poll.rs     … 押下を読み続ける決まり(間隔・変化の検出・遅れの集計)
//!   commands.rs … 画面から呼ばれるコマンド
//!   settings.rs … settings.jsonの検証と読み書き
//!   settings_file.rs … 書き出す・読み込む設定ファイルの形
//!   logfile.rs  … log.txt(実機で何が起きたかを残す)
//!   updater.rs  … インストーラーで入れたときの更新(Velopack)
//!   channel.rs  … 開発版かリリース版か(置き場所・更新の元を分ける)
//!   shortcut.rs … 通常ウィンドウとオーバーレイを切り替えるショートカット
//!   tray.rs     … タスクトレイのアイコン(オーバーレイはタスクバーに出ないので)
//!   pdf.rs      … キーマップのPDF書き出し(WebView2の印刷 + メタデータと添付)
//!   export.rs   … 保存先を選んで書き出す(ダイアログと、画面が作ったテキスト)

// 配布ビルドでコンソールの窓を出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod channel;
mod commands;
mod export;
mod hid;
mod link;
mod logfile;
mod pdf;
mod poll;
mod settings;
mod settings_file;
mod shortcut;
mod tray;
mod updater;
mod windows;

use std::sync::Arc;

use tauri::{Manager, RunEvent};

use crate::hid::HidBridge;
use crate::settings::SettingsStore;
use crate::windows::WindowManager;

/// 設定とログを置くフォルダの名前(OSの設定の置き場所 = Windowsなら%APPDATA%の下)。
/// パスに半角スペースを入れない(コマンドラインやスクリプトで扱うときに引用符が要らないように)。
/// 開発版は別のフォルダにする(channel.rs)。
const DATA_DIR_NAME: &str =
    if channel::DEV { "live-keymap-viewer-dev" } else { "live-keymap-viewer" };

fn main() {
    // いちばん先に動かす。インストール・アンインストール・更新の途中でVelopackが
    // このプロセスを呼んだときは、ここで用を済ませて終わる(ウィンドウは出さない)
    velopack::VelopackApp::build().run();

    let app = tauri::Builder::default()
        // 2つ目の起動を防ぐ。同じキーボードに2つのプロセスが話しかけると、照合できない0xFE系の
        // 応答を取り違えるため(docs/ARCHITECTURE.md §6)。ほかのプラグインより先に登録する
        // (2つ目はここで終わるので、ショートカットや自動起動の登録まで進めない)。
        // 同じアプリかどうかは、tauri.conf.jsonのidentifierで決まる(Windowsはそれを名前にした
        // ミューテックスと隠しウィンドウ)。開発版はidentifierに`-dev`が付く(scripts/package-win.mjs)
        // ので、リリース版とは別のアプリとして並べて動かせる。semverの機能は使わない
        // (使うと版が違えば別のアプリになり、更新の直後に新旧が同時に動けてしまう)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 先に動いている方を前に出す(トレイの左クリックと同じ。オーバーレイのときも同じ扱い)
            tray::bring_to_front(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // 書き出すときの保存先を選ぶダイアログ(export.rs)
        .plugin(tauri_plugin_dialog::init())
        // Windowsの起動時に自動で起動する(HKCUのRunに登録する)。名前は開発版とリリース版で分け、
        // 両方入れても互いの登録を上書きしない
        .plugin(tauri_plugin_autostart::Builder::new().app_name(channel::TITLE).build())
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::settings_get,
            commands::settings_update,
            commands::settings_set_layer_name,
            commands::settings_set_layer_color,
            commands::settings_forget_device,
            commands::settings_export,
            commands::settings_import_open,
            commands::settings_import_apply,
            commands::window_get_mode,
            commands::window_toggle_mode,
            commands::window_set_overlay_blur_active,
            commands::window_set_ignore_mouse,
            commands::window_move_by,
            commands::window_resize_by,
            commands::window_snap,
            commands::window_set_overlay_crop,
            commands::hid_released,
            commands::hid_devices,
            commands::hid_remember,
            commands::hid_open,
            commands::hid_send,
            commands::hid_write,
            commands::hid_poll_start,
            commands::hid_poll_stop,
            commands::hid_close,
            commands::log_report,
            commands::log_open,
            commands::shortcut_registered,
            commands::autostart_get,
            commands::autostart_set,
            commands::pdf_export,
            commands::text_save,
            commands::update_check,
            commands::update_apply,
        ])
        .setup(|app| {
            // ログはいちばん先に用意する。これより前に起きたエラーは記録できない
            let dir = app.path().config_dir()?.join(DATA_DIR_NAME);
            logfile::init(dir.join("log.txt"));
            logfile::install_panic_hook();
            logfile::info(
                &format!("起動: v{} ({})", app.package_info().version, commands::runtime_label()),
                None,
            );

            let settings = SettingsStore::new(dir.join("settings.json"));
            let hid = HidBridge::new(app.handle().clone());
            hid.start_monitor();
            let windows = WindowManager::new(app.handle().clone(), settings.clone(), hid.clone());
            app.manage(settings);
            app.manage(hid);
            app.manage(windows.clone());

            windows.open();
            windows.start_cursor_forwarding();

            // 切り替えのショートカット(設定で変えられる)。登録できなくても起動は続ける
            app.manage(shortcut::ToggleShortcut::default());
            let toggle = app.state::<Arc<SettingsStore>>().load().toggle_shortcut;
            shortcut::apply(app.handle(), &toggle);

            // トレイが作れなくても(対応していない環境)、アプリは使える
            if let Err(error) = tray::create(app.handle()) {
                logfile::warn("タスクトレイのアイコンを作れなかった", Some(&error.to_string()));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("アプリを起動できなかった");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            // 設定はまとめて書き込んでいるので、終了時に残りを書き出す
            app.state::<Arc<SettingsStore>>().flush();
        }
    });
}
