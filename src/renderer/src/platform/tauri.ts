/**
 * Tauri(デスクトップ版)で動いているときに、`window.api`とHIDを用意する。
 *
 * 画面のほかの部分は`window.api`(shared/ipc.tsのRendererApi)とWebHIDの形だけを知っていて、
 * Tauriを直接は呼ばない。ここがその2つをRustのコマンド(src-tauri/src/commands.rs)につなぐ。
 *
 * ブラウザで開いたとき(`npm run dev`)は何もしない。`window.api`はundefinedのままで、
 * HIDはブラウザのWebHIDを使う(Chrome / Edgeなら実機にも接続できる)。
 *
 * **このファイルはいちばん先に読み込む**(main.tsxの先頭)。部品は最初の描画から`window.api`を使う。
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { type EventCallback, listen } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import type {
  AppInfo,
  HidCandidate,
  RendererApi,
  SettingsImport,
  UpdateStatus
} from '../../../shared/ipc'
import type { GrantedDevice, Settings, WindowMode } from '../../../shared/settings'
import {
  NativeHid,
  type NativeHidBackend,
  type NativeHidInfo,
  type NativePollEvent,
  type NativeQueueBackend,
  type NativeSendOutcome
} from '../hid/nativeHid'
import type { HidLike } from '../session/keyboardConnection'

declare const __BUILD_TIME__: string | undefined

/** ビルドした時刻(vite.config.tsのdefineで埋める)。devでは空。 */
const BUILD_TIME = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : ''

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/**
 * 候補が複数あったときの選択。候補を出すのも選ばれるのを待つのも画面の中
 * (nativeHid.tsのrequestDevice)なので、選択画面の部品とここでつなぐ。
 */
class DeviceChooser {
  private readonly handlers = new Set<(devices: HidCandidate[]) => void>()
  private pending: ((deviceId: string | null) => void) | null = null

  subscribe(handler: (devices: HidCandidate[]) => void): () => void {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }

  request(candidates: HidCandidate[]): Promise<string | null> {
    // 前の選択が終わっていなければ取り消してから次へ(放っておくと前の要求がいつまでも終わらない)
    this.resolve(null)
    return new Promise((resolve) => {
      this.pending = resolve
      for (const handler of this.handlers) handler(candidates)
    })
  }

  resolve(deviceId: string | null): void {
    const pending = this.pending
    this.pending = null
    pending?.(deviceId)
  }
}

/**
 * Rustからのイベントを受ける。戻り値を呼ぶと解除。
 *
 * `own`はこのウィンドウ宛ての知らせ(emit_toで送るもの)。全ウィンドウ宛ての`listen`で受けると、
 * ほかのウィンドウ宛てのもの(モード切り替え中の古いウィンドウへの解放の依頼など)まで届く。
 */
function subscribe<T>(event: string, handler: EventCallback<T>, own = false): () => void {
  const unlisten = own ? getCurrentWebviewWindow().listen(event, handler) : listen(event, handler)
  return () => {
    void unlisten.then((stop) => stop())
  }
}

/** Rustから来る形。バイト列は数の配列で届く(src-tauri/src/link.rs・poll.rs)。 */
type WireBytes<T> = T extends { data: Uint8Array } ? Omit<T, 'data'> & { data: number[] } : T

/** Rustの1本のキュー(src-tauri/src/link.rs)をつなぐ。 */
function createQueueBackend(): NativeQueueBackend {
  return {
    send: async (handle, request, options) => {
      const outcome = await invoke<WireBytes<NativeSendOutcome>>('hid_send', {
        handle,
        data: Array.from(request),
        options
      })
      return outcome.kind === 'ok' ? { ...outcome, data: Uint8Array.from(outcome.data) } : outcome
    },
    startPolling: (handle, spec, onEvent) => {
      const channel = new Channel<WireBytes<NativePollEvent>>()
      channel.onmessage = (event) =>
        onEvent(event.kind === 'data' ? { ...event, data: Uint8Array.from(event.data) } : event)
      return invoke<number>('hid_poll_start', {
        handle,
        spec: { ...spec, request: Array.from(spec.request) },
        onEvent: channel
      })
    },
    stopPolling: (handle, pollId) => invoke('hid_poll_stop', { handle, id: pollId })
  }
}

