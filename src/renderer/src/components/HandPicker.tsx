/**
 * 片手だけの表示の選択(両手 / 左手 / 右手)。オーバーレイの操作パネルと設定パネルで同じものを使う。
 * 形はツールバーのJIS / USと同じ(枠でまとめ、選んでいる方だけ明るくする。色味はレイヤーだけのもの)。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import { OVERLAY_HANDS, type OverlayHand } from '../../../shared/settings'
import { messages } from '../messages'
import { Button } from './ui/Button'

export interface HandPickerProps {
  value: OverlayHand
  onChange: (hand: OverlayHand) => void
  /** ツールチップ。操作パネルには説明の文を置く場所が無いので、ここに出す。 */
  title?: string
}

export function HandPicker({ value, onChange, title }: HandPickerProps): JSX.Element {
  return (
    // まとまりをfieldsetにするのは、読み上げで「表示する手」のまとまりと分かるように
    // (div role="group"はBiomeのuseSemanticElementsが止める)
    <fieldset
      aria-label={messages.hand.label}
      title={title}
      className="flex overflow-hidden rounded-md border border-line-soft"
    >
      {OVERLAY_HANDS.map((hand) => (
        <Button
          key={hand}
          size="sm"
          selected={value === hand}
          aria-pressed={value === hand}
          onClick={() => onChange(hand)}
          className="rounded-none"
        >
          {messages.hand.options[hand]}
        </Button>
      ))}
    </fieldset>
  )
}
