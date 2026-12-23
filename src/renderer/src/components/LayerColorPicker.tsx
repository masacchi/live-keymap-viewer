/**
 * レイヤーの色の見本。設定パネルで、番号を押した行の下に出す。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import { cn } from '../lib/cn'
import { LAYER_COLOR_CHOICES, type LayerColors, layerColorIndex } from '../lib/theme'
import { messages } from '../messages'
import { Button } from './ui/Button'

export interface LayerColorPickerProps {
  layer: number
  colors: LayerColors
  /** 中身のあるレイヤー。「使用中」を添えるのに使う(自分は除く)。 */
  layers: readonly number[]
  onPick: (color: number | null) => void
}

export function LayerColorPicker({
  layer,
  colors,
  layers,
  onPick
}: LayerColorPickerProps): JSX.Element {
  const current = layerColorIndex(layer, colors)
  return (
    <fieldset
      aria-label={messages.layerColor.pick(layer)}
      className="flex items-center gap-1.5 pl-10"
    >
      {LAYER_COLOR_CHOICES.map((color) => {
        // 同じ色を2つのレイヤーに選べるので、止めずに、どのレイヤーが使っているかを添える
        const label = messages.layerColor.swatch(
          messages.layerColor.names[color] ?? '',
          layers.filter((other) => other !== layer && layerColorIndex(other, colors) === color)
        )
        return (
          <button
            key={color}
            type="button"
            aria-pressed={current === color}
            aria-label={label}
            title={label}
            onClick={() => onPick(color)}
            className={cn(
              'size-5 shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ink/60',
              current === color && 'ring-2 ring-ink'
            )}
            // レイヤーへの割り当て(--color-layer-N)ではなく、色そのものを出す
            style={{ backgroundColor: `var(--layer-palette-${color})` }}
          />
        )
      })}
      <Button
        size="sm"
        variant="ghost"
        disabled={(colors[layer] ?? null) === null}
        onClick={() => onPick(null)}
        className="ml-auto"
      >
        {messages.layerColor.reset}
      </Button>
    </fieldset>
  )
}
