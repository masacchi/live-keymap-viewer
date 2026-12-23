# レイヤー名だけの表示・配信向けの表示(設計)

**Aは実装済み(理由はARCHITECTURE.md §6)。残りはB・C。**

[ROADMAP.md](../ROADMAP.md) §3の2件の設計。**A(レイヤー名だけ)→ B(単色の背景)→ C(押したキーの履歴)の順に、
別々に実装してコミットする。** 互いに依存しない(BとCは設定パネルの「配信」の節を共用するので、先に実装する方が節を作る)。
試作はしていない。確かめきれていない点は§D。

設定を足す手順はどれも[DEVELOPMENT.md](../DEVELOPMENT.md)「設定の項目を足す」のとおり。足した設定は
`tests/settingsSource.test.ts`(既定値と、画面から変えてよい項目)、`src-tauri/src/settings.rs`のテスト
`正しい値はそのまま通す`の入力、`scripts/shots/preload.cjs`にも1行ずつ足す。

`SettingsPanel`と`OverlayControls`に足すpropsは、どれも**省略できる形**にする(`hand`・`theme`と同じ。渡さなければ欄を
出さない)。`OverlaySettings`などの既存の型に必須の項目を足すと、いまのテストの型が通らなくなる。

---

# A. レイヤー名だけの表示(オーバーレイ)

## A1. 目的

図を出さず、レイヤーが変わったときに、番号と名前だけをそのレイヤーの色で短く出す。図が要らない人、画面を覆われたくない人向け。

## A2. 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 設定は`overlayView`(`keys` = 図 / `layer` = レイヤー名だけ)。「表示する手」とは別の項目にする | 「表示する手」は左右に分かれたキーボードでしか出さない。レイヤー名だけの表示はどのキーボードでも使える |
| **ウィンドウの大きさは変えない。** 透明なウィンドウの左上に名前だけを描く | 名前の大きさまで縮めると、操作パネルを広げる場所が無くなり、図に戻せない。透明でクリックも抜けるので、大きいままでも邪魔にならない。アンロックで図に戻すときもそのまま出せる。保存する位置と大きさは図と共通になり、`windows.rs`は変えなくてよい |
| 場所は左上の操作パネルのすぐ下 | つまみ(⠿)の隣なので、つまみを動かせば名前も付いてくる。ウィンドウの右や下が画面からはみ出してもよいので、画面のどこにでも置ける。真ん中に置くと、隅へ寄せるのにウィンドウを縮めることになる |
| 出すのは入った瞬間から1.5秒。L0に戻ったら、その前でもすぐ消す。L0では何も出さない | 方針が「短く出す」。TGで固定したときやDFで既定を変えたときに、出しっぱなしにならない。いまのレイヤーは操作パネルの「⠿ L2 記号」に薄く出続けるので、消えたあとも確かめられる |
| 消えるのはCSSのアニメーションで行う。レイヤーごとに`key`を変えて要素を作り直す | タイマーも状態も要らず、押下を読む流れに何も足さない。作り直せば、動きは最初から始まる |
| モディファイアと行き方(「Space長押し」)は出さない | Shiftは大文字を打つたびに変わり、短く出す表示がちらつき続ける。行き方は、いま自分が押したキーなので要らない |
| 押下を読んでいて(`ready`)エラーも無いときだけ。ほかは図の画面に戻す | アンロックで押すキー・接続のボタン・エラーの帯が見えないと進めない。応答待ち(`stalled`)は`ready`のままなので戻さない(片手の表示と同じ。知らせはパネルに出る) |
| 名前だけのあいだは、後ろのぼかしを外す | ぼかしはウィンドウの四角いっぱいに掛かるので、何も無いところまでぼけて画面を覆う |
| 操作パネルでは、図にしか効かないもの(L0で薄く・L0の濃さ・ぼかし・表示する手・四隅へ寄せる・大きさのつまみ)を隠す | 効かないものを並べない。選択が1つ増えるぶん、名前だけのときはパネルが短くなる。四隅へ寄せるのは見えないウィンドウの隅を合わせる操作なので、右下を選ぶと名前が画面の途中に出る。次のモニターへは残す |
| 「濃さ」は名前にも効かせる | `.app-shell`のopacityがそのまま掛かる。「L0で薄く」は、L0で何も出さないので関係しない |

