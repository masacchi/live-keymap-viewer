# 設定の範囲と既定値を1か所から作る(設計)

[ROADMAP.md](../ROADMAP.md) §3の「設定の範囲と既定値を1か所から作る」の設計。生成のスクリプトは試作していない。
テストは`docs/design/tests/settingsSource.test.ts`と`settingsSourceGen.test.ts`(実装を始めるときに`tests/`へ移す)。

## 1. 目的

設定の範囲・既定値・画面から変えてよい項目の一覧は、画面(スライダーの範囲と、読み込むまでの表示)とRust(検証)の
両方で要る。手で2か所に書くと片方だけ直して食い違うので、1つの元から両方を作る。

動きは変えない。settings.jsonの形・既定値・範囲・画面の表示はそのままで、既存のテストも書き換えずに通る。

## 2. 決めたこと

| 決めたこと | 理由 |
|---|---|
| 元は`src/shared/settings.source.json` | Nodeだけで読め、テストからもそのままimportできる(YAMLやTOMLは依存が増える)。コメントは書けないので、値の理由は`note`に書いて生成物のコメントに出す。ただの`settings.json`にすると、利用者の設定ファイルと紛れる |
| スクリプトはNode(`scripts/gen-settings.mjs`、`npm run gen:settings`) | `npm run check`のテストからも呼ぶ。Nodeなら同じ処理をimportするだけで済み、検査がPythonに頼らない。既存の`gen-*.py`がPythonなのは、vial-guiのPythonのソースを読むため |
| 型(`Settings`のinterface / struct、enum、`Bounds`)は手書きのまま | 入れ子や一覧の型(`GrantedDevice[]` / `BTreeMap<String, Vec<String>>`)まで元に書くと、型を書くための言語をもう1つ作ることになる。説明のコメントも、画面とRustで書くことが違う。足し忘れは型チェックとテストで見つかる(§6) |
| 元に置くのは、両方で使うものだけ | `MIN_WINDOW_WIDTH` / `MIN_WINDOW_HEIGHT` / `MAX_LAYERS` / `CROP_*`などはRustにしか無く、食い違いようが無い。`settings.rs`に残し、画面でも要るようになったら元へ移す |
| 範囲は項目の中に`min` / `max`で書き、定数の名前は項目名から決める | 既定値と範囲が並び、既定値が範囲に入っているかをスクリプトが確かめられる。`overlayOpacity` → `OVERLAY_OPACITY_MIN`で、いまの名前にそのままなる |
| 生成物は`src/shared/settings.generated.ts`と`src-tauri/src/settings.generated.rs` | `*.generated.*`は手で直さない、という決まりがそのまま当てはまる。TSはBiomeの対象からも外れている |
| Rustは`include!`ではなくモジュール | エラーの場所も定義への移動も普通に効く。ファイル名に`.`があるので`#[path]`で指す。`#[rustfmt::skip]`を付け、整形の決まりをスクリプトに持ち込まない |
| 生成物はコミットし、食い違いはテストで見る | 検査の口を増やさない(§6)。`check`の中で作り直すと、検査が作業ツリーを書き換えてしまう |
| `engine/layerState.ts`の`DEFAULT_TAPPING_TERM`はそのまま | レイヤーの判定は設定を知らない(設定が無くても動く)。同じ値であることはテストで見る |
| `scripts/shots/preload.cjs`の値もそのまま | 撮影のために決め打ちにした値で、既定値を変えても絵が変わらない方がよい |

## 3. 元のファイル(全文)

`src/shared/settings.source.json`。並びは`Settings`と同じ。

