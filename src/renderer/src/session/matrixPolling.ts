/**
 * 押下を読み続ける2通りの中身。画面の側で1往復ずつ読むループ(runScreenPolling)と、
 * Rustが読み続けるときの知らせの受け方(createPollEventHandler)。
 * 始める・止める・世代を進めるのはKeyboardSessionが持ち、ここはPollingPortを通して状態を書く。
 */

import type { LayerEngine, LayerSnapshot } from '../engine/layerState'
import type { PollEvent, Transport } from '../hid/transport'
import { decodeMatrixState, getMatrixState, type KeyboardSnapshot } from '../hid/vial'
import { ClockBridge } from './clockBridge'
import type { LatencyStats } from './latencyStats'
import type { PollInterval } from './pollInterval'
import { matrixKey, RoundTripStats } from './roundTripStats'
import type { SessionOptions, SessionState } from './sessionState'
import { isTimeout } from './sessionUtil'

/**
 * 応答が返らないまま、これだけ続いたら切れたと見なす(ms)。
 *
 * 短くすると、Bluetoothの一瞬の途切れや、OS・ファームの省電力で詰まったときに切断される
 * (切断 → 再接続 → キーマップの丸ごと読み直し、になる)。ブラウザでは、ウィンドウのドラッグ中に
 * 応答が画面に届かなくなることもある。
 *
 * 回数ではなく時間で数えるのは、往復が遅いほど1回の失敗に時間がかかるため
 * (USBは600ms/回、BTではもっと)。待っているあいだは最後の表示のまま読み続ける。
 *
 * 長く待てるのは、**タイムアウト以外の失敗は待たずに切る**から(isTimeout)。ケーブルが抜けた・
 * デバイスが消えたときは書き込みそのものが失敗し、タイムアウトを待たずにすぐ返る。
 */
export const STALL_LIMIT_MS = 15_000
/** 読み取りに失敗したあと、次を投げるまでの待ち。詰まっている相手に間を置く。 */
export const POLL_RETRY_MS = 100
/** 往復時間を画面に知らせる間隔(ms)。 */
export const ROUND_TRIP_PUBLISH_MS = 2000
/** 押下を読む往復の時間をログに残す間隔(ms)。遅い接続のときだけ残す。 */
export const ROUND_TRIP_LOG_MS = 60_000

/** ループ1本(1世代)に、セッションが渡す口。 */
export interface PollingPort {
  transport: Transport
  latency: LatencyStats
  log: SessionOptions['log']
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** この世代がまだ生きているか。 */
  alive: () => boolean
  state: () => SessionState
  update: (patch: Partial<SessionState>) => void
  publishLayers: (layers: LayerSnapshot, at: number) => void
  scheduleDecision: (engine: LayerEngine) => void
  fail: (error: unknown) => void
}

/**
 * matrixを読み続ける。1往復 → 残りの時間だけ待つ、の繰り返し。間隔は往復の速さで決める(pollInterval.ts)。
 * 応答が遅いときは自然に間隔が延びる(要求を積み上げない)。
 */
