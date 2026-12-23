/**
 * オーバーレイの見せ方の選択(図 / 名前だけ)。オーバーレイの操作パネルと設定パネルで同じものを使う。
 * 形はHandPickerと同じ(色味はレイヤーだけのもの)。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import { OVERLAY_VIEWS, type OverlayView } from '../../../shared/settings'
import { messages } from '../messages'
import { Button } from './ui/Button'

export interface OverlayViewPickerProps {
  value: OverlayView
  onChange: (view: OverlayView) => void
  /** ツールチップ。操作パネルには説明の文を置く場所が無いので、ここに出す。 */
  title?: string
}

export function OverlayViewPicker({ value, onChange, title }: OverlayViewPickerProps): JSX.Element {
  return (
    <fieldset
      aria-label={messages.overlayView.label}
      title={title}
      className="flex overflow-hidden rounded-md border border-line-soft"
    >
      {OVERLAY_VIEWS.map((view) => (
        <Button
          key={view}
          size="sm"
          selected={value === view}
          aria-pressed={value === view}
          onClick={() => onChange(view)}
          className="rounded-none"
        >
          {messages.overlayView.options[view]}
        </Button>
      ))}
    </fieldset>
  )
}
