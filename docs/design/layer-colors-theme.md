# レイヤーの色を選ぶ・ライトテーマ(設計)

**Aは実装済み。残りはB。**

[ROADMAP.md](../ROADMAP.md) §3の2件の設計。**A(レイヤーの色)→ B(ライトテーマ)の順に、別々に実装してコミットする。**
BはAで分ける色の変数(`--layer-palette-N`)を使う。試作はしていない(確かめきれていない点は§C)。

色の数字は、値から計算した見積もり。コントラストはWCAGの比、色の差はOKLabの距離×100(**10より小さいと、離れた場所で
見比べたときに紛れやすい**、を目安にした)。「色覚」は1型・2型のシミュレーションの小さい方。

---

# A. レイヤーの色を選ぶ

## A1. 目的

レイヤーごとの色を、決まった色の中から選べるようにする。キーボードのUIDごとに覚え、いま`layerColor(n)`を使っている
ところ(ツールバー・図の縁・色帯・長押し中のキー・オーバーレイ・記号の案内・PDF)のすべてに効かせる。既定はいまの色。

## A2. 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 選べるのは6色(下の表)。値はいまの色をそのまま使う | 10色のうち、押下の黄に近い1・8と、ほかの色に近い7・9を外すと、残りは互いに10以上離れる。色を増やしても、青は紫と(色覚で1.6)、朱は赤と(9.7)近く、選べる数だけ増えて見分けられない |
| 1・7・8・9は既定の色としては残す | 選ばなければ見た目を変えない。L1の橙が押下と紛れると感じた人が、別の色に変えられるようになる |
| 色は番号(0〜9)で保存する。**番号の意味は変えない** | レイヤーの番号で決まる既定と同じ数え方で済み、名前の一覧をTSとRustの両方に持たずに、数(`LAYER_COLOR_COUNT`)だけを元のJSONから作れる |
| Rustは0〜9をすべて受け付ける(6色に絞るのは画面) | 1・7・8・9は既定で出ている色なので、手で書いて使っても壊れない。選べる色の一覧を2か所に持たない |
| 2つのレイヤーに同じ色を選べる | レイヤーは最大32で、色が足りない。禁じると、入れ替えるのに別の色を経由することになる。代わりに、使っているレイヤーを見本に添える(「緑(L1で使用中)」) |
| 効かせ方は、**囲む要素でCSS変数`--color-layer-N`を上書きする**。部品には色を渡さない | `layerColor(n)`が返す文字列は変わらないので、メモ化した`KeyCap`を描き直さなくても、ブラウザが色だけを塗り直す。`layerColor`を使う部品も直さずに済み、効かせ忘れが起きない |
| 色の値を`--layer-palette-N`に分け、`--color-layer-N`はそれを指すだけにする | `--color-layer-2: var(--color-layer-3)`の形だと、2と3を入れ替えたときに互いを指し合い、両方とも無効になる |
| 上書きは`.app-shell`と`.print-sheet`の**両方**に、10色ぶんいつも付ける | 2つは並んだ別の要素。また、`var()`は書いた要素で値に決まってから子に引き継がれるので、`.print-sheet`の中で`--layer-palette-N`だけを変えても`--color-layer-N`は変わらない。同じ要素に両方があれば決まり直す |
| L10より上は`var(--color-layer-12, var(--layer-palette-2))` | L2の色を変えたときに、L12まで変わらないようにする。変数を32個並べなくてよい |
| 選ぶ操作は、設定パネルのレイヤー名の横の番号(`L2`)。クリックすると、その行の下に見本が開く | 名前と色は同じ「レイヤーの見分け方」なので並べる。パネルの中は縦に流れるので、`Popover`を重ねると端で切れ、Escで両方閉じる。行の下に開けばどちらも起きない |
| 保存は専用のコマンド`settings_set_layer_color`(`renderer: false`) | `layerNames`と同じ。画面に表全体を書かせると、ほかのキーボードのぶんを古い内容で上書きし得る |
| PDFに添付する`keymap.json`には入れない | 色はこのアプリの見せ方で、キーマップではない |

### 選べる色(暗い側の値。変えない)

