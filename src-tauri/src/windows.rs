//! ウィンドウの管理。通常ウィンドウとクリック透過オーバーレイを作り分ける。
//!
//! 透明ウィンドウは作った後から切り替えられないので、モードを変えるたびに
//! ウィンドウを作り直し、位置とサイズを引き継ぐ。
//!
//! **ロックを持ったままウィンドウの操作を呼ばない。** Tauriのウィンドウ操作は、メインスレッド
//! 以外から呼ぶとメインスレッドに頼んで返事を待つ。ロックを持ったまま待つと、メインスレッドで
//! 同じロックを待つ処理(コマンドやウィンドウのイベント)と互いに待ち合って止まる。
//! 状態はロックの中で読み書きし、ウィンドウの操作はロックを放してから行う。

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use serde_json::json;
use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

use crate::hid::{CLOSE_WAIT, HidBridge, wait_closed};
use crate::logfile;
use crate::settings::{
    Bounds, CropAnchor, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, OverlayCrop, Settings, SettingsStore,
    SnapTarget, ThemeMode, WindowMode, cropped_min_width, ensure_on_screen, patch, recrop_bounds,
    snap_bounds, uncrop_bounds,
};

/// モードを切り替えるとき、古いウィンドウがキーボードを解放するのを待つ上限。
/// 返事が無くても先へ進む(画面が応答できない状態でも切り替えられるように)。
const HID_RELEASE_TIMEOUT: Duration = Duration::from_millis(600);

/// クリック透過中に、カーソルの位置を画面へ送る間隔(下のstart_cursor_forwarding)。
const CURSOR_FORWARD_INTERVAL: Duration = Duration::from_millis(33);

/// WebView2に渡す起動オプション。
///
/// 隠れていてもタイマーを間引かせない。Chromiumの既定では、最小化したときや完全に隠れたときに
/// タイマーが1秒に1回まで間引かれる。押下を読むのはRustのスレッド(poll.rs)なので関係ないが、
/// 長押しの確定・アンロックのポーリング(200ms。1秒に1回になると、vial-qmkのキーボードは解けるまで
/// 50秒かかる)・再接続の待ちは画面のタイマーで動く(docs/ARCHITECTURE.md §6)。Tauriの
/// background_throttlingはWindowsでは効かないので、Chromiumのスイッチで止める。
///
/// 先頭の--disable-featuresはwryが既定で渡しているもの。ここで上書きすると消えるので書き直す
/// (IntensiveWakeUpThrottlingは隠れて5分たつと1分に1回まで間引く仕組み)。
/// 全ウィンドウで同じにすること。WebView2は同じデータフォルダを違うオプションで開けない。
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IntensiveWakeUpThrottling \
    --disable-background-timer-throttling --disable-renderer-backgrounding \
    --disable-backgrounding-occluded-windows";

pub struct WindowManager {
    app: AppHandle,
    settings: Arc<SettingsStore>,
    hid: Arc<HidBridge>,
    state: Mutex<State>,
}

struct State {
    /// いま表示しているウィンドウ。モードの切り替え中は、新しいものができるまで古い方。
    window: Option<WebviewWindow>,
    current_mode: WindowMode,
    /// いま画面に出ているウィンドウを作ったときのモード。切り替えの途中はcurrent_modeと食い違う。
    live_mode: WindowMode,
    /// 古いウィンドウがキーボードを解放するのを待っているあいだ、その知らせを送るSender。
    handover: Option<Sender<()>>,
    /// 切り替えの番号。連打で前の切り替えを取り消すのに使う。
    handover_generation: u64,
    /// 画面が図を濃く出しているか(薄くしているあいだは後ろをぼかさない)。
    blur_active: bool,
    /// いまウィンドウに掛けているぼかし。掛けていない(通常ウィンドウ)ならNone。
    blur_on: Option<bool>,
    /// オーバーレイがクリックを透過させているか。
    ignoring_cursor: bool,
    /// 作ったウィンドウの数。ラベル(main-1, main-2, …)に使う。
    created: u32,
    /// オーバーレイの図を片手に切り取っている割合と、動かさない端(画面が送る。settings.rsのrecrop_bounds)。
    /// ウィンドウを差し替えたらNONEに戻す(新しいウィンドウは両手の幅で作り、その画面が送り直す)。
    crop: (OverlayCrop, CropAnchor),
}

