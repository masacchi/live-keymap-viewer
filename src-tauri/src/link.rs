//! 1つのデバイスへの要求を、1本のキューで1つずつ送る(デスクトップ版)。
//!
//! ファームは応答に要求IDを持たない(docs/PROTOCOL.md §7)。そこで、画面から頼まれた要求
//! (読み込み・読み直し・アンロック)と、押下を読み続ける要求(poll.rs)を、1つのワーカーが順に送る。
//! 直列化・タイムアウト・応答の照合・往復時間に合わせたタイムアウトの延長・諦めた要求への遅れた応答を
//! 捨てる処理はここにある(画面のhid/transport.tsのWebHidTransportと同じ決まり。ブラウザではそちらが動く)。
//!
//! ワーカーはスレッド1本で、状態を他と分け合わない(ロックが無い)。外とは`Input`の届く1本の受け口
//! (mpsc)でだけやり取りする。読み取りのスレッド(hid.rs)が届いた応答を、コマンド(commands.rs)が
//! 要求を、同じ受け口に入れる。デバイスとの口(`Io`)はhid.rsが本物を、テストが偽物を渡す。
//!
//! プロトコルの意味は知らない。「先頭の何バイトが要求と同じなら自分宛て」(echo)と、
//! 「応答が変わったら知らせる」(poll.rs)だけを扱う。

use std::collections::VecDeque;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::poll::{PollEvent, PollSpec, Poller};

/// Vialのレポートの長さ。
pub const MSG_LEN: usize = 32;
pub type Message = [u8; MSG_LEN];

/// 諦めた要求への応答が、あとから届くかもしれない窓。これを過ぎても届かなければ、要求ごと失われたとみなす。
pub const STALE_RESPONSE_WINDOW: Duration = Duration::from_secs(2);
/// タイムアウトを往復時間の何倍にするか。往復は揺れる(Bluetoothは実測444〜488ms)ので余裕を持たせる。
pub const TIMEOUT_PER_ROUND_TRIP: f64 = 3.0;
/// 往復時間から決めるタイムアウトの上限。これ以上待っても答えないものは、答えないとみなす。
pub const MAX_ADAPTIVE_TIMEOUT: Duration = Duration::from_secs(2);
/// 往復時間が短くなったときに、覚えている値を寄せる割合。長くなったときはすぐにその値にする。
const ROUND_TRIP_DECAY: f64 = 0.1;
/// 遅い接続での裏の確認(pace)が、押下を読むのを待つ上限。読めていなくても、確認が止まったままにならないように。
pub const PACE_TIMEOUT: Duration = Duration::from_secs(2);

/// 閉じたあとに届いた要求への答え。
pub const CLOSED: &str = "デバイスが開かれていない";

/// 届いた入力レポートと、受け取った時刻(読み取りのスレッドが付ける)。
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub at: Instant,
    pub data: Vec<u8>,
}

/// ワーカーの受け口に届くもの。
pub enum Input {
    Report(Report),
    /// 読み取りに失敗した(抜かれた・デバイスが消えた)。
    ReadFailed(String),
    Command(Command),
}

/// 読み続けている応答の行き先(TauriのChannel)。falseを返したら受け取る画面がもういない。
pub type EventSink = Box<dyn FnMut(PollEvent) -> bool + Send>;
/// 自分宛てでない入力レポートの行き先(WebHIDの形のinputreport。hid_openのChannel)。
pub type ReportSink = Box<dyn FnMut(Vec<u8>) -> bool + Send>;

pub enum Command {
    /// 1つ送って、照合に合う応答を返す。
    Send { request: Message, options: SendOptions, reply: Sender<SendOutcome> },
    /// 書くだけ(WebHIDの形のsendReport)。応答は自分宛てでないものとしてReportSinkへ流れる。
    WriteRaw { data: Message, reply: Sender<Result<(), String>> },
    /// 読み続ける。読み続けているものがあれば差し替える。
    StartPolling { id: u32, spec: PollSpec, sink: EventSink },
    /// 読み続けるのをやめる。idが違えば(もう差し替えたあとなら)何もしない。
    StopPolling { id: u32 },
    /// 閉じる。送ったままの要求があれば、その応答(か時間切れ)を待ってから終わる。終わったらreplyに知らせる。
    Close { reply: Option<Sender<()>> },
}

/// 1回の要求の決まり(画面のSendOptions。hid/transport.ts)。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SendOptions {
    /// 待つ時間の最低値(ms)。往復が遅ければ往復×3(上限2秒)まで延ばす。
    pub timeout_ms: u64,
    /// 投げる回数。
    pub retries: u32,
    /// 応答の先頭のこのバイト数が要求と同じなら自分宛て。0なら照合しない(0xFE系は応答に要求が残らない)。
    pub echo: u8,
    /// 読み続けている応答をこの回数読んでから送る(遅い接続での裏の確認)。0なら待たない。
    #[serde(default)]
    pub pace: u8,
}

impl SendOptions {
    /// 画面から来た値を範囲に収める。
    pub fn sanitized(self) -> Self {
        Self {
            timeout_ms: self.timeout_ms.clamp(1, 10_000),
            retries: self.retries.clamp(1, 50),
            echo: self.echo.min(MSG_LEN as u8),
            pace: self.pace.min(16),
        }
    }
}

/// 1回の要求の結果(hid/nativeHid.tsのNativeSendOutcome)。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SendOutcome {
    #[serde(rename_all = "camelCase")]
    Ok { data: Vec<u8>, round_trip_ms: Option<f64> },
    /// 時間切れ。相手が詰まっているだけかもしれない(画面はTransportErrorにする)。
    #[serde(rename_all = "camelCase")]
    Timeout { round_trip_ms: Option<f64> },
    /// 書けない・読めない・閉じた。待っても直らない(画面はTransportErrorでないErrorにする)。
    Failed { message: String },
}

