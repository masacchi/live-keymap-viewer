/**
 * キーボードの身元・定義・キーマップ・ノブ・レイアウトオプションを読むコマンド。
 * 1つずつの、送るバイト列と応答の解釈。
 */

import {
  BUFFER_FETCH_CHUNK,
  CMD_VIA_GET_KEYBOARD_VALUE,
  CMD_VIA_GET_LAYER_COUNT,
  CMD_VIA_GET_PROTOCOL_VERSION,
  CMD_VIA_KEYMAP_GET_BUFFER,
  CMD_VIA_VIAL_PREFIX,
  CMD_VIAL_GET_DEFINITION,
  CMD_VIAL_GET_ENCODER,
  CMD_VIAL_GET_KEYBOARD_ID,
  CMD_VIAL_GET_SIZE,
  MSG_LEN,
  VIA_LAYOUT_OPTIONS
} from './constants'
import { LONG, ProtocolError, type StepReporter, send, u16be, u32be, u32le } from './protocol'
import type { SendOptions, Transport } from './transport'
import type { KeyboardSnapshot, VialDefinition } from './types'
import { decompressDefinition } from './xz'

export async function getViaProtocol(transport: Transport): Promise<number> {
  const data = await send(transport, [CMD_VIA_GET_PROTOCOL_VERSION], LONG)
  return u16be(data, 1)
}

export async function getKeyboardId(
  transport: Transport
): Promise<{ vialProtocol: number; uid: string }> {
  const data = await send(transport, [CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_KEYBOARD_ID], LONG)
  let uid = 0n
  for (let i = 7; i >= 0; i--) uid = (uid << 8n) | BigInt(data[4 + i])
  return { vialProtocol: u32le(data, 0), uid: uid.toString() }
}

export async function getLayerCount(transport: Transport): Promise<number> {
  const data = await send(transport, [CMD_VIA_GET_LAYER_COUNT], LONG)
  return data[1]
}

/** 定義ブロック(XZで圧縮したJSON)のバイト数。 */
export async function getDefinitionSize(transport: Transport): Promise<number> {
  const data = await send(transport, [CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_SIZE], LONG)
  const size = u32le(data, 0)
  if (size === 0 || size > 1 << 20) {
    throw new ProtocolError(`定義のサイズが異常です(${size}バイト)`)
  }
  return size
}

/** 定義ブロックを全部集めて展開し、JSONにする。sizeを渡さなければ先に問い合わせる。 */
export async function getDefinition(
  transport: Transport,
  size?: number,
  onStep?: StepReporter
): Promise<VialDefinition> {
  let remaining = size ?? (await getDefinitionSize(transport))
  const blocks = Math.ceil(remaining / MSG_LEN)

  const chunks: Uint8Array[] = []
  let total = 0
  for (let block = 0; remaining > 0; block++) {
    // ファームは下位2バイトしか読まないが、vial-guiに合わせてu32 LEで送る
    const data = await send(transport, [
      CMD_VIA_VIAL_PREFIX,
      CMD_VIAL_GET_DEFINITION,
      block & 0xff,
      (block >> 8) & 0xff,
      (block >> 16) & 0xff,
      (block >> 24) & 0xff
    ])
    const take = Math.min(remaining, MSG_LEN)
    chunks.push(data.subarray(0, take))
    total += take
    remaining -= MSG_LEN
    onStep?.(block + 1, blocks)
  }

  const payload = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    payload.set(chunk, offset)
    offset += chunk.length
  }

  const json = new TextDecoder().decode(await decompressDefinition(payload))
  return JSON.parse(json) as VialDefinition
}

/** キーマップの大きさと中身。全体を読むときと、手元と1かけらずつ比べるときに使う。 */
export type KeymapShape = Pick<KeyboardSnapshot, 'layers' | 'rows' | 'cols' | 'keymap'>

function keymapBytes({ layers, rows, cols }: Omit<KeymapShape, 'keymap'>): number {
  return layers * rows * cols * 2
}

