/** KeyboardSessionが外に見せる状態と、受け取る設定の型。 */

import type { ReportLevel } from '../../../shared/ipc'
import type { LayerEngine, LayerSnapshot } from '../engine/layerState'
import type { DefinitionCache, KeyboardSnapshot, KeymapCache, LoadProgress } from '../hid/vial'
import type { KeyboardGeometry } from '../layout/geometry'

export type SessionStatus = 'connecting' | 'loading' | 'unlocking' | 'ready' | 'error'

export interface UnlockState {
  /** 押し続けるべき物理キー。 */
  keys: Array<{ row: number; col: number }>
  /** 0に向かって減る。 */
  counter: number
  /**
   * 進み具合のバーの最大値。これまでに見たカウンタの最大値で、0ならまだポーリングしていない。
   * 始まりの値はファームで違う(vial-qmkは50、RMKはアンロックキーの数。docs/BLUETOOTH.md §2.5)ので、
   * 決め打ちせずに見た値から取る(vial-guiのunlocker.pyと同じ)
   */
  max: number
}

export interface SessionState {
  status: SessionStatus
  error: string | null
  deviceLabel: string
  snapshot: KeyboardSnapshot | null
  geometry: KeyboardGeometry | null
  engine: LayerEngine | null
  layers: LayerSnapshot | null
  unlock: UnlockState | null
  /** キーマップを読み直している最中か。 */
  reloading: boolean
  /**
   * 応答が途切れているが、まだ切れたとは見なしていない(省電力で一瞬詰まることがある)。
   * 画面は最後の状態のままにして、状態の丸だけで知らせる。
   */
  stalled: boolean
  /**
   * 往復時間(ms、整数)。押下を読んでいるあいだだけ、ROUND_TRIP_PUBLISH_MSに1回まで更新する
   * (読むたびに変わるのを画面に渡して描き直さないため)。測らないトランスポートではnull。
   */
  roundTripMs: number | null
  /** 最初の読み込みの進み具合。読み込み中だけ入る。 */
  loading: LoadProgress | null
  /**
   * layersを作った応答を受けた時刻(長押しのタイマーで変わったときは、判定した時刻)。セッションの時計
   * (既定はperformance.now)。画面に出るまでの時間を測るのに使う(lib/paintTiming.ts)。まだ無ければnull。
   */
  layersAt: number | null
  /** 見張りがキーボード側の編集に気付いて反映した時刻(セッションの時計)。まだ無ければnull。 */
  editedAt: number | null
}

export interface SessionOptions {
  /** 画面の側で読み続けるときの、ふだんの間隔(ms)。往復が速い接続では縮める(pollInterval.ts)。 */
  matrixPollMs?: number
  unlockPollMs?: number
  /** 時計。テストで差し替える。 */
  now?: () => number
  /** 待ち。テストで差し替える。 */
  sleep?: (ms: number) => Promise<void>
  /** キーボード定義のキャッシュ。無ければ接続するたびに読む。 */
  definitionCache?: DefinitionCache
  /** キーマップのキャッシュ。定義のキャッシュと両方あるときだけ、接続した直後の表示に使う。 */
  keymapCache?: KeymapCache
  /** 長押しと見なすまでの時間(ms、LTの既定)。無ければエンジンの既定(200ms)。 */
  tappingTerm?: number
  /**
   * ログに残す。遅い接続(Bluetooth)では、押下を読む往復の時間を1分ごとに残す(roundTripStats.ts)。
   * どの接続でも、押下が変わった窓の遅れを残す(latencyStats.ts)。
   * 無ければ残さない(モック)。
   */
  log?: (level: ReportLevel, message: string) => void
}

export interface ReloadOptions {
  /**
   * 定義もキャッシュを使わずに読み直す。手動の再読み込みで使う。
   * ファームを焼き直して、定義のバイト数が変わらないまま中身だけ変わったときの逃げ道。
   */
  full?: boolean
}

export type SessionListener = (state: SessionState) => void
