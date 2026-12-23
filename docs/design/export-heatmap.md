# 図を画像でコピーする / ヒートマップを詳しくする / 設定を書き出す・読み込む(設計)

[ROADMAP.md](../ROADMAP.md) §3の3件。**1 → 2 → 3の順に、別々に実装してコミットする。** 試作はしていない
(読んで見積もっただけの点は§5)。

**件1は実装済み。残りは件2・件3。**

| 件 | 節 | テスト(`docs/design/tests/`。実装を始めるときに`tests/`へ移す) | 前提 |
|---|---|---|---|
| 図を画像でコピーする | §1 | `keyboardImage.test.ts`、`keyboardImageView.test.tsx` | なし。テキストを保存するコマンド(§1.4)はここで足す |
| ヒートマップを詳しくする | §2 | `heatmapDetail.test.ts`、`heatmapDetailView.test.tsx` | CSVの保存に§1.4を使う。PDFは今ある`PrintSheet`に1ページ足すだけ |
| 設定を書き出す・読み込む | §3 | `settingsFile.test.ts`、`settingsFileView.test.tsx` | `layerColors`(layer-colors-theme.mdのA)が入っていること。保存先のダイアログに§1.4を使う |

コマンドと設定の足し方は、DEVELOPMENT.md「画面とRustのやり取りを足す」「設定の項目を足す」のとおり
(`shared/ipc.ts` → `platform/tauri.ts` → `commands.rs` / `main.rs` → `scripts/shots/preload.cjs`)。下では形だけを書く。
**足す依存は無い**(JSもRustも)。

---

# 1. 図を画像でコピーする

## 1.1 目的

表示中の図(プレビュー中ならそのレイヤー)を、PNGでクリップボードに入れる。保存先を選んでSVGにも書き出せる。

## 1.2 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 配色は**画面のまま**(ダークならダーク、ライトならライト)。地の色も塗る | 「見えている図を貼る」操作なので、色が変わると驚く。白地のものはPDFにある。透明のままだと、白い画面に貼ったときにダークの明るい字が読めない |
| 押しているキーと修飾キーは写さない。**出しているレイヤーはそのまま**写す | メニューを選んだ瞬間に押していたキーは、図の内容ではない。レイヤーまで戻すと、TGで固定して見ている図と違うものになる |
| プレビュー中の縁取りと、**表示中のヒートマップは写す**。光らせているキー(キーを探す)は写さない | 縁取りとヒートマップは、自分で出して見ているもの。光らせるのは一時的な案内 |
| 画面の図は使わず、**裏で`KeyboardView`をもう1枚描いて**写す(`ImageSheet`) | 画面の図は押下・動き(`animation` / `transition`)の途中の値になり得る。表示しない要素の中では動きが始まらず、計算済みの値は落ち着いた色になる |
| SVGには、`getComputedStyle`で得た**計算済みの値を属性に書く**。スタイルシートは埋め込まない | CSSの変数・`color-mix()`・クラスを読めないビューアが多い。押下や印刷の規則まで持ち込まずに済み、レイヤーの色の上書きやライトテーマも、そのとき効いている値になる。属性ならCSPの`style-src`にも掛からない |
| **キーの説明(`<title>`)は落とす** | マクロの中身(定型文やパスワードのことがある)と押した回数が入っている。図には見えていないので、貼った人が気付かずに渡してしまう |
| フォントは名前だけを書き、埋め込まない | 日本語のフォントは数MBある。PNGは同じPCで描くので画面と同じ字になる。SVGをほかのPCで開くと、そのPCのフォントになる |
| PNGはウィンドウの大きさやモニターの倍率によらず、図の2倍の大きさ(長い辺は4096pxまで) | 同じ図からはいつも同じ画像ができる。Cornixで横2000px弱になり、縮めて貼っても字が読める |
| 図だけを写す(見出しやレイヤー名は足さない)。SVGのファイル名にはレイヤーの番号を入れる | 画面の図と食い違わせない |

## 1.3 PNGにする方法と、CSPで通るか(読んだ見積もり)

SVGの文字列 → `data:image/svg+xml`のURL → `<img>` → canvas → `toBlob` → `navigator.clipboard.write`。

| 段 | 見積もり |
|---|---|
| `img-src` | いまの`'self' data:`で通る。**`blob:`は許していないので`URL.createObjectURL`は使わない**。CSPは変えない |
| canvasの汚染 | `data:`のSVGで、`foreignObject`も外の画像も使わないので、Chromiumでは汚染されず`toBlob`できる |
| `navigator.clipboard` | 安全なコンテキストでだけ使える。Windowsでの画面のURLは`http://tauri.localhost`(tauri 2.11.6の`manager/mod.rs`)で、`localhost`の下の名前はChromiumが安全とみなす |
| 書く許可 | クリックの直後(5秒以内)で、画面にフォーカスがあれば、尋ねずに書ける見込み。wry 0.55.1が扱うのは**読む**許可だけなので、`enable_clipboard_access`は付けない(クリップボードを読めるようにする理由が無い) |

