/**
 * 画面に出す文言。
 *
 * 部品ごとに散らばっていると、同じことを違う言葉で言ってしまう(「キーマップ再読み込み」と
 * 「読み直す」が混ざる、など)うえ、言い回しを直すときに探し回ることになる。ここに集めて、
 * 部品は`messages.toolbar.settings`のように引く。値の入る文言は関数にする。
 *
 * ここに置くもの:
 *   - 画面の部品の文言(ボタン・見出し・説明・ツールチップ・読み上げ用の名前)
 *   - 接続まわりで、そのまま画面に出す案内(「応答するインターフェースを確認中」など)
 * 置かないもの:
 *   - キーの表示名(keycodes/labels.tsの表。JIS / USで引き分ける表そのものが文言の置き場)
 *   - 通信や定義の形式が壊れていたときの細かいエラー(hid/・layout/)。原因の説明と切り離せないので、
 *     起きた場所に書く
 *
 * 多言語にはしない(日本語だけ)。したくなったら、この形のまま別の言語の表を足せる。
 * どこからでも読めるように、このファイルは何もimportしない。
 *
 * ## 書き方
 *
 * - **文はですます調**(「〜します」「〜できます」「〜してください」)。説明・ツールチップ・
 *   エラーの案内など、文の形をしているものはすべてこちら
 * - **ラベルは体言止めのまま**(ボタン・見出し・状態・チップ・単位)。「接続中…」「濃さ」
 *   「長押し中」のような短いラベルまで丁寧にすると、かえって読みにくい
 * - **「押す」はキーボードのキーにだけ使う。**マウス操作は「クリック」「選ぶ」。
 *   このアプリは画面の中にもキーが並ぶので、混ざると何を押すのか分からなくなる
 * - **日本語と英数字のあいだに半角スペースを入れない**(「Ctrl+Alt+Kでも」「L0の濃さ」)。
 *   キーやレイヤーの名前と言葉をつなぐときは`joinWords`を使う。名前が英語同士なら空白を入れ、
 *   日本語が隣り合うなら詰める(「Space長押し」「L2記号」「L2 Sym」)
 * - 専門用語(matrix stateなど)はそのまま出さない。画面では起きていることの言葉にする
 * - **硬い言い回しを避ける。**「アンロックが要る」→「アンロックが必要です」、
 *   「効いている」→「押されています」のように、ふだん使う言葉で書く
 */

/** 日本語(かな・漢字・全角の記号)か。 */
const JAPANESE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/

/**
 * 2つの語をつなぐ。境目のどちらかが日本語なら詰め、どちらも英数字などなら半角スペースを挟む。
 * キーやレイヤーの名前は英語のことも日本語のこともあるので(「Space」「かな」「記号」「Sym」)、
 * 決め打ちの空白ではつながない。
 */
export function joinWords(first: string, second: string): string {
  if (!first) return second
  if (!second) return first
  const glued = JAPANESE.test(first.slice(-1)) || JAPANESE.test(second.slice(0, 1))
  return glued ? `${first}${second}` : `${first} ${second}`
}

