/**
 * レイヤー名だけの表示(オーバーレイ)。番号と名前を、そのレイヤーの色で短く出す。
 *
 * 消すのはCSSのアニメーション(styles.cssの.layer-badge)で、タイマーも状態も持たない。
 * レイヤーごとに`key`を変えて要素を作り直すので、入るたびに動きが最初から始まる。
 * クリックは下に抜けるままにする(data-interactiveを付けない)。
 * フックを使わない(テストが関数として呼んで、keyを確かめる)。
 */
import type { JSX } from 'react'
import { layerColor } from '../lib/theme'

export interface LayerBadgeProps {
  layer: number
  /** そのレイヤーの名前。無ければ番号だけ。 */
  name?: string
}

export function LayerBadge({ layer, name }: LayerBadgeProps): JSX.Element | null {
  // L0では何も出さない。戻ったら、出している途中でもすぐ消える
  if (layer === 0) return null
  return (
    <div
      key={layer}
      className="layer-badge absolute left-2 top-14 whitespace-nowrap rounded-xl px-4 py-2 font-bold text-ink-inverse"
      style={{ backgroundColor: layerColor(layer) }}
    >
      L{layer}
      {name && <span className="ml-3">{name}</span>}
    </div>
  )
}