```json
{
  "constants": {
    "DEFAULT_BOUNDS": {
      "type": "bounds",
      "value": { "x": 80, "y": 80, "width": 1180, "height": 620 },
      "note": "ウィンドウの位置と大きさの既定(論理ピクセル)。"
    },
    "LAYER_NAME_MAX_LENGTH": {
      "type": "usize",
      "value": 12,
      "note": "レイヤー名の長さの上限(文字数)。ツールバーやキーの色帯に収まるように。"
    }
  },
  "settings": {
    "mode": { "type": "enum", "rust": "WindowMode", "default": "normal", "renderer": false },
    "labelMode": { "type": "enum", "rust": "LabelMode", "default": "jis", "renderer": true },
    "normalBounds": { "type": "bounds", "default": "DEFAULT_BOUNDS", "renderer": false },
    "overlayBounds": { "type": "bounds", "default": "DEFAULT_BOUNDS", "renderer": false },
    "overlayOpacity": {
      "type": "float",
      "default": 0.82,
      "min": 0.2,
      "max": 1,
      "renderer": true,
      "note": "下限より薄くすると、操作パネルごと見えなくなって戻せなくなる。"
    },
    "overlayAutoFade": { "type": "bool", "default": true, "renderer": true },
    "overlayFadedOpacity": {
      "type": "float",
      "default": 0.2,
      "min": 0,
      "max": 0.8,
      "renderer": true,
      "note": "上限より濃いと薄くした意味が無い。薄くするのは図だけで操作パネルは残るので、下限は0でよい。"
    },
    "overlayBlur": { "type": "bool", "default": false, "renderer": true },
    "overlayHand": { "type": "enum", "rust": "OverlayHand", "default": "both", "renderer": true },
    "showLayerTriggers": { "type": "bool", "default": false, "renderer": true },
    "tappingTerm": {
      "type": "int",
      "default": 200,
      "min": 100,
      "max": 500,
      "renderer": true,
      "note": "長押しの判定時間(ms)。範囲はQMKのTAPPING_TERMとしてふつうに使われる幅、既定はQMKの既定値。"
    },
    "toggleShortcut": { "type": "string", "default": "Ctrl+Alt+K", "renderer": true },
    "keyHeatmap": { "type": "bool", "default": false, "renderer": true },
    "grantedDevices": { "type": "list", "default": [], "renderer": false },
    "layerNames": { "type": "map", "default": {}, "renderer": false }
  }
}
```

| `type` | 書く欄(`renderer`は必須、`note`は任意) | Rustに出す定数 |
|---|---|---|
| `enum` | `default`(小文字の値)、`rust`(Rustのenumの名前) | `DEFAULT_MODE: WindowMode = WindowMode::Normal` |
| `bounds` | `default`(`constants`の中の名前) | `DEFAULT_NORMAL_BOUNDS: Bounds = DEFAULT_BOUNDS` |
| `float` | `default`、要るなら`min`と`max`(両方) | `DEFAULT_*: f64`、`*_MIN` / `*_MAX: f64` |
| `int` | 同上(どれも整数) | `DEFAULT_*: i64`、`*_MIN` / `*_MAX: f64` |
| `bool` / `string` | `default` | `DEFAULT_*: bool` / `DEFAULT_*: &str` |
| `list` / `map` | `default`(空の`[]` / `{}`だけ) | 出さない(検証が空を返す) |

- `renderer`は、画面から変えてよいか(`RENDERER_SETTINGS_KEYS`に入れるか)。書き忘れを「変えられない」と
  読み替えると、画面で変えても戻るだけで原因が分からないので、必ず書かせる。
- `int`の範囲もRustでは`f64`にする。検証はJSONの数を`f64`で読み、範囲に収めてから丸めるため。
- `constants`の`type`は`bounds`と`usize`だけ(`usize`はTSではただの数)。

## 4. 生成物の形

次の2つがスクリプトの出力の全文(末尾は改行1つ)。

### `src/shared/settings.generated.ts`

