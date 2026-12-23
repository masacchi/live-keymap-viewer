# キーを探す(設計)

ROADMAP §3の「キーを探す」。テストは実装を始めるまで`docs/design/tests/`にある(始めるときに`tests/`へ移す)。実装が済んだら、§2の理由をARCHITECTURE.md §6へ移し、この文書は消す(ROADMAP §1)。

## 1. 目的

「記号の出し方」を、キーマップにあるものすべてに広げる。F5・PrtSc・音量・マウス・マクロ(`M0`)・
カスタムキー(`BT0`)・レイヤーの切り替えを、名前で探して、どのレイヤーのどのキーで打つかを図で示す。
打ち方の求め方(`engine/symbolRoutes.ts`)と、選んだあとの見せ方(そのレイヤーをプレビューし、押すキーを
黄色い枠で光らせ、縁の上に打ち方を出す)は、いまの記号のものをそのまま使う。

## 2. 決めたことと理由

### 2.1 何を1件にするか

- **1つの働き(キーコード)を1件にする。** 同じキーコードが何か所にあっても1件にまとめ、置き場所を経路として並べる
  (「Ctrlはどこ?」に対して、Ctrlが2つあれば2つの経路を出す)。鍵は`kc:<生のキーコード>`。
- **記号はいまのカードのまま、先頭の群にする。** `findSymbolRoutes`の結果を、`SYMBOLS`の順にそのまま1件ずつにする
  (出せない記号も「出せません」として残す)。記号を出すキー(ラベルのmainが`SYMBOLS`にあるもの)は、ほかの群には入れない。
  同じものが2か所に出ると、どちらを見ればよいか迷う。
- **タップと長押しを兼ねるキーは、2つの働きに分ける。**
  - タップ側: LT・MTは中のキー、Tap Danceは`onTap`。いまの記号と同じく`tap`を立て、手数は0.5。
  - 長押し側: LTは`MO(n)`として、Tap Danceは`onHold`のキーコードとして入れる。`hold`を立て、手数は0.5。
    LTを`MO(n)`に読み替えるのは、押している間だけ入るという働きが同じで、同じレイヤーへの行き方が1件にまとまるため。
  - MTの長押し側(モディファイア)は入れない。Ctrl・Shiftは単独のキーとしてたいていベースにあり、
    モディファイアの組み合わせを1つのキーに戻す規則を足すほどの値打ちが無い。
  - 読めていないTap Danceは、そのまま`TD3`の1件にする(打ち方は示せる。名前が分からないだけ)。
- **ノブの割り当ても入れる。** Cornixの音量はノブにしか無く、「音量」で探して何も出ないと困る。
  経路は押し込みキーの位置にし、`knob: { index, direction }`を付ける(向きは`encoders[layer][index]`の添字。
  0が左回し、1が右回しで、図の↺ / ↻と同じ)。光らせるのは押し込みキーで、図ではそこがノブとして円く描かれている。
  押し込みキーの分からないノブ(`knobButtonsFor`が空)の割り当ては入れない。位置が無く、光らせられないため。
- **キーマップに無いものは出さない**(PrtScが無ければ一覧にも無い)。打てないものを並べても、選んで何も起きない。
- **コンボ(同時押し)は探さない。** 経路の形(レイヤー → Shift → 1つのキー)に乗らない。
  絞り込みにもコンボの説明を使わない(`labelForKeycode`は構成キーの説明にコンボを足すので、Escで探すとSまで当たる)。

### 2.2 経路(`SymbolRoute`を広げる)

- 新しい型は作らず、`SymbolRoute`に省略できる`hold?: boolean`と`knob?: KnobTurn`を足す。省略できるので、
  記号の経路・既存のテスト・`usePreview`・`keysToPress`はそのまま動く(ノブも長押しも、光らせるのは`row`・`col`の1つ)。
