/**
 * 通常ウィンドウのツールバー。常に1行。
 *
 *   [● Cornix LP ▾] [L0] [L1 BS長押し] … +5空き [Ctrl Shift Alt Win]   [JIS|US] [虫めがね キーを探す] [オーバーレイへ] [設定]
 *
 * - 左: 接続の状態とデバイス名。押すと、使う頻度の低い操作(読み直し・切断)のメニューが開く
 * - 中: レイヤーの一覧(LayerStrip)と、いま効いているモディファイア。いま出しているレイヤーは
 *   塗って輪を付ける。一覧をツールバーの中に置くのは、段を増やさずに図を大きく取るため
 * - 右: 表記の切り替え・キーを探す・オーバーレイ・設定
 *
 * 接続の操作は、未接続なら画面の中央、エラーならエラー表示の中に出す(ここには置かない)。
 * 幅が足りなければ状態の文字やレイヤーの補足を隠す(状態は丸の色と、ボタンの説明で分かる)。
 */
import type { JSX, ReactNode } from 'react'
import { DEFAULT_TOGGLE_SHORTCUT } from '../../../shared/settings'
import type { ConnectionStatus } from '../hooks/useVialKeyboard'
import type { LabelMode } from '../keycodes/labels'
import { cn } from '../lib/cn'
import { formatShortcut } from '../lib/shortcut'
import { messages } from '../messages'
import { ModifierBadges } from './ModifierBadges'
import { Button, buttonVariants } from './ui/Button'
import { SearchIcon, SlidersIcon, SpinnerIcon } from './ui/icons'
import { Menu, MenuItem } from './ui/Menu'
import { Popover } from './ui/Popover'

export interface ToolbarProps {
  status: ConnectionStatus
  deviceLabel: string | null
  /** レイヤーの一覧。キーボードを読み込むまでは渡さない。 */
  layers?: ReactNode
  /** 設定パネルの中身(右端の「設定」から開く)。 */
  settings: ReactNode
  /** 設定ボタンに印を付ける(新しい版があるとき)。 */
  settingsBadge?: boolean
  /** キーを探すの中身。閉じる関数を受け取る(キーを選んだら閉じる)。キーボードを読み込むまでは渡さない。 */
  finder?: (close: () => void) => ReactNode
  /** いま効いているモディファイア(MOD_*ビット)。キーボードを読み込むまではnull(出さない)。 */
  mods: number | null
  /** 応答が途切れているが、まだ切れたとは見なしていない。 */
  stalled: boolean
  /**
   * 往復時間(ms)。状態のツールチップに添える。USB(数ms)かBluetooth(450ms前後)か、
   * 遅くなっていないかを、ログを開かずに確かめられるように(docs/BLUETOOTH.md P6)。
   */
  roundTripMs?: number | null
  /** 切り替えのショートカット(設定)。ボタンに添える。 */
  toggleShortcut?: string
  labelMode: LabelMode
  windowMode: 'normal' | 'overlay'
  reloading: boolean
  /** Vialでの編集を反映したことを知らせている(少しのあいだだけ)。 */
  edited?: boolean
  onReload: () => void
  /** キーマップをPDFに書き出す。書き出せないとき(読み込み前など)は渡さない。 */
  onExportPdf?: () => void
  /** 図をPNGでクリップボードに入れる。できないとき(読み込み前など)は渡さない。 */
  onCopyImage?: () => void
  /** 図をSVGに書き出す。保存できないとき(ブラウザで開いたとき・読み込み前)は渡さず、項目を出さない。 */
  onSaveImage?: () => void
  /** ヒートマップを図に重ねるか切り替える。数えていないときは渡さない。 */
  onToggleHeatmap?: () => void
  heatmapVisible?: boolean
  onDisconnect: () => void
  onLabelMode: (mode: LabelMode) => void
  onToggleWindowMode: () => void
}

const STATUS_COLOR: Record<ConnectionStatus, string> = {
  idle: 'bg-faint',
  connecting: 'bg-warn',
  loading: 'bg-warn',
  unlocking: 'bg-warn',
  ready: 'bg-ok',
  error: 'bg-danger'
}

