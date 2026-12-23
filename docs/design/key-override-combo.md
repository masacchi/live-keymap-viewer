# Key Overrideを読んで出す / コンボが成立したら結果のキーを出す(設計)

§3(コンボ)は実装済み。§2(Key Override)は見送り([ROADMAP.md](../ROADMAP.md) §4)。

[ROADMAP.md](../ROADMAP.md) §3の2件。**§2と§3は別々に実装・コミットできる**(どちらが先でもよい。両方で使う
`outputNameFor`だけは、先に実装する方が足す)。試作はしていない。

| 件 | 節 | テスト(`docs/design/tests/`。実装を始めるときに`tests/`へ移す) |
|---|---|---|
| Key Override | §2 | `keyOverride.test.ts`、`keyOverrideView.test.tsx` |
| コンボの結果 | §3 | `comboFire.test.ts`、`comboFireView.test.tsx` |

ROADMAPの「`vial.ts`と`keyboardSession.ts`を分ける」が先に済んでいれば、下の「`hid/vial.ts`」は分けた先のファイルに
読み替える。テストは`@/hid/vial`からimportするので、そこから出し続ける。

## 1. 一次ソースで確かめたこと

RMKはタグ`rmk-v0.8.3`、vial-qmkはブランチ`vial`、vial-guiは`main`のソースを取って読んだ。

- **RMK v0.8.3はKey Overrideに対応していない。** 枠の数を0に決め打ちで答える(`host/via/vial.rs`の
  `TODO: Support dynamic key override`)。取得の要求には32バイトを0で埋めて返す(statusの位置も0なので成功に見える)。
  RMKには似た働きの`fork`があるが、Vialからは読めない。
- **そのため、手元のCornix LPでは§2の表示は何も出ない。** `reference/Cornix_設定_LT.vil`の`key_override`も空の配列で、
  枠が0という答えと合う。効くのは、vial-qmkのキーボードと、対応したあとのRMKである。
- **コンボの猶予時間(qsid 2)は、vial-qmkもRMKも答える。** どちらも既定は50ms(`process_combo.h`の`COMBO_TERM`、
  RMKの`CombosConfig`)。`.vil`の値も50で、読める見込みが高い(実機では未確認)。
- 猶予時間の数え方は違う。vial-qmkは構成キーを押すたびに数え直し(`COMBO_STRICT_TIMER`を付けないビルド)、
  RMKは最初に押したキーから数える(`held_buffer`の先頭のタイムアウト)。2つのキーなら同じになる。
- コンボはどちらも長押しの判定より前に処理される(vial-qmkは`pre_process_record_quantum`、RMKは`process_inner`の
  `process_combo`)。長押しがまだ決まっていないLTのレイヤーには入っていない状態のキーコードで比べる。

### PROTOCOL.mdに足す文面

§3の表に次の行を足す(1行目は§2、2行目は§3の実装で)。

```md
| Key Overrideの取得 | `[0xFE, 0x0D, 0x05, idx]` | `data[0]`=status(0が成功。枠の外は0xFF)、`data[1..6]` = u16 **LE** ×3 = きっかけのキー・出るキー・効くレイヤー(ビット)、`data[7]`=押しているべきモディファイア、`data[8]`=押していてはいけないモディファイア、`data[9]`=効いているあいだ消すモディファイア、`data[10]`=options。数は`[0xFE, 0x0D, 0x00]`の`data[2]` | `vial.c`の`dynamic_vial_key_override_get`、`vial.h`の`vial_key_override_entry_t`、`key_override.py` |
| コンボの猶予時間 | `[0xFE, 0x0A, 2, 0]` | `data[0]`=status、`data[1..2]` = u16 LE(ms) | `qmk_settings.c`(qsid 2 = `combo_term`)、RMKの`SettingKey::ComboTimeout` |
```

§3に「Key Override」の小見出しを足す(§2の実装で)。

