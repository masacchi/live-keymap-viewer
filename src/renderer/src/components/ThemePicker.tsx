/**
 * 通常ウィンドウの配色の選択(OSに合わせる / ダーク / ライト)。形はHandPickerと同じ。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import { THEME_MODES, type ThemeMode } from '../../../shared/settings'
import { messages } from '../messages'
import { Button } from './ui/Button'

export interface ThemePickerProps {
  value: ThemeMode
  onChange: (theme: ThemeMode) => void
}

export function ThemePicker({ value, onChange }: ThemePickerProps): JSX.Element {
  return (
    <fieldset
      aria-label={messages.theme.label}
      className="flex overflow-hidden rounded-md border border-line-soft"
    >
      {THEME_MODES.map((theme) => (
        <Button
          key={theme}
          size="sm"
          selected={value === theme}
          aria-pressed={value === theme}
          onClick={() => onChange(theme)}
          className="rounded-none"
        >
          {messages.theme.options[theme]}
        </Button>
      ))}
    </fieldset>
  )
}