**通らなかったとき**は、Rustで書く。crateは増えない(直接の依存にある`windows` 0.61に、機能
`Win32_Foundation` / `Win32_System_DataExchange` / `Win32_System_Memory`を足すだけ)。画面はcanvasの
`getImageData`のRGBAと幅・高さを渡し、Rustは`CF_DIBV5`で書く(登録形式の`PNG`だけだと、ペイントなどに貼れない)。
先に作らず、実機で駄目だと分かってから足す。

## 1.4 触るファイル

- `lib/keyboardImage.ts`(新規。DOMの形だけに頼るので、ブラウザ無しでテストできる)

  ```ts
  export interface SvgNodeLike {
    readonly nodeType: number // 1 = 要素、3 = 文字
    readonly nodeValue: string | null
    readonly childNodes: ArrayLike<SvgNodeLike>
  }
  export interface SvgElementLike extends SvgNodeLike {
    readonly localName: string
    readonly attributes: ArrayLike<{ readonly name: string; readonly value: string }>
  }
  /** 計算済みの色を、#rrggbbと不透明度に分ける。`color(srgb …)`(color-mixの結果)も読む。読めない値はそのまま。 */
  export function plainColor(value: string): { color: string; opacity: number }
  /** 単体で開けるSVGにする。backgroundは地の色(計算済みの値)。 */
  export function standaloneSvg(
    root: SvgElementLike,
    styleOf: (element: SvgElementLike) => { getPropertyValue(name: string): string },
    background: string
  ): string
  /** PNGの大きさ。viewBoxの2倍で、長い辺は4096pxまで。 */
  export function imageSize(viewBox: string, scale = 2): { width: number; height: number }
  export function svgDataUrl(svg: string): string
  /** 押しているキーと修飾キーを外した状態(レイヤーはそのまま)。 */
  export function stillLayers(layers: LayerSnapshot): LayerSnapshot
  ```

  `standaloneSvg`の決まり:
  - 根: `xmlns`・`viewBox`・`width` / `height`(viewBoxの幅と高さ)・`role`・`aria-label`・`font-family`。最初の子に地の`<rect>`
  - 残す属性: `x y width height rx cx cy r dx dy transform`。ほか(`class` / `style` / 元の`fill`など)は捨てる
  - 計算済みの値を書くもの: `rect` / `circle`は`fill`と`stroke`(`none`でなければ`stroke-width`・`stroke-dasharray`も)。
    `text`は`fill` / `font-size` / `font-weight` / `text-anchor` / `dominant-baseline`。どの要素も`opacity`(1以外のとき)。
    色の不透明度が1でなければ`fill-opacity` / `stroke-opacity`に分ける
  - `title`と、計算済みの`display`が`none`の要素は、子ごと捨てる。文字と属性は`& < > "`を逃がす。空の値は書かない
- `lib/copyImage.ts`(新規。DOMを使うところだけを置く。テストは無い)

  ```ts
  /** ImageSheetの中の図を、単体のSVGにする。地の色はbodyの計算済みの背景。 */
  export function svgFrom(sheet: HTMLElement): string
  /** PNGにしてクリップボードに入れる。失敗したらreject。 */
  export async function copyAsPng(svg: string): Promise<void>
  ```

- `components/ImageSheet.tsx`(新規): `<div ref={ref} className="hidden" aria-hidden>`の中に`KeyboardView`を1つ。
  `layers`は`stillLayers`を通す。

  ```ts
  export type ImageSheetProps = Pick<KeyboardViewProps,
    'geometry' | 'snapshot' | 'engine' | 'layers' | 'labelMode' | 'previewLayer' | 'layerNames' | 'highlightKeys' | 'heat'
  > & { ref?: React.Ref<HTMLDivElement> }
  ```

- `App.tsx`: `imaging`(真偽)のあいだだけ`ImageSheet`を**`.app-shell`の中に**描く(レイヤーの色の上書きがここに付くため。
  外に置くと既定の色になる)。`exportPdf`と同じ流れで、`setImaging(true)` → `nextPaint()` → `svgFrom` →
  コピーか保存 → `finally`で`false`。知らせは`exportNotice`、失敗は`reportError`を使う。
- `Toolbar.tsx`: `onCopyImage?` / `onSaveImage?`をPDFの項目の次に置く。コピーはブラウザで開いたとき(`npm run dev`)も
  使える。保存は`window.api`があるときだけ渡し、渡さなければ項目を出さない。
- `shared/ipc.ts`

  ```ts
  /** 画面が作ったテキストを、保存先を選んで書く種類。拡張子はRustが決める。 */
  export type TextFileKind = 'svg' | 'csv'
  // RendererApi: 書いた場所を返す(やめたらnull)
  saveText(kind: TextFileKind, fileName: string, text: string): Promise<string | null>
  ```