片手にする設定のまま名前だけに切り替えても、ウィンドウの幅は変えない(図が出ていないあいだは前の`widthRatio`を残す、
いまの決まりのまま)。図に戻ったときに`KeyboardView`が送り直す。

## A3. 触るファイル

- `settings.source.json`: `overlayHand`の後に
  `"overlayView": { "type": "enum", "rust": "OverlayView", "default": "keys", "renderer": true }`。
- `shared/settings.ts`

  ```ts
  /** オーバーレイの見せ方。layerは図を出さず、レイヤーが変わったときに名前だけを短く出す。 */
  export type OverlayView = 'keys' | 'layer'
  /** 選ぶ順。 */
  export const OVERLAY_VIEWS = ['keys', 'layer'] as const satisfies ReadonlyArray<OverlayView>
  // Settingsに足す: overlayView: OverlayView
  ```

- `settings.rs`: `enum OverlayView { Keys, Layer }`(`OverlayHand`と同じderive)、`Settings`の`overlay_view`、
  `sanitize`の`match`(`_ => DEFAULT_OVERLAY_VIEW`)。
- `lib/overlayView.ts`(新規)

  ```ts
  /** 実際の見せ方。押下を読んでいて、エラーも無いオーバーレイのときだけ、設定に従う。 */
  export function effectiveOverlayView(state: {
    setting: OverlayView
    overlay: boolean
    status: string
    error: string | null
  }): OverlayView
  ```

- `components/LayerBadge.tsx`(新規。**フックを使わない** ― テストが関数として呼ぶ)

  ```ts
  /** L0ならnull。返す要素に`key={layer}`を付ける(レイヤーが変わるたびに作り直させる)。 */
  export function LayerBadge(props: { layer: number; name?: string }): JSX.Element | null
  ```

  1つの要素に`L2`と名前を入れ、背景は`layerColor(layer)`、字は`text-ink-inverse`。クラスは
  `layer-badge absolute left-2 top-12 whitespace-nowrap rounded-xl px-4 py-2 font-bold`。
- `styles.css`: 図のキーキャップの節より前に置く。字の大きさはTailwindの決まった大きさに無いので、ここに書く。

  ```css
  /* レイヤー名だけの表示。1.5秒で消える(出し直すのは要素の作り直し。LayerBadge.tsx) */
  .layer-badge {
    font-size: 28px;
    line-height: 1.2;
    animation: layer-badge 1500ms linear forwards;
  }
  @keyframes layer-badge {
    0%, 88% { opacity: 1; }
    100% { opacity: 0; }
  }
  ```

  `prefers-reduced-motion`でも外さない(外すと消えなくなる。動くのは濃さだけ)。
- `components/OverlayViewPicker.tsx`(新規): `HandPicker`と同じ形(`fieldset`、フックを使わない)。
  propsは`value: OverlayView`・`onChange: (view: OverlayView) => void`・`title?: string`。
- `OverlayControls.tsx`: propsに`view?: OverlayView`(設定の値)。渡されたら「濃さ」の次に選択を出し、
  `onChange({ overlayView })`で変える。`view === 'layer'`なら上の表のものを隠し、`SNAP_BUTTONS`は`next-monitor`だけにする。