- 手数はいまの数え方のまま: レイヤーに入るで1、タップ・長押しで0.5。ノブを回すのはキーを押すのと同じ0。
- **上のレイヤーの同じ位置に、ベースと同じキーコードがあれば経路にしない。** Cornixは消音・中クリック・ノブの割り当てを
  全レイヤーに置いているので、省かないと「または BS長押し + 消音」のような意味の無い打ち方が並ぶ。
  記号(`findSymbolRoutes`)には足さない(記号の結果を変えない)。
- 並べ方はいまの比べ方(手数 → レイヤー → 行 → 列)に、同じならキーをノブより先、を足す。

### 2.3 群と並べ方

群は`FINDER_GROUPS`の順に並べる: 記号 / ファンクションキー / カーソル移動 / 特殊キー / メディア・音量 / マウス /
モディファイア / レイヤーの切り替え / マクロ / カスタムキー / 英数字 / その他。記号を先頭に置くのは、いまの使い方を崩さないため。
英数字を後ろに置くのは、たいていベースにあって探すことが少ないため(Cornixの数字はL1にあるので、入れてはおく)。

群の決め方(上から順に当てはめる):

- `macro` → マクロ、`user` → カスタムキー、`layer`・`layerMod` → レイヤーの切り替え、`mods`・`oneShotMod` → モディファイア
- `basic`: ラベルの種類が`alpha`・`num` → 英数字、`fn` → ファンクションキー、`mod` → モディファイア。
  名前が`KC_(HOME|END|PGUP|PGDOWN|LEFT|RIGHT|UP|DOWN)` → カーソル移動、`0xCD`〜`0xDF` → マウス、
  `0xA5`〜`0xBE` → メディア・音量、それより小さいもの → 特殊キー(Tab・Esc・PrtSc・かな・JISの半/全など)、ほか → その他
- それ以外(読めていないTap Dance、名前の無いキーコード) → その他

群の中は生のキーコードの順(F1 → F12、A → Z、M0 → M1)。レイヤーの切り替えだけは行き先のレイヤーの順、同じなら生のキーコードの順。

### 2.4 名前(`FinderEntry.name`)

カードの読み上げ・ツールチップと、選んだあとの縁のラベル(「F5 は …」)に使う1つの文字列。

- 記号: その文字。`mods`(Shiftで記号にならないもの): `Ctrl+C`のように補足 + `+` + main
- レイヤーの切り替え: mainを`L<n>`にする(図のキーの`MO2`ではなく、ツールバーの一覧と同じ呼び方)。名前は`L2(押している間)`
- ほか: 補足があれば`main(補足)`(`消音(ミュート)`、`←(マウス移動)`、`左(クリック)`)、無ければmain(`F5`、`BT0`、`M0`)

### 2.5 絞り込み

- 当てる文字(`searchText`)は、**JISとUSの両方の**ラベルのmain・補足・説明(マクロの中身、カスタムキーのtitle)。
  いまの表記がJISでも「vol」で`音量+`が出る。Shift側の文字は入れない(「@」でUSのShift+2の`2`まで出てしまう)。
  QMKの名前(`KC_PSCREEN`)も入れない(「bt」で`KC_BTN1`まで当たり、絞れなくなる)。
- レイヤーの切り替えは、`L<n>`に加えて、付けた名前(`layerNames[n]`)でも当てる。名前は設定にあり、一覧を作り直さずに済むよう、
  絞り込みのときに渡す。
- 正規化はNFKCと小文字(全角の「Ｆ５」でも当たる)。空白で区切った語は、すべてを含むものだけ残す。
- 並べ方: いまの表記のmainが打った文字(正規化し、空白を1つに詰めたもの)と同じもの → mainがそれで始まるもの → ほか。同じ段の中は一覧の順のまま
  (「f1」でF1が先、次にF10〜F12)。空なら全部を一覧の順で返す。

### 2.6 画面

