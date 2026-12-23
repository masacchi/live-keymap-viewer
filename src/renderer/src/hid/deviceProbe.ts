/**
 * 同じキーボードが複数のインターフェースで見えているとき、実際に答えるものを選ぶ。
 *
 * Cornix LPはUSBとBluetoothの両方で接続していると、Windows上にVial用の
 * インターフェース(usagePage 0xFF60)が2つ現れる。VID/PIDは同じなので見分けが付かず、
 * 先頭のものを選ぶと、出力先でない側は何も答えずに「デバイスが応答しない」になる。
 *
 * そこで各候補に`[0xFE, 0x00]`(キーボードIDの問い合わせ)を送って確認する。
 * このコマンドはアンロック進行中でも必ず答える(docs/PROTOCOL.md §2)。
 * 答えたもののうち一番速いものを使うので、両方答える場合はUSB(往復数ms)が
 * BLE(十数〜数十ms)より優先される。
 */
import { CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_KEYBOARD_ID } from './constants'
import { openTransport } from './nativeTransport'

/**
 * 1候補あたりの待ち時間。答えない候補にかかる時間は最大これ × PROBE_RETRIES。
 * Bluetoothの往復(450ms前後)はこれより長いが、1回目の応答が遅れて届いた時点でWebHidTransportが
 * 往復時間を覚え、送り直した方の期限を延ばすので、答えるものとして選べる。
 */
const PROBE_TIMEOUT_MS = 300
const PROBE_RETRIES = 2

export interface ProbeResult {
  device: HIDDevice
  /** 往復にかかった時間(ms)。答えなければnull。 */
  latencyMs: number | null
  /**
   * Vialか。答えなければfalse。VIAだけの機器(無線レシーバーなど。usage pageが同じなので候補に並ぶ)は、
   * 知らないコマンドに`0xFF`(id_unhandled)を返すので、`data[0]`で見分けられる(docs/BLUETOOTH.md §2.6)。
   * Vialなら`data[0..3]`はvial_protocol(6など)。
   */
  vial: boolean
}

/** VIAのファームが、知らないコマンドに返す値(via.cのid_unhandled)。 */
const VIA_UNHANDLED = 0xff

/**
 * 1台に問い合わせて、答えるかどうかと往復時間を返す。確認したら閉じる。
 * デスクトップ版ではRustのキューを通す(openTransport)。
 */
export async function probeDevice(
  device: HIDDevice,
  now: () => number = () => performance.now()
): Promise<ProbeResult> {
  const transport = openTransport(device)
  try {
    await transport.open()
    const started = now()
    const data = await transport.send(
      new Uint8Array([CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_KEYBOARD_ID]),
      { timeoutMs: PROBE_TIMEOUT_MS, retries: PROBE_RETRIES }
    )
    return { device, latencyMs: now() - started, vial: data[0] !== VIA_UNHANDLED }
  } catch {
    return { device, latencyMs: null, vial: false }
  } finally {
    await transport.close().catch(() => undefined)
  }
}

/**
 * 候補の中から、答えるVialのうち一番速いものを選ぶ。どれも答えなければnull。
 * 答えてもVialでないもの(VIAだけの機器)は選ばない。
 * 候補が1つなら確認せずにそれを返す(答えなければ接続時のエラーで分かる)。
 */
export async function pickResponsiveDevice(
  candidates: readonly HIDDevice[],
  probe: (device: HIDDevice) => Promise<ProbeResult> = (device) => probeDevice(device)
): Promise<{ device: HIDDevice | null; results: ProbeResult[] }> {
  if (candidates.length <= 1) return { device: candidates[0] ?? null, results: [] }

  // 同じHIDを同時に開くと応答が混ざるので、1つずつ確認する
  const results: ProbeResult[] = []
  for (const candidate of candidates) results.push(await probe(candidate))

  const responsive = results
    .filter((r): r is ProbeResult & { latencyMs: number } => r.latencyMs !== null && r.vial)
    .sort((a, b) => a.latencyMs - b.latencyMs)
  return { device: responsive[0]?.device ?? null, results }
}