- `SettingsPanel.tsx`: propsに`view?: OverlayView`。オーバーレイの節の先頭に、選択と説明を置く。
- `App.tsx`
  - `const layerOnly = effectiveOverlayView({ setting: settings.overlayView, overlay, status: keyboard.status, error: keyboard.error }) === 'layer'`
  - `layerOnly`なら`<main>`の代わりに`<LayerBadge layer={layers?.displayLayer ?? 0} name={…} />`を描く。背景の板は
    `main`(`.overlay-body`)が持つので、板も一緒に消える
  - `useOverlayBlurSync(overlay, faded || layerOnly)`。`blurred`のクラスの条件にも`!layerOnly`を足す
  - `OverlayControls`と`SettingsPanel`に`view={settings.overlayView}`

## A4. 文言(`messages.ts`)

```ts
overlayView: { label: '見せ方', options: { keys: '図', layer: '名前だけ' } }
// overlayに
viewHint: '「名前だけ」にすると、図を出さず、レイヤーが変わったときに番号と名前だけを短く出します。アンロック中など、押しているキーを読めていないあいだは図の画面に戻ります'
// settingsに
overlayViewHint: '「名前だけ」は、レイヤーが変わったときに番号と名前だけを短く出します。L0では何も出しません'
```

## A5. テスト

- `layerBadge.test.ts`: 設定の既定と選ぶ順 / `effectiveOverlayView`(通常ウィンドウ・アンロック中・未接続・エラー)。
- `layerBadgeView.test.tsx`: `LayerBadge`(色・名前なし・L0・`key`・クリックが抜ける)/ `OverlayViewPicker` /
  操作パネルで残すものと隠すもの / 設定パネル。
- Rust(`settings.rs`)

```rust
#[test]
fn オーバーレイの見せ方は_layerのほかは図() {
    let view = |value: Value| sanitize(&json!({ "overlayView": value })).overlay_view;
    assert_eq!(Settings::default().overlay_view, OverlayView::Keys);
    assert_eq!(view(json!("layer")), OverlayView::Layer);
    assert_eq!(view(json!("keys")), OverlayView::Keys);
    assert_eq!(view(json!("Layer")), OverlayView::Keys);
    assert_eq!(view(json!(1)), OverlayView::Keys);
}
```

## A6. 実機で確かめること(STATUS.md §2に足す)

```md
**レイヤー名だけの表示(オーバーレイ)**

- [ ] 左上のパネルの「見せ方」を「名前だけ」にすると、図と背景の板が消える。Spaceを長押しすると、パネルの下に
  「L2 記号」が大きく出て、1.5秒ほどで消える。先に離すとすぐ消える。続けて長押ししても毎回出る
- [ ] 記号を続けて打つとき、名前の出入りがちらついて気にならない
- [ ] 後ろのぼかしをオンにしていても、何も無いところがぼけない。図に戻すとぼかしも戻る
- [ ] 名前が出ているところも、何も無いところも、クリックが下に抜ける
- [ ] つまみで画面の右下の隅まで動かせる。図に戻してはみ出したら、寄せるボタンで画面の中に戻せる
- [ ] 挿し直してアンロックが必要になると、図とアンロックの案内が出て、終わると名前だけに戻る
- [ ] 片手の設定のまま、図 ⇄ 名前だけを行き来しても、ウィンドウの幅が少しずつ変わらない
```

## A7. 直すドキュメント

- ARCHITECTURE.md §6に、ウィンドウの大きさを変えない理由・1.5秒で消す理由・図に戻す条件。§3の部品の表に新しいファイル。
- DEVELOPMENT.mdのテストの一覧。README.mdのオーバーレイの説明に1文。ROADMAP.md §3の行を消す。

---

# B. 配信向け: 単色の背景(クロマキー)

## B1. 目的

OBSなどで背景を抜けるように、図の背景を単色にする。

