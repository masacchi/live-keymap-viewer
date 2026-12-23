/**
 * 図の下の、押したキーの履歴の行(配信向け)。
 *
 * 履歴の状態はKeyHistoryRowの中だけに置く(Appに置くと、足すとき・消すときのたびに図まで描き直しを
 * 確かめることになる)。行の高さはいつも同じで、空でも残す(出るたびに図の大きさが変わると、目が
 * 追えない)。打つたびに読み上げが割り込むので、aria-liveは付けない。
 */
import type { JSX } from 'react'
import { useKeyHistory } from '../hooks/useKeyHistory'
import { cn } from '../lib/cn'
import type { HistoryEntry } from '../lib/keyHistory'
import { messages } from '../messages'
import { Button } from './ui/Button'

/** フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。 */
export function KeyHistoryView({
  entries,
  paused,
  onToggle
}: {
  entries: readonly HistoryEntry[]
  paused: boolean
  onToggle: () => void
}): JSX.Element {
  return (
    <section aria-label={messages.keyHistory.label} className="flex h-8 shrink-0 gap-2">
      {/* 地の色の板に載せる(配信向けの単色の背景の上でも読めるように) */}
      <div
        className={cn('flex shrink-0 items-center gap-2 rounded-md bg-ground', paused && 'pr-2')}
      >
        <Button size="sm" onClick={onToggle} className="h-full">
          {paused ? messages.keyHistory.start : messages.keyHistory.stop}
        </Button>
        {paused && <span className="text-xs text-muted">{messages.keyHistory.paused}</span>}
      </div>
      {/* 右端にそろえ、新しいものを右に足す(古いものが左から消えても、残りが動かない) */}
      <ol className="flex min-w-0 flex-1 justify-end gap-1.5 overflow-hidden">
        {!paused &&
          entries.map((entry) => (
            <li
              key={entry.id}
              className="flex shrink-0 items-center whitespace-nowrap rounded-md border border-line bg-surface px-3 text-sm font-semibold text-ink"
            >
              {entry.text}
            </li>
          ))}
      </ol>
    </section>
  )
}

export function KeyHistoryRow(props: Parameters<typeof useKeyHistory>[0]): JSX.Element {
  const { entries, paused, toggle } = useKeyHistory(props)
  return <KeyHistoryView entries={entries} paused={paused} onToggle={toggle} />
}