/** キーマップ全体を28バイトずつ読むときの回数。 */
export function keymapChunkCount(shape: KeymapShape): number {
  return Math.ceil(keymapBytes(shape) / BUFFER_FETCH_CHUNK)
}

/** キーマップのoffsetバイト目から1かけら(最大28バイト。末尾はsizeまで)を読む。 */
async function readKeymapChunk(
  transport: Transport,
  offset: number,
  size: number,
  options: SendOptions
): Promise<Uint8Array> {
  const chunk = Math.min(size - offset, BUFFER_FETCH_CHUNK)
  const data = await send(
    transport,
    [CMD_VIA_KEYMAP_GET_BUFFER, (offset >> 8) & 0xff, offset & 0xff, chunk],
    options
  )
  return data.subarray(4, 4 + chunk)
}

/**
 * 編集の見張りの要求は送り直さない。要求は1本のキューに並ぶので、LONGのままだと、応答が詰まったときに
 * キューを10秒ふさいで押下を読めなくなる。
 */
const WATCH: SendOptions = { retries: 1, timeoutMs: 200 }

/** index番目のかけらを1往復で読み、手元と同じか。失敗はそのまま投げる。 */
export async function keymapChunkMatches(
  transport: Transport,
  shape: KeymapShape,
  index: number
): Promise<boolean> {
  const offset = index * BUFFER_FETCH_CHUNK
  const data = await readKeymapChunk(transport, offset, keymapBytes(shape), WATCH)
  const { rows, cols, keymap } = shape
  return data.every((byte, i) => {
    const at = offset + i
    const key = at >> 1
    const layer = Math.floor(key / (rows * cols))
    const row = Math.floor(key / cols) % rows
    const code = keymap[layer][row][key % cols]
    return byte === (at % 2 === 0 ? code >> 8 : code & 0xff) // キーコードはbig-endian
  })
}

/** キーマップ全体を読み、[layer][row][col]に組み直す。 */
export async function getKeymap(
  transport: Transport,
  layers: number,
  rows: number,
  cols: number,
  onStep?: StepReporter
): Promise<number[][][]> {
  const size = keymapBytes({ layers, rows, cols })
  const buffer = new Uint8Array(size)
  const chunks = Math.ceil(size / BUFFER_FETCH_CHUNK)

  for (let offset = 0; offset < size; offset += BUFFER_FETCH_CHUNK) {
    buffer.set(await readKeymapChunk(transport, offset, size, LONG), offset)
    onStep?.(offset / BUFFER_FETCH_CHUNK + 1, chunks)
  }

  const keymap: number[][][] = []
  for (let layer = 0; layer < layers; layer++) {
    const layerRows: number[][] = []
    for (let row = 0; row < rows; row++) {
      const rowKeys: number[] = []
      for (let col = 0; col < cols; col++) {
        const at = (layer * rows * cols + row * cols + col) * 2
        rowKeys.push(u16be(buffer, at)) // キーコードはbig-endian
      }
      layerRows.push(rowKeys)
    }
    keymap.push(layerRows)
  }
  return keymap
}

export async function getEncoders(
  transport: Transport,
  layers: number,
  count: number,
  onStep?: StepReporter
): Promise<number[][][]> {
  const out: number[][][] = []
  for (let layer = 0; layer < layers; layer++) {
    const perLayer: number[][] = []
    for (let index = 0; index < count; index++) {
      const data = await send(
        transport,
        [CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_ENCODER, layer, index],
        LONG
      )
      perLayer.push([u16be(data, 0), u16be(data, 2)])
      onStep?.(layer * count + index + 1, layers * count)
    }
    out.push(perLayer)
  }
  return out
}

export async function getLayoutOptions(transport: Transport): Promise<number> {
  const data = await send(transport, [CMD_VIA_GET_KEYBOARD_VALUE, VIA_LAYOUT_OPTIONS], LONG)
  return u32be(data, 2)
}