## B2. 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| **通常ウィンドウだけ**に効かせる | オーバーレイは最前面にあるので、単色で塗ると配信する本人の画面を覆う。通常ウィンドウなら、ほかのウィンドウの後ろに置いたまま取り込める。クリック透過・薄くする・後ろのぼかしとの組み合わせも考えなくてよい |
| 塗るのは図のまわり(`main`)だけ。ツールバーは残す | ツールバーまで隠すと元に戻せない。上にあるだけなので、OBSの側で切り取れる(設定の説明に書く) |
| 図が出ていないとき(未接続・読み込み中)も塗ったままにする | 切れたときに暗い四角へ変わると、配信の画面を覆ってしまう。案内の文字は、地の色の小さい板に載せて読めるようにする |
| 色は緑`#00ff00`とマゼンタ`#ff00ff`だけ | 抜く色は、彩度がいちばん高いものがほかと離れる。青は、文字の白やキーの面(差0.43〜0.44)まで抜けかけるので入れない |
| レイヤーの色とぶつかるときは、選ばせたまま、番号を挙げて知らせる | どちらの色にも近いレイヤーの色がある(下の表)。止めると、レイヤーの色を先に変えることになる。知らせれば、背景・レイヤーの色・OBSの「類似性」のどれを変えるか選べる |
| 単色のあいだは、半透明のものを背景に重ねない(図の枠に薄く敷くレイヤーの色、押下の光のにじみ) | 背景と混ざった色は抜けず、キーのまわりに緑の縁が残る。レイヤーは枠の縁とキーの色で分かる |

「色相はレイヤーだけ」の決まりとは、抜かれて消える色なのでぶつからない。設定で選んだときだけの例外とする。

色の差は、OBSのクロマキーと同じ考え方(明るさを除いた色の平面での距離)の見積もり。OBSの既定(類似性400・滑らかさ80)では
0.40以下が消え、0.48以下が透けかける。

| 背景 | 0.48以下になるレイヤーの色(ダーク / ライト) | いちばん近いほかの色 |
|---|---|---|
| 緑 | 2 青緑(0.45 / 0.44)・5 緑(0.37 / 0.34)・9(0.45 / 0.46) | 8(0.50 / 0.48) |
| マゼンタ | 3 紫(0.41 / 0.39)・4 赤(0.40 / 0.37)・6 赤紫(0.40 / 0.29) | 7(0.50 / 0.51) |

押下の黄は0.52以上、文字とキーの面は0.51以上離れている。

## B3. 触るファイル

- `settings.source.json`: `keyHeatmap`の後に
  `"chromaKey": { "type": "enum", "rust": "ChromaKey", "default": "off", "renderer": true }`。
- `shared/settings.ts`

  ```ts
  /** 通常ウィンドウの図の背景を、配信で抜くための単色にするか。 */
  export type ChromaKey = 'off' | 'green' | 'magenta'
  export const CHROMA_KEYS = ['off', 'green', 'magenta'] as const satisfies ReadonlyArray<ChromaKey>
  ```

- `settings.rs`: `enum ChromaKey { Off, Green, Magenta }`と`chroma_key`(Aと同じ形)。
- `lib/chromaKey.ts`(新規)

  ```ts
  /** 図のまわりを塗る色。オフかオーバーレイならnull。 */
  export function chromaBackground(key: ChromaKey, overlay: boolean): string | null
  /** 背景といっしょに抜けやすい色のレイヤー(渡した順)。緑は色の番号2・5・9、マゼンタは3・4・6。 */
  export function chromaConflicts(key: ChromaKey, layers: readonly number[], colors: LayerColors): number[]
  ```

  レイヤーの色は`layerColorIndex`で番号にする。近い色の表は番号で持つ(値はCSSにあり、上の表のとおり配色で変わらない)。
- `components/KeyboardFrame.tsx`: propsに`flat?: boolean`(既定`false`)。真なら`backgroundColor`をいつも`transparent`にする。
- `components/ChromaKeyPicker.tsx`(新規): `HandPicker`と同じ形(フックを使わない)。`value`と`onChange`。
- `SettingsPanel.tsx`: propsに`chromaKey?: ChromaKey`。オーバーレイの節の後に「配信」の節を作り、選択・説明と、
  `chromaConflicts(chromaKey, layers.map(({ layer }) => layer), colors)`が空でなければ注意を出す。
