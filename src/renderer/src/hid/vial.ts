/**
 * Vial / VIAプロトコル。Transportの上に乗る薄い層の入口。中身は役割ごとのファイルにあり、ここは出し直すだけ。
 *
 *   protocol.ts          送り方と応答の照合
 *   keyboardCommands.ts  身元・定義・キーマップ・ノブ・レイアウトオプション
 *   featureCommands.ts   QMK設定・マクロ・コンボ・Tap Dance
 *   runtimeCommands.ts   アンロックと押下の読み取り
 *   keyboardLoader.ts    読み込みの段取りとキャッシュとの照合
 *   types.ts             読んだ内容の型
 */

export {
  getCombos,
  getComboTerm,
  getDynamicEntryCount,
  getHoldMode,
  getMacros,
  getTapDance,
  getTappingTerm,
  TAP_DANCE_ALWAYS_READ,
  tapDanceToRead,
  usesMacros
} from './featureCommands'
export {
  getDefinition,
  getDefinitionSize,
  getEncoders,
  getKeyboardId,
  getKeymap,
  getLayerCount,
  getLayoutOptions,
  getViaProtocol,
  type KeymapShape,
  keymapChunkCount,
  keymapChunkMatches
} from './keyboardCommands'
export {
  type CachedKeymap,
  type CacheSet,
  countEncoders,
  type DefinitionCache,
  type KeymapCache,
  keymapUnchanged,
  type LoadOptions,
  type LoadProgress,
  loadCachedKeyboard,
  loadKeyboard,
  reloadKeymap,
  toCachedKeymap
} from './keyboardLoader'
export { echoLength, ProtocolError } from './protocol'
export {
  decodeMatrixState,
  getMatrixState,
  getUnlockStatus,
  isMatrixTestSupported,
  lock,
  matrixPollSpec,
  nextUnlockAction,
  type UnlockAction,
  unlockPoll,
  unlockStart
} from './runtimeCommands'
export type { KeyboardSnapshot, UnlockProgress, UnlockStatus, VialDefinition } from './types'
