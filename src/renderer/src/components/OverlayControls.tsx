/**
 * オーバーレイ中の操作パネル。
 *
 * オーバーレイはクリックを透過させるので、普通に置いたボタンは押せない。透過中もmousemoveだけは
 * 届く(Rustがカーソルの位置を送ってくる。platform/tauri.ts)ので、ポインタがこのパネルの上に
 * 来た瞬間だけ透過を切る。パネルから外れたら戻す。ドラッグ中は判定を止める。
 *
 * 透過を切りたい要素には`data-interactive`を付ける。判定はその有無で行う。
 * このパネルのほか、未接続の画面の接続ボタンやデバイスの選択にも付いている
 * (付け忘れると、オーバーレイでは見えているのに押せないボタンになる)。
 */
import { type JSX, type PointerEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { SnapTarget } from '../../../shared/ipc'
import {
  OVERLAY_FADED_OPACITY_MAX,
  OVERLAY_FADED_OPACITY_MIN,
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
  type OverlayHand,
  type OverlaySettings,
  type OverlayView,
  type SettingsPatch
} from '../../../shared/settings'
import { cn } from '../lib/cn'
import { layerColor } from '../lib/theme'
import { messages } from '../messages'
import { HandPicker } from './HandPicker'
import { OverlayViewPicker } from './OverlayViewPicker'
import { Button } from './ui/Button'
import { PercentSlider } from './ui/Slider'

export interface OverlayControlsProps {
  displayLayer: number
  /** そのレイヤーの名前。無ければ番号だけ。 */
  displayLayerName?: string
  /** 濃さ・L0で薄く・薄くしたときの濃さ・後ろのぼかし。 */
  settings: OverlaySettings
  onChange: (patch: SettingsPatch) => void
  /** ぼかしが使えるか(Windowsのときだけ)。使えなければ欄を出さない。 */
  blurSupported: boolean
  /**
   * 表示する手。左右に分かれたキーボードを読み込んでいるときだけ渡す(渡さなければ選択を出さない)。
   * 設定のように`settings`に入れないのは、「分かれたキーボードのときだけ渡す」を渡すかどうかで表すため。
   */
  hand?: OverlayHand
  /**
   * 見せ方(設定の値)。渡さなければ選択を出さない。レイヤー名だけのときは、図にしか効かない操作を隠す。
   */
  view?: OverlayView
  /**
   * 応答が途切れているか。オーバーレイにはツールバーの状態の丸が無いので、ここで知らせる
   * (出さないと、図が止まったまま切断まで最大15秒、何も分からない)。
   */
  stalled?: boolean
  /**
   * Vialでの編集を反映したことを知らせている。図の外のこのパネルに出すので、L0で薄く(隠して)いても
   * 見える。
   */
  edited?: boolean
  /**
   * キーマップを読み直す。Vialで編集したあと、通常ウィンドウに戻らなくても読み直せるように。
   * 渡さなければボタンを出さない。
   */
  onReload?: () => void
  /** 読み直せるか(押下を読んでいるときだけ)。 */
  canReload?: boolean
  /** 読み直している最中か。 */
  reloading?: boolean
  onExit: () => void
}

/** 寄せるボタン(並び順)。矢印で向きを示す。 */
const SNAP_BUTTONS: ReadonlyArray<{ target: SnapTarget; mark: string }> = [
  { target: 'top-left', mark: '↖' },
  { target: 'top-right', mark: '↗' },
  { target: 'bottom-left', mark: '↙' },
  { target: 'bottom-right', mark: '↘' },
  { target: 'next-monitor', mark: '⇥' }
]

export function OverlayControls({
  displayLayer,
  displayLayerName,
  settings,
  onChange,
  blurSupported,
  hand,
  view,
  stalled = false,
  edited = false,
  onReload,
  canReload = false,
  reloading = false,
  onExit
}: OverlayControlsProps): JSX.Element {
  /** ドラッグ中は前回のポインタ位置(画面座標)。していなければnull。 */
  const dragging = useRef<{ x: number; y: number; kind: 'move' | 'resize' } | null>(null)
  /** ポインタが透過を切っている要素(パネル・つまみ・接続ボタン)の上にあるか。 */
  const [active, setActive] = useState(false)
  /**
   * パネルを広げているか(ポインタがパネルの上にある)。ふだんは「⠿ L2」だけにしておく
   * (常に全部並べると、最前面のウィンドウの左上を横長に塞いでしまう)。
   */
  const [expanded, setExpanded] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  /** 図を出していないか。図にしか効かない操作は、効かないので並べない。 */
  const layerOnly = view === 'layer'
  // 四隅に寄せるのは見えないウィンドウの隅を合わせる操作で、名前は画面の途中に出るので、次のモニターだけ残す
  const snapButtons = layerOnly
    ? SNAP_BUTTONS.filter(({ target }) => target === 'next-monitor')
    : SNAP_BUTTONS

  // ポインタがパネルの上にあるあいだだけ、クリック透過を切る
  useEffect(() => {
    let ignoring = true
    const apply = (ignore: boolean): void => {
      if (ignore === ignoring) return
      ignoring = ignore
      window.api?.setIgnoreMouseEvents(ignore)
    }
    const onMove = (event: MouseEvent): void => {
      if (dragging.current) return // ドラッグ中は外に出ても離さない
      const element = document.elementFromPoint(event.clientX, event.clientY)
      const target = element?.closest('[data-interactive]') ?? null
      setActive(target !== null)
      setExpanded(target !== null && panel.current?.contains(target) === true)
      apply(target === null)
    }
    window.addEventListener('mousemove', onMove)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.api?.setIgnoreMouseEvents(true)
    }
  }, [])

  const startDrag = useCallback(
    (kind: 'move' | 'resize') => (event: PointerEvent<HTMLElement>) => {
      event.preventDefault()
      dragging.current = { x: event.screenX, y: event.screenY, kind }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    []
  )

  const onDrag = useCallback((event: PointerEvent<HTMLElement>) => {
    const from = dragging.current
    if (!from) return
    const dx = event.screenX - from.x
    const dy = event.screenY - from.y
    if (dx === 0 && dy === 0) return
    dragging.current = { ...from, x: event.screenX, y: event.screenY }
    // ポインタの画面座標との差分なので、ウィンドウが付いてきても破綻しない
    if (from.kind === 'move') window.api?.moveBy(dx, dy)
    else window.api?.resizeBy(dx, dy)
  }, [])

  const endDrag = useCallback((event: PointerEvent<HTMLElement>) => {
    dragging.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
  }, [])

  return (
    <>
      <div
        ref={panel}
        data-interactive
        className={cn(
          'absolute left-2 top-2 z-20 flex items-center gap-2 rounded-lg border px-2 py-1.5',
          'border-line bg-surface transition-opacity',
          // 応答待ちと反映の知らせのあいだは、見落とさないよう濃く出す
          active || stalled || edited ? 'opacity-100' : 'opacity-45'
        )}
      >
        {/*
         * 移動のつまみ。「⠿」とレイヤーのラベルをまとめてつかめるようにし、パネルの余白
         * (左と上下)まで広げる(「⠿」の1文字だけだと、狙わないとつかめない)
         */}
        <span
          title={messages.overlay.move}
          onPointerDown={startDrag('move')}
          onPointerMove={onDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className="-my-1.5 -ml-2 flex cursor-move items-center gap-2 self-stretch py-1.5 pl-2"
        >
          <span className="px-0.5 text-base leading-none text-muted">⠿</span>
          <span
            className="rounded-md px-1.5 py-0.5 text-xs font-bold leading-none text-ink-inverse"
            style={{ backgroundColor: layerColor(displayLayer) }}
          >
            L{displayLayer}
            {displayLayerName && <span className="ml-1 font-semibold">{displayLayerName}</span>}
          </span>
        </span>

        {/* 畳んでいても出す(ツールバーの丸と同じ黄色) */}
        {stalled && (
          <span
            title={messages.status.stalledHint}
            className="flex shrink-0 items-center gap-1.5 text-2xs font-semibold text-warn"
          >
            <span className="inline-block size-2 rounded-full bg-warn" />
            {messages.status.stalled}
          </span>
        )}

        {edited && !stalled && (
          <span
            title={messages.status.editedHint}
            className="flex shrink-0 items-center gap-1.5 text-2xs font-semibold text-ink"
          >
            <span className="inline-block size-2 rounded-full bg-ok" />
            {messages.status.edited}
          </span>
        )}

        {/* 畳んでいるあいだは隠すだけ(外すと、広げた瞬間にパネルの幅が決まらずポインタが外れる) */}
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xs text-muted',
            !expanded && 'hidden'
          )}
        >
          <PercentSlider
            label={messages.overlay.opacity}
            value={settings.overlayOpacity}
            min={OVERLAY_OPACITY_MIN}
            max={OVERLAY_OPACITY_MAX}
            onChange={(overlayOpacity) => onChange({ overlayOpacity })}
          />

          {view && (
            <OverlayViewPicker
              value={view}
              onChange={(overlayView) => onChange({ overlayView })}
              title={messages.overlay.viewHint}
            />
          )}

          {!layerOnly && (
            <>
              <span className="flex items-center gap-1.5">
                <label className="flex items-center gap-1" title={messages.overlay.autoFadeHint}>
                  <input
                    type="checkbox"
                    checked={settings.overlayAutoFade}
                    onChange={(event) => onChange({ overlayAutoFade: event.target.checked })}
                    className="accent-ink"
                  />
                  {messages.overlay.autoFade}
                </label>
                <PercentSlider
                  label={messages.overlay.fadedOpacity}
                  title={messages.overlay.fadedOpacityHint}
                  zeroLabel={messages.overlay.fadedHidden}
                  value={settings.overlayFadedOpacity}
                  min={OVERLAY_FADED_OPACITY_MIN}
                  max={OVERLAY_FADED_OPACITY_MAX}
                  onChange={(overlayFadedOpacity) => onChange({ overlayFadedOpacity })}
                  disabled={!settings.overlayAutoFade}
                  trackClassName="w-16"
                />
              </span>

              {blurSupported && (
                <label className="flex items-center gap-1" title={messages.overlay.blurHint}>
                  <input
                    type="checkbox"
                    checked={settings.overlayBlur}
                    onChange={(event) => onChange({ overlayBlur: event.target.checked })}
                    className="accent-ink"
                  />
                  {messages.overlay.blur}
                </label>
              )}

              {hand && (
                <HandPicker
                  value={hand}
                  onChange={(overlayHand) => onChange({ overlayHand })}
                  title={messages.overlay.handHint}
                />
              )}
            </>
          )}

          {/* 四隅と次のモニターへ。ドラッグで狙うより早い(矢印は寄せる向き) */}
          <span className="flex items-center gap-1">
            {/* 次のモニターだけのときは「寄せる」と言えないので、見出しを出さない */}
            {!layerOnly && messages.overlay.snapLabel}
            {snapButtons.map(({ target, mark }) => (
              <Button
                key={target}
                size="sm"
                title={messages.overlay.snap[target]}
                aria-label={messages.overlay.snap[target]}
                onClick={() => window.api?.snapWindow(target)}
                className="bg-raised px-1.5 hover:bg-line"
              >
                {mark}
              </Button>
            ))}
          </span>

          {/* パネル自体がbg-surfaceなので、ボタンは一段明るい面にする */}
          {onReload && (
            <Button
              size="sm"
              onClick={onReload}
              disabled={!canReload || reloading}
              className="bg-raised hover:bg-line"
            >
              {reloading ? messages.status.reloading : messages.deviceMenu.reload}
            </Button>
          )}
          <Button size="sm" onClick={onExit} className="bg-raised hover:bg-line">
            {messages.overlay.exit}
          </Button>
        </div>
      </div>

      {/*
       * 右下のリサイズつまみ。枠が無いのでOSの境界は使えない。
       * 見た目の印(角の線)は小さいまま、つかめる範囲だけ32pxに広げる。
       * 名前だけのときは、大きさを変えても見えるものが変わらないので出さない
       */}
      {!layerOnly && (
        <div
          data-interactive
          title={messages.overlay.resize}
          onPointerDown={startDrag('resize')}
          onPointerMove={onDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className="absolute bottom-0 right-0 z-20 size-8 cursor-nwse-resize"
        >
          <span
            className={cn(
              'absolute bottom-0 right-0 size-5',
              'border-b-[3px] border-r-[3px] border-muted transition-opacity',
              active ? 'opacity-100' : 'opacity-40'
            )}
          />
        </div>
      )}
    </>
  )
}