```ts
// 自動生成ファイル — 直接編集しないこと。
// 生成元: src/shared/settings.source.json
// 再生成: npm run gen:settings

import type { Bounds, Settings } from './settings'

/** ウィンドウの位置と大きさの既定(論理ピクセル)。 */
export const DEFAULT_BOUNDS: Bounds = { x: 80, y: 80, width: 1180, height: 620 }
/** レイヤー名の長さの上限(文字数)。ツールバーやキーの色帯に収まるように。 */
export const LAYER_NAME_MAX_LENGTH = 12

/** 下限より薄くすると、操作パネルごと見えなくなって戻せなくなる。 */
export const OVERLAY_OPACITY_MIN = 0.2
export const OVERLAY_OPACITY_MAX = 1
/** 上限より濃いと薄くした意味が無い。薄くするのは図だけで操作パネルは残るので、下限は0でよい。 */
export const OVERLAY_FADED_OPACITY_MIN = 0
export const OVERLAY_FADED_OPACITY_MAX = 0.8
/** 長押しの判定時間(ms)。範囲はQMKのTAPPING_TERMとしてふつうに使われる幅、既定はQMKの既定値。 */
export const TAPPING_TERM_MIN = 100
export const TAPPING_TERM_MAX = 500

export const DEFAULT_SETTINGS: Settings = {
  mode: 'normal',
  labelMode: 'jis',
  normalBounds: DEFAULT_BOUNDS,
  overlayBounds: DEFAULT_BOUNDS,
  overlayOpacity: 0.82,
  overlayAutoFade: true,
  overlayFadedOpacity: 0.2,
  overlayBlur: false,
  overlayHand: 'both',
  showLayerTriggers: false,
  tappingTerm: 200,
  toggleShortcut: 'Ctrl+Alt+K',
  keyHeatmap: false,
  grantedDevices: [],
  layerNames: {}
}

/** 画面から変えてよい項目。ほかはRustが専用の手順で書く。 */
export const RENDERER_SETTINGS_KEYS = [
  'labelMode',
  'overlayOpacity',
  'overlayAutoFade',
  'overlayFadedOpacity',
  'overlayBlur',
  'overlayHand',
  'showLayerTriggers',
  'tappingTerm',
  'toggleShortcut',
  'keyHeatmap'
] as const satisfies ReadonlyArray<keyof Settings>
```

TSには項目ごとの`DEFAULT_*`は出さない(`DEFAULT_SETTINGS.項目`で足りる。`DEFAULT_TAPPING_TERM`は`engine/`にもあり紛れる)。
`./settings`とは互いにimportし合うが、生成物の側は型だけなので、実行時には循環しない。
一覧の並びは元の順になり、いまと変わるが、並びに意味を持たせて使っているところは無い。

### `src-tauri/src/settings.generated.rs`

```rust
// 自動生成ファイル — 直接編集しないこと。
// 生成元: src/shared/settings.source.json
// 再生成: npm run gen:settings

use super::{Bounds, LabelMode, OverlayHand, WindowMode};

/// ウィンドウの位置と大きさの既定(論理ピクセル)。
pub const DEFAULT_BOUNDS: Bounds = Bounds { x: 80, y: 80, width: 1180, height: 620 };
/// レイヤー名の長さの上限(文字数)。ツールバーやキーの色帯に収まるように。
pub const LAYER_NAME_MAX_LENGTH: usize = 12;

pub const DEFAULT_MODE: WindowMode = WindowMode::Normal;
pub const DEFAULT_LABEL_MODE: LabelMode = LabelMode::Jis;
pub const DEFAULT_NORMAL_BOUNDS: Bounds = DEFAULT_BOUNDS;
pub const DEFAULT_OVERLAY_BOUNDS: Bounds = DEFAULT_BOUNDS;
/// 下限より薄くすると、操作パネルごと見えなくなって戻せなくなる。
pub const OVERLAY_OPACITY_MIN: f64 = 0.2;
pub const OVERLAY_OPACITY_MAX: f64 = 1.0;
pub const DEFAULT_OVERLAY_OPACITY: f64 = 0.82;
pub const DEFAULT_OVERLAY_AUTO_FADE: bool = true;
/// 上限より濃いと薄くした意味が無い。薄くするのは図だけで操作パネルは残るので、下限は0でよい。
pub const OVERLAY_FADED_OPACITY_MIN: f64 = 0.0;
pub const OVERLAY_FADED_OPACITY_MAX: f64 = 0.8;
pub const DEFAULT_OVERLAY_FADED_OPACITY: f64 = 0.2;
pub const DEFAULT_OVERLAY_BLUR: bool = false;
pub const DEFAULT_OVERLAY_HAND: OverlayHand = OverlayHand::Both;
pub const DEFAULT_SHOW_LAYER_TRIGGERS: bool = false;
/// 長押しの判定時間(ms)。範囲はQMKのTAPPING_TERMとしてふつうに使われる幅、既定はQMKの既定値。
pub const TAPPING_TERM_MIN: f64 = 100.0;
pub const TAPPING_TERM_MAX: f64 = 500.0;
pub const DEFAULT_TAPPING_TERM: i64 = 200;
pub const DEFAULT_TOGGLE_SHORTCUT: &str = "Ctrl+Alt+K";
pub const DEFAULT_KEY_HEATMAP: bool = false;

/// 画面から変えてよい項目。ほかは専用の手順で書く。
pub const RENDERER_SETTINGS_KEYS: [&str; 10] = [
    "labelMode",
    "overlayOpacity",
    "overlayAutoFade",
    "overlayFadedOpacity",
    "overlayBlur",
    "overlayHand",
    "showLayerTriggers",
    "tappingTerm",
    "toggleShortcut",
    "keyHeatmap",
];

/// 既定値の全体。Settings::default()と同じことをテストで確かめる。
#[cfg(test)]
pub const DEFAULTS_JSON: &str = r#"{
  "mode": "normal",
  "labelMode": "jis",
  "normalBounds": { "x": 80, "y": 80, "width": 1180, "height": 620 },
  "overlayBounds": { "x": 80, "y": 80, "width": 1180, "height": 620 },
  "overlayOpacity": 0.82,
  "overlayAutoFade": true,
  "overlayFadedOpacity": 0.2,
  "overlayBlur": false,
  "overlayHand": "both",
  "showLayerTriggers": false,
  "tappingTerm": 200,
  "toggleShortcut": "Ctrl+Alt+K",
  "keyHeatmap": false,
  "grantedDevices": [],
  "layerNames": {}
}"#;
```