- `App.tsx`: `const chroma = chromaBackground(settings.chromaKey, overlay)`。
  - `chroma`があれば、`main`に`chroma`のクラスと`backgroundColor`を付ける。`KeyboardFrame`に`flat={chroma !== null}`
  - `ErrorBanner`・`LoadingPanel`・`EmptyState`は、`chroma`のときだけ`rounded-xl bg-ground`の`div`で包む(後の2つは
    `m-auto p-6`も付け、中身の大きさの板にする)。`ErrorBanner`の地は半透明なので、包まないと単色が透ける
- `styles.css`: 状態の節の最後に足す(「基本 → 種類 → 状態」の並びは動かさない)。

  ```css
  /* 単色の背景(配信向け)。光のにじみは背景と混ざって抜けなくなるので出さない */
  .chroma :is(.key-pressed, .key-holding) .cap {
    filter: none;
  }
  ```

## B4. 文言

```ts
chromaKey: { label: '図の背景', options: { off: 'なし', green: '緑', magenta: 'マゼンタ' } }
// settingsに
streaming: '配信',
chromaKeyHint: '通常ウィンドウの図のまわりを単色にします。OBSなどでウィンドウを取り込み、上のツールバーを切り取って、クロマキーでこの色を抜きます。オーバーレイには効きません',
/** layersは'L3・L4'のようにつないだもの。 */
chromaKeyConflict: (layers: string) =>
  `${layers}の色は背景に近く、いっしょに抜けることがあります。背景かレイヤーの色を変えるか、OBSの「類似性」を下げてください`
```

## B5. テスト

- `chromaKey.test.ts`: 設定 / `chromaBackground` / `chromaConflicts`(既定の色・選んだ色・10以上・オフ)。
- `chromaKeyView.test.tsx`: `KeyboardFrame`の`flat` / `ChromaKeyPicker` / 設定パネルの節と注意。
- Rust(`settings.rs`)

```rust
#[test]
fn 単色の背景は_green_magentaのほかはオフ() {
    let key = |value: Value| sanitize(&json!({ "chromaKey": value })).chroma_key;
    assert_eq!(Settings::default().chroma_key, ChromaKey::Off);
    assert_eq!(key(json!("green")), ChromaKey::Green);
    assert_eq!(key(json!("magenta")), ChromaKey::Magenta);
    assert_eq!(key(json!("blue")), ChromaKey::Off);
    assert_eq!(key(json!(true)), ChromaKey::Off);
}
```

## B6. 実機で確かめること(STATUS.md §2に足す)

```md
**配信向けの単色の背景**

- [ ] 設定の「配信」で緑にすると、ツールバーの下が緑一色になる。オーバーレイに切り替えると塗られず、戻すと緑のまま
- [ ] OBSのウィンドウキャプチャで取り込み、クロマキー(既定の値)で抜くと、キーと枠だけが残る。キーを押しても、
  レイヤーを変えても、まわりに緑が残らない。空きキー(破線)の中は抜ける
- [ ] 緑でL2、マゼンタでL3・L4の色が抜けたり透けたりするか。設定パネルに出る注意と合っているか
- [ ] ほかのウィンドウの後ろに隠れていても、OBSの中で図が動き続ける(最小化したら止まってよい)
- [ ] ケーブルを抜いても緑のままで、案内の文字が読める。ライトテーマでも同じ
```

## B7. 直すドキュメント

- ARCHITECTURE.md §6: 「色味(色相)はレイヤーだけに使う」の行に例外を1文。通常ウィンドウだけにする理由と、色を2つにする理由。
- ARCHITECTURE.md §7: 図のまわりに半透明のものを足したら、`.chroma`では消すこと。
- DEVELOPMENT.md: レイヤーの色の値を変えるときは、`lib/chromaKey.ts`の表も計算し直す。README.mdに使い方を数行。

---

# C. 配信向け: 押したキーの履歴

## C1. 目的

