/**
 * 設定パネル(ツールバーの「設定」から開く)。
 *
 * - レイヤー名 … ツールバーのレイヤーをダブルクリックしても付けられる
 * - 表示 … 通常ウィンドウの配色
 * - ツールバー … レイヤーの行き方を番号の横に並べるか(既定は出さない。ツールチップには出る)
 * - 長押しの判定時間 … キーボードの設定と合わせる(ずれると表示だけ早く / 遅く切り替わる)
 * - オーバーレイの見せ方・濃さ・自動フェード・後ろのぼかし・表示する手 … オーバーレイに入らなくても変えられる
 * - 配信 … 通常ウィンドウの図の背景を抜くための単色にする・押したキーの履歴を出す
 * - 許可したキーボード … 自動で接続するキーボードの一覧と、忘れる操作
 * - このアプリ … 版・設定の書き出しと読み込み・ログ・更新
 *
 * 表記(JIS / US)はよく切り替えるので、ここではなくツールバーに置いたまま。
 */
import { type JSX, type KeyboardEvent, type ReactNode, useState } from 'react'
import type { AppInfo } from '../../../shared/ipc'
import {
  type ChromaKey,
  DEFAULT_TOGGLE_SHORTCUT,
  LAYER_NAME_MAX_LENGTH,
  OVERLAY_FADED_OPACITY_MAX,
  OVERLAY_FADED_OPACITY_MIN,
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
  type OverlayHand,
  type OverlaySettings,
  type OverlayView,
  type Settings,
  type SettingsPatch,
  TAPPING_TERM_MAX,
  TAPPING_TERM_MIN,
  type ThemeMode
} from '../../../shared/settings'
import type { AppUpdate } from '../hooks/useAppUpdate'
import type { HoldMode } from '../keycodes/tapDance'
import { chromaConflicts } from '../lib/chromaKey'
import { cn } from '../lib/cn'
import { formatShortcut, isModifierCode, shortcutFromKeyboardEvent } from '../lib/shortcut'
import { type LayerColors, layerColor } from '../lib/theme'
import { messages } from '../messages'
import { ChromaKeyPicker } from './ChromaKeyPicker'
import { HandPicker } from './HandPicker'
import { LayerColorPicker } from './LayerColorPicker'
import { OverlayViewPicker } from './OverlayViewPicker'
import { SettingsImportReview, type SettingsImportReviewProps } from './SettingsImportReview'
import { ThemePicker } from './ThemePicker'
import { Button } from './ui/Button'
import { PercentSlider, Slider } from './ui/Slider'

export interface SettingsLayer {
  layer: number
  /** そのレイヤーへの行き方(「Space長押し」)。無ければnull。 */
  how: string | null
}

