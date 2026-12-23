/**
 * Vialでの編集の見張り。読む間合いと、違いを見つけたときの読み直し。
 * 差し替え(エンジンの作り直しとポーリングの入れ替え)はKeyboardSessionが行う。
 */

import type { Transport } from '../hid/transport'
import {
  type KeyboardSnapshot,
  keymapChunkCount,
  keymapChunkMatches,
  keymapUnchanged,
  reloadKeymap
} from '../hid/vial'
import { FAST_LINK_LEAVE_MS } from './pollInterval'
import type { SessionOptions, SessionState } from './sessionState'
import { defaultSleep } from './sessionUtil'

/**
 * 編集の見張りで、キーマップの1かけらを読む間隔(ms)。Cornixは40かけらなので1周は約4秒で、Vialから
 * 目を移すまでに間に合う。これより縮めても得は無く、遅れのログ(読む間隔の95%点)に見張りの分が載る。
 */
export const WATCH_INTERVAL_MS = 100
/**
 * 見た目が最後に変わってから、見張りを始めるまでの時間(ms)。打鍵の合間に挟まないため
 * (続けて打つ人の間隔は1秒より短い)。
 */
export const WATCH_IDLE_MS = 1000
/** 見張りの要求が失敗した・違いを反映できなかったあと、次に読むまでの待ち(ms)。 */
export const WATCH_RETRY_MS = 2000

/** 見張り1本(ポーリングの1世代)に、セッションが渡す口。 */
export interface WatchPort {
  transport: Transport
  log: SessionOptions['log']
  now: () => number
  /** この世代がまだ生きているか。 */
  alive: () => boolean
  state: () => SessionState
  update: (patch: Partial<SessionState>) => void
  replaceKeymap: (
    next: KeyboardSnapshot,
    reuseGeometry: boolean,
    patch: Partial<SessionState>
  ) => void
}

/**
 * Vialでの編集に気付く。キーを押していないあいだに、キーマップを1かけら(1往復)ずつ読んで手元と
 * 比べ、違っていたら全体を読み直す。要求は1本のキューに並ぶので、1往復ずつなら、押下を待たせるのも
 * 1往復まで。見るのは応答を照合できるキーマップだけにして、Vialを開いたままでも取り違えないようにする。
 *
 * ポーリングの世代ごとに1本動く。待ちにsleepを使わないのは、あれが押下を読む間隔の待ちで、
 * 混ぜると間隔が狂って見えるため(テストは呼ばれた長さを数えて、偽の時計を進める)。
 */
export async function watchKeymap(port: WatchPort): Promise<void> {
  const startedAt = port.now()
  let index = 0
  let wait = WATCH_INTERVAL_MS
  while (port.alive()) {
    await defaultSleep(wait)
    wait = WATCH_INTERVAL_MS
    const { snapshot } = port.state()
    if (!port.alive() || !snapshot || !canWatch(port, startedAt)) continue
    try {
      const same = await keymapChunkMatches(port.transport, snapshot, index)
      // 応答を待つあいだに手動の読み直しが始まっていたら、結果は使わない
      if (!port.alive() || port.state().reloading) continue
      if (same) index = (index + 1) % keymapChunkCount(snapshot)
      else if (!(await applyEdit(port))) wait = WATCH_RETRY_MS
    } catch {
      // 見張りの失敗ではセッションを落とさない。デバイスが消えたことは押下の読み取りが見つける
      wait = WATCH_RETRY_MS
    }
  }
}

/**
 * いま見張りの要求を送ってよいか。
 *
 * 往復が遅い(Bluetoothは450ms前後)と1往復で押下が半秒遅れるので、速い接続でだけ読む。
 * PollInterval.fastで見ないのは、デスクトップ版では間隔をRustが決め、画面の側のPollIntervalが
 * 動かないため。境目を縮め始め(10ms)でなく戻す側にするのは、ハブなどで10msを少し超えるUSBで、
 * 何も言わずに効かなくなるのを避けるため。
 */
function canWatch(port: WatchPort, startedAt: number): boolean {
  const roundTrip = port.transport.roundTripMs
  if (roundTrip == null || roundTrip >= FAST_LINK_LEAVE_MS) return false
  const { layers, layersAt, reloading, stalled } = port.state()
  if (reloading || stalled) return false
  // 押しているあいだは、離したことを早く知りたい
  if (layers && layers.held.size > 0) return false
  return port.now() - Math.max(startedAt, layersAt ?? startedAt) >= WATCH_IDLE_MS
}

/**
 * 全体を2回読み、2回とも同じで手元と違えば差し替える。差し替えたらtrue。例外は投げない。
 *
 * 気付くのはVialで編集している最中なので、1回だけでは、書いている途中の半分だけ新しいキーマップや、
 * Vial宛ての応答を取り違えた0xFE系(ノブ・Tap Danceなど)を出し得る。レイヤー数が違えば読めていないと
 * みなす(vial-qmkはアンロックの進行中、VIAコマンドを要求のまま返すので、照合を通ったまま中身が0に
 * なる。docs/PROTOCOL.md §2)。
 */
async function applyEdit(port: WatchPort): Promise<boolean> {
  const previous = port.state().snapshot
  if (!previous) return false
  // 最初のawaitより前に立てて、手動の読み直しと重ならないようにする
  port.update({ reloading: true })
  try {
    const first = await reloadKeymap(port.transport, previous)
    if (!port.alive()) return false
    if (first.layers === previous.layers) {
      const second = await reloadKeymap(port.transport, previous)
      if (!port.alive()) return false
      if (keymapUnchanged(first, second) && !keymapUnchanged(previous, second)) {
        port.log?.('info', 'キーマップ: 編集に気付いて反映した')
        port.replaceKeymap(second, true, { editedAt: port.now() })
        return true
      }
    }
  } catch {
    // 時間切れでも取り違え(ProtocolError)でも、前のキーマップのまま見張りに戻る
  }
  if (port.alive()) port.update({ reloading: false })
  return false
}