見ている人に何を打ったかが分かるように、直前に押したキーを数個だけ、図の下に流す。既定はオフ。

## C2. 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 通常ウィンドウだけ | Bと同じ場面で使う。オーバーレイはL0で薄くするので、ふつうに打っているあいだの履歴が読めない |
| 図の下に1行。**行の高さはいつも同じ**で、履歴が空でも残す | 出るたびに図の大きさが変わると、目が追えない。図が縮むのはオンにしたときの1回だけで、配置は変わらない |
| 5個まで、1個ずつ3秒で消す。右端にそろえ、新しいものを右に足す | 見て読める数に絞る。右端にそろえると、古いものが左から消えても残りが動かない |
| **打鍵は画面に出している5個しか持たない。** 保存もログもしない。止めたらその場で捨てる | 打った順番が残ると、何を打ったかが分かってしまう(ROADMAP.md §2) |
| **止まった状態で始める。** 起動・モードの切り替え・再接続・アンロックのあとも、「流す」をクリックするまで出さない | 止めたことを忘れて出るより、流し忘れる方が害が無い。モードの切り替えはウィンドウの作り直しなので、「止めている」を残すには保存が要る。いつも止まって始めれば要らない |
| 止める / 流すのボタンは行の左端。止めているあいだは「停止中」と出す | パスワードの欄かどうかは、このアプリからは分からない。打つ前に自分で止めてもらうしかないので、いつも見える場所に置き、設定の説明にも書く |
| Ctrl+Cは1件にまとめる。モディファイアだけでは出さない | 「Ctrl」「C」と並べると、同時に押したのか分からない |
| Shiftだけを足した記号は、出る文字(「!」)で書く。ほかは「Shift+A」「Ctrl+Shift+1」 | 記号は、表記(JIS / US)に合わせた文字の方が読める。英字は大文字の「A」だけだと、Shift無しと区別が付かない |
| 長押しと兼ねるキー(LT・MT・Tap Dance)は、短く押して**離したとき**にタップ側の文字を出す | 押した時点ではどちらか決まらない。長押しに決まったら出さない(レイヤーやCtrlを出しただけ) |
| レイヤーの切り替え(MO・TGなど)・ワンショット・空き・透過は出さない | 文字を打つキーではない。レイヤーは図で分かる |
| 押下の変化は、前後の`LayerSnapshot`を比べて拾う | ヒートマップと同じ方法で、読む側に手を入れない。読む間隔より短い押下は、図と同じく出ない |

Permissive Holdでは、長押しが決まる前に上のレイヤーのキーを離すと、そのキーは保留(`pending`)のまま`held`から消える。
記号レイヤーを速く打つとふつうに起きるので、消えた保留のキーは、その時点のレイヤーで解決し直して出す。

## C3. 触るファイル

- `settings.source.json`: `"keyHistory": { "type": "bool", "default": false, "renderer": true }`。
  `settings.ts`の`Settings`に`keyHistory: boolean`、`settings.rs`に`key_history`(`flag`で検証)。