impl WindowManager {
    pub fn new(app: AppHandle, settings: Arc<SettingsStore>, hid: Arc<HidBridge>) -> Arc<Self> {
        Arc::new(Self {
            app,
            settings,
            hid,
            state: Mutex::new(State {
                window: None,
                current_mode: WindowMode::Normal,
                live_mode: WindowMode::Normal,
                handover: None,
                handover_generation: 0,
                blur_active: true,
                blur_on: None,
                ignoring_cursor: false,
                created: 0,
                crop: (OverlayCrop::NONE, CropAnchor::Left),
            }),
        })
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn mode(&self) -> WindowMode {
        self.lock().current_mode
    }

    fn current(&self) -> Option<WebviewWindow> {
        self.lock().window.clone()
    }

    /// 起動時に、前回のモードで開く。
    pub fn open(self: &Arc<Self>) {
        let settings = self.settings.load();
        self.lock().current_mode = settings.mode;
        let bounds = match settings.mode {
            WindowMode::Overlay => settings.overlay_bounds,
            WindowMode::Normal => settings.normal_bounds,
        };
        let window = self.create(settings.mode, bounds, None);
        self.lock().window = window;
    }

    /// ウィンドウを前に出す(タスクトレイから)。最小化していれば戻す。
    /// ロックを持ったままウィンドウを操作しない(current()は複製を返してロックを離す)。
    pub fn show(&self) {
        let Some(window) = self.current() else { return };
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }

    pub fn toggle_mode(self: &Arc<Self>) {
        let next = match self.mode() {
            WindowMode::Normal => WindowMode::Overlay,
            WindowMode::Overlay => WindowMode::Normal,
        };
        self.set_mode(next);
    }

    /// 位置とサイズを引き継いだままモードを切り替える。
    ///
    /// 透明ウィンドウは作り直すしかないので、新しいウィンドウの画面は、できた瞬間から
    /// 同じキーボードを開きに行く。古い方はまだmatrixを読み続けていて、raw HIDの
    /// 応答は同じデバイスを開いている**全員**に配られる。Vialコマンド(`0xFE`)は応答を
    /// 照合できない(hid/vial.ts)ので、両方が話していると新しい方の読み込みが壊れる。
    /// そこで先に古い方にキーボードを解放させてから、新しいウィンドウを作る。
    pub fn set_mode(self: &Arc<Self>, next: WindowMode) {
        let old = self.current();
        if next == self.mode() && old.is_some() {
            return;
        }
        // オーバーレイを片手に切り取っていたら、両手のときの位置と大きさで引き継ぐ
        // (通常ウィンドウはいつも両手。実際の幅のまま渡すと、行き来するたびに狭くなる)
        let crop = self.lock().crop;
        let bounds = old
            .as_ref()
            .and_then(bounds_of)
            .map(|b| {
                if crop.0 == OverlayCrop::NONE {
                    b
                } else {
                    recrop_bounds(b, crop, OverlayCrop::NONE, &work_areas(&self.app)).0
                }
            })
            .unwrap_or_else(|| self.settings.load().normal_bounds);
        let mut saved = patch("mode", json!(next));
        saved.insert(bounds_key(next).into(), json!(bounds));
        self.settings.save(saved);

        let (generation, released) = {
            let mut state = self.lock();
            state.current_mode = next;
            // 途中だった切り替えは取り消す(連打したとき)。取り消した結果、表示中のウィンドウが
            // そのまま目的のモードなら、作り直さない
            state.handover = None;
            state.handover_generation += 1;
            if old.is_some() && next == state.live_mode {
                return;
            }
            let (sender, receiver) = mpsc::channel();
            state.handover = Some(sender);
            (state.handover_generation, receiver)
        };

        if let Some(old) = &old {
            let _ = self.app.emit_to(old.label(), "hid-release", ());
        }
        let manager = Arc::clone(self);
        thread::spawn(move || {
            if old.is_some() {
                // 返事が来るかタイムアウトしたら先へ進む。取り消されたときはSenderが捨てられるので、すぐ戻る
                let _ = released.recv_timeout(HID_RELEASE_TIMEOUT);
            }
            {
                let mut state = manager.lock();
                if state.handover_generation != generation {
                    return; // 取り消された
                }
                state.handover = None;
            }
            // 返事が無かった(画面が固まっている)ときも、古いウィンドウが開いたハンドルはここで閉じる。
            // 押下を読み続けるのはRustのスレッドなので、画面が固まっていても読み続けてしまうため。
            // 解放済みなら何も残っていない
            if let Some(old) = &old {
                wait_closed(manager.hid.close_owned_by(old.label()), CLOSE_WAIT);
            }
            let window = manager.create(next, bounds, old);
            if window.is_some() {
                let mut state = manager.lock();
                state.window = window;
                // 新しいウィンドウは両手の幅で作った。片手にするかは、その画面が改めて送ってくる
                state.crop = (OverlayCrop::NONE, CropAnchor::Left);
            }
        });
    }

    /// 画面がキーボードを解放した。待っている切り替えがあれば先へ進める。
    pub fn note_hid_released(&self) {
        if let Some(sender) = self.lock().handover.take() {
            let _ = sender.send(());
        }
    }

    /// 保存した設定のうち、ウィンドウに効くもの(配色と、オーバーレイの後ろのぼかし)を反映する。
    /// ぼかしは、通常ウィンドウでは何もしない(次にオーバーレイを作るときに使う)。
    ///
    /// 濃さ(overlayOpacity)はウィンドウには掛けず、画面が中身に掛ける(App.tsx)。
    /// ウィンドウごと薄くすると、ぼかしも薄くなって、ぼけていない後ろの画面が透けるため。
    pub fn apply_settings(&self, settings: &Settings) {
        self.apply_theme(settings);
        self.apply_blur(settings);
    }

    /// ウィンドウの配色を合わせる。画面(prefers-color-scheme)とタイトルバーが一緒に変わる。
    /// 同じ値なら何も起きない(taoが比べる)ので、前の値は覚えない。
    fn apply_theme(&self, settings: &Settings) {
        // set_themeの中でThemeChangedが来るので、ロックを放してから呼ぶ
        let (window, mode) = {
            let state = self.lock();
            (state.window.clone(), state.live_mode)
        };
        if let Some(window) = window {
            let _ = window.set_theme(window_theme(mode, settings.theme));
        }
    }

    /// いま画面が図を濃く表示しているかを受け取る。薄くしているあいだはぼかしを外す。
    pub fn set_overlay_blur_active(&self, active: bool) {
        {
            let mut state = self.lock();
            if active == state.blur_active {
                return;
            }
            state.blur_active = active;
        }
        self.apply_blur(&self.settings.load());
    }

    fn apply_blur(&self, settings: &Settings) {
        let (window, on) = {
            let mut state = self.lock();
            if state.current_mode != WindowMode::Overlay {
                return;
            }
            let Some(window) = state.window.clone() else { return };
            let on = settings.overlay_blur && state.blur_active;
            // 同じ状態なら掛け直さない。濃さのスライダーを動かすと設定の更新が毎回ここに来るが、
            // OS側の切り替えは軽くない
            if state.blur_on == Some(on) {
                return;
            }
            state.blur_on = Some(on);
            (window, on)
        };
        set_backdrop(&window, on);
    }

    /// オーバーレイのクリック透過を切り替える(操作パネルの上だけ切る)。
    pub fn set_ignore_cursor_events(&self, ignore: bool) {
        let window = {
            let mut state = self.lock();
            if state.current_mode != WindowMode::Overlay {
                return;
            }
            state.ignoring_cursor = ignore;
            state.window.clone()
        };
        // 表示する前のウィンドウには掛けない(Linuxのtaoがpanicする)。表示した直後にcreateで掛ける
        if let Some(window) = window.filter(|w| w.is_visible().unwrap_or(false)) {
            let _ = window.set_ignore_cursor_events(ignore);
        }
    }

    /// クリック透過中も、カーソルの位置を画面へ送り続ける。
    ///
    /// 画面は、ポインタが操作パネル(`data-interactive`)の上に来たときだけ透過を切る
    /// (components/OverlayControls.tsx)。ところが透過中はウィンドウにmousemoveが届かない。
    /// そこでここでカーソルの位置を読んで`overlay-cursor`で送り、画面側でmousemoveとして流す
    /// (src/renderer/src/platform/tauri.ts)。
    /// 透過を切っているあいだは本物のmousemoveが届くので送らない。
    pub fn start_cursor_forwarding(self: &Arc<Self>) {
        let manager = Arc::clone(self);
        thread::Builder::new()
            .name("overlay-cursor".into())
            .spawn(move || {
                let mut last = None;
                loop {
                    thread::sleep(CURSOR_FORWARD_INTERVAL);
                    let window = {
                        let state = manager.lock();
                        let forwarding = state.current_mode == WindowMode::Overlay
                            && state.live_mode == WindowMode::Overlay
                            && state.ignoring_cursor;
                        if forwarding { state.window.clone() } else { None }
                    };
                    let point = window.as_ref().and_then(cursor_in);
                    if point.is_none() || point == last {
                        last = point;
                        continue;
                    }
                    last = point;
                    if let (Some(window), Some(point)) = (window, point) {
                        let _ = manager.app.emit_to(window.label(), "overlay-cursor", point);
                    }
                }
            })
            .expect("overlay-cursorのスレッドを作れなかった");
    }

    /// オーバーレイの図を片手に切り取った割合を受け取り、キーの大きさが変わらないよう幅を変える(画面から)。
    /// 送ってきたのがいまのウィンドウでなければ何もしない(モードの切り替え中は古い画面も生きていて、
    /// 図が消えるときに比を送ってくることがある)。
    pub fn set_overlay_crop(&self, from: &str, next: OverlayCrop) {
        let next = next.sanitized();
        let (window, old) = {
            let state = self.lock();
            if state.current_mode != WindowMode::Overlay {
                return;
            }
            let Some(window) = state.window.clone().filter(|w| w.label() == from) else { return };
            if state.crop.0 == next {
                return;
            }
            (window, state.crop)
        };
        let Some(actual) = bounds_of(&window) else { return };
        let (target, anchor) = recrop_bounds(actual, old, next, &work_areas(&self.app));
        // 先に覚えてから動かす。動かしたときのMoved / Resizedは、新しい切り取り方で両手のときの
        // 位置と大きさに直して保存する
        {
            let mut state = self.lock();
            if state.window.as_ref().map(|w| w.label()) != Some(from) {
                return;
            }
            state.crop = (next, anchor);
        }
        // 狭めるときは先に下限を下げる(下げないと、OSが前の下限で止める)
        let _ =
            window.set_min_size(Some(LogicalSize::new(cropped_min_width(next), MIN_WINDOW_HEIGHT)));
        let _ =
            window.set_size(LogicalSize::new(f64::from(target.width), f64::from(target.height)));
        let _ = window.set_position(LogicalPosition::new(f64::from(target.x), f64::from(target.y)));
    }

    /// このウィンドウの切り取り方。いまのウィンドウでなければNone(差し替えの途中の古いオーバーレイの
    /// 位置と大きさで、保存したものを上書きしないように)。ロックはすぐ離す。
    fn crop_of(&self, label: &str) -> Option<(OverlayCrop, CropAnchor)> {
        let state = self.lock();
        let current = state.window.as_ref().is_some_and(|w| w.label() == label);
        current.then_some(state.crop)
    }

    /// ウィンドウを相対移動する(論理ピクセル)。オーバーレイの移動つまみから使う。
    /// オーバーレイを画面の四隅や次のモニターへ寄せる(settings.rsのsnap_bounds)。
    /// 動かした位置は、ふだんの移動と同じくWindowEvent::Movedで保存される。
    pub fn snap(&self, target: SnapTarget) {
        let Some(window) = self.current() else { return };
        let Some(bounds) = bounds_of(&window) else { return };
        let next = snap_bounds(bounds, target, &work_areas(&self.app));
        if (next.width, next.height) != (bounds.width, bounds.height) {
            let _ =
                window.set_size(LogicalSize::new(f64::from(next.width), f64::from(next.height)));
        }
        let _ = window.set_position(LogicalPosition::new(f64::from(next.x), f64::from(next.y)));
    }

    pub fn move_by(&self, dx: f64, dy: f64) {
        let Some(window) = self.current() else { return };
        let (Ok(scale), Ok(position)) = (window.scale_factor(), window.outer_position()) else {
            return;
        };
        let position = position.to_logical::<f64>(scale);
        let _ = window.set_position(LogicalPosition::new(
            (position.x + dx).round(),
            (position.y + dy).round(),
        ));
    }

    /// ウィンドウの大きさを相対変更する(論理ピクセル)。
    pub fn resize_by(&self, dw: f64, dh: f64) {
        let Some(window) = self.current() else { return };
        let (Ok(scale), Ok(size)) = (window.scale_factor(), window.inner_size()) else {
            return;
        };
        let size = size.to_logical::<f64>(scale);
        // 片手に切り取っているあいだは下限も切り取った幅(両手に戻したときに下限を割らないように)
        let min_width = cropped_min_width(self.lock().crop.0);
        let _ = window.set_size(LogicalSize::new(
            (size.width + dw).round().max(min_width),
            (size.height + dh).round().max(MIN_WINDOW_HEIGHT),
        ));
    }

    /// ウィンドウを作る。`replacing`は、新しい方を表示したら閉じる古いウィンドウ(ちらつかないように)。
    fn create(
        self: &Arc<Self>,
        mode: WindowMode,
        requested: Bounds,
        replacing: Option<WebviewWindow>,
    ) -> Option<WebviewWindow> {
        let overlay = mode == WindowMode::Overlay;
        let settings = self.settings.load();
        let label = {
            let mut state = self.lock();
            state.created += 1;
            state.live_mode = mode;
            // 作り直したウィンドウにはまだ何も掛けていない。オーバーレイの画面は、接続して
            // 薄くするまでは図を濃く表示している
            state.blur_on = overlay.then_some(settings.overlay_blur);
            state.blur_active = true;
            state.ignoring_cursor = overlay;
            format!("main-{}", state.created)
        };
        // 外したモニターの上に復元されて見えなくなるのを防ぐ
        let bounds = ensure_on_screen(requested, &work_areas(&self.app));

        let replacing = Mutex::new(replacing);
        let builder =
            WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::App("index.html".into()))
                .title(crate::channel::TITLE)
                .visible(false)
                .position(f64::from(bounds.x), f64::from(bounds.y))
                .inner_size(f64::from(bounds.width), f64::from(bounds.height))
                .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
                .resizable(true)
                .decorations(!overlay)
                .transparent(overlay)
                // 枠の無いウィンドウに付く影と1pxの縁を消す(オーバーレイは透明なので縁だけが浮く)
                .shadow(!overlay)
                .skip_taskbar(overlay)
                .always_on_top(overlay)
                // 画面はこの配色(prefers-color-scheme)に付いていく(renderer/src/lib/theme.ts)
                .theme(window_theme(mode, settings.theme))
                .additional_browser_args(BROWSER_ARGS)
                .on_page_load(move |window, payload| {
                    if payload.event() != PageLoadEvent::Finished {
                        return;
                    }
                    let _ = window.show();
                    if overlay {
                        // クリックを下のウィンドウに通す(操作パネルの上でだけ、画面が一時的に切る)。
                        // 表示してから掛ける。Linux(tao)は表示前のウィンドウに掛けるとpanicする
                        let _ = window.set_ignore_cursor_events(true);
                    }
                    // 新しい方を表示してから古い方を閉じる(ちらつかないように)
                    if let Some(old) = replacing.lock().unwrap().take() {
                        let _ = old.destroy();
                    }
                });
        let window = match builder.build() {
            Ok(window) => window,
            Err(error) => {
                logfile::error("ウィンドウを作れなかった", Some(&error.to_string()));
                return None;
            }
        };

        if overlay {
            set_backdrop(&window, settings.overlay_blur);
        } else if let Ok(theme) = window.theme() {
            // 「OSに合わせる」の結果は作るまで分からないので、作ってから付ける(まだ隠れている)。
            // 大きさを変えるときは、画面が追いつくまでの端にこの色が見える
            let _ = window.set_background_color(Some(background_for(theme)));
        }

        // モード切り替え中に古いウィンドウから届くイベントで取り違えないよう、
        // このウィンドウ自身のモードの項目に保存する
        let settings = Arc::clone(&self.settings);
        let hid = Arc::clone(&self.hid);
        let manager = Arc::clone(self);
        let this = window.clone();
        window.on_window_event(move |event| match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                // オーバーレイは、片手に切り取っていても両手のときの位置と大きさで保存する
                // (次に開くときも、通常ウィンドウへ引き継ぐときも両手の幅で出すため)。
                // いまのウィンドウでないもの(差し替えの途中の古いオーバーレイ)は保存しない
                let crop = match mode {
                    WindowMode::Overlay => manager.crop_of(this.label()),
                    WindowMode::Normal => Some((OverlayCrop::NONE, CropAnchor::Left)),
                };
                if let (Some((crop, anchor)), Some(bounds)) = (crop, bounds_of(&this)) {
                    settings
                        .save(patch(bounds_key(mode), json!(uncrop_bounds(bounds, crop, anchor))));
                }
            }
            WindowEvent::ThemeChanged(theme) if mode == WindowMode::Normal => {
                let _ = this.set_background_color(Some(background_for(*theme)));
            }
            // メインスレッドで来るので、閉じ終わりは待たない
            WindowEvent::Destroyed => drop(hid.close_owned_by(this.label())),
            _ => {}
        });
        Some(window)
    }
}