| 番号 | 名前 | 値 | 地`#121518`との比 | 載せる字`#101315`との比 | 押下(落ち着いた色`#d4a927`)との差 |
|---|---|---|---|---|---|
| 0 | 灰 | `#b9c0c4` | 9.9 | 10.1 | 16.0 |
| 2 | 青緑 | `#3db5c1` | 7.5 | 7.6 | 21.6 |
| 3 | 紫 | `#a58beb` | 6.5 | 6.7 | 28.1 |
| 4 | 赤 | `#eb7a92` | 6.7 | 6.9 | 18.9 |
| 5 | 緑 | `#7fd38f` | 10.1 | 10.3 | 14.3 |
| 6 | 赤紫 | `#d9a0e0` | 8.8 | 8.9 | 22.7 |

- 外した色: 1(橙)は押下と4.2(色覚で1.2)、8(黄)は押した瞬間の黄と4.3、7(青)は紫と7.6、9(淡い青緑)は灰と6.1。
- 6色の中でいちばん近いのは、紫と赤紫の10.5。色覚では青緑と赤紫の4.8、灰と赤紫の5.7で、色だけでは分けきれない。
  色を使うところのほとんどで番号か名前が並んで出るので、色はそれを速く見分けるための助けと位置付ける。

## A3. 触るファイル

- `src/shared/settings.source.json`: `constants`に`LAYER_COLOR_COUNT`、`settings`の末尾に`layerColors`を足し、
  `npm run gen:settings`で作り直す(手順はDEVELOPMENT.md「設定の項目を足す」)。

  ```json
  "LAYER_COLOR_COUNT": {
    "type": "usize",
    "value": 10,
    "note": "用意しているレイヤーの色の数(styles.cssの--layer-palette-N)。番号の意味は変えない(保存してあるため)。"
  }
  ```

  ```json
  "layerColors": { "type": "map", "default": {}, "renderer": false }
  ```

- `src/shared/settings.ts` / `src/shared/ipc.ts`

  ```ts
  // Settings
  /** レイヤーの色。UID → 色の番号の並び(添字がレイヤー番号、nullは既定の色)。 */
  layerColors: Record<string, Array<number | null>>

  // RendererApi
  /** キーボード(UID)のレイヤーの色を選ぶ。nullで既定に戻す。そのキーボードの色の並びを返す。 */
  setLayerColor(uid: string, layer: number, color: number | null): Promise<Array<number | null>>
  ```

- `src/renderer/src/styles.css`: `@theme static`の`--color-layer-0`〜`9`の値を、`@theme`の後の`:root`に
  `--layer-palette-0`〜`9`として移し、`@theme`には`--color-layer-0: var(--layer-palette-0);`の形で残す。
- `src/renderer/src/lib/theme.ts`: `LAYER_COLOR_COUNT`は`shared/settings`からの再exportにする。

  ```ts
  /** 選べる色の番号。押下の黄や、ほかの色に近いものは入れない。 */
  export const LAYER_COLOR_CHOICES = [0, 2, 3, 4, 5, 6] as const
  /** レイヤーごとに選んだ色の番号(nullと、並びに無いレイヤーは既定)。 */
  export type LayerColors = ReadonlyArray<number | null>
  /** レイヤーに割り当てた色の番号。用意していない番号なら既定(layer % LAYER_COLOR_COUNT)。 */
  export function layerColorIndex(layer: number, colors: LayerColors): number
  /** 図やツールバーを囲む要素に付ける。0〜9はいつも、10以上は選んだものだけ。 */
  export function layerColorVars(colors: LayerColors): React.CSSProperties
  /** 0〜9は`var(--color-layer-n)`のまま。10以上は`var(--color-layer-n, var(--layer-palette-(n % 10)))`。 */
  export function layerColor(layer: number): string
  ```

- `src/renderer/src/components/LayerColorPicker.tsx`(新規。**フックを使わない** ― テストが関数として呼ぶ)

  ```ts
  export interface LayerColorPickerProps {
    layer: number
    colors: LayerColors
    /** 中身のあるレイヤー。「使用中」を添えるのに使う(自分は除く)。 */
    layers: readonly number[]
    onPick: (color: number | null) => void
  }
  ```

  `<fieldset aria-label={pick(layer)}>`に、見本の`<button>`(`aria-pressed`・`aria-label`・`title`、背景は
  `var(--layer-palette-N)`)を`LAYER_COLOR_CHOICES`の順に並べ、最後に「既定に戻す」の`Button`を置く(選んでいなければ
  `disabled`)。選んでいる見本は`ring-2 ring-ink`(LayerStripと同じ輪)で示す。`aria-pressed`は`layerColorIndex`と
  比べるので、既定の色のままでも、それが選べる色なら点く。