- **入口はツールバーの1つのボタンのまま。** 名前を「キーを探す」に、印を`@`から虫めがね(`SearchIcon`。SVGで書く)に替える。
  文字はいまと同じく`max-xl:hidden`(ツールバーは常に1行)。
- **中身**: 上に入力欄(`type="search"`)と短い説明、下に一覧。入力が空なら群ごとに見出しを付けて並べ(中身の無い群は見出しも出さない)、
  打ったら見出しの無い1つの並びにする(当たる順が群をまたぐため)。当たるものが無ければ、そう書く。
- **カード**は記号のカードと同じ形: 左にキーの形で名前、右に押すキーの組み合わせ(`RouteChips`)、2番目の打ち方を「または」で小さく。
  記号のカードはいまの見た目と属性をそのまま残す。ほかのカードは、左のキーにmainと補足を出し(長い名前でも収まるよう幅を伸ばす)、
  説明(マクロの中身・カスタムキーのtitle)があれば組み合わせの下に1行で添える(はみ出すぶんは切り、全文はツールチップ)。
- **レイヤーの切り替えのカードだけ、左のキーを行き先のレイヤーの色で塗る。** 色相はレイヤーだけに使う決まりに沿う(レイヤーそのものなので)。
  ほかのカードはレイヤーの色を使わない(組み合わせのチップのレイヤーの色はいまのまま)。
- **選んだあとはいまと同じ。** `preview.pickSymbol(entry.name, route)`を呼び、ポップオーバーを閉じる。`SymbolLookup.symbol`には
  名前が入る(フィールドの名前は変えない。変えるとプレビューの規則とテストに手が入るだけで、動きは変わらない)。
  ノブの経路ではノブの押し込みキーが、長押しの経路ではそのキーが光る。縁のラベルは「音量+ は [ノブを右に回す]」。

### 2.7 入力欄にフォーカスがあるあいだ

- **実機で打った文字も、ふだんどおり押下として扱う。** 図は押したキーを光らせ、「キーを押したらプレビューを戻す」決まりも変えない。
  選ぶまではプレビューを出していないので、失うものが無い。選んだらポップオーバーを閉じて入力欄も消えるので、
  案内が出ているあいだに打った文字は、ふだんの押下として案内を戻す(いまの記号と同じ)。
  入力欄は名前で探すためのもので、記号を打って探すためのものではない(打てるなら場所は分かっている)。
- 開いたら入力欄にフォーカスを移す(`useEffect`で`ref.focus()`。`autoFocus`属性はBiomeの`a11y/noAutofocus`に掛かる)。
- **Enterで先頭の結果を選ぶ**(打ち方のあるものの1番目の経路)。かな漢字の変換を決めるEnter(`isComposing`)では選ばない。
- **Escはポップオーバーを閉じる**(いまのまま)。ただし変換中のEsc(`isComposing`)では閉じない・プレビューも戻さない
  (`Popover`と`usePreview`のkeydownで`event.isComposing`なら何もしない)。「音量」を探すには変換を使うので、
  変換を取り消したつもりで一覧ごと閉じると困る。

### 2.8 速さ

一覧(`buildKeyFinder`)は`useKeymapGuide`の中で、キーマップ・表記・行き方が変わったときだけ作る(10レイヤー×56キー+ノブで数百回の
ラベル引き。押下とは関係しない)。絞り込みはポップオーバーを開いているあいだだけ、打つたびに百件ほどの文字列を比べるだけ。
押下を読む流れと図の描画には触らないので、測る値打ちは無い。

### 2.9 作らないもの

コンボで出るキー、MTの長押し側、押し込みキーの分からないノブ、別名の表(「print」でPrtSc)、PDFの「記号の出し方」のページを広げること
(PDFは記号の表のまま。`guide.symbolRoutes`も残す)。

## 3. 触るファイル