- `f64`の値は`DEFAULTS_JSON`の中でも小数点を付けて書く(serde_jsonは`1`と`1.0`を別の値と見る)。
- `use super::{…}`には`Bounds`と、`enum`の`rust`に書いた名前を、重複を除いて名前の順に並べる。
- `#[allow(dead_code)]`は付けない。`sanitize`で使い忘れた定数を、clippyの`-D warnings`で止めるため。

## 5. 触るファイル

### `scripts/gen-settings.mjs`(新規)

```js
/** 元(settings.source.jsonを読んだもの)から、2つの生成物の全文を作る。書き間違いは項目名を入れたErrorで止める。 */
export function generate(source) // → { ts: string, rust: string }
```

- 直接動かしたときだけ、元を読んで2つのファイルに書く(`process.argv[1]`と`fileURLToPath(import.meta.url)`を比べる)。
  テストがimportしただけで書き換わってはいけない。
- 確かめること: 知らない`type`・知らない欄・`renderer`が真偽値でない・既定値の型・`min`と`max`の片方だけ・
  `min > max`・既定値が範囲の外・`int`の小数・`bounds`の指す定数が無い・`enum`の`rust`が無い・`enum`の値が
  `/^[a-z]+$/`でない・`list` / `map`が空でない。値が`undefined`の欄は、書いていないのと同じに扱う。
- `note`は1行で、その項目の最初の定数の上に出す(TSは`/** … */`、Rustは`///`)。範囲の無い項目では、TSに定数が
  無いので`DEFAULT_SETTINGS`の中の行の上に`// …`で出す。
- 文字列に引用符・`\`・改行があれば止める(逃がし方は、要るようになってから決める)。

### `src/shared/settings.ts`

型はそのまま。`RENDERER_SETTINGS_KEYS`、`*_MIN` / `*_MAX`、`LAYER_NAME_MAX_LENGTH`、`DEFAULT_*`の手書きを消し、
次に置き換える。使う側のimport元は変わらない。

```ts
import { DEFAULT_SETTINGS, type RENDERER_SETTINGS_KEYS } from './settings.generated'

// 項目を足してもここを触らずに済むように、まとめて出す
export * from './settings.generated'