export function Toolbar({
  status,
  deviceLabel,
  layers,
  settings,
  settingsBadge = false,
  finder,
  mods,
  stalled,
  roundTripMs = null,
  toggleShortcut = DEFAULT_TOGGLE_SHORTCUT,
  labelMode,
  windowMode,
  reloading,
  edited = false,
  onReload,
  onExportPdf,
  onCopyImage,
  onSaveImage,
  onToggleHeatmap,
  heatmapVisible = false,
  onDisconnect,
  onLabelMode,
  onToggleWindowMode
}: ToolbarProps): JSX.Element {
  // いま起きていること(応答待ち・読み直し中・エラーなど)を、反映の知らせで隠さない
  const showEdited = edited && status === 'ready' && !stalled && !reloading
  const statusText = stalled
    ? messages.status.stalled
    : reloading
      ? messages.status.reloading
      : showEdited
        ? messages.status.edited
        : messages.status[status]
  const link = [deviceLabel, roundTripMs !== null ? messages.status.roundTrip(roundTripMs) : null]
    .filter(Boolean)
    .join('')
  const hint = stalled
    ? messages.status.stalledHint
    : showEdited
      ? messages.status.editedHint
      : null
  const title = [statusText, hint, link].filter(Boolean).join(' ')
  // 接続中・読み込み中・読み直し中は、丸の代わりに回る印にする。色は丸と同じで、
  // 接続中・読み込み中は黄、読み直しは接続したままなので緑。応答待ちは詰まっている
  // (読み進んでいない)ので、回さずに黄色の丸
  const busy = !stalled && (status === 'connecting' || status === 'loading' || reloading)
  const statusLabel = (
    <>
      {busy ? (
        <SpinnerIcon
          className={cn(
            'shrink-0 animate-spin motion-reduce:animate-none',
            status === 'ready' ? 'text-ok' : 'text-warn'
          )}
        />
      ) : (
        <span
          className={cn(
            'inline-block size-2 shrink-0 rounded-full',
            // 応答待ちのあいだは丸だけで知らせる(図は最後の表示のまま)
            stalled ? 'bg-warn' : STATUS_COLOR[status]
          )}
        />
      )}
      <span className="shrink-0 text-muted max-md:hidden">{statusText}</span>
      {deviceLabel && (
        <span className="max-w-40 truncate font-medium text-ink max-md:hidden">{deviceLabel}</span>
      )}
    </>
  )

  return (
    <header className="flex items-center gap-2 border-b border-line-soft px-2 py-2 md:gap-3 md:px-4">
      {status === 'idle' ? (
        <div className="flex h-7 min-w-0 shrink-0 items-center gap-2 px-2 text-xs" title={title}>
          {statusLabel}
        </div>
      ) : (
        <Menu label={statusLabel} title={title} className="shrink-0">
          {/* アンロック中や読み込み中は読み直せない(KeyboardSession.reloadが何もしない) */}
          <MenuItem onSelect={onReload} disabled={status !== 'ready' || reloading}>
            {messages.deviceMenu.reload}
          </MenuItem>
          {/* エラーでも出す。再接続を待っているときに、それを止める手段になる */}
          <MenuItem onSelect={() => onExportPdf?.()} disabled={!onExportPdf}>
            {messages.deviceMenu.exportPdf}
          </MenuItem>
          <MenuItem onSelect={() => onCopyImage?.()} disabled={!onCopyImage}>
            {messages.deviceMenu.copyImage}
          </MenuItem>
          {onSaveImage && (
            <MenuItem onSelect={onSaveImage}>{messages.deviceMenu.saveImage}</MenuItem>
          )}
          {onToggleHeatmap && (
            <MenuItem onSelect={onToggleHeatmap}>
              {heatmapVisible ? messages.deviceMenu.hideHeatmap : messages.deviceMenu.showHeatmap}
            </MenuItem>
          )}
          <MenuItem onSelect={onDisconnect}>{messages.deviceMenu.disconnect}</MenuItem>
        </Menu>
      )}

      <div className="flex min-w-0 flex-1 items-center gap-2">
        {layers}
        {mods !== null && <ModifierBadges mods={mods} />}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 md:gap-2">
        {/* 切り替えは枠でひとまとめにし、選んでいる方だけ明るくする */}
        <div className="flex overflow-hidden rounded-md border border-line-soft">
          {(['jis', 'us'] as const).map((mode) => (
            <Button
              key={mode}
              onClick={() => onLabelMode(mode)}
              selected={labelMode === mode}
              aria-pressed={labelMode === mode}
              className="rounded-none"
            >
              {mode.toUpperCase()}
            </Button>
          ))}
        </div>

        {finder && (
          <Popover
            role="dialog"
            align="end"
            title={messages.toolbar.finder}
            buttonClassName={buttonVariants()}
            label={
              <>
                <SearchIcon />
                {/* 既定の幅(1180px)では隠す。出すとレイヤーの一覧が押し出される */}
                <span className="max-xl:hidden">{messages.toolbar.finder}</span>
              </>
            }
          >
            {finder}
          </Popover>
        )}

        <Button
          onClick={onToggleWindowMode}
          title={messages.toolbar.modeShortcutHint(formatShortcut(toggleShortcut))}
        >
          {windowMode === 'overlay' ? messages.toolbar.toNormal : messages.toolbar.toOverlay}
          <span className="text-2xs text-muted max-xl:hidden">
            {formatShortcut(toggleShortcut)}
          </span>
        </Button>

        <Popover
          role="dialog"
          align="end"
          title={messages.toolbar.settings}
          buttonClassName={buttonVariants()}
          label={
            <>
              <SlidersIcon />
              <span className="max-md:hidden">{messages.toolbar.settings}</span>
              {settingsBadge && (
                // 色相はレイヤーにだけ使う決まりなので、明るさで目立たせる
                <span
                  role="img"
                  aria-label={messages.toolbar.updateAvailable}
                  title={messages.toolbar.updateAvailable}
                  className="size-1.5 rounded-full bg-ink"
                />
              )}
            </>
          }
        >
          {settings}
        </Popover>
      </div>
    </header>
  )
}
