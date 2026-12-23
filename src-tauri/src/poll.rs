//! 押下を読み続ける側の決まりごと(link.rsのワーカーが使う)。HIDもTauriも知らない。
//!
//! 画面から渡されるのは「このバイト列を送り続けて、応答が変わったら知らせて」(PollSpec)だけで、
//! matrixの意味は知らない。比べるのは応答の32バイト全体。ファームは受け取った要求の上に押下を
//! 書いて返し、残りは要求のまま(0)なので、押下が変わらなければ応答も変わらない
//! (vial-qmkの`via.c`、RMKの`host/via/mod.rs`。docs/PROTOCOL.md §2)。
//!
//! 読む間隔の決め方と、遅れのログに載せる集計もここに置く。画面の側(session/pollInterval.ts、
//! session/latencyStats.ts)はブラウザとモックのときに使い、デスクトップ版ではこちらが使われる。

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::link::{EventSink, MSG_LEN, Message, Report, ms_since, to_message};

/// 往復が速い接続(USB)で読む間隔。
///
/// RMKのraw HIDは1msごとの転送(`usb/mod.rs`の`poll_ms: 1`)で、往復は数ms。4msごとなら、
/// 押してから読むまでの待ちは平均2ms(8msごとなら4ms)。これより詰めても、画面の次のフレームを
/// 待つ分(60Hzで平均8.3ms)が残り、キーボードとUSBの往来とCPUの起床が増えるだけ。
pub const FAST_INTERVAL: Duration = Duration::from_millis(4);
/// ふだんの間隔。vial-guiと同じ20ms。往復がこれより長い接続(Bluetooth)では、応答を受けたらすぐ次を送る
/// (要求は重ねない)。
pub const NORMAL_INTERVAL: Duration = Duration::from_millis(20);
/// 往復がこれ以下(ms)なら速い接続とみなす。
pub const FAST_LINK_ENTER_MS: f64 = 10.0;
/// 速い間隔のあいだに往復がこれ以上(ms)になったら、すぐふだんの間隔に戻す。
pub const FAST_LINK_LEAVE_MS: f64 = 30.0;
/// ふだんの間隔に戻したあと、次に縮めるまで待つ時間。境目の近くで揺れても切り替えを減らす。
pub const FAST_HOLD: Duration = Duration::from_secs(2);
/// 集計(PollEvent::Stats)を画面に送る間隔。遅れのログ(1分ごと・10分ごと)の窓の区切りはこれ刻みになる。
pub const STATS_EVERY: Duration = Duration::from_secs(1);
/// 集計の箱の上限(ms)。画面の`LATENCY_HISTOGRAM_MAX_MS`と同じ。
pub const HISTOGRAM_MAX_MS: u16 = 2000;

/// 読み続ける要求(画面のPollSpec。hid/transport.ts)。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PollSpec {
    /// 送るバイト列(32バイト以内。足りない分は0で埋める)。
    pub request: Vec<u8>,
    /// 応答の先頭のこのバイト数が要求と同じなら自分宛て(link.rsの`matches`)。
    pub echo: u8,
    /// 待つ時間の最低値(ms)。往復が遅ければ延ばす(link.rsの`RoundTrip::timeout_for`)。
    pub timeout_ms: u64,
    /// 1回読むのに投げる回数。
    pub retries: u32,
    /// 読めなかった(時間切れ)あと、次を投げるまでの待ち(ms)。詰まっている相手に間を置く。
    pub retry_delay_ms: u64,
}

impl PollSpec {
    /// 画面から来た値を確かめる。要求が32バイトを超えていればNone、ほかは範囲に収める。
    pub fn sanitized(self) -> Option<Self> {
        if self.request.len() > MSG_LEN {
            return None;
        }
        Some(Self {
            echo: self.echo.min(MSG_LEN as u8),
            timeout_ms: self.timeout_ms.clamp(1, 10_000),
            retries: self.retries.clamp(1, 50),
            retry_delay_ms: self.retry_delay_ms.min(10_000),
            ..self
        })
    }
}