/// ウィンドウの配色。NoneはOSに合わせる。オーバーレイは設定によらずダーク
/// (ライトだと、後ろのぼかし(アクリル)までライトの色味になる)。
fn window_theme(mode: WindowMode, theme: ThemeMode) -> Option<Theme> {
    match (mode, theme) {
        (WindowMode::Overlay, _) | (WindowMode::Normal, ThemeMode::Dark) => Some(Theme::Dark),
        (WindowMode::Normal, ThemeMode::Light) => Some(Theme::Light),
        (WindowMode::Normal, ThemeMode::System) => None,
    }
}

/// 通常ウィンドウの背景(styles.cssの--color-groundと同じ色)。
fn background_for(theme: Theme) -> Color {
    match theme {
        Theme::Light => Color(0xff, 0xff, 0xff, 0xff),
        _ => Color(0x12, 0x15, 0x18, 0xff),
    }
}

fn bounds_key(mode: WindowMode) -> &'static str {
    match mode {
        WindowMode::Overlay => "overlayBounds",
        WindowMode::Normal => "normalBounds",
    }
}

/// ウィンドウの位置(外枠の左上)と大きさ(中身)を論理ピクセルで。最小化していればNone。
fn bounds_of(window: &WebviewWindow) -> Option<Bounds> {
    if window.is_minimized().unwrap_or(false) {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    let position = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Bounds {
        x: position.x.round() as i32,
        y: position.y.round() as i32,
        width: size.width.round() as i32,
        height: size.height.round() as i32,
    })
}