/// 画面から来たバイト列を32バイトに詰める。長すぎればNone。
pub fn to_message(bytes: &[u8]) -> Option<Message> {
    let mut message = [0; MSG_LEN];
    message.get_mut(..bytes.len())?.copy_from_slice(bytes);
    Some(message)
}

/// 応答が、この要求へのものか。応答の先頭のechoバイトが要求と同じなら自分宛て。
///
/// raw HIDの入力レポートは、そのHIDを開いている全プロセスに配られる(Vialを開いたままだと、Vial宛ての
/// 応答も届く)。VIAコマンドはファームがdata[0]にコマンドIDを残すので、それで見分ける(docs/PROTOCOL.md §2)。
pub fn matches(request: &Message, response: &[u8], echo: u8) -> bool {
    let echo = usize::from(echo).min(MSG_LEN);
    response.get(..echo).is_some_and(|head| head == &request[..echo])
}

/// リンクを開いてからの時刻(ms)。画面に渡す時刻はこれ。
pub fn ms_since(epoch: Instant, at: Instant) -> f64 {
    at.saturating_duration_since(epoch).as_secs_f64() * 1000.0
}

/// 覚えている往復時間。長くなったらすぐその値に、短くなったら1割ずつ寄せる
/// (一瞬の詰まりで延びたタイムアウトは、速い応答が続くうちに戻る)。
#[derive(Debug, Default)]
pub struct RoundTrip {
    ms: Option<f64>,
}

impl RoundTrip {
    pub fn record(&mut self, sample: Duration) {
        let sample = sample.as_secs_f64() * 1000.0;
        self.ms = Some(match self.ms {
            Some(current) if sample < current => current + (sample - current) * ROUND_TRIP_DECAY,
            _ => sample,
        });
    }

    pub fn ms(&self) -> Option<f64> {
        self.ms
    }

    /// 実際に待つ時間。呼び出し側の値を最低にして、往復が遅ければ往復時間の3倍まで延ばす(上限2秒)。
    /// 測っていなければ(答えないデバイス)延ばさない。
    pub fn timeout_for(&self, requested: Duration) -> Duration {
        let Some(ms) = self.ms else { return requested };
        let adaptive =
            Duration::from_secs_f64(ms * TIMEOUT_PER_ROUND_TRIP / 1000.0).min(MAX_ADAPTIVE_TIMEOUT);
        requested.max(adaptive)
    }
}

/// タイムアウトで諦めた要求(送った時刻, 諦めた時刻)。この数だけ、届いた応答を捨てる。
///
/// 諦めた要求への応答が遅れて届くと、送り直した要求の応答として受け取ってしまい、以後ずっと
/// 1回ずつずれる(docs/BLUETOOTH.md §3)。同じコマンドなので照合では弾けない。応答は送った順に
/// 返るので、諦めた数だけ捨てれば並びが戻る。
#[derive(Debug, Default)]
pub struct StaleResponses {
    abandoned: VecDeque<(Instant, Instant)>,
}

impl StaleResponses {
    pub fn push(&mut self, sent_at: Instant, abandoned_at: Instant) {
        self.abandoned.push_back((sent_at, abandoned_at));
    }

    /// atに届いた応答が諦めた要求へのものなら、その要求を送った時刻を返す(応答は捨てる)。
    /// 最後に諦めてから窓を過ぎていたら、応答ごと失われたとみなして数え直し、Noneを返す。
    pub fn take(&mut self, at: Instant) -> Option<Instant> {
        let &(_, latest) = self.abandoned.back()?;
        if at.saturating_duration_since(latest) <= STALE_RESPONSE_WINDOW {
            return self.abandoned.pop_front().map(|(sent_at, _)| sent_at);
        }
        self.abandoned.clear();
        None
    }
}

/// デバイスとの口。hid.rsが本物(hidapiとmpsc)を、テストが時計を進めるだけの偽物を渡す。
pub trait Io {
    fn now(&self) -> Instant;
    /// deadlineまで待って、届いたものを1つ返す。deadlineがNoneなら届くまで待つ。来なければNone。
    /// 送り手がすべていなくなったら`Command::Close`を返す。
    fn recv(&mut self, deadline: Option<Instant>) -> Option<Input>;
    /// atまで眠る(読み続けるときの間隔)。このあいだに届いたものは、次のrecvで受け取る。
    fn sleep_until(&mut self, at: Instant);
    /// 32バイトの要求を書く。
    fn write(&mut self, data: &Message) -> Result<(), String>;
}

enum Job {
    Send { request: Message, options: SendOptions, reply: Sender<SendOutcome> },
    Raw { data: Message, reply: Sender<Result<(), String>> },
}

impl Job {
    fn pace(&self) -> u8 {
        match self {
            Job::Send { options, .. } => options.pace,
            Job::Raw { .. } => 0,
        }
    }
}

/// 1回の要求(送り直しを含む)の結果。
enum Exchange {
    Answered(Report),
    TimedOut,
    Failed(String),
    /// 閉じるよう頼まれた。結果は使わない。
    Closed,
}

pub struct Worker<I: Io> {
    io: I,
    /// 画面に渡す時刻の原点。
    epoch: Instant,
    round_trip: RoundTrip,
    stale: StaleResponses,
    queue: VecDeque<Job>,
    poll: Option<Poller>,
    /// 読み続けている応答を読めた回数(paceに使う)。
    reads: u64,
    /// 最後にpaceの付いた要求を送ったときのreads。
    paced_reads: u64,
    /// 先頭のpaceの付いた要求が、読むのを待ち始めた時刻。
    pace_since: Option<Instant>,
    unclaimed: Option<ReportSink>,
    /// 書けない・読めないと分かったときの理由。以後の要求はすぐこれで失敗させる。
    broken: Option<String>,
    closing: bool,
    close_replies: Vec<Sender<()>>,
}

