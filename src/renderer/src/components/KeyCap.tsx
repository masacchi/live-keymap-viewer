/**
 * キー1個の描画。
 *
 * 見た目はreference/keymap-preview.htmlをもとにしている:
 * 記号キーは一段明るい面、透過は薄く、長押しでレイヤーが出るキーは下端に色帯、
 * 押されているレイヤーキーは「長押し中」と出す。
 *
 * 色の意味は1色に1つ: 色味(色相)はレイヤー、黄は押下、白い実線の枠はShiftで変わるキー、
 * 白い破線(回る)はアンロックで押すキー。styles.cssのトークンを参照。
 *
 * 押下が変わったキーだけ描き直すため、メモ化している(keyCapPropsEqual)。比べ方は1段しか見ない
 * ので、propsに描くたびに作る関数や、中にオブジェクトを持つオブジェクトを渡さない
 * (毎回違って見え、そのキーが毎回描き直しになる)。
 */
import { clsx } from 'clsx'
import { type JSX, memo } from 'react'
import type { KeyLabel } from '../keycodes/labels'
import type { PhysicalKey } from '../layout/geometry'
import {
  capTextWidth,
  KEY_GAP,
  KEY_SKIRT,
  KNOB_LABEL_OFFSET,
  placeKnobLabel
} from '../layout/knobLabel'
import { layerColor } from '../lib/theme'
import { joinWords, messages } from '../messages'

export interface KeyCapProps {
  physical: PhysicalKey
  label: KeyLabel
  /** ツールチップに出す生のキーコード。 */
  raw: number
  /** このキーを長押しすると出るレイヤー。無ければnull。 */
  holdLayer: number | null
  /** そのレイヤーの名前。無ければ番号で出す。 */
  holdLayerName?: string
  pressed: boolean
  /** 押されていて、かつ長押しレイヤーが有効になっているか。 */
  holding: boolean
  /** このキーを含むコンボが成立していれば、出るキーの名前。ふだんの文字の代わりに出す。 */
  combo?: string
  transparent: boolean
  /** アンロックのために押すべきキーか。 */
  unlockHint: boolean
  /** 縁取るか(プレビュー中の、そのレイヤーに入るキー)。色は--trigger。 */
  highlight?: boolean
  /** 光らせるか(キーを探すで選んだキーを打つのに押すキー)。 */
  flash?: boolean
  /**
   * ヒートマップの表示中の、このキーを押した回数と塗りの濃さ(0〜1)。表示していなければ無い。
   * 押していないキーは回数0・濃さ0。unusedは、割り当てがあるのに使っていないキー。
   */
  heat?: { count: number; level: number; unused?: boolean }
  /** Shiftが効いていて、かつこのキーはShiftで文字が変わるか(KeyboardViewが絞って渡す)。変わるキーは、そちらを主にして目立たせる。 */
  shifted?: boolean
  /**
   * ノブの押し込みキーなら、回したときの割り当て(「↺ 音量−」「↻ 音量+」)。
   * キーを円く描き、右回りを上、左回りを下に挟んで出す(layout/knobButtons.ts)。
   * 右回りが上なのは、音量なら「音量+」が上に来るように(上げる向きが上)
   * inwardは図の中央がどちらにあるか。キーの幅に収まらない文字はそちらへ伸ばす
   */
  knob?: { ccw: string; cw: string; inward: 'left' | 'right' }
  unit: number
  /** クリックで押す / 離す(モック)。そのキーの行と列を渡して呼ぶ。 */
  onKeyClick?: (row: number, col: number) => void
}

/** ヒートマップで、いちばんよく押すキーに混ぜる黄色の割合(%)。 */
const HEAT_MAX_PERCENT = 50

const BAND_HEIGHT = 17
/**
 * 色帯をキーの縁から内側へ寄せる幅(px)。外枠いっぱいに描くと帯がキーからはみ出しそうに
 * 見えるので、少し寄せてキーキャップの中のラベルに見せる
 */
const BAND_INSET = 2
/** 円いキーで文字を置ける幅の割合。四隅が無いぶん狭い。 */
const KNOB_TEXT_ROOM = 0.78
/** 色帯の文字の大きさ(px)。styles.cssの.band-textと揃える。 */
const BAND_FONT = 11

