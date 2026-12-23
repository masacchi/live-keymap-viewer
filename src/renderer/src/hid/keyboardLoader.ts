/**
 * 読み込みの段取り。コマンドをどの順に読むか、進み具合、キャッシュとの照合、
 * KeyboardSnapshotの組み立て。
 */

import type { ComboEntry, MacroAction } from '../keycodes/dynamicEntries'
import type { HoldMode, TapDanceEntry } from '../keycodes/tapDance'
import { buildGeometry } from '../layout/geometry'
import { SUPPORTED_VIA_PROTOCOL, SUPPORTED_VIAL_PROTOCOL, VIAL_PROTOCOL_DYNAMIC } from './constants'
import {
  getCombos,
  getComboTerm,
  getDynamicEntryCount,
  getHoldMode,
  getMacros,
  getTappingTerm,
  readTapDance,
  usesMacros
} from './featureCommands'
import {
  getDefinition,
  getDefinitionSize,
  getEncoders,
  getKeyboardId,
  getKeymap,
  getLayerCount,
  getLayoutOptions,
  getViaProtocol
} from './keyboardCommands'
import { ProtocolError, type StepReporter } from './protocol'
import { isMatrixTestSupported } from './runtimeCommands'
import type { Transport } from './transport'
import type { KeyboardSnapshot, VialDefinition } from './types'

/**
 * 読み込みがどこまで進んだか。1往復ごとに知らせる。
 * USBなら一瞬だが、Bluetoothでは1往復 約0.5秒で、読み込み全体が数十秒かかる。
 */
export interface LoadProgress {
  stage: 'definition' | 'keymap' | 'encoders' | 'tapDance'
  done: number
  total: number
}

/**
 * 読み込んだ定義の置き場所。キーボードのUIDと、圧縮した定義のバイト数で引く。
 *
 * 定義はファームを焼き直さない限り変わらないので、接続するたびに読まなくてよい。読まずに済めば、
 * 応答を照合できない0xFE系の要求(Bluetoothでは取り違えると定義の展開が壊れる)も減る。
 * 焼き直して中身が変わってもバイト数が同じ、ということはあり得るので、手動の再読み込みでは
 * キャッシュを使わずに読み直す(LoadOptions.refreshDefinition)。
 */
export interface DefinitionCache {
  get(uid: string, size: number): VialDefinition | null
  set(uid: string, size: number, definition: VialDefinition): void
}

/**
 * キーマップ側のキャッシュ。キーボードのUIDで引く。
 *
 * 定義(物理配置)はDefinitionCacheが持つ。こちらは**Vialで編集され得るところ**
 * (キーマップ・Tap Dance・エンコーダー・レイアウトオプション)を覚えておき、
 * 接続した直後に**まずキャッシュで画面を出す**ために使う。裏で読み直して、違っていれば差し替える。
 *
 * これが無いと、モードを切り替えるたび・再接続するたびに70往復ほど待つことになる
 * (USBで数秒、Bluetoothでは30秒)。そのあいだ画面には何も出ない。
 */
export interface CachedKeymap {
  /** 圧縮した定義のバイト数。ファームを焼き直したら変わるので、違えば捨てる。 */
  definitionSize: number
  layers: number
  rows: number
  cols: number
  keymap: number[][][]
  tapDance: Array<TapDanceEntry | undefined>
  encoders: number[][][]
  layoutOptions: number
  /** 長押しの判定時間。これを持たない前の版のキャッシュでは無い(読めなかったのと同じに扱う)。 */
  tappingTerm?: number | null
  /** 長押しの判定のしかた。これを持たない前の版のキャッシュでは無い。 */
  holdMode?: HoldMode | null
  macros?: MacroAction[][]
  combos?: ComboEntry[]
  /** コンボの猶予時間。これを持たない前の版のキャッシュでは無い。 */
  comboTerm?: number | null
}

export interface KeymapCache {
  get(uid: string): CachedKeymap | null
  set(uid: string, value: CachedKeymap): void
}

/** スナップショットから、キャッシュに残すところだけを取り出す。 */
export function toCachedKeymap(snapshot: KeyboardSnapshot): CachedKeymap {
  return {
    definitionSize: snapshot.definitionSize,
    layers: snapshot.layers,
    rows: snapshot.rows,
    cols: snapshot.cols,
    keymap: snapshot.keymap,
    tapDance: snapshot.tapDance,
    encoders: snapshot.encoders,
    layoutOptions: snapshot.layoutOptions,
    tappingTerm: snapshot.tappingTerm,
    holdMode: snapshot.holdMode,
    macros: snapshot.macros,
    combos: snapshot.combos,
    comboTerm: snapshot.comboTerm
  }
}