export interface SettingsPanelProps {
  /** 名前を付けられるレイヤー(中身のあるもの)。キーボードを読み込むまでは空。 */
  layers: readonly SettingsLayer[]
  names: readonly string[]
  /** 名前を付けた(空なら消した)とき。渡さなければ名前の欄は出さない。 */
  onRename?: (layer: number, name: string) => void
  /** 選んだレイヤーの色。 */
  colors?: LayerColors
  /** 色を選んだ(nullは既定に戻す)とき。渡さなければ番号はボタンにしない。 */
  onColor?: (layer: number, color: number | null) => void
  /** いまの設定(このパネルで変える項目)。 */
  settings: Pick<
    Settings,
    'tappingTerm' | 'toggleShortcut' | 'keyHeatmap' | 'grantedDevices' | 'showLayerTriggers'
  > &
    OverlaySettings
  /**
   * 切り替えのショートカットを登録できているか。ほかのアプリが同じ組み合わせを使っていると
   * falseになるので、別の組み合わせを勧める。
   */
  shortcutRegistered?: boolean
  /**
   * Windowsの起動時に自動で起動するか。取れていなければnull(欄を出さない。ブラウザで開いたときなど)。
   */
  autostart?: boolean | null
  onAutostart?: (enabled: boolean) => void
  /** 数えた打鍵(キーボードに繋いでいて、数えているときだけ)。リセットできる。 */
  heatmap?: { total: number; since: Date; onReset: () => void } | null
  onChange: (patch: SettingsPatch) => void
  /**
   * キーボードから読めた長押しの判定時間(ms)。読めていればそちらで判定するので、
   * 「長押しまで」は動かせないようにして、その旨を出す。
   */
  keyboardTappingTerm?: number | null
  /** キーボードから読めた長押しの判定のしかた。読めなければnull、未接続ならundefined(出さない)。 */
  keyboardHoldMode?: HoldMode | null
  /** 許可したキーボードを忘れる。渡さなければ一覧だけ出す(保存できないとき)。 */
  onForgetDevice?: (vendorId: number, productId: number) => void
  /**
   * 表示する手。左右に分かれたキーボードを読み込んでいるときだけ渡す(渡さなければ選択を出さない)。
   * 通常ウィンドウはいつも両手なので、変えても目の前の図は変わらない。
   */
  hand?: OverlayHand
  /** オーバーレイの見せ方(設定の値)。渡さなければ欄を出さない。 */
  view?: OverlayView
  /** 図の背景を抜くための単色(設定の値)。渡さなければ欄を出さない。 */
  chromaKey?: ChromaKey
  /** 押したキーの履歴を出すか(設定の値)。渡さなければ欄を出さない。 */
  keyHistory?: boolean
  /** コンボの結果をキーに出すか(設定の値)。渡さなければ欄を出さない。 */
  showCombos?: boolean
  /** 通常ウィンドウの配色。変えられるときだけ渡す(渡さなければ選択を出さない)。 */
  theme?: ThemeMode
  /** 後ろのぼかしが使えるか(Windowsのときだけ)。 */
  blurSupported: boolean
  /** どのビルドが動いているか。取れていなければ欄を出さない(ブラウザで開いたとき)。 */
  appInfo?: AppInfo | null
  /** 設定を書き出す・読み込む(hooks/useSettingsFile.ts)。渡さなければ出さない(保存できないとき)。 */
  settingsFile?: {
    onExport: () => void
    onOpen: () => void
    /** 書き出した・読めなかったなどの知らせ。 */
    notice: string | null
    /** 開いたファイルを確かめているあいだだけ持つ。 */
    review: SettingsImportReviewProps | null
  }
  /** アプリの更新(hooks/useAppUpdate.ts)。渡さなければ欄を出さない。 */
  update?: AppUpdate
  onCheckUpdate?: () => void
  onApplyUpdate?: (version: string) => void
}

/** 更新の状態と、そのとき押せるボタン。 */
function UpdateRow({
  update,
  onCheck,
  onApply
}: {
  update: AppUpdate
  onCheck?: () => void
  onApply?: (version: string) => void
}): JSX.Element {
  const text = messages.settings.update
  if (update.phase === 'unsupported') {
    return <p className="text-2xs text-muted">{text.unsupported}</p>
  }
  const status = {
    idle: '',
    checking: text.checking,
    latest: text.latest,
    available: update.phase === 'available' ? text.available(update.version) : '',
    applying: text.applying,
    failed: text.failed,
    applyFailed: text.applyFailed
  }[update.phase]
  const version = 'version' in update ? update.version : null
  return (
    <div className="flex items-center gap-2">
      {version && (update.phase === 'available' || update.phase === 'applyFailed') ? (
        <Button size="sm" variant="primary" onClick={() => onApply?.(version)}>
          {text.apply}
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={update.phase === 'checking' || update.phase === 'applying'}
          onClick={onCheck}
        >
          {text.check}
        </Button>
      )}
      <span className="min-w-0 flex-1 text-2xs text-muted">{status}</span>
    </div>
  )
}

/** ビルドした時刻(ISO)を「2026-09-23 19:48」の形にする。読めなければ空。 */
function formatBuildTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })
}