/// 各画面の作業領域(タスクバーを除いた範囲)を論理ピクセルで。主画面を先頭にする。
fn work_areas(app: &AppHandle) -> Vec<Bounds> {
    let mut monitors = app.available_monitors().unwrap_or_default();
    if let Ok(Some(primary)) = app.primary_monitor() {
        monitors.sort_by_key(|monitor| monitor.position() != primary.position());
    }
    monitors
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let position = area.position.to_logical::<f64>(scale);
            let size = area.size.to_logical::<f64>(scale);
            Bounds {
                x: position.x.round() as i32,
                y: position.y.round() as i32,
                width: size.width.round() as i32,
                height: size.height.round() as i32,
            }
        })
        .collect()
}

/// カーソルがウィンドウの中身の上にあれば、その位置(中身の左上からの論理ピクセル)。
fn cursor_in(window: &WebviewWindow) -> Option<(i32, i32)> {
    let cursor = window.cursor_position().ok()?;
    let origin = window.inner_position().ok()?;
    let size = window.inner_size().ok()?;
    let x = cursor.x - f64::from(origin.x);
    let y = cursor.y - f64::from(origin.y);
    if x < 0.0 || y < 0.0 || x >= f64::from(size.width) || y >= f64::from(size.height) {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    Some(((x / scale).round() as i32, (y / scale).round() as i32))
}

/// オーバーレイの後ろの画面をすりガラスにする(Windows 11のアクリル)。
///
/// CSSのbackdrop-filterでは、透明なウィンドウの後ろ(ほかのアプリ)はぼかせない。
/// WebViewがぼかせるのは自分の中身だけなので、OSに描いてもらう。ぼかしの強さはOSが
/// 決めるので、アプリではオン/オフしかできない。ほかのOSでは何もしない。
/// 呼ぶのはオーバーレイ(transparentで作ったウィンドウ)だけ。
fn set_backdrop(window: &WebviewWindow, on: bool) {
    #[cfg(windows)]
    {
        use tauri::window::{Effect, EffectsBuilder};
        let effects = on.then(|| EffectsBuilder::new().effect(Effect::Acrylic).build());
        if let Err(error) = window.set_effects(effects) {
            logfile::warn("背景のぼかしを切り替えられなかった", Some(&error.to_string()));
        }
    }
    #[cfg(not(windows))]
    let _ = (window, on);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn オーバーレイはいつもダーク_通常ウィンドウは設定どおり() {
        for theme in [ThemeMode::System, ThemeMode::Dark, ThemeMode::Light] {
            assert_eq!(window_theme(WindowMode::Overlay, theme), Some(Theme::Dark));
        }
        assert_eq!(window_theme(WindowMode::Normal, ThemeMode::System), None);
        assert_eq!(window_theme(WindowMode::Normal, ThemeMode::Dark), Some(Theme::Dark));
        assert_eq!(window_theme(WindowMode::Normal, ThemeMode::Light), Some(Theme::Light));
    }
}