/**
 * 長押しの色帯の文字。行き先のレイヤーだけを書く(「L2記号」→「記号」→「L2」の順に、入るもの)。
 *
 * 「長押し→L2」まで書くと9pxでも1uにぎりぎりで、傾いた親指キーでは読めない。「長押しで」の部分は
 * ツールバーの一覧(L2 Space長押し)とツールチップで分かるので、帯は行き先だけにして字を大きくする。
 * 色でもどのレイヤーかは分かる。
 */
function bandText(layer: number, name: string | undefined, width: number): string {
  for (const text of name ? [joinWords(`L${layer}`, name), name] : []) {
    if (capTextWidth(text, BAND_FONT) <= width - 6) return text
  }
  return `L${layer}`
}

function mainFontSize(text: string): number {
  const length = [...text].length
  if (/[ぁ-んァ-ヶ一-龥]/.test(text)) return length <= 2 ? 14 : 11
  if (length === 1) return 20
  if (length <= 3) return 15
  if (length <= 5) return 12
  return 10
}

/** キーの幅から引く、文字の左右の余白(合計)。 */
const TEXT_PADDING = 8
/** 収まらないときに縮めてよい下限(px)。これより小さいと読めない。 */
const MIN_FONT = 8
/** 補足行の文字の大きさ(px)。styles.cssの.subと揃える。 */
const SUB_FONT = 9
/** 2行に割ったときの字の大きさの上限。2行ぶんの高さに収めるため。 */
const TWO_LINE_FONT = 12

/** 空白のうち、2つに割ったとき長い方が一番短くなる位置で割る。空白が無ければnull。 */
function splitInTwo(text: string): [string, string] | null {
  const words = text.split(' ').filter(Boolean)
  if (words.length < 2) return null
  let best: [string, string] | null = null
  for (let i = 1; i < words.length; i++) {
    const pair: [string, string] = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
    const longest = (p: [string, string]) => Math.max(capTextWidth(p[0], 1), capTextWidth(p[1], 1))
    if (best === null || longest(pair) < longest(best)) best = pair
  }
  return best
}

interface FittedText {
  lines: string[]
  fontSize: number
  /** 下限まで縮めても収まらなかったらfalse(呼び出し側で別の文言に替えるため)。 */
  fits: boolean
}

/**
 * 主文字をキーの幅に収める。1行で入らなければ空白で2行に割り、それでも入らなければ
 * 字を小さくする(カスタムキーの名前("Switch Output"など)がキーの外にはみ出さないように)。
 */
function fitMain(text: string, width: number, maxFont = Number.POSITIVE_INFINITY): FittedText {
  const room = width - TEXT_PADDING
  const preferred = Math.min(maxFont, mainFontSize(text))
  if (capTextWidth(text, preferred) <= room)
    return { lines: [text], fontSize: preferred, fits: true }

  const lines = splitInTwo(text) ?? [text]
  const widest = (size: number) => Math.max(...lines.map((line) => capTextWidth(line, size)))
  let fontSize = lines.length === 2 ? Math.min(preferred, TWO_LINE_FONT) : preferred
  while (fontSize > MIN_FONT && widest(fontSize) > room) fontSize--
  return { lines, fontSize, fits: widest(fontSize) <= room }
}

/**
 * コンボで出るキーの名前を収める。「Ctrl+Shift+Esc」は空白が無く、字を下限まで縮めても1uから
 * はみ出すので、収まらないときは「+」のうしろで2行に割る(長い方が一番短くなる位置で)。
 */
function fitComboOutput(text: string, width: number): FittedText {
  const oneLine = fitMain(text, width, 15)
  if (oneLine.fits) return oneLine
  const room = width - TEXT_PADDING
  const parts = text.split(/(?<=\+)(?=.)/)
  let lines: string[] | null = null
  let longest = Number.POSITIVE_INFINITY
  for (let i = 1; i < parts.length; i++) {
    const pair = [parts.slice(0, i).join(''), parts.slice(i).join('')]
    const length = Math.max(...pair.map((line) => capTextWidth(line, 1)))
    if (length < longest) {
      longest = length
      lines = pair
    }
  }
  if (!lines) return oneLine
  let fontSize = TWO_LINE_FONT
  while (fontSize > MIN_FONT && longest * fontSize > room) fontSize--
  return { lines, fontSize, fits: longest * fontSize <= room }
}

