/**
 * キーボードのいまの状態を扱うコマンド: アンロックと、押下(matrix state)の読み取り。
 */

import {
  BUFFER_FETCH_CHUNK,
  CMD_VIA_GET_KEYBOARD_VALUE,
  CMD_VIA_VIAL_PREFIX,
  CMD_VIAL_GET_UNLOCK_STATUS,
  CMD_VIAL_LOCK,
  CMD_VIAL_UNLOCK_POLL,
  CMD_VIAL_UNLOCK_START,
  VIA_SWITCH_MATRIX_STATE,
  VIAL_PROTOCOL_MATRIX_TESTER
} from './constants'
import { echoLength, LONG, send } from './protocol'
import type { PollSpec, SendOptions, Transport } from './transport'
import type { UnlockProgress, UnlockStatus } from './types'

export async function getUnlockStatus(transport: Transport): Promise<UnlockStatus> {
  const data = await send(transport, [CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_UNLOCK_STATUS], LONG)
  const keys: Array<{ row: number; col: number }> = []
  for (let i = 0; i < 15; i++) {
    const row = data[2 + i * 2]
    const col = data[3 + i * 2]
    if (row !== 0xff && col !== 0xff) keys.push({ row, col })
  }
  return { unlocked: data[0] === 1, inProgress: data[1] === 1, keys }
}

export async function unlockStart(transport: Transport): Promise<void> {
  await send(transport, [CMD_VIA_VIAL_PREFIX, CMD_VIAL_UNLOCK_START], LONG)
}

export async function unlockPoll(transport: Transport): Promise<UnlockProgress> {
  const data = await send(transport, [CMD_VIA_VIAL_PREFIX, CMD_VIAL_UNLOCK_POLL], LONG)
  return { unlocked: data[0] === 1, inProgress: data[1] === 1, counter: data[2] }
}

/** アンロックのポーリング結果を見て、次に何をすべきか。 */
export type UnlockAction = 'done' | 'wait' | 'restart'

/**
 * `unlock_poll`の結果から次の動きを決める。
 *
 * `in_progress`が落ちているのに未アンロック、という状態が起き得る
 * (`vial_lock`が呼ばれた、キーボードが挿し直された、など)。そのときは
 * `unlock_start`からやり直す。放っておくといつまでも進まないため。
 */
export function nextUnlockAction(progress: UnlockProgress): UnlockAction {
  if (progress.unlocked) return 'done'
  if (!progress.inProgress) return 'restart'
  return 'wait'
}

export async function lock(transport: Transport): Promise<void> {
  await send(transport, [CMD_VIA_VIAL_PREFIX, CMD_VIAL_LOCK], LONG)
}

/**
 * matrix stateのレスポンスを(row, col) → 押下 に展開する。
 *
 * 行ごとにceil(cols/8)バイト。行内はMSBのバイトが先頭に来るので、
 * colが入っているバイトは末尾から数える(docs/PROTOCOL.md §2)。
 */
export function decodeMatrixState(data: Uint8Array, rows: number, cols: number): boolean[][] {
  const rowSize = Math.ceil(cols / 8)
  const matrix: boolean[][] = []
  for (let row = 0; row < rows; row++) {
    const start = 2 + row * rowSize
    const rowData = data.subarray(start, start + rowSize)
    const rowState: boolean[] = []
    for (let col = 0; col < cols; col++) {
      const byte = rowData.length - 1 - Math.floor(col / 8)
      rowState.push(((rowData[byte] >> (col % 8)) & 1) === 1)
    }
    matrix.push(rowState)
  }
  return matrix
}

/** 押下を読む要求と、その待ち方。1回ずつ読むとき(getMatrixState)も、読み続けるとき(matrixPollSpec)も同じ。 */
const MATRIX_REQUEST = [CMD_VIA_GET_KEYBOARD_VALUE, VIA_SWITCH_MATRIX_STATE]
const MATRIX_OPTIONS = { retries: 3, timeoutMs: 200 } satisfies SendOptions

export async function getMatrixState(
  transport: Transport,
  rows: number,
  cols: number
): Promise<boolean[][]> {
  const data = await send(transport, MATRIX_REQUEST, MATRIX_OPTIONS)
  return decodeMatrixState(data, rows, cols)
}

/**
 * 押下を読み続ける要求(Transport.startPolling)。読み続ける側は応答の32バイト全体を比べて、変わったら知らせる。
 * ファームは要求の上に押下を書いて返し、残りは要求のまま(0)なので、押下が変わらなければ応答も変わらない
 * (docs/PROTOCOL.md §2)。retryDelayMsは、読めなかったあと次を投げるまでの待ち(セッションが決める)。
 */
export function matrixPollSpec(retryDelayMs: number): PollSpec {
  return {
    request: new Uint8Array(MATRIX_REQUEST),
    echo: echoLength(MATRIX_REQUEST),
    timeoutMs: MATRIX_OPTIONS.timeoutMs,
    retries: MATRIX_OPTIONS.retries,
    retryDelayMs
  }
}

/** vial-guiのMatrixTest.valid()と同じ条件。 */
export function isMatrixTestSupported(vialProtocol: number, rows: number, cols: number): boolean {
  return (
    vialProtocol >= VIAL_PROTOCOL_MATRIX_TESTER &&
    (Math.floor(cols / 8) + 1) * rows <= BUFFER_FETCH_CHUNK
  )
}