impl<I: Io> Worker<I> {
    pub fn new(io: I, unclaimed: Option<ReportSink>) -> Self {
        let epoch = io.now();
        Self {
            io,
            epoch,
            round_trip: RoundTrip::default(),
            stale: StaleResponses::default(),
            queue: VecDeque::new(),
            poll: None,
            reads: 0,
            paced_reads: 0,
            pace_since: None,
            unclaimed,
            broken: None,
            closing: false,
            close_replies: Vec::new(),
        }
    }

    /// 閉じるよう頼まれるまで回す。閉じ終わったら知らせる先を返す(ハンドルを閉じてから知らせるため)。
    pub fn run(&mut self) -> Vec<Sender<()>> {
        loop {
            self.drain();
            if self.closing {
                self.abandon(CLOSED);
                return std::mem::take(&mut self.close_replies);
            }
            let now = self.io.now();
            if let Some(job) = self.next_job(now) {
                self.run_job(job);
                continue;
            }
            if let Some(due) = self.poll.as_ref().map(|poll| poll.next_at) {
                if now >= due {
                    self.run_poll();
                } else {
                    let wake = self.pace_deadline().map_or(due, |deadline| deadline.min(due));
                    self.io.sleep_until(wake);
                }
                continue;
            }
            // 何もしていない。次のものが届くまで待つ
            if let Some(input) = self.io.recv(None) {
                self.accept(input);
            }
        }
    }

    /// 内部のエラー(panic)などで止まるとき。読み続けている先と、待っている要求に失敗を知らせる。
    pub fn abandon(&mut self, message: &str) {
        self.fail_polling(message);
        for job in self.queue.drain(..) {
            match job {
                Job::Send { reply, .. } => {
                    let _ = reply.send(SendOutcome::Failed { message: message.to_owned() });
                }
                Job::Raw { reply, .. } => {
                    let _ = reply.send(Err(message.to_owned()));
                }
            }
        }
    }

    /// 届いているものを待たずに片付ける。
    fn drain(&mut self) {
        while !self.closing {
            let now = self.io.now();
            let Some(input) = self.io.recv(Some(now)) else { break };
            self.accept(input);
        }
    }

    /// 要求を待っていないときに届いたものを受け取る。
    fn accept(&mut self, input: Input) {
        match input {
            Input::Command(command) => self.accept_command(command),
            Input::Report(report) => {
                // 諦めた要求への応答なら、往復時間だけ測って捨てる
                if let Some(sent_at) = self.stale.take(report.at) {
                    self.round_trip.record(report.at.saturating_duration_since(sent_at));
                } else {
                    self.forward(report.data);
                }
            }
            Input::ReadFailed(error) => {
                let message = format!("デバイスから読めなかった: {error}");
                self.break_down(message);
            }
        }
    }

    fn accept_command(&mut self, command: Command) {
        match command {
            Command::Send { request, options, reply } => {
                self.queue.push_back(Job::Send { request, options, reply });
            }
            Command::WriteRaw { data, reply } => self.queue.push_back(Job::Raw { data, reply }),
            Command::StartPolling { id, spec, sink } => {
                let mut poller = Poller::new(id, spec, sink, self.io.now());
                if let Some(message) = &self.broken {
                    poller.failed(message);
                } else {
                    self.poll = Some(poller);
                }
            }
            Command::StopPolling { id } => {
                if self.poll.as_ref().is_some_and(|poll| poll.id == id) {
                    self.poll = None;
                }
            }
            Command::Close { reply } => {
                self.closing = true;
                self.close_replies.extend(reply);
            }
        }
    }

    /// 自分宛てでない入力レポートを、WebHIDの形の受け口へ流す。
    fn forward(&mut self, data: Vec<u8>) {
        if let Some(sink) = self.unclaimed.as_mut()
            && !sink(data)
        {
            self.unclaimed = None;
        }
    }

    /// 次に送る要求。paceの付いた要求は、読み続けているあいだは、その回数読むまで(上限PACE_TIMEOUT)待たせる。
    fn next_job(&mut self, now: Instant) -> Option<Job> {
        let pace = self.queue.front()?.pace();
        if pace > 0 && self.poll.is_some() {
            let since = *self.pace_since.get_or_insert(now);
            let short = self.reads < self.paced_reads + u64::from(pace);
            if short && now.saturating_duration_since(since) < PACE_TIMEOUT {
                return None;
            }
        }
        self.pace_since = None;
        if pace > 0 {
            self.paced_reads = self.reads;
        }
        self.queue.pop_front()
    }

    fn pace_deadline(&self) -> Option<Instant> {
        self.pace_since.map(|since| since + PACE_TIMEOUT)
    }

    fn run_job(&mut self, job: Job) {
        match job {
            Job::Send { request, options, reply } => {
                let timeout = Duration::from_millis(options.timeout_ms);
                let outcome = match self.exchange(&request, options.echo, timeout, options.retries)
                {
                    Exchange::Answered(report) => {
                        SendOutcome::Ok { data: report.data, round_trip_ms: self.round_trip.ms() }
                    }
                    Exchange::TimedOut => {
                        SendOutcome::Timeout { round_trip_ms: self.round_trip.ms() }
                    }
                    Exchange::Failed(message) => SendOutcome::Failed { message },
                    Exchange::Closed => SendOutcome::Failed { message: CLOSED.to_owned() },
                };
                let _ = reply.send(outcome);
            }
            Job::Raw { data, reply } => {
                let result = match self.broken.clone() {
                    Some(message) => Err(message),
                    None => self.io.write(&data).map_err(|error| {
                        let message = format!("デバイスに書き込めなかった: {error}");
                        self.break_down(message.clone());
                        message
                    }),
                };
                let _ = reply.send(result);
            }
        }
    }