```md
### Key Override

モディファイアは8ビットで、下位4ビットが左のCtrl・Shift・Alt・Win、上位4ビットが右の同じ順(キーコードの中の5ビットの
表し方とは違う)。左右の両方が立っていれば、どちらか片方を押せばよい。optionsのビット:

| ビット | 意味 |
|---|---|
| 0 / 1 / 2 | 効き始めてよい時(きっかけのキーを押した / モディファイアを押した / 禁じたモディファイアを離した) |
| 3 | 押しているべきモディファイアは、どれか1つでよい(無ければ全部) |
| 4 / 5 | 終わったあとにきっかけのキーを出し直さない / ほかのキーを押しても終わらない |
| 7 | この枠がオン |

きっかけのキーは、押したキーのキーコード全体と比べる(`process_key_override.c`)。LTやMTの中のキーとは一致しない。
きっかけが0なら、モディファイアだけで効く。レイヤーは、押したキーのキーコードが決まったレイヤーで見る。
**RMK v0.8.3は対応していない**: 数は0と答え、取得の要求には0で埋めて返す。
```

§11の表に次の行を足す(§2の実装で)。

```md
| Key Override | `KEY_OVERRIDE_ENABLE`を付けたビルドで、枠は4〜32(EEPROMの大きさで決まる) | 未対応。枠の数は0、取得は0で埋めた応答 |
```

## 2. Key Overrideを読んで出す

### 2.1 目的

「Shift + BSでDelが出る」のような設定は、キーマップを見ても分からない。中身を読んで、キーの説明(ツールチップ)・
PDF・`keymap.json`に出す。いま効いているかの判定はしない。

### 2.2 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| 枠を全部読む。枠が0なら1回も読まない | キーマップから参照されないので、使っている枠は読まないと分からない(コンボと同じ)。空の枠で打ち切ると、途中を空けて使っている設定を落とす。vial-qmkで最大32往復、USBの1往復を数msとして0.1秒ほど。**Bluetoothで動くのはRMKで、枠が0なので往復は増えない** |
| 出すのは、オン・いまあるレイヤーのどれかで効く・きっかけがある、の3つを満たす枠だけ | ほかは押しても何も起きない。出るキーが0の枠は「そのキーを効かなくする」設定なので残す |
| **説明に出すのは、きっかけのキーだけ** | 知りたいのは「このキーを押したら何が変わるか」。出るキー(Del)の側に書くと、そのDelキーに条件が付いているように読める。モディファイアの側に書くと、すべてのShiftに全部が並ぶ |
| きっかけがモディファイアだけなら、そのモディファイアのキーに出す | ほかに出すところが無い |
| LT・MT・Tap Danceの中のキーには出さない | ファームが一致とみなさない(§1)。コンボの説明は中のキーにも出しているので、同じ書き方にすると間違える |
| 書き方は`Shift + BS → Del`。条件はうしろの括弧に、レイヤー・禁じたモディファイア・残るモディファイアの順 | コンボ(`A + S → Esc`)とそろえる。ふつうの設定では括弧が付かず、短いまま読める |
| 左右は、片方だけのときに書く(`左Shift`) | 反対側では効かないため。両方なら書かなくてよい |
| きっかけのモディファイアを消さない設定なら「Shiftは残る」と書く | 実際に出るのがShift+Delになり、結果が違う |
| optionsのビット0〜2・4・5は出さない | 効き始める・終わる細かい時の違いで、何が出るかは変わらない |
| 設定は足さない | ツールチップとPDFに出るだけで、使っていなければ何も出ない |

### 2.3 型と関数

`keycodes/dynamicEntries.ts`:

```ts
/** Key Override。モディファイアは8ビット(下位4ビットが左のCtrl・Shift・Alt・Win、上位が右)。 */
export interface KeyOverrideEntry {
  /** キーボードの中の番号。 */
  index: number
  /** きっかけのキー。0ならモディファイアだけで効く。 */
  trigger: number
  /** 出るキー。0なら何も出ない。 */
  replacement: number
  /** 効くレイヤー(昇順)。いまあるレイヤーすべてならnull。 */
  layers: number[] | null
  triggerMods: number
  negativeMods: number
  suppressedMods: number
  /** triggerModsのどれか1つでよいか(falseなら全部)。 */
  anyMod: boolean
}

/** 応答のstatusのあとの10バイトをほどく。使っていない枠(§2.2)はnull。 */
export function decodeKeyOverride(index: number, data: Uint8Array, layerCount: number): KeyOverrideEntry | null
/** このキーコードのキーの説明に出すか。 */
export function keyOverrideTriggeredBy(entry: KeyOverrideEntry, raw: number): boolean
/** 1行の文にする。きっかけはkeyName、出るキーはoutputNameで引く。 */
export function formatKeyOverride(
  entry: KeyOverrideEntry,
  keyName: (raw: number) => string,
  outputName: (raw: number) => string
): string
```