export const messages = {
  status: {
    idle: '未接続',
    connecting: '接続中…',
    loading: 'キーマップを読み込み中…',
    unlocking: 'アンロック中…',
    ready: '接続済み',
    error: 'エラー',
    reloading: '読み直し中…',
    stalled: '応答待ち…',
    stalledHint: '応答が途切れています。省電力で一瞬詰まることがあり、少し待つと戻ります',
    roundTrip: (ms: number) => `(往復${ms}ms)`,
    edited: 'Vialの変更を反映しました',
    editedHint: 'キーボードのキーマップが変わっていたので、読み直して図に反映しました'
  },

  deviceMenu: {
    reload: 'キーマップを読み直す',
    exportPdf: 'キーマップをPDFに書き出す',
    copyImage: '図を画像でコピー',
    saveImage: '図をSVGに書き出す',
    showHeatmap: 'ヒートマップを表示',
    hideHeatmap: 'ヒートマップを隠す',
    disconnect: '切断'
  },

  /** 図を画像でコピーする・SVGに書き出すの知らせ。 */
  image: {
    copied: '図をコピーしました。チャットや文書に貼り付けられます',
    copyFailed: '図をコピーできませんでした。詳しくはログ(設定の「このアプリ」)を見てください',
    saved: (path: string) => `SVGに書き出しました(${path})`,
    saveFailed: 'SVGに書き出せませんでした。詳しくはログ(設定の「このアプリ」)を見てください'
  },

  /** ヒートマップを図に重ねているあいだ、図の上に出す帯。 */
  heatmap: {
    showing: (total: number, since: Date) =>
      `ヒートマップ: ${since.getFullYear()}/${since.getMonth() + 1}/${since.getDate()}から${total.toLocaleString()}回。よく押すキーほど濃く塗っています`,
    showingLayer: (layer: string, total: number, since: Date) =>
      `ヒートマップ(${layer}): ${since.getFullYear()}/${since.getMonth() + 1}/${since.getDate()}から${total.toLocaleString()}回。よく押すキーほど濃く塗っています`,
    scope: { label: '数える範囲', all: '全部', layer: '表示中のレイヤー' },
    hands: (left: number) => `左手${left}% / 右手${100 - left}%`,
    unused: (count: number) => `使っていないキー${count}個(破線)`,
    unknown: (count: number) =>
      `ほかに、レイヤーが分からない${count.toLocaleString()}回(前の版で数えたもの)`,
    hide: '隠す',
    saveCsv: 'CSVに書き出す',
    saved: (path: string) => `CSVに書き出しました(${path})`,
    saveFailed: 'CSVに書き出せませんでした。詳しくはログ(設定の「このアプリ」)を見てください'
  },

  /** ヒートマップのCSVの中身(lib/heatmapCsv.ts)。 */
  heatmapCsv: {
    columns: ['レイヤー', 'レイヤー名', '行', '列', '手', 'キー', 'キーコード', '回数'],
    hands: { left: '左', right: '右' },
    unknown: '不明'
  },

  /** PDFに書き出す(印刷用の1枚。components/PrintSheet.tsx)。 */
  print: {
    title: (keyboard: string) => `${keyboard} キーマップ`,
    jis: 'JIS表記',
    us: 'US表記',
    footer: (date: Date, version: string, page: number, total: number) =>
      `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} · Live Keymap Viewer v${version} · ${page}/${total}`,
    symbols: '記号の出し方',
    combos: 'コンボ(同時に押す)',
    macros: 'マクロ',
    heatmap: '打鍵のヒートマップ',
    unusedKeys: '使っていないキー',
    presses: (count: number) => `${count.toLocaleString()}回`,
    saved: (path: string) => `PDFに書き出しました(${path})`,
    failed: 'PDFに書き出せませんでした。詳しくはログ(設定の「このアプリ」)を見てください'
  },

  toolbar: {
    toOverlay: 'オーバーレイへ',
    toNormal: '通常ウィンドウへ',
    modeShortcutHint: (shortcut: string) => `${shortcut}でも切り替えられます`,
    finder: 'キーを探す',
    settings: '設定',
    /** 新しい版があるとき、設定ボタンに付ける印の説明。 */
    updateAvailable: '新しい版があります(設定の「このアプリ」から更新できます)'
  },

  /** レイヤーへの行き方。キーの名前の後ろにjoinWordsで付ける(「Space長押し」)。 */
  trigger: {
    hold: '長押し',
    momentary: '押している間',
    toggle: 'で固定',
    to: 'で移動',
    default: 'で既定に',
    oneshot: 'で1回',
    tapToggle: '押している間',
    /** ベースレイヤー以外に置いたキーなら、先にそのレイヤーを書く。 */
    fromLayer: (layer: number) => `L${layer} → `
  },

  layerStrip: {
    chipTitle: (layer: number, how: string | null) => (how ? `L${layer}: ${how}` : `L${layer}`),
    pinnedHint: 'クリックすると実際の表示に戻ります',
    unpinnedHint: 'ポインタを乗せると表示、クリックで固定します',
    renameHint: 'ダブルクリックで名前を付けられます',
    /** ツールチップの文をつなぐ。 */
    joiner: '。',
    showBlank: (count: number) => `+${count}空き`,
    showBlankTitle: (layers: readonly number[]) =>
      `L${layers.join(' / L')}は中身がありません(透過・無効かL0と同じ)。クリックで一覧に出せます`,
    hideBlank: '隠す',
    hideBlankTitle: '中身の無いレイヤーを隠します',
    nameLabel: (layer: number) => `L${layer}の名前`
  },

  preview: {
    previewing: 'をプレビュー中',
    pinnedHint: '(キーを押すかEscで戻ります)',
    hoverHint: '(ポインタを外すと戻ります)',
    back: '戻る',
    /** キーを探すで選んだとき(「@ は L2 + W」の「は」。前後の間は画面が余白で取る)。 */
    symbolIs: 'は'
  },

  keyCap: {
    presses: (count: number) => `押した回数 ${count.toLocaleString()}`,
    holding: '長押し中',
    combo: 'コンボ',
    holdingKey: (key: string) => joinWords(key.trim(), '長押し中'),
    none: '(なし)',
    holdTo: (layer: number, name?: string) => `長押しで${joinWords(`L${layer}`, name ?? '')}`,
    shift: (text: string) => `Shift: ${text}`
  },

  /** 片手だけの表示(オーバーレイ)の選択。操作パネルと設定パネルで同じもの(components/HandPicker.tsx)。 */
  hand: {
    label: '表示する手',
    options: { both: '両手', left: '左手', right: '右手' }
  },

  /** オーバーレイの見せ方の選択。操作パネルと設定パネルで同じもの(components/OverlayViewPicker.tsx)。 */
  overlayView: {
    label: '見せ方',
    options: { keys: '図', layer: '名前だけ' }
  },

  /** 通常ウィンドウの配色の選択(components/ThemePicker.tsx)。 */
  theme: {
    label: '配色',
    options: { system: 'OSに合わせる', dark: 'ダーク', light: 'ライト' }
  },

  keyboardView: {
    label: (layer: number, name?: string) =>
      `レイヤー${layer}${name ? `(${name})` : ''}のキーマップ`
  },

  modifiers: {
    on: (name: string) => `${name}が押されています`,
    onForReader: '(押されています)'
  },

  unlock: {
    /** キーの枠のあいだに置く。間は画面が余白で取る(UnlockPanel)。 */
    and: 'と',
    separator: '・',
    pressTogether: 'を同時に、',
    pressOne: 'を、',
    untilFull: 'バーが埋まるまで押し続けてください',
    pressHighlighted: '図で白い破線が回っているキーを、バーが埋まるまで押し続けてください',
    explain:
      '押しているキーを読み取るには、Vialのアンロックが必要です。対象は、図で白い破線が回っているキーです。' +
      '押しても光りませんが、バーが進んでいれば正しく押せています。途中で離すとやり直しになります。' +
      'アンロックを解除したいときは、使い終わったあとでキーボードを挿し直してください。',
    mockHint:
      '(モックでは、キーをクリックすると押したままになります。もう一度クリックすると離します)'
  },

  loading: {
    connecting: '接続中…',
    reading: (device: string | null) => `${device ?? 'キーボード'}を読み込み中`,
    stages: {
      definition: '配置(定義)',
      keymap: 'キーマップ',
      encoders: 'ノブの割り当て',
      tapDance: 'Tap Dance'
    }
  },

  empty: {
    lead: 'Vialに対応したキーボードを接続すると、キーマップと押しているキーがここに出ます。',
    connect: 'キーボードに接続',
    mock: 'モックで試す'
  },

  error: {
    reconnecting: '自動で接続し直しています…',
    retry: '接続し直す'
  },

  /** 画面そのものが落ちたとき(components/ErrorBoundary.tsx)。 */
  crash: {
    title: '画面でエラーが起きました',
    hint: '詳しい記録は、設定の「このアプリ」から開けるログに残っています。切り替えのショートカット(既定はCtrl+Alt+K)でも通常ウィンドウとオーバーレイを行き来できます',
    reload: '画面を読み込み直す',
    toNormal: '通常ウィンドウへ'
  },

  devicePicker: {
    title: '接続するキーボードを選ぶ',
    unnamed: '(名前なし)',
    bluetooth: 'Bluetooth',
    remembered: '前回のキーボード',
    cancel: 'やめる'
  },

  layerColor: {
    pick: (layer: number) => `L${layer}の色を選ぶ`,
    /** 色の番号 → 名前(読み上げとツールチップ)。 */
    names: { 0: '灰', 2: '青緑', 3: '紫', 4: '赤', 5: '緑', 6: '赤紫' } as Record<number, string>,
    /** ほかのレイヤーが使っていれば添える(「緑(L1・L3で使用中)」)。 */
    swatch: (name: string, usedBy: readonly number[]) =>
      usedBy.length > 0
        ? `${name}(${usedBy.map((layer) => `L${layer}`).join('・')}で使用中)`
        : name,
    reset: '既定に戻す'
  },

  /** 図の背景の選択(components/ChromaKeyPicker.tsx)。 */
  chromaKey: {
    label: '図の背景',
    options: { off: 'なし', green: '緑', magenta: 'マゼンタ' }
  },

  /** 押したキーの履歴の行(components/KeyHistory.tsx)。 */
  keyHistory: { label: '押したキーの履歴', paused: '停止中', start: '流す', stop: '止める' },

  settings: {
    layerNames: 'レイヤーの名前と色',
    unnamed: '名前なし',
    layerNamesHint:
      '名前はキーの色帯とツールバーに出ます。番号をクリックすると色を選べます。どちらもキーボードごとに覚えていて、名前は空にすると消えます',
    connectToName: 'キーボードに接続すると付けられます',
    appearance: '表示',
    themeHint:
      '通常ウィンドウの配色です。オーバーレイは、後ろの画面と重ねて読めるように、いつもダークで出します',
    toolbar: 'ツールバー',
    showLayerTriggers: 'レイヤーの行き方を添える',
    showLayerTriggersHint:
      '「L1 BS長押し」のように番号の横に出します。オフのときも、レイヤーにポインタを乗せると出ます',
    overlay: 'オーバーレイ',
    opacity: '濃さ',
    autoFade: 'ベースレイヤー(L0)のあいだは薄くする',
    autoFadeHint: 'ほかのレイヤーに入るかShiftを押すと濃く戻ります',
    fadedOpacity: 'L0の濃さ',
    fadedOpacityHint:
      'ベースレイヤー(L0)のあいだの濃さです。上の「濃さ」に掛かります。0%(隠す)にすると、L0のあいだは何も見えなくなります(左上のパネルは残ります)',
    fadedHidden: '隠す',
    blur: '後ろの画面をぼかす',
    blurHint:
      'すりガラスのようにぼかします(Windows 11)。強さはOSが決めます。薄くしているあいだは外れます',
    blurUnsupported: 'Windows 11でだけ使えます',
    overlayPanelToo: 'オーバーレイの左上のパネルからも変えられます',
    streaming: '配信',
    chromaKeyHint:
      '通常ウィンドウの図のまわりを単色にします。OBSなどでウィンドウを取り込み、上のツールバーを切り取って、クロマキーでこの色を抜きます。オーバーレイには効きません',
    keyHistory: '押したキーの履歴を出す',
    keyHistoryHint:
      '通常ウィンドウの図の下に、直前に押したキーを5個まで、3秒ずつ出します。画面に出すだけで、保存しません。いつも止まった状態で始まるので、「流す」をクリックしてください。パスワードを打つ前には「止める」をクリックしてください',
    /** layersは'L3・L4'のようにつないだもの。 */
    chromaKeyConflict: (layers: string) =>
      `${layers}の色は背景に近く、いっしょに抜けることがあります。背景かレイヤーの色を変えるか、OBSの「類似性」を下げてください`,
    overlayViewHint:
      '「名前だけ」は、レイヤーが変わったときに番号と名前だけを短く出します。L0では何も出しません',
    overlayHandHint:
      'オーバーレイで、左右に分かれたキーボードの片側だけを出します。キーの大きさはそのままで、ウィンドウの幅が変わります(通常ウィンドウはいつも両手です)。アンロック中など、押しているキーを読めていないあいだは両手で出します',
    heatmap: '打鍵のヒートマップ',
    heatmapCount: 'キーごとに押した回数を数える',
    heatmapHint:
      'デバイス名のメニューの「ヒートマップを表示」で、よく押すキーほど濃く塗ります。数えるのはキーとレイヤーごとの回数だけで、打った順番や時刻は残しません。数はこのPCにだけ持ちます。表示しているあいだは、PDFと画像にも入ります',
    heatmapTotal: (total: number, since: Date) =>
      `${since.getFullYear()}/${since.getMonth() + 1}/${since.getDate()}から${total.toLocaleString()}回`,
    heatmapReset: 'リセット',
    autostart: 'Windowsの起動時に自動で起動する',
    autostartHint:
      '前回のモード(通常ウィンドウ / オーバーレイ)で開きます。タスクトレイのアイコンからも切り替え・終了できます',
    shortcut: 'ショートカット',
    toggleShortcut: '切り替え',
    shortcutRecording: 'キーを押してください…',
    shortcutReset: '既定に戻す',
    shortcutHint:
      '通常ウィンドウとオーバーレイを切り替えます。押して、登録したい組み合わせを押してください(Escでやめる)',
    shortcutInvalid:
      'Ctrl・Alt・Winのどれかと、ほかのキーを一緒に押してください(Shiftと文字だけは、ふだんの入力とぶつかるので使えません)',
    shortcutTaken:
      'この組み合わせは、ほかのアプリが使っているため登録できませんでした。別の組み合わせにしてください',
    keys: 'キーの判定',
    showCombos: 'コンボの結果をキーに出す',
    showCombosHint:
      '同時に押すキーがそろったら、出るキー(Escなど)をそのキーの中に短く出します。押したタイミングからの推測なので、実際の入力とずれることがあります(Bluetoothでは特に、出なかったり、続けて打っただけで出たりします)',
    tappingTerm: '長押しまで',
    tappingTermValue: (ms: number) => `${ms}ms`,
    tappingTermHint:
      'この時間押し続けると長押し(LTのレイヤー)と判定します。キーボード側の設定(tapping term / hold timeout)と同じ値にすると、表示がずれません。キーボードから読めたときは、そちらを使います。Tap Danceはキーボードに設定された時間を使います',
    holdMode: {
      'hold-on-other-key-press':
        '長押しの判定: キーボードの設定(Hold On Other Key Press)に合わせ、押しているあいだに別のキーを押したら長押しとみなします',
      'permissive-hold':
        '長押しの判定: キーボードの設定(Permissive Hold)に合わせ、押しているあいだに別のキーを押して離したら長押しとみなします',
      'tapping-term':
        '長押しの判定: キーボードの設定に合わせ、時間だけで決めます(決まるまで、あとに押したキーは仮の表示です)',
      unknown:
        '長押しの判定: キーボードの設定を読めないので、押しているあいだに別のキーを押したら長押しとみなします'
    },
    tappingTermFromKeyboard: (ms: number) =>
      `キーボードに設定された${ms}msで判定しています(Vialで変えたら、キーマップを読み直すと反映されます)。この値は、キーボードから読めないときに使います`,
    devices: '許可したキーボード',
    devicesHint:
      '起動したときに自動で接続します。「忘れる」を押すと、次からは「キーボードに接続」で選び直しになります',
    noDevices: 'まだありません。一度接続すれば、次からは自動で接続します',
    deviceId: (vendorId: number, productId: number) =>
      `${vendorId.toString(16).padStart(4, '0')}:${productId.toString(16).padStart(4, '0')}`,
    forget: '忘れる',
    about: 'このアプリ',
    /** 置き直しても版は変わらないので、ビルドした時刻で見分ける。 */
    build: (version: string, at: string) => (at ? `v${version}(${at}のビルド)` : `v${version}`),
    runtime: (runtime: string) => runtime,
    logHint: '起動・警告・接続が切れた理由・画面のエラーが残っています',
    openLog: 'ログを開く',
    update: {
      unsupported: '更新は、インストーラーで入れたときに使えます',
      checking: '更新を確認中…',
      latest: '最新の版です',
      available: (version: string) => `v${version}があります`,
      applying: '更新を入れています。終わると起動し直します',
      failed: '更新を確認できませんでした。ネットワークを確認してください',
      applyFailed: '更新を入れられませんでした。もう一度試してください',
      check: '更新を確認',
      apply: '更新して再起動'
    }
  },

  /** 設定を書き出す・読み込む(設定パネルの「このアプリ」)。 */
  settingsFile: {
    save: '設定を書き出す',
    open: '設定を読み込む',
    hint: 'レイヤー名・レイヤーの色・表示の設定を1つのファイルにします。ウィンドウの位置、許可したキーボード、打鍵の回数は含みません',
    /**
     * 確かめる欄に出す項目の名前。lib/settingsFile.tsがRecord<PortableSettingsKey, string>として受けるので、
     * 設定を足したときの書き忘れは型検査で分かる。
     */
    names: {
      labelMode: '表記',
      theme: '配色',
      overlayOpacity: 'オーバーレイの濃さ',
      overlayAutoFade: 'L0のあいだは薄くする',
      overlayFadedOpacity: 'L0の濃さ',
      overlayBlur: '後ろの画面をぼかす',
      overlayHand: 'オーバーレイで表示する手',
      overlayView: 'オーバーレイの見せ方',
      chromaKey: '図の背景',
      showLayerTriggers: 'レイヤーの行き方を添える',
      showCombos: 'コンボの結果をキーに出す',
      tappingTerm: '長押しまで',
      toggleShortcut: '切り替えのショートカット',
      layerNames: 'レイヤー名',
      layerColors: 'レイヤーの色'
    },
    on: 'オン',
    off: 'オフ',
    change: (from: string, to: string) => `${from} → ${to}`,
    thisKeyboard: '接続中のキーボード',
    /** ほかのキーボードは、UIDの下4桁で見分ける。 */
    otherKeyboard: (tail: string) => `ほかのキーボード(…${tail})`,
    layers: (layers: readonly number[]) => layers.map((layer) => `L${layer}`).join('・'),
    review: (fileName: string) => `${fileName}を読み込むと、次のところが変わります`,
    same: 'いまの設定と同じなので、変わるところはありません',
    apply: '読み込む',
    cancel: 'やめる',
    saved: (path: string) => `設定を書き出しました(${path})`,
    applied: '設定を読み込みました',
    failed: '設定のファイルを扱えませんでした。詳しくはログを見てください',
    invalid: {
      unreadable: 'ファイルを読めませんでした。壊れているか、設定のファイルではありません',
      format: 'このアプリの設定のファイルではありません',
      newer: '新しい版のアプリで書き出したファイルです。アプリを更新してから読み込んでください'
    }
  },

  overlay: {
    move: 'ドラッグでウィンドウを移動',
    resize: 'ドラッグで大きさを変える',
    opacity: '濃さ',
    autoFade: 'L0で薄く',
    autoFadeHint:
      'ベースレイヤーのあいだは図を薄くします。ほかのレイヤーやShiftを押すと濃く戻ります',
    fadedOpacity: 'L0の濃さ',
    fadedOpacityHint:
      'ベースレイヤー(L0)のあいだの濃さです。「濃さ」に掛かります。0%(隠す)にすると、L0のあいだは何も見えなくなります(このパネルは残ります)',
    fadedHidden: '隠す',
    blur: '後ろをぼかす',
    blurHint: '後ろの画面をすりガラスのようにぼかします(Windows 11)。薄くしているあいだは外れます',
    exit: '通常ウィンドウに戻す',
    snap: {
      'top-left': '左上に寄せる',
      'top-right': '右上に寄せる',
      'bottom-left': '左下に寄せる',
      'bottom-right': '右下に寄せる',
      'next-monitor': '次のモニターへ移す'
    },
    snapLabel: '寄せる',
    viewHint:
      '「名前だけ」にすると、図を出さず、レイヤーが変わったときに番号と名前だけを短く出します。アンロック中など、押しているキーを読めていないあいだは図の画面に戻ります',
    handHint:
      '左右に分かれたキーボードで、片側だけを出します。キーの大きさはそのままで、ウィンドウの幅が変わります。アンロック中など、押しているキーを読めていないあいだは両手で出します'
  },

  /** キーを探す(components/KeyFinder.tsx)。 */
  finder: {
    lead: '選ぶと、そのキーの打ち方を図で示します。キーを押すかEscで戻ります',
    searchLabel: 'キーを名前で絞り込む',
    placeholder: 'F5・音量・マクロの中身などで絞り込み',
    noMatch: (query: string) => `「${query}」に当たるキーは、このキーマップにありません`,
    groups: {
      symbol: '記号',
      fn: 'ファンクションキー',
      nav: 'カーソル移動',
      special: '特殊キー',
      media: 'メディア・音量',
      mouse: 'マウス',
      mod: 'モディファイア',
      layer: 'レイヤーの切り替え',
      macro: 'マクロ',
      custom: 'カスタムキー',
      alnum: '英数字',
      other: 'その他'
    },
    unavailable: 'このキーマップでは出せません',
    /** 2番目に手数の少ない打ち方の前に置く。 */
    alternative: 'または',
    /** 打ち方が2つ以上あるときのつなぎ(ツールチップと読み上げ用)。 */
    or: '、または',
    tap: (key: string) => joinWords(key, 'タップ'),
    hold: (key: string) => joinWords(key, '長押し'),
    turn: (direction: 0 | 1) => (direction === 1 ? 'ノブを右に回す' : 'ノブを左に回す')
  },

  /** 接続まわりで、そのまま画面に出す案内(session/keyboardConnection.ts)。 */
  connection: {
    noWebHid: 'WebHIDが使えません',
    probing: '応答するインターフェースを確認中',
    noResponse: (tried: number) =>
      `キーボードが応答しません(${tried}個のインターフェースを試しました)。` +
      'Vialなど別のアプリが使っているか、USB / Bluetoothの出力先が違う可能性があります',
    noMatrix:
      'このキーボードでは押しているキーを読み取れません(Vialのプロトコルか、行列の大きさの制限)',
    deviceGone: 'キーボードが外れました',
    notVial:
      '選んだ機器はVialに対応していません(VIAだけのキーボードや無線レシーバーなど)。' +
      'Vialのキーボードを選び直してください'
  }
} as const