    fn run_poll(&mut self) {
        let Some(poll) = self.poll.as_ref() else { return };
        let (id, request, echo, timeout, retries) =
            (poll.id, poll.request, poll.echo, poll.timeout, poll.retries);
        let started = self.io.now();
        let result = self.exchange(&request, echo, timeout, retries);
        if matches!(result, Exchange::Answered(_)) {
            self.reads += 1;
        }
        let now = self.io.now();
        let (epoch, round_trip) = (self.epoch, self.round_trip.ms());
        // 読んでいるあいだに止められた・差し替えられたら、結果は使わない
        let Some(poll) = self.poll.as_mut().filter(|poll| poll.id == id) else { return };
        match result {
            Exchange::Answered(report) => poll.answered(started, report, round_trip, epoch),
            Exchange::TimedOut => poll.timed_out(now, epoch),
            // 読み続けている先には、break_downが知らせて捨てている
            Exchange::Failed(_) | Exchange::Closed => return,
        }
        poll.flush_stats(now, round_trip, epoch);
        if poll.closed {
            self.poll = None;
        }
    }

    /// 1つ送って、照合に合う応答を待つ。時間切れなら送り直す(retries回まで)。
    ///
    /// 待っているあいだに届いたコマンドはキューに積むだけで、いまの要求は追い越さない。
    /// 閉じるよう頼まれたら、いま送ったものの応答(か時間切れ)までは待ち、送り直さない。
    fn exchange(
        &mut self,
        request: &Message,
        echo: u8,
        timeout: Duration,
        retries: u32,
    ) -> Exchange {
        for _ in 0..retries.max(1) {
            if self.closing {
                return Exchange::Closed;
            }
            if let Some(message) = &self.broken {
                return Exchange::Failed(message.clone());
            }
            let sent_at = self.io.now();
            if let Err(error) = self.io.write(request) {
                let message = format!("デバイスに書き込めなかった: {error}");
                self.break_down(message.clone());
                return Exchange::Failed(message);
            }
            let mut deadline = sent_at + self.round_trip.timeout_for(timeout);
            loop {
                let Some(input) = self.io.recv(Some(deadline)) else {
                    // 時間切れ。応答はあとから届くかもしれないので、届いたら捨てて並びを戻す
                    self.stale.push(sent_at, self.io.now());
                    break;
                };
                match input {
                    Input::Report(report) => {
                        if let Some(stale_sent_at) = self.stale.take(report.at) {
                            // 諦めた要求への応答。往復時間が分かったので、いま待っている期限を延ばす
                            self.round_trip
                                .record(report.at.saturating_duration_since(stale_sent_at));
                            deadline = deadline.max(sent_at + self.round_trip.timeout_for(timeout));
                            continue;
                        }
                        if !matches(request, &report.data, echo) {
                            self.forward(report.data); // ほかのアプリ宛て。捨てて待ち続ける
                            continue;
                        }
                        self.round_trip.record(report.at.saturating_duration_since(sent_at));
                        if self.closing {
                            return Exchange::Closed;
                        }
                        return Exchange::Answered(report);
                    }
                    Input::ReadFailed(error) => {
                        let message = format!("デバイスから読めなかった: {error}");
                        self.break_down(message.clone());
                        return Exchange::Failed(message);
                    }
                    Input::Command(command) => self.accept_command(command),
                }
            }
        }
        if self.closing { Exchange::Closed } else { Exchange::TimedOut }
    }

    /// 書けない・読めないと分かった。読み続けている先に知らせ、以後の要求はすぐ失敗させる。
    fn break_down(&mut self, message: String) {
        self.fail_polling(&message);
        self.broken = Some(message);
    }