- レイヤーは`layerCount`までのビットだけを見る。Vialの「Enable all」は16個全部を立てるので、そのまま並べると
  無いレイヤーまで出る。
- `keyOverrideTriggeredBy`: `trigger`があれば`raw === trigger`。無ければ`raw`が`0xE0`〜`0xE7`で、`triggerMods`の
  `raw - 0xE0`番目のビットが立っているとき(並びが同じ)。
- モディファイアの名前はCtrl・Shift・Alt・Winの順。`triggerMods`は` + `(`anyMod`なら`か`)、括弧の中は`・`でつなぐ。
- 「残る」のは`triggerMods & ~suppressedMods`。名前の付け方は同じで、片側だけ残れば`左Shiftは残る`になる。

`keycodes/labels.ts`:

```ts
/** 出るキーの名前。モディファイア付きなら付けて書く(「Ctrl+C」)。Shift+印字キーは出る文字のまま(「!」)。 */
export function outputNameFor(mode: LabelMode, ctx: LabelContext): (raw: number) => string
```

`keyNameFor`はCtrl+Cを「C」と出す。置き換え後のキーではモディファイアが要点になるので、別の関数にする。
`keyNameFor`を変えないのは、マクロの説明が変わり、いまのテストが落ちるため。`kind`が`mods`で`baseLabel`の`sub`が
あれば`${sub}+${main}`、ほかは`keyNameFor`と同じ。

### 2.4 触るファイル

| ファイル | 変更 |
|---|---|
| `hid/constants.ts` | `DYNAMIC_VIAL_KEY_OVERRIDE_GET = 0x05` |
| `hid/vial.ts` | `getKeyOverrides(transport, count, layerCount): Promise<KeyOverrideEntry[]>`(`getCombos`と同じ形。statusが0でない枠は飛ばす)。`KeyboardSnapshot.keyOverrides: KeyOverrideEntry[]`、`CachedKeymap.keyOverrides?`。`loadKeyboard`と`reloadKeymap`でコンボの次に読み、`toCachedKeymap`・`loadCachedKeyboard`(無ければ`[]`)・`keymapUnchanged`に足す |
| `hid/mockTransport.ts` | 下の「モックの応答」 |
| `keycodes/labels.ts` | `LabelContext.keyOverrides?: readonly KeyOverrideEntry[]`。`labelForKeycode`で、コンボの行のあとに`Key Override: …`を足す。`baseLabel`の中で内側のキーを引くとき(`mods` / `modTap` / `layerTap` / `tapDance`)は、`keyOverrides`を外した`ctx`を渡す |
| `components/KeyboardView.tsx`、`hooks/useKeymapGuide.ts` | `labelContext`に`keyOverrides`を足す(2か所にある) |
| `components/PrintSheet.tsx` | 最後のページに、コンボ・マクロと並べて出す。`lastPage`の条件にも入れる |
| `lib/keymapExport.ts` | `keyOverrides`(キーコードは`nameOf`で名前に、ほかはそのまま)。形は項目が増えるだけなので版は1のまま |
| `messages.ts` | `print.keyOverrides: 'Key Override(モディファイアとの組み合わせ)'` |

`KeyCap`は変えない(`label.description`の文字列が長くなるだけで、メモ化にも影響しない)。

**モックの応答**: `MockOptions.keyOverrides?: ReadonlyArray<readonly [number, number, number, number, number, number, number]>`
(きっかけ・出るキー・レイヤー・`trigger_mods`・`negative_mod_mask`・`suppressed_mods`・options。既定は枠が無い)。