export async function runScreenPolling(
  port: PollingPort & { countRead: () => void },
  pollInterval: PollInterval,
  snapshot: KeyboardSnapshot,
  engine: LayerEngine
): Promise<void> {
  /** 応答が返らなくなった時刻。1回でも読めたらnullに戻る。 */
  let stalledSince: number | null = null
  /** 往復時間を最後に知らせた時刻。 */
  let roundTripPublishedAt = Number.NEGATIVE_INFINITY
  /** 押下が変わった回と変わらなかった回の往復。ROUND_TRIP_LOG_MSごとにログに残す。 */
  const stats = new RoundTripStats()
  let statsLoggedAt = port.now()
  let previousMatrix: string | null = null
  /** 前の要求を出した時刻。読む間隔の計測に使う。 */
  let previousStarted: number | null = null
  try {
    while (port.alive()) {
      const started = port.now()
      let matrix: boolean[][]
      try {
        matrix = await getMatrixState(port.transport, snapshot.rows, snapshot.cols)
      } catch (error) {
        if (!port.alive()) return
        // タイムアウト以外(デバイスが消えた・書き込みに失敗した)は待っても直らない
        if (!isTimeout(error)) throw error
        if (stalledSince === null) stalledSince = started
        if (started - stalledSince >= STALL_LIMIT_MS) throw error
        if (!port.state().stalled) port.update({ stalled: true })
        await port.sleep(POLL_RETRY_MS)
        continue
      }
      if (!port.alive()) return
      port.countRead()
      const answered = port.now()
      const key = matrixKey(matrix)
      const changed = previousMatrix !== null && key !== previousMatrix
      if (previousMatrix !== null) stats.add(answered - started, changed)
      previousMatrix = key
      // 読めなかった回(タイムアウト)は数えず、previousStartedも進めない。次に読めた回の間隔に
      // 詰まっていた分が入るが、それも実際の間隔
      port.latency.addRead(
        previousStarted === null ? null : started - previousStarted,
        answered - started,
        changed
      )
      previousStarted = started
      if (answered - statsLoggedAt >= ROUND_TRIP_LOG_MS) {
        statsLoggedAt = answered
        const line = stats.flush()
        if (line) port.log?.('info', line)
      }
      const latencyLine = port.latency.flushIfDue(answered, pollInterval.ms)
      if (latencyLine) port.log?.('info', latencyLine)
      if (stalledSince !== null) {
        stalledSince = null
        port.update({ stalled: false })
      }
      const roundTrip = port.transport.roundTripMs
      if (roundTrip != null && started - roundTripPublishedAt >= ROUND_TRIP_PUBLISH_MS) {
        roundTripPublishedAt = started
        const rounded = Math.round(roundTrip)
        if (rounded !== port.state().roundTripMs) port.update({ roundTripMs: rounded })
      }

      port.publishLayers(engine.update(matrix, port.now()), answered)
      port.scheduleDecision(engine)

      if (pollInterval.update(port.transport.roundTripMs, answered)) port.latency.addSwitch()
      const rest = pollInterval.ms - (port.now() - started)
      await port.sleep(Math.max(0, rest))
    }
  } catch (error) {
    if (port.alive()) port.fail(error)
  }
}

/**
 * Rustの知らせを受ける関数を作る。「応答待ち」と切断の決め方(STALL_LIMIT_MS)・長押しのタイマー・
 * 遅れのログは、runScreenPollingと同じ。時刻はRustで応答を受けた時刻を自分の時計に直して使う
 * (ClockBridge)。layersAt(画面に出るまでを測る始まり)だけは、知らせを受けた時刻にする
 * (runScreenPollingで応答を受けた時刻に当たる)。
 */
export function createPollEventHandler(
  port: PollingPort,
  snapshot: KeyboardSnapshot,
  engine: LayerEngine
): (event: PollEvent) => void {
  const clock = new ClockBridge()
  /** 押下が変わった回と変わらなかった回の往復。ROUND_TRIP_LOG_MSごとにログに残す。 */
  const roundTrips = new RoundTripStats()
  let statsLoggedAt = port.now()
  /** 応答が返らなくなった時刻(Rustの時刻を直したもの)。1回でも読めたらnullに戻る。 */
  let stalledSince: number | null = null
  let roundTripPublishedAt = Number.NEGATIVE_INFINITY

  return (event: PollEvent): void => {
    if (!port.alive()) return
    const received = port.now()
    if (event.kind === 'failed') {
      // 書けない・デバイスが消えた。待っても直らない
      port.fail(event.error)
      return
    }
    const at = clock.toLocal(event.at, received)
    switch (event.kind) {
      case 'timeout': {
        stalledSince ??= at
        if (at - stalledSince >= STALL_LIMIT_MS) {
          port.fail(event.error)
          return
        }
        if (!port.state().stalled) port.update({ stalled: true })
        return
      }
      case 'data': {
        if (stalledSince !== null) {
          stalledSince = null
          port.update({ stalled: false })
        }
        const matrix = decodeMatrixState(event.data, snapshot.rows, snapshot.cols)
        port.publishLayers(engine.update(matrix, at), received)
        port.scheduleDecision(engine)
        return
      }
      case 'stats': {
        const { stats } = event
        port.latency.addReadBatch(stats)
        roundTrips.addBins(stats.roundTripChanged, true)
        roundTrips.addBins(stats.roundTripUnchanged, false)
        if (received - statsLoggedAt >= ROUND_TRIP_LOG_MS) {
          statsLoggedAt = received
          const line = roundTrips.flush()
          if (line) port.log?.('info', line)
        }
        const latencyLine = port.latency.flushIfDue(received, stats.targetMs)
        if (latencyLine) port.log?.('info', latencyLine)
        if (
          stats.roundTripMs !== null &&
          received - roundTripPublishedAt >= ROUND_TRIP_PUBLISH_MS
        ) {
          roundTripPublishedAt = received
          const rounded = Math.round(stats.roundTripMs)
          if (rounded !== port.state().roundTripMs) port.update({ roundTripMs: rounded })
        }
        return
      }
    }
  }
}