- `SettingsPanel.tsx`: propsに`colors?: LayerColors`(既定`[]`)と`onColor?: (layer: number, color: number | null) => void`を
  足す。`onColor`があれば番号の`<span>`を`<button aria-expanded aria-label={pick(layer)}>`にし、開いている行
  (`useState<number | null>`、一度に1つ)の`<li>`の下に`LayerColorPicker`を出す。選んでも閉じない(見比べられるように)。
  Escは`stopPropagation`して見本だけを閉じる(名前の欄と同じ)。
- `PrintSheet.tsx`: propsに`colors?: LayerColors`(既定`[]`)。`.print-sheet`に`style={layerColorVars(colors)}`。
- `App.tsx`: `names`の隣で`const colors = (uid && settings.layerColors[uid]) || []`。`.app-shell`の`style`を
  `{ ...layerColorVars(colors), ...(overlay ? { opacity: … } : {}) }`にする。`SettingsPanel`に`colors`と
  `onColor`(`onRename`と同じく`canSave && uid`のとき)、`PrintSheet`に`colors`を渡す。
- `hooks/useSettings.ts`: `setLayerColor: (uid, layer, color) => void`(`setLayerName`と同じ作り)。
- `platform/tauri.ts`: `invoke<Array<number | null>>('settings_set_layer_color', { uid, layer, color })`。
- `scripts/shots/preload.cjs`: `layerColors: {}`と`setLayerColor`(`setLayerName`と同じ作り。空きは`null`で埋める)。
- `src-tauri/src/settings.rs`: `Settings`に`pub layer_colors: BTreeMap<String, Vec<Option<u8>>>`。

  ```rust
  /// 色の番号を1つ整える。用意していない番号は「選んでいない」にする。
  fn sanitize_layer_color(value: &Value) -> Option<u8>
  /// キーボード1台ぶんの色の並びを整える。末尾の「選んでいない」は落とす。何も残らなければNone。
  fn sanitize_color_list(value: &Value) -> Option<Vec<Option<u8>>>
  /// UIDごとの表を整える。レイヤー名と色で共用する(sanitize_layer_namesを置き換える)。
  fn sanitize_per_keyboard<T>(value: Option<&Value>, list: fn(&Value) -> Option<Vec<T>>) -> BTreeMap<String, Vec<T>>
  /// 1つのレイヤーの色を変えたlayerColorsを返す(元は変えない)。Noneで既定に戻す。
  pub fn with_layer_color(all: &BTreeMap<String, Vec<Option<u8>>>, uid: &str, layer: usize, color: Option<i64>)
      -> BTreeMap<String, Vec<Option<u8>>>
  ```

- `src-tauri/src/commands.rs` / `main.rs`: `settings_set_layer_name`と同じ確かめ方(UID・`MAX_LAYERS`)で足し、
  `main.rs`の一覧に登録する。

  ```rust
  #[tauri::command]
  pub fn settings_set_layer_color(uid: String, layer: i64, color: Option<i64>, settings: State<'_, Arc<SettingsStore>>)
      -> Vec<Option<u8>>
  ```

## A4. 文言(`messages.ts`)

```ts
layerColor: {
  pick: (layer: number) => `L${layer}の色を選ぶ`,
  /** 色の番号 → 名前(読み上げとツールチップ)。 */
  names: { 0: '灰', 2: '青緑', 3: '紫', 4: '赤', 5: '緑', 6: '赤紫' } as Record<number, string>,
  /** ほかのレイヤーが使っていれば添える(「緑(L1・L3で使用中)」)。 */
  swatch: (name: string, usedBy: readonly number[]) => string,
  reset: '既定に戻す'
}
```

`settings.layerNames`は「レイヤーの名前と色」、`settings.layerNamesHint`は「名前はキーの色帯とツールバーに出ます。
番号をクリックすると色を選べます。どちらもキーボードごとに覚えていて、名前は空にすると消えます」にする。

## A5. テスト

- `layerColors.test.ts`: 選べる色 / 割り当て(既定・選んだ色・用意していない番号)/ CSS変数(入れ替え・L12)/
  `layerColor`の文字列が変わらないこと / 設定の既定。