- 数: `[0xFE, 0x0D, 0x00]`の`data[2]`に枠の数。`firmware: 'rmk'`なら、渡されていても0
- 取得: 0で埋めてから`00 | trigger lo hi | replacement lo hi | layers lo hi | mods neg supp opt`。枠の外は`data[0] = 0xFF`で
  残りは0。`firmware: 'rmk'`なら32バイト全部を0

### 2.5 テスト

- `keyOverride.test.ts`: 読む枠とバイト並び / 使っていない枠を除く / 枠が0・RMKなら読まない / 読み直しとキャッシュ /
  文の形 / 説明を出すキーと出さないキー / `keymap.json`
- `keyOverrideView.test.tsx`: 図のツールチップ / PDFの最後のページ(使っていなければ見出しも出ない)

### 2.6 直すドキュメント

- PROTOCOL.md: §1の文面(Key Overrideの分)。`### マクロとコンボ`の「どちらも、キーの説明…」にKey Overrideを足す
- ARCHITECTURE.md §6: 「マクロは…コンボは枠を全部読む」の行にKey Overrideを足し、§2.2の「きっかけのキーだけ」
  「LTの中のキーには出さない」の理由を1行にして足す
- STATUS.md §3: 「コンボとマクロは中身を読んで」を「コンボ・マクロ・Key Overrideは」にし、
  「RMK v0.8.3はKey Overrideに対応していないので、Cornix LPでは何も出ない」を足す。§4の「Key Overrideの表示」の行は消す
- README: 「キーにポインタを乗せたときの説明」の行に足す。DEVELOPMENT.md: テストの一覧に2行

STATUS.md §2に足す文面:

```md
- [ ] Cornix LPで、読み込みの時間が前の版と変わらず、PDFの最後のページに「Key Override」の見出しが出ない(RMKは枠が0)
- [ ] (vial-qmkのキーボードがあれば)VialのKey OverridesでShift + BS → Delを作って読み直すと、BSの説明に
  「Key Override: Shift + BS → Del」と出る。オフにすると消える
```

## 3. コンボが成立したら結果のキーを出す

### 3.1 目的

S + DでEscが出るコンボを打っても、図ではSとDが光るだけで、Escが出たことは分からない。構成キーがそろったら、
結果のキーを短く見せる。

### 3.2 決めたことと理由

| 決めたこと | 理由 |
|---|---|
| **結果は、構成キーのキーキャップの中に出す**(文字を結果に入れ替え、下に小さく「コンボ」) | 長押し中のキーがレイヤー名に変わるのと同じ見せ方で、新しい形を覚えなくてよい。キーを動かさず、図の範囲も変えない。間に重ねるラベルや結ぶ線は、離れたキーだと無関係なキーに重なり、片手だけの表示では切れる。図の縁に出すと、どのキーの話か分からない |
| 構成キーすべてに同じ結果を出す | どれか1つに出すと、どのキーが選ばれるかの規則が要る。片手だけの表示でも、見えている側に必ず出る |
| 色は黄だけ。押しているあいだは押下の塗りのまま、離したあとは黄の枠 | 色相はレイヤーだけ、押下は黄(ROADMAP §2)。塗りは押している、枠だけは押していない、と分かれる |
| そろってから最短800ms出す。構成キーのどれかを押しているあいだは出し続ける | コンボは0.1秒ほどで離すことが多く、押しているあいだだけだと読めない。ファームも、構成キーを全部離すまで結果のキーを押したままにする |
| 構成キーを押し直したら、すぐやめる | 次に打った文字が、前の結果に隠れてしまう |
| **判定はエンジン(`LayerEngine`)の中で行い、`LayerSnapshot.combos`に載せる** | 押した時刻もキーコードもエンジンが持っている。消す時刻も、長押しの確定に使っているタイマー(`nextDecisionAt` / `advance`)にそのまま乗る。画面のフックで判定すると、もう1回描き直しが要り、2つの知らせがまとめて描かれたときに成立を見落とす |
| **レイヤーの判定には影響させない** | 近似なので、間違えたときに図全体が違うレイヤーになる方が困る。結果が`MO(1)`でもレイヤーは変えず、「MO1」と出すだけ |
| 比べるのは、押した瞬間の、決まっていない長押しを除いたキーコード(`HeldKey.comboRaw`) | ファームは長押しの判定より前にコンボを見る(§1)。エンジンの`keycode`はHold On Other Key Pressだと先に上のレイヤーで解決するので、LTを含むコンボが成立しなくなる |
| 最初に押したキーから最後のキーまでが、猶予時間(ちょうどを含む)に収まれば成立 | RMKの数え方。vial-qmkとは3つ以上のキーでだけ違い、こちらの方が短く、出し過ぎない側になる |
| キーを共有するコンボは、キーの多い方を取る。同数なら番号の若い方 | どちらのファームも長い方を優先する。同数のときの扱いはファームで違うので、決めてあるだけ |
| 猶予時間は、使っているコンボがあるときだけ読む。読めないか0なら50ms | コンボを使っていなければ往復を増やさない(使っていても1往復)。50msは両ファームの既定 |
| 設定`showCombos`を足す。**既定はオン** | コンボを使っていない人には何も変わらない。使っている人には、これが無いと打った結果が見えない。推測が外れるのが気になる人のために、オフにできる。何も保存しないので、打鍵を残すものには当たらない |
| オフでも判定は続け、描くところ(`KeyboardView`)で止める | 設定をセッションまで通さずに済む。コンボの数は多くて32で、押下が変わったときに数えるだけ |
| オーバーレイを薄くしているあいだは、濃く戻さない | 薄くするのはふだんの入力の邪魔をしないため。コンボのたびに濃くなると、ちらつく(「隠す」なら見えない) |