export interface CacheSet {
  definitionCache?: DefinitionCache
  keymapCache?: KeymapCache
}

/**
 * キャッシュだけでスナップショットを組み立てる。使えなければnull(呼んだ側が普通に読む)。
 *
 * 読むのは身元だけ(VIAの版・Vialの版とUID・定義のバイト数の**3往復**)。
 * 定義とキーマップの両方がキャッシュにあり、バイト数も行列の大きさも合っているときだけ返す。
 * 中身が古い可能性は残るので、呼んだ側が裏で読み直して確認する(session/keyboardSession.ts)。
 */
export async function loadCachedKeyboard(
  transport: Transport,
  { definitionCache, keymapCache }: CacheSet
): Promise<KeyboardSnapshot | null> {
  if (!definitionCache || !keymapCache) return null

  const viaProtocol = await getViaProtocol(transport)
  const { vialProtocol, uid } = await getKeyboardId(transport)
  // 未対応のプロトコルは、普通に読ませてそちらでエラーにする(文言が1か所で済む)
  if (viaProtocol !== SUPPORTED_VIA_PROTOCOL || vialProtocol !== SUPPORTED_VIAL_PROTOCOL)
    return null

  const cached = keymapCache.get(uid)
  if (!cached) return null

  const definitionSize = await getDefinitionSize(transport)
  if (cached.definitionSize !== definitionSize) return null
  const definition = definitionCache.get(uid, definitionSize)
  if (!definition) return null
  // 定義とキーマップが食い違っていたら(別々に古くなった)使わない
  if (definition.matrix.rows !== cached.rows || definition.matrix.cols !== cached.cols) return null

  return {
    viaProtocol,
    vialProtocol,
    uid,
    definition,
    definitionSize,
    layers: cached.layers,
    rows: cached.rows,
    cols: cached.cols,
    keymap: cached.keymap,
    tapDance: cached.tapDance,
    encoders: cached.encoders,
    layoutOptions: cached.layoutOptions,
    tappingTerm: cached.tappingTerm ?? null,
    holdMode: cached.holdMode ?? null,
    macros: cached.macros ?? [],
    combos: cached.combos ?? [],
    comboTerm: cached.comboTerm ?? null,
    matrixTestSupported: isMatrixTestSupported(vialProtocol, cached.rows, cached.cols)
  }
}

export interface LoadOptions {
  /** 定義のキャッシュ。無ければ毎回読む。 */
  definitionCache?: DefinitionCache
  /** trueならキャッシュがあっても読み、読んだものでキャッシュを置き換える。 */
  refreshDefinition?: boolean
  /** 1往復ごとに進み具合を知らせる。 */
  onProgress?: (progress: LoadProgress) => void
}

/** onProgressを段ごとのStepReporterにする。 */
function reporter(options: LoadOptions, stage: LoadProgress['stage']): StepReporter | undefined {
  const { onProgress } = options
  return onProgress && ((done, total) => onProgress({ stage, done, total }))
}

async function loadDefinition(
  transport: Transport,
  uid: string,
  options: LoadOptions
): Promise<{ definition: VialDefinition; size: number }> {
  const { definitionCache, refreshDefinition = false } = options
  const onStep = reporter(options, 'definition')
  // サイズは常に先に聞く。キャッシュの鍵であり、スナップショットにも残すため
  const size = await getDefinitionSize(transport)
  const cached = refreshDefinition ? null : definitionCache?.get(uid, size)
  if (cached) return { definition: cached, size }
  const definition = await getDefinition(transport, size, onStep)
  definitionCache?.set(uid, size, definition)
  return { definition, size }
}