- `src-tauri/src/export.rs`(新規): `pdf.rs`の`safe_file_name`とそのテスト、ダイアログを出すところをここへ移し、`pdf.rs`からも使う。

  ```rust
  /// 種類は決め打ちにする。画面が拡張子や場所を選べると、任意のファイルを書けてしまう。
  #[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
  #[serde(rename_all = "lowercase")]
  pub enum TextFileKind { Svg, Csv }
  impl TextFileKind { fn filter(self) -> (&'static str, &'static str) } // ("SVG", "svg") / ("CSV", "csv")

  /// 保存先を聞く。やめたらNone。待つので別のスレッドで動かす。
  pub async fn choose_save_path(app: &AppHandle, name: &str, extension: &str, file_name: &str)
      -> Result<Option<PathBuf>, String>
  /// 8MBを超えるテキストは断る。
  pub async fn save_text(app: AppHandle, kind: TextFileKind, file_name: String, text: String)
      -> Result<Option<String>, String>
  ```

  `commands.rs`: `text_save(app, kind, file_name, text)`(async)。

## 1.5 文言

```ts
// deviceMenu
copyImage: '図を画像でコピー', saveImage: '図をSVGに書き出す'
// 新しい群
image: {
  copied: '図をコピーしました。チャットや文書に貼り付けられます',
  copyFailed: '図をコピーできませんでした。詳しくはログ(設定の「このアプリ」)を見てください',
  saved: (path: string) => `SVGに書き出しました(${path})`,
  saveFailed: 'SVGに書き出せませんでした。詳しくはログ(設定の「このアプリ」)を見てください'
}
```

SVGのファイル名は`Cornix LP-L2-2026-12-23`(`lib/keymapExport.ts`の`keyboardName`と`dateStamp`をexportして使う)。

## 1.6 テスト

- `keyboardImage.test.ts`(純粋な関数)、`keyboardImageView.test.tsx`(裏で描く図)
- Rust(`export.rs`): 移した`safe_file_name`のテストに、次を足す

```rust
#[test]
fn 保存できる種類は_svgとcsvだけ() {
    let kind = |text: &str| serde_json::from_str::<TextFileKind>(text).ok();
    assert_eq!(kind(r#""svg""#), Some(TextFileKind::Svg));
    assert_eq!(kind(r#""csv""#), Some(TextFileKind::Csv));
    assert_eq!(kind(r#""exe""#), None);
}
```

メニューの項目は開いたときしか描かれないので、テストでは確かめない(§1.7で見る)。

## 1.7 実機で確かめること(STATUS.md §2に足す)

```md
**図を画像でコピーする**

- [ ] **インストーラーで入れた版で**(CSPが掛かる)、メニューの「図を画像でコピー」のあと、ペイント・チャット・Wordに
  貼り付けられる。許可を尋ねる画面が出ない
- [ ] 貼った図が画面と同じ色・字・傾き。レイヤーの色を変えたとき、プレビュー中、ヒートマップの表示中も同じ
- [ ] 「図をSVGに書き出す」のファイルをEdgeで開くと、画面と同じに見える。キーにポインタを乗せても説明が出ない
```

---

# 2. ヒートマップを詳しくする

## 2.1 目的

どのレイヤーの割り当てを使っているか、左右の偏り、使っていない割り当てが分かるようにし、CSVとPDFにも出す。

## 2.2 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 数えるレイヤーは、**そのキーコードが決まったレイヤー**(透過ならたどった先) | 知りたいのは「どの割り当てを使ったか」。L2の透過のキーを押して効いたのはL0の割り当て |
| 長押しかタップか決まるまで(`HeldKey.pending`)は数えず、決まってから数える | 仮のレイヤーで数えると、Permissive Hold(実機の設定)で記号を速く打ったぶんがL0に入る |
| 決まる前に離したキーは、離したあとの有効なレイヤーで引く | Permissive Holdでは、離したこと自体で長押しに決まり、`held`から同時に消える。ここを落とすと、速く打つ人ほど数が合わない |
| 保存は、いまの`counts`(合計)を残し、**`layers`を横に足す**。「レイヤー不明」は合計との差で出す | 前の版の保存を変換せずに読め、合計も減らない。前の版に戻しても読める。版の番号も要らない |
| `layers`だけが壊れていたら、`layers`だけを捨てる | 合計まで捨てると、長く数えたものを失う |
| 切り替えは「全部 / **表示中のレイヤー**」の2つ。どのレイヤーかは、ツールバーのレイヤーの一覧で選ぶ | 帯に一覧をもう1つ置くと、L0の図にL2の回数を重ねられてしまい、キーの文字と回数が食い違う |
| 使っていないキーは、**面を抜いて破線の枠**にする。字は薄くしない | 色相はレイヤーだけ、の決まりに乗る。薄くすると透過と同じに見え、どの割り当てが余っているかも読めない |
| 「使っていない」は、全部ではどこかのレイヤーに割り当てがあって合計0のキー。レイヤーごとではそのレイヤーに割り当てがあって0のキー | 透過と無効(`KC_NO`)は、そもそも割り当てていない |
| 一覧は、画面では図の印と数、名前の並びはPDF、回数付きの全部はCSV | 図の横に名前を並べると図が小さくなる |
| PDFに足すのは、**ヒートマップを表示しているときだけ**。最後に1ページ | PDFは人に渡すことが多い。打鍵の回数が、知らないうちに入らないようにする(§1と同じで、見えているものが写る) |
| CSVは、レイヤーとキーの組ごとに1行。BOM付きUTF-8・CRLF | 表計算で絞り込みや集計がしやすい。BOMが無いと、Excelは日本語を文字化けさせる |