/// 読み続けているあいだに画面へ送るもの(hid/nativeHid.tsのNativePollEvent)。
/// 時刻はリンクを開いてからのms(画面はsession/clockBridge.tsで自分の時計に直す)。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PollEvent {
    /// 応答。最初の1回、応答が変わったとき、読めなかったあとで読めたときに送る。
    #[serde(rename_all = "camelCase")]
    Data { data: Vec<u8>, at_ms: f64 },
    /// 読めなかった(時間切れ)。読み続ける。
    #[serde(rename_all = "camelCase")]
    Timeout { at_ms: f64 },
    /// 書けなかった・デバイスが消えた。読み続けるのをやめた。
    Failed { message: String },
    /// 読んだ回数・間隔・往復の集計(STATS_EVERYごと)。
    #[serde(rename_all = "camelCase")]
    Stats { at_ms: f64, stats: StatsBatch },
}

/// 1ms刻みの箱の、0でないものだけ(画面のLatencyBins)。
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Bins {
    /// (ms, 回数)。msの小さい順。
    pub counts: Vec<(u16, u32)>,
    /// 丸めない最大(ms)。空ならNone。
    pub max: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsBatch {
    /// 読めた回数。
    pub reads: u32,
    /// 応答が前の回から変わった回数。
    pub changes: u32,
    /// 読む間隔を切り替えた回数。
    pub switches: u32,
    /// いまの間隔の目標(ms)。
    pub target_ms: u64,
    /// 覚えている往復時間(ms)。まだ測っていなければNone。
    pub round_trip_ms: Option<f64>,
    /// 読む間隔(前に読めた回の要求を出してから、この回の要求を出すまで)。
    pub interval: Bins,
    /// 往復(要求を出してから応答を受けるまで)。応答が変わった回。
    pub round_trip_changed: Bins,
    /// 往復。変わらなかった回(最初の1回を含む)。
    pub round_trip_unchanged: Bins,
}

/// 1ms刻みの箱に数える。値は取っておかない(4msごとに読んでも伸びない)。
#[derive(Debug, Default)]
pub struct Histogram {
    counts: BTreeMap<u16, u32>,
    max: Option<f64>,
}

impl Histogram {
    /// 四捨五入して0〜HISTOGRAM_MAX_MSに収め、箱を1つ増やす。最大は丸めずに覚える。
    pub fn add(&mut self, duration: Duration) {
        let ms = duration.as_secs_f64() * 1000.0;
        // 収めてから変換するので、桁あふれも負の値も無い
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let bin = ms.round().clamp(0.0, f64::from(HISTOGRAM_MAX_MS)) as u16;
        *self.counts.entry(bin).or_default() += 1;
        self.max = Some(self.max.map_or(ms, |max| max.max(ms)));
    }

    /// 集めた分を取り出して空に戻す。
    pub fn take(&mut self) -> Bins {
        let counts = std::mem::take(&mut self.counts).into_iter().collect();
        Bins { counts, max: self.max.take() }
    }
}

/// 読む間隔を往復の速さで決める(画面のsession/pollInterval.tsと同じ決まり。速い間隔だけ違う)。
#[derive(Debug, Default)]
pub struct Interval {
    fast: bool,
    /// 往復を一度でも見たか。最初に決めた分は切り替えに数えない。
    seen: bool,
    reverted_at: Option<Instant>,
}

impl Interval {
    pub fn current(&self) -> Duration {
        if self.fast { FAST_INTERVAL } else { NORMAL_INTERVAL }
    }

    /// 覚えている往復時間で決め直す。切り替えたらtrue。往復が分からなくなったら、往復を増やさない側に倒す。
    pub fn update(&mut self, round_trip_ms: Option<f64>, now: Instant) -> bool {
        let Some(round_trip) = round_trip_ms else { return self.revert(now) };
        if !self.seen {
            self.seen = true;
            self.fast = round_trip <= FAST_LINK_ENTER_MS;
            return false;
        }
        if self.fast {
            return round_trip >= FAST_LINK_LEAVE_MS && self.revert(now);
        }
        let held = self.reverted_at.is_none_or(|at| now.saturating_duration_since(at) >= FAST_HOLD);
        if round_trip <= FAST_LINK_ENTER_MS && held {
            self.fast = true;
            return true;
        }
        false
    }

    fn revert(&mut self, now: Instant) -> bool {
        if !self.fast {
            return false;
        }
        self.fast = false;
        self.reverted_at = Some(now);
        true
    }
}

/// 読み続けている1本ぶんの状態。link.rsのワーカーだけが触る。
pub struct Poller {
    /// 画面に返した番号。止めるときに、差し替えたあとの別のものを止めないように照らし合わせる。
    pub id: u32,
    pub request: Message,
    pub echo: u8,
    pub timeout: Duration,
    pub retries: u32,
    retry_delay: Duration,
    sink: EventSink,
    /// 受け取る画面がもういない(Channelが閉じた)。ワーカーはこれを見て捨てる。
    pub closed: bool,
    interval: Interval,
    /// 次に要求を出す時刻。
    pub next_at: Instant,
    /// 前に読めた応答。
    last: Option<Vec<u8>>,
    /// 前の回が読めなかった。次に読めたら、変わっていなくても知らせる(画面の「応答待ち」を解くため)。
    stalled: bool,
    previous_started: Option<Instant>,
    reads: u32,
    changes: u32,
    switches: u32,
    interval_stats: Histogram,
    round_trip_changed: Histogram,
    round_trip_unchanged: Histogram,
    stats_since: Instant,
}

impl Poller {
    /// specはsanitized()を通したもの。すぐ1回目を読む。
    pub fn new(id: u32, spec: PollSpec, sink: EventSink, now: Instant) -> Self {
        Self {
            id,
            request: to_message(&spec.request).unwrap_or([0; MSG_LEN]),
            echo: spec.echo,
            timeout: Duration::from_millis(spec.timeout_ms),
            retries: spec.retries,
            retry_delay: Duration::from_millis(spec.retry_delay_ms),
            sink,
            closed: false,
            interval: Interval::default(),
            next_at: now,
            last: None,
            stalled: false,
            previous_started: None,
            reads: 0,
            changes: 0,
            switches: 0,
            interval_stats: Histogram::default(),
            round_trip_changed: Histogram::default(),
            round_trip_unchanged: Histogram::default(),
            stats_since: now,
        }
    }

    /// 読めた。startedは要求を出した時刻(送り直したときは最初の1回)、round_tripは覚えている往復時間。
    pub fn answered(
        &mut self,
        started: Instant,
        report: Report,
        round_trip: Option<f64>,
        epoch: Instant,
    ) {
        let changed = self.last.as_ref().is_some_and(|last| *last != report.data);
        let notify = self.last.is_none() || changed || self.stalled;
        self.reads += 1;
        if changed {
            self.changes += 1;
        }
        if let Some(previous) = self.previous_started {
            self.interval_stats.add(started.saturating_duration_since(previous));
        }
        let this_round_trip = report.at.saturating_duration_since(started);
        if changed {
            self.round_trip_changed.add(this_round_trip);
        } else {
            self.round_trip_unchanged.add(this_round_trip);
        }
        self.previous_started = Some(started);
        self.stalled = false;
        if self.interval.update(round_trip, report.at) {
            self.switches += 1;
        }
        self.next_at = started + self.interval.current();
        if notify {
            let at_ms = ms_since(epoch, report.at);
            self.emit(PollEvent::Data { data: report.data.clone(), at_ms });
        }
        self.last = Some(report.data);
    }

    /// 読めなかった(時間切れ)。知らせて、少し間を置いて読み続ける。
    pub fn timed_out(&mut self, now: Instant, epoch: Instant) {
        self.stalled = true;
        self.next_at = now + self.retry_delay;
        self.emit(PollEvent::Timeout { at_ms: ms_since(epoch, now) });
    }

    /// 書けない・読めない。知らせる(このあとワーカーが捨てる)。
    pub fn failed(&mut self, message: &str) {
        self.emit(PollEvent::Failed { message: message.to_owned() });
    }

    /// STATS_EVERYが過ぎていれば、集計を送って空に戻す。
    pub fn flush_stats(&mut self, now: Instant, round_trip: Option<f64>, epoch: Instant) {
        if now.saturating_duration_since(self.stats_since) < STATS_EVERY {
            return;
        }
        self.stats_since = now;
        #[allow(clippy::cast_possible_truncation)]
        let target_ms = self.interval.current().as_millis() as u64;
        let stats = StatsBatch {
            reads: std::mem::take(&mut self.reads),
            changes: std::mem::take(&mut self.changes),
            switches: std::mem::take(&mut self.switches),
            target_ms,
            round_trip_ms: round_trip,
            interval: self.interval_stats.take(),
            round_trip_changed: self.round_trip_changed.take(),
            round_trip_unchanged: self.round_trip_unchanged.take(),
        };
        self.emit(PollEvent::Stats { at_ms: ms_since(epoch, now), stats });
    }

    fn emit(&mut self, event: PollEvent) {
        if !self.closed && !(self.sink)(event) {
            self.closed = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn 往復が速ければ縮め_延びたらすぐ戻し_2秒は縮めない() {
        let t0 = Instant::now();
        let mut interval = Interval::default();
        assert_eq!(interval.current(), NORMAL_INTERVAL);
        // 最初に決めた分は切り替えに数えない
        assert!(!interval.update(Some(3.0), t0));
        assert_eq!(interval.current(), FAST_INTERVAL);
        assert!(!interval.update(Some(20.0), t0)); // 10〜30msのあいだは揺れても戻さない
        assert!(interval.update(Some(30.0), t0 + ms(100)));
        assert_eq!(interval.current(), NORMAL_INTERVAL);
        assert!(!interval.update(Some(3.0), t0 + ms(100) + FAST_HOLD - ms(1)));
        assert!(interval.update(Some(3.0), t0 + ms(100) + FAST_HOLD));
        assert_eq!(interval.current(), FAST_INTERVAL);
        // 往復が分からなくなったら、ふだんに倒す
        assert!(interval.update(None, t0 + ms(5000)));
        assert_eq!(interval.current(), NORMAL_INTERVAL);
    }

    #[test]
    fn 往復が遅い接続ではふだんの間隔のまま() {
        let t0 = Instant::now();
        let mut interval = Interval::default();
        interval.update(Some(470.0), t0);
        interval.update(Some(450.0), t0 + ms(5000));
        assert_eq!(interval.current(), NORMAL_INTERVAL);
    }

    #[test]
    fn 箱は四捨五入して数え_上限に収め_最大は丸めない() {
        let mut histogram = Histogram::default();
        histogram.add(Duration::from_micros(3_400));
        histogram.add(Duration::from_micros(3_600));
        histogram.add(Duration::from_micros(4_200));
        histogram.add(ms(5_000));
        let bins = histogram.take();
        assert_eq!(bins.counts, vec![(3, 1), (4, 2), (HISTOGRAM_MAX_MS, 1)]);
        assert_eq!(bins.max, Some(5_000.0));
        // 取り出したら空
        assert_eq!(histogram.take(), Bins::default());
    }

    #[test]
    fn 画面から来た読み続ける要求を確かめる() {
        let spec = PollSpec {
            request: vec![0x02, 0x03],
            echo: 200,
            timeout_ms: 0,
            retries: 0,
            retry_delay_ms: 60_000,
        };
        let sanitized = spec.clone().sanitized().unwrap();
        assert_eq!(sanitized.echo, 32);
        assert_eq!(sanitized.timeout_ms, 1);
        assert_eq!(sanitized.retries, 1);
        assert_eq!(sanitized.retry_delay_ms, 10_000);
        assert!(PollSpec { request: vec![0; 33], ..spec }.sanitized().is_none());
    }

    #[test]
    fn 画面に送る形はcamel_caseでkindが付く() {
        let event = PollEvent::Data { data: vec![2, 3], at_ms: 1.5 };
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            serde_json::json!({ "kind": "data", "data": [2, 3], "atMs": 1.5 })
        );
        let stats = PollEvent::Stats {
            at_ms: 1000.0,
            stats: StatsBatch {
                reads: 2,
                target_ms: 4,
                interval: Bins { counts: vec![(4, 1)], max: Some(4.2) },
                ..StatsBatch::default()
            },
        };
        let value = serde_json::to_value(&stats).unwrap();
        assert_eq!(value["kind"], "stats");
        assert_eq!(value["stats"]["targetMs"], 4);
        assert_eq!(
            value["stats"]["interval"],
            serde_json::json!({ "counts": [[4, 1]], "max": 4.2 })
        );
        assert_eq!(value["stats"]["roundTripMs"], serde_json::Value::Null);
    }
}
