/**
 * キーボードとの接続(session/keyboardConnection.ts)をReactにつなぐ薄いフック。
 *
 * デバイスの選び方・セッションの差し替え・切れたときの再接続はKeyboardConnectionが持つ。
 * ここでやるのは、状態をReactに渡すことだけ。
 *
 * Vialでの編集には、速い接続(USB)ならセッションが自分で気付いて反映する(keyboardSession.tsの
 * watchKeymap)。Bluetoothでは手動(「キーマップを読み直す」)だけにしてある。1回30秒以上かかり、
 * そのあいだ押下の表示も遅れるため。ウィンドウに戻ったことをきっかけには読まない(接続したときに
 * 読んでいる)。
 *
 * 押下が画面に出るまでの時間も、ここで測ってセッションの遅れのログに渡す(lib/paintTiming.ts)。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LocalStorageDefinitionCache } from '../hid/definitionCache'
import { LocalStorageKeymapCache } from '../hid/keymapCache'
import { measurePaint } from '../lib/paintTiming'
import { report, reportError, reportInfo } from '../lib/report'
import { nativeHid } from '../platform/tauri'
import { type ConnectionState, IDLE, KeyboardConnection } from '../session/keyboardConnection'

export type {
  ConnectionState as VialKeyboardState,
  ConnectionStatus
} from '../session/keyboardConnection'
export type { UnlockState } from '../session/keyboardSession'

/** 実機の定義とキーマップはキャッシュする(モックには使わない)。 */
const definitionCache = new LocalStorageDefinitionCache()
const keymapCache = new LocalStorageKeymapCache()

/**
 * 接続の出来事をログに残す見張り。**切れた理由は、実機では後から追えない**ので。
 *
 * 残すのは「エラーになった」「応答待ちに入った / 戻った(何秒詰まったか)」だけ。
 * 応答待ちはウィンドウのドラッグ中などに出る(keyboardSession.tsのSTALL_LIMIT_MS)ので、
 * 切断まで至ったのか、詰まって戻っただけなのかが、これで区別できる。
 */
function watchForLog(next: (state: ConnectionState) => void): (state: ConnectionState) => void {
  let lastError: string | null = null
  let stalledSince: number | null = null
  return (state) => {
    if (state.error !== lastError) {
      if (state.error) reportError(`接続: ${state.error}`)
      lastError = state.error
    }
    if (state.stalled && stalledSince === null) {
      stalledSince = Date.now()
      reportInfo('接続: 応答待ちに入った')
    } else if (!state.stalled && stalledSince !== null) {
      const seconds = ((Date.now() - stalledSince) / 1000).toFixed(1)
      reportInfo(`接続: 応答待ちから戻った(${seconds}秒)`)
      stalledSince = null
    }
    next(state)
  }
}

/**
 * @param tappingTerm 長押しと見なすまでの時間(設定)。変わったら動いている接続にもすぐ効かせる
 */
export function useVialKeyboard(tappingTerm?: number) {
  const [state, setState] = useState(IDLE)
  const connectionRef = useRef<KeyboardConnection | null>(null)

  // 接続はeffectの中で作って、片付けで捨てる。StrictModeでは開発時に2回走るが、
  // 1回目のものはdisposeされるので、HIDのイベントもタイマーも残らない
  useEffect(() => {
    const connection = new KeyboardConnection({
      // TauriではRustのhidapi、ブラウザ(npm run dev)ではWebHID
      hid: nativeHid ?? navigator.hid ?? null,
      definitionCache,
      keymapCache,
      log: report
    })
    connectionRef.current = connection
    const unsubscribe = connection.subscribe(watchForLog(setState))
    connection.start()
    return () => {
      unsubscribe()
      if (connectionRef.current === connection) connectionRef.current = null
      void connection.dispose()
    }
  }, [])

  /**
   * 押下が画面に出るまでの時間を測り、セッションの遅れのログに載せる(lib/paintTiming.ts)。
   * Appの中で呼ばれるので、図(KeyboardView)の書き換えが済んでから走る。
   * 片付けは返さない。返すと、次の変更で前の測定を取り消してしまう。
   */
  useLayoutEffect(() => {
    const at = state.layersAt
    if (at === null) return
    measurePaint(at, (reflectMs, paintMs) =>
      connectionRef.current?.recordRender(reflectMs, paintMs)
    )
  }, [state.layersAt])

  useEffect(() => {
    if (tappingTerm !== undefined) connectionRef.current?.setTappingTerm(tappingTerm)
  }, [tappingTerm])

  /**
   * Rust側からキーボードの解放を頼まれたら、セッションを閉じて知らせる。
   * モードの切り替えでこのウィンドウが作り直される直前に来る。新しいウィンドウの画面と
   * 同時に同じHIDを開いていると、応答が混ざって新しい方の読み込みが壊れる
   * (session/keyboardConnection.tsのrelease)。
   */
  useEffect(
    () =>
      window.api?.onReleaseHid(() => {
        const release = connectionRef.current?.release() ?? Promise.resolve()
        void release.finally(() => window.api?.hidReleased())
      }),
    []
  )

  const connect = useCallback(async () => {
    await connectionRef.current?.connect()
  }, [])

  const connectMock = useCallback(async () => {
    await connectionRef.current?.connectMock()
  }, [])

  const disconnect = useCallback(async () => {
    await connectionRef.current?.disconnect()
  }, [])

  /**
   * 手動の読み直し。定義もキャッシュを使わずに読み直す(ファームを焼き直したときの逃げ道)。
   * ポーリング中でなければ何もしない。
   */
  const reload = useCallback(async () => {
    await connectionRef.current?.reload({ full: true })
  }, [])

  /** モックのキーを押す/離す。モックでなければ何もしない。 */
  const toggleMockKey = useCallback((row: number, col: number) => {
    connectionRef.current?.toggleMockKey(row, col)
  }, [])

  return { ...state, connect, connectMock, disconnect, reload, toggleMockKey }
}