- `lib/keyHistory.ts`(新規。Reactにも時計にも触らない)

  ```ts
  export const HISTORY_MAX = 5
  export const HISTORY_MS = 3000
  /** idは続き番号(同じキーを続けて打っても見分ける)。atは出した時刻(ms)。 */
  export interface HistoryEntry { id: number; text: string; at: number }

  /** 前後の状態を比べ、履歴に出す候補を打った順に返す。resolveはnextのレイヤーでのキーコード。 */
  export function keysToShow(
    previous: LayerSnapshot,
    next: LayerSnapshot,
    resolve: (row: number, col: number) => Keycode
  ): Array<{ keycode: Keycode; mods: number }>
  /** 履歴に出す文字。文字にならないキーはnull。 */
  export function historyText(keycode: Keycode, mods: number, mode: LabelMode, context: LabelContext): string | null
  /** 足すものが無ければ、同じ配列を返す。 */
  export function addHistory(entries: readonly HistoryEntry[], texts: readonly string[], now: number): readonly HistoryEntry[]
  /** at + HISTORY_MS <= nowのものを消す。消すものが無ければ、同じ配列を返す。 */
  export function dropExpired(entries: readonly HistoryEntry[], now: number): readonly HistoryEntry[]
  /** 次に消す時刻。空ならnull。 */
  export function nextExpiry(entries: readonly HistoryEntry[]): number | null
  ```

  `keysToShow`の規則(「兼ねるキー」は`holdLayer !== null || holdMods !== 0`)。1、2の順に並べる。

  1. `previous.held`にあって`next.held`に無いキー(離した)
     - `pending`だった → `resolve(row, col)`と`next.mods`で出す
     - 兼ねるキーで`heldSince === null` → `keycode`と`previous.mods`で出す(タップ)
     - ほかは出さない(押したときに出したか、長押しだった)
  2. `next.held`で、`pending`でも兼ねるキーでもなく、`previous.held`に無いか、`previous`では`pending`だったキー →
     `keycode`と`next.mods`で出す

  同じキーかどうかは`row,col`と`pressedAt`の両方で見る。

  `historyText`は、`mods`(付きのキーコード)なら`mods`を足して(左右のビットは落とす)、`modTap` / `layerTap`はそのまま
  `inner`で呼び直し、`tapDance`は`onTap`を解いて呼び直す(読んでいない枠は`labelForKeycode`の`TD0`)。`none`・`trns`・
  `layer`・`layerMod`・`oneShotMod`と、`modifierBitsOf`が0でないものはnull。残りは`labelForKeycode`を使い、
  `mods`がShiftだけで`shift`があればその文字、`main`が1文字で`sub`があれば`joinWords(main, sub)`(「右クリック」)、
  ほかは`main`。前に`Ctrl+Shift+Alt+Win+`の順で付ける。
- `hooks/useKeyHistory.ts`(新規)

  ```ts
  export function useKeyHistory(input: {
    layers: LayerSnapshot
    engine: LayerEngine
    labelMode: LabelMode
    labelContext: LabelContext
  }): { entries: readonly HistoryEntry[]; paused: boolean; toggle: () => void }
  ```

  - `paused`は`useState(true)`。`toggle`は、止めるときも流すときも`entries`を空にする
  - 前の`layers`をrefに持ち、`layers`が変わったeffectで比べる。**止めているあいだもrefは進める**(進めないと、流し始めた
    ときに、止めているあいだに押したキーが出る)。足すものが無ければstateを変えない
  - 消すのは`nextExpiry`に合わせた`setTimeout`1本。`entries`が空なら掛けない
- `components/KeyHistory.tsx`(新規)
  - `KeyHistoryView({ entries, paused, onToggle })`: フックを使わない。`<section aria-label="押したキーの履歴">`に、左へ
    ボタン(`size="sm"`)と「停止中」、右へ`<ol>`。行は`h-8 shrink-0`、`<li>`は`border border-line bg-surface text-ink`の
    不透明な札にする(Bの単色の上でも読める)。止めているあいだは`entries`を描かない。読み上げの通知(`aria-live`)は付けない
  - `KeyHistoryRow(props)`: `useKeyHistory`を呼んで`KeyHistoryView`に渡すだけ。propsはフックの`input`と同じ
- `SettingsPanel.tsx`: propsに`keyHistory?: boolean`。「配信」の節にチェックボックスと説明を置く(節は`chromaKey`か
  `keyHistory`のどちらかが渡されたら出す)。
- `App.tsx`: `KeyboardFrame`の後に、`settings.keyHistory && !overlay && live`のとき`KeyHistoryRow`を置く
  (`labelContext={guide.labelContext}`)。

**重さ**: 履歴の状態は`KeyHistoryRow`の中だけに置く。Appに置くと、足すとき・消すときのたびに図まで描き直しを確かめる
ことになる。比べるのは押しているキー(多くて数個)だけで、`KeyCap`のpropsは変わらない。