/** キーマップ・定義・Tap Danceを一通り読み込む。 */
export async function loadKeyboard(
  transport: Transport,
  options: LoadOptions = {}
): Promise<KeyboardSnapshot> {
  const viaProtocol = await getViaProtocol(transport)
  const { vialProtocol, uid } = await getKeyboardId(transport)

  if (viaProtocol !== SUPPORTED_VIA_PROTOCOL || vialProtocol !== SUPPORTED_VIAL_PROTOCOL) {
    throw new ProtocolError(
      `未対応のプロトコル(VIA ${viaProtocol} / Vial ${vialProtocol})。` +
        `このアプリはVIA ${SUPPORTED_VIA_PROTOCOL} / Vial ${SUPPORTED_VIAL_PROTOCOL}だけに対応しています`
    )
  }

  const { definition, size: definitionSize } = await loadDefinition(transport, uid, options)
  const rows = definition.matrix.rows
  const cols = definition.matrix.cols
  const layers = await getLayerCount(transport)

  const dynamic =
    vialProtocol >= VIAL_PROTOCOL_DYNAMIC
      ? await getDynamicEntryCount(transport)
      : { tapDance: 0, combo: 0, keyOverride: 0, altRepeatKey: 0 }

  const keymap = await getKeymap(transport, layers, rows, cols, reporter(options, 'keymap'))

  // ノブにもTDを割り当てられるので、どのTap Danceを読むかはノブまで読んでから決める
  const encoderCount = countEncoders(definition)
  const encoders =
    encoderCount > 0
      ? await getEncoders(transport, layers, encoderCount, reporter(options, 'encoders'))
      : []

  const tapDance = await readTapDance(
    transport,
    dynamic.tapDance,
    keymap,
    encoders,
    reporter(options, 'tapDance')
  )

  const layoutOptions = definition.layouts.labels ? await getLayoutOptions(transport) : 0
  const tappingTerm = await getTappingTerm(transport)
  const holdMode = await getHoldMode(transport)
  const macros = usesMacros(keymap, encoders, tapDance) ? await getMacros(transport) : []
  const combos = await getCombos(transport, dynamic.combo)
  // 猶予時間は、使っているコンボがあるときだけ読む(使っていなければ往復を増やさない)
  const comboTerm = combos.length > 0 ? await getComboTerm(transport) : null

  return {
    viaProtocol,
    vialProtocol,
    uid,
    definition,
    definitionSize,
    layers,
    rows,
    cols,
    keymap,
    tapDance,
    encoders,
    layoutOptions,
    tappingTerm,
    holdMode,
    macros,
    combos,
    comboTerm,
    matrixTestSupported: isMatrixTestSupported(vialProtocol, rows, cols)
  }
}

/**
 * キーマップまわりだけ読み直す。
 *
 * 物理配置・customKeycodesが入っている定義JSONは、ファームを焼き直さないと
 * 変わらない(焼き直せばUSBごと再接続になる)。そこで定義は使い回し、Vialで編集され得るところ
 * (キーマップ、Tap Dance、エンコーダー、レイアウトオプション、長押しの判定時間)だけを読み直す。
 * 図を組み直さないので描画も跳ねない。
 */
export async function reloadKeymap(
  transport: Transport,
  previous: KeyboardSnapshot
): Promise<KeyboardSnapshot> {
  const layers = await getLayerCount(transport)
  const dynamic =
    previous.vialProtocol >= VIAL_PROTOCOL_DYNAMIC
      ? await getDynamicEntryCount(transport)
      : { tapDance: 0, combo: 0, keyOverride: 0, altRepeatKey: 0 }

  const keymap = await getKeymap(transport, layers, previous.rows, previous.cols)

  const encoderCount = countEncoders(previous.definition)
  const encoders = encoderCount > 0 ? await getEncoders(transport, layers, encoderCount) : []

  const tapDance = await readTapDance(transport, dynamic.tapDance, keymap, encoders)

  const layoutOptions = previous.definition.layouts.labels ? await getLayoutOptions(transport) : 0
  const tappingTerm = await getTappingTerm(transport)
  const holdMode = await getHoldMode(transport)
  const macros = usesMacros(keymap, encoders, tapDance) ? await getMacros(transport) : []
  const combos = await getCombos(transport, dynamic.combo)
  const comboTerm = combos.length > 0 ? await getComboTerm(transport) : null

  return {
    ...previous,
    layers,
    keymap,
    tapDance,
    encoders,
    layoutOptions,
    tappingTerm,
    holdMode,
    macros,
    combos,
    comboTerm
  }
}

/**
 * 読み直した結果が前と同じか(Vialで編集され得るところだけを比べる)。
 * 読み直しても(接続直後の確認・手動の読み直し)、たいていは何も変わっていない。
 */
export function keymapUnchanged(before: KeyboardSnapshot, after: KeyboardSnapshot): boolean {
  const editable = (s: KeyboardSnapshot) =>
    JSON.stringify([
      s.layers,
      s.keymap,
      s.tapDance,
      s.encoders,
      s.layoutOptions,
      s.tappingTerm,
      s.holdMode,
      s.macros,
      s.combos,
      s.comboTerm
    ])
  return editable(before) === editable(after)
}

/** 定義のKLEから、エンコーダーが何個あるかを数える。 */
export function countEncoders(definition: VialDefinition): number {
  const { encoders } = buildGeometry(definition.layouts.keymap)
  return encoders.reduce((max, encoder) => Math.max(max, encoder.index + 1), 0)
}
