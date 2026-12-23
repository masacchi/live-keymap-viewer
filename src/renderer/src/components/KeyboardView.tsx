/** キーボード全体のSVG。物理配置は定義のKLEから来るので固定データは持たない。 */
import { type JSX, useEffect, useMemo } from 'react'
import type { LayerEngine, LayerSnapshot } from '../engine/layerState'
import type { KeyboardSnapshot } from '../hid/vial'
import { decodeKeycode, MOD_SHIFT } from '../keycodes/decode'
import {
  type LabelContext,
  type LabelMode,
  labelForKeycode,
  outputNameFor
} from '../keycodes/labels'
import { holdLayerOf } from '../keycodes/tapDance'
import { layoutEncoderStrip, viewBoxFor } from '../layout/encoderStrip'
import { type KeyboardGeometry, keyId, shownKeys } from '../layout/geometry'
import { knobButtonsFor } from '../layout/knobButtons'
import { findHandSplit, type HandSide, type KnobLabelSpan, planHandView } from '../layout/oneHand'
import { layerColor } from '../lib/theme'
import { joinWords, messages } from '../messages'
import { KeyCap } from './KeyCap'

export interface KeyboardViewProps {
  geometry: KeyboardGeometry
  snapshot: KeyboardSnapshot
  engine: LayerEngine
  layers: LayerSnapshot
  labelMode: LabelMode
  /** アンロックのために押すべきキー。ロック中だけ渡す。 */
  unlockKeys?: Array<{ row: number; col: number }>
  unit?: number
  /**
   * キーをクリックしたとき。モックでキーを押す/離すのに使う(実機では渡さない)。
   * 全キーにそのまま渡す。描くたびに作り直す関数を渡すと、KeyCapのメモ化が効かない。
   */
  onKeyClick?: (row: number, col: number) => void
  /**
   * 実際の状態とは別に、このレイヤーを図に出す(プレビュー)。透過のキーは既定レイヤーの
   * 値をたどる。押しているキーの表示は実際の状態のまま。
   */
  previewLayer?: number | null
  /** レイヤーの名前(番号順、''は名前なし)。長押しの色帯などに使う。 */
  layerNames?: readonly string[]
  /**
   * 縁取るキー。プレビュー中に、そのレイヤーに入るキー(Spaceなど)を示すのに使う。
   * 色は図に出しているレイヤーの色。
   */
  highlightKeys?: ReadonlyArray<{ row: number; col: number }>
  /** 光らせるキー。キーを探すで選んだキーを打つのに押すキー(Shiftも含む)。 */
  flashKeys?: ReadonlyArray<{ row: number; col: number }>
  /**
   * ヒートマップを重ねるときの、キー(`row,col`)ごとの押した回数と塗りの濃さ、使っていないキー
   * (lib/heatmap.ts)。渡さなければ重ねない。
   */
  heat?: {
    counts: Readonly<Record<string, number>>
    levels: ReadonlyMap<string, number>
    unused?: ReadonlySet<string>
  }
  /**
   * 片手だけを描くとき、その側。両手ならnull(既定)。左右に分かれていないキーボードでは無視して両手で描く。
   * 出す側のキーを元の位置のまま描き、viewBoxを切り詰める(layout/oneHand.ts)。
   */
  hand?: HandSide | null
  /**
   * 図の幅のうち、出している側の割合(両手なら1)が決まった・変わったとき。オーバーレイのウィンドウの幅を
   * 合わせるのに使う(App)。ノブの文字は全レイヤーで数えるので、レイヤーを変えても変わらない。
   */
  onWidthRatio?: (ratio: number) => void
  /** 成立したコンボの結果を、構成キーの中に出すか。 */
  showCombos?: boolean
}

/** ノブの割り当て文字の大きさ(px)。styles.cssの.encoder-labelと揃える。 */
const ENCODER_FONT = 13