/** 補足行の文字の大きさ。幅に収まらなければ下限まで縮める。 */
function subFontSize(text: string, width: number): number {
  const room = width - TEXT_PADDING
  let size = SUB_FONT
  while (size > MIN_FONT - 1 && capTextWidth(text, size) > room) size--
  return size
}

/**
 * 長押し中のキーの補足。キーの名前も添えたいが、1uには「Space長押し中」が収まらないことがある。
 * 入らなければ「長押し中」だけにする。キーの名前はツールチップにある。
 */
function holdingSub(keyName: string, width: number): string {
  const full = messages.keyCap.holdingKey(keyName)
  return capTextWidth(full, SUB_FONT) <= width - TEXT_PADDING ? full : messages.keyCap.holding
}

/** 複数行の文字を、中心のyに揃えて縦に並べる。1行ならtspanを使わない。 */
function Lines({ lines, x, fontSize }: { lines: string[]; x: number; fontSize: number }) {
  if (lines.length === 1) return <>{lines[0]}</>
  const lineHeight = fontSize * 1.15
  return (
    <>
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 行の並びは変わらない
        <tspan key={i} x={x} dy={i === 0 ? (-lineHeight * (lines.length - 1)) / 2 : lineHeight}>
          {line}
        </tspan>
      ))}
    </>
  )
}