### 3.3 近似の限界

- **押下を読む流れは重くならない。** USBでは押下が変わったときだけ届き、コンボが増やすのは、そのときの比較と、
  消すときの知らせ1回(描き直すのは構成キーだけ)。
- **Bluetooth**は450msごとにしか読めず、押した時刻は読んだ時刻になる。1回で一緒に読めたキーは、ずらして押していても
  そろったとみなす(速く続けて打っただけのS、Dが、読んだ瞬間に重なっていれば出る)。そろえて押しても、あいだに
  読み取りが入れば成立しない。20msずれなら20 / 450で4%ほど。次の読み取りまでに押して離したコンボは見えない。
  猶予時間を読む間隔に合わせて延ばすと、続けて打っただけのキーまで拾うので、延ばさない。
- 構成キーのあいだにほかのキーを押すとファームでは成立しないが、そこは見ない。ファームの中でだけオフにした
  コンボ(`QK_COMBO_OFF`)や、`keyboard.toml`でレイヤーを限ったコンボ(Vialの応答に出ない)も分からない。
- LTを含むコンボでは、図がLTのレイヤーに切り替わることがある(レイヤーの判定は変えないため)。

### 3.4 型と関数

`engine/comboTracker.ts`(新規。純粋な関数だけ):

```ts
/** 猶予時間を読めないときの値(ms)。vial-qmkもRMKも既定は50。 */
export const DEFAULT_COMBO_TERM = 50
/** そろってから、最短で出しておく時間(ms)。 */
export const COMBO_SHOW_MS = 800

/** 判定に使う、押しているキー(HeldKeyの一部)。 */
export interface ComboKey { comboRaw: number; pressedAt: number }

/** 出しているコンボ。 */
export interface ShownCombo {
  index: number
  output: number
  /** 構成キーの物理キー(`row,col`)。ComboEntry.keysの順。 */
  keys: readonly string[]
  /** そろった時刻(最後に押した構成キーの時刻)。 */
  firedAt: number
  /** 消す時刻。構成キーのどれかを押しているあいだはnull。 */
  until: number | null
}

export function updateShownCombos(input: {
  shown: readonly ShownCombo[]
  held: ReadonlyMap<string, ComboKey>
  combos: readonly ComboEntry[]
  termMs: number
  now: number
}): readonly ShownCombo[]
```

`updateShownCombos`の手順(変わらなければ`shown`をそのまま返す):

1. いまそろっているコンボを出す。構成キーそれぞれに`comboRaw`が同じ別々の押しているキーがあり、`pressedAt`の最大 − 最小が
   `termMs`以下のもの。キーの多い順(同数は番号順)に取り、もう使った物理キーを含むものは捨てる