重さ: 数えるのは押下が変わったときだけ、書くのは10秒ごとのまま。保存は、使ったキーとレイヤーの組の数だけ増える
(Cornixの5レイヤーで数KB)。帯の集計は、表示しているあいだだけ計算する。

## 2.3 触るファイル

- `engine/layerState.ts`: `HeldKey`に`layer: number`(割り当てが決まったレイヤー。`pending`のあいだは仮)を足す。
  `pressKey`では`resolved.layer`、`settlePending`でも`resolveRaw`の`layer`で入れ直す。判定は変えない。
- `lib/heatmap.ts`(`countNewPresses`と`tests/heatmap.test.ts`のそのテスト1つは、`newPresses`に置き換えて消す)

  ```ts
  export interface HeatmapData {
    since: string
    /** `row,col` → 押した回数(全部のレイヤーの合計)。 */
    counts: Record<string, number>
    /** レイヤー番号 → `row,col` → 回数。レイヤーを数えていない版が保存したものには無い。 */
    layers?: Record<string, Record<string, number>>
  }
  export interface KeyPress { id: string; layer: number }

  /**
   * 前回と比べて、新しく数える打鍵。(a) 決まっていて(pendingでない)、前回は無かったか未決だったもの、
   * (b) 前回は未決で、決まる前に離されたもの。(b)のレイヤーはlayerAtで引く。並びは(a)、(b)の順。
   */
  export function newPresses(
    previous: ReadonlyMap<string, HeldKey>, held: ReadonlyMap<string, HeldKey>,
    layerAt: (row: number, col: number) => number
  ): KeyPress[]
  /** 数えるものが無ければ同じdataを返す(描き直さなくて済むように)。 */
  export function addPresses(data: HeatmapData, presses: readonly KeyPress[]): HeatmapData
  /** nullなら合計(data.countsそのもの)、番号ならそのレイヤー。 */
  export function countsFor(data: HeatmapData, layer: number | null): Readonly<Record<string, number>>
  /** 合計のうち、どのレイヤーか分からない分(0のキーは入れない)。 */
  export function unknownCounts(data: HeatmapData): Record<string, number>
  export interface HandShare { left: number; right: number; /** 四捨五入。右は100から引く */ leftPercent: number }
  /** 分かれていないか、1回も押していなければnull。 */
  export function handShare(counts: Readonly<Record<string, number>>, keys: readonly PhysicalKey[], split: HandSplit | null): HandShare | null
  /** 使っていないキーの`row,col`(keysの順)。 */
  export function unusedKeys(keys: readonly PhysicalKey[], keymap: number[][][], data: HeatmapData, layer: number | null): string[]
  ```

- `lib/heatmapCsv.ts`(新規)

  ```ts
  /** keysは図に出ているキー(レイアウトの選択で隠れているものは除く)。labelOfはkeyNameForの返すもの。 */
  export function buildHeatmapCsv(input: {
    data: HeatmapData; keys: readonly PhysicalKey[]; keymap: number[][][]
    layerNames: readonly string[]; split: HandSplit | null; labelOf: (raw: number) => string
  }): string
  ```

  列は`レイヤー,レイヤー名,行,列,手,キー,キーコード,回数`。割り当てがあるか回数が1以上の組を、レイヤー → `keys`の順に
  並べ、最後に「不明」の行(キーはL0の表示名、キーコードは空)。`, " 改行`を含む欄は引用符で囲む。最後の行も改行で終える。
- `layout/layoutOptions.ts`か`geometry.ts`: `KeyboardView`の中の`decodeLayoutOptions` + `visibleKeys`を
  `shownKeys(geometry, snapshot): PhysicalKey[]`に出し、App・PrintSheetと共用する。
- `hooks/useKeyHeatmap.ts`: 引数に`engine: LayerEngine | null`を足す(`layers`の次)。`previous`は`held`のMapそのものを持ち、
  `newPresses(previous, layers.held, (row, col) => engine.resolveKey(row, col, layers).sourceLayer)` →
  `addPresses`。保存・リセットの流れは変えない。`layers`か`engine`がnullなら数えず、`previous`を空にする。