function createHidBackend(chooser: DeviceChooser): NativeHidBackend {
  return {
    devices: (grantedOnly) => invoke('hid_devices', { grantedOnly }),
    remember: (device) =>
      invoke('hid_remember', {
        vendorId: device.vendorId,
        productId: device.productId,
        name: device.productName
      }),
    choose: (candidates) => chooser.request(candidates),
    open: (path, onReport) => {
      const channel = new Channel<number[]>()
      channel.onmessage = (bytes) => onReport(Uint8Array.from(bytes))
      return invoke('hid_open', { path, onReport: channel })
    },
    write: (handle, data) => invoke('hid_write', { handle, data: Array.from(data) }),
    close: (handle) => invoke('hid_close', { handle }),
    queue: createQueueBackend(),
    subscribe: ({ connect, disconnect }) => {
      const stops = [
        subscribe<NativeHidInfo>('hid-connect', (event) => connect(event.payload)),
        subscribe<NativeHidInfo>('hid-disconnect', (event) => disconnect(event.payload))
      ]
      return () => {
        for (const stop of stops) stop()
      }
    }
  }
}

function createApi(chooser: DeviceChooser): RendererApi {
  // 戻り値を待たない呼び出し(ドラッグ中に毎フレーム送るものなど)。失敗しても画面は止めない
  const send = (command: string, args?: Record<string, unknown>): void => {
    void invoke(command, args).catch(() => undefined)
  }
  return {
    getAppInfo: async () => ({
      ...(await invoke<Omit<AppInfo, 'buildTime'>>('app_info')),
      buildTime: BUILD_TIME
    }),
    getSettings: () => invoke<Settings>('settings_get'),
    updateSettings: (patch) => invoke<Settings>('settings_update', { patch }),
    setLayerName: (uid, layer, name) =>
      invoke<string[]>('settings_set_layer_name', { uid, layer, name }),
    setLayerColor: (uid, layer, color) =>
      invoke<Array<number | null>>('settings_set_layer_color', { uid, layer, color }),
    forgetDevice: (vendorId, productId) =>
      invoke<GrantedDevice[]>('settings_forget_device', { vendorId, productId }),
    isShortcutRegistered: (shortcut) => invoke<boolean>('shortcut_registered', { shortcut }),
    getAutostart: () => invoke<boolean>('autostart_get'),
    setAutostart: (enabled) => invoke<boolean>('autostart_set', { enabled }),
    exportPdf: (pdf) => invoke<string | null>('pdf_export', { export: pdf }),
    saveText: (kind, fileName, text) =>
      invoke<string | null>('text_save', { kind, fileName, text }),
    exportSettings: (fileName) => invoke<string | null>('settings_export', { fileName }),
    openSettingsFile: () => invoke<SettingsImport | null>('settings_import_open'),
    applySettingsFile: (text) => invoke<Settings>('settings_import_apply', { text }),

    getMode: () => invoke<WindowMode>('window_get_mode'),
    toggleMode: () => invoke<WindowMode>('window_toggle_mode'),
    setOverlayBlurActive: (active) => send('window_set_overlay_blur_active', { active }),

    setIgnoreMouseEvents: (ignore) => send('window_set_ignore_mouse', { ignore }),
    moveBy: (dx, dy) => send('window_move_by', { dx, dy }),
    resizeBy: (dw, dh) => send('window_resize_by', { dw, dh }),
    snapWindow: (target) => send('window_snap', { target }),
    setOverlayCrop: (crop) => send('window_set_overlay_crop', { crop }),

    onChooseDevice: (handler) => chooser.subscribe(handler),
    chooseDevice: (deviceId) => chooser.resolve(deviceId),

    onReleaseHid: (handler) => subscribe('hid-release', () => handler(), true),
    hidReleased: () => send('hid_released'),

    report: (level, message, detail) => send('log_report', { level, message, detail }),
    openLog: () => send('log_open'),

    checkForUpdate: (force) => invoke<UpdateStatus>('update_check', { force }),
    applyUpdate: () => invoke('update_apply')
  }
}

/**
 * クリック透過中にRustから届くカーソルの位置を、mousemoveとして流す。
 *
 * 操作パネル(components/OverlayControls.tsx)はmousemoveを見て、ポインタが乗ったときだけ透過を切る。
 * ところがクリック透過中はウィンドウにmousemoveが届かないので、Rustがカーソルの位置を送ってくる
 * (src-tauri/src/windows.rsのstart_cursor_forwarding)。同じ形のmousemoveにしておけば、
 * 操作パネルは透過中かどうかを気にしなくてよい。
 */
function forwardOverlayCursor(): void {
  subscribe<[number, number]>(
    'overlay-cursor',
    ({ payload: [x, y] }) => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }))
    },
    true
  )
}

function install(): HidLike {
  const chooser = new DeviceChooser()
  window.api = createApi(chooser)
  forwardOverlayCursor()
  // NativeHidはHIDのうちアプリが使うところだけを持つ(型の全部は満たさない)
  return new NativeHid(createHidBackend(chooser)) as unknown as HidLike
}

/** Tauriで動いているときのHID。ブラウザではnull(navigator.hidを使う)。 */
export const nativeHid: HidLike | null = isTauri ? install() : null