| ファイル | 変更 |
|---|---|
| `engine/keyFinder.ts`(新) | `FinderGroup` / `FINDER_GROUPS` / `FinderEntry` / `KeyFinderInput` / `buildKeyFinder` / `filterFinderEntries` |
| `engine/symbolRoutes.ts` | `KnobTurn`、`SymbolRoute`の`hold?`・`knob?`。`routeSteps`のキーの一歩を、ノブ → 長押し → タップ → そのままの順に決める。`messages.symbols`を`messages.finder`へ |
| `hooks/useKeymapGuide.ts` | `finderEntries`を足す(`knobButtonsFor(snapshot.definition)`と`snapshot.encoders`を渡す)。`symbolRoutes`は残す(PDF) |
| `components/SymbolFinder.tsx` → `components/KeyFinder.tsx` | 名前を変える。`RouteChips`はそのまま。`SymbolFinder`を消し、`FinderList`と`KeyFinder`を置く。冒頭のコメント(「キーボードで記号を打って探す形にはしない」)を2.7の理由に書き直す |
| `components/Toolbar.tsx` | 引数`symbols`を`finder`に。印を`SearchIcon`、文字を`messages.toolbar.finder`に。冒頭の図の`[@ 記号の出し方]`も |
| `components/ui/icons.tsx` | `SearchIcon`(`SlidersIcon`と同じ書き方) |
| `components/ui/Popover.tsx`、`hooks/usePreview.ts` | keydownで`event.isComposing`なら何もしない。`usePreview`のコメントの「記号の案内」を「キーの案内」に |
| `components/PrintSheet.tsx` | `RouteChips`のimport元を`./KeyFinder`に |
| `App.tsx` | `KeyFinder`に`guide.finderEntries`・`guide.stepsOf`・`layerNames={names}`を渡す。冒頭のコメント |
| `messages.ts` | §5 |
| `tests/panels.test.tsx` | `describe('SymbolFinder')`と、そこでだけ使う`SymbolFinder`・`routeSteps`のimportを消す(`tests/keyFinderView.test.tsx`へ移した) |

## 4. 型と関数