- `KeyCap.tsx`: `heat`を`{ count: number; level: number; unused?: boolean }`にし、`unused`なら`key-unused`を付ける
  (1段の比べ方のままでよい)。`KeyboardView.tsx`: `heat`に`unused?: ReadonlySet<string>`。
- `styles.css`: **種類の最後**(`.key-heat`の直後、状態より前)に置く。

  ```css
  .key-unused .cap { fill: var(--color-ground); stroke: var(--color-muted); stroke-dasharray: 2 3; }
  .key-unused .skirt { display: none; }
  ```

- `components/HeatmapBar.tsx`(新規。**フックを使わない**): Appの中の帯を移して広げる。切り替えは`HandPicker`と同じ`fieldset`。
  幅が足りなければ折り返す(`flex-wrap`)。

  propsは`total` / `since` / `layer: number | null`(全部ならnull)/ `layerName?` / `unknown`(レイヤーごとのときだけ出す)/
  `hands: HandShare | null` / `unused: number` / `onByLayer(byLayer: boolean)` / `onSaveCsv?`(ブラウザでは渡さない)/ `onHide`。
- `App.tsx`: `heatByLayer`(状態。保存しない)を足し、`heatLayer = heatByLayer ? shownLayer : null`から、回数・濃さ・
  使っていないキーを1つの`useMemo`で作る。CSVは`saveText('csv', '<キーボード名>-heatmap-<日付>', …)`。
  `PrintSheet`には`heat`が出ているときだけ`heatmap={heatmapData}`を渡す。
- `PrintSheet.tsx`: `heatmap?: HeatmapData`。あれば最後に1ページ足し、`total`に数える。上に全部の図(L0。`heat`付き)、
  下に中身のあるレイヤーごとの1行(名前・回数・左右の割合・使っていないキーの名前)。不明があれば最後に添える。
  1ページに収まらない名前の並びは`line-clamp-2`で切る(全部はCSVにある)。

## 2.4 文言

```ts
// heatmap(showingは「全部」のときにそのまま使う)
showingLayer: (layer: string, total: number, since: Date) => string, // 「ヒートマップ(L2記号): 2026/9/27から120回。…」
scope: { label: '数える範囲', all: '全部', layer: '表示中のレイヤー' },
hands: (left: number) => `左手${left}% / 右手${100 - left}%`,
unused: (count: number) => `使っていないキー${count}個(破線)`,
unknown: (count: number) => `ほかに、レイヤーが分からない${count.toLocaleString()}回(前の版で数えたもの)`,
saveCsv: 'CSVに書き出す',
saved: (path: string) => `CSVに書き出しました(${path})`, saveFailed: 'CSVに書き出せませんでした。…(PDFと同じ案内)'
// print
heatmap: '打鍵のヒートマップ', unusedKeys: '使っていないキー'
```

`settings.heatmapHint`は「数えるのは**キーとレイヤーごとの**回数だけで、打った順番や時刻は残しません」に直し、表示しているあいだは
PDFと画像にも入ることを足す。

## 2.5 テスト

`heatmapDetail.test.ts`(数え方・保存・左右・使っていないキー・CSV)、`heatmapDetailView.test.tsx`(図の印・帯・PDF)。
Rustの変更は無い。

## 2.6 実機で確かめること(STATUS.md §2に足す)

```md
**ヒートマップを詳しくする**

- [ ] 前の版で数えた回数が、更新したあとも「全部」にそのまま出る
- [ ] Spaceを押しながら記号を速く打ち、「表示中のレイヤー」でL2を選ぶと、そのキーがL2に数えられている(USBとBluetooth)
- [ ] 使っていないキーが破線で見分けられ、透過のキー・アンロックの破線と紛れない
- [ ] CSVをExcelで開いて文字化けしない。ヒートマップを表示したままPDFにすると最後に1ページ増え、隠していれば増えない
- [ ] ヒートマップを表示したまま打っても、押してから光るまでが遅くならない(ログの`遅れ:`)
```

---

# 3. 設定を書き出す・読み込む

## 3.1 目的

レイヤー名・レイヤーの色・表示の設定を1つのJSONに書き出し、別のPCや入れ直したあとに読み込めるようにする。

