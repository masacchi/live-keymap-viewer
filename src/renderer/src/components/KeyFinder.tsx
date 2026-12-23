/**
 * キーを探す(ツールバーの虫めがねのボタンから開く)。
 *
 * JISとUSのずれや、記号・ファンクションキー・音量をレイヤーに置いたキーマップでは
 * 「@はどこ?」「F5はどこ?」で手が止まる。そこでキーマップにあるものの打ち方を一覧にし、
 * 名前で絞り込めるようにする(一覧の作り方はengine/keyFinder.ts)。
 *
 * 1件ごとに1枚のカードにする:
 *
 *   ┌────────────────────────────────────┐
 *   │ [ @ ]  →  [Space長押し] + [W]        │
 *   │           または [Shift] + [2]       │
 *   └────────────────────────────────────┘
 *
 * 左にキーの形で名前を大きく、右に押すキーの組み合わせをキーの形のラベルで並べる
 * (どれとどの組み合わせが対なのか、ひと目で分かるように)。
 * 押すと、それが出るレイヤーを図に出し、押すキーを光らせる(App.tsx)。
 *
 * 入力欄は名前で探すためのもので、記号を打って探すためのものではない(打てるなら場所は分かっている)。
 * 打っているあいだも、実機で打った文字はふだんどおり押下として扱う。選ぶまではプレビューを
 * 出していないので、押下で失うものが無い。
 */
import { Fragment, type JSX, type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { FINDER_GROUPS, type FinderEntry, filterFinderEntries } from '../engine/keyFinder'
import type { RouteStep, SymbolRoute } from '../engine/symbolRoutes'
import { cn } from '../lib/cn'
import { layerColor } from '../lib/theme'
import { messages } from '../messages'

/** 手順を文にする(ツールチップと読み上げ用)。 */
function stepsText(steps: readonly RouteStep[]): string {
  return steps.map((step) => (step.kind === 'shift' ? 'Shift' : step.text)).join(' + ')
}

/**
 * 押すキーの組み合わせを、キーの形のラベルで並べる。下の縁を太くしてキーキャップに見せる
 * (ただの文字だと「押すもの」に見えない)。
 */
export function RouteChips({
  steps,
  size = 'md'
}: {
  steps: readonly RouteStep[]
  /** sm: 図の縁のラベルやカードの「または」、md: カードの主な組み合わせ。 */
  size?: 'sm' | 'md'
}): JSX.Element {
  // text-xsなどは行の高さも決めるので、leading-noneはその後ろに置く(前だとtailwind-mergeが消す)
  const chip = cn(
    'inline-flex items-center rounded-md border border-b-2 font-semibold',
    size === 'md' ? 'h-6 px-2 text-xs' : 'h-5 px-1.5 text-2xs',
    'leading-none'
  )
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {steps.map((step, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 手順の並びは変わらない
        <Fragment key={i}>
          {i > 0 && <span className="text-2xs text-muted">+</span>}
          {step.kind === 'layer' ? (
            <span
              className={cn(chip, 'border-black/25 text-ink-inverse')}
              style={{ backgroundColor: layerColor(step.layer) }}
            >
              {step.text}
            </span>
          ) : step.kind === 'shift' ? (
            <span className={cn(chip, 'border-ink/70 text-ink')}>Shift</span>
          ) : (
            <span className={cn(chip, 'border-line bg-raised text-ink')}>{step.text}</span>
          )}
        </Fragment>
      ))}
    </span>
  )
}

export interface FinderListProps {
  /** 絞り込んだあとのもの(FinderListは絞り込まない)。 */
  entries: readonly FinderEntry[]
  /** 打った文字。空なら群ごとに見出しを付け、あれば1列にし、0件ならそう書く。 */
  query: string
  stepsOf: (route: SymbolRoute) => RouteStep[]
  onPick: (name: string, route: SymbolRoute) => void
}

