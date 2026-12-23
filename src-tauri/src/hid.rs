//! キーボードとのraw HID(hidapi)。
//!
//! 画面(WebView2)にはWebHIDの許可や選択ダイアログを差し込む口が無いので、HIDはRustで扱い、
//! 画面からはWebHIDと同じ形に見せる(src/renderer/src/hid/nativeHid.ts)。プロトコル(hid/vial.ts)・
//! 直列化と照合(hid/transport.ts)・接続の管理(session/)はTS側にある(docs/ARCHITECTURE.md §2)。
//!
//! ここでするのは、Vialのインターフェースの一覧・開く・閉じる・抜き差しを知らせる、と、開いたデバイスごとに
//! 2本のスレッドを動かすこと。要求の直列化・照合・タイムアウト・押下を読み続けるのはlink.rsのワーカー
//! (`hid-link-N`)、届いたレポートを受け取るのは読み取りのスレッド(`hid-read-N`)。
//! 2本のあいだは1本の受け口(mpsc)だけでつなぎ、状態は分け合わない。

use std::collections::HashMap;
use std::ffi::CString;
use std::panic::{self, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use hidapi::{DeviceInfo, HidApi, HidDevice};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter};

use crate::link::{
    CLOSED, Command, EventSink, Input, Io, MSG_LEN, Message, Report, ReportSink, SendOptions,
    SendOutcome, Worker,
};
use crate::logfile;
use crate::poll::PollSpec;

/// Vialのraw HIDインターフェース(docs/PROTOCOL.md §1)。
const VIAL_USAGE_PAGE: u16 = 0xFF60;
const VIAL_USAGE: u16 = 0x61;

/// 抜き差しを確認する間隔。hidapiには抜き差しの通知が無いので、一覧を取り直して比べる。
/// 使っていたデバイスが抜けたことは読み取りの失敗ですぐ分かるので、これは主に「挿された」ことを知るため。
const SCAN_INTERVAL: Duration = Duration::from_secs(2);
/// 読み取りスレッドが、閉じられたかを確認する間隔(ms)。閉じてからスレッドが止まるまで最長でこれだけかかる。
const READ_POLL_MS: i32 = 100;
/// 閉じるとき、送ったままの要求の応答を待つ上限。Bluetoothの往復(450ms前後)が収まる長さ。
pub const CLOSE_WAIT: Duration = Duration::from_secs(1);

/// 画面に渡すデバイスの情報。WebHIDのHIDDeviceのうち、アプリが使うところ。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidDeviceInfo {
    /// OSのデバイスパス。開くときと、同じものかを見分けるのに使う。
    pub path: String,
    pub vendor_id: u16,
    pub product_id: u16,
    /// 製品名。Bluetoothでは取れず空のことがある(docs/BLUETOOTH.md §2.6)。
    /// 画面に渡す一覧(commands.rsのhid_devices)では、空なら覚えている名前で補う。
    pub product_name: String,
    pub usage_page: u16,
    pub usage: u16,
    /// Bluetooth(BLE)で接続しているか。同じキーボードがUSBとBTの両方で見えるとき、
    /// 選ぶ画面で見分けられるようにする。
    pub bluetooth: bool,
}

impl HidDeviceInfo {
    fn from(device: &DeviceInfo) -> Self {
        let path = device.path().to_string_lossy().into_owned();
        Self {
            bluetooth: is_bluetooth_path(&path),
            path,
            vendor_id: device.vendor_id(),
            product_id: device.product_id(),
            product_name: device.product_string().unwrap_or_default().to_owned(),
            usage_page: device.usage_page(),
            usage: device.usage(),
        }
    }
}

/// デバイスのパスがBluetooth(BLE)のものか。WindowsのBLEのHIDは、パスにHID over GATTのサービス
/// (UUID 0x1812)を含む(`\\?\HID#{00001812-0000-1000-8000-00805f9b34fb}_Dev_VID&02e118_…`)。
fn is_bluetooth_path(path: &str) -> bool {
    path.to_ascii_lowercase().contains("{00001812")
}