## 3.2 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 含めないのは`mode`・`normalBounds`・`overlayBounds`・`grantedDevices`と、**`keyHeatmap`** | 前の4つはPCごとに違う。`keyHeatmap`は、もらったファイルを読んだだけで打鍵を数え始めることになる(ROADMAP §2の「既定でオフ」) |
| ヒートマップの数は含めない(選ばせもしない) | 数は設定ではなく記録で、設定のファイルは人に渡し得る。数を取り出すのはCSV(§2)でできる |
| 含めない印は、元のJSONに`"portable": false`と書き、`LOCAL_SETTINGS_KEYS`を両方に作る | 一覧をRustと画面に別々に持たない。書かなければ含める(項目のほとんどは含めるため) |
| 中身はRustが作り、Rustが読む。検証は`sanitize`だけ | 手で直したファイルと同じ扱い。壊れた値は既定値、知らない項目は捨てる |
| ファイルに**無い項目は、いまの値のまま** | 古い版のファイルを読んで、あとから足した設定が既定値に戻らないように |
| 名前と色は**キーボードごとに**置き換え、ファイルに無いキーボードのぶんは残す | 全部を置き換えると、このPCだけで使っているキーボードの名前が消える |
| `version`は、項目を足しただけでは上げない。知っているより新しければ読まない | 項目の過不足は上の2つで読める。上げるのは意味が変わったときなので、誤って読むより断る |
| `format`が違うもの(`keymap.json`や`settings.json`)は断る | 何も当たる項目が無いまま「読み込んだ」と言わない |
| **読み込む前に、変わるところを見せて確かめる** | 元に戻す手段が無く、レイヤー名は打ち直しになる。ショートカットも変わり得る |
| 確かめたあとは、ファイルの**文字列をもう一度Rustに渡して**検証から行う | Rustが途中の状態を持たずに済む。確かめているあいだにファイルが変わっても、見せたものが入る |

形:

```json
{
  "format": "live-keymap-viewer/settings",
  "version": 1,
  "app": "0.5.0",
  "settings": { "labelMode": "jis", "layerNames": { "16882930253541522617": ["基本"] } }
}
```

## 3.3 触るファイル

- `src/shared/settings.source.json`: 上の5項目に`"portable": false`。
- `scripts/gen-settings.mjs`: `checkItem`の共通の欄に`portable`を足し、書くなら`false`だけを受け付ける。
  TSは`export const LOCAL_SETTINGS_KEYS = [ … ] as const satisfies ReadonlyArray<keyof Settings>`、
  Rustは`pub const LOCAL_SETTINGS_KEYS: [&str; N] = [ … ];`(`RENDERER_SETTINGS_KEYS`と同じ書き方)。
- `src/shared/settings.ts`: `export type PortableSettingsKey = Exclude<keyof Settings, (typeof LOCAL_SETTINGS_KEYS)[number]>`
- `src/shared/ipc.ts`

  ```ts
  /** 選んだ設定ファイルを読んだ結果。settingsは、読み込んだあとの設定の全体(まだ保存していない)。 */
  export type SettingsImport =
    | { kind: 'ready'; fileName: string; text: string; settings: Settings }
    | { kind: 'invalid'; reason: 'unreadable' | 'format' | 'newer' }
  // RendererApi
  exportSettings(fileName: string): Promise<string | null>
  openSettingsFile(): Promise<SettingsImport | null>
  /** openSettingsFileのtextを検証し直して保存し、保存した設定を返す。 */
  applySettingsFile(text: string): Promise<Settings>
  ```

- `src-tauri/src/settings_file.rs`(新規。ファイルの形だけを扱い、ダイアログは`commands.rs`から`export.rs`を使う)

  ```rust
  pub const FORMAT: &str = "live-keymap-viewer/settings";
  pub const VERSION: u64 = 1;
  /// これより大きいファイルは読まない(選び間違い)。
  pub const MAX_BYTES: u64 = 1024 * 1024;

  #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
  #[serde(rename_all = "lowercase")]
  pub enum Invalid { Unreadable, Format, Newer }

  /// 書き出す中身(LOCAL_SETTINGS_KEYSを除いた設定)。
  pub fn build(settings: &Settings, app_version: &str) -> Value
  /// 読んだ文字列を、いまの設定に重ねる変更(SettingsStore::saveに渡す形)にする。先頭のBOMは読み飛ばす
  /// (メモ帳で保存すると付くことがある)。含めない項目は、書いてあっても捨てる。layerNames / layerColorsは
  /// キーボードごとに重ね、オブジェクトでなければ捨てる(捨てないと、いまの名前が全部消える)。
  pub fn parse(text: &str, current: &Settings) -> Result<Map<String, Value>, Invalid>
  ```

  大きすぎる・UTF-8でない・JSONでないものは`Unreadable`、`format`か`settings`が違うものは`Format`。
- `src-tauri/src/settings.rs`: `save`の中の「いまの設定に重ねて検証する」ところを
  `pub fn merged(current: &Settings, patch: Map<String, Value>) -> Settings`に出し、読み込む前に見せる設定にも使う。
- `src-tauri/src/commands.rs`
  - `settings_export(app, file_name)`と`settings_import_open(app)`(どちらもダイアログを待つので`async`)
  - `settings_import_apply(app, text, settings, windows) -> Result<Settings, String>`。**asyncにしない**(`settings_update`と
    同じくメインスレッドで順に処理し、続く`shortcut_registered`が登録し直したあとの状態を返すように)
  - `settings_update`の「保存 → `windows.apply_settings` → ショートカットの登録し直し」を関数に出し、両方で使う