    fn fail_polling(&mut self, message: &str) {
        if let Some(mut poll) = self.poll.take() {
            poll.failed(message);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{self, Receiver};
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::poll::{FAST_INTERVAL, StatsBatch};

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    const MATRIX: [u8; 2] = [0x02, 0x03];

    fn message(bytes: &[u8]) -> Message {
        to_message(bytes).unwrap()
    }

    /// 時計を進めるだけの偽のデバイス。書かれた要求に、ファームと同じく「要求の上に押下を書いて」答える。
    ///
    /// 時刻は`base + t`。recv / sleep_untilは、待つ代わりに時計をそこまで進める。
    /// 台本(`inbox`)には、届く時刻と中身(コマンド・応答)を並べる。応答は送った順に返す(実機と同じ)。
    struct FakeIo {
        base: Instant,
        t: Duration,
        inbox: Vec<(Duration, u64, Input)>,
        seq: u64,
        /// 応答を返すまでの時間。
        latency: Duration,
        /// 次の1往復だけ、さらにこれだけ遅らせる(詰まりの再現)。
        stall_next: Duration,
        /// この数だけ、応答を返さない(要求ごと失われた・答えないデバイス)。
        drop_next: usize,
        /// 何番目(0から)の書き込みの応答を、さらにどれだけ遅らせるか(詰まりの再現)。
        stalls: Vec<(usize, Duration)>,
        /// 書き込みを失敗させる(ケーブルが抜けた)。
        write_error: Option<String>,
        /// (この時刻から, data[2]に入る押下)。応答を作る時点で最後のもの。
        matrix: Vec<(Duration, u8)>,
        last_response: Duration,
        writes: Vec<(Duration, Message)>,
    }

    impl FakeIo {
        fn new() -> Self {
            Self {
                base: Instant::now(),
                t: Duration::ZERO,
                inbox: Vec::new(),
                seq: 0,
                latency: ms(1),
                stall_next: Duration::ZERO,
                drop_next: 0,
                stalls: Vec::new(),
                write_error: None,
                matrix: Vec::new(),
                last_response: Duration::ZERO,
                writes: Vec::new(),
            }
        }

        fn schedule(&mut self, at: Duration, input: Input) {
            self.seq += 1;
            self.inbox.push((at, self.seq, input));
        }

        fn command(&mut self, at: Duration, command: Command) {
            self.schedule(at, Input::Command(command));
        }

        fn close_at(&mut self, at: Duration) {
            self.command(at, Command::Close { reply: None });
        }

        fn pressed_at(&mut self, at: Duration, value: u8) {
            self.matrix.push((at, value));
        }

        fn matrix_now(&self) -> u8 {
            self.matrix.iter().rfind(|(at, _)| *at <= self.t).map_or(0, |(_, v)| *v)
        }

        /// 書かれた要求の記録のうち、押下を読む要求の時刻(ms)。
        fn matrix_writes(&self) -> Vec<u64> {
            self.writes
                .iter()
                .filter(|(_, data)| data[..2] == MATRIX)
                .map(|(at, _)| at.as_millis() as u64)
                .collect()
        }
    }

    impl Io for FakeIo {
        fn now(&self) -> Instant {
            self.base + self.t
        }

        fn recv(&mut self, deadline: Option<Instant>) -> Option<Input> {
            let next = (0..self.inbox.len()).min_by_key(|&i| (self.inbox[i].0, self.inbox[i].1));
            let limit = deadline.map(|d| d.saturating_duration_since(self.base));
            match (next, limit) {
                (Some(i), limit) if limit.is_none_or(|limit| self.inbox[i].0 <= limit) => {
                    let (at, _, input) = self.inbox.remove(i);
                    self.t = self.t.max(at);
                    Some(input)
                }
                (_, Some(limit)) => {
                    self.t = self.t.max(limit);
                    None
                }
                (None, None) => panic!("台本が尽きた(close_atを入れ忘れた)"),
                _ => unreachable!(),
            }
        }

        fn sleep_until(&mut self, at: Instant) {
            self.t = self.t.max(at.saturating_duration_since(self.base));
        }

        fn write(&mut self, data: &Message) -> Result<(), String> {
            self.writes.push((self.t, *data));
            if let Some(error) = &self.write_error {
                return Err(error.clone());
            }
            if self.drop_next > 0 {
                self.drop_next -= 1;
                return Ok(());
            }
            // ファームは受け取ったバッファを書き換えて返す。押下を読む要求ならdata[2]から押下
            let mut response = data.to_vec();
            if data[..2] == MATRIX {
                response[2] = self.matrix_now();
            }
            let index = self.writes.len() - 1;
            let stall: Duration =
                self.stalls.iter().filter(|(i, _)| *i == index).map(|(_, d)| *d).sum();
            let at = (self.t + self.latency + self.stall_next + stall).max(self.last_response);
            self.stall_next = Duration::ZERO;
            self.last_response = at;
            self.schedule(at, Input::Report(Report { at: self.base + at, data: response }));
            Ok(())
        }
    }

    type Events = Arc<Mutex<Vec<(Duration, PollEvent)>>>;

    /// 読み続けた応答を、届いた時刻(リンクの時計)と一緒に記録する。
    fn recorder() -> (Events, EventSink) {
        let events: Events = Arc::default();
        let sink_events = Arc::clone(&events);
        let sink: EventSink = Box::new(move |event| {
            let at = match &event {
                PollEvent::Data { at_ms, .. }
                | PollEvent::Timeout { at_ms }
                | PollEvent::Stats { at_ms, .. } => Duration::from_secs_f64(at_ms / 1000.0),
                PollEvent::Failed { .. } => Duration::ZERO,
            };
            sink_events.lock().unwrap().push((at, event));
            true
        });
        (events, sink)
    }

    fn matrix_spec() -> PollSpec {
        PollSpec {
            request: MATRIX.to_vec(),
            echo: 2,
            timeout_ms: 200,
            retries: 3,
            retry_delay_ms: 100,
        }
    }

    fn send(
        io: &mut FakeIo,
        at: Duration,
        request: &[u8],
        options: SendOptions,
    ) -> Receiver<SendOutcome> {
        let (reply, outcome) = mpsc::channel();
        io.command(at, Command::Send { request: message(request), options, reply });
        outcome
    }

    const LONG: SendOptions = SendOptions { timeout_ms: 500, retries: 20, echo: 1, pace: 0 };

    fn run(io: FakeIo) -> FakeIo {
        let mut worker = Worker::new(io, None);
        worker.run();
        worker.io
    }

    fn data_events(events: &Events) -> Vec<(u64, u8)> {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(at, event)| match event {
                PollEvent::Data { data, .. } => Some((at.as_millis() as u64, data[2])),
                _ => None,
            })
            .collect()
    }

    // --- 純粋な部品 ---

    #[test]
    fn 往復時間は長くなったらすぐ_短くなったら1割ずつ寄せる() {
        let mut round_trip = RoundTrip::default();
        assert_eq!(round_trip.ms(), None);
        round_trip.record(ms(10));
        round_trip.record(ms(100));
        assert_eq!(round_trip.ms(), Some(100.0));
        round_trip.record(ms(0));
        assert!((round_trip.ms().unwrap() - 90.0).abs() < 1e-9);
    }

    #[test]
    fn タイムアウトは往復の3倍まで延ばし_上限は2秒() {
        let mut round_trip = RoundTrip::default();
        assert_eq!(round_trip.timeout_for(ms(200)), ms(200)); // 測っていなければ延ばさない
        round_trip.record(ms(3));
        assert_eq!(round_trip.timeout_for(ms(200)), ms(200)); // USBなら呼び出し側の値のまま
        round_trip.record(ms(470));
        assert_eq!(round_trip.timeout_for(ms(200)), ms(1410));
        round_trip.record(ms(900));
        assert_eq!(round_trip.timeout_for(ms(200)), MAX_ADAPTIVE_TIMEOUT);
    }

    #[test]
    fn 諦めた要求の数だけ捨て_窓を過ぎたら数え直す() {
        let t0 = Instant::now();
        let mut stale = StaleResponses::default();
        assert_eq!(stale.take(t0), None);
        stale.push(t0, t0 + ms(200));
        stale.push(t0 + ms(200), t0 + ms(400));
        assert_eq!(stale.take(t0 + ms(450)), Some(t0));
        // 諦める前に届いていたもの(読むのが遅れただけ)も、諦めた要求への応答
        assert_eq!(stale.take(t0 + ms(399)), Some(t0 + ms(200)));
        assert_eq!(stale.take(t0 + ms(500)), None);

        stale.push(t0, t0 + ms(200));
        assert_eq!(stale.take(t0 + ms(200) + STALE_RESPONSE_WINDOW + ms(1)), None);
        assert_eq!(stale.take(t0 + ms(3000)), None); // 数え直したので、もう捨てない
    }

    #[test]
    fn 先頭のechoバイトが要求と同じなら自分宛て() {
        let request = message(&[0x12, 0x00, 0x1c, 0x1c]);
        let mut response = request.to_vec();
        response[4] = 0xAB;
        assert!(matches(&request, &response, 4));
        response[2] = 0x00; // オフセットが違う(別の要求への応答)
        assert!(!matches(&request, &response, 4));
        assert!(matches(&request, &[0x99], 0)); // 0xFE系は照合しない
        assert!(!matches(&request, &[0x12], 4)); // 短すぎる
    }

    #[test]
    fn 画面から来た送り方を範囲に収める() {
        let options = SendOptions { timeout_ms: 0, retries: 1000, echo: 99, pace: 99 }.sanitized();
        assert_eq!(options, SendOptions { timeout_ms: 1, retries: 50, echo: 32, pace: 16 });
        assert!(to_message(&[0; 33]).is_none());
        assert_eq!(to_message(&[1, 2]).unwrap()[..3], [1, 2, 0]);
    }

    #[test]
    fn 結果はkindの付いたcamel_caseで画面に渡す() {
        let ok = SendOutcome::Ok { data: vec![1], round_trip_ms: Some(2.5) };
        assert_eq!(
            serde_json::to_value(ok).unwrap(),
            serde_json::json!({ "kind": "ok", "data": [1], "roundTripMs": 2.5 })
        );
        let timeout = SendOutcome::Timeout { round_trip_ms: None };
        assert_eq!(
            serde_json::to_value(timeout).unwrap(),
            serde_json::json!({ "kind": "timeout", "roundTripMs": null })
        );
        let options: SendOptions = serde_json::from_value(
            serde_json::json!({ "timeoutMs": 200, "retries": 3, "echo": 2 }),
        )
        .unwrap();
        assert_eq!(options.pace, 0);
    }

    // --- ワーカー ---

    #[test]
    fn 要求は1つずつ送り_前の応答が来るまで次を書かない() {
        let mut io = FakeIo::new();
        io.latency = ms(5);
        let first = send(&mut io, ms(0), &[0x01], LONG);
        let second = send(&mut io, ms(0), &[0x11], LONG);
        io.close_at(ms(100));
        let io = run(io);
        let writes: Vec<_> = io.writes.iter().map(|(at, data)| (at.as_millis(), data[0])).collect();
        assert_eq!(writes, vec![(0, 0x01), (5, 0x11)]);
        assert!(
            matches!(first.try_recv().unwrap(), SendOutcome::Ok { data, .. } if data[0] == 0x01)
        );
        assert!(
            matches!(second.try_recv().unwrap(), SendOutcome::Ok { data, .. } if data[0] == 0x11)
        );
    }

    #[test]
    fn ほかのアプリ宛ての応答は捨てて待ち_受け口へ流す() {
        let mut io = FakeIo::new();
        io.latency = ms(10);
        let outcome = send(&mut io, ms(0), &MATRIX, SendOptions { echo: 2, ..LONG });
        // Vialが送った別の要求への応答が、先に届く
        io.schedule(
            ms(3),
            Input::Report(Report { at: io.base + ms(3), data: vec![0x12, 0, 0, 4] }),
        );
        io.close_at(ms(50));
        let forwarded = Arc::new(Mutex::new(Vec::new()));
        let sink_forwarded = Arc::clone(&forwarded);
        let mut worker = Worker::new(
            io,
            Some(Box::new(move |data| {
                sink_forwarded.lock().unwrap().push(data);
                true
            })),
        );
        worker.run();
        assert!(
            matches!(outcome.try_recv().unwrap(), SendOutcome::Ok { data, .. } if data[..2] == MATRIX)
        );
        assert_eq!(forwarded.lock().unwrap().as_slice(), &[vec![0x12, 0, 0, 4]]);
    }

    #[test]
    fn 時間切れで送り直しても_遅れて届いた前の応答は捨てる() {
        // docs/BLUETOOTH.md §3。1往復目だけ詰まり、送り直すまでのあいだに押す。
        // 前の応答を受け取ると「離している」に見える
        let mut io = FakeIo::new();
        io.latency = ms(20);
        io.stall_next = ms(300);
        io.pressed_at(ms(100), 1);
        let outcome = send(
            &mut io,
            ms(0),
            &MATRIX,
            SendOptions { timeout_ms: 200, retries: 3, echo: 2, pace: 0 },
        );
        io.close_at(ms(2000));
        let io = run(io);
        let SendOutcome::Ok { data, .. } = outcome.try_recv().unwrap() else {
            panic!("読めなかった")
        };
        assert_eq!(data[2], 1);
        assert_eq!(io.matrix_writes().len(), 2);
    }

    #[test]
    fn 往復が遅ければ_捨てる応答から往復を測って待つ時間を延ばす() {
        // Bluetooth(往復470ms)。1回目は200msで諦めるが、遅れて届いた応答で往復が分かり、
        // 送り直した方の期限を延ばして間に合わせる。以後は送り直さない
        let mut io = FakeIo::new();
        io.latency = ms(470);
        let opts = SendOptions { timeout_ms: 200, retries: 3, echo: 2, pace: 0 };
        let first = send(&mut io, ms(0), &MATRIX, opts);
        let second = send(&mut io, ms(0), &MATRIX, opts);
        io.close_at(ms(5000));
        let io = run(io);
        assert!(matches!(first.try_recv().unwrap(), SendOutcome::Ok { .. }));
        let SendOutcome::Ok { round_trip_ms, .. } = second.try_recv().unwrap() else { panic!() };
        assert!(round_trip_ms.unwrap() >= 400.0);
        // 1回目の応答(470ms)が届くのは2回目の期限(400ms)のあとなので、1回目の呼び出しでは3回送る。
        // 2回目の呼び出しは、覚えた往復で待つので送り直さない
        assert_eq!(io.matrix_writes(), vec![0, 200, 400, 870]);
    }

    #[test]
    fn 答えないデバイスでは延ばさず_回数だけ送って時間切れ() {
        let mut io = FakeIo::new();
        io.drop_next = usize::MAX;
        let outcome = send(
            &mut io,
            ms(0),
            &MATRIX,
            SendOptions { timeout_ms: 200, retries: 3, echo: 2, pace: 0 },
        );
        io.close_at(ms(5000));
        let io = run(io);
        assert_eq!(outcome.try_recv().unwrap(), SendOutcome::Timeout { round_trip_ms: None });
        assert_eq!(io.matrix_writes(), vec![0, 200, 400]);
    }

    #[test]
    fn 書けなければすぐ失敗し_以後の要求も読み続けるのも止まる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.write_error = Some("ケーブルが抜けた".into());
        let later = send(&mut io, ms(10), &[0x01], LONG);
        io.close_at(ms(100));
        let io = run(io);
        assert_eq!(io.writes.len(), 1); // 送り直さない
        let failed = PollEvent::Failed {
            message: "デバイスに書き込めなかった: ケーブルが抜けた".into(),
        };
        assert_eq!(
            events.lock().unwrap().iter().map(|(_, e)| e.clone()).collect::<Vec<_>>(),
            vec![failed]
        );
        assert_eq!(
            later.try_recv().unwrap(),
            SendOutcome::Failed {
                message: "デバイスに書き込めなかった: ケーブルが抜けた".into()
            }
        );
    }