/// 開いているデバイス1つぶん。
///
/// hidapiのデバイスは、1つのハンドルを複数のスレッドから同時に使えない(読むスレッドが
/// readで待っているあいだは書けない)。そこで**読む用と書く用に2回開く**。読む用は読み取りのスレッドが、
/// 書く用はワーカーが持つ。入力レポートはOSがハンドルごとに配る(書く用のハンドルに溜まるぶんは、
/// OSのリングバッファが古い方から捨てる)。
struct OpenDevice {
    /// 開いたウィンドウ。ウィンドウが消えたら、そのウィンドウが開いたものを閉じる。
    owner: String,
    /// ワーカーの受け口。要求・読み続ける・閉じるはここに入れる。
    inbox: Sender<Input>,
    /// 読み取りのスレッドを止める。
    stop: Arc<AtomicBool>,
}

pub struct HidBridge {
    app: AppHandle,
    /// hidapiの本体。作れなかったらNoneのまま(次に使うときに作り直す)。
    api: Mutex<Option<HidApi>>,
    /// 開いているデバイス。閉じている途中のものも、ワーカーが止まるまで残す(ワーカーが自分で消す)。
    /// **待つあいだはロックを持たない**(受け口の複製を取ってすぐ放す)。
    open: Arc<Mutex<HashMap<u32, OpenDevice>>>,
    next_handle: AtomicU32,
    /// 読み続けるものに付ける番号。止めるときに、差し替えたあとの別のものを止めないように。
    next_poll: AtomicU32,
    /// 前回取った一覧。抜き差しはこれとの差で知らせる。まだ一度も取っていなければNone。
    known: Mutex<Option<Vec<HidDeviceInfo>>>,
    /// 抜き差しを確認するスレッドを、間隔を待たずに起こす。
    rescan: Mutex<Option<Sender<()>>>,
}

impl HidBridge {
    pub fn new(app: AppHandle) -> Arc<Self> {
        Arc::new(Self {
            app,
            api: Mutex::new(None),
            open: Arc::default(),
            next_handle: AtomicU32::new(1),
            next_poll: AtomicU32::new(1),
            known: Mutex::new(None),
            rescan: Mutex::new(None),
        })
    }