export type RendererSettingsKey = (typeof RENDERER_SETTINGS_KEYS)[number]
/** 切り替えのショートカットの既定(「既定に戻す」で使う)。 */
export const DEFAULT_TOGGLE_SHORTCUT = DEFAULT_SETTINGS.toggleShortcut
```

冒頭のコメントは次にする。`overlayFadedOpacity`の説明の範囲も、`OVERLAY_FADED_OPACITY_MIN`〜`MAX`と書く。

```ts
/**
 * 設定の型。**範囲・既定値・画面から変えてよい項目はsettings.source.jsonに書き**、`npm run gen:settings`で
 * settings.generated.tsとRustのsettings.generated.rsを作る(両方で同じ値を使うため)。
 *
 * 検証と保存はRustの側(src-tauri/src/settings.rs)。画面はRustが確認して返した値をそのまま使う。
 * 設定を足す手順はdocs/DEVELOPMENT.md「設定の項目を足す」。
 */
```

### `src-tauri/src/settings.rs`

元に移した定数(`OVERLAY_*` / `TAPPING_TERM_*` / `LAYER_NAME_MAX_LENGTH` / `DEFAULT_TOGGLE_SHORTCUT` /
`RENDERER_SETTINGS_KEYS` / `DEFAULT_BOUNDS`)を消し、`use`の後に次を置く。

```rust
/// 範囲・既定値・画面から変えてよい項目(src/shared/settings.source.jsonから作る)。
#[rustfmt::skip]
#[path = "settings.generated.rs"]
mod generated;
use generated::*;
```

検証の中に直に書いてある既定値を、定数にする。関数の分け方は変えない。

| いま | 直したあと |
|---|---|
| `map_or(0.82, … clamp(OVERLAY_OPACITY_MIN, 1.0))` | `map_or(DEFAULT_OVERLAY_OPACITY, … clamp(OVERLAY_OPACITY_MIN, OVERLAY_OPACITY_MAX))` |
| `map_or(0.2, … clamp(0.0, …))` | `DEFAULT_OVERLAY_FADED_OPACITY`、`OVERLAY_FADED_OPACITY_MIN` |
| `map_or(200, …)` | `DEFAULT_TAPPING_TERM` |
| `!= Some(&Value::Bool(false))` / `== Some(&Value::Bool(true))` | どちらも`flag(value.get("…"), DEFAULT_…)` |
| `mode` / `label_mode`の`if`、`overlay_hand`の`match` | すべての値を並べた`match`にし、`_ => DEFAULT_…` |
| `unwrap_or(DEFAULT_BOUNDS)` | `DEFAULT_NORMAL_BOUNDS` / `DEFAULT_OVERLAY_BOUNDS` |

```rust
/// 真偽値でなければ既定値。
fn flag(value: Option<&Value>, default: bool) -> bool {
    value.and_then(Value::as_bool).unwrap_or(default)
}
```

冒頭のコメントの「両方を直す」の段落は、「範囲と既定値はsrc/shared/settings.source.jsonから作る。検証そのものは
こちらだけが行う」に直す。

### そのほか

- `package.json`: `"gen:settings": "node scripts/gen-settings.mjs"`を足す。`check`は変えない。
- `SettingsPanel.tsx` / `OverlayControls.tsx`: 不透明度の`max={1}`を`OVERLAY_OPACITY_MAX`に、薄くしたときの`min={0}`を
  `OVERLAY_FADED_OPACITY_MIN`にする。直に書いたままだと、元を変えても画面だけ付いてこない。
- `biome.json`・`check-rust.mjs`・huskyとCIのファイルは変えない。

## 6. 食い違いを防ぐ検査

`npm run check`(コミット時とCI)のテストが、元から作り直した全文と、置いてあるファイルを比べる。文字列を作って
比べるだけなので軽い。Rustの生成物もここで見るので、Rustの検査が走らないコミットでも効く。

| 忘れたこと・間違えたこと | 止めるところ |
|---|---|
| 元を直して、作り直していない / 生成物を手で直した | `settingsSourceGen.test.ts`(作り直すコマンドを出す) |
| 元に足して、`Settings`のinterfaceに足していない(逆も) | 型チェック(`DEFAULT_SETTINGS: Settings`) |
| 元に足して、Rustの`sanitize`で使っていない | clippy(使っていない定数) |
| Rustのstructと元の項目が違う(`list` / `map`の足し忘れも) | §7のRustのテスト |
| 既定値が範囲の外 | スクリプトが作らずに止める |

コミット時の検査は作業ツリーを見るので、生成物をステージし忘れたものは手元では通る。CIで落ちる。

## 7. テスト

- `settingsSource.test.ts`: いまの既定値・範囲・項目の一覧から変わっていないこと。TSとRustの生成物が元と合うこと
  (スクリプトを通さずに確かめる)。
- `settingsSourceGen.test.ts`: 生成物が最新であること。項目を足したときの出かた。書き間違いで止まること。
- `settings.rs`の`mod tests`に足す(既存のテストは変えない):

```rust
#[test]
fn 既定の設定は_元に書いた既定値と同じ() {
    let source: Value = serde_json::from_str(DEFAULTS_JSON).unwrap();
    // 項目の過不足もここで分かる(structに足し忘れた・元に足し忘れた)
    assert_eq!(serde_json::to_value(Settings::default()).unwrap(), source);
    // 既定値そのものも検証を通る(ウィンドウの最小サイズや、使えるショートカットか)
    assert_eq!(sanitize(&source), Settings::default());
}

