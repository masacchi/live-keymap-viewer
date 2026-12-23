/**
 * 画像にするために裏で描く図。コピーや書き出しのあいだだけ描く(App.tsx)。
 *
 * 画面の図を写さないのは、押下や動き(animation / transition)の途中の色になり得るため。
 * 表示しない要素の中では動きが始まらず、計算済みの値は落ち着いた色になる。
 * レイヤーの色の上書きが効くように、`.app-shell`の中に置く。
 */
import { type JSX, useMemo } from 'react'
import { stillLayers } from '../lib/keyboardImage'
import { KeyboardView, type KeyboardViewProps } from './KeyboardView'

export type ImageSheetProps = Pick<
  KeyboardViewProps,
  | 'geometry'
  | 'snapshot'
  | 'engine'
  | 'layers'
  | 'labelMode'
  | 'previewLayer'
  | 'layerNames'
  | 'highlightKeys'
  | 'heat'
> & { ref?: React.Ref<HTMLDivElement> }

export function ImageSheet({ ref, layers, ...view }: ImageSheetProps): JSX.Element {
  // 押しているキーと修飾キーは、図の内容ではないので写さない(レイヤーはそのまま)
  const still = useMemo(() => stillLayers(layers), [layers])
  return (
    <div ref={ref} className="hidden" aria-hidden>
      <KeyboardView {...view} layers={still} />
    </div>
  )
}