    /// 抜き差しを確認するスレッドを動かす。挿されたら`hid-connect`、
    /// 抜かれたら`hid-disconnect`を全部のウィンドウに送る(中身はHidDeviceInfo)。
    pub fn start_monitor(self: &Arc<Self>) {
        let (sender, receiver) = mpsc::channel();
        *self.rescan.lock().unwrap() = Some(sender);
        let bridge = Arc::clone(self);
        thread::Builder::new()
            .name("hid-monitor".into())
            .spawn(move || {
                loop {
                    bridge.devices();
                    match receiver.recv_timeout(SCAN_INTERVAL) {
                        Ok(()) | Err(RecvTimeoutError::Timeout) => {
                            // 続けて届いた起こす合図は、1回ぶんで足りる
                            while receiver.try_recv().is_ok() {}
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .expect("hid-monitorのスレッドを作れなかった");
    }

    /// いま接続されているVialのインターフェースの一覧を返す。前回との差は抜き差しとして知らせる。
    pub fn devices(&self) -> Vec<HidDeviceInfo> {
        let list = self.scan();
        self.notify_changes(&list);
        list
    }

    fn scan(&self) -> Vec<HidDeviceInfo> {
        let mut api = self.api.lock().unwrap();
        let Some(api) = ensure_api(&mut api) else {
            return Vec::new();
        };
        if let Err(error) = api.refresh_devices() {
            logfile::warn("HIDの一覧を取り直せなかった", Some(&error.to_string()));
        }
        let mut list: Vec<HidDeviceInfo> = api
            .device_list()
            .filter(|d| d.usage_page() == VIAL_USAGE_PAGE && d.usage() == VIAL_USAGE)
            .map(HidDeviceInfo::from)
            .collect();
        list.sort_by(|a, b| a.path.cmp(&b.path));
        list.dedup_by(|a, b| a.path == b.path);
        list
    }

    fn notify_changes(&self, list: &[HidDeviceInfo]) {
        let mut known = self.known.lock().unwrap();
        // 初回は比べる相手が無い(起動時に挿さっていたものは「挿された」として知らせない)
        let Some(previous) = known.replace(list.to_vec()) else { return };
        for gone in previous.iter().filter(|d| !list.iter().any(|now| now.path == d.path)) {
            let _ = self.app.emit("hid-disconnect", gone);
        }
        for added in list.iter().filter(|d| !previous.iter().any(|old| old.path == d.path)) {
            let _ = self.app.emit("hid-connect", added);
        }
    }

    /// デバイスを開き、読み取りのスレッドとワーカーを動かす。閉じるときに使う番号を返す。
    /// 自分宛てでない入力レポート(WebHIDの形で書いたものへの応答・ほかのアプリ宛て)は`on_report`に流す。
    pub fn open(
        &self,
        owner: &str,
        path: &str,
        on_report: Channel<Vec<u8>>,
    ) -> Result<u32, String> {
        let c_path = CString::new(path).map_err(|_| "デバイスのパスが正しくない".to_owned())?;
        let (reader, writer) = {
            let mut api = self.api.lock().unwrap();
            let api = ensure_api(&mut api).ok_or("HIDを使えない")?;
            let reader = api.open_path(&c_path).map_err(|e| e.to_string())?;
            let writer = api.open_path(&c_path).map_err(|e| e.to_string())?;
            (reader, writer)
        };
        let handle = self.next_handle.fetch_add(1, Ordering::Relaxed);
        let stop = Arc::new(AtomicBool::new(false));
        let (inbox, receiver) = mpsc::channel();
        let rescan = self.rescan.lock().unwrap().clone();
        let (reading, reports) = (Arc::clone(&stop), inbox.clone());
        thread::Builder::new()
            .name(format!("hid-read-{handle}"))
            .spawn(move || read_loop(&reader, &reports, &reading, rescan))
            .map_err(|e| e.to_string())?;
        let unclaimed: ReportSink = Box::new(move |data| on_report.send(data).is_ok());
        let io = HidIo { inbox: receiver, writer };
        if let Err(error) = spawn_worker(handle, io, unclaimed, Arc::clone(&self.open)) {
            stop.store(true, Ordering::Relaxed);
            return Err(error.to_string());
        }
        self.open
            .lock()
            .unwrap()
            .insert(handle, OpenDevice { owner: owner.to_owned(), inbox, stop });
        Ok(handle)
    }

    /// ワーカーの受け口の複製。ロックはすぐ放す(待つあいだ持たない)。
    fn inbox(&self, handle: u32) -> Option<Sender<Input>> {
        self.open.lock().unwrap().get(&handle).map(|device| device.inbox.clone())
    }

    /// 1つ送って、照合に合う応答を待つ。待つのでメインスレッドから呼ばない(commands.rsはspawn_blockingで呼ぶ)。
    pub fn send(&self, handle: u32, request: Message, options: SendOptions) -> SendOutcome {
        let closed = || SendOutcome::Failed { message: CLOSED.to_owned() };
        let Some(inbox) = self.inbox(handle) else { return closed() };
        let (reply, outcome) = mpsc::channel();
        if inbox.send(Input::Command(Command::Send { request, options, reply })).is_err() {
            return closed();
        }
        // ワーカーは必ず答えるか、止まってSenderを捨てる(そのときはErrで戻る)
        outcome.recv().unwrap_or_else(|_| closed())
    }

    /// 1つのレポートを書く(WebHIDの形のsendReport)。先頭の1バイトはレポートID(Vialは0)。
    /// ワーカーのキューに並べるので、ほかの要求とは重ならない。
    pub fn write(&self, handle: u32, data: &[u8]) -> Result<(), String> {
        let body = data.get(1..).unwrap_or_default();
        let message = crate::link::to_message(body).ok_or("レポートが32バイトを超えている")?;
        let inbox = self.inbox(handle).ok_or(CLOSED)?;
        let (reply, result) = mpsc::channel();
        inbox
            .send(Input::Command(Command::WriteRaw { data: message, reply }))
            .map_err(|_| CLOSED.to_owned())?;
        result.recv().unwrap_or_else(|_| Err(CLOSED.to_owned()))
    }

    /// 読み続ける(押下)。読み続けているものがあれば差し替える。止めるときに使う番号を返す。待たない。
    pub fn start_polling(
        &self,
        handle: u32,
        spec: PollSpec,
        sink: EventSink,
    ) -> Result<u32, String> {
        let inbox = self.inbox(handle).ok_or(CLOSED)?;
        let id = self.next_poll.fetch_add(1, Ordering::Relaxed);
        inbox
            .send(Input::Command(Command::StartPolling { id, spec, sink }))
            .map_err(|_| CLOSED.to_owned())?;
        Ok(id)
    }

    /// 読み続けるのをやめる。もう差し替えたあと(番号が違う)なら何もしない。待たない。
    pub fn stop_polling(&self, handle: u32, id: u32) {
        if let Some(inbox) = self.inbox(handle) {
            let _ = inbox.send(Input::Command(Command::StopPolling { id }));
        }
    }

    /// 閉じる。送ったままの要求の応答を待ってから(上限CLOSE_WAIT)戻る。待つのでメインスレッドから呼ばない。
    pub fn close(&self, handle: u32) {
        let done = self.open.lock().unwrap().get(&handle).map(request_close);
        wait_closed(done.into_iter().collect(), CLOSE_WAIT);
    }

    /// ウィンドウが閉じたときに、そのウィンドウが開いていたデバイスを閉じる。閉じ終わりを待つ受け口を返す
    /// (待つかどうかは呼んだ側が決める。ウィンドウのイベントはメインスレッドで来るので、そこでは待たない)。
    /// 画面が閉じずに終わっても(エラーやリロード)、ハンドルが残り続けないようにするため。
    /// 閉じている途中のもの(画面がhid_closeを呼んだあと)も含めるので、モードの切り替えでは
    /// 古いウィンドウのハンドルが本当に閉じるまで待てる。
    pub fn close_owned_by(&self, owner: &str) -> Vec<Receiver<()>> {
        let open = self.open.lock().unwrap();
        open.values().filter(|device| device.owner == owner).map(request_close).collect()
    }
}

/// 読み取りのスレッドを止め、ワーカーに閉じるよう頼む。ワーカーが閉じ終わったら知らせる受け口を返す。
/// 閉じている途中のものにもう一度頼んでもよい(知らせる先が増えるだけ)。
fn request_close(device: &OpenDevice) -> Receiver<()> {
    // 読み取りのスレッドはREAD_POLL_MS以内に気付いて止まり、読む用のハンドルを閉じる
    device.stop.store(true, Ordering::Relaxed);
    let (reply, done) = mpsc::channel();
    let _ = device.inbox.send(Input::Command(Command::Close { reply: Some(reply) }));
    done
}

/// 閉じ終わるのを、全部まとめて上限まで待つ。ワーカーがもういなければ(Senderが捨てられた)すぐ戻る。
pub fn wait_closed(done: Vec<Receiver<()>>, limit: Duration) {
    let deadline = Instant::now() + limit;
    for receiver in done {
        let _ = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()));
    }
}

/// ワーカーのスレッドを動かす。内部のエラー(panic)で止まっても、読み続けている画面と待っている要求には
/// 失敗を知らせる(知らせないと、画面は応答が途切れたことにも気付かない)。
/// 止まったら、開いているデバイスの一覧から自分を消し、書く用のハンドルを閉じてから、閉じ終わりを知らせる。
fn spawn_worker(
    handle: u32,
    io: HidIo,
    unclaimed: ReportSink,
    open: Arc<Mutex<HashMap<u32, OpenDevice>>>,
) -> std::io::Result<()> {
    thread::Builder::new().name(format!("hid-link-{handle}")).spawn(move || {
        let mut worker = Worker::new(io, Some(unclaimed));
        let replies = match panic::catch_unwind(AssertUnwindSafe(|| worker.run())) {
            Ok(replies) => replies,
            Err(_) => {
                worker.abandon("内部のエラーで止まった(ログを見てください)");
                Vec::new()
            }
        };
        // 一覧から消すのが先(消したあとに来た要求は「開かれていない」で返る)。ロックはすぐ放す
        let device = open.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&handle);
        if let Some(device) = device {
            device.stop.store(true, Ordering::Relaxed);
        }
        drop(worker); // 書く用のハンドルを閉じてから知らせる
        for reply in replies {
            let _ = reply.send(());
        }
    })?;
    Ok(())
}

/// 本物のデバイスとの口(link.rsのIo)。
struct HidIo {
    inbox: Receiver<Input>,
    writer: HidDevice,
}

impl Io for HidIo {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn recv(&mut self, deadline: Option<Instant>) -> Option<Input> {
        // 応答が届けば、タイマーの刻みに関係なくすぐ起きる。時間切れの側だけ、Windowsでは最大15.6msほど遅れる
        // ことがある(タイムアウトは200ms以上なので構わない)
        let result = match deadline {
            None => self.inbox.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(deadline) => {
                self.inbox.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            }
        };
        match result {
            Ok(input) => Some(input),
            Err(RecvTimeoutError::Timeout) => None,
            // 送り手がみな消えた(閉じた)
            Err(RecvTimeoutError::Disconnected) => {
                Some(Input::Command(Command::Close { reply: None }))
            }
        }
    }

    fn sleep_until(&mut self, at: Instant) {
        // thread::sleepはWindows 10(1803以降)では高精度のタイマーで待つ。recv_timeoutのタイマーは
        // システムの刻み(15.6ms)に丸められることがあり、最小化中はとくに戻せないので、間隔はこちらで待つ
        let now = Instant::now();
        if at > now {
            thread::sleep(at - now);
        }
    }

    fn write(&mut self, data: &Message) -> Result<(), String> {
        // 先頭にレポートID(Vialは0)
        let mut report = [0u8; MSG_LEN + 1];
        report[1..].copy_from_slice(data);
        self.writer.write(&report).map(|_| ()).map_err(|e| e.to_string())
    }
}

/// hidapiの本体を用意する。作れなければログに残してNone。
fn ensure_api(api: &mut Option<HidApi>) -> Option<&mut HidApi> {
    if api.is_none() {
        match HidApi::new() {
            Ok(created) => *api = Some(created),
            Err(error) => logfile::warn("HIDを初期化できなかった", Some(&error.to_string())),
        }
    }
    api.as_mut()
}

/// 届いた入力レポートを、受け取った時刻を添えてワーカーに渡す。読めなくなったら(抜かれた)それを伝えて終わる。
fn read_loop(
    reader: &HidDevice,
    inbox: &Sender<Input>,
    stop: &AtomicBool,
    rescan: Option<Sender<()>>,
) {
    // BluetoothのVialはレポートID込みで33バイトになる(docs/BLUETOOTH.md §2.6)。余裕を持たせる
    let mut buffer = [0u8; 64];
    while !stop.load(Ordering::Relaxed) {
        match reader.read_timeout(&mut buffer, READ_POLL_MS) {
            Ok(0) => {}
            Ok(length) => {
                let report =
                    Report { at: Instant::now(), data: strip_report_id(&buffer[..length]) };
                if inbox.send(Input::Report(report)).is_err() {
                    break; // ワーカーが止まった
                }
            }
            Err(error) => {
                let _ = inbox.send(Input::ReadFailed(error.to_string()));
                // 抜かれたか、デバイスが消えた。次の確認を待たずに一覧を取り直して画面に知らせる
                // (画面はすぐに切断して再接続を始める)
                if let Some(rescan) = &rescan {
                    let _ = rescan.send(());
                }
                break;
            }
        }
    }
}

/// 先頭にレポートIDの0が付いていたら外す。WebHIDと同じく、中身の32バイトだけを画面に渡す。
fn strip_report_id(data: &[u8]) -> Vec<u8> {
    match data {
        [0, rest @ ..] if rest.len() == MSG_LEN => rest.to_vec(),
        _ => data.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bluetoothのパスを見分ける() {
        assert!(is_bluetooth_path(
            r"\\?\HID#{00001812-0000-1000-8000-00805F9B34FB}_Dev_VID&02e118_PID&0001&Col03#9&1"
        ));
        assert!(!is_bluetooth_path(r"\\?\HID#VID_E118&PID_0001&MI_01#8&2"));
    }

    #[test]
    fn 先頭のレポート_id_は外す() {
        let mut with_id = vec![0u8];
        with_id.extend([0xFE; MSG_LEN]);
        assert_eq!(strip_report_id(&with_id), vec![0xFE; MSG_LEN]);
        // 32バイトちょうどならそのまま(先頭が0でも中身の一部)
        let mut plain = vec![0u8; MSG_LEN];
        plain[1] = 0x03;
        assert_eq!(strip_report_id(&plain), plain);
    }
}