- `layerColorsView.test.tsx`: `LayerColorPicker`(見本・使用中・知らせ方・既定に戻す)/ 設定パネル / PDFの1枚。
- 既存の`settingsSource.test.ts`の「いまの値から変えない」に、`layerColors: {}`を足す(手順どおり)。
- `settings.rs`の`mod tests`に足す:

```rust
#[test]
fn レイヤーの色を整える() {
    let settings = sanitize(&json!({
        "layerColors": { UID: [null, 5, 10, -1, "3", 2.5, 0, null], "not-a-uid": [1], "123": [null] }
    }));
    assert_eq!(settings.layer_colors.len(), 1);
    assert_eq!(settings.layer_colors[UID], vec![None, Some(5), None, None, None, None, Some(0)]);
}

#[test]
fn レイヤーの色を選び_既定に戻す() {
    let picked = with_layer_color(&BTreeMap::new(), UID, 2, Some(5));
    assert_eq!(picked[UID], vec![None, None, Some(5)]);
    assert_eq!(with_layer_color(&picked, UID, 0, Some(0))[UID], vec![Some(0), None, Some(5)]);
    // 用意していない番号は、選んでいないのと同じ
    assert!(with_layer_color(&picked, UID, 2, Some(10)).is_empty());
    assert!(with_layer_color(&picked, UID, 2, None).is_empty());
}

#[test]
fn レイヤーの色は_画面から表ごと書き換えられない() {
    assert!(pick_renderer_patch(&json!({ "layerColors": { UID: [1] } })).is_empty());
}
```

## A6. 実機で確かめること(STATUS.md §2に足す)

```md
**レイヤーの色**

- [ ] 設定パネルでL2の番号をクリックすると見本が開き、選ぶとすぐ、ツールバー・Spaceの色帯・Space長押し中のキー・
  図の縁・記号の一覧の色が変わる。L2を既定の色に持たないほかのレイヤーの色は変わらない
- [ ] L2とL3の色を入れ替えられる。「既定に戻す」で元の色に戻る
- [ ] オーバーレイに切り替えても、再起動しても、選んだ色のまま。別のキーボードをつなぐとその色になる
- [ ] PDFに、選んだ色で書き出される
```

## A7. 直すドキュメント

- ARCHITECTURE.md §6: 「レイヤー名はsettings.jsonに…」の行を名前と色の行にし、選べる色を絞る理由・番号で持つ理由・
  CSS変数を囲む要素で上書きする理由(§A2)を足す。部品の表に`LayerColorPicker.tsx`
- DEVELOPMENT.md: テストの一覧。色を足す・変えるときは`--layer-palette-N`を直し、番号の意味は変えない、と書く
- README.md: 名前の付け方のところに、色も選べることを1文

---

# B. ライトテーマ

## B1. 目的

通常ウィンドウに、白地の配色を足す。「OSに合わせる / ダーク / ライト」から選ぶ。オーバーレイは暗いまま。

## B2. 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 設定は`theme`の1項目。**既定はダーク** | OSに合わせるを既定にすると、ライトのOSで使っている人は、更新しただけで見た目が変わる |
| どちらの配色にするかは**Rustがウィンドウの配色(`set_theme`)で決め、画面は`prefers-color-scheme`に付いていく** | Tauriのソース(tauri-runtime-wry 2.11.4)では、Windowsのウィンドウの配色を変えると、タイトルバーとWebView2の`prefers-color-scheme`が一緒に変わる。「OSに合わせる」でOSが切り替わったときも同じ道を通る。画面が設定を読んで決めると、読み終わるまでの一瞬は既定の配色が出る |
| 画面は`<html data-theme>`に写し、CSSはこの属性だけを見る(`@media (prefers-color-scheme)`は使わない) | トークンを`:root[data-theme='light'], .print-sheet`の1か所に書ける。`@media`だと、いつも白地のPDFのために同じ値をもう一度書くことになる |
| `data-theme`は`main.tsx`で、描く前に付ける | ウィンドウは読み込みが終わるまで隠してあり(`on_page_load`で`show`)、それまでに`main.tsx`は走り終えている。違う配色は見えない。CSPを緩めてインラインのスクリプトを足さなくてよい |
| ウィンドウの背景色も、配色に合わせて変える | 大きさを変えるときに、画面が追いつくまでの端に背景色が見える |
| 印刷(PDF)も同じライトのトークンを使う | 白地での読みやすさの条件が同じ。レイヤーの色もライトのものになり、白い紙の上で縁や色帯が読みやすくなる(いまは白との比が1.7〜2.8) |
| ブラウザで開いたとき(`npm run dev`)は、OSの配色に従い、選択は出さない | ウィンドウの配色を変える相手がいない。設定も保存されない |