export function FinderList({ entries, query, stepsOf, onPick }: FinderListProps): JSX.Element {
  const typed = query.trim()
  const cards = (list: readonly FinderEntry[]): JSX.Element => (
    <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      {list.map((entry) => (
        <li key={entry.id} className="flex">
          <FinderCard entry={entry} stepsOf={stepsOf} onPick={onPick} />
        </li>
      ))}
    </ul>
  )

  if (typed) {
    // 当たる順は群をまたぐので、打ったら見出しを付けない
    return entries.length > 0 ? (
      cards(entries)
    ) : (
      <p className="px-1 py-2 text-xs text-muted">{messages.finder.noMatch(typed)}</p>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {FINDER_GROUPS.map((group) => {
        const list = entries.filter((entry) => entry.group === group)
        return (
          list.length > 0 && (
            <section key={group}>
              <h3 className="px-1 pb-1 text-2xs font-semibold text-muted">
                {messages.finder.groups[group]}
              </h3>
              {cards(list)}
            </section>
          )
        )
      })}
    </div>
  )
}

export interface KeyFinderProps {
  entries: readonly FinderEntry[]
  stepsOf: (route: SymbolRoute) => RouteStep[]
  /** レイヤー名(絞り込みに使う)。 */
  layerNames?: readonly string[]
  onPick: (name: string, route: SymbolRoute) => void
}

export function KeyFinder({ entries, stepsOf, layerNames, onPick }: KeyFinderProps): JSX.Element {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // 変換を決めるEnterではないEnterを、この欄で押し始めたか
  const enterDown = useRef(false)
  const shown = filterFinderEntries(entries, query, layerNames)

  // autoFocus属性はBiomeのa11y/noAutofocusに掛かるので、開いたときにここで移す
  useEffect(() => input.current?.focus(), [])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') enterDown.current = !event.nativeEvent.isComposing
  }
  // 選ぶのはEnterを離したとき。押したときに選ぶと、そのEnterの押下がキーボードから後で読めて、
  // 「キーを押したら戻す」で案内がすぐ消える。押し始めも見るのは、変換を決めるEnterは
  // 離すときには変換が終わっていて、見分けが付かないため
  const onKeyUp = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || !enterDown.current) return
    enterDown.current = false
    // 何も打っていないときは選ばない(先頭は絞り込んだ結果ではなく、たまたま並びの最初の記号)
    if (query.trim() === '') return
    const first = shown.find((entry) => entry.routes.length > 0)
    if (first) onPick(first.name, first.routes[0])
  }

  return (
    <div className="w-[min(40rem,calc(100vw-2rem))] p-1">
      <input
        ref={input}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        aria-label={messages.finder.searchLabel}
        placeholder={messages.finder.placeholder}
        className="w-full rounded-md border border-line bg-surface-2 px-2 py-1.5 text-xs text-ink outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ink/60"
      />
      <p className="px-1 py-2 text-2xs text-muted">{messages.finder.lead}</p>
      <div className="max-h-[min(28rem,calc(100vh-10rem))] overflow-y-auto">
        <FinderList entries={shown} query={query} stepsOf={stepsOf} onPick={onPick} />
      </div>
    </div>
  )
}

function FinderCard({
  entry,
  stepsOf,
  onPick
}: {
  entry: FinderEntry
  stepsOf: (route: SymbolRoute) => RouteStep[]
  onPick: (name: string, route: SymbolRoute) => void
}): JSX.Element {
  const { name, label, routes, targetLayer } = entry
  const symbol = entry.group === 'symbol'
  const [best, alternative] = routes
  const bestSteps = best ? stepsOf(best) : []
  const how = best
    ? routes
        .slice(0, 3)
        .map((route) => stepsText(stepsOf(route)))
        .join(messages.finder.or)
    : messages.finder.unavailable
  return (
    <button
      type="button"
      disabled={!best}
      onClick={() => best && onPick(name, best)}
      aria-label={`${name}: ${best ? stepsText(bestSteps) : messages.finder.unavailable}`}
      // 説明はカードの中では切れることがあるので、全文をここに出す
      title={label.description ? `${how}\n${label.description}` : how}
      className={cn(
        'flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-line-soft bg-surface-2 p-2 text-left',
        'outline-none transition-colors hover:border-line hover:bg-line-soft',
        'focus-visible:ring-2 focus-visible:ring-ink/60 disabled:opacity-40'
      )}
    >
      {symbol ? (
        // 記号はキーの形で大きく、欧文の等幅で出す。日本語のフォントでは\が¥の形になり、
        // ¥のカードと見分けが付かない(JISのWindowsでは同じ文字だが、キーは別)
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-b-[3px] border-line bg-surface font-mono text-xl font-bold text-ink">
          {name}
        </span>
      ) : (
        // レイヤーの切り替えはレイヤーそのものなので、行き先の色で塗る(ほかは色を使わない)
        <span
          className={cn(
            'flex h-10 w-18 shrink-0 flex-col items-center justify-center rounded-md border border-b-[3px] px-1 leading-tight',
            targetLayer === undefined
              ? 'border-line bg-surface text-ink'
              : 'border-black/25 text-ink-inverse'
          )}
          style={
            targetLayer === undefined ? undefined : { backgroundColor: layerColor(targetLayer) }
          }
        >
          <span className="max-w-full truncate text-sm font-bold">{label.main}</span>
          {label.sub && <span className="max-w-full truncate text-2xs">{label.sub}</span>}
        </span>
      )}
      <span aria-hidden className="shrink-0 text-faint">
        →
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        {best ? (
          <>
            <RouteChips steps={bestSteps} />
            {alternative && (
              <span className="flex flex-wrap items-center gap-1 text-2xs text-muted">
                {messages.finder.alternative}
                <RouteChips steps={stepsOf(alternative)} size="sm" />
              </span>
            )}
          </>
        ) : (
          <span className="text-2xs text-muted">{messages.finder.unavailable}</span>
        )}
        {label.description && (
          <span className="truncate text-2xs text-muted">{label.description}</span>
        )}
      </span>
    </button>
  )
}
