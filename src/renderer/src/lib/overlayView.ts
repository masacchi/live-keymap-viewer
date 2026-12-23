/**
 * オーバーレイの見せ方(図 / レイヤー名だけ)を、いまの状態でどちらにするか。
 */
import type { OverlayView } from '../../../shared/settings'

/**
 * 実際の見せ方。押下を読んでいて、エラーも無いオーバーレイのときだけ、設定に従う。
 * ほかは図の画面にする(アンロックで押すキー・接続のボタン・エラーの帯が見えないと進めない)。
 */
export function effectiveOverlayView(state: {
  /** 設定(overlayView)。 */
  setting: OverlayView
  overlay: boolean
  status: string
  error: string | null
}): OverlayView {
  return state.overlay && state.status === 'ready' && state.error === null ? state.setting : 'keys'
}