function KeyCapView({
  physical,
  label,
  raw,
  holdLayer,
  holdLayerName,
  pressed,
  holding,
  combo,
  transparent,
  unlockHint,
  highlight = false,
  flash = false,
  heat,
  shifted = false,
  knob,
  unit,
  onKeyClick
}: KeyCapProps): JSX.Element {
  // 描き直すときにしか作られないので、キーごとに作ってよい
  const onClick = onKeyClick ? () => onKeyClick(physical.row, physical.col) : undefined
  const x = (physical.x + KEY_GAP / 2) * unit
  const y = (physical.y + KEY_GAP / 2) * unit
  const width = (physical.width - KEY_GAP) * unit
  const height = (physical.height - KEY_GAP) * unit
  const cx = x + width / 2
  const cy = y + height / 2

  // Shift中は、Shiftで入る文字を主文字の位置に大きく出し、ふだんの文字を上に退かせる
  const swapShift = combo === undefined && shifted && Boolean(label.shift)
  // styles.cssのキーキャップのクラス(Tailwindではない)なので、tailwind-mergeは通さない。
  // 効く順番はここでの並びではなくstyles.cssの並び(基本 → 種類 → 状態)で決まる
  const className = clsx('key', {
    'key-sym': label.category === 'sym',
    'key-none': label.category === 'none' && label.main === '',
    'key-trns': transparent,
    'key-pressed': pressed,
    // レイヤーを出しているキーは、そのレイヤーの色で塗る。
    // 「いまどのキーのせいでこのレイヤーなのか」が一目で分かるように。
    'key-holding': holding,
    'key-combo': combo !== undefined,
    'key-unlock': unlockHint,
    'key-trigger': highlight,
    'key-flash': flash,
    'key-shifted': swapShift,
    'key-knob': knob !== undefined,
    'key-heat': heat !== undefined,
    'key-unused': heat?.unused === true,
    'key-clickable': onClick !== undefined
  })
  const mainText = swapShift ? (label.shift ?? '') : label.main
  const shiftText = swapShift ? label.main : label.shift

  // クリックできるとき(モック)だけボタンとして振る舞う。キーボードでもEnter / Spaceで押せる
  const interactive = onClick
    ? {
        role: 'button',
        tabIndex: 0,
        onClick,
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          onClick()
        }
      }
    : {}

  const holdColor = holdLayer !== null ? layerColor(holdLayer) : undefined

  const rotate =
    physical.rotationAngle !== 0
      ? `rotate(${physical.rotationAngle} ${physical.rotationX * unit} ${physical.rotationY * unit})`
      : undefined

  // 円いキー(ノブ)には下端の色帯が収まらないので出さない。長押しの行き先はツールチップにある
  const showBand = holdLayer !== null && !transparent && !knob
  // 文字を置ける幅。円いキーは四隅が無いぶん狭い
  const room = knob ? width * KNOB_TEXT_ROOM : width
  // 角の丸み。ノブは円にする(ふつうのキーと見分けが付くように)
  const radius = knob ? Math.min(width, height) / 2 : 7
  // ノブの割り当ての文字は、キーの幅に収まればキーの真上・真下に中央揃えで置く
  // (キーどうしの隙間のぶんまでは、はみ出してよい)。収まらなければ図の中央の側へ伸ばす。
  // 外側は隣のキーとぶつかりやすい(Cornixの右手のホイールの割り当ては、外側に伸ばすと隣のH・Nにかかる)。
  // 置き方は片手の図の範囲の計算と共用する(layout/knobLabel.ts)
  const knobLabel = (text: string): { x: number; style: React.CSSProperties } => {
    if (!knob) return { x: cx, style: {} }
    const placed = placeKnobLabel(text, x, width, knob.inward, unit)
    return { x: placed.x, style: placed.anchor === 'middle' ? {} : { textAnchor: placed.anchor } }
  }
  const hasSub = Boolean(label.sub) && !showBand
  const hasShift = Boolean(shiftText)

  // 色帯を除いた、文字を置ける範囲の真ん中
  const contentBottom = y + height - (showBand ? BAND_HEIGHT + BAND_INSET : 0)
  const contentCenter = (y + contentBottom) / 2
  // Shift側の文字は、キーキャップの印字と同じように主文字の「上」に置く
  // (左上に小さく出すと見落としやすい)
  const shiftY = y + 13
  const fitted = fitMain(mainText, room)
  // 2行に割ったときは、補足行を2行目の下まで下げる
  const extraLines = (fitted.lines.length - 1) * fitted.fontSize * 1.15
  const mainY = (hasShift ? contentCenter + 6 : contentCenter) - (hasSub ? 5 + extraLines / 2 : 0)
  const subY = mainY + 15 + extraLines / 2

  // 長押し中の表示。レイヤー名が収まらなければ番号に戻す(色でどのレイヤーかは分かる)
  const namedTitle = holdLayerName ? fitMain(holdLayerName, room, 13) : null
  const holdTitle =
    holdLayer === null ? null : namedTitle?.fits ? namedTitle : fitMain(`L${holdLayer}`, room, 13)

  // 主文字(2行になることもある)と補足にして出すもの。成立したコンボは、長押し中より優先する
  const replaced =
    combo !== undefined
      ? { title: fitComboOutput(combo, room), sub: messages.keyCap.combo }
      : holding && holdTitle
        ? { title: holdTitle, sub: holdingSub(label.main, room) }
        : null

  return (
    <g
      className={className}
      transform={rotate}
      style={
        {
          '--hold': holdColor,
          // 押下と同じ黄色を、最大でも5割まで混ぜる(押しているキーの塗りつぶしと見分けられるように。
          // 文字も読める濃さに留める)
          '--heat': heat ? `${Math.round(heat.level * HEAT_MAX_PERCENT)}%` : undefined
        } as React.CSSProperties
      }
      {...interactive}
    >
      {/* キーの厚み(下の縁)。押すと本体が沈んで隠れる */}
      <rect className="skirt" x={x} y={y + KEY_SKIRT} width={width} height={height} rx={radius} />

      {/*
       * 本体。押したときに沈めるのはこの中だけ。外側のgには回転(transform属性)があり、
       * CSSのtransformを掛けると属性ごと上書きされて親指キーの傾きが消えるため
       */}
      <g className="key-body">
        <rect className="cap" x={x} y={y} width={width} height={height} rx={radius} />

        {replaced ? (
          <>
            <text className="main" x={cx} y={cy - 9} fontSize={replaced.title.fontSize}>
              <Lines lines={replaced.title.lines} x={cx} fontSize={replaced.title.fontSize} />
            </text>
            {/* 2行のときは、2行目に重ならないように補足を下げる */}
            <text className="sub" x={cx} y={replaced.title.lines.length > 1 ? cy + 12 : cy + 8}>
              {replaced.sub}
            </text>
          </>
        ) : (
          <>
            {mainText !== '' && (
              <text className="main" x={cx} y={mainY} fontSize={fitted.fontSize}>
                <Lines lines={fitted.lines} x={cx} fontSize={fitted.fontSize} />
              </text>
            )}
            {hasShift && (
              <text className="shift" x={cx} y={shiftY}>
                {shiftText}
              </text>
            )}
            {hasSub && label.sub && (
              // .subのfont-sizeはCSSにあるので、属性ではなくstyleで上書きする(属性はCSSに負ける)
              <text
                className="sub"
                x={cx}
                y={subY}
                style={{ fontSize: subFontSize(label.sub, room) }}
              >
                {label.sub}
              </text>
            )}
            {showBand && (
              <>
                <rect
                  className="band"
                  x={x + BAND_INSET}
                  y={y + height - BAND_INSET - BAND_HEIGHT}
                  width={width - BAND_INSET * 2}
                  height={BAND_HEIGHT}
                  // キーの角(7)と同心になるよう、寄せたぶん丸みを小さくする
                  rx={7 - BAND_INSET}
                  fill={layerColor(holdLayer)}
                />
                <text className="band-text" x={cx} y={y + height - BAND_INSET - BAND_HEIGHT / 2}>
                  {bandText(holdLayer, holdLayerName, width - BAND_INSET * 2)}
                </text>
              </>
            )}
          </>
        )}
      </g>

      {knob && (
        // 回したときの割り当て。押しても沈まないよう本体の外に置く
        <>
          {/* 文字の揃え方はCSS(中央揃え)に勝たせるためstyleで渡す */}
          <text className="encoder-label" y={y - KNOB_LABEL_OFFSET} {...knobLabel(knob.cw)}>
            {knob.cw}
          </text>
          <text
            className="encoder-label"
            y={y + height + KEY_SKIRT + KNOB_LABEL_OFFSET}
            {...knobLabel(knob.ccw)}
          >
            {knob.ccw}
          </text>
        </>
      )}

      <title>{describe(raw, label, holdLayer, holdLayerName, heat?.count)}</title>
    </g>
  )
}