```ts
// engine/symbolRoutes.ts
export interface KnobTurn {
  /** エンコーダーの番号(KnobButton.index)。 */
  index: number
  /** 0: 左回し(↺)、1: 右回し(↻)。encoders[layer][index][direction]の添字。 */
  direction: 0 | 1
}
export interface SymbolRoute {
  layer: number; row: number; col: number; shift: boolean; tap: boolean; cost: number
  /** タップと長押しを兼ねるキーの長押し側か(「Space長押し」と言う)。 */
  hold?: boolean
  /** ノブを回す打ち方か。row・colはノブの押し込みキーの位置。 */
  knob?: KnobTurn
}
export function routeSteps(route: SymbolRoute, keyName: string, how: string | null): RouteStep[] // 形は変えない

// engine/keyFinder.ts
export type FinderGroup =
  | 'symbol' | 'fn' | 'nav' | 'special' | 'media' | 'mouse'
  | 'mod' | 'layer' | 'macro' | 'custom' | 'alnum' | 'other'
/** 一覧に並べる群の順。 */
export const FINDER_GROUPS: readonly FinderGroup[]
export interface FinderEntry {
  /** 一覧の中で一意。記号は`sym:<文字>`、ほかは`kc:<生のキーコード(10進)>`。Reactのkeyにも使う。 */
  id: string
  group: FinderGroup
  /** 読み上げ・ツールチップ・縁のラベルに使う名前(§2.4)。 */
  name: string
  /** いまの表記のラベル。記号は{ main: 文字, category: 'sym' }、レイヤーの切り替えはmainが`L<n>`。 */
  label: KeyLabel
  /** レイヤーの切り替えだけ: 行き先のレイヤー。 */
  targetLayer?: number
  /** 絞り込みに当てる文字(§2.5)。NFKCで正規化して小文字にし、改行でつないだもの。 */
  searchText: string
  /** 打ち方(手数の少ない順)。記号以外は1つ以上ある。 */
  routes: SymbolRoute[]
}
export interface KeyFinderInput {
  /** [layer][row][col]の生キーコード。 */
  keymap: number[][][]
  /** [layer][encoder][direction]の生キーコード(KeyboardSnapshot.encoders)。 */
  encoders: number[][][]
  /** 押し込みキーの分かるノブ(layout/knobButtons.ts)。 */
  knobButtons: readonly KnobButton[]
  /** 表示の表記。絞り込みには両方の表記を使う。 */
  labelMode: LabelMode
  /** 名前を引く材料(useKeymapGuideのlabelContext)。コンボはこの中で外す。 */
  labelContext: LabelContext
  /** そのレイヤーに入れるか(findSymbolRoutesと同じ)。 */
  reachable: (layer: number) => boolean
}
export function buildKeyFinder(input: KeyFinderInput): FinderEntry[]
export function filterFinderEntries(
  entries: readonly FinderEntry[], query: string, layerNames?: readonly string[]
): FinderEntry[]

// hooks/useKeymapGuide.ts(KeymapGuideに足す)
/** キーを探すの一覧。キーマップ・表記・行き方が変わったときだけ作り直す。 */
finderEntries: readonly FinderEntry[]

// components/KeyFinder.tsx
export interface FinderListProps {
  /** 絞り込んだあとのもの(FinderListは絞り込まない)。 */
  entries: readonly FinderEntry[]
  /** 打った文字。空なら群ごとに見出しを付け、あれば1列にし、0件ならそう書く。 */
  query: string
  stepsOf: (route: SymbolRoute) => RouteStep[]
  onPick: (name: string, route: SymbolRoute) => void
}
export function FinderList(props: FinderListProps): JSX.Element
export interface KeyFinderProps {
  entries: readonly FinderEntry[]
  stepsOf: (route: SymbolRoute) => RouteStep[]
  /** レイヤー名(絞り込みに使う)。 */
  layerNames?: readonly string[]
  onPick: (name: string, route: SymbolRoute) => void
}
export function KeyFinder(props: KeyFinderProps): JSX.Element // 入力欄 + filterFinderEntries + FinderList
```

`buildKeyFinder`の流れ(分かりにくいところだけ):

```
ctx = { ...labelContext, combos: undefined }
symbols = findSymbolRoutes({ keymap, labelOf: kc => labelForKeycode(kc, labelMode, ctx), reachable }) → SYMBOLSの順に1件ずつ
for layer in keymap(0か、reachable(layer)のもの):
  for 各キー(KC_NO・KC_TRNSは飛ばす):
    if layer > 0 かつ keymap[0]の同じ位置が同じ値 → 飛ばす
    LT  → add(inner, tap) と add(MO(n), hold)
    MT  → add(inner, tap)
    TD  → labelContext.tapDance[index]が読めていれば add(onTap, tap)・add(onHold, hold)(0は飛ばす)。
          読めていなければ add(TD自身)
    ほか → add(そのまま)
  for 各knobButton、direction 0と1: 値がKC_NO・KC_TRNS・undefinedなら飛ばす。L0と同じなら飛ばす。add(そのまま, knob)
add(face, route): ラベルのmainがSYMBOLSにあれば何もしない。kc:<face.raw>の件に経路を足す(無ければ作る)
最後に各件の経路を並べ、記号以外を群 → 群の中の順(§2.3)に並べて、記号の後ろにつなぐ
```

## 5. 文言(`messages.ts`)

- `toolbar.symbols`を消し、`toolbar.finder: 'キーを探す'`を足す
- `symbols`を`finder`に名前を変え、次の形にする(`unavailable` / `alternative` / `or` / `tap`はいまの値のまま)

