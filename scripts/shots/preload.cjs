/**
 * 撮影用のwindow.api(アプリではplatform/tauri.tsが用意するもの)。設定をメモリに持つだけのものを渡す。
 * これがあるとレイヤー名の欄など「保存できるときだけ出るもの」も撮れる。
 * ウィンドウのモードはSHOTS_WINDOW_MODEで決める(オーバーレイの画面も撮るため)。
 */
const mode = process.env.SHOTS_WINDOW_MODE === 'overlay' ? 'overlay' : 'normal'
const settings = {
  mode,
  labelMode: 'jis',
  theme: process.env.SHOTS_THEME === 'light' ? 'light' : 'dark',
  overlayOpacity: 0.82,
  overlayAutoFade: true,
  overlayFadedOpacity: 0.2,
  overlayBlur: false,
  overlayHand: 'both',
  overlayView: 'keys',
  showLayerTriggers: false,
  showCombos: true,
  tappingTerm: 200,
  toggleShortcut: 'Ctrl+Alt+K',
  keyHeatmap: false,
  chromaKey: 'off',
  keyHistory: false,
  grantedDevices: [{ vendorId: 0xe118, productId: 1, name: 'Cornix LP' }],
  layerNames: {},
  layerColors: {}
}
const noop = () => undefined

// 読み込むファイルを選んだことにする(撮るときはダイアログを出せない)
const importedSettings = {
  labelMode: 'us',
  overlayOpacity: 0.6,
  overlayBlur: true,
  tappingTerm: 250,
  toggleShortcut: 'Ctrl+Alt+J',
  layerNames: { '16882930253541522617': ['', '数字', '記号'] },
  layerColors: { 1234567: [null, 5] }
}

window.api = {
  // 撮った絵を毎回同じにするため、版とビルド時刻は決め打ちにする
  getAppInfo: async () => ({
    version: '0.0.0-shots',
    runtime: 'WebView2 153.0.4234.48',
    buildTime: '2026-01-01T00:00:00.000Z',
    logPath: 'C:\\Users\\shots\\AppData\\Roaming\\live-keymap-viewer\\log.txt'
  }),
  // 撮るときはネットワークに出ない。インストーラーで入れていない扱いにする
  checkForUpdate: async () => ({ kind: 'unsupported' }),
  applyUpdate: async () => undefined,
  getSettings: async () => ({ ...settings }),
  updateSettings: async (patch) => Object.assign(settings, patch) && { ...settings },
  setLayerName: async (uid, layer, name) => {
    const list = [...(settings.layerNames[uid] ?? [])]
    while (list.length <= layer) list.push('')
    list[layer] = name
    settings.layerNames[uid] = list
    return list
  },
  setLayerColor: async (uid, layer, color) => {
    const list = [...(settings.layerColors[uid] ?? [])]
    while (list.length <= layer) list.push(null)
    list[layer] = color
    settings.layerColors[uid] = list
    return list
  },
  forgetDevice: async (vendorId, productId) => {
    settings.grantedDevices = settings.grantedDevices.filter(
      (d) => d.vendorId !== vendorId || d.productId !== productId
    )
    return settings.grantedDevices
  },
  isShortcutRegistered: async () => true,
  getAutostart: async () => false,
  setAutostart: async (enabled) => enabled,
  exportPdf: async () => null,
  saveText: async () => null,
  exportSettings: async () => null,
  openSettingsFile: async () => ({
    kind: 'ready',
    fileName: 'live-keymap-viewer-settings-2026-01-01.json',
    text: JSON.stringify({ settings: importedSettings }),
    settings: { ...settings, ...importedSettings }
  }),
  applySettingsFile: async () => Object.assign(settings, importedSettings) && { ...settings },
  getMode: async () => mode,
  toggleMode: async () => mode,
  setOverlayBlurActive: noop,
  setIgnoreMouseEvents: noop,
  moveBy: noop,
  resizeBy: noop,
  snapWindow: noop,
  setOverlayCrop: noop,
  onChooseDevice: () => noop,
  chooseDevice: noop,
  onReleaseHid: () => noop,
  hidReleased: noop,
  report: noop,
  openLog: noop
}