2. `shown`から外す: 構成キーが`firedAt`より後に押し直されたもの / 1の中に、キーを共有して**`firedAt`がより新しい**ものがあるもの
3. 残ったものの`until`を決める。`firedAt`以前から押している構成キーがあれば`null`、無ければ`firedAt + COMBO_SHOW_MS`。
   `until <= now`なら外す
4. 1のうち、残ったものとキーを共有しないものを足す。3つのコンボから1つ離したときに、残り2つのコンボへ戻らないのは
   この条件のため

`engine/layerState.ts`:

- `LayerEngineConfig.combos?: readonly ComboEntry[]`(既定`[]`)、`comboTerm?: number`(既定`DEFAULT_COMBO_TERM`。
  `tappingTerm`と同じく`undefined`を渡されても既定にする)
- `HeldKey.comboRaw: number`。`pressKey`の**先頭**(ほかのキーを`interrupted`にする前)で
  `this.resolveRaw(row, col, this.computeActiveLayers()).raw`を取っておく。`settlePending`では変えない
- `LayerSnapshot.combos: readonly ShownCombo[]`。`update`と`advance`の最後(`settlePending`のあと)で更新する
- `nextDecisionAt`は、`until`のうち一番早いものも含める。説明のコメントも「長押しの確定とコンボの表示の終わり」に直す
- `reset`で空にし、`inheritFrom`で引き継ぐ

### 3.5 触るファイル

| ファイル | 変更 |
|---|---|
| `hid/constants.ts` | `QSID_COMBO_TERM = 2` |
| `hid/vial.ts` | `getComboTerm(transport): Promise<number \| null>`(`getTappingTerm`と同じ形。0もnull)。`KeyboardSnapshot.comboTerm: number \| null`、`CachedKeymap.comboTerm?: number \| null`。`loadKeyboard`と`reloadKeymap`で`combos.length > 0`のときだけ読み、`toCachedKeymap`・`loadCachedKeyboard`(無ければ`null`)・`keymapUnchanged`に足す |
| `hid/mockTransport.ts` | `MockOptions.comboTerm?: number`。qsid 2に`00 lo hi`、残りは0xFFで答える。無ければ答えない(`data[0]`が0xFF) |
| `session/keyboardSession.ts` | `install`で`combos`と`comboTerm: snapshot.comboTerm ?? undefined`をエンジンに渡す。`signatureOf`に出しているコンボ(`index:firedAt`)を足す(押下が変わらずに消えるときも知らせるため)。タイマーは`scheduleDecision`のまま |
| `components/KeyboardView.tsx` | `showCombos?: boolean`(既定`true`)。`layers.combos`から物理キー → 出るキーの名前(`outputNameFor`)の対応を`useMemo`で作り、`KeyCap`に`combo={…}`(文字列か`undefined`)で渡す。**`ShownCombo`のまま渡さない**(配列を持つのでメモ化が効かない) |
| `components/KeyCap.tsx` | `combo?: string`。あれば長押し中と同じ2行の形で、主文字に結果(`fitMain(combo, room, 15)`)、補足に「コンボ」。Shift側の文字と色帯は出さず、`swapShift`も止める。長押し中の表示(`holding`)より優先する。クラス`key-combo`を付ける。ツールチップは変えない(どのコンボかはもう書いてある) |
| `styles.css` | 下のCSSを、状態の並びの`.key-shifted`のあと、`.key-pressed`の前に置く(押しているあいだは押下の塗りが勝つ) |
| `App.tsx` | `KeyboardView`と`SettingsPanel`に`showCombos={settings.showCombos}` |
| `components/SettingsPanel.tsx` | `showCombos?: boolean`を`hand`と同じく**別のprop**で受け、渡されたときだけ「キーの判定」の節の最後にチェックボックスを出す(形は`showLayerTriggers`と同じ。変えたら`onChange({ showCombos })`)。`settings`の`Pick`に足すと、パネルを描くほかのテスト(これから移す設計のテストも含む)がすべて型チェックで落ちる |
| 設定 | `settings.source.json`の`showLayerTriggers`の次に`"showCombos": { "type": "bool", "default": true, "renderer": true }`。残りの手順はDEVELOPMENT.md「設定の項目を足す」。Rustのテストでは、無い・真偽値でないなら`true`、`false`は残ることを見る |