    #[test]
    fn 読めなくなったら読み続ける先に知らせる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.schedule(ms(30), Input::ReadFailed("デバイスが消えた".into()));
        io.close_at(ms(100));
        let io = run(io);
        let last = events.lock().unwrap().last().cloned().unwrap().1;
        assert_eq!(
            last,
            PollEvent::Failed {
                message: "デバイスから読めなかった: デバイスが消えた".into()
            }
        );
        let writes_after = io.writes.iter().filter(|(at, _)| *at > ms(30)).count();
        assert_eq!(writes_after, 0);
    }

    #[test]
    fn 応答が変わったときだけ知らせ_最初の1回は必ず知らせる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.pressed_at(ms(50), 1);
        io.pressed_at(ms(90), 0);
        io.close_at(ms(200));
        run(io);
        // 4msごとに読む。押したのは50ms、離したのは90msで、そのあとの最初の読み取りで知らせる
        assert_eq!(data_events(&events), vec![(1, 0), (53, 1), (93, 0)]);
    }

    #[test]
    fn 速い接続は4msごと_遅い接続は応答を受けたらすぐ次を送る() {
        let mut fast = FakeIo::new();
        let (_, sink) = recorder();
        fast.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        fast.close_at(ms(30));
        let fast = run(fast);
        let step = FAST_INTERVAL.as_millis() as u64;
        assert_eq!(fast.matrix_writes(), (0..=7).map(|i| i * step).collect::<Vec<_>>());

        // 往復470ms。間隔(20ms)より往復が長いので待たない。要求は重ねない
        let mut slow = FakeIo::new();
        slow.latency = ms(470);
        let (_, sink) = recorder();
        slow.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        slow.close_at(ms(1500));
        let slow = run(slow);
        let writes = slow.matrix_writes();
        assert_eq!(&writes[..3], &[0, 200, 400]); // 往復が分かるまでは200msごとに送り直す
        // 往復が分かったら、応答が来るたびにすぐ次
        assert_eq!(&writes[3..], &[870, 1340]);
    }

    #[test]
    fn 画面からの要求は_読み続けるあいだに割り込む() {
        let mut io = FakeIo::new();
        io.latency = ms(2);
        let (_, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        let outcome = send(&mut io, ms(5), &[0x12, 0, 0, 28], SendOptions { echo: 4, ..LONG });
        io.close_at(ms(30));
        let io = run(io);
        assert!(matches!(outcome.try_recv().unwrap(), SendOutcome::Ok { .. }));
        // 4msの読み取り(4〜6ms)が終わってすぐ送り、そのあとも4msごとの読み取りは続く
        let keymap_at: Vec<_> =
            io.writes.iter().filter(|(_, d)| d[0] == 0x12).map(|(at, _)| at.as_millis()).collect();
        assert_eq!(keymap_at, vec![6]);
        assert!(io.matrix_writes().contains(&12));
    }

    #[test]
    fn paceの付いた要求は_読み続けている応答をその回数読んでから送る() {
        // 遅い接続での裏の確認。交互に並ぶと、押下を約1秒に1回しか読めない
        let mut io = FakeIo::new();
        io.latency = ms(100);
        let (_, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        let paced = SendOptions { echo: 4, pace: 3, ..LONG };
        let mut outcomes = Vec::new();
        for _ in 0..3 {
            outcomes.push(send(&mut io, ms(0), &[0x12, 0, 0, 28], paced));
        }
        io.close_at(ms(3000));
        let io = run(io);
        let kinds: String =
            io.writes.iter().map(|(_, d)| if d[0] == 0x12 { 'K' } else { 'm' }).collect();
        assert!(kinds.starts_with("mmmKmmmKmmmKm"), "{kinds}");
        assert!(outcomes.iter().all(|o| matches!(o.try_recv(), Ok(SendOutcome::Ok { .. }))));
    }

    #[test]
    fn 読み続けていなければpaceは待たない() {
        let mut io = FakeIo::new();
        let outcome =
            send(&mut io, ms(0), &[0x12, 0, 0, 28], SendOptions { echo: 4, pace: 3, ..LONG });
        io.close_at(ms(100));
        let io = run(io);
        assert!(matches!(outcome.try_recv().unwrap(), SendOutcome::Ok { .. }));
        assert_eq!(io.writes[0].0, ms(0));
    }

    #[test]
    fn 読めなかったら知らせて100ms置いて読み続け_戻ったら変わっていなくても知らせる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.command(ms(2), Command::StopPolling { id: 99 }); // 違う番号では止まらない
        // 2回目の読み取り(4ms)で詰まる。応答は3回とも諦めたあと(651ms)にまとめて届く
        io.stalls = vec![(1, ms(646))];
        io.close_at(ms(730));
        let io = run(io);
        let timeouts: Vec<u64> = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, PollEvent::Timeout { .. }))
            .map(|(at, _)| at.as_millis() as u64)
            .collect();
        assert_eq!(timeouts, vec![604]);
        // 遅れて届いた3つは捨てる。押下は変わっていないが、戻ったことを知らせる(画面の「応答待ち」を解く)
        assert_eq!(data_events(&events), vec![(1, 0), (705, 0)]);
        // 詰まりで往復が延びたので、ふだんの間隔(20ms)に戻している
        assert_eq!(io.matrix_writes(), vec![0, 4, 204, 404, 704, 724]);
    }

    #[test]
    fn 一秒ごとに集計を送る() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.pressed_at(ms(500), 1);
        io.close_at(ms(1010));
        run(io);
        let stats: Vec<StatsBatch> = events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, e)| match e {
                PollEvent::Stats { stats, .. } => Some(stats.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(stats.len(), 1);
        let batch = &stats[0];
        assert_eq!(batch.reads, 251); // 0, 4, …, 1000ms
        assert_eq!(batch.changes, 1);
        assert_eq!(batch.target_ms, 4);
        assert_eq!(batch.interval.counts, vec![(4, 250)]);
        assert_eq!(batch.round_trip_changed.counts, vec![(1, 1)]);
        assert_eq!(batch.round_trip_unchanged.counts, vec![(1, 250)]);
        assert_eq!(batch.round_trip_ms, Some(1.0));
    }

    #[test]
    fn 止めるのは同じ番号のときだけ_始め直すと差し替える() {
        let mut io = FakeIo::new();
        let (first, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        let (second, sink) = recorder();
        io.command(ms(10), Command::StartPolling { id: 2, spec: matrix_spec(), sink });
        io.command(ms(20), Command::StopPolling { id: 1 }); // もう差し替えたあと
        io.pressed_at(ms(30), 1);
        io.command(ms(50), Command::StopPolling { id: 2 });
        io.pressed_at(ms(60), 0);
        io.close_at(ms(100));
        let io = run(io);
        assert_eq!(data_events(&first), vec![(1, 0)]);
        assert_eq!(data_events(&second), vec![(13, 0), (33, 1)]);
        assert!(io.matrix_writes().iter().all(|&at| at < 50));
    }

    #[test]
    fn 閉じるときは送ったままの要求の応答を待ち_待っている要求は失敗させる() {
        // 閉じた直後に新しいウィンドウが同じキーボードに話しかけると、遅れて届いた応答を
        // 照合できない0xFE系の応答として受け取ってしまう(docs/ARCHITECTURE.md §6)
        let mut io = FakeIo::new();
        io.latency = ms(450);
        let first = send(&mut io, ms(0), &[0xFE, 0x00], SendOptions { echo: 0, ..LONG });
        let queued = send(&mut io, ms(1), &[0xFE, 0x01], SendOptions { echo: 0, ..LONG });
        let (reply, closed) = mpsc::channel();
        io.command(ms(100), Command::Close { reply: Some(reply) });
        let mut worker = Worker::new(io, None);
        let replies = worker.run();
        assert_eq!(worker.io.t, ms(450)); // 応答が届くまで待った
        assert_eq!(worker.io.writes.len(), 1); // 次は送らない
        assert_eq!(first.try_recv().unwrap(), SendOutcome::Failed { message: CLOSED.into() });
        assert_eq!(queued.try_recv().unwrap(), SendOutcome::Failed { message: CLOSED.into() });
        // 知らせるのは、呼んだ側(hid.rs)がハンドルを閉じてから
        assert!(closed.try_recv().is_err());
        for reply in replies {
            reply.send(()).unwrap();
        }
        assert!(closed.try_recv().is_ok());
    }

    #[test]
    fn 受け取る画面がいなくなったら読み続けるのをやめる() {
        let mut io = FakeIo::new();
        let sink: EventSink = Box::new(|_| false);
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.close_at(ms(100));
        let io = run(io);
        assert_eq!(io.matrix_writes(), vec![0]);
    }
}
