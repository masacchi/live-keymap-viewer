/**
 * Vial / VIAのコマンドに共通する土台。要求の送り方(応答の照合を含む)と、応答からの数の取り出し。
 *
 * バイト位置の根拠はすべてdocs/PROTOCOL.mdに書いてある。特に、
 * VIAコマンドの戻り値はdata[1]以降、Vialコマンド(0xFE)の戻り値は
 * data[0]以降という非対称に注意。
 */

import {
  CMD_VIA_GET_KEYBOARD_VALUE,
  CMD_VIA_KEYMAP_GET_BUFFER,
  CMD_VIA_MACRO_GET_BUFFER,
  CMD_VIA_VIAL_PREFIX
} from './constants'
import { matchesEcho, type SendOptions, type Transport } from './transport'

export class ProtocolError extends Error {}

export function u16be(data: Uint8Array, offset: number): number {
  return (data[offset] << 8) | data[offset + 1]
}

export function u16le(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8)
}

export function u32le(data: Uint8Array, offset: number): number {
  return (
    (data[offset] |
      (data[offset + 1] << 8) |
      (data[offset + 2] << 16) |
      (data[offset + 3] << 24)) >>>
    0
  )
}

export function u32be(data: Uint8Array, offset: number): number {
  return (
    ((data[offset] << 24) |
      (data[offset + 1] << 16) |
      (data[offset + 2] << 8) |
      data[offset + 3]) >>>
    0
  )
}

/** 各段の読み出しが、何往復のうち何往復目まで済んだかを知らせる口。 */
export type StepReporter = (done: number, total: number) => void

export const LONG: SendOptions = { retries: 20, timeoutMs: 500 }

/**
 * 応答の先頭の何バイトが要求と同じになるか(照合に使う。SendOptions.echo)。
 *
 * VIAコマンドはファームが`data[0]`にコマンドIDをそのまま残す(`via.c`は
 * `command_data = &data[1]`以降にしか書かない)ので、それで照合できる。値の取得(0x02)はサブIDも、
 * バッファ(0x12・0x0E)はオフセットと大きさもそのまま返ってくるので、そこまで比べて厳密に弾く。
 * Vialコマンド(0xFE)は`msg[0]`から上書きしてしまうため照合できない(0を返す)。
 * 幸い0xFE系は読み込みと読み直しのときにしか使わず、定期的に送る要求(押下の読み取りと編集の見張り)
 * には出てこない。
 */
export function echoLength(request: ArrayLike<number>): number {
  const id = request[0]
  if (id === CMD_VIA_VIAL_PREFIX) return 0
  if (id === CMD_VIA_GET_KEYBOARD_VALUE) return 2
  if (id === CMD_VIA_KEYMAP_GET_BUFFER || id === CMD_VIA_MACRO_GET_BUFFER) return 4
  return 1
}

/**
 * リクエストを組み立てて投げる。応答の照合はここで一括して付ける。WebHidTransportとモックは関数(validate)で、
 * デスクトップ版のRustのキューはバイト数(echo)で照合するので、同じ条件を両方の形で渡す。
 */
export function send(
  transport: Transport,
  request: readonly number[],
  options: SendOptions = LONG
): Promise<Uint8Array> {
  const echo = echoLength(request)
  return transport.send(new Uint8Array(request), {
    ...options,
    echo,
    validate: echo === 0 ? undefined : (data) => matchesEcho(request, data, echo)
  })
}