```css
/*
 * 成立したコンボの構成キー。離したあともしばらく結果を出すので、押下(塗り)と分かれるように枠だけを黄にする。
 * 透過のキーでも、結果の文字は薄くしない
 */
.key-combo .cap {
  stroke: var(--color-press);
  stroke-width: 3;
}

.key-combo .main,
.key-combo .sub {
  opacity: 1;
}
```

文言(`messages.ts`):

```ts
// keyCap
combo: 'コンボ',
// settings
showCombos: 'コンボの結果をキーに出す',
showCombosHint:
  '同時に押すキーがそろったら、出るキー(Escなど)をそのキーの中に短く出します。押したタイミングからの推測なので、実際の入力とずれることがあります(Bluetoothでは特に、出なかったり、続けて打っただけで出たりします)',
```

### 3.6 テスト

- `comboFire.test.ts`: 猶予時間の境目 / 重なるコンボ / 出しておく時間と、押し直し・打ち直し / エンジンへのつなぎ
  (長押しの3つの判定のしかた、タイマー、引き継ぎ、レイヤーを変えないこと) / qsid 2を読む条件 /
  デスクトップ版のセッションで、押下の知らせが無くても消えること
- `comboFireView.test.tsx`: 構成キーに結果が出て、図の範囲とキーの数が変わらない / 離したあと / 設定でオフ /
  描き直すのは構成キーだけ / 設定パネルの文言と既定

いまのテストで直すのは、`tests/settingsSource.test.ts`の既定値と一覧に1行ずつ足すことだけ(設定を足すときの決まった手順)。

### 3.7 直すドキュメント

- PROTOCOL.md: §1の文面(qsid 2)。`### マクロとコンボ`の最後の「コンボが成立したかは判定しない」を、
  「コンボが成立したかは、押した時刻から推測して図に出す(ARCHITECTURE.md §4)」に直す
- ARCHITECTURE.md: §3の表に`comboTracker.ts`。§4の「レイヤーの判定」のあとに、§3.2の判定の規則を短く書く。
  §6に「結果は構成キーの中に出す」「判定はエンジンの中、レイヤーには影響させない」の2行
- README: 図の見方の表に「黄の枠と『コンボ』」、設定の一覧に1行。DEVELOPMENT.md: テストの一覧に2行

STATUS.md §3の「Combo / Key Override / One Shot / TTは再現していない」の項は、コンボの部分を次にする。

```md
- **コンボが成立したかは推測。** 構成キーが猶予時間(キーボードから読む。読めなければ50ms)のうちにそろったら、
  結果のキーを出す。実際の入力とずれることがある: Bluetoothでは450msごとにしか読めないので、短く打ったコンボは
  出ず、続けて打っただけのキーがそろったと見えることがある。結果がレイヤーのキーでも、図のレイヤーは変えない。
```

STATUS.md §2に足す文面(Cornix LPには今コンボが無いので、Vialで作ってから確かめる):

```md
**コンボの結果(Vialで「S + D → Esc」「J + K → Ctrl+C」を作り、「キーマップを読み直す」を選んでから)**

- [ ] USBでSとDを同時に押すと、両方のキーが「Esc」と「コンボ」に変わる。すぐ離しても1秒弱は黄色い枠で残り、元に戻る
- [ ] ふだんの速さで文章を打って、S・Dを続けて打っただけのときに出ない。出るなら、実際にもEscが入っているかを見る
- [ ] コンボの直後にSだけを押すと、すぐ「S」に戻る
- [ ] VialのQMK SettingsでComboの時間を200msにして読み直すと、少しずらして押しても出る(猶予時間を読めている)
- [ ] オーバーレイの片手だけの表示で、左右にまたがるコンボを打つと、見えている側のキーに結果が出る
- [ ] ログの`遅れ:`の行の`応答から反映`・`反映から描画`が、前の版と変わらない
- [ ] Bluetoothで、押したまま0.5秒ほど待つと結果が出る。ふつうに打って、間違って出る回数が気になるほど多くないか
```