### ライトのトークン

いまの`.print-sheet`の値(`ground`〜`shift-ink`の13個)をそのまま使い、次を足す。
比は、地の白と`surface`(`#f3f5f6`)のうち低い方。

| 変数 | ダーク | ライト | 見積もりと理由 |
|---|---|---|---|
| `--color-ink-inverse` | `#101315` | 変えない | レイヤーの色と押下の上に載せる字。どちらの配色でも下の色が明るい |
| `--color-on-ink`(新) | `#101315` | `#ffffff` | `bg-ink`の上に載せる字。`ink`はライトで暗くなるので、`ink-inverse`のままだと読めない |
| `--color-ink-strong`(新) | `#ffffff` | `#000000` | `ink`より一段強い。主ボタンのhoverとShiftで変わる字(いまは白を直に書いている) |
| `--color-press` | `#f2c230` | `#f0b400` | 字との比10.0。面との比は1.7だが、黄のまま3にはできないので、縁で補う |
| `--color-press-settled` | `#d4a927` | `#dca300` | 字との比8.2 |
| `--color-press-line`(新) | `var(--color-press)` | `#8a6500` | 押した瞬間の縁と、`.key-flash`の枠。比4.9 |
| `--color-press-settled-line`(新) | `var(--color-press-settled)` | `#8a6500` | 押し続けているあいだの縁 |
| `--color-unlock` | `#f4f7f8` | `#16191b` | 「白に近い色」はライトでは見えない。色味は付けず、回る破線で見分けるのは同じ |
| `--color-ok` | `#34d399` | `#0b7a53` | 比4.9 |
| `--color-warn` | `#fbbf24` | `#8a5a00` | 比5.4。文字にも使う(`text-warn`) |
| `--color-danger` | `#f43f5e` | `#be123c` | 比5.8 |

`muted`は比5.5。`faint`は白の上で3.1、面の上では3を切るので、読ませる文字に使わない決まりはライトでも守る。

### ライトのレイヤーの色(`--layer-palette-N`)

色相はダークとほぼ同じにし、白との比3以上(縁や枠として見える)と、`ink-inverse`の字との比4.5以上を両方満たす明るさにした。

| 番号 | 値 | 白との比 | 字との比 | 押下(`#dca300`)との差 |
|---|---|---|---|---|
| 0 | `#767f83` | 4.1 | 4.6 | 22.8 |
| 1 | `#c97a26` | 3.3 | 5.6 | 11.3 |
| 2 | `#1ea2a8` | 3.1 | 6.0 | 24.3 |
| 3 | `#9875ea` | 3.5 | 5.4 | 32.8 |
| 4 | `#db4b71` | 4.0 | 4.7 | 24.2 |
| 5 | `#268f45` | 4.1 | 4.5 | 23.8 |
| 6 | `#c34fc2` | 4.0 | 4.6 | 32.7 |
| 7 | `#537bd9` | 4.0 | 4.6 | 33.9 |
| 8 | `#a58e2f` | 3.2 | 5.8 | 11.0 |
| 9 | `#659c90` | 3.1 | 6.0 | 19.7 |

選べる6色の中でいちばん近いのは灰と青緑の11.1、色覚では青緑と赤紫の5.8(どちらもダークより離れている)。

## B3. 触るファイル

- `src/shared/settings.source.json`: `labelMode`の後に
  `"theme": { "type": "enum", "rust": "ThemeMode", "default": "dark", "renderer": true }`。
- `src/shared/settings.ts`

  ```ts
  /** 通常ウィンドウの配色。オーバーレイはいつもダーク(後ろのぼかしの色味をそろえるため)。 */
  export type ThemeMode = 'system' | 'dark' | 'light'
  /** 選ぶ順。 */
  export const THEME_MODES = ['system', 'dark', 'light'] as const satisfies ReadonlyArray<ThemeMode>
  // Settingsに足す: `theme: ThemeMode`
  ```

