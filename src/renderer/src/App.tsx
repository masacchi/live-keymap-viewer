/**
 * 画面全体の組み立て。状態と規則はフックに置き、ここは部品をつなぐだけにする。
 *
 *   useVialKeyboard … キーボードとの接続・押下・レイヤー
 *   useSettings     … 設定(settings.json)
 *   useKeymapGuide  … キーマップから読む案内(行き方・キーを探すの一覧・キーの名前)
 *   usePreview      … 図のプレビュー(乗せる・固定・キーの案内)と、戻す規則
 *   useOverlayFade  … オーバーレイを薄くするかと、後ろのぼかし
 */
import { type JSX, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppInfo, HidCandidate } from '../../shared/ipc'
import { DevicePicker } from './components/DevicePicker'
import { HeatmapBar } from './components/HeatmapBar'
import { ImageSheet } from './components/ImageSheet'
import { KeyboardFrame } from './components/KeyboardFrame'
import { KeyboardView } from './components/KeyboardView'
import { KeyFinder, RouteChips } from './components/KeyFinder'
import { KeyHistoryRow } from './components/KeyHistory'
import { LayerBadge } from './components/LayerBadge'
import { LayerStrip } from './components/LayerStrip'
import { LoadingPanel } from './components/LoadingPanel'
import { OverlayControls } from './components/OverlayControls'
import { PreviewNotice } from './components/PreviewNotice'
import { PrintSheet } from './components/PrintSheet'
import { SettingsPanel } from './components/SettingsPanel'
import { EmptyState, ErrorBanner } from './components/StatusViews'
import { Toolbar } from './components/Toolbar'
import { UnlockPanel } from './components/UnlockPanel'
import { useAppUpdate } from './hooks/useAppUpdate'
import { useEditNotice } from './hooks/useEditNotice'
import { useKeyHeatmap } from './hooks/useKeyHeatmap'
import { useKeymapGuide } from './hooks/useKeymapGuide'
import { FADE_DELAY_MS, overlayFaded, useOverlayBlurSync } from './hooks/useOverlayFade'
import { usePreview } from './hooks/usePreview'
import { useSettings } from './hooks/useSettings'
import { useSettingsFile } from './hooks/useSettingsFile'
import { useVialKeyboard } from './hooks/useVialKeyboard'
import { MOD_SHIFT } from './keycodes/decode'
import { keyNameFor } from './keycodes/labels'
import { shownKeys } from './layout/geometry'
import { effectiveOverlayHand, findHandSplit } from './layout/oneHand'
import { chromaBackground } from './lib/chromaKey'
import { cn } from './lib/cn'
import { copyAsPng, svgFrom } from './lib/copyImage'
import {
  countsFor,
  handShare,
  heatLevels,
  totalPresses,
  unknownCounts,
  unusedKeys
} from './lib/heatmap'
import { buildHeatmapCsv } from './lib/heatmapCsv'
import { buildPdfExport, dateStamp, keyboardName } from './lib/keymapExport'
import { effectiveOverlayView } from './lib/overlayView'
import { reportError, reportInfo } from './lib/report'
import { layerColorVars } from './lib/theme'
import { messages } from './messages'

type WindowMode = 'normal' | 'overlay'

/**
 * 後ろの画面のぼかし(Windows 11のアクリル)が使えるか。Rust側はWindowsでしか効かせないので、
 * ほかでは欄を出さない / 押せなくする。Windows 10でも欄は出るが、効かないだけ。
 */
const BLUR_SUPPORTED = navigator.userAgent.includes('Windows')

/**
 * オーバーレイで、図(SVG)の左右にある幅の変わらない部分(論理px)。mainのpx-2(8px×2)、
 * KeyboardFrameのborder-4(4px×2)とp-1.5(6px×2)。片手にしたときに、ウィンドウの幅のうち図の部分だけを
 * 縮めるのに使う(src-tauri/src/settings.rsのcrop_bounds)。クラスを変えたらここも直す
 * (ずれると、片手にしたときにキーの大きさが少し変わる)。
 */
