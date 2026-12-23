/**
 * ヒートマップを図に重ねているあいだ、図の上に出す帯。数える範囲(全部 / 表示中のレイヤー)の切り替え、
 * 回数、左右の割合、使っていないキーの数を出す。どのレイヤーかは帯では選ばず、図に出しているレイヤーに
 * する(別に選べると、図のキーの文字と回数が食い違う)。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import type { HandShare } from '../lib/heatmap'
import { joinWords, messages } from '../messages'
import { Button } from './ui/Button'

export interface HeatmapBarProps {
  /** 出している範囲の回数の合計。 */
  total: number
  since: Date
  /** 数えるレイヤー。全部ならnull。 */
  layer: number | null
  layerName?: string
  /** レイヤーが分からない回数。レイヤーごとのときだけ断る。 */
  unknown: number
  hands: HandShare | null
  /** 使っていないキーの数。 */
  unused: number
  onByLayer: (byLayer: boolean) => void
  /** 保存できないとき(ブラウザで開いたとき)は渡さない。 */
  onSaveCsv?: () => void
  onHide: () => void
}

export function HeatmapBar({
  total,
  since,
  layer,
  layerName,
  unknown,
  hands,
  unused,
  onByLayer,
  onSaveCsv,
  onHide
}: HeatmapBarProps): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink">
      <fieldset
        aria-label={messages.heatmap.scope.label}
        className="flex shrink-0 overflow-hidden rounded-md border border-line-soft"
      >
        <Button
          size="sm"
          selected={layer === null}
          aria-pressed={layer === null}
          onClick={() => onByLayer(false)}
          className="rounded-none"
        >
          {messages.heatmap.scope.all}
        </Button>
        <Button
          size="sm"
          selected={layer !== null}
          aria-pressed={layer !== null}
          onClick={() => onByLayer(true)}
          className="rounded-none"
        >
          {messages.heatmap.scope.layer}
        </Button>
      </fieldset>
      <span className="flex-auto">
        {layer === null
          ? messages.heatmap.showing(total, since)
          : messages.heatmap.showingLayer(joinWords(`L${layer}`, layerName ?? ''), total, since)}
      </span>
      {hands && <span className="tabular-nums">{messages.heatmap.hands(hands.leftPercent)}</span>}
      {unused > 0 && <span>{messages.heatmap.unused(unused)}</span>}
      {layer !== null && unknown > 0 && (
        <span className="text-muted">{messages.heatmap.unknown(unknown)}</span>
      )}
      <span className="ml-auto flex shrink-0 gap-1">
        {onSaveCsv && (
          <Button size="sm" onClick={onSaveCsv}>
            {messages.heatmap.saveCsv}
          </Button>
        )}
        <Button size="sm" onClick={onHide}>
          {messages.heatmap.hide}
        </Button>
      </span>
    </div>
  )
}