- `src/renderer/src/lib/theme.ts`

  ```ts
  /** MediaQueryListのうち使うところ(テストで差し替えるため)。 */
  export interface ColorSchemeQuery {
    readonly matches: boolean
    addEventListener(type: 'change', listener: () => void): void
    removeEventListener(type: 'change', listener: () => void): void
  }
  /** ウィンドウの配色を`data-theme`に写し、変わったら付いていく。戻り値を呼ぶとやめる。 */
  export function followColorScheme(query: ColorSchemeQuery, root: { dataset: { theme?: string } }): () => void
  ```

- `main.tsx`: `createRoot`の前に
  `followColorScheme(window.matchMedia('(prefers-color-scheme: light)'), document.documentElement)`。
- `styles.css`
  - `@theme`に、上の表の「(新)」の4つをダークの値で足す
  - `:root[data-theme='light'], .print-sheet { … }`を1つ作り、`.print-sheet`にある変数の上書きを移して、上の2つの表の
    ライトの値を足す。`@theme`と`--layer-palette-N`の`:root`より後に、レイヤー(`@layer`)の外に置く
  - `.key-pressed .cap`の`stroke`を`press-settled-line`に、`@keyframes press-settle`の`from`の`stroke`と
    `.key-flash .cap`の`stroke`を`press-line`にする。`.key-shifted .main`の`#ffffff`を`ink-strong`にする。
    **「基本 → 種類 → 状態」の並びは動かさない**(値だけを差し替える)
- `ui/Button.tsx`の`primary`: `bg-ink font-semibold text-on-ink hover:bg-ink-strong`。
  `ModifierBadges.tsx`の点いている方: `text-ink-inverse` → `text-on-ink`。
  ほかの`text-ink-inverse`(5か所)はレイヤーの色の上なので、そのまま。
- `components/ThemePicker.tsx`(新規): `HandPicker`と同じ形(`fieldset`、フックを使わない)。
  propsは`value: ThemeMode`と`onChange: (theme: ThemeMode) => void`。
- `SettingsPanel.tsx`: propsに`theme?: ThemeMode`(渡さなければ出さない。`hand`と同じ扱い)。「ツールバー」の節の前に
  「表示」の節を作って`ThemePicker`と説明を置き、`onChange({ theme })`で変える。
- `App.tsx`: `theme={canSave ? settings.theme : undefined}`を渡す。
- `scripts/shots`: `preload.cjs`に`theme: 'dark'`。`electron.mjs`の最初で`nativeTheme.themeSource = 'dark'`にする
  (撮るPCのOSの配色で絵が変わらないように)。
- `src-tauri/src/settings.rs`: `enum ThemeMode { System, Dark, Light }`(`OverlayHand`と同じderive)、`Settings`の
  `theme`、`sanitize`の`match`(`_ => DEFAULT_THEME`)。
- `src-tauri/src/windows.rs`

  ```rust
  /// ウィンドウの配色。NoneはOSに合わせる。オーバーレイは設定によらずダーク
  /// (ライトだと、後ろのぼかし(アクリル)までライトの色味になる)。
  fn window_theme(mode: WindowMode, theme: ThemeMode) -> Option<Theme>
  /// 通常ウィンドウの背景(styles.cssの--color-groundと同じ色)。
  fn background_for(theme: Theme) -> Color
  ```

  - `create`: `.theme(window_theme(mode, settings.theme))`。通常ウィンドウの背景は、`build`のあとに
    `window.theme()`(OSに合わせた結果が返る)で決めて`set_background_color`で付ける。まだ隠れているので見えない。
    `NORMAL_BACKGROUND`は消し、ダークは`#121518`、ライトは`#ffffff`にする
  - `on_window_event`: `WindowEvent::ThemeChanged(theme)`で、通常ウィンドウなら背景色を付け直す
  - `apply_settings`: ウィンドウの複製と`live_mode`を取り出し、**ロックを離してから**
    `window.set_theme(window_theme(live_mode, settings.theme))`(`set_theme`の中で`ThemeChanged`が来る)。
    同じ値ならtaoが何もしないので、前の値は覚えなくてよい
  - モードの切り替えは変えない。新しいウィンドウは自分の配色で隠れたまま作られ、描けてから古い方と入れ替わる

## B4. 文言(`messages.ts`)

```ts
theme: { label: '配色', options: { system: 'OSに合わせる', dark: 'ダーク', light: 'ライト' } }
// settingsに
appearance: '表示',
themeHint: '通常ウィンドウの配色です。オーバーレイは、後ろの画面と重ねて読めるように、いつもダークで出します'
```

## B5. テスト