/** 値と関数はObject.isで比べる。オブジェクトは中の値を1段だけObject.isで比べる。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
  )
}

/**
 * KeyCapのpropsが、描き直さなくてよい同じものか(React.memoの比べ方)。
 * 値と関数はObject.isで、オブジェクトは中の値を1段だけObject.isで比べる。propの数が違えば違う。
 *
 * KeyboardViewは描くたびにlabelやheatを作り直すので、参照で比べると全キーが毎回描き直しになる。
 * propの名前を並べないのは、propを足したときに比べ忘れて、変わったのに描き直さないのを防ぐため
 * (足したpropは自動で比べられる)。
 */
export function keyCapPropsEqual(
  prev: Readonly<KeyCapProps>,
  next: Readonly<KeyCapProps>
): boolean {
  const keys = Object.keys(prev)
  if (keys.length !== Object.keys(next).length) return false
  return keys.every(
    (key) =>
      Object.hasOwn(next, key) &&
      sameValue((prev as Record<string, unknown>)[key], (next as Record<string, unknown>)[key])
  )
}

/** キー1個の描画。押下が変わったキーだけ描き直す(keyCapPropsEqual)。 */
export const KeyCap = memo(KeyCapView, keyCapPropsEqual)

function describe(
  raw: number,
  label: KeyLabel,
  holdLayer: number | null,
  holdLayerName: string | undefined,
  presses: number | undefined
): string {
  const parts = [label.main || messages.keyCap.none]
  if (presses !== undefined) parts.push(messages.keyCap.presses(presses))
  if (holdLayer !== null) parts.push(messages.keyCap.holdTo(holdLayer, holdLayerName))
  if (label.shift) parts.push(messages.keyCap.shift(label.shift))
  if (label.sub) parts.push(label.sub)
  if (label.description) parts.push(label.description)
  parts.push(`raw 0x${raw.toString(16).padStart(4, '0')}`)
  return parts.join(' / ')
}