- `lib/settingsFile.ts`(新規)

  ```ts
  type PerKeyboardKey = 'layerNames' | 'layerColors'
  export type SettingsChange =
    | { key: Exclude<PortableSettingsKey, PerKeyboardKey>; from: string; to: string }
    | { key: PerKeyboardKey; uid: string; layers: number[] }
  /** 含める項目だけを、設定の並びの順に比べる。名前と色は、末尾の空き('' / null / 無し)を同じとみなす。 */
  export function settingsChanges(current: Settings, next: Settings): SettingsChange[]
  ```

  値の書き方は設定パネルに合わせる(濃さは%、`overlayFadedOpacity`の0は「隠す」、ショートカットは`formatShortcut`)。
- `components/SettingsImportReview.tsx`(新規。**フックを使わない**)

  propsは`fileName` / `changes: readonly SettingsChange[]` / `currentUid?: string | null` / `onApply` / `onCancel`。
  ボタンは「読み込む」「やめる」の順。変わるところが無ければ「やめる」だけを出す。
- `SettingsPanel.tsx`: 「このアプリ」の、ログの上に置く。渡さなければ(保存できないとき)出さない。

  `settingsFile?: { onExport: () => void; onOpen: () => void; notice: string | null; review: SettingsImportReviewProps | null }`
  (`notice`は書き出した・読めなかったなどの知らせ、`review`は確かめている内容で、ボタンの下に出す)。
- `hooks/useSettingsFile.ts`(新規): 開いたファイルと知らせの状態を持ち、上の`settingsFile`を返す。
  `changes`は描くときのいまの設定と比べる(確かめているあいだに設定を変えても、正しく出るように)。
- `hooks/useSettings.ts`: `replace: (saved: Settings) => void`を足す。`sent`を1つ進めてから置き換える
  (先に送った変更の返事で、読み込む前の値に戻らないように)。

## 3.4 文言

```ts
settingsFile: {
  save: '設定を書き出す', open: '設定を読み込む',
  hint: 'レイヤー名・レイヤーの色・表示の設定を1つのファイルにします。ウィンドウの位置、許可したキーボード、打鍵の回数は含みません',
  /** 項目の名前。Record<PortableSettingsKey, string>にして、設定を足したときの書き忘れを型検査で見つける。 */
  names: { labelMode: '表記', overlayOpacity: 'オーバーレイの濃さ', /* … */ layerNames: 'レイヤー名', layerColors: 'レイヤーの色' },
  on: 'オン', off: 'オフ',
  change: (from: string, to: string) => `${from} → ${to}`,
  thisKeyboard: '接続中のキーボード', otherKeyboard: (tail: string) => `ほかのキーボード(…${tail})`, // UIDの下4桁
  layers: (layers: readonly number[]) => layers.map((layer) => `L${layer}`).join('・'),
  review: (fileName: string) => `${fileName}を読み込むと、次のところが変わります`,
  same: 'いまの設定と同じなので、変わるところはありません',
  apply: '読み込む', cancel: 'やめる',
  saved: (path: string) => `設定を書き出しました(${path})`, applied: '設定を読み込みました',
  failed: '設定のファイルを扱えませんでした。詳しくはログを見てください',
  invalid: {
    unreadable: 'ファイルを読めませんでした。壊れているか、設定のファイルではありません',
    format: 'このアプリの設定のファイルではありません',
    newer: '新しい版のアプリで書き出したファイルです。アプリを更新してから読み込んでください'
  }
}
```

`messages.ts`は何もimportしないので、`names`の型は`lib/settingsFile.ts`で受けるときに
`const NAMES: Record<PortableSettingsKey, string> = messages.settingsFile.names`として確かめる。

## 3.5 テスト

- `settingsFile.test.ts`(含めない項目・変わるところ)、`settingsFileView.test.tsx`(確かめる欄・設定パネル)
- `settings_file.rs`の`mod tests`:

```rust
use serde_json::json;
use crate::settings::{merged, sanitize};

const UID: &str = "16882930253541522617";

fn file(settings: Value) -> String {
    json!({ "format": FORMAT, "version": VERSION, "settings": settings }).to_string()
}

#[test]
fn 書き出したものを読み込むと同じ設定になる_pcごとの項目は出さない() {
    let source = sanitize(&json!({
        "mode": "overlay", "keyHeatmap": true, "tappingTerm": 250, "overlayHand": "left",
        "grantedDevices": [{ "vendorId": 1, "productId": 2 }],
        "layerNames": { UID: ["基本", "", "記号"] }, "layerColors": { UID: [null, 5] }
    }));
    let built = build(&source, "0.5.0");
    for key in ["mode", "normalBounds", "overlayBounds", "grantedDevices", "keyHeatmap"] {
        assert!(built["settings"].get(key).is_none(), "{key}");
    }
    let current = Settings::default();
    let next = merged(&current, parse(&built.to_string(), &current).unwrap());
    let expected =
        Settings { mode: current.mode, key_heatmap: false, granted_devices: Vec::new(), ..source };
    assert_eq!(next, expected);
}

#[test]
fn 無い項目はいまのまま_知らない項目と含めない項目は捨て_壊れた値は既定値() {
    let current = sanitize(&json!({ "labelMode": "us", "overlayOpacity": 0.5, "tappingTerm": 300 }));
    let text = file(json!({
        "overlayOpacity": 9, "tappingTerm": "x", "future": 1, "mode": "overlay", "keyHeatmap": true
    }));
    let next = merged(&current, parse(&text, &current).unwrap());
    assert_eq!(next, sanitize(&json!({ "labelMode": "us", "overlayOpacity": 1.0 })));
}

#[test]
fn レイヤー名はキーボードごとに置き換え_ほかのキーボードのぶんは残す() {
    let current = sanitize(&json!({ "layerNames": { UID: ["a", "b"], "1": ["c"] } }));
    let read = |names: Value| {
        merged(&current, parse(&file(json!({ "layerNames": names })), &current).unwrap()).layer_names
    };
    let next = read(json!({ UID: ["x"], "2": ["y"], "not-a-uid": ["z"] }));
    assert_eq!(json!(next), json!({ UID: ["x"], "1": ["c"], "2": ["y"] }));
    // 表そのものが壊れていても、いまの名前を消さない
    assert_eq!(read(json!("junk")), current.layer_names);
}

#[test]
fn 読めないファイルは_理由を分けて断る() {
    let reason = |text: &str| parse(text, &Settings::default()).unwrap_err();
    assert_eq!(reason("{"), Invalid::Unreadable);
    assert_eq!(reason(r#"{"labelMode":"us"}"#), Invalid::Format); // settings.jsonそのもの
    let other = json!({ "format": "live-keymap-viewer/keymap", "version": 1, "settings": {} });
    assert_eq!(reason(&other.to_string()), Invalid::Format);
    let newer = json!({ "format": FORMAT, "version": VERSION + 1, "settings": {} });
    assert_eq!(reason(&newer.to_string()), Invalid::Newer);
    assert!(parse(&format!("\u{feff}{}", file(json!({}))), &Settings::default()).is_ok());
}
```

## 3.6 実機で確かめること(STATUS.md §2に足す)

```md
**設定を書き出す・読み込む**

- [ ] 設定の「このアプリ」から書き出したファイルを、名前・色・濃さ・ショートカットを変えたあとに読み込むと、変わるところが
  並び、「読み込む」で元に戻る。ウィンドウの位置と、許可したキーボードは変わらない
- [ ] 読み込んだショートカットが、すぐ効く。再起動しても残っている
- [ ] PDFから取り出した`keymap.json`や、壊したファイルを選ぶと、理由が出て何も変わらない。ダイアログをやめても何も起きない
```

---

# 4. 直すドキュメント(件ごとに、その実装で直す)

| | ARCHITECTURE.md | README.md | ほか |
|---|---|---|---|
| §1 | §6に1行(裏で描く・計算済みの値を書く・説明を落とす・`data:`を使う理由)。表に`ImageSheet.tsx`・`export.rs` | PDFの節の隣に使い方 | |
| §2 | §6のヒートマップの行(数えるレイヤーの決め方・合計を残す保存・PDFに入る条件)。表に`HeatmapBar.tsx` | ヒートマップの説明 | |
| §3 | §6に1行(含めない項目・無い項目の扱い・確かめてから読む理由)。表に`settings_file.rs` | 設定の説明 | DEVELOPMENT.md「設定の項目を足す」に、PCごとに違うものと打鍵を残すものには`"portable": false`を書き、含めるものは`messages.settingsFile.names`に名前を足す、と書く |

どの件でも、DEVELOPMENT.mdのテストの一覧と、STATUS.md §2(各節の「実機で確かめること」)を直す。

# 5. 試作していないので、実装の段で確かめること

- **クリップボードに書けるか**(§1): WebView2での許可と`tauri.localhost`の扱いは、読んだ見積もり。Linux版(WebKitGTK)では
  確かめたことにならない。Windowsで駄目なら§1.3の代わりに進む。
- **`color-mix()`の計算済みの値の形**(§1): `color(srgb r g b)`の前提。別の形なら`plainColor`に読み方を足す。
- **表示しない要素の計算済みの値**(§1): `display: none`の中でも、色と字の大きさは計算される前提。空で返るようなら、
  `hidden`をやめて画面の外に置く(そのときは`ImageSheet`のテストの1つ目を直すことになるので、設計に戻す)。
- **SVGの`dominant-baseline`**(§1): PowerPointやIllustratorは読まないことがあり、字が上にずれる。ブラウザとInkscapeで
  合えばよしとする(貼り付けにはPNGがある)。
- **使っていないキーの見た目**(§2): 透過・空きのキーと並べて紛れるなら、枠の太さと破線の間隔だけを変える(色味は足さない)。
- **PDFの最後のページの収まり**(§2): 中身のあるレイヤーが多いキーボードでは、図の高さを詰めて行を優先する。