const OVERLAY_CHROME_X = 36

/** 書き出した・書き出せなかったの知らせを出しておく時間(ms)。 */
const NOTICE_MS = 8000

/** 次の描画が済むまで待つ(React が描いた内容が、印刷に間に合うように)。 */
function nextPaint(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

export default function App(): JSX.Element {
  const {
    settings,
    update: updateSettings,
    setLayerName,
    setLayerColor,
    forgetDevice,
    replace: replaceSettings,
    canSave
  } = useSettings()
  const appUpdate = useAppUpdate()
  const keyboard = useVialKeyboard(settings.tappingTerm)
  const edited = useEditNotice(keyboard.editedAt)
  const [windowMode, setWindowMode] = useState<WindowMode>('normal')
  const [candidates, setCandidates] = useState<HidCandidate[] | null>(null)
  /** どのビルドが動いているか(設定パネルの隅)。ブラウザで開いたときはnullのまま。 */
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)

  // 画面を描けたことをログに残す。CIの起動の検査(scripts/smoke-win.ps1)はこの行を待つので、文言を
  // 変えるときは両方直す。effectは描画に成功したときだけ走るので、真っ白や例外のときは残らない
  useEffect(() => reportInfo('画面を表示した'), [])

  // オーバーレイならbodyにクラスを付けて背景を透かす
  useEffect(() => {
    document.body.classList.toggle('overlay', windowMode === 'overlay')
  }, [windowMode])
  // Rust側からのモード変更(グローバルショートカット)はウィンドウを作り直して反映するので、
  // 起動時にいまのモードを聞き直す
  useEffect(() => {
    void window.api?.getMode().then(setWindowMode)
  }, [])
  useEffect(() => window.api?.onChooseDevice(setCandidates), [])
  // 切り替えのショートカットを登録できたか。変えるたびに確かめる。変更(updateSettings)と
  // 問い合わせはどちらもRustのメインスレッドで送った順に処理されるので、登録し直したあとの状態が返る
  const [shortcutRegistered, setShortcutRegistered] = useState(true)
  // Windowsの起動時に自動で起動するか(OSへの登録)。取れなければnullで、設定パネルに欄を出さない
  const [autostart, setAutostart] = useState<boolean | null>(null)
  useEffect(() => {
    void window.api
      ?.getAutostart()
      .then(setAutostart)
      .catch(() => setAutostart(null))
  }, [])
  const onAutostart = useCallback((enabled: boolean) => {
    void window.api
      ?.setAutostart(enabled)
      .then(setAutostart)
      .catch((error: unknown) => reportError('自動で起動する設定を変えられなかった', String(error)))
  }, [])
  useEffect(() => {
    void window.api?.isShortcutRegistered(settings.toggleShortcut).then(setShortcutRegistered)
  }, [settings.toggleShortcut])
  useEffect(() => {
    void window.api?.getAppInfo().then(setAppInfo)
  }, [])

  const onToggleWindowMode = useCallback(() => void window.api?.toggleMode(), [])
  const onChooseDevice = useCallback((deviceId: string | null) => {
    window.api?.chooseDevice(deviceId)
    setCandidates(null)
  }, [])

  const { geometry, snapshot, engine, layers } = keyboard
  const ready = geometry !== null && snapshot !== null && engine !== null && layers !== null
  // アンロック中は押下が読めず、レイヤーも切り替わらないので、レイヤーまわりの表示は出さない
  const live = ready && keyboard.status !== 'unlocking'
  const overlay = windowMode === 'overlay'
  // 図を出さず、レイヤー名だけにするか
  const layerOnly =
    effectiveOverlayView({
      setting: settings.overlayView,
      overlay,
      status: keyboard.status,
      error: keyboard.error
    }) === 'layer'
  // 配信向けに、図のまわりを塗る単色(通常ウィンドウだけ)
  const chroma = chromaBackground(settings.chromaKey, overlay)
  // 単色の上に直に置くと読めないもの・透けるものは、地の色の板に載せる
  const onPlate = (content: JSX.Element, className: string): JSX.Element =>
    chroma ? <div className={cn('bg-ground', className)}>{content}</div> : content

  // 左右に分かれたキーボードか(選択肢を出すか)。境目は物理配置から求める(layout/oneHand.ts)
  const handSplit = useMemo(() => (geometry ? findHandSplit(geometry.keys) : null), [geometry])
  // 実際に片手で描く側。押下を読んでいないあいだ(アンロック中など)は両手に戻す
  const hand = effectiveOverlayHand({
    setting: settings.overlayHand,
    overlay,
    split: handSplit !== null,
    status: keyboard.status
  })
  // 図の幅のうち出している側の割合(KeyboardViewが決める)。Rustがウィンドウの幅を合わせる。
  // 図が出ていないあいだ(未接続・読み込み中)は前の値のまま残し、ウィンドウの幅も変えない
  // (切れて読み直すたびに幅が跳ねないように)
  const [widthRatio, setWidthRatio] = useState(1)
  useEffect(() => {
    if (overlay) window.api?.setOverlayCrop({ ratio: widthRatio, chrome: OVERLAY_CHROME_X })
  }, [overlay, widthRatio])

  const guide = useKeymapGuide(snapshot, settings.labelMode)
  const preview = usePreview({ layers, layerCount: snapshot?.layers ?? 0, overlay })
  const { previewLayer, lookup } = preview
  const shownLayer = previewLayer ?? layers?.displayLayer ?? 0

  const faded =
    overlay &&
    overlayFaded({
      autoFade: settings.overlayAutoFade,
      shownLayer,
      shift: ((layers?.mods ?? 0) & MOD_SHIFT) !== 0,
      status: keyboard.status,
      error: keyboard.error
    })
  useOverlayBlurSync(overlay, faded, layerOnly)

  // プレビュー中は、そのレイヤーに入るキーを図の上で縁取る(「このキーでここに来る」)
  const triggerKeys = useMemo(
    () => (previewLayer === null ? [] : (guide.summaries[previewLayer]?.triggers ?? [])),
    [guide.summaries, previewLayer]
  )
  const flashKeys = useMemo(
    () => (lookup ? guide.keysToPress(lookup.route) : []),
    [lookup, guide.keysToPress]
  )
  // アンロックで押すキーの名前。ロック中はレイヤーが動かないので、ベースレイヤーの表示で言う
  const unlockKeyNames = useMemo(
    () => (keyboard.unlock?.keys ?? []).map(guide.baseKeyName),
    [keyboard.unlock?.keys, guide.baseKeyName]
  )

  const uid = snapshot?.uid ?? null
  const names = (uid && settings.layerNames[uid]) || []
  const colors = (uid && settings.layerColors[uid]) || []
  const settingsFile = useSettingsFile(settings, uid, replaceSettings)

  // 打鍵のヒートマップ。数えるのは設定でオンにしたときだけ、実機だけ(モックは数えない)
  const heatmap = useKeyHeatmap(settings.keyHeatmap, keyboard.mock ? null : uid, layers, engine)
  const [heatmapVisible, setHeatmapVisible] = useState(false)
  // 数える範囲。表示中のレイヤーなら、図に出しているレイヤーに付いていく(保存はしない)
  const [heatByLayer, setHeatByLayer] = useState(false)
  const heatLayer = heatByLayer ? shownLayer : null
  const heatmapData = settings.keyHeatmap ? heatmap.data : null
  // 図と帯に出すもの。表示しているあいだだけ集計する
  const heatView = useMemo(() => {
    if (!heatmapVisible || !heatmapData || !geometry || !snapshot) return undefined
    const keys = shownKeys(geometry, snapshot)
    const counts = countsFor(heatmapData, heatLayer)
    const unused = new Set(unusedKeys(keys, snapshot.keymap, heatmapData, heatLayer))
    return {
      data: heatmapData,
      heat: { counts, levels: heatLevels(counts), unused },
      total: totalPresses(counts),
      unknown: totalPresses(unknownCounts(heatmapData)),
      hands: handShare(counts, keys, handSplit)
    }
  }, [heatmapVisible, heatmapData, geometry, snapshot, heatLayer, handSplit])
  const heat = heatView?.heat
  const onRename = useCallback(
    (layer: number, name: string) => {
      if (uid) setLayerName(uid, layer, name)
    },
    [uid, setLayerName]
  )
  const onColor = useCallback(
    (layer: number, color: number | null) => {
      if (uid) setLayerColor(uid, layer, color)
    },
    [uid, setLayerColor]
  )

  // --- PDFの書き出し ---
  // 書き出しているあいだだけ印刷用の1枚(PrintSheet)を描く。atは表紙に出す日時
  const [printing, setPrinting] = useState<{ at: Date } | null>(null)
  // 書き出した・書き出せなかったの知らせ。しばらくしたら消す
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!exportNotice) return
    const timer = setTimeout(() => setExportNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [exportNotice])

  const exportPdf = async (): Promise<void> => {
    if (!snapshot) return
    const at = new Date()
    setPrinting({ at })
    // 印刷用の1枚を描き終えてから印刷する(描く前に印刷すると白紙になる)
    await nextPaint()
    try {
      const api = window.api
      if (!api) {
        window.print() // ブラウザで開いたとき(npm run dev)は、印刷ダイアログから保存する
        return
      }
      const saved = await api.exportPdf(
        buildPdfExport({
          snapshot,
          deviceLabel: keyboard.deviceLabel,
          layerNames: names,
          labelMode: settings.labelMode,
          appVersion: appInfo?.version ?? '',
          exportedAt: at
        })
      )
      if (saved) setExportNotice(messages.print.saved(saved))
    } catch (error) {
      reportError('PDFに書き出せなかった', String(error))
      setExportNotice(messages.print.failed)
    } finally {
      setPrinting(null)
    }
  }

  // --- 図を画像にする ---
  // 画像にするあいだだけ、裏で図をもう1枚描く(ImageSheet)
  const [imaging, setImaging] = useState(false)
  const imageSheet = useRef<HTMLDivElement>(null)

  /** 裏の図を描き終えてから単体のSVGにし、useに渡す。 */
  const withImage = async (
    use: (svg: string) => Promise<void>,
    failure: { log: string; notice: string }
  ): Promise<void> => {
    setImaging(true)
    await nextPaint()
    try {
      if (!imageSheet.current) throw new Error('画像にする図を描けなかった')
      await use(svgFrom(imageSheet.current))
    } catch (error) {
      reportError(failure.log, String(error))
      setExportNotice(failure.notice)
    } finally {
      setImaging(false)
    }
  }

  const copyImage = (): Promise<void> =>
    withImage(
      async (svg) => {
        await copyAsPng(svg)
        setExportNotice(messages.image.copied)
      },
      { log: '図をコピーできなかった', notice: messages.image.copyFailed }
    )

  const saveImage = (api: NonNullable<Window['api']>): Promise<void> =>
    withImage(
      async (svg) => {
        if (!snapshot) return
        const name = keyboardName(snapshot, keyboard.deviceLabel)
        const saved = await api.saveText(
          'svg',
          `${name}-L${shownLayer}-${dateStamp(new Date())}`,
          svg
        )
        if (saved) setExportNotice(messages.image.saved(saved))
      },
      { log: 'SVGに書き出せなかった', notice: messages.image.saveFailed }
    )

  const saveHeatmapCsv = async (api: NonNullable<Window['api']>): Promise<void> => {
    if (!snapshot || !geometry || !heatmapData) return
    try {
      const csv = buildHeatmapCsv({
        data: heatmapData,
        keys: shownKeys(geometry, snapshot),
        keymap: snapshot.keymap,
        layerNames: names,
        split: handSplit,
        labelOf: keyNameFor(settings.labelMode, guide.labelContext)
      })
      const name = keyboardName(snapshot, keyboard.deviceLabel)
      const saved = await api.saveText('csv', `${name}-heatmap-${dateStamp(new Date())}`, csv)
      if (saved) setExportNotice(messages.heatmap.saved(saved))
    } catch (error) {
      reportError('CSVに書き出せなかった', String(error))
      setExportNotice(messages.heatmap.saveFailed)
    }
  }

  const noticeLayer = lookup?.route.layer ?? previewLayer
  const notice = noticeLayer !== null && (
    <PreviewNotice
      layer={noticeLayer}
      name={names[noticeLayer]}
      pinned={preview.pinned}
      onExit={() => preview.pin(null)}
      hint={
        lookup && (
          <span className="flex items-center gap-1.5">
            <b className="text-sm font-bold leading-none">{lookup.symbol}</b>
            <span>{messages.preview.symbolIs}</span>
            <RouteChips steps={guide.stepsOf(lookup.route)} size="sm" />
          </span>
        )
      }
    />
  )

  return (
    <>
      <div
        className={cn(
          'app-shell relative flex h-full flex-col overflow-hidden',
          // 板の濃さは、いま後ろをぼかしているかで変える。薄くしているあいだと、名前だけのあいだは
          // ぼかしを外す
          overlay && settings.overlayBlur && BLUR_SUPPORTED && !faded && !layerOnly && 'blurred',
          faded && 'faded'
        )}
        // オーバーレイの濃さは、ウィンドウではなく中身に掛ける。ウィンドウごと薄くすると
        // 後ろのぼかしまで薄くなり、ぼけていない後ろの画面が透けてしまう(src-tauri/src/windows.rs)
        // 選んだレイヤーの色もここで割り当てて、中の部品すべてに効かせる(lib/theme.ts)
        style={{
          ...layerColorVars(colors),
          ...(overlay ? { opacity: settings.overlayOpacity } : {})
        }}
      >
        {overlay && (
          <OverlayControls
            displayLayer={layers?.displayLayer ?? 0}
            displayLayerName={names[layers?.displayLayer ?? 0]}
            settings={settings}
            onChange={updateSettings}
            blurSupported={BLUR_SUPPORTED}
            hand={handSplit ? settings.overlayHand : undefined}
            view={settings.overlayView}
            stalled={keyboard.stalled}
            edited={edited && keyboard.status === 'ready'}
            onReload={() => void keyboard.reload()}
            canReload={keyboard.status === 'ready'}
            reloading={keyboard.reloading}
            onExit={onToggleWindowMode}
          />
        )}

        {!overlay && (
          <Toolbar
            status={keyboard.status}
            deviceLabel={keyboard.deviceLabel}
            layers={
              live && (
                <LayerStrip
                  summaries={guide.summaries}
                  activeLayers={layers.activeLayers}
                  shownLayer={shownLayer}
                  preview={preview.state.pinned}
                  names={names}
                  labelMode={settings.labelMode}
                  labelContext={guide.labelContext}
                  onPreview={preview.pin}
                  onHover={preview.hover}
                  onRename={canSave ? onRename : undefined}
                  showTriggers={settings.showLayerTriggers}
                />
              )
            }
            settings={
              <SettingsPanel
                layers={guide.summaries
                  .filter((summary) => !summary.blank)
                  .map(({ layer }) => ({ layer, how: guide.howTo(layer) }))}
                names={names}
                onRename={canSave && uid ? onRename : undefined}
                colors={colors}
                onColor={canSave && uid ? onColor : undefined}
                keyboardTappingTerm={snapshot?.tappingTerm}
                keyboardHoldMode={snapshot ? snapshot.holdMode : undefined}
                heatmap={
                  heatmapData && {
                    total: totalPresses(heatmapData.counts),
                    since: new Date(heatmapData.since),
                    onReset: heatmap.reset
                  }
                }
                shortcutRegistered={shortcutRegistered}
                autostart={autostart}
                onAutostart={onAutostart}
                settings={settings}
                onChange={updateSettings}
                onForgetDevice={canSave ? forgetDevice : undefined}
                blurSupported={BLUR_SUPPORTED}
                hand={handSplit ? settings.overlayHand : undefined}
                view={settings.overlayView}
                chromaKey={settings.chromaKey}
                keyHistory={settings.keyHistory}
                showCombos={settings.showCombos}
                theme={canSave ? settings.theme : undefined}
                appInfo={appInfo}
                settingsFile={settingsFile}
                update={appInfo ? appUpdate.update : undefined}
                onCheckUpdate={appUpdate.check}
                onApplyUpdate={appUpdate.apply}
              />
            }
            settingsBadge={appUpdate.update.phase === 'available'}
            finder={
              live
                ? (close) => (
                    <KeyFinder
                      entries={guide.finderEntries}
                      stepsOf={guide.stepsOf}
                      layerNames={names}
                      onPick={(name, route) => {
                        close()
                        preview.pickSymbol(name, route)
                      }}
                    />
                  )
                : undefined
            }
            mods={live ? layers.mods : null}
            stalled={keyboard.stalled}
            roundTripMs={keyboard.roundTripMs}
            toggleShortcut={settings.toggleShortcut}
            labelMode={settings.labelMode}
            windowMode={windowMode}
            reloading={keyboard.reloading}
            edited={edited}
            onReload={() => void keyboard.reload()}
            onExportPdf={live && !printing ? () => void exportPdf() : undefined}
            onCopyImage={live && !imaging ? () => void copyImage() : undefined}
            onSaveImage={
              live && !imaging && window.api
                ? () => {
                    if (window.api) void saveImage(window.api)
                  }
                : undefined
            }
            onToggleHeatmap={
              live && heatmapData ? () => setHeatmapVisible((visible) => !visible) : undefined
            }
            heatmapVisible={heat !== undefined}
            onDisconnect={() => void keyboard.disconnect()}
            onLabelMode={(labelMode) => updateSettings({ labelMode })}
            onToggleWindowMode={onToggleWindowMode}
          />
        )}

        {layerOnly ? (
          // 図も背景の板(mainの.overlay-body)も描かず、透明なウィンドウに名前だけを出す。
          // ウィンドウの大きさは変えない(縮めると、操作パネルを広げる場所が無くなる)
          <LayerBadge layer={layers?.displayLayer ?? 0} name={names[layers?.displayLayer ?? 0]} />
        ) : (
          <main
            className={
              overlay
                ? 'overlay-body flex min-h-0 flex-1 flex-col gap-2 px-2 pb-2 pt-11'
                : cn('flex min-h-0 flex-1 flex-col gap-2 p-2 md:gap-3 md:p-4', chroma && 'chroma')
            }
            // 背景の板もこの中にあり(styles.cssの.overlay-body)、図と一緒に薄くなる。
            // 薄くするのは少し待ってから(レイヤーキーの短い押下でちらつかせない)。出すのも消すのも
            // 短く済ませ、すっと切り替える(ゆっくり変わると、そのあいだ図が読みにくい)
            style={
              overlay
                ? {
                    opacity: faded ? settings.overlayFadedOpacity : 1,
                    transition: faded
                      ? `opacity 150ms ease-out ${FADE_DELAY_MS}ms`
                      : 'opacity 60ms ease-out'
                  }
                : chroma
                  ? { backgroundColor: chroma }
                  : undefined
            }
          >
            {heatView && (
              <HeatmapBar
                total={heatView.total}
                since={new Date(heatView.data.since)}
                layer={heatLayer}
                layerName={heatLayer === null ? undefined : names[heatLayer]}
                unknown={heatView.unknown}
                hands={heatView.hands}
                unused={heatView.heat.unused.size}
                onByLayer={setHeatByLayer}
                onSaveCsv={
                  window.api
                    ? () => {
                        if (window.api) void saveHeatmapCsv(window.api)
                      }
                    : undefined
                }
                onHide={() => setHeatmapVisible(false)}
              />
            )}

            {exportNotice && (
              <p className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink">
                {exportNotice}
              </p>
            )}

            {keyboard.error &&
              onPlate(
                <ErrorBanner
                  message={keyboard.error}
                  reconnecting={keyboard.reconnecting}
                  onRetry={() => void keyboard.connect()}
                />,
                // 帯の地は半透明なので、板の角も帯に合わせる(大きく丸めると、角だけ単色が透ける)
                'rounded-lg'
              )}

            {keyboard.unlock && keyboard.status === 'unlocking' && (
              <UnlockPanel
                unlock={keyboard.unlock}
                keyNames={unlockKeyNames}
                mock={keyboard.mock}
              />
            )}

            {ready ? (
              <KeyboardFrame
                shownLayer={shownLayer}
                preview={previewLayer !== null}
                notice={notice}
                flat={chroma !== null}
              >
                <KeyboardView
                  geometry={geometry}
                  snapshot={snapshot}
                  engine={engine}
                  layers={layers}
                  labelMode={settings.labelMode}
                  unlockKeys={keyboard.unlock?.keys ?? []}
                  onKeyClick={keyboard.mock ? keyboard.toggleMockKey : undefined}
                  previewLayer={previewLayer}
                  layerNames={names}
                  highlightKeys={triggerKeys}
                  flashKeys={flashKeys}
                  heat={heat}
                  hand={hand}
                  onWidthRatio={overlay ? setWidthRatio : undefined}
                  showCombos={settings.showCombos}
                />
              </KeyboardFrame>
            ) : keyboard.status === 'connecting' || keyboard.status === 'loading' ? (
              onPlate(
                <LoadingPanel deviceLabel={keyboard.deviceLabel} progress={keyboard.loading} />,
                'm-auto rounded-xl p-6'
              )
            ) : (
              onPlate(
                <EmptyState
                  onConnect={() => void keyboard.connect()}
                  onMock={() => void keyboard.connectMock()}
                />,
                'm-auto rounded-xl p-6'
              )
            )}

            {/* 押下を読んでいるあいだだけ置く。切れた・アンロックのときに外れるので、戻ると止まった状態になる */}
            {settings.keyHistory && !overlay && ready && keyboard.status === 'ready' && (
              <KeyHistoryRow
                layers={layers}
                engine={engine}
                labelMode={settings.labelMode}
                labelContext={guide.labelContext}
              />
            )}
          </main>
        )}

        {candidates && <DevicePicker devices={candidates} onChoose={onChooseDevice} />}

        {/* 画像にするあいだだけ描く。.app-shellの中に置くと、選んだレイヤーの色が効く */}
        {imaging && ready && (
          <ImageSheet
            ref={imageSheet}
            geometry={geometry}
            snapshot={snapshot}
            engine={engine}
            layers={layers}
            labelMode={settings.labelMode}
            previewLayer={previewLayer}
            layerNames={names}
            highlightKeys={triggerKeys}
            heat={heat}
          />
        )}
      </div>

      {/* PDFに書き出すときだけ描く(画面では見えず、印刷のときにアプリの画面と入れ替わる) */}
      {printing && ready && (
        <PrintSheet
          snapshot={snapshot}
          geometry={geometry}
          guide={guide}
          labelMode={settings.labelMode}
          names={names}
          colors={colors}
          keyboardName={keyboard.deviceLabel ?? snapshot.definition.name ?? 'Keyboard'}
          appVersion={appInfo?.version ?? ''}
          printedAt={printing.at}
          // 打鍵の回数が知らないうちに人に渡らないように、図に出しているときだけ入れる
          heatmap={heatView?.data}
        />
      )}
    </>
  )
}