```ts
finder: {
  lead: '選ぶと、そのキーの打ち方を図で示します。キーを押すかEscで戻ります',
  searchLabel: 'キーを名前で絞り込む',
  placeholder: 'F5・音量・マクロの中身などで絞り込み',
  noMatch: (query: string) => `「${query}」に当たるキーは、このキーマップにありません`,
  groups: {
    symbol: '記号', fn: 'ファンクションキー', nav: 'カーソル移動', special: '特殊キー',
    media: 'メディア・音量', mouse: 'マウス', mod: 'モディファイア', layer: 'レイヤーの切り替え',
    macro: 'マクロ', custom: 'カスタムキー', alnum: '英数字', other: 'その他'
  },
  unavailable, alternative, or, tap,
  hold: (key: string) => joinWords(key, '長押し'),
  turn: (direction: 0 | 1) => (direction === 1 ? 'ノブを右に回す' : 'ノブを左に回す')
}
```

`PreviewNotice`の`hint`のコメント「(記号の出し方)」も「(キーを探す)」に直す。

## 6. テスト

項目は各ファイルの`it`の見出しのとおり(ここには重ねない)。

- `tests/keyFinder.test.ts`: `buildKeyFinder` / `filterFinderEntries` / `routeSteps`の長押し・ノブ。モックのCornixと、
  L0のQをM0・WをCtrl+Cにしたもの(Cornixにはマクロもモディファイア付きのキーも無い)で、F5・音量・消音・クリック・BT0・L1〜L4を確かめる
- `tests/keyFinderView.test.tsx`: `FinderList` / `KeyFinder` / ツールバーの入口。記号のカードの項目はいまの`SymbolFinder`のテストを移したもの
  (属性の中身は同じ。「出せない記号」だけ、`disabled`と`aria-label`の並びに頼らない形にした)

## 7. 実機で確かめること(STATUS.md §2に足す文面)

```markdown
**キーを探す**

- [ ] ツールバーの「キーを探す」を開くと、入力欄にフォーカスがあり、記号のカードが先頭に、その下に群ごとの見出しが並ぶ。
  ツールバーは1行のまま(既定の幅では虫めがねだけ)
- [ ] 「f5」と打つとF5だけになり、Enterで選ぶと、L3をプレビューしてTの位置が黄色く光り、縁に「F5 は Del長押し + T」と出る
- [ ] 「音量」をかな漢字の変換で打てる。変換中にEscを押しても一覧は閉じない。音量+を選ぶと、左のノブが光る
- [ ] 入力欄に打っているあいだも、押したキーが図で光る。選んだあとにキーを押すと、いつもどおり実際の表示に戻る
- [ ] 一覧を開いて打っているあいだ、押してから光るまでが遅くならない
```

## 8. 直すドキュメント

- README §5: 見出しを「キーを探す」にし、記号に加えてファンクションキー・音量(ノブ)・マウス・マクロ・カスタムキー・
  レイヤーの切り替えを名前で探せること、JIS / USどちらの表示でも、マクロの中身やレイヤー名でも当たること、Enterで先頭を選べることを、
  です・ますで書く。§7の「最後のページは記号の出し方の表です」はそのまま
- ARCHITECTURE §3の表: `engine/`に`keyFinder.ts`(記号以外も含めた一覧と絞り込み。経路は`symbolRoutes.ts`の形)を足す。
  `SymbolFinder.tsx`の行を`KeyFinder.tsx`に。`useKeymapGuide.ts`・`usePreview.ts`の行の「記号の打ち方」「記号の案内」を
  「キーを探すの一覧」「キーの案内」に
- ARCHITECTURE §6: §2.1(1つの働きを1件・記号に重ねない・コンボは入れない)、§2.2(上のレイヤーの同じキーを省く)、
  §2.7(入力欄に打つ文字も押下として扱う・変換中のEsc)を、それぞれ1行にして足す
- DEVELOPMENT.md: 手で確かめる流れの「記号の出し方」を「キーを探す」に
- ROADMAP §3: 「キーを探す」の行を消す(確認の段で)