- `lightTheme.test.ts`: `followColorScheme`(呼んだ時点・変わったとき・やめたとき)/ 設定の既定と選ぶ順。
- `lightThemeView.test.tsx`: `ThemePicker` / 設定パネル / 主ボタンの字の色。
- 既存の`settingsSource.test.ts`に、既定値`theme: 'dark'`と、画面から変えてよい項目の`'theme'`を足す(手順どおり)。
- Rust:

```rust
// settings.rs
#[test]
fn 配色は_system_lightのほかはダーク() {
    for (value, expected) in [
        (json!("system"), ThemeMode::System),
        (json!("light"), ThemeMode::Light),
        (json!("dark"), ThemeMode::Dark),
        (json!("Light"), ThemeMode::Dark),
        (json!(1), ThemeMode::Dark),
    ] {
        assert_eq!(sanitize(&json!({ "theme": value })).theme, expected);
    }
}

// windows.rs(mod testsを作る)
#[test]
fn オーバーレイはいつもダーク_通常ウィンドウは設定どおり() {
    for theme in [ThemeMode::System, ThemeMode::Dark, ThemeMode::Light] {
        assert_eq!(window_theme(WindowMode::Overlay, theme), Some(Theme::Dark));
    }
    assert_eq!(window_theme(WindowMode::Normal, ThemeMode::System), None);
    assert_eq!(window_theme(WindowMode::Normal, ThemeMode::Dark), Some(Theme::Dark));
    assert_eq!(window_theme(WindowMode::Normal, ThemeMode::Light), Some(Theme::Light));
}
```

## B6. 実機で確かめること(STATUS.md §2に足す)

```md
**ライトテーマ**

- [ ] 設定の「配色」をライトにすると、すぐに画面とタイトルバーが一緒に明るくなる。ダークに戻しても同じ
- [ ] 「OSに合わせる」にして、Windowsの「アプリモード」を切り替えると、起動したまま付いてくる。
  「ダーク」「ライト」にしているときは付いてこない
- [ ] ライトのまま`Ctrl+Alt+K`で何度か行き来しても、オーバーレイは暗いまま(ぼかしの色味も)で、
  違う配色が一瞬も出ない。起動した直後と、ウィンドウの端を引っ張って大きさを変えているときも同じ
- [ ] ライトで、押したキーの黄色が離れて見ても分かる。記号の案内の光る枠・Shiftで変わるキー・アンロックの破線・
  ヒートマップ・主ボタン・修飾キーの印も読める。キーの下の厚み(影)が重く見えない
- [ ] ダークのままPDFに書き出しても、書き出しているあいだ画面が明るくちらつかない。PDFの色はダークでもライトでも同じ
```

## B7. 直すドキュメント

- ARCHITECTURE.md §6: ぼかしの行の「配色は暗い側に固定する」を「オーバーレイの配色は…」に。PDFの行の「`.print-sheet`の
  中だけで上書き」を「ライトの配色を使う」に。§B2の上の4行の理由を1行で足す。「押下は黄」の行に、ライトでは暗い縁を付けること
- DEVELOPMENT.md: テストの一覧。色のトークンを足すときは、ライトの値も決める、と書く
- README.md: 設定の説明に1文
- `windows.rs`の「画面は暗い配色だけで作ってある」のコメント

---

# C. 試作していないので、実装の段で確かめること

- **印刷中の`prefers-color-scheme`**(B): Chromiumは印刷のあいだライトとして扱うので、`change`が届いて画面が一瞬
  明るくなるかもしれない。起きたら、`matchMedia('print').matches`のあいだは`followColorScheme`の変化を無視する。
  PDFの中身は`.print-sheet`がいつもライトなので、どちらでも変わらない。
- **ウィンドウの配色からWebView2への伝わり方**(B): ソースを読んで確かめただけで、動かしてはいない。
  Linux版(WebKitGTK)では付いてこないことがあり得るが、使うのはWindowsなので、Linuxのためだけの処理は足さない。
- **`@theme static`の中の`var(--layer-palette-N)`**(A): そのまま`:root`に出る前提。Tailwindが値を展開するようなら、
  `--color-layer-N`も`@theme`の外の`:root`に出す(`bg-layer-N`のようなクラスは使っていない)。
- **見た目の値**: コントラストと色の差は計算だけ。実機で見て直すときは、上の表の条件(白との比3・字との比4.5・
  押下との差10)を保つ。
