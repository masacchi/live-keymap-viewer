/**
 * キーの振る舞いを決める設定を読むコマンド: QMK設定(長押しの判定)・マクロ・コンボ・Tap Dance。
 * 1つずつの、送るバイト列と応答の解釈。
 */

import { decodeKeycode } from '../keycodes/decode'
import {
  type ComboEntry,
  decodeMacroBuffer,
  type MacroAction,
  macroBufferComplete
} from '../keycodes/dynamicEntries'
import type { HoldMode, TapDanceEntry } from '../keycodes/tapDance'
import {
  BUFFER_FETCH_CHUNK,
  CMD_VIA_MACRO_GET_BUFFER,
  CMD_VIA_MACRO_GET_BUFFER_SIZE,
  CMD_VIA_MACRO_GET_COUNT,
  CMD_VIA_VIAL_PREFIX,
  CMD_VIAL_DYNAMIC_ENTRY_OP,
  CMD_VIAL_QMK_SETTINGS_GET,
  DYNAMIC_VIAL_COMBO_GET,
  DYNAMIC_VIAL_GET_NUMBER_OF_ENTRIES,
  DYNAMIC_VIAL_TAP_DANCE_GET,
  QK_MACRO_FIRST,
  QK_MACRO_LAST,
  QSID_COMBO_TERM,
  QSID_HOLD_ON_OTHER_KEY_PRESS,
  QSID_PERMISSIVE_HOLD,
  QSID_TAPPING_TERM
} from './constants'
import { LONG, ProtocolError, type StepReporter, send, u16be, u16le } from './protocol'
import type { Transport } from './transport'

/**
 * QMK設定を1つ読む。読めなければnull、読めたら値の入った応答(`data[1]`から)を返す。
 *
 * vial-qmkはqmk_settings_get、RMKはbehavior setting(GetBehaviorSetting)として、どちらも
 * 同じ`[0xFE, 0x0A, qsid_lo, qsid_hi]`に答え、`data[0]`が0なら成功(docs/PROTOCOL.md §3)。
 * QMK設定を持たないvial-qmkは要求をそのまま返す(`data[0]`が0xFE)ので、成功と取り違えない。
 */
async function getQmkSetting(transport: Transport, qsid: number): Promise<Uint8Array | null> {
  const data = await send(
    transport,
    [CMD_VIA_VIAL_PREFIX, CMD_VIAL_QMK_SETTINGS_GET, qsid & 0xff, qsid >> 8],
    LONG
  )
  return data[0] === 0 ? data.subarray(1) : null
}

/**
 * キーボードに設定されている長押しの判定時間(ms)を読む(qsid 7、u16 LE)。読めなければnull。
 * RMKは設定していないと0を返すので、0も「読めなかった」とする。
 */
export async function getTappingTerm(transport: Transport): Promise<number | null> {
  const value = await getQmkSetting(transport, QSID_TAPPING_TERM)
  if (!value) return null
  const ms = u16le(value, 0)
  return ms > 0 ? ms : null
}

/**
 * コンボの猶予時間(ms)を読む(qsid 2、u16 LE)。読めなければ(0も)null。
 */
export async function getComboTerm(transport: Transport): Promise<number | null> {
  const value = await getQmkSetting(transport, QSID_COMBO_TERM)
  if (!value) return null
  const ms = u16le(value, 0)
  return ms > 0 ? ms : null
}

/**
 * 長押しの判定のしかたを読む(qsid 22 Permissive Hold、23 Hold On Other Key Press。どちらも1バイトの真偽)。
 * どちらも読めなければnull(エンジンは既定の判定を使う)。両方オフなら時間だけで決める。
 */
export async function getHoldMode(transport: Transport): Promise<HoldMode | null> {
  const onOtherPress = await getQmkSetting(transport, QSID_HOLD_ON_OTHER_KEY_PRESS)
  const permissive = await getQmkSetting(transport, QSID_PERMISSIVE_HOLD)
  if (!onOtherPress && !permissive) return null
  if (onOtherPress && onOtherPress[0] !== 0) return 'hold-on-other-key-press'
  if (permissive && permissive[0] !== 0) return 'permissive-hold'
  return 'tapping-term'
}

/** キーマップ・ノブ・Tap DanceのどこかにM(n)のキーがあるか。無ければマクロは読まない。 */
export function usesMacros(
  keymap: number[][][],
  encoders: number[][][],
  tapDance: ReadonlyArray<TapDanceEntry | undefined>
): boolean {
  const isMacro = (raw: number) => raw >= QK_MACRO_FIRST && raw <= QK_MACRO_LAST
  return (
    keymap.flat(2).some(isMacro) ||
    encoders.flat(2).some(isMacro) ||
    tapDance.some(
      (entry) =>
        entry !== undefined &&
        [entry.onTap, entry.onHold, entry.onDoubleTap, entry.onTapHold].some(isMacro)
    )
  )
}