export function KeyboardView({
  geometry,
  snapshot,
  engine,
  layers,
  labelMode,
  unlockKeys = [],
  unit = 58,
  onKeyClick,
  previewLayer = null,
  layerNames = [],
  highlightKeys = [],
  flashKeys = [],
  heat,
  hand = null,
  onWidthRatio,
  showCombos = true
}: KeyboardViewProps): JSX.Element {
  // Shiftを押しているあいだは、Shiftで入る文字の方を目立たせる
  const shifted = (layers.mods & MOD_SHIFT) !== 0

  // 図に出すレイヤーの解決に使う状態。プレビュー中は、そのレイヤーと既定レイヤーだけが有効な体にする
  const view = useMemo<LayerSnapshot>(() => {
    if (previewLayer === null) return layers
    const active = [...new Set([layers.defaultLayer, previewLayer])].sort((a, b) => a - b)
    return { ...layers, displayLayer: previewLayer, activeLayers: active }
  }, [layers, previewLayer])

  const labelContext = useMemo<LabelContext>(
    () => ({
      customKeycodes: snapshot.definition.customKeycodes,
      tapDance: snapshot.tapDance,
      // キーの説明(ツールチップ)に、マクロの中身とそのキーを使うコンボを出す
      macros: snapshot.macros,
      combos: snapshot.combos
    }),
    [snapshot]
  )

  const keys = useMemo(() => shownKeys(geometry, snapshot), [geometry, snapshot])

  // ノブの割り当ては"↑"だけだと何の↑か分からないので、短いものには補足を足す
  const labelOf = useMemo(
    () =>
      (raw: number): string => {
        const label = labelForKeycode(decodeKeycode(raw), labelMode, labelContext)
        if (label.sub && [...label.main].length <= 2) return joinWords(label.main, label.sub)
        return label.main
      },
    [labelMode, labelContext]
  )

  // 物理キー(`row,col`)ごとの、成立したコンボで出るキーの名前。KeyCapには文字列で渡す
  // (ShownComboは配列を持つので、そのまま渡すとメモ化が効かない)
  const comboNames = useMemo(() => {
    const names = new Map<string, string>()
    if (!showCombos) return names
    const outputName = outputNameFor(labelMode, labelContext)
    for (const combo of layers.combos) {
      const name = outputName(combo.output)
      for (const id of combo.keys) names.set(id, name)
    }
    return names
  }, [showCombos, layers.combos, labelMode, labelContext])

  const unlockSet = useMemo(() => new Set(unlockKeys.map((k) => keyId(k.row, k.col))), [unlockKeys])
  const flashSet = useMemo(() => new Set(flashKeys.map((k) => keyId(k.row, k.col))), [flashKeys])
  const highlightSet = useMemo(
    () => new Set(highlightKeys.map((k) => keyId(k.row, k.col))),
    [highlightKeys]
  )

  // 左右の境目は、レイアウトの選択に関係なく全キーで求める(選択を変えるたびに分かれ方が変わらないように)
  const split = useMemo(() => findHandSplit(geometry.keys), [geometry.keys])

  /**
   * ノブの割り当て(図に出しているレイヤーの)。押し込みキーが分かるノブはそのキーに付けて、
   * キーを円く描き、上下に挟んで出す。分からないものは図の下にまとめる(同じ上下の形で)。
   * spansは片手の図の範囲に、全レイヤーの文字のはみ出しを入れるのに使う
   */
  const knobs = useMemo(() => {
    const buttons = knobButtonsFor(snapshot.definition)
    const onKeys = new Map<string, { ccw: string; cw: string; inward: 'left' | 'right' }>()
    const spans: KnobLabelSpan[] = []
    const centerX = (geometry.keyBounds.minX + geometry.keyBounds.maxX) / 2
    const rest: Array<{ index: number; ccw: string; cw: string }> = []
    const labelsAt = (layer: number, index: number) => {
      const assigned = snapshot.encoders[layer]?.[index]
      return {
        ccw: assigned?.[0] !== undefined ? `↺ ${labelOf(assigned[0])}` : '',
        cw: assigned?.[1] !== undefined ? `↻ ${labelOf(assigned[1])}` : ''
      }
    }
    for (const knob of geometry.encoders
      .filter((encoder) => encoder.direction === 0)
      .sort((a, b) => a.index - b.index)) {
      const labels = labelsAt(view.displayLayer, knob.index)
      const button = buttons.find((b) => b.index === knob.index)
      const id = button && keyId(button.row, button.col)
      // 押し込みキーが図に出ていなければ(レイアウトの選択で隠れているなど)、下にまとめる
      const key = id ? keys.find((k) => keyId(k.row, k.col) === id) : undefined
      if (id && key) {
        // 図の中央がキーのどちら側か。キーの幅に収まらない割り当ての文字は、そちらへ伸ばす。
        // 基準は片手のときもキーボード全体の中央(出している側の中央にすると、右手の右のノブは
        // 外側へ伸びて隣のH・Nにかかる)。押し込みキーが隠れている側にあれば、planHandViewが
        // 描くキーにも範囲にも入れないので、ここでは分けない
        const inward = key.x + key.width / 2 > centerX ? 'left' : 'right'
        onKeys.set(id, { ...labels, inward })
        spans.push({
          key,
          inward,
          labels: Array.from({ length: snapshot.layers }, (_, layer) => labelsAt(layer, knob.index))
        })
      } else rest.push({ index: knob.index, ...labels })
    }
    return { onKeys, spans, rest }
  }, [
    snapshot.definition,
    snapshot.encoders,
    snapshot.layers,
    keys,
    geometry.encoders,
    geometry.keyBounds,
    view.displayLayer,
    labelOf
  ])

  const handView = useMemo(
    () =>
      planHandView({
        keys,
        keyBounds: geometry.keyBounds,
        split,
        side: hand,
        knobLabels: knobs.spans,
        unit
      }),
    [keys, geometry.keyBounds, split, hand, knobs.spans, unit]
  )
  // 帯の中央は、出している側の範囲の中央(両手ならkeyBoundsなので今と同じ)
  const strip = useMemo(
    () =>
      layoutEncoderStrip({
        items: knobs.rest,
        keyBounds: handView.bounds,
        unit,
        fontSize: ENCODER_FONT
      }),
    [knobs.rest, handView.bounds, unit]
  )
  useEffect(() => {
    onWidthRatio?.(handView.widthRatio)
  }, [onWidthRatio, handView.widthRatio])

  const viewBox = viewBoxFor(handView.bounds, strip, unit)

  return (
    <svg
      viewBox={viewBox}
      className="w-full h-full"
      role="img"
      style={{ '--trigger': layerColor(view.displayLayer) } as React.CSSProperties}
      aria-label={messages.keyboardView.label(view.displayLayer, layerNames[view.displayLayer])}
    >
      {/* 回転はmatrixに出ないので押下表示はできない。割り当てだけ出す */}
      {strip?.items.map((item) => (
        <g key={`enc-${item.index}`} className="encoder-item">
          <text className="encoder-label" x={item.x} y={strip.cwY}>
            {item.cw}
          </text>
          <circle className="encoder" cx={item.x} cy={strip.y} r={strip.dotRadius} />
          <text className="encoder-label" x={item.x} y={strip.ccwY}>
            {item.ccw}
          </text>
        </g>
      ))}

      {handView.keys.map((physical) => {
        const id = keyId(physical.row, physical.col)
        const resolved = engine.resolveKey(physical.row, physical.col, view)
        const held = layers.held.get(id)
        // 押しているキーは、押した瞬間に確定したキーコードで描く(QMKと同じく、離すまで変わらない)。
        // 表示中のレイヤーで引き直すと、TDでL4に入ったときL4のその位置(TDではない)を引いてしまい、
        // 長押しレイヤーが分からなくなる(「Lnull長押し中」と出てしまう)
        const keycode = held?.keycode ?? resolved.effective
        const label = labelForKeycode(keycode, labelMode, labelContext)
        const holdLayer = held ? held.holdLayer : holdLayerOf(keycode, snapshot.tapDance)

        return (
          <KeyCap
            key={id}
            physical={physical}
            label={label}
            raw={keycode.raw}
            holdLayer={holdLayer}
            holdLayerName={holdLayer !== null ? layerNames[holdLayer] : undefined}
            pressed={held !== undefined}
            holding={held?.holdActive === true}
            combo={comboNames.get(id)}
            // 押しているキーは押した瞬間の値を出しているので、透過をたどった体(薄い表示)にしない
            transparent={held ? false : resolved.transparent}
            unlockHint={unlockSet.has(id)}
            highlight={highlightSet.has(id)}
            flash={flashSet.has(id)}
            heat={
              heat && {
                count: heat.counts[id] ?? 0,
                level: heat.levels.get(id) ?? 0,
                unused: heat.unused?.has(id) ?? false
              }
            }
            shifted={shifted && Boolean(label.shift)}
            knob={knobs.onKeys.get(id)}
            unit={unit}
            onKeyClick={onKeyClick}
          />
        )
      })}
    </svg>
  )
}