## C4. 文言

```ts
keyHistory: { label: '押したキーの履歴', paused: '停止中', start: '流す', stop: '止める' }
// settingsに
keyHistory: '押したキーの履歴を出す',
keyHistoryHint: '通常ウィンドウの図の下に、直前に押したキーを5個まで、3秒ずつ出します。画面に出すだけで、保存しません。いつも止まった状態で始まるので、「流す」をクリックしてください。パスワードを打つ前には「止める」をクリックしてください'
```

## C5. テスト

- `keyHistory.test.ts`: 本物の`LayerEngine`に押下を流して`keysToShow`の規則を確かめる(押しっぱなし・モディファイア・
  タップと長押し・レイヤーの文字・Permissive Hold)/ `historyText` / 数と時間。
- `keyHistoryView.test.tsx`: `KeyHistoryView`(並び・停止中・空の行・ボタン)/ `KeyHistoryRow`が止まって始まること /
  設定パネル。
- Rust(`settings.rs`)

```rust
#[test]
fn 押したキーの履歴は既定でオフ() {
    let on = |value: Value| sanitize(&json!({ "keyHistory": value })).key_history;
    assert!(!Settings::default().key_history);
    assert!(on(json!(true)));
    assert!(!on(json!("true")));
}
```

## C6. 実機で確かめること(STATUS.md §2に足す)

```md
**押したキーの履歴**

- [ ] 設定でオンにすると、図の下に「停止中」と「流す」が出る。「流す」をクリックして打つと、右端から5個まで並び、
  3秒で消える。図の大きさは、打っているあいだ変わらない
- [ ] Ctrl+C・Shift+A・「!」・Space(短く)が、それぞれ1件で正しく出る。Space長押し + Wは、L2の文字だけが出る
- [ ] 速く打っても抜けず、押した順に並ぶ(Permissive Holdのキーボードで、記号レイヤーを速く打ったときも)
- [ ] 「止める」をクリックすると、すぐ消えて「停止中」になる。止めて打ったキーは、流し始めても出ない
- [ ] 流したまま`Ctrl+Alt+K`で行き来する・挿し直すと、止まった状態に戻る
- [ ] 履歴を流しながら1分ほど打っても、ログの`遅れ:`の`応答から反映`・`反映から描画`が、オフのときと変わらない。
  ログに押したキーが書かれていない
```

## C7. 直すドキュメント

- ARCHITECTURE.md §6に、止まった状態で始める理由・持つのは出している分だけであること・保留のキーの扱い。§3の表に新しいファイル。
- STATUS.md §3: パスワードの欄は見分けられないこと。DEVELOPMENT.mdのテストの一覧。README.mdに説明と、止める操作。
- ROADMAP.md §3の「配信向けの表示」の行は、BとCの両方が済んでから消す。

---

# D. 試作していないので、実装の段で確かめること

- **名前だけに切り替えた瞬間のぼかし**(A): `useOverlayBlurSync`は外すのを300ms待つので、図が消えてから少しだけぼけた四角が
  残る。気になるなら、`layerOnly`のときは待たずに外す。
- **OBSでの抜け方**(B): 色の差は計算だけで、OBSでは見ていない。文字や縁のアンチエイリアスには背景の色が1pxほど混ざる。
  目立つならOBSの「色かぶり低減」で消す(アプリの側で文字の描き方は変えない)。
- **まとめて届いた押下**(C): Reactが状態の更新をまとめると、途中の`LayerSnapshot`をeffectが見ないことがあり、そのあいだに
  押して離したキーは出ない(ヒートマップも同じ)。実機で抜けが目立つなら、`KeyboardConnection`の購読で拾う形に変える。
- **Tapping Term(長押しを時間だけで決める)のとき**(C): 長押しキーがまだ決まらないうちに、後のキーを先に離すと、
  履歴の順番が入れ替わることがある。近似として受け入れる。