#[test]
fn 真偽値でない値は_項目ごとの既定値になる() {
    let settings =
        sanitize(&json!({ "overlayAutoFade": 0, "overlayBlur": 1, "keyHeatmap": null }));
    assert!(settings.overlay_auto_fade);
    assert!(!settings.overlay_blur);
    assert!(!settings.key_heatmap);
}
```

終わりの確認は`npm run check`と`npm run check:rust`。動きが変わらないので、実機で確かめることは無い。

## 8. 設定を1つ足す手順(DEVELOPMENT.md「設定の項目を足す」をこれに置き換える)

1. `src/shared/settings.source.json`に項目を書く(型・既定値・範囲・画面から変えてよいか)
2. `npm run gen:settings`で作り直す。生成物もコミットする
3. `src/shared/settings.ts`の`Settings`に型と説明を足す(選択肢なら、その型も)
4. `src-tauri/src/settings.rs`の`Settings`と`sanitize`に足す(選択肢ならenumも)。検証はこちらだけ。
   壊れた値は生成した`DEFAULT_*`に戻す。同じファイルの`#[cfg(test)]`にテストを足す
5. 画面では`useSettings.ts`の`settings`で読み、`update({ 項目: 値 })`で変える。コマンドは足さなくてよい。
   スライダーの範囲には生成した`*_MIN` / `*_MAX`を使う
6. ウィンドウに効かせるものなら`windows.rs`の`apply_settings`、撮影の画面にも出るなら`scripts/shots/preload.cjs`にも足す

項目を足すと、`tests/settingsSource.test.ts`の「いまの値から変えない」も落ちるので、そこにも1行足す。
既定値を意図せず変えたことに気付くための写しである。範囲や既定値を**変えるだけ**なら、1と2とこのテストで済む。

## 9. 直すドキュメント

- CLAUDE.md「守ること」
  - 「設定の範囲・既定値は…2か所にある」の行 → 「設定の範囲・既定値・画面から変えてよい項目は
    `src/shared/settings.source.json`に書き、`npm run gen:settings`で作り直す。型と検証は`settings.ts` / `settings.rs`に手で書く」
  - 「`*.generated.ts`は手で直さない(`scripts/gen-*.py`で…)」 → `*.generated.*`、`scripts/gen-*`
- DEVELOPMENT.md: §2のコマンドの表に`npm run gen:settings`。§4のテストの一覧に2つ。「設定の項目を足す」を§8に。
  「生成ファイルを作り直す」に`npm run gen:settings`(ネットワークは要らない)を足し、`*.generated.*`と書く
- ARCHITECTURE.md
  - §7の「検証の範囲はTSとRustの2か所にある」の項目を、「設定の範囲と既定値は元から作る。生成物を直さない」に
  - §6の`settings_update`の行の「(TSとRustの両方)」を「(元のJSONから両方に作る)」に
  - §6に、§2の理由(型は生成しない・元はJSON・食い違いはテストで見る)を1行で足す
- ROADMAP.md §3: この件の行を消す(確認の段で)
