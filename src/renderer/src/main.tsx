// Tauriで動いているならwindow.apiとHIDを用意する。部品より先に読み込むこと
import './platform/tauri'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { reportError } from './lib/report'
import { followColorScheme } from './lib/theme'
import './styles.css'

// Reactの外で起きたエラー(非同期の失敗など)もログに残す。
// 配布ビルドではDevToolsを開けないので、実機で何が起きたかはこれでしか分からない
window.addEventListener('error', (event) => {
  reportError(event.message, event.error instanceof Error ? event.error.stack : undefined)
})
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  reportError(
    reason instanceof Error ? reason.message : String(reason),
    reason instanceof Error ? reason.stack : undefined
  )
})
// CSPで止めた読み込みは例外にならず、上の2つでは拾えないので、別に残す。同じものが描画のたびに
// 起きてログが埋まらないように、1回だけにする
const violations = new Set<string>()
document.addEventListener('securitypolicyviolation', (event) => {
  const violation = `${event.effectiveDirective} ${event.blockedURI}`
  if (violations.has(violation)) return
  violations.add(violation)
  reportError(`CSPで止めた: ${violation}`)
})

// 配色は描く前に決める。ウィンドウは読み込みが終わるまで隠してあるので、違う配色は見えない
const colorScheme = window.matchMedia('(prefers-color-scheme: light)')
const print = window.matchMedia('print')
const follow = (): (() => void) =>
  followColorScheme(colorScheme, document.documentElement, () => print.matches)
let stopFollowing = follow()
const resumeFollowing = (): void => {
  stopFollowing = follow()
}
// モードを切り替えるときは、新しいウィンドウを作った時点で、まだ見えているこのウィンドウの
// prefers-color-schemeまで変わる(WebView2の配色はプロファイルで1つ)。閉じる前の合図
// (キーボードの解放の依頼)で付いていくのをやめる。切り替えが取り消されて残ったときは、
// 次の操作でまた付いていく
window.api?.onReleaseHid(() => {
  stopFollowing()
  window.addEventListener('pointerdown', resumeFollowing, { once: true })
})

const root = document.getElementById('root')
if (!root) throw new Error('index.htmlに#rootが無い')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