/**
 * 切り替えのショートカット。押すと「キーを押してください」になり、次に押した組み合わせを登録する。
 * Escでやめる。使えない組み合わせ(Ctrl・Alt・Winを含まない)は登録せずに理由を出す。
 */
function ShortcutField({
  value,
  registered,
  onChange
}: {
  value: string
  registered: boolean
  onChange: (shortcut: string) => void
}): JSX.Element {
  const [recording, setRecording] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const text = messages.settings

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return
    // 押したキーで、ボタンが押されたりパネルが閉じたりしないように
    event.preventDefault()
    event.stopPropagation()
    if (event.code === 'Escape') {
      setRecording(false)
      setInvalid(false)
      return
    }
    if (isModifierCode(event.code)) return // 本体のキーを待つ
    const shortcut = shortcutFromKeyboardEvent(event)
    setInvalid(shortcut === null)
    if (shortcut === null) return
    setRecording(false)
    onChange(shortcut)
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-xs text-ink">
        <span className="w-20 shrink-0">{text.toggleShortcut}</span>
        <Button
          size="sm"
          onClick={() => setRecording(true)}
          onKeyDown={onKeyDown}
          onBlur={() => setRecording(false)}
          aria-pressed={recording}
          className={cn('min-w-28 justify-center font-mono', recording && 'ring-2 ring-ink/60')}
        >
          {recording ? text.shortcutRecording : formatShortcut(value)}
        </Button>
        {value !== DEFAULT_TOGGLE_SHORTCUT && (
          <Button size="sm" variant="ghost" onClick={() => onChange(DEFAULT_TOGGLE_SHORTCUT)}>
            {text.shortcutReset}
          </Button>
        )}
      </div>
      <p className={cn('text-2xs', invalid || !registered ? 'text-warn' : 'text-muted')}>
        {invalid ? text.shortcutInvalid : registered ? text.shortcutHint : text.shortcutTaken}
      </p>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="space-y-2 px-2 py-2.5">
      <h2 className="text-2xs font-semibold text-muted">{title}</h2>
      {children}
    </section>
  )
}