/**
 * マクロを読む。数と領域の大きさを聞き、領域を28バイトずつ、数だけのNULが揃うまで読む
 * (vial-guiの`reload_macros`と同じ)。領域の大きさを超えては読まない(RMKは範囲を確かめずに
 * 読むので、超えるとファームが止まる)。
 */
export async function getMacros(transport: Transport): Promise<MacroAction[][]> {
  const count = (await send(transport, [CMD_VIA_MACRO_GET_COUNT], LONG))[1]
  const size = u16be(await send(transport, [CMD_VIA_MACRO_GET_BUFFER_SIZE], LONG), 1)
  if (count === 0 || size === 0) return []
  const buffer = new Uint8Array(size)
  let read = 0
  while (read < size) {
    const chunk = Math.min(BUFFER_FETCH_CHUNK, size - read)
    const data = await send(
      transport,
      [CMD_VIA_MACRO_GET_BUFFER, read >> 8, read & 0xff, chunk],
      LONG
    )
    buffer.set(data.subarray(4, 4 + chunk), read)
    read += chunk
    if (macroBufferComplete(buffer.subarray(0, read), count)) break
  }
  return decodeMacroBuffer(buffer.subarray(0, read), count)
}

/**
 * コンボを読む(枠の数だけ1往復ずつ)。使っていない枠(押すキーか出るキーが無い)は除く。
 * 使っている枠がどれかは読まないと分からないので、全部読む。
 */
export async function getCombos(transport: Transport, count: number): Promise<ComboEntry[]> {
  const combos: ComboEntry[] = []
  for (let index = 0; index < count; index++) {
    const data = await send(
      transport,
      [CMD_VIA_VIAL_PREFIX, CMD_VIAL_DYNAMIC_ENTRY_OP, DYNAMIC_VIAL_COMBO_GET, index],
      LONG
    )
    if (data[0] !== 0) continue
    const keys = [0, 1, 2, 3].map((i) => u16le(data, 1 + i * 2)).filter((raw) => raw !== 0)
    const output = u16le(data, 9)
    if (keys.length > 0 && output !== 0) combos.push({ index, keys, output })
  }
  return combos
}

export async function getDynamicEntryCount(
  transport: Transport
): Promise<{ tapDance: number; combo: number; keyOverride: number; altRepeatKey: number }> {
  const data = await send(
    transport,
    [CMD_VIA_VIAL_PREFIX, CMD_VIAL_DYNAMIC_ENTRY_OP, DYNAMIC_VIAL_GET_NUMBER_OF_ENTRIES],
    LONG
  )
  return {
    tapDance: data[0],
    combo: data[1],
    keyOverride: data[2],
    altRepeatKey: data[3]
  }
}

export async function getTapDance(transport: Transport, index: number): Promise<TapDanceEntry> {
  const data = await send(
    transport,
    [CMD_VIA_VIAL_PREFIX, CMD_VIAL_DYNAMIC_ENTRY_OP, DYNAMIC_VIAL_TAP_DANCE_GET, index],
    LONG
  )
  if (data[0] !== 0) throw new ProtocolError(`Tap Dance ${index}を読めなかった`)
  return {
    onTap: u16le(data, 1),
    onHold: u16le(data, 3),
    onDoubleTap: u16le(data, 5),
    onTapHold: u16le(data, 7),
    tappingTerm: u16le(data, 9)
  }
}

/**
 * キーマップに無くても読んでおくTap Danceの枠の数(先頭から)。
 * 表示に要るのは使っている枠だけだが、絞りすぎないよう少し余裕を持たせている。
 */
export const TAP_DANCE_ALWAYS_READ = 5

/**
 * 読むTap Danceの番号(昇順)。キーマップとノブで使っている枠と、先頭のTAP_DANCE_ALWAYS_READ個。
 *
 * VialはTap Danceの枠を32個ほど持つが、実際に使うのは数個。1枠1往復なので、
 * 全部読むと読み込みの1/4を占める(Bluetoothでは1往復 約0.5秒)。
 */
export function tapDanceToRead(
  count: number,
  keymap: number[][][],
  encoders: number[][][]
): number[] {
  const indices = new Set<number>()
  for (let i = 0; i < Math.min(count, TAP_DANCE_ALWAYS_READ); i++) indices.add(i)
  for (const raw of [...keymap.flat(2), ...encoders.flat(2)]) {
    const keycode = decodeKeycode(raw)
    if (keycode.kind === 'tapDance' && keycode.index < count) indices.add(keycode.index)
  }
  return [...indices].sort((a, b) => a - b)
}

/** 要る枠だけ読み、枠の数ぶんの配列にして返す(読まない枠はundefined)。 */
export async function readTapDance(
  transport: Transport,
  count: number,
  keymap: number[][][],
  encoders: number[][][],
  onStep?: StepReporter
): Promise<Array<TapDanceEntry | undefined>> {
  const entries = new Array<TapDanceEntry | undefined>(count).fill(undefined)
  const indices = tapDanceToRead(count, keymap, encoders)
  for (const [i, index] of indices.entries()) {
    entries[index] = await getTapDance(transport, index)
    onStep?.(i + 1, indices.length)
  }
  return entries
}
