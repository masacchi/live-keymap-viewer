/**
 * 図の背景の選択(なし / 緑 / マゼンタ)。形はHandPickerと同じ。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import { CHROMA_KEYS, type ChromaKey } from '../../../shared/settings'
import { messages } from '../messages'
import { Button } from './ui/Button'

export interface ChromaKeyPickerProps {
  value: ChromaKey
  onChange: (key: ChromaKey) => void
}

export function ChromaKeyPicker({ value, onChange }: ChromaKeyPickerProps): JSX.Element {
  return (
    <fieldset
      aria-label={messages.chromaKey.label}
      className="flex overflow-hidden rounded-md border border-line-soft"
    >
      {CHROMA_KEYS.map((key) => (
        <Button
          key={key}
          size="sm"
          selected={value === key}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className="rounded-none"
        >
          {messages.chromaKey.options[key]}
        </Button>
      ))}
    </fieldset>
  )
}