export function SettingsPanel({
  layers,
  names,
  onRename,
  colors = [],
  onColor,
  settings,
  onChange,
  keyboardTappingTerm = null,
  keyboardHoldMode,
  shortcutRegistered = true,
  autostart = null,
  onAutostart,
  heatmap = null,
  onForgetDevice,
  blurSupported,
  hand,
  view,
  chromaKey,
  keyHistory,
  showCombos,
  theme,
  appInfo,
  settingsFile,
  update,
  onCheckUpdate,
  onApplyUpdate
}: SettingsPanelProps): JSX.Element {
  /** 色の見本を開いている行。一度に1つ。 */
  const [picking, setPicking] = useState<number | null>(null)
  const conflicts = chromaKey
    ? chromaConflicts(
        chromaKey,
        layers.map(({ layer }) => layer),
        colors
      )
    : []
  return (
    // 項目が増えて、既定のウィンドウの高さには収まらない。はみ出す分はパネルの中だけで流す
    <div className="max-h-[calc(100vh-4.5rem)] w-80 divide-y divide-line-soft overflow-y-auto">
      <Section title={messages.settings.layerNames}>
        {onRename && layers.length > 0 ? (
          <>
            <ul className="space-y-1.5">
              {layers.map(({ layer, how }) => (
                <li
                  key={layer}
                  className="space-y-1.5"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && picking === layer) {
                      // パネルを閉じずに、見本だけを閉じる
                      event.stopPropagation()
                      setPicking(null)
                    }
                  }}
                >
                  <div className="flex items-center gap-2">
                    {onColor ? (
                      <button
                        type="button"
                        aria-expanded={picking === layer}
                        aria-label={messages.layerColor.pick(layer)}
                        title={messages.layerColor.pick(layer)}
                        onClick={() => setPicking(picking === layer ? null : layer)}
                        className="w-8 shrink-0 rounded-md py-0.5 text-center text-2xs font-bold text-ink-inverse outline-none focus-visible:ring-2 focus-visible:ring-ink/60"
                        style={{ backgroundColor: layerColor(layer) }}
                      >
                        L{layer}
                      </button>
                    ) : (
                      <span
                        className="w-8 shrink-0 rounded-md py-0.5 text-center text-2xs font-bold text-ink-inverse"
                        style={{ backgroundColor: layerColor(layer) }}
                      >
                        L{layer}
                      </span>
                    )}
                    <input
                      // 保存した名前が変われば欄を作り直す(ツールバーのダブルクリックで変えたときなど)
                      key={names[layer] ?? ''}
                      aria-label={messages.layerStrip.nameLabel(layer)}
                      placeholder={how ?? messages.settings.unnamed}
                      defaultValue={names[layer] ?? ''}
                      maxLength={LAYER_NAME_MAX_LENGTH}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                        if (event.key === 'Escape') {
                          // パネルを閉じずに、入力だけを元に戻す
                          event.stopPropagation()
                          event.currentTarget.value = names[layer] ?? ''
                          event.currentTarget.blur()
                        }
                      }}
                      onBlur={(event) => {
                        const value = event.currentTarget.value
                        if (value !== (names[layer] ?? '')) onRename(layer, value)
                      }}
                      className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-2 text-xs text-ink outline-none placeholder:text-muted focus:border-ink/60"
                    />
                  </div>
                  {onColor && picking === layer && (
                    <LayerColorPicker
                      layer={layer}
                      colors={colors}
                      layers={layers.map((other) => other.layer)}
                      onPick={(color) => onColor(layer, color)}
                    />
                  )}
                </li>
              ))}
            </ul>
            <p className="text-2xs text-muted">{messages.settings.layerNamesHint}</p>
          </>
        ) : (
          <p className="text-2xs text-muted">{messages.settings.connectToName}</p>
        )}
      </Section>

      {theme && (
        <Section title={messages.settings.appearance}>
          <div className="flex items-center gap-2 text-xs text-ink">
            <span className="w-20 shrink-0">{messages.theme.label}</span>
            <ThemePicker value={theme} onChange={(next) => onChange({ theme: next })} />
          </div>
          <p className="text-2xs text-muted">{messages.settings.themeHint}</p>
        </Section>
      )}

      <Section title={messages.settings.toolbar}>
        <label className="flex items-start gap-2 text-xs text-ink">
          <input
            type="checkbox"
            checked={settings.showLayerTriggers}
            onChange={(event) => onChange({ showLayerTriggers: event.target.checked })}
            className="mt-0.5 accent-ink"
          />
          <span>
            {messages.settings.showLayerTriggers}
            <span className="block text-2xs text-muted">
              {messages.settings.showLayerTriggersHint}
            </span>
          </span>
        </label>
      </Section>

      <Section title={messages.settings.shortcut}>
        <ShortcutField
          value={settings.toggleShortcut}
          registered={shortcutRegistered}
          onChange={(toggleShortcut) => onChange({ toggleShortcut })}
        />
      </Section>

      <Section title={messages.settings.keys}>
        <Slider
          label={messages.settings.tappingTerm}
          value={settings.tappingTerm}
          min={TAPPING_TERM_MIN}
          max={TAPPING_TERM_MAX}
          step={10}
          format={messages.settings.tappingTermValue}
          onChange={(tappingTerm) => onChange({ tappingTerm })}
          disabled={keyboardTappingTerm != null}
          className="gap-2 text-xs text-ink"
          labelClassName="w-20"
          trackClassName="flex-1"
          valueClassName="w-14"
        />
        <p className="text-2xs text-muted">
          {keyboardTappingTerm != null
            ? messages.settings.tappingTermFromKeyboard(keyboardTappingTerm)
            : messages.settings.tappingTermHint}
        </p>
        {keyboardHoldMode !== undefined && (
          <p className="text-2xs text-muted">
            {messages.settings.holdMode[keyboardHoldMode ?? 'unknown']}
          </p>
        )}
        {showCombos !== undefined && (
          <label className="flex items-start gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={showCombos}
              onChange={(event) => onChange({ showCombos: event.target.checked })}
              className="mt-0.5 accent-ink"
            />
            <span>
              {messages.settings.showCombos}
              <span className="block text-2xs text-muted">{messages.settings.showCombosHint}</span>
            </span>
          </label>
        )}
      </Section>

      <Section title={messages.settings.heatmap}>
        <label className="flex items-start gap-2 text-xs text-ink">
          <input
            type="checkbox"
            checked={settings.keyHeatmap}
            onChange={(event) => onChange({ keyHeatmap: event.target.checked })}
            className="mt-0.5 accent-ink"
          />
          <span>
            {messages.settings.heatmapCount}
            <span className="block text-2xs text-muted">{messages.settings.heatmapHint}</span>
          </span>
        </label>
        {settings.keyHeatmap && heatmap && (
          <div className="flex items-center gap-2 pl-5 text-2xs text-muted">
            <span className="min-w-0 flex-1">
              {messages.settings.heatmapTotal(heatmap.total, heatmap.since)}
            </span>
            <Button size="sm" onClick={heatmap.onReset}>
              {messages.settings.heatmapReset}
            </Button>
          </div>
        )}
      </Section>

      <Section title={messages.settings.overlay}>
        {view && (
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-ink">
              <span className="w-20 shrink-0">{messages.overlayView.label}</span>
              <OverlayViewPicker
                value={view}
                onChange={(overlayView) => onChange({ overlayView })}
              />
            </div>
            <p className="text-2xs text-muted">{messages.settings.overlayViewHint}</p>
          </div>
        )}
        <PercentSlider
          label={messages.settings.opacity}
          value={settings.overlayOpacity}
          min={OVERLAY_OPACITY_MIN}
          max={OVERLAY_OPACITY_MAX}
          onChange={(overlayOpacity) => onChange({ overlayOpacity })}
          className="gap-2 text-xs text-ink"
          labelClassName="w-20"
          trackClassName="flex-1"
        />
        <label className="flex items-start gap-2 text-xs text-ink">
          <input
            type="checkbox"
            checked={settings.overlayAutoFade}
            onChange={(event) => onChange({ overlayAutoFade: event.target.checked })}
            className="mt-0.5 accent-ink"
          />
          <span>
            {messages.settings.autoFade}
            <span className="block text-2xs text-muted">{messages.settings.autoFadeHint}</span>
          </span>
        </label>
        <PercentSlider
          label={messages.settings.fadedOpacity}
          title={messages.settings.fadedOpacityHint}
          zeroLabel={messages.settings.fadedHidden}
          value={settings.overlayFadedOpacity}
          min={OVERLAY_FADED_OPACITY_MIN}
          max={OVERLAY_FADED_OPACITY_MAX}
          onChange={(overlayFadedOpacity) => onChange({ overlayFadedOpacity })}
          disabled={!settings.overlayAutoFade}
          className="gap-2 pl-5 text-xs text-ink"
          labelClassName="w-15"
          trackClassName="flex-1"
        />
        <label
          className={cn('flex items-start gap-2 text-xs text-ink', !blurSupported && 'opacity-50')}
        >
          <input
            type="checkbox"
            checked={settings.overlayBlur}
            disabled={!blurSupported}
            onChange={(event) => onChange({ overlayBlur: event.target.checked })}
            className="mt-0.5 accent-ink"
          />
          <span>
            {messages.settings.blur}
            <span className="block text-2xs text-muted">
              {blurSupported ? messages.settings.blurHint : messages.settings.blurUnsupported}
            </span>
          </span>
        </label>
        {hand && (
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-ink">
              <span className="w-20 shrink-0">{messages.hand.label}</span>
              <HandPicker value={hand} onChange={(overlayHand) => onChange({ overlayHand })} />
            </div>
            <p className="text-2xs text-muted">{messages.settings.overlayHandHint}</p>
          </div>
        )}
        <p className="text-2xs text-muted">{messages.settings.overlayPanelToo}</p>
      </Section>

      {(chromaKey || keyHistory !== undefined) && (
        <Section title={messages.settings.streaming}>
          {chromaKey && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-ink">
                <span className="w-20 shrink-0">{messages.chromaKey.label}</span>
                <ChromaKeyPicker
                  value={chromaKey}
                  onChange={(next) => onChange({ chromaKey: next })}
                />
              </div>
              <p className="text-2xs text-muted">{messages.settings.chromaKeyHint}</p>
              {conflicts.length > 0 && (
                <p className="text-2xs text-warn">
                  {messages.settings.chromaKeyConflict(
                    conflicts.map((layer) => `L${layer}`).join('・')
                  )}
                </p>
              )}
            </div>
          )}
          {keyHistory !== undefined && (
            <label className="flex items-start gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={keyHistory}
                onChange={(event) => onChange({ keyHistory: event.target.checked })}
                className="mt-0.5 accent-ink"
              />
              <span>
                {messages.settings.keyHistory}
                <span className="block text-2xs text-muted">
                  {messages.settings.keyHistoryHint}
                </span>
              </span>
            </label>
          )}
        </Section>
      )}

      <Section title={messages.settings.devices}>
        {settings.grantedDevices.length > 0 ? (
          <>
            <ul className="space-y-1">
              {settings.grantedDevices.map(({ vendorId, productId, name }) => (
                <li key={`${vendorId}:${productId}`} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {name || messages.devicePicker.unnamed}
                  </span>
                  <span className="shrink-0 font-mono text-2xs text-muted">
                    {messages.settings.deviceId(vendorId, productId)}
                  </span>
                  {onForgetDevice && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onForgetDevice(vendorId, productId)}
                    >
                      {messages.settings.forget}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-2xs text-muted">{messages.settings.devicesHint}</p>
          </>
        ) : (
          <p className="text-2xs text-muted">{messages.settings.noDevices}</p>
        )}
      </Section>

      {appInfo && (
        <Section title={messages.settings.about}>
          <p className="text-xs text-ink">
            {messages.settings.build(appInfo.version, formatBuildTime(appInfo.buildTime))}
          </p>
          <p className="text-2xs text-muted">{messages.settings.runtime(appInfo.runtime)}</p>
          {autostart != null && (
            <label className="flex items-start gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={autostart}
                onChange={(event) => onAutostart?.(event.target.checked)}
                className="mt-0.5 accent-ink"
              />
              <span>
                {messages.settings.autostart}
                <span className="block text-2xs text-muted">{messages.settings.autostartHint}</span>
              </span>
            </label>
          )}
          {update && <UpdateRow update={update} onCheck={onCheckUpdate} onApply={onApplyUpdate} />}
          {settingsFile && (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <Button size="sm" onClick={settingsFile.onExport}>
                  {messages.settingsFile.save}
                </Button>
                <Button size="sm" onClick={settingsFile.onOpen}>
                  {messages.settingsFile.open}
                </Button>
              </div>
              <p className="text-2xs text-muted">{messages.settingsFile.hint}</p>
              {settingsFile.notice && (
                <p role="status" className="break-all text-2xs text-ink">
                  {settingsFile.notice}
                </p>
              )}
              {settingsFile.review && <SettingsImportReview {...settingsFile.review} />}
            </div>
          )}
          <p className="break-all font-mono text-2xs text-muted">{appInfo.logPath}</p>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => window.api?.openLog()}>
              {messages.settings.openLog}
            </Button>
            <span className="min-w-0 flex-1 text-2xs text-muted">{messages.settings.logHint}</span>
          </div>
        </Section>
      )}
    </div>
  )
}
