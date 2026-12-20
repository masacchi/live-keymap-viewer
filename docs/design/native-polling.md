# 押下を読み続ける処理をRustに移す(設計)

[ROADMAP.md](../ROADMAP.md) §3の1。方針は「デスクトップ版では、Rustのスレッドがmatrixを読み続け、押下が変わったときだけ
画面に送る。デスクトップ版の要求はすべてRustの1本のキューに並べる。プロトコルの組み立てと解釈(`vial.ts`)と
レイヤーの判定(`engine/`)は画面に残す。ブラウザとモックは、いまの画面側のループのまま動かす。移す前と後は
`遅れ:`の行で比べ、行の形は変えない」。

- **テストは`docs/design/tests/`にある**(`nativePollTransport.test.ts`・`nativePollSession.test.ts`・
  `nativePollStats.test.ts`と、Rustの偽物`fixtures/fakeNativeLink.ts`)。ROADMAP §1のとおり、実装を始めるときに
  `tests/`へ移す(fixtureは`tests/fixtures/`へ。相対のimportはそのまま通る)。いまはimport先が無いので落ちる。
  実装はこれを書き換えずに通す。
- **Rustのテストは§7.1・§7.2のコードの中**(`link.rs`と`poll.rs`の`#[cfg(test)]`)にある。2つのファイルは
  そのまま置けばよい。
- この設計どおりに書いたもの(§7のTSとRust)を、a769357の写しで`npm run check`の中身(型チェック・Biome・全テスト
  37ファイル530件)と`npm run check:rust`(fmt・clippyのLinuxとWindows・`cargo test`64件)まで通してある。
  §7の参考の実装はそのときのもの。
- 実装が終わったら、§3の理由を[ARCHITECTURE.md](../ARCHITECTURE.md) §6へ移し(§10に文面がある)、この文書とテストの
  元の場所は消す。

---

## 1. 目的

押してから光るまでを縮め、画面の都合で押下の読み取りが止まらないようにする。

いまは、押下を1回読むたびに「画面のタイマー → `invoke('hid_write')` → Rust → キーボード → Rustの読み取りスレッド →
Channel → 画面のinputreport → Promise」と、画面とRustを2回渡る。そのため、

- 読む間隔を8msより詰めると、画面とRustを渡る分のCPUが増えるだけになる(ARCHITECTURE.md §6)
- Windowsでウィンドウの枠をドラッグしているあいだは画面のメッセージループが止まり、応答が届かず「応答待ち」になる
- 最小化・隠れているあいだは、Chromiumのスイッチ(`BROWSER_ARGS`)で間引きを止めていないと、読み取りが止まる
- 重い描画のあいだは、次の読み取りが遅れる

読み取りをRustのスレッドに移せば、どれも画面に関係なくなり、間隔も4msまで詰められる。画面に届くのは押下が
変わったときだけになるので、読む回数を増やしても画面の仕事は増えない。

## 2. いまの流れと、移したあとの流れ

### 2.1 いま(デスクトップ版もブラウザも同じ)

```mermaid
sequenceDiagram
  participant S as KeyboardSession(画面)
  participant T as WebHidTransport(画面)
  participant R as Rust(hid.rs)
  participant KB as キーボード
  loop 8msごと(画面のタイマー)
    S->>T: getMatrixState
    T->>R: invoke hid_write(32バイト)
    R->>KB: 書く
    KB-->>R: 応答(読み取りスレッド)
    R-->>T: Channel → inputreport
    Note over T: 照合・タイムアウト・遅れた応答を捨てる
    T-->>S: 応答
    S->>S: engine.update → 変わっていれば描き直す
  end
```

### 2.2 移したあと(デスクトップ版)

```mermaid
sequenceDiagram
  participant S as KeyboardSession(画面)
  participant N as NativeTransport(画面)
  participant W as ワーカー(Rustのhid-link-N)
  participant RD as 読み取り(Rustのhid-read-N)
  participant KB as キーボード
  S->>N: startPolling(matrixPollSpec)
  N->>W: invoke hid_poll_start(Channel)
  loop 4msごと(USB)/ 応答を受けたらすぐ(BT)
    W->>KB: [0x02 0x03]を書く
    KB-->>RD: 応答
    RD-->>W: 受け口(受け取った時刻つき)
    Note over W: 照合・タイムアウト・遅れた応答を捨てる・変化を見る
    alt 応答が変わった(最初の1回・戻ったときも)
      W-->>N: Channel: data(32バイト, 時刻)
      N-->>S: data
      S->>S: decodeMatrixState → engine.update → 描き直す
    end
  end
  Note over W,S: 1秒ごとに集計(stats)を送る → 遅れのログ
  S->>N: send(読み直し・アンロックの要求)
  N->>W: invoke hid_send → 同じキューに並ぶ(読み取りのあいだに割り込む)
```

### 2.3 スレッドとやり取り(1つのデバイスを開いたとき)

```mermaid
flowchart LR
  subgraph main["メインスレッド / tokio(commands.rs)"]
    c1[hid_send]
    c2[hid_poll_start / stop]
    c3[hid_close]
  end
  subgraph link["hid-link-N(link.rsのWorker)"]
    q[キュー・照合・タイムアウト<br/>読み続ける(poll.rs)]
  end
  rd["hid-read-N<br/>read_timeout(100ms)"]
  inbox[(受け口<br/>mpscのInput)]
  c1 -- Command::Send + 返事のmpsc --> inbox
  c2 -- StartPolling / StopPolling --> inbox
  c3 -- Close + 返事のmpsc --> inbox
  rd -- Report(受け取った時刻) / ReadFailed --> inbox
  inbox --> q
  q -- 書く用のハンドル --> kb[(キーボード)]
  kb -- 読む用のハンドル --> rd
  q -. Channel: data / timeout / failed / stats .-> ui[画面]
```

- ワーカーの状態は**ワーカーだけが持つ**(ロックが無い)。外とは受け口(`std::sync::mpsc`)1本でだけやり取りする。
- `HidBridge.open`(開いているデバイスの一覧)のロックは、受け口の複製を取る・入れる・消すだけに使い、**待つあいだは持たない**。
- 読み取りのスレッドは今と同じく残す(§3.2)。

## 3. 決めたことと理由

### 3.1 Rustが知るのは「照合のバイト数」と「応答が変わったか」だけにする

- 1つ送るとき、Rustに渡すのは32バイトと`echo`(応答の先頭の何バイトが要求と同じなら自分宛てか)。
  `vial.ts`の`echoLength`が決める: `0xFE`系は0(照合しない)、`0x02`(値の取得)は2、`0x12`・`0x0E`(バッファ)は4、
  ほかのVIAコマンドは1。いまの`validatorFor`と同じ条件を、関数ではなく数で表したもの。関数はIPCを越えられない。
- `vial.ts`の`send()`は`validate`と`echo`を**両方**付ける。`WebHidTransport`とモックは今までどおり`validate`を、
  `NativeTransport`は`echo`を使う。同じ`echoLength`から作るので、ずれない(`nativePollTransport.test.ts`が
  読み込みの全要求で確かめる。ずれればモックが例外を投げる)。
- 読み続けるとき、Rustは**応答の32バイト全体**を前の回と比べ、変わったときだけ画面に送る。matrixの意味(どこが
  何行何列か)は知らない。
  - 比べる範囲を指定させない理由: ファームは要求のバッファの上に押下を書いて返し、残りは要求のまま(0)なので、
    押下が変わらなければ応答全体も変わらない。vial-qmkの`via.c`は行の分だけ書く。RMK v0.8.3の`host/via/mod.rs`は
    `report.input_data = report.output_data`で要求を写してから`matrix_state.read_all(&mut report.input_data[2..])`で
    書く(`matrix.rs`の`read_all`は`ROW * ROW_LEN`バイトだけ書く)。範囲を画面が計算して渡すと、RMKの行の
    バイト数(下記)を画面が知っていなければならなくなる。
  - RMKの`ROW_LEN`は`(COL + 8) / 8`で、vial-qmk / vial-guiの`ceil(COL / 8)`と、列の数が8の倍数のときだけ違う
    (8列なら2バイトと1バイト)。Cornix LP(7列)ではどちらも1。全体を比べれば変化の検出には効かない。
    `decodeMatrixState`の読み方には効くので、PROTOCOL.md §11に書いておく(この件では直さない)。
- 読み続ける要求は`vial.ts`の`matrixPollSpec(retryDelayMs)`が作る(`[0x02, 0x03]`・echo 2・タイムアウト200ms・
  3回)。待ち方は`getMatrixState`と同じ定数(`MATRIX_REQUEST` / `MATRIX_OPTIONS`)から作る。
  `retryDelayMs`(読めなかったあと次を投げるまで)はセッションの`POLL_RETRY_MS`(100ms)を渡す。

### 3.2 1本のキュー = デバイスごとのワーカースレッド1本

- `hid_open`で開いたデバイスごとに、ワーカー(`hid-link-N`、`link.rs`の`Worker`)を1本動かす。キーボードに書くのは
  このスレッドだけ。画面から頼まれた要求(`hid_send`)・読み続ける要求・閉じる、はすべて受け口に入れ、ワーカーが
  1つずつ処理する。ファームは応答に要求IDを持たないので、1つのデバイスの要求は1本に並べるしかない。
- ワーカーは**状態を誰とも分け合わない**。受け口(`mpsc::Receiver<Input>`)に、読み取りのスレッドが応答(`Report`)を、
  コマンドが要求(`Command`)を入れる。要求の返事は、要求ごとに作ったmpscで返す(1回だけ使う)。ロックが無いので、
  ロックの順番で止まることも無い。
- 読み取りのスレッド(`hid-read-N`)は残す。理由:
  - 応答を**受け取った時刻**を、読んだその場で付けられる(往復時間と、画面に渡す時刻のもと)。ワーカーが自分で
    読むと、眠っていたあいだに届いた応答の時刻がずれる。
  - 待っている要求が無いときに届いた応答(ほかのアプリ宛て、WebHIDの形で書いたものへの応答)も、すぐ受け取れる。
  - 抜かれたことが、要求を出していないときでもすぐ分かる(いまと同じく一覧の取り直しを起こす)。
  - hidapiは1つのハンドルを複数のスレッドから同時に使えないので、読む用と書く用に2回開く作りもそのまま使える。
- ワーカーは`Io`トレイト(`now` / `recv(deadline)` / `sleep_until` / `write`)越しにデバイスと話す。本物は`hid.rs`の
  `HidIo`(mpscと書く用のハンドル)、テストは時計を進めるだけの`FakeIo`。これで、キュー・照合・タイムアウト・
  読み続ける規則を、HIDもスレッドも無しに、時刻まで決めて試せる(§7.1のテスト)。

### 3.3 画面からの要求と、読み続ける要求の並べ方

- ワーカーは1周ごとに、届いているものを全部受け取り(`drain`)、**画面からの要求があれば先に1つ送り、無ければ
  読み続ける側の番か見る**。読み続ける1回は要求1つと同じ重さで、どちらも途中で割り込まれない
  (応答を待っているあいだに届いた要求はキューに積むだけ)。
  - USB(往復数ms)では、読み直しの要求は画面とRustの往復(1ms前後)ごとに1つ届くので、そのあいだに4msごとの
    読み取りが挟まり、押下の表示は止まらない(いまの「matrixの間隔が延びるだけ」と同じ)。
  - Bluetooth(往復450ms)では、読み取りは毎回「次の番」になっているので、要求と読み取りが交互になる。
- **遅い接続での裏の確認は`pace`で間引く**(いまの`pacedTransport`のRust版)。`SendOptions.pace = 3`の要求は、読み続けて
  いるあいだは、前に`pace`付きの要求を送ってから読み取りが3回済むまで送らない(上限2秒。読めていなくても確認が
  止まったままにならないように)。読み続けていなければ待たない。
  - 画面の側で待たない理由: 押下を読んだ回数が画面に届かない(変わったときしか知らせない)ので、`waitForReads`は
    毎回2秒の上限まで待つことになり、確認が何分もかかる。
  - 遅いかどうか(往復100ms以上)の判断と、間引く回数(3回)は、いまと同じくセッションが決めて`pace`で渡す。
    Rustは「読み取りがn回済むまで待つ」という仕組みだけを持つ。手動の「読み直す」は今と同じく間引かない
    (`pacedTransport`を通らない)。
- 裏の確認は、**Rustが読み続けるのを受け付けてから始める**(`runPolling`の中で`await runNativePolling`のあとに
  `verifyCached`)。`hid_poll_start`は同期のコマンド(メインスレッド)、`hid_send`はasync(tokio)で、2つのinvokeの
  順番は保証されない。先に確認の要求が届くと、最初の1つに`pace`が効かない。

### 3.4 読む間隔: 速い接続は4ms、ほかは今のまま

`poll.rs`の`Interval`が決める。切り替えの決まりは`session/pollInterval.ts`と同じ(往復10ms以下で縮め、30ms以上で
すぐ戻し、戻したら2秒は縮めない。往復が分からなくなったら戻す)。違うのは速い間隔だけ。

| | 間隔 | 理由 |
|---|---|---|
| 速い接続(USB) | **4ms**(`FAST_INTERVAL`) | RMKのraw HIDは1msごとの転送(`usb/mod.rs`の`poll_ms: 1`)で、往復は数ms。押してから読むまでの待ちは平均で間隔の半分なので、8msごとなら4ms、4msごとなら2msになる。2msごとにしても平均1msしか縮まず、画面の次のフレームを待つ分(60Hzで平均8.3ms)に埋もれる。そのぶん、1秒に500回の要求でキーボードとUSBを往来させ、Rustのスレッドの起床(1回の読み取りで3回ほど)が倍になる。4msなら1秒に250回で、USBの転送枠(1秒に1000回)の4分の1。いまの8ms(1回ごとに画面とRustを2回渡る)より、全体のCPUは減る見込み(画面の仕事が「変わったときだけ」になるため) |
| ふだん(往復10〜30ms、測る前) | 20ms(`NORMAL_INTERVAL`) | vial-guiと同じ |
| Bluetooth | 20ms(= 応答を受けたらすぐ次) | 往復(450ms)が間隔より長いので、待たずに次を送る。**要求は重ねない**(1つ送って応答か時間切れを待ってから次)。往復を増やさない(ROADMAP §2)。休ませない送り方(応答を待たずに次を送る)にするかは、実機の計測を待つ(BLUETOOTH.md §5)。入れるなら`link.rs`の`exchange`と`poll.rs`の`Interval`を変える |

- **間隔の待ちは`thread::sleep`で行う**(`HidIo::sleep_until`)。Rustの`thread::sleep`は、Windows 10(1803以降)では
  高精度のタイマー(`CREATE_WAITABLE_TIMER_HIGH_RESOLUTION`)で待つので、1ms前後の精度がある。
  `recv_timeout`(mpscの待ち)はシステムのタイマーの刻み(既定15.6ms)に丸められることがあり、Windows 11では
  ウィンドウが最小化・隠れているあいだ、刻みを細かくする頼み(`timeBeginPeriod`)も効かない。眠っているあいだに
  届いた要求は、起きてから受け取る(待たせるのは最大で間隔1つ分)。
- 応答を待つのは`recv_timeout`でよい。応答が届けば刻みに関係なくすぐ起き、遅れるのは時間切れの側だけ
  (最大15ms程度。タイムアウトは200ms以上)。
- 次の読み取りは「この回の要求を出した時刻 + 間隔」(いまの`runPolling`と同じ)。往復が間隔より長ければ待たない。

### 3.5 タイムアウト・送り直し・遅れた応答・往復時間はWebHidTransportと同じ規則

`link.rs`に移す。定数と式は`hid/transport.ts`と同じにする(ブラウザではそちらが動くので、両方を残す)。

- タイムアウトは`max(呼び出し側の値, 覚えた往復 × 3)`、上限2秒(`RoundTrip::timeout_for`)。往復は長くなったら
  すぐ、短くなったら1割ずつ寄せる。答えないデバイスは往復が測れないので延ばさない。
- 時間切れで諦めた要求は(送った時刻, 諦めた時刻)を覚え、その数だけ、届いた応答を捨てる(`StaleResponses`)。
  最後に諦めてから2秒過ぎたら数え直す。捨てる応答からも往復を測り、待っている要求の期限をその場で延ばす。
- 往復時間は**読み取りのスレッドが受け取った時刻 − 書く直前の時刻**で測る。画面とRustの往復が入らないので、
  `遅れ:`の行の`往復`は、移す前より1ms前後短く出る(§3.10)。
- 照合に合わない応答(ほかのアプリ宛て)は捨てて待ち続け、WebHIDの形の受け口(`hid_open`のChannel)へ流す(§3.13)。
- 送り直しはタイムアウトのときだけ。**書き込みが失敗したら送り直さない**(デバイスが消えている。`WebHidTransport`は
  書き込みの失敗でも回数まで送り直すが、結果は同じくTransportErrorでない失敗で、セッションはすぐ切る)。

### 3.6 応答が途切れたとき(stall)

- Rustは、読み続ける1回(3回まで送る)が時間切れになるたびに`timeout`を知らせ、`retryDelayMs`(100ms)置いて読み続ける。
  読めたら、**押下が変わっていなくても`data`を知らせる**(画面が「応答待ち」を解くため)。
- 「応答待ち」の表示と、何秒で切るか(`STALL_LIMIT_MS` = 15秒)は**画面(セッション)に残す**。接続の管理は画面の仕事で、
  いまの`runPolling`と同じ規則(最初の時間切れの時刻から15秒)をそのまま使う。時刻はRustの時刻を直したもの(§3.11)。
- 15秒は残す。ドラッグ中に読み取りが止まることは無くなるが、Bluetoothの一瞬の途切れや、OS・ファームの省電力で
  詰まることは残る。ケーブルが抜けた・デバイスが消えたときは、時間切れではなく書き込み・読み取りの失敗ですぐ分かる。

### 3.7 書けない・読めない・内部のエラー

- 書き込みの失敗(`デバイスに書き込めなかった: …`)と、読み取りのスレッドが読めなくなった(`デバイスから読めなかった: …`)
  ときは、ワーカーは読み続けている先に`failed`を送って読み続けるのをやめ、**以後の要求もすぐ同じ理由で失敗させる**
  (`broken`)。閉じるまで終わらない(画面が閉じに来る)。画面はTransportErrorでないErrorとして受け、待たずに切る。
  いまの`nativeHid.ts`の「書けなければTransportErrorでないError」と同じ扱い。
- ワーカーがpanicしたら(バグ)、`catch_unwind`で受け、読み続けている先に`failed`を、待っている要求に失敗を返してから
  止まる。知らせないと、画面は応答が途切れたことにも気付かない(stallの時間切れも来ない)。panicの中身は
  いまのpanicの記録(`logfile::install_panic_hook`)がログに残す。

### 3.8 閉じる・モードの切り替え(`hid-release`)

- **閉じるときは、送ったままの要求の応答(か時間切れ)を待ってから閉じる。** 新しい要求は送らず、送り直しもしない。
  待っている要求には「デバイスが開かれていない」を返す。`hid_close`はこれを待って(上限1秒)から戻る。
  - 理由: 閉じた直後に新しいウィンドウが同じキーボードに話しかけると、遅れて届いた古い要求への応答を、照合できない
    `0xFE`系(接続前の確認`[0xFE, 0x00]`など)の応答として受け取ってしまう。USBでは数msだが、Bluetoothでは450ms前後
    届き続ける。1秒は、BTの往復に余裕を持たせた長さ。
- **ワーカーは、止まったら自分で一覧から消える**。`hid_close`の途中(閉じ終わる前)も一覧に残すので、
  `close_owned_by`は閉じている途中のハンドルにも「閉じ終わったら知らせて」を頼める(何度頼んでもよい)。
- **モードの切り替えでは、古いウィンドウが返事をしてもしなくても、古いウィンドウが開いたハンドルをRustで閉じ、
  閉じ終わるまで(上限1秒)待ってから新しいウィンドウを作る**(`windows.rs`の`set_mode`)。
  - 理由: 読み続けるのがRustのスレッドになったので、古いウィンドウの画面が固まって`hid-release`に返事をしない
    (600msで先へ進む)ときも、Rustは読み続けてしまう。いまは画面が固まればポーリングも止まっていた。
  - 返事をしていれば、画面の`hid_close`で閉じ終わっているので、何も残っていない(待たない)。
- ウィンドウが壊れたとき(`WindowEvent::Destroyed`)は今と同じく閉じるが、メインスレッドで来るので待たない。
- 解放する側の画面(`KeyboardConnection.release` → `session.dispose` → `NativeTransport.close` → `hid_close`)は、
  閉じ終わるのを待ってから`hidReleased`を送る(いまと同じ順)。BTでは送ったままの応答を待つぶん、返事が最大で
  450ms前後遅れるが、600msの待ちに収まる。収まらなければ、上のRustの側の待ちで拾う。

### 3.9 複数のウィンドウが同じデバイスを開くこと

- いまと同じく、ウィンドウごとに自分のハンドル(とワーカー)を開く。重なるのはモードの切り替えのあいだだけで、
  §3.8で重ならないようにする。
- **Rustで「同じパスは1つしか開かせない」「後から開いた方が奪う」はしない。** 奪われた側のセッションはエラーになり、
  自分で再接続して奪い返すので、行ったり来たりになる。プロセスをまたぐもの(開発版とリリース版を同時に動かす)は、
  この件では扱わない(ARCHITECTURE.md §6の多重起動の行のとおり)。

### 3.10 計測: `遅れ:`の行は同じ形で、数字はRustが集める

- Rustは、読み続けているあいだ、読む間隔と往復を1ms刻みの箱(`poll.rs`の`Histogram`。上限2000ms、最大は丸めない)に
  数え、**1秒ごとに**`stats`として送る(読めた回数・変わった回数・切り替えた回数・目標の間隔・覚えている往復・
  間隔の箱・往復の箱を「変わった回」と「変わらなかった回」に分けて)。箱は0でないものだけ送る(1秒分で数十バイト)。
- 画面は`LatencyStats.addReadBatch`(箱を足すだけ)と`RoundTripStats.addBins`で同じ集計に足し、`flushIfDue`は
  `stats`を受けたときに呼ぶ。行の形・窓(はじめ1分ごと5行、そのあと10分ごと)・押下が変わらなかった窓は残さない、は
  そのまま。窓の区切りが1秒刻みになるだけ。
- 数字の意味の違い(移す前と比べるとき):
  - `読む間隔`: Rustが要求を出した時刻の差。`目標4ms`になる。
  - `往復`: 画面とRustの往復が入らないので、1ms前後短い(§3.5)。
  - `応答から反映`: 始まりは「Rustから押下の変化を受けた時刻」(`layersAt`)。いまの「WebHidTransportが応答を受けた
    時刻」に当たる(どちらも画面に届いた時刻)。Rustから画面に届くまでの時間(ドラッグ中に溜まった分など)は
    入らない。描き終えるまで1秒を超えたものは、今と同じく捨てる。
  - `反映から描画`: 同じ(`lib/paintTiming.ts`をそのまま使う)。
- `往復: 押下が変わった回 …`の行(遅い接続のとき1分ごと)も同じ形で出る。値は1ms刻みの箱の値になる。
- 往復時間を画面に知らせる(`roundTripMs`、2秒に1回まで)のは、`stats`に載った往復から。`NativeTransport.roundTripMs`も
  結果と`stats`から更新する(遅い接続かどうかの判断に使う)。

### 3.11 時刻: エンジンにはRustで応答を受けた時刻を渡す

- Rustは`data` / `timeout` / `stats`に、リンクを開いてからの時刻(`atMs`、読み取りのスレッドが受け取った時刻)を付ける。
- セッションは`ClockBridge`で自分の時計(`performance.now()`、テストでは差し替えた`now`)に直す。差(原点の違い)は
  「受け取った時刻 − Rustの時刻」のこれまでの最小値。届くまでの時間は0より大きいので、最小のものが本当の差に
  いちばん近い。直した時刻は受け取った時刻を超えない。WindowsではRustの`Instant`もWebView2の`performance.now()`も
  QueryPerformanceCounterを元にしていて、進み方は同じ(違っても、直した時刻が受け取った時刻に寄るだけで壊れない)。
  最初の`data`(すぐ届く)と1秒ごとの`stats`で、差はすぐ縮まる。
- **エンジン(`engine.update`)には直した時刻を渡す。** 長押しの判定時間は押した時刻からの長さで決まる。
  ドラッグ中や重い描画のあいだに知らせがまとめて遅れて届いても、Rustの時刻で並べれば、押した間隔は崩れない
  (`nativePollSession.test.ts`の「エンジンには、Rustで応答を受けた時刻を渡す」)。
- `layersAt`(画面に出るまでを測る始まり)は**受け取った時刻**(§3.10)。stallの15秒は直した時刻で数える。
- 長押しの確定をタイマーで行う処理(`scheduleDecision`)は画面に残す。タイマーの時刻は直した時刻の上で計算するので、
  エンジンと同じ時計になる。Rustが知らせてこないあいだ(押下が変わらない)も、判定時間が来ればタイマーで出る。

### 3.12 ブラウザとモックはそのまま

- `Transport.startPolling`は任意。あれば(`NativeTransport`)セッションは`runNativePolling`、無ければ(`WebHidTransport`・
  `MockTransport`)いまの`runPolling`のループのまま。`pollInterval.ts`もブラウザとモックのために残る。
- どちらの送り口を使うかは`hid/nativeTransport.ts`の`openTransport(device)`が決める: Rustのキューを持つ
  `NativeHidDevice`なら`NativeTransport`、ほかは`WebHidTransport`。`KeyboardConnection`(既定の`openTransport`)と
  `deviceProbe.ts`(接続前の確認)が使う。**接続前の確認もRustのキューを通る**(デスクトップ版の要求はすべて1本に並ぶ)。
- 既存のテストは書き換えずに通る(写しで確かめた)。

### 3.13 WebHIDの形(`sendReport` / `inputreport`)も残す

- `NativeHidDevice.sendReport`と`inputreport`は、デスクトップ版の画面からは使わなくなる。消さずに残し、Rustの側でも動くように
  しておく: `hid_write`は`Command::WriteRaw`としてワーカーのキューに並べて書くだけ、応答は「自分宛てでない入力レポート」
  として`hid_open`のChannelに流れる。
- 理由: `tests/nativeHid.test.ts`(既存)がこの形を`WebHidTransport`越しに確かめていて、書き換えずに通す。
  実装の段1(§11)では、画面を変えずにRustだけを入れ替えて、この形のまま今までどおり動く(段ごとに検査が通る)。
- 同じハンドルで両方(キューの要求とWebHIDの形)を同時に使わない。照合が分かれるので取り違える。

### 3.14 WebView2のスイッチ(`BROWSER_ARGS`)は残す

押下の読み取りは画面のタイマーに頼らなくなる。それでも次のものは画面のタイマーで動くので、隠れているあいだに
1秒に1回(隠れて5分たつと1分に1回)まで間引かれると困る。

| 画面のタイマーに頼るもの | 間引かれると |
|---|---|
| 長押しの確定(`scheduleDecision`) | 隠れているあいだは見えないので表示は困らないが、確定の通知(`layersAt`)が遅れ、戻ったときに一瞬古い表示が出る |
| アンロックのポーリング(200ms) | 1秒に1回になると、vial-qmkのキーボードでは解けるまで50秒かかる(ポーリング50回ぶん押し続ける)。RMKでも、押してから解けるまで最大1秒 |
| 再接続の待ち(2秒) | 抜き差しは`hid-connect`ですぐ試すが、読み込みで失敗したあとの再試行が1分に1回まで遅れる |
| 遅い接続の裏の確認の上限(2秒)・ヒートマップの保存(10秒)・オーバーレイを薄くする(300ms) | 遅れるだけ |

外して得られるのは、隠れているあいだのWebView2のCPUが少し減ることだけで、画面の仕事はもともと「変わったときと1秒に
1回」になる。全ウィンドウで同じにする制約(同じデータフォルダ)もそのまま。外すかどうかは、Rustに移したあとの実機の
CPUを見てから決め直す(STATUS.md §2)。`windows.rs`の`BROWSER_ARGS`のコメントとARCHITECTURE.md §6の理由は、
上の表に合わせて書き直す(§10)。

### 3.15 依存は増やさない

Rustは標準ライブラリ(`std::sync::mpsc`・`thread`・`panic::catch_unwind`・`time::Instant`)と、すでに入っている
`serde` / `serde_json`(テストで形を確かめる)と`tauri::ipc::Channel`だけで足りる。Cのコードも足さない
(cargo-xwinのクロスビルドはそのまま。写しで`cargo xwin clippy`を通した)。TSも足さない。

## 4. 触るファイルごとの変更

| ファイル | 変更 |
|---|---|
| `src-tauri/src/link.rs`(新) | ワーカー(キュー・照合・タイムアウト・遅れた応答・pace・閉じ方)と`Io`トレイト、`SendOptions` / `SendOutcome`。§7.1をそのまま置く(テスト込み) |
| `src-tauri/src/poll.rs`(新) | `PollSpec` / `PollEvent` / `StatsBatch` / `Bins`、間隔(`Interval`)、箱(`Histogram`)、読み続ける1本(`Poller`)。§7.2をそのまま置く(テスト込み) |
| `src-tauri/src/hid.rs` | `OpenDevice`を「受け口 + 読み取りの停止」に。`open`でワーカーを動かす(`spawn_worker`、panicを受ける)。`HidIo`。`send` / `write`(キュー経由)/ `start_polling` / `stop_polling` / `close`(待つ)/ `close_owned_by`(受け口を返す)/ `wait_closed`。`read_loop`は受け口へ時刻つきで入れる。`MSG_LEN`は`link.rs`へ。§7.3 |
| `src-tauri/src/commands.rs` | `hid_send`(async)・`hid_poll_start` / `hid_poll_stop`(同期)を足す。`hid_close`をasyncに(待つため)。§7.4 |
| `src-tauri/src/main.rs` | `mod link; mod poll;`、`generate_handler!`に3つ足す。先頭のファイル一覧のコメント。§7.4 |
| `src-tauri/src/windows.rs` | `set_mode`で古いウィンドウのハンドルを閉じて待つ。`Destroyed`は待たない。`set_mode`と`BROWSER_ARGS`のコメント。§7.4 |
| `src/renderer/src/hid/transport.ts` | `SendOptions.echo` / `pace`、`matchesEcho`、`LatencyBins` / `PollStats` / `PollSpec` / `PollEvent` / `PollHandle`、`Transport.startPolling?`。§7.5 |
| `src/renderer/src/hid/nativeHid.ts` | `NativeSendOptions` / `NativeSendOutcome` / `NativePollEvent` / `NativeQueueBackend`、`NativeHidBackend.queue?`、`NativeHidDevice.openHandle` / `queue`。§7.5 |
| `src/renderer/src/hid/nativeTransport.ts`(新) | `NativeTransport`と`openTransport`。§7.5 |
| `src/renderer/src/hid/vial.ts` | `validatorFor`を`echoLength`に(公開)。`send()`がechoとvalidateを付ける。`MATRIX_REQUEST` / `MATRIX_OPTIONS`と`matrixPollSpec`。§7.5 |
| `src/renderer/src/hid/deviceProbe.ts` | `new WebHidTransport(device)` → `openTransport(device)` |
| `src/renderer/src/session/keyboardConnection.ts` | 既定の`openTransport`を`openTransport`に |
| `src/renderer/src/session/clockBridge.ts`(新) | `ClockBridge` |
| `src/renderer/src/session/latencyStats.ts` | `LatencyHistogram.addBins`、`LatencyStats.addReadBatch` |
| `src/renderer/src/session/roundTripStats.ts` | `RoundTripStats.addBins` |
| `src/renderer/src/session/keyboardSession.ts` | `runNativePolling`、`runPolling`の振り分け、`pacedTransport`の`pace`、`fail`でRustを止める、`nativePoll`、先頭のコメント |
| `src/renderer/src/platform/tauri.ts` | `createQueueBackend`(`hid_send` / `hid_poll_start` / `hid_poll_stop`)を`createHidBackend`の`queue`に |
| `docs/design/tests/*` → `tests/` | 実装を始めるときに移す(段2・段3) |
| ドキュメント | §10 |

触らないもの: `useVialKeyboard.ts`(`measurePaint`と`recordRender`はそのまま)、`lib/paintTiming.ts`、`pollInterval.ts`、
`mockTransport.ts`、`engine/`、設定(`settings.ts` / `settings.rs`)、`messages.ts`、`scripts/shots/preload.cjs`(モックだけを使う)。

## 5. 型・関数・コマンド・イベント

### 5.1 Tauriのコマンド(画面 → Rust)

| コマンド | 引数(画面からはcamelCase) | 戻り値 | 種類 |
|---|---|---|---|
| `hid_open` | `path`, `onReport: Channel<number[]>` | `number`(ハンドル) | async(変わらない。Channelは自分宛てでない入力レポートだけになる) |
| `hid_send`(新) | `handle`, `data: number[]`(32バイト以内), `options: { timeoutMs, retries, echo, pace }` | `SendOutcome` | async(spawn_blockingで返事を待つ) |
| `hid_write` | `handle`, `data: number[]`(先頭はレポートID) | `void` | async(キューに並べる) |
| `hid_poll_start`(新) | `handle`, `spec: { request: number[], echo, timeoutMs, retries, retryDelayMs }`, `onEvent: Channel<PollEvent>` | `number`(読み続ける番号) | 同期(受け口に入れるだけ) |
| `hid_poll_stop`(新) | `handle`, `id` | `void` | 同期(番号が違えば何もしない) |
| `hid_close` | `handle` | `void` | **async**に変える(閉じ終わるまで、上限1秒待つ) |

範囲の確認はRustで行う: 要求は32バイト以内(超えたらErr)、`timeoutMs`は1〜10000、`retries`は1〜50、`echo`は32まで、
`pace`は16まで、`retryDelayMs`は10000まで(`SendOptions::sanitized` / `PollSpec::sanitized`)。

### 5.2 Rustから画面へ(JSONの形)

```jsonc
// hid_sendの結果(link.rsのSendOutcome)
{ "kind": "ok", "data": [/* 32個 */], "roundTripMs": 2.4 }      // roundTripMsは測っていなければnull
{ "kind": "timeout", "roundTripMs": 470.0 }
{ "kind": "failed", "message": "デバイスに書き込めなかった: …" }  // 閉じたあとは「デバイスが開かれていない」

// hid_poll_startのChannel(poll.rsのPollEvent)。atMsはリンクを開いてからのms
{ "kind": "data", "data": [/* 32個 */], "atMs": 1234.567 }       // 最初の1回・変わったとき・戻ったとき
{ "kind": "timeout", "atMs": 1500.0 }                            // 読み続ける
{ "kind": "failed", "message": "デバイスから読めなかった: …" }   // 読み続けるのをやめた
{ "kind": "stats", "atMs": 2000.0, "stats": {
    "reads": 250, "changes": 3, "switches": 0, "targetMs": 4, "roundTripMs": 2.1,
    "interval": { "counts": [[4, 249]], "max": 4.3 },
    "roundTripChanged": { "counts": [[2, 3]], "max": 2.2 },
    "roundTripUnchanged": { "counts": [[2, 246], [3, 1]], "max": 3.1 } } }
```

`platform/tauri.ts`は`data`(数の配列)を`Uint8Array`に直してから`nativeHid.ts`の型にして渡す。

### 5.3 TS(画面)

```ts
// hid/transport.ts
export interface SendOptions {
  timeoutMs?: number
  retries?: number
  validate?: (data: Uint8Array) => boolean
  echo?: number   // 応答の先頭のこのバイト数が要求と同じなら自分宛て。NativeTransportはこれで照合する
  pace?: number   // 読み続けている押下をこの回数読んでから送る(NativeTransportだけが使う)
}
export function matchesEcho(request: ArrayLike<number>, data: Uint8Array, echo: number): boolean
export interface LatencyBins { counts: ReadonlyArray<readonly [number, number]>; max: number | null }
export interface PollStats {
  reads: number; changes: number; switches: number; targetMs: number; roundTripMs: number | null
  interval: LatencyBins; roundTripChanged: LatencyBins; roundTripUnchanged: LatencyBins
}
export interface PollSpec {
  request: Uint8Array; echo: number; timeoutMs: number; retries: number; retryDelayMs: number
}
export type PollEvent =
  | { kind: 'data'; data: Uint8Array; at: number }
  | { kind: 'timeout'; at: number; error: TransportError }
  | { kind: 'failed'; error: Error }
  | { kind: 'stats'; at: number; stats: PollStats }
export interface PollHandle { stop(): Promise<void> }
export interface Transport {
  // …いまのもの…
  startPolling?(spec: PollSpec, listener: (event: PollEvent) => void): Promise<PollHandle>
}

// hid/nativeHid.ts
export interface NativeSendOptions { timeoutMs: number; retries: number; echo: number; pace: number }
export type NativeSendOutcome =
  | { kind: 'ok'; data: Uint8Array; roundTripMs: number | null }
  | { kind: 'timeout'; roundTripMs: number | null }
  | { kind: 'failed'; message: string }
export type NativePollEvent =
  | { kind: 'data'; data: Uint8Array; atMs: number }
  | { kind: 'timeout'; atMs: number }
  | { kind: 'failed'; message: string }
  | { kind: 'stats'; atMs: number; stats: PollStats }
export interface NativeQueueBackend {
  send(handle: number, request: Uint8Array, options: NativeSendOptions): Promise<NativeSendOutcome>
  startPolling(handle: number, spec: PollSpec, onEvent: (event: NativePollEvent) => void): Promise<number>
  stopPolling(handle: number, pollId: number): Promise<void>
}
export interface NativeHidBackend { /* …いまのもの… */ queue?: NativeQueueBackend }
export class NativeHidDevice {
  get openHandle(): number | null
  get queue(): NativeQueueBackend | undefined
}

// hid/nativeTransport.ts
export class NativeTransport implements Transport {
  constructor(device: NativeHidDevice, queue: NativeQueueBackend)
  // label / opened / roundTripMs / open / close / send / startPolling
}
export function openTransport(device: HIDDevice): Transport

// hid/vial.ts
export function echoLength(request: ArrayLike<number>): number
export function matrixPollSpec(retryDelayMs: number): PollSpec

// session/clockBridge.ts
export class ClockBridge { toLocal(remoteMs: number, receivedAt: number): number }

// session/latencyStats.ts
class LatencyHistogram { addBins(bins: LatencyBins): void }
class LatencyStats { addReadBatch(stats: PollStats): void }

// session/roundTripStats.ts
class RoundTripStats { addBins(bins: LatencyBins, changed: boolean): void }
```

`NativeHidBackend.queue`を省略できるのは、既存の`tests/nativeHid.test.ts`の偽物(`implements NativeHidBackend`)を書き換えずに
通すため。デスクトップ版(`platform/tauri.ts`)は必ず渡す。無ければ`openTransport`はWebHIDの形(`WebHidTransport`)にする。

### 5.4 Rust

```rust
// link.rs
pub const MSG_LEN: usize = 32;
pub type Message = [u8; MSG_LEN];
pub struct Report { pub at: Instant, pub data: Vec<u8> }
pub enum Input { Report(Report), ReadFailed(String), Command(Command) }
pub enum Command {
    Send { request: Message, options: SendOptions, reply: Sender<SendOutcome> },
    WriteRaw { data: Message, reply: Sender<Result<(), String>> },
    StartPolling { id: u32, spec: PollSpec, sink: EventSink },
    StopPolling { id: u32 },
    Close { reply: Option<Sender<()>> },
}
pub type EventSink = Box<dyn FnMut(PollEvent) -> bool + Send>;
pub type ReportSink = Box<dyn FnMut(Vec<u8>) -> bool + Send>;
pub struct SendOptions { pub timeout_ms: u64, pub retries: u32, pub echo: u8, pub pace: u8 } // sanitized()
pub enum SendOutcome { Ok { data, round_trip_ms }, Timeout { round_trip_ms }, Failed { message } }
pub trait Io {
    fn now(&self) -> Instant;
    fn recv(&mut self, deadline: Option<Instant>) -> Option<Input>;
    fn sleep_until(&mut self, at: Instant);
    fn write(&mut self, data: &Message) -> Result<(), String>;
}
pub struct Worker<I: Io> { /* … */ }
impl<I: Io> Worker<I> {
    pub fn new(io: I, unclaimed: Option<ReportSink>) -> Self;
    pub fn run(&mut self) -> Vec<Sender<()>>;   // 閉じ終わったら知らせる先を返す
    pub fn abandon(&mut self, message: &str);   // panicのあとの後始末
}
pub fn to_message(bytes: &[u8]) -> Option<Message>;
pub fn matches(request: &Message, response: &[u8], echo: u8) -> bool;
pub struct RoundTrip;       // record / ms / timeout_for
pub struct StaleResponses;  // push / take

// poll.rs
pub struct PollSpec { pub request: Vec<u8>, pub echo: u8, pub timeout_ms: u64, pub retries: u32, pub retry_delay_ms: u64 }
pub enum PollEvent { Data { data, at_ms }, Timeout { at_ms }, Failed { message }, Stats { at_ms, stats } }
pub struct StatsBatch { reads, changes, switches, target_ms, round_trip_ms, interval, round_trip_changed, round_trip_unchanged }
pub struct Bins { pub counts: Vec<(u16, u32)>, pub max: Option<f64> }
pub struct Histogram;  // add / take
pub struct Interval;   // current / update
pub struct Poller;     // new / answered / timed_out / failed / flush_stats

// hid.rs(HidBridge)
pub fn open(&self, owner: &str, path: &str, on_report: Channel<Vec<u8>>) -> Result<u32, String>;
pub fn send(&self, handle: u32, request: Message, options: SendOptions) -> SendOutcome; // 待つ
pub fn write(&self, handle: u32, data: &[u8]) -> Result<(), String>;                   // 待つ
pub fn start_polling(&self, handle: u32, spec: PollSpec, sink: EventSink) -> Result<u32, String>;
pub fn stop_polling(&self, handle: u32, id: u32);
pub fn close(&self, handle: u32);                                                      // 待つ(上限1秒)
pub fn close_owned_by(&self, owner: &str) -> Vec<Receiver<()>>;
pub fn wait_closed(done: Vec<Receiver<()>>, limit: Duration);
pub const CLOSE_WAIT: Duration; // 1秒
```

## 6. エラーとタイムアウトの扱い

| 起きたこと | Rust(ワーカー) | 画面に届くもの | セッション |
|---|---|---|---|
| 要求の応答が時間切れ(回数まで) | 諦めた要求を覚え(遅れた応答を捨てる)、`Timeout` | `send`: TransportError「デバイスが応答しません(コマンド…)」 | 読み込み中ならerror、読み直しなら前のキーマップで続ける(いまと同じ) |
| 読み続ける1回が時間切れ | `timeout`を送り、100ms置いて読み続ける | `timeout`(TransportError付き) | 最初の時刻から15秒未満なら「応答待ち」、15秒でerror(Rustにも止めさせる) |
| 時間切れのあと読めた | 変わっていなくても`data`を送る | `data` | 「応答待ち」を解く |
| 照合に合わない応答(ほかのアプリ宛て) | 捨てて待ち続ける。WebHIDの形の受け口へ流す | 無し | 無し |
| 諦めた要求への応答が遅れて届いた | 捨てる。往復を測り、待っている期限を延ばす | 無し | 無し |
| 書けない(ケーブルが抜けた) | 送り直さない。読み続ける先に`failed`、以後の要求も失敗 | `send`: Error(TransportErrorでない)/ `failed` | すぐerror → 再接続(いまと同じ) |
| 読めない(デバイスが消えた) | 同じ(`デバイスから読めなかった: …`)。一覧の取り直しも起こす(いまと同じ) | `failed`、`hid-disconnect` | すぐerror → 再接続 |
| 受け取る画面がいない(Channelが閉じた) | 読み続けるのをやめる | 無し | 無し |
| 閉じた(`hid_close`・ウィンドウが壊れた・モードの切り替え) | 送ったままの応答(か時間切れ)を待ち、送り直さない。待っている要求に「デバイスが開かれていない」 | `send`: Error | 破棄済み(何もしない) |
| 閉じたあとの要求 | (ワーカーはいない) | `send`: Error「デバイスが開かれていない」、`hid_poll_start`: 失敗 | error |
| ワーカーのpanic | `catch_unwind` → `failed`と、待っている要求に失敗を返して止まる | `failed` / Error | すぐerror → 再接続 |
| 遅い接続の裏の確認(pace)が読めない(stall中) | 2秒待ったら送る | — | — |

## 7. 参考の実装

a769357の写しで、検査をすべて通したもの。Rustの新しい2ファイルはそのまま置く。ほかはa769357に対する差分
(行番号は目安。関数名で探して当てる)。

### 7.1 `src-tauri/src/link.rs`(新。テスト込み)

```rust
//! 1つのデバイスへの要求を、1本のキューで1つずつ送る(デスクトップ版)。
//!
//! ファームは応答に要求IDを持たない(docs/PROTOCOL.md §7)。そこで、画面から頼まれた要求
//! (読み込み・読み直し・アンロック)と、押下を読み続ける要求(poll.rs)を、1つのワーカーが順に送る。
//! 直列化・タイムアウト・応答の照合・往復時間に合わせたタイムアウトの延長・諦めた要求への遅れた応答を
//! 捨てる処理はここにある(画面のhid/transport.tsのWebHidTransportと同じ決まり。ブラウザではそちらが動く)。
//!
//! ワーカーはスレッド1本で、状態を他と分け合わない(ロックが無い)。外とは`Input`の届く1本の受け口
//! (mpsc)でだけやり取りする。読み取りのスレッド(hid.rs)が届いた応答を、コマンド(commands.rs)が
//! 要求を、同じ受け口に入れる。デバイスとの口(`Io`)はhid.rsが本物を、テストが偽物を渡す。
//!
//! プロトコルの意味は知らない。「先頭の何バイトが要求と同じなら自分宛て」(echo)と、
//! 「応答が変わったら知らせる」(poll.rs)だけを扱う。

use std::collections::VecDeque;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::poll::{PollEvent, PollSpec, Poller};

/// Vialのレポートの長さ。
pub const MSG_LEN: usize = 32;
pub type Message = [u8; MSG_LEN];

/// 諦めた要求への応答が、あとから届くかもしれない窓。これを過ぎても届かなければ、要求ごと失われたとみなす。
pub const STALE_RESPONSE_WINDOW: Duration = Duration::from_secs(2);
/// タイムアウトを往復時間の何倍にするか。往復は揺れる(Bluetoothは実測444〜488ms)ので余裕を持たせる。
pub const TIMEOUT_PER_ROUND_TRIP: f64 = 3.0;
/// 往復時間から決めるタイムアウトの上限。これ以上待っても答えないものは、答えないとみなす。
pub const MAX_ADAPTIVE_TIMEOUT: Duration = Duration::from_secs(2);
/// 往復時間が短くなったときに、覚えている値を寄せる割合。長くなったときはすぐにその値にする。
const ROUND_TRIP_DECAY: f64 = 0.1;
/// 遅い接続での裏の確認(pace)が、押下を読むのを待つ上限。読めていなくても、確認が止まったままにならないように。
pub const PACE_TIMEOUT: Duration = Duration::from_secs(2);

/// 閉じたあとに届いた要求への答え。
pub const CLOSED: &str = "デバイスが開かれていない";

/// 届いた入力レポートと、受け取った時刻(読み取りのスレッドが付ける)。
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub at: Instant,
    pub data: Vec<u8>,
}

/// ワーカーの受け口に届くもの。
pub enum Input {
    Report(Report),
    /// 読み取りに失敗した(抜かれた・デバイスが消えた)。
    ReadFailed(String),
    Command(Command),
}

/// 読み続けている応答の行き先(TauriのChannel)。falseを返したら受け取る画面がもういない。
pub type EventSink = Box<dyn FnMut(PollEvent) -> bool + Send>;
/// 自分宛てでない入力レポートの行き先(WebHIDの形のinputreport。hid_openのChannel)。
pub type ReportSink = Box<dyn FnMut(Vec<u8>) -> bool + Send>;

pub enum Command {
    /// 1つ送って、照合に合う応答を返す。
    Send { request: Message, options: SendOptions, reply: Sender<SendOutcome> },
    /// 書くだけ(WebHIDの形のsendReport)。応答は自分宛てでないものとしてReportSinkへ流れる。
    WriteRaw { data: Message, reply: Sender<Result<(), String>> },
    /// 読み続ける。読み続けているものがあれば差し替える。
    StartPolling { id: u32, spec: PollSpec, sink: EventSink },
    /// 読み続けるのをやめる。idが違えば(もう差し替えたあとなら)何もしない。
    StopPolling { id: u32 },
    /// 閉じる。送ったままの要求があれば、その応答(か時間切れ)を待ってから終わる。終わったらreplyに知らせる。
    Close { reply: Option<Sender<()>> },
}

/// 1回の要求の決まり(画面のSendOptions。hid/transport.ts)。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SendOptions {
    /// 待つ時間の最低値(ms)。往復が遅ければ往復×3(上限2秒)まで延ばす。
    pub timeout_ms: u64,
    /// 投げる回数。
    pub retries: u32,
    /// 応答の先頭のこのバイト数が要求と同じなら自分宛て。0なら照合しない(0xFE系は応答に要求が残らない)。
    pub echo: u8,
    /// 読み続けている応答をこの回数読んでから送る(遅い接続での裏の確認)。0なら待たない。
    #[serde(default)]
    pub pace: u8,
}

impl SendOptions {
    /// 画面から来た値を範囲に収める。
    pub fn sanitized(self) -> Self {
        Self {
            timeout_ms: self.timeout_ms.clamp(1, 10_000),
            retries: self.retries.clamp(1, 50),
            echo: self.echo.min(MSG_LEN as u8),
            pace: self.pace.min(16),
        }
    }
}

/// 1回の要求の結果(hid/nativeHid.tsのNativeSendOutcome)。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SendOutcome {
    #[serde(rename_all = "camelCase")]
    Ok { data: Vec<u8>, round_trip_ms: Option<f64> },
    /// 時間切れ。相手が詰まっているだけかもしれない(画面はTransportErrorにする)。
    #[serde(rename_all = "camelCase")]
    Timeout { round_trip_ms: Option<f64> },
    /// 書けない・読めない・閉じた。待っても直らない(画面はTransportErrorでないErrorにする)。
    Failed { message: String },
}

/// 画面から来たバイト列を32バイトに詰める。長すぎればNone。
pub fn to_message(bytes: &[u8]) -> Option<Message> {
    let mut message = [0; MSG_LEN];
    message.get_mut(..bytes.len())?.copy_from_slice(bytes);
    Some(message)
}

/// 応答が、この要求へのものか。応答の先頭のechoバイトが要求と同じなら自分宛て。
///
/// raw HIDの入力レポートは、そのHIDを開いている全プロセスに配られる(Vialを開いたままだと、Vial宛ての
/// 応答も届く)。VIAコマンドはファームがdata[0]にコマンドIDを残すので、それで見分ける(docs/PROTOCOL.md §2)。
pub fn matches(request: &Message, response: &[u8], echo: u8) -> bool {
    let echo = usize::from(echo).min(MSG_LEN);
    response.get(..echo).is_some_and(|head| head == &request[..echo])
}

/// リンクを開いてからの時刻(ms)。画面に渡す時刻はこれ。
pub fn ms_since(epoch: Instant, at: Instant) -> f64 {
    at.saturating_duration_since(epoch).as_secs_f64() * 1000.0
}

/// 覚えている往復時間。長くなったらすぐその値に、短くなったら1割ずつ寄せる
/// (一瞬の詰まりで延びたタイムアウトは、速い応答が続くうちに戻る)。
#[derive(Debug, Default)]
pub struct RoundTrip {
    ms: Option<f64>,
}

impl RoundTrip {
    pub fn record(&mut self, sample: Duration) {
        let sample = sample.as_secs_f64() * 1000.0;
        self.ms = Some(match self.ms {
            Some(current) if sample < current => current + (sample - current) * ROUND_TRIP_DECAY,
            _ => sample,
        });
    }

    pub fn ms(&self) -> Option<f64> {
        self.ms
    }

    /// 実際に待つ時間。呼び出し側の値を最低にして、往復が遅ければ往復時間の3倍まで延ばす(上限2秒)。
    /// 測っていなければ(答えないデバイス)延ばさない。
    pub fn timeout_for(&self, requested: Duration) -> Duration {
        let Some(ms) = self.ms else { return requested };
        let adaptive =
            Duration::from_secs_f64(ms * TIMEOUT_PER_ROUND_TRIP / 1000.0).min(MAX_ADAPTIVE_TIMEOUT);
        requested.max(adaptive)
    }
}

/// タイムアウトで諦めた要求(送った時刻, 諦めた時刻)。この数だけ、届いた応答を捨てる。
///
/// 諦めた要求への応答が遅れて届くと、送り直した要求の応答として受け取ってしまい、以後ずっと
/// 1回ずつずれる(docs/BLUETOOTH.md §3)。同じコマンドなので照合では弾けない。応答は送った順に
/// 返るので、諦めた数だけ捨てれば並びが戻る。
#[derive(Debug, Default)]
pub struct StaleResponses {
    abandoned: VecDeque<(Instant, Instant)>,
}

impl StaleResponses {
    pub fn push(&mut self, sent_at: Instant, abandoned_at: Instant) {
        self.abandoned.push_back((sent_at, abandoned_at));
    }

    /// atに届いた応答が諦めた要求へのものなら、その要求を送った時刻を返す(応答は捨てる)。
    /// 最後に諦めてから窓を過ぎていたら、応答ごと失われたとみなして数え直し、Noneを返す。
    pub fn take(&mut self, at: Instant) -> Option<Instant> {
        let &(_, latest) = self.abandoned.back()?;
        if at.saturating_duration_since(latest) <= STALE_RESPONSE_WINDOW {
            return self.abandoned.pop_front().map(|(sent_at, _)| sent_at);
        }
        self.abandoned.clear();
        None
    }
}

/// デバイスとの口。hid.rsが本物(hidapiとmpsc)を、テストが時計を進めるだけの偽物を渡す。
pub trait Io {
    fn now(&self) -> Instant;
    /// deadlineまで待って、届いたものを1つ返す。deadlineがNoneなら届くまで待つ。来なければNone。
    /// 送り手がすべていなくなったら`Command::Close`を返す。
    fn recv(&mut self, deadline: Option<Instant>) -> Option<Input>;
    /// atまで眠る(読み続けるときの間隔)。このあいだに届いたものは、次のrecvで受け取る。
    fn sleep_until(&mut self, at: Instant);
    /// 32バイトの要求を書く。
    fn write(&mut self, data: &Message) -> Result<(), String>;
}

enum Job {
    Send { request: Message, options: SendOptions, reply: Sender<SendOutcome> },
    Raw { data: Message, reply: Sender<Result<(), String>> },
}

impl Job {
    fn pace(&self) -> u8 {
        match self {
            Job::Send { options, .. } => options.pace,
            Job::Raw { .. } => 0,
        }
    }
}

/// 1回の要求(送り直しを含む)の結果。
enum Exchange {
    Answered(Report),
    TimedOut,
    Failed(String),
    /// 閉じるよう頼まれた。結果は使わない。
    Closed,
}

pub struct Worker<I: Io> {
    io: I,
    /// 画面に渡す時刻の原点。
    epoch: Instant,
    round_trip: RoundTrip,
    stale: StaleResponses,
    queue: VecDeque<Job>,
    poll: Option<Poller>,
    /// 読み続けている応答を読めた回数(paceに使う)。
    reads: u64,
    /// 最後にpaceの付いた要求を送ったときのreads。
    paced_reads: u64,
    /// 先頭のpaceの付いた要求が、読むのを待ち始めた時刻。
    pace_since: Option<Instant>,
    unclaimed: Option<ReportSink>,
    /// 書けない・読めないと分かったときの理由。以後の要求はすぐこれで失敗させる。
    broken: Option<String>,
    closing: bool,
    close_replies: Vec<Sender<()>>,
}

impl<I: Io> Worker<I> {
    pub fn new(io: I, unclaimed: Option<ReportSink>) -> Self {
        let epoch = io.now();
        Self {
            io,
            epoch,
            round_trip: RoundTrip::default(),
            stale: StaleResponses::default(),
            queue: VecDeque::new(),
            poll: None,
            reads: 0,
            paced_reads: 0,
            pace_since: None,
            unclaimed,
            broken: None,
            closing: false,
            close_replies: Vec::new(),
        }
    }

    /// 閉じるよう頼まれるまで回す。閉じ終わったら知らせる先を返す(ハンドルを閉じてから知らせるため)。
    pub fn run(&mut self) -> Vec<Sender<()>> {
        loop {
            self.drain();
            if self.closing {
                self.abandon(CLOSED);
                return std::mem::take(&mut self.close_replies);
            }
            let now = self.io.now();
            if let Some(job) = self.next_job(now) {
                self.run_job(job);
                continue;
            }
            if let Some(due) = self.poll.as_ref().map(|poll| poll.next_at) {
                if now >= due {
                    self.run_poll();
                } else {
                    let wake = self.pace_deadline().map_or(due, |deadline| deadline.min(due));
                    self.io.sleep_until(wake);
                }
                continue;
            }
            // 何もしていない。次のものが届くまで待つ
            if let Some(input) = self.io.recv(None) {
                self.accept(input);
            }
        }
    }

    /// 内部のエラー(panic)などで止まるとき。読み続けている先と、待っている要求に失敗を知らせる。
    pub fn abandon(&mut self, message: &str) {
        self.fail_polling(message);
        for job in self.queue.drain(..) {
            match job {
                Job::Send { reply, .. } => {
                    let _ = reply.send(SendOutcome::Failed { message: message.to_owned() });
                }
                Job::Raw { reply, .. } => {
                    let _ = reply.send(Err(message.to_owned()));
                }
            }
        }
    }

    /// 届いているものを待たずに片付ける。
    fn drain(&mut self) {
        while !self.closing {
            let now = self.io.now();
            let Some(input) = self.io.recv(Some(now)) else { break };
            self.accept(input);
        }
    }

    /// 要求を待っていないときに届いたものを受け取る。
    fn accept(&mut self, input: Input) {
        match input {
            Input::Command(command) => self.accept_command(command),
            Input::Report(report) => {
                // 諦めた要求への応答なら、往復時間だけ測って捨てる
                if let Some(sent_at) = self.stale.take(report.at) {
                    self.round_trip.record(report.at.saturating_duration_since(sent_at));
                } else {
                    self.forward(report.data);
                }
            }
            Input::ReadFailed(error) => {
                let message = format!("デバイスから読めなかった: {error}");
                self.break_down(message);
            }
        }
    }

    fn accept_command(&mut self, command: Command) {
        match command {
            Command::Send { request, options, reply } => {
                self.queue.push_back(Job::Send { request, options, reply });
            }
            Command::WriteRaw { data, reply } => self.queue.push_back(Job::Raw { data, reply }),
            Command::StartPolling { id, spec, sink } => {
                let mut poller = Poller::new(id, spec, sink, self.io.now());
                if let Some(message) = &self.broken {
                    poller.failed(message);
                } else {
                    self.poll = Some(poller);
                }
            }
            Command::StopPolling { id } => {
                if self.poll.as_ref().is_some_and(|poll| poll.id == id) {
                    self.poll = None;
                }
            }
            Command::Close { reply } => {
                self.closing = true;
                self.close_replies.extend(reply);
            }
        }
    }

    /// 自分宛てでない入力レポートを、WebHIDの形の受け口へ流す。
    fn forward(&mut self, data: Vec<u8>) {
        if let Some(sink) = self.unclaimed.as_mut()
            && !sink(data)
        {
            self.unclaimed = None;
        }
    }

    /// 次に送る要求。paceの付いた要求は、読み続けているあいだは、その回数読むまで(上限PACE_TIMEOUT)待たせる。
    fn next_job(&mut self, now: Instant) -> Option<Job> {
        let pace = self.queue.front()?.pace();
        if pace > 0 && self.poll.is_some() {
            let since = *self.pace_since.get_or_insert(now);
            let short = self.reads < self.paced_reads + u64::from(pace);
            if short && now.saturating_duration_since(since) < PACE_TIMEOUT {
                return None;
            }
        }
        self.pace_since = None;
        if pace > 0 {
            self.paced_reads = self.reads;
        }
        self.queue.pop_front()
    }

    fn pace_deadline(&self) -> Option<Instant> {
        self.pace_since.map(|since| since + PACE_TIMEOUT)
    }

    fn run_job(&mut self, job: Job) {
        match job {
            Job::Send { request, options, reply } => {
                let timeout = Duration::from_millis(options.timeout_ms);
                let outcome = match self.exchange(&request, options.echo, timeout, options.retries)
                {
                    Exchange::Answered(report) => {
                        SendOutcome::Ok { data: report.data, round_trip_ms: self.round_trip.ms() }
                    }
                    Exchange::TimedOut => {
                        SendOutcome::Timeout { round_trip_ms: self.round_trip.ms() }
                    }
                    Exchange::Failed(message) => SendOutcome::Failed { message },
                    Exchange::Closed => SendOutcome::Failed { message: CLOSED.to_owned() },
                };
                let _ = reply.send(outcome);
            }
            Job::Raw { data, reply } => {
                let result = match self.broken.clone() {
                    Some(message) => Err(message),
                    None => self.io.write(&data).map_err(|error| {
                        let message = format!("デバイスに書き込めなかった: {error}");
                        self.break_down(message.clone());
                        message
                    }),
                };
                let _ = reply.send(result);
            }
        }
    }

    fn run_poll(&mut self) {
        let Some(poll) = self.poll.as_ref() else { return };
        let (id, request, echo, timeout, retries) =
            (poll.id, poll.request, poll.echo, poll.timeout, poll.retries);
        let started = self.io.now();
        let result = self.exchange(&request, echo, timeout, retries);
        if matches!(result, Exchange::Answered(_)) {
            self.reads += 1;
        }
        let now = self.io.now();
        let (epoch, round_trip) = (self.epoch, self.round_trip.ms());
        // 読んでいるあいだに止められた・差し替えられたら、結果は使わない
        let Some(poll) = self.poll.as_mut().filter(|poll| poll.id == id) else { return };
        match result {
            Exchange::Answered(report) => poll.answered(started, report, round_trip, epoch),
            Exchange::TimedOut => poll.timed_out(now, epoch),
            // 読み続けている先には、break_downが知らせて捨てている
            Exchange::Failed(_) | Exchange::Closed => return,
        }
        poll.flush_stats(now, round_trip, epoch);
        if poll.closed {
            self.poll = None;
        }
    }

    /// 1つ送って、照合に合う応答を待つ。時間切れなら送り直す(retries回まで)。
    ///
    /// 待っているあいだに届いたコマンドはキューに積むだけで、いまの要求は追い越さない。
    /// 閉じるよう頼まれたら、いま送ったものの応答(か時間切れ)までは待ち、送り直さない。
    fn exchange(
        &mut self,
        request: &Message,
        echo: u8,
        timeout: Duration,
        retries: u32,
    ) -> Exchange {
        for _ in 0..retries.max(1) {
            if self.closing {
                return Exchange::Closed;
            }
            if let Some(message) = &self.broken {
                return Exchange::Failed(message.clone());
            }
            let sent_at = self.io.now();
            if let Err(error) = self.io.write(request) {
                let message = format!("デバイスに書き込めなかった: {error}");
                self.break_down(message.clone());
                return Exchange::Failed(message);
            }
            let mut deadline = sent_at + self.round_trip.timeout_for(timeout);
            loop {
                let Some(input) = self.io.recv(Some(deadline)) else {
                    // 時間切れ。応答はあとから届くかもしれないので、届いたら捨てて並びを戻す
                    self.stale.push(sent_at, self.io.now());
                    break;
                };
                match input {
                    Input::Report(report) => {
                        if let Some(stale_sent_at) = self.stale.take(report.at) {
                            // 諦めた要求への応答。往復時間が分かったので、いま待っている期限を延ばす
                            self.round_trip
                                .record(report.at.saturating_duration_since(stale_sent_at));
                            deadline = deadline.max(sent_at + self.round_trip.timeout_for(timeout));
                            continue;
                        }
                        if !matches(request, &report.data, echo) {
                            self.forward(report.data); // ほかのアプリ宛て。捨てて待ち続ける
                            continue;
                        }
                        self.round_trip.record(report.at.saturating_duration_since(sent_at));
                        if self.closing {
                            return Exchange::Closed;
                        }
                        return Exchange::Answered(report);
                    }
                    Input::ReadFailed(error) => {
                        let message = format!("デバイスから読めなかった: {error}");
                        self.break_down(message.clone());
                        return Exchange::Failed(message);
                    }
                    Input::Command(command) => self.accept_command(command),
                }
            }
        }
        if self.closing { Exchange::Closed } else { Exchange::TimedOut }
    }

    /// 書けない・読めないと分かった。読み続けている先に知らせ、以後の要求はすぐ失敗させる。
    fn break_down(&mut self, message: String) {
        self.fail_polling(&message);
        self.broken = Some(message);
    }

    fn fail_polling(&mut self, message: &str) {
        if let Some(mut poll) = self.poll.take() {
            poll.failed(message);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{self, Receiver};
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::poll::{FAST_INTERVAL, StatsBatch};

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    const MATRIX: [u8; 2] = [0x02, 0x03];

    fn message(bytes: &[u8]) -> Message {
        to_message(bytes).unwrap()
    }

    /// 時計を進めるだけの偽のデバイス。書かれた要求に、ファームと同じく「要求の上に押下を書いて」答える。
    ///
    /// 時刻は`base + t`。recv / sleep_untilは、待つ代わりに時計をそこまで進める。
    /// 台本(`inbox`)には、届く時刻と中身(コマンド・応答)を並べる。応答は送った順に返す(実機と同じ)。
    struct FakeIo {
        base: Instant,
        t: Duration,
        inbox: Vec<(Duration, u64, Input)>,
        seq: u64,
        /// 応答を返すまでの時間。
        latency: Duration,
        /// 次の1往復だけ、さらにこれだけ遅らせる(詰まりの再現)。
        stall_next: Duration,
        /// この数だけ、応答を返さない(要求ごと失われた・答えないデバイス)。
        drop_next: usize,
        /// 何番目(0から)の書き込みの応答を、さらにどれだけ遅らせるか(詰まりの再現)。
        stalls: Vec<(usize, Duration)>,
        /// 書き込みを失敗させる(ケーブルが抜けた)。
        write_error: Option<String>,
        /// (この時刻から, data[2]に入る押下)。応答を作る時点で最後のもの。
        matrix: Vec<(Duration, u8)>,
        last_response: Duration,
        writes: Vec<(Duration, Message)>,
    }

    impl FakeIo {
        fn new() -> Self {
            Self {
                base: Instant::now(),
                t: Duration::ZERO,
                inbox: Vec::new(),
                seq: 0,
                latency: ms(1),
                stall_next: Duration::ZERO,
                drop_next: 0,
                stalls: Vec::new(),
                write_error: None,
                matrix: Vec::new(),
                last_response: Duration::ZERO,
                writes: Vec::new(),
            }
        }

        fn schedule(&mut self, at: Duration, input: Input) {
            self.seq += 1;
            self.inbox.push((at, self.seq, input));
        }

        fn command(&mut self, at: Duration, command: Command) {
            self.schedule(at, Input::Command(command));
        }

        fn close_at(&mut self, at: Duration) {
            self.command(at, Command::Close { reply: None });
        }

        fn pressed_at(&mut self, at: Duration, value: u8) {
            self.matrix.push((at, value));
        }

        fn matrix_now(&self) -> u8 {
            self.matrix.iter().rfind(|(at, _)| *at <= self.t).map_or(0, |(_, v)| *v)
        }

        /// 書かれた要求の記録のうち、押下を読む要求の時刻(ms)。
        fn matrix_writes(&self) -> Vec<u64> {
            self.writes
                .iter()
                .filter(|(_, data)| data[..2] == MATRIX)
                .map(|(at, _)| at.as_millis() as u64)
                .collect()
        }
    }

    impl Io for FakeIo {
        fn now(&self) -> Instant {
            self.base + self.t
        }

        fn recv(&mut self, deadline: Option<Instant>) -> Option<Input> {
            let next = (0..self.inbox.len()).min_by_key(|&i| (self.inbox[i].0, self.inbox[i].1));
            let limit = deadline.map(|d| d.saturating_duration_since(self.base));
            match (next, limit) {
                (Some(i), limit) if limit.is_none_or(|limit| self.inbox[i].0 <= limit) => {
                    let (at, _, input) = self.inbox.remove(i);
                    self.t = self.t.max(at);
                    Some(input)
                }
                (_, Some(limit)) => {
                    self.t = self.t.max(limit);
                    None
                }
                (None, None) => panic!("台本が尽きた(close_atを入れ忘れた)"),
                _ => unreachable!(),
            }
        }

        fn sleep_until(&mut self, at: Instant) {
            self.t = self.t.max(at.saturating_duration_since(self.base));
        }

        fn write(&mut self, data: &Message) -> Result<(), String> {
            self.writes.push((self.t, *data));
            if let Some(error) = &self.write_error {
                return Err(error.clone());
            }
            if self.drop_next > 0 {
                self.drop_next -= 1;
                return Ok(());
            }
            // ファームは受け取ったバッファを書き換えて返す。押下を読む要求ならdata[2]から押下
            let mut response = data.to_vec();
            if data[..2] == MATRIX {
                response[2] = self.matrix_now();
            }
            let index = self.writes.len() - 1;
            let stall: Duration =
                self.stalls.iter().filter(|(i, _)| *i == index).map(|(_, d)| *d).sum();
            let at = (self.t + self.latency + self.stall_next + stall).max(self.last_response);
            self.stall_next = Duration::ZERO;
            self.last_response = at;
            self.schedule(at, Input::Report(Report { at: self.base + at, data: response }));
            Ok(())
        }
    }

    type Events = Arc<Mutex<Vec<(Duration, PollEvent)>>>;

    /// 読み続けた応答を、届いた時刻(リンクの時計)と一緒に記録する。
    fn recorder() -> (Events, EventSink) {
        let events: Events = Arc::default();
        let sink_events = Arc::clone(&events);
        let sink: EventSink = Box::new(move |event| {
            let at = match &event {
                PollEvent::Data { at_ms, .. }
                | PollEvent::Timeout { at_ms }
                | PollEvent::Stats { at_ms, .. } => Duration::from_secs_f64(at_ms / 1000.0),
                PollEvent::Failed { .. } => Duration::ZERO,
            };
            sink_events.lock().unwrap().push((at, event));
            true
        });
        (events, sink)
    }

    fn matrix_spec() -> PollSpec {
        PollSpec {
            request: MATRIX.to_vec(),
            echo: 2,
            timeout_ms: 200,
            retries: 3,
            retry_delay_ms: 100,
        }
    }

    fn send(
        io: &mut FakeIo,
        at: Duration,
        request: &[u8],
        options: SendOptions,
    ) -> Receiver<SendOutcome> {
        let (reply, outcome) = mpsc::channel();
        io.command(at, Command::Send { request: message(request), options, reply });
        outcome
    }

    const LONG: SendOptions = SendOptions { timeout_ms: 500, retries: 20, echo: 1, pace: 0 };

    fn run(io: FakeIo) -> FakeIo {
        let mut worker = Worker::new(io, None);
        worker.run();
        worker.io
    }

    fn data_events(events: &Events) -> Vec<(u64, u8)> {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(at, event)| match event {
                PollEvent::Data { data, .. } => Some((at.as_millis() as u64, data[2])),
                _ => None,
            })
            .collect()
    }

    // --- 純粋な部品 ---

    #[test]
    fn 往復時間は長くなったらすぐ_短くなったら1割ずつ寄せる() {
        let mut round_trip = RoundTrip::default();
        assert_eq!(round_trip.ms(), None);
        round_trip.record(ms(10));
        round_trip.record(ms(100));
        assert_eq!(round_trip.ms(), Some(100.0));
        round_trip.record(ms(0));
        assert!((round_trip.ms().unwrap() - 90.0).abs() < 1e-9);
    }

    #[test]
    fn タイムアウトは往復の3倍まで延ばし_上限は2秒() {
        let mut round_trip = RoundTrip::default();
        assert_eq!(round_trip.timeout_for(ms(200)), ms(200)); // 測っていなければ延ばさない
        round_trip.record(ms(3));
        assert_eq!(round_trip.timeout_for(ms(200)), ms(200)); // USBなら呼び出し側の値のまま
        round_trip.record(ms(470));
        assert_eq!(round_trip.timeout_for(ms(200)), ms(1410));
        round_trip.record(ms(900));
        assert_eq!(round_trip.timeout_for(ms(200)), MAX_ADAPTIVE_TIMEOUT);
    }

    #[test]
    fn 諦めた要求の数だけ捨て_窓を過ぎたら数え直す() {
        let t0 = Instant::now();
        let mut stale = StaleResponses::default();
        assert_eq!(stale.take(t0), None);
        stale.push(t0, t0 + ms(200));
        stale.push(t0 + ms(200), t0 + ms(400));
        assert_eq!(stale.take(t0 + ms(450)), Some(t0));
        // 諦める前に届いていたもの(読むのが遅れただけ)も、諦めた要求への応答
        assert_eq!(stale.take(t0 + ms(399)), Some(t0 + ms(200)));
        assert_eq!(stale.take(t0 + ms(500)), None);

        stale.push(t0, t0 + ms(200));
        assert_eq!(stale.take(t0 + ms(200) + STALE_RESPONSE_WINDOW + ms(1)), None);
        assert_eq!(stale.take(t0 + ms(3000)), None); // 数え直したので、もう捨てない
    }

    #[test]
    fn 先頭のechoバイトが要求と同じなら自分宛て() {
        let request = message(&[0x12, 0x00, 0x1c, 0x1c]);
        let mut response = request.to_vec();
        response[4] = 0xAB;
        assert!(matches(&request, &response, 4));
        response[2] = 0x00; // オフセットが違う(別の要求への応答)
        assert!(!matches(&request, &response, 4));
        assert!(matches(&request, &[0x99], 0)); // 0xFE系は照合しない
        assert!(!matches(&request, &[0x12], 4)); // 短すぎる
    }

    #[test]
    fn 画面から来た送り方を範囲に収める() {
        let options = SendOptions { timeout_ms: 0, retries: 1000, echo: 99, pace: 99 }.sanitized();
        assert_eq!(options, SendOptions { timeout_ms: 1, retries: 50, echo: 32, pace: 16 });
        assert!(to_message(&[0; 33]).is_none());
        assert_eq!(to_message(&[1, 2]).unwrap()[..3], [1, 2, 0]);
    }

    #[test]
    fn 結果はkindの付いたcamel_caseで画面に渡す() {
        let ok = SendOutcome::Ok { data: vec![1], round_trip_ms: Some(2.5) };
        assert_eq!(
            serde_json::to_value(ok).unwrap(),
            serde_json::json!({ "kind": "ok", "data": [1], "roundTripMs": 2.5 })
        );
        let timeout = SendOutcome::Timeout { round_trip_ms: None };
        assert_eq!(
            serde_json::to_value(timeout).unwrap(),
            serde_json::json!({ "kind": "timeout", "roundTripMs": null })
        );
        let options: SendOptions = serde_json::from_value(
            serde_json::json!({ "timeoutMs": 200, "retries": 3, "echo": 2 }),
        )
        .unwrap();
        assert_eq!(options.pace, 0);
    }

    // --- ワーカー ---

    #[test]
    fn 要求は1つずつ送り_前の応答が来るまで次を書かない() {
        let mut io = FakeIo::new();
        io.latency = ms(5);
        let first = send(&mut io, ms(0), &[0x01], LONG);
        let second = send(&mut io, ms(0), &[0x11], LONG);
        io.close_at(ms(100));
        let io = run(io);
        let writes: Vec<_> = io.writes.iter().map(|(at, data)| (at.as_millis(), data[0])).collect();
        assert_eq!(writes, vec![(0, 0x01), (5, 0x11)]);
        assert!(
            matches!(first.try_recv().unwrap(), SendOutcome::Ok { data, .. } if data[0] == 0x01)
        );
        assert!(
            matches!(second.try_recv().unwrap(), SendOutcome::Ok { data, .. } if data[0] == 0x11)
        );
    }

    #[test]
    fn ほかのアプリ宛ての応答は捨てて待ち_受け口へ流す() {
        let mut io = FakeIo::new();
        io.latency = ms(10);
        let outcome = send(&mut io, ms(0), &MATRIX, SendOptions { echo: 2, ..LONG });
        // Vialが送った別の要求への応答が、先に届く
        io.schedule(
            ms(3),
            Input::Report(Report { at: io.base + ms(3), data: vec![0x12, 0, 0, 4] }),
        );
        io.close_at(ms(50));
        let forwarded = Arc::new(Mutex::new(Vec::new()));
        let sink_forwarded = Arc::clone(&forwarded);
        let mut worker = Worker::new(
            io,
            Some(Box::new(move |data| {
                sink_forwarded.lock().unwrap().push(data);
                true
            })),
        );
        worker.run();
        assert!(
            matches!(outcome.try_recv().unwrap(), SendOutcome::Ok { data, .. } if data[..2] == MATRIX)
        );
        assert_eq!(forwarded.lock().unwrap().as_slice(), &[vec![0x12, 0, 0, 4]]);
    }

    #[test]
    fn 時間切れで送り直しても_遅れて届いた前の応答は捨てる() {
        // docs/BLUETOOTH.md §3。1往復目だけ詰まり、送り直すまでのあいだに押す。
        // 前の応答を受け取ると「離している」に見える
        let mut io = FakeIo::new();
        io.latency = ms(20);
        io.stall_next = ms(300);
        io.pressed_at(ms(100), 1);
        let outcome = send(
            &mut io,
            ms(0),
            &MATRIX,
            SendOptions { timeout_ms: 200, retries: 3, echo: 2, pace: 0 },
        );
        io.close_at(ms(2000));
        let io = run(io);
        let SendOutcome::Ok { data, .. } = outcome.try_recv().unwrap() else {
            panic!("読めなかった")
        };
        assert_eq!(data[2], 1);
        assert_eq!(io.matrix_writes().len(), 2);
    }

    #[test]
    fn 往復が遅ければ_捨てる応答から往復を測って待つ時間を延ばす() {
        // Bluetooth(往復470ms)。1回目は200msで諦めるが、遅れて届いた応答で往復が分かり、
        // 送り直した方の期限を延ばして間に合わせる。以後は送り直さない
        let mut io = FakeIo::new();
        io.latency = ms(470);
        let opts = SendOptions { timeout_ms: 200, retries: 3, echo: 2, pace: 0 };
        let first = send(&mut io, ms(0), &MATRIX, opts);
        let second = send(&mut io, ms(0), &MATRIX, opts);
        io.close_at(ms(5000));
        let io = run(io);
        assert!(matches!(first.try_recv().unwrap(), SendOutcome::Ok { .. }));
        let SendOutcome::Ok { round_trip_ms, .. } = second.try_recv().unwrap() else { panic!() };
        assert!(round_trip_ms.unwrap() >= 400.0);
        // 1回目の応答(470ms)が届くのは2回目の期限(400ms)のあとなので、1回目の呼び出しでは3回送る。
        // 2回目の呼び出しは、覚えた往復で待つので送り直さない
        assert_eq!(io.matrix_writes(), vec![0, 200, 400, 870]);
    }

    #[test]
    fn 答えないデバイスでは延ばさず_回数だけ送って時間切れ() {
        let mut io = FakeIo::new();
        io.drop_next = usize::MAX;
        let outcome = send(
            &mut io,
            ms(0),
            &MATRIX,
            SendOptions { timeout_ms: 200, retries: 3, echo: 2, pace: 0 },
        );
        io.close_at(ms(5000));
        let io = run(io);
        assert_eq!(outcome.try_recv().unwrap(), SendOutcome::Timeout { round_trip_ms: None });
        assert_eq!(io.matrix_writes(), vec![0, 200, 400]);
    }

    #[test]
    fn 書けなければすぐ失敗し_以後の要求も読み続けるのも止まる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.write_error = Some("ケーブルが抜けた".into());
        let later = send(&mut io, ms(10), &[0x01], LONG);
        io.close_at(ms(100));
        let io = run(io);
        assert_eq!(io.writes.len(), 1); // 送り直さない
        let failed = PollEvent::Failed {
            message: "デバイスに書き込めなかった: ケーブルが抜けた".into(),
        };
        assert_eq!(
            events.lock().unwrap().iter().map(|(_, e)| e.clone()).collect::<Vec<_>>(),
            vec![failed]
        );
        assert_eq!(
            later.try_recv().unwrap(),
            SendOutcome::Failed {
                message: "デバイスに書き込めなかった: ケーブルが抜けた".into()
            }
        );
    }

    #[test]
    fn 読めなくなったら読み続ける先に知らせる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.schedule(ms(30), Input::ReadFailed("デバイスが消えた".into()));
        io.close_at(ms(100));
        let io = run(io);
        let last = events.lock().unwrap().last().cloned().unwrap().1;
        assert_eq!(
            last,
            PollEvent::Failed {
                message: "デバイスから読めなかった: デバイスが消えた".into()
            }
        );
        let writes_after = io.writes.iter().filter(|(at, _)| *at > ms(30)).count();
        assert_eq!(writes_after, 0);
    }

    #[test]
    fn 応答が変わったときだけ知らせ_最初の1回は必ず知らせる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.pressed_at(ms(50), 1);
        io.pressed_at(ms(90), 0);
        io.close_at(ms(200));
        run(io);
        // 4msごとに読む。押したのは50ms、離したのは90msで、そのあとの最初の読み取りで知らせる
        assert_eq!(data_events(&events), vec![(1, 0), (53, 1), (93, 0)]);
    }

    #[test]
    fn 速い接続は4msごと_遅い接続は応答を受けたらすぐ次を送る() {
        let mut fast = FakeIo::new();
        let (_, sink) = recorder();
        fast.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        fast.close_at(ms(30));
        let fast = run(fast);
        let step = FAST_INTERVAL.as_millis() as u64;
        assert_eq!(fast.matrix_writes(), (0..=7).map(|i| i * step).collect::<Vec<_>>());

        // 往復470ms。間隔(20ms)より往復が長いので待たない。要求は重ねない
        let mut slow = FakeIo::new();
        slow.latency = ms(470);
        let (_, sink) = recorder();
        slow.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        slow.close_at(ms(1500));
        let slow = run(slow);
        let writes = slow.matrix_writes();
        assert_eq!(&writes[..3], &[0, 200, 400]); // 往復が分かるまでは200msごとに送り直す
        // 往復が分かったら、応答が来るたびにすぐ次
        assert_eq!(&writes[3..], &[870, 1340]);
    }

    #[test]
    fn 画面からの要求は_読み続けるあいだに割り込む() {
        let mut io = FakeIo::new();
        io.latency = ms(2);
        let (_, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        let outcome = send(&mut io, ms(5), &[0x12, 0, 0, 28], SendOptions { echo: 4, ..LONG });
        io.close_at(ms(30));
        let io = run(io);
        assert!(matches!(outcome.try_recv().unwrap(), SendOutcome::Ok { .. }));
        // 4msの読み取り(4〜6ms)が終わってすぐ送り、そのあとも4msごとの読み取りは続く
        let keymap_at: Vec<_> =
            io.writes.iter().filter(|(_, d)| d[0] == 0x12).map(|(at, _)| at.as_millis()).collect();
        assert_eq!(keymap_at, vec![6]);
        assert!(io.matrix_writes().contains(&12));
    }

    #[test]
    fn paceの付いた要求は_読み続けている応答をその回数読んでから送る() {
        // 遅い接続での裏の確認。交互に並ぶと、押下を約1秒に1回しか読めない
        let mut io = FakeIo::new();
        io.latency = ms(100);
        let (_, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        let paced = SendOptions { echo: 4, pace: 3, ..LONG };
        let mut outcomes = Vec::new();
        for _ in 0..3 {
            outcomes.push(send(&mut io, ms(0), &[0x12, 0, 0, 28], paced));
        }
        io.close_at(ms(3000));
        let io = run(io);
        let kinds: String =
            io.writes.iter().map(|(_, d)| if d[0] == 0x12 { 'K' } else { 'm' }).collect();
        assert!(kinds.starts_with("mmmKmmmKmmmKm"), "{kinds}");
        assert!(outcomes.iter().all(|o| matches!(o.try_recv(), Ok(SendOutcome::Ok { .. }))));
    }

    #[test]
    fn 読み続けていなければpaceは待たない() {
        let mut io = FakeIo::new();
        let outcome =
            send(&mut io, ms(0), &[0x12, 0, 0, 28], SendOptions { echo: 4, pace: 3, ..LONG });
        io.close_at(ms(100));
        let io = run(io);
        assert!(matches!(outcome.try_recv().unwrap(), SendOutcome::Ok { .. }));
        assert_eq!(io.writes[0].0, ms(0));
    }

    #[test]
    fn 読めなかったら知らせて100ms置いて読み続け_戻ったら変わっていなくても知らせる() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.command(ms(2), Command::StopPolling { id: 99 }); // 違う番号では止まらない
        // 2回目の読み取り(4ms)で詰まる。応答は3回とも諦めたあと(651ms)にまとめて届く
        io.stalls = vec![(1, ms(646))];
        io.close_at(ms(730));
        let io = run(io);
        let timeouts: Vec<u64> = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, PollEvent::Timeout { .. }))
            .map(|(at, _)| at.as_millis() as u64)
            .collect();
        assert_eq!(timeouts, vec![604]);
        // 遅れて届いた3つは捨てる。押下は変わっていないが、戻ったことを知らせる(画面の「応答待ち」を解く)
        assert_eq!(data_events(&events), vec![(1, 0), (705, 0)]);
        // 詰まりで往復が延びたので、ふだんの間隔(20ms)に戻している
        assert_eq!(io.matrix_writes(), vec![0, 4, 204, 404, 704, 724]);
    }

    #[test]
    fn 一秒ごとに集計を送る() {
        let mut io = FakeIo::new();
        let (events, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.pressed_at(ms(500), 1);
        io.close_at(ms(1010));
        run(io);
        let stats: Vec<StatsBatch> = events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, e)| match e {
                PollEvent::Stats { stats, .. } => Some(stats.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(stats.len(), 1);
        let batch = &stats[0];
        assert_eq!(batch.reads, 251); // 0, 4, …, 1000ms
        assert_eq!(batch.changes, 1);
        assert_eq!(batch.target_ms, 4);
        assert_eq!(batch.interval.counts, vec![(4, 250)]);
        assert_eq!(batch.round_trip_changed.counts, vec![(1, 1)]);
        assert_eq!(batch.round_trip_unchanged.counts, vec![(1, 250)]);
        assert_eq!(batch.round_trip_ms, Some(1.0));
    }

    #[test]
    fn 止めるのは同じ番号のときだけ_始め直すと差し替える() {
        let mut io = FakeIo::new();
        let (first, sink) = recorder();
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        let (second, sink) = recorder();
        io.command(ms(10), Command::StartPolling { id: 2, spec: matrix_spec(), sink });
        io.command(ms(20), Command::StopPolling { id: 1 }); // もう差し替えたあと
        io.pressed_at(ms(30), 1);
        io.command(ms(50), Command::StopPolling { id: 2 });
        io.pressed_at(ms(60), 0);
        io.close_at(ms(100));
        let io = run(io);
        assert_eq!(data_events(&first), vec![(1, 0)]);
        assert_eq!(data_events(&second), vec![(13, 0), (33, 1)]);
        assert!(io.matrix_writes().iter().all(|&at| at < 50));
    }

    #[test]
    fn 閉じるときは送ったままの要求の応答を待ち_待っている要求は失敗させる() {
        // 閉じた直後に新しいウィンドウが同じキーボードに話しかけると、遅れて届いた応答を
        // 照合できない0xFE系の応答として受け取ってしまう(docs/ARCHITECTURE.md §6)
        let mut io = FakeIo::new();
        io.latency = ms(450);
        let first = send(&mut io, ms(0), &[0xFE, 0x00], SendOptions { echo: 0, ..LONG });
        let queued = send(&mut io, ms(1), &[0xFE, 0x01], SendOptions { echo: 0, ..LONG });
        let (reply, closed) = mpsc::channel();
        io.command(ms(100), Command::Close { reply: Some(reply) });
        let mut worker = Worker::new(io, None);
        let replies = worker.run();
        assert_eq!(worker.io.t, ms(450)); // 応答が届くまで待った
        assert_eq!(worker.io.writes.len(), 1); // 次は送らない
        assert_eq!(first.try_recv().unwrap(), SendOutcome::Failed { message: CLOSED.into() });
        assert_eq!(queued.try_recv().unwrap(), SendOutcome::Failed { message: CLOSED.into() });
        // 知らせるのは、呼んだ側(hid.rs)がハンドルを閉じてから
        assert!(closed.try_recv().is_err());
        for reply in replies {
            reply.send(()).unwrap();
        }
        assert!(closed.try_recv().is_ok());
    }

    #[test]
    fn 受け取る画面がいなくなったら読み続けるのをやめる() {
        let mut io = FakeIo::new();
        let sink: EventSink = Box::new(|_| false);
        io.command(ms(0), Command::StartPolling { id: 1, spec: matrix_spec(), sink });
        io.close_at(ms(100));
        let io = run(io);
        assert_eq!(io.matrix_writes(), vec![0]);
    }
}
```

### 7.2 `src-tauri/src/poll.rs`(新。テスト込み)

```rust
//! 押下を読み続ける側の決まりごと(link.rsのワーカーが使う)。HIDもTauriも知らない。
//!
//! 画面から渡されるのは「このバイト列を送り続けて、応答が変わったら知らせて」(PollSpec)だけで、
//! matrixの意味は知らない。比べるのは応答の32バイト全体。ファームは受け取った要求の上に押下を
//! 書いて返し、残りは要求のまま(0)なので、押下が変わらなければ応答も変わらない
//! (vial-qmkの`via.c`、RMKの`host/via/mod.rs`。docs/PROTOCOL.md §2)。
//!
//! 読む間隔の決め方と、遅れのログに載せる集計もここに置く。画面の側(session/pollInterval.ts、
//! session/latencyStats.ts)はブラウザとモックのときに使い、デスクトップ版ではこちらが使われる。

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::link::{EventSink, MSG_LEN, Message, Report, ms_since, to_message};

/// 往復が速い接続(USB)で読む間隔。
///
/// RMKのraw HIDは1msごとの転送(`usb/mod.rs`の`poll_ms: 1`)で、往復は数ms。4msごとなら、
/// 押してから読むまでの待ちは平均2ms(8msごとなら4ms)。これより詰めても、画面の次のフレームを
/// 待つ分(60Hzで平均8.3ms)が残り、キーボードとUSBの往来とCPUの起床が増えるだけ。
pub const FAST_INTERVAL: Duration = Duration::from_millis(4);
/// ふだんの間隔。vial-guiと同じ20ms。往復がこれより長い接続(Bluetooth)では、応答を受けたらすぐ次を送る
/// (要求は重ねない)。
pub const NORMAL_INTERVAL: Duration = Duration::from_millis(20);
/// 往復がこれ以下(ms)なら速い接続とみなす。
pub const FAST_LINK_ENTER_MS: f64 = 10.0;
/// 速い間隔のあいだに往復がこれ以上(ms)になったら、すぐふだんの間隔に戻す。
pub const FAST_LINK_LEAVE_MS: f64 = 30.0;
/// ふだんの間隔に戻したあと、次に縮めるまで待つ時間。境目の近くで揺れても切り替えを減らす。
pub const FAST_HOLD: Duration = Duration::from_secs(2);
/// 集計(PollEvent::Stats)を画面に送る間隔。遅れのログ(1分ごと・10分ごと)の窓の区切りはこれ刻みになる。
pub const STATS_EVERY: Duration = Duration::from_secs(1);
/// 集計の箱の上限(ms)。画面の`LATENCY_HISTOGRAM_MAX_MS`と同じ。
pub const HISTOGRAM_MAX_MS: u16 = 2000;

/// 読み続ける要求(画面のPollSpec。hid/transport.ts)。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PollSpec {
    /// 送るバイト列(32バイト以内。足りない分は0で埋める)。
    pub request: Vec<u8>,
    /// 応答の先頭のこのバイト数が要求と同じなら自分宛て(link.rsの`matches`)。
    pub echo: u8,
    /// 待つ時間の最低値(ms)。往復が遅ければ延ばす(link.rsの`RoundTrip::timeout_for`)。
    pub timeout_ms: u64,
    /// 1回読むのに投げる回数。
    pub retries: u32,
    /// 読めなかった(時間切れ)あと、次を投げるまでの待ち(ms)。詰まっている相手に間を置く。
    pub retry_delay_ms: u64,
}

impl PollSpec {
    /// 画面から来た値を確かめる。要求が32バイトを超えていればNone、ほかは範囲に収める。
    pub fn sanitized(self) -> Option<Self> {
        if self.request.len() > MSG_LEN {
            return None;
        }
        Some(Self {
            echo: self.echo.min(MSG_LEN as u8),
            timeout_ms: self.timeout_ms.clamp(1, 10_000),
            retries: self.retries.clamp(1, 50),
            retry_delay_ms: self.retry_delay_ms.min(10_000),
            ..self
        })
    }
}

/// 読み続けているあいだに画面へ送るもの(hid/nativeHid.tsのNativePollEvent)。
/// 時刻はリンクを開いてからのms(画面はsession/clockBridge.tsで自分の時計に直す)。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PollEvent {
    /// 応答。最初の1回、応答が変わったとき、読めなかったあとで読めたときに送る。
    #[serde(rename_all = "camelCase")]
    Data { data: Vec<u8>, at_ms: f64 },
    /// 読めなかった(時間切れ)。読み続ける。
    #[serde(rename_all = "camelCase")]
    Timeout { at_ms: f64 },
    /// 書けなかった・デバイスが消えた。読み続けるのをやめた。
    Failed { message: String },
    /// 読んだ回数・間隔・往復の集計(STATS_EVERYごと)。
    #[serde(rename_all = "camelCase")]
    Stats { at_ms: f64, stats: StatsBatch },
}

/// 1ms刻みの箱の、0でないものだけ(画面のLatencyBins)。
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Bins {
    /// (ms, 回数)。msの小さい順。
    pub counts: Vec<(u16, u32)>,
    /// 丸めない最大(ms)。空ならNone。
    pub max: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsBatch {
    /// 読めた回数。
    pub reads: u32,
    /// 応答が前の回から変わった回数。
    pub changes: u32,
    /// 読む間隔を切り替えた回数。
    pub switches: u32,
    /// いまの間隔の目標(ms)。
    pub target_ms: u64,
    /// 覚えている往復時間(ms)。まだ測っていなければNone。
    pub round_trip_ms: Option<f64>,
    /// 読む間隔(前に読めた回の要求を出してから、この回の要求を出すまで)。
    pub interval: Bins,
    /// 往復(要求を出してから応答を受けるまで)。応答が変わった回。
    pub round_trip_changed: Bins,
    /// 往復。変わらなかった回(最初の1回を含む)。
    pub round_trip_unchanged: Bins,
}

/// 1ms刻みの箱に数える。値は取っておかない(4msごとに読んでも伸びない)。
#[derive(Debug, Default)]
pub struct Histogram {
    counts: BTreeMap<u16, u32>,
    max: Option<f64>,
}

impl Histogram {
    /// 四捨五入して0〜HISTOGRAM_MAX_MSに収め、箱を1つ増やす。最大は丸めずに覚える。
    pub fn add(&mut self, duration: Duration) {
        let ms = duration.as_secs_f64() * 1000.0;
        // 収めてから変換するので、桁あふれも負の値も無い
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let bin = ms.round().clamp(0.0, f64::from(HISTOGRAM_MAX_MS)) as u16;
        *self.counts.entry(bin).or_default() += 1;
        self.max = Some(self.max.map_or(ms, |max| max.max(ms)));
    }

    /// 集めた分を取り出して空に戻す。
    pub fn take(&mut self) -> Bins {
        let counts = std::mem::take(&mut self.counts).into_iter().collect();
        Bins { counts, max: self.max.take() }
    }
}

/// 読む間隔を往復の速さで決める(画面のsession/pollInterval.tsと同じ決まり。速い間隔だけ違う)。
#[derive(Debug, Default)]
pub struct Interval {
    fast: bool,
    /// 往復を一度でも見たか。最初に決めた分は切り替えに数えない。
    seen: bool,
    reverted_at: Option<Instant>,
}

impl Interval {
    pub fn current(&self) -> Duration {
        if self.fast { FAST_INTERVAL } else { NORMAL_INTERVAL }
    }

    /// 覚えている往復時間で決め直す。切り替えたらtrue。往復が分からなくなったら、往復を増やさない側に倒す。
    pub fn update(&mut self, round_trip_ms: Option<f64>, now: Instant) -> bool {
        let Some(round_trip) = round_trip_ms else { return self.revert(now) };
        if !self.seen {
            self.seen = true;
            self.fast = round_trip <= FAST_LINK_ENTER_MS;
            return false;
        }
        if self.fast {
            return round_trip >= FAST_LINK_LEAVE_MS && self.revert(now);
        }
        let held = self.reverted_at.is_none_or(|at| now.saturating_duration_since(at) >= FAST_HOLD);
        if round_trip <= FAST_LINK_ENTER_MS && held {
            self.fast = true;
            return true;
        }
        false
    }

    fn revert(&mut self, now: Instant) -> bool {
        if !self.fast {
            return false;
        }
        self.fast = false;
        self.reverted_at = Some(now);
        true
    }
}

/// 読み続けている1本ぶんの状態。link.rsのワーカーだけが触る。
pub struct Poller {
    /// 画面に返した番号。止めるときに、差し替えたあとの別のものを止めないように照らし合わせる。
    pub id: u32,
    pub request: Message,
    pub echo: u8,
    pub timeout: Duration,
    pub retries: u32,
    retry_delay: Duration,
    sink: EventSink,
    /// 受け取る画面がもういない(Channelが閉じた)。ワーカーはこれを見て捨てる。
    pub closed: bool,
    interval: Interval,
    /// 次に要求を出す時刻。
    pub next_at: Instant,
    /// 前に読めた応答。
    last: Option<Vec<u8>>,
    /// 前の回が読めなかった。次に読めたら、変わっていなくても知らせる(画面の「応答待ち」を解くため)。
    stalled: bool,
    previous_started: Option<Instant>,
    reads: u32,
    changes: u32,
    switches: u32,
    interval_stats: Histogram,
    round_trip_changed: Histogram,
    round_trip_unchanged: Histogram,
    stats_since: Instant,
}

impl Poller {
    /// specはsanitized()を通したもの。すぐ1回目を読む。
    pub fn new(id: u32, spec: PollSpec, sink: EventSink, now: Instant) -> Self {
        Self {
            id,
            request: to_message(&spec.request).unwrap_or([0; MSG_LEN]),
            echo: spec.echo,
            timeout: Duration::from_millis(spec.timeout_ms),
            retries: spec.retries,
            retry_delay: Duration::from_millis(spec.retry_delay_ms),
            sink,
            closed: false,
            interval: Interval::default(),
            next_at: now,
            last: None,
            stalled: false,
            previous_started: None,
            reads: 0,
            changes: 0,
            switches: 0,
            interval_stats: Histogram::default(),
            round_trip_changed: Histogram::default(),
            round_trip_unchanged: Histogram::default(),
            stats_since: now,
        }
    }

    /// 読めた。startedは要求を出した時刻(送り直したときは最初の1回)、round_tripは覚えている往復時間。
    pub fn answered(
        &mut self,
        started: Instant,
        report: Report,
        round_trip: Option<f64>,
        epoch: Instant,
    ) {
        let changed = self.last.as_ref().is_some_and(|last| *last != report.data);
        let notify = self.last.is_none() || changed || self.stalled;
        self.reads += 1;
        if changed {
            self.changes += 1;
        }
        if let Some(previous) = self.previous_started {
            self.interval_stats.add(started.saturating_duration_since(previous));
        }
        let this_round_trip = report.at.saturating_duration_since(started);
        if changed {
            self.round_trip_changed.add(this_round_trip);
        } else {
            self.round_trip_unchanged.add(this_round_trip);
        }
        self.previous_started = Some(started);
        self.stalled = false;
        if self.interval.update(round_trip, report.at) {
            self.switches += 1;
        }
        self.next_at = started + self.interval.current();
        if notify {
            let at_ms = ms_since(epoch, report.at);
            self.emit(PollEvent::Data { data: report.data.clone(), at_ms });
        }
        self.last = Some(report.data);
    }

    /// 読めなかった(時間切れ)。知らせて、少し間を置いて読み続ける。
    pub fn timed_out(&mut self, now: Instant, epoch: Instant) {
        self.stalled = true;
        self.next_at = now + self.retry_delay;
        self.emit(PollEvent::Timeout { at_ms: ms_since(epoch, now) });
    }

    /// 書けない・読めない。知らせる(このあとワーカーが捨てる)。
    pub fn failed(&mut self, message: &str) {
        self.emit(PollEvent::Failed { message: message.to_owned() });
    }

    /// STATS_EVERYが過ぎていれば、集計を送って空に戻す。
    pub fn flush_stats(&mut self, now: Instant, round_trip: Option<f64>, epoch: Instant) {
        if now.saturating_duration_since(self.stats_since) < STATS_EVERY {
            return;
        }
        self.stats_since = now;
        #[allow(clippy::cast_possible_truncation)]
        let target_ms = self.interval.current().as_millis() as u64;
        let stats = StatsBatch {
            reads: std::mem::take(&mut self.reads),
            changes: std::mem::take(&mut self.changes),
            switches: std::mem::take(&mut self.switches),
            target_ms,
            round_trip_ms: round_trip,
            interval: self.interval_stats.take(),
            round_trip_changed: self.round_trip_changed.take(),
            round_trip_unchanged: self.round_trip_unchanged.take(),
        };
        self.emit(PollEvent::Stats { at_ms: ms_since(epoch, now), stats });
    }

    fn emit(&mut self, event: PollEvent) {
        if !self.closed && !(self.sink)(event) {
            self.closed = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn 往復が速ければ縮め_延びたらすぐ戻し_2秒は縮めない() {
        let t0 = Instant::now();
        let mut interval = Interval::default();
        assert_eq!(interval.current(), NORMAL_INTERVAL);
        // 最初に決めた分は切り替えに数えない
        assert!(!interval.update(Some(3.0), t0));
        assert_eq!(interval.current(), FAST_INTERVAL);
        assert!(!interval.update(Some(20.0), t0)); // 10〜30msのあいだは揺れても戻さない
        assert!(interval.update(Some(30.0), t0 + ms(100)));
        assert_eq!(interval.current(), NORMAL_INTERVAL);
        assert!(!interval.update(Some(3.0), t0 + ms(100) + FAST_HOLD - ms(1)));
        assert!(interval.update(Some(3.0), t0 + ms(100) + FAST_HOLD));
        assert_eq!(interval.current(), FAST_INTERVAL);
        // 往復が分からなくなったら、ふだんに倒す
        assert!(interval.update(None, t0 + ms(5000)));
        assert_eq!(interval.current(), NORMAL_INTERVAL);
    }

    #[test]
    fn 往復が遅い接続ではふだんの間隔のまま() {
        let t0 = Instant::now();
        let mut interval = Interval::default();
        interval.update(Some(470.0), t0);
        interval.update(Some(450.0), t0 + ms(5000));
        assert_eq!(interval.current(), NORMAL_INTERVAL);
    }

    #[test]
    fn 箱は四捨五入して数え_上限に収め_最大は丸めない() {
        let mut histogram = Histogram::default();
        histogram.add(Duration::from_micros(3_400));
        histogram.add(Duration::from_micros(3_600));
        histogram.add(Duration::from_micros(4_200));
        histogram.add(ms(5_000));
        let bins = histogram.take();
        assert_eq!(bins.counts, vec![(3, 1), (4, 2), (HISTOGRAM_MAX_MS, 1)]);
        assert_eq!(bins.max, Some(5_000.0));
        // 取り出したら空
        assert_eq!(histogram.take(), Bins::default());
    }

    #[test]
    fn 画面から来た読み続ける要求を確かめる() {
        let spec = PollSpec {
            request: vec![0x02, 0x03],
            echo: 200,
            timeout_ms: 0,
            retries: 0,
            retry_delay_ms: 60_000,
        };
        let sanitized = spec.clone().sanitized().unwrap();
        assert_eq!(sanitized.echo, 32);
        assert_eq!(sanitized.timeout_ms, 1);
        assert_eq!(sanitized.retries, 1);
        assert_eq!(sanitized.retry_delay_ms, 10_000);
        assert!(PollSpec { request: vec![0; 33], ..spec }.sanitized().is_none());
    }

    #[test]
    fn 画面に送る形はcamel_caseでkindが付く() {
        let event = PollEvent::Data { data: vec![2, 3], at_ms: 1.5 };
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            serde_json::json!({ "kind": "data", "data": [2, 3], "atMs": 1.5 })
        );
        let stats = PollEvent::Stats {
            at_ms: 1000.0,
            stats: StatsBatch {
                reads: 2,
                target_ms: 4,
                interval: Bins { counts: vec![(4, 1)], max: Some(4.2) },
                ..StatsBatch::default()
            },
        };
        let value = serde_json::to_value(&stats).unwrap();
        assert_eq!(value["kind"], "stats");
        assert_eq!(value["stats"]["targetMs"], 4);
        assert_eq!(
            value["stats"]["interval"],
            serde_json::json!({ "counts": [[4, 1]], "max": 4.2 })
        );
        assert_eq!(value["stats"]["roundTripMs"], serde_json::Value::Null);
    }
}
```

### 7.3 `src-tauri/src/hid.rs`(差分)

並行処理の要点:

- ロックは`open`(一覧)だけで、**受け口の複製を取る・入れる・消すあいだしか持たない**。返事を待つ(`recv`)のは、
  ロックを放してから。ワーカーと読み取りのスレッドは、ワーカーが止まるときに一覧から自分を消す1回しかロックを取らない。
- 止め方: `request_close`が読み取りのスレッドの`stop`を立て(100ms以内に止まる。ワーカーが止まって受け口が消えれば、
  次に入れようとした時点でも止まる)、ワーカーに`Close`を入れる。ワーカーは送ったままの要求の応答を待ってから止まり、
  一覧から自分を消し、書く用のハンドルを閉じてから(`drop(worker)`)、閉じ終わりを知らせる。
- 一覧が送り手(`Sender`)を持っているあいだは、受け口は閉じない。一覧から消えて読み取りのスレッドも止まれば、
  送り手がすべて消え、`recv`は`Close`を返す(念のための止まり方)。

```diff
--- a/src-tauri/src/hid.rs
+++ b/src-tauri/src/hid.rs
@@ -4,35 +4,43 @@
 //! 画面からはWebHIDと同じ形に見せる(src/renderer/src/hid/nativeHid.ts)。プロトコル(hid/vial.ts)・
 //! 直列化と照合(hid/transport.ts)・接続の管理(session/)はTS側にある(docs/ARCHITECTURE.md §2)。
 //!
-//! ここでするのは、Vialのインターフェースの一覧・開く・書く・届いたレポートを画面へ流す・
-//! 抜き差しを知らせる、だけ。応答の照合やタイムアウトはTS側で扱う。
+//! ここでするのは、Vialのインターフェースの一覧・開く・閉じる・抜き差しを知らせる、と、開いたデバイスごとに
+//! 2本のスレッドを動かすこと。要求の直列化・照合・タイムアウト・押下を読み続けるのはlink.rsのワーカー
+//! (`hid-link-N`)、届いたレポートを受け取るのは読み取りのスレッド(`hid-read-N`)。
+//! 2本のあいだは1本の受け口(mpsc)だけでつなぎ、状態は分け合わない。
 
 use std::collections::HashMap;
 use std::ffi::CString;
+use std::panic::{self, AssertUnwindSafe};
 use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
-use std::sync::mpsc::{self, RecvTimeoutError, Sender};
+use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
 use std::sync::{Arc, Mutex};
 use std::thread;
-use std::time::Duration;
+use std::time::{Duration, Instant};
 
 use hidapi::{DeviceInfo, HidApi, HidDevice};
 use serde::Serialize;
 use tauri::ipc::Channel;
 use tauri::{AppHandle, Emitter};
 
+use crate::link::{
+    CLOSED, Command, EventSink, Input, Io, MSG_LEN, Message, Report, ReportSink, SendOptions,
+    SendOutcome, Worker,
+};
 use crate::logfile;
+use crate::poll::PollSpec;
 
 /// Vialのraw HIDインターフェース(docs/PROTOCOL.md §1)。
 const VIAL_USAGE_PAGE: u16 = 0xFF60;
 const VIAL_USAGE: u16 = 0x61;
-/// Vialのレポートの長さ。
-const MSG_LEN: usize = 32;
 
 /// 抜き差しを確認する間隔。hidapiには抜き差しの通知が無いので、一覧を取り直して比べる。
 /// 使っていたデバイスが抜けたことは読み取りの失敗ですぐ分かるので、これは主に「挿された」ことを知るため。
 const SCAN_INTERVAL: Duration = Duration::from_secs(2);
 /// 読み取りスレッドが、閉じられたかを確認する間隔(ms)。閉じてからスレッドが止まるまで最長でこれだけかかる。
 const READ_POLL_MS: i32 = 100;
+/// 閉じるとき、送ったままの要求の応答を待つ上限。Bluetoothの往復(450ms前後)が収まる長さ。
+pub const CLOSE_WAIT: Duration = Duration::from_secs(1);
 
 /// 画面に渡すデバイスの情報。WebHIDのHIDDeviceのうち、アプリが使うところ。
 #[derive(Clone, Debug, PartialEq, Serialize)]
@@ -76,13 +84,15 @@ fn is_bluetooth_path(path: &str) -> bool {
 /// 開いているデバイス1つぶん。
 ///
 /// hidapiのデバイスは、1つのハンドルを複数のスレッドから同時に使えない(読むスレッドが
-/// readで待っているあいだは書けない)。そこで**読む用と書く用に2回開く**。
-/// 入力レポートはOSがハンドルごとに配る(書く用のハンドルに溜まるぶんは、OSのリングバッファが
-/// 古い方から捨てる)。
+/// readで待っているあいだは書けない)。そこで**読む用と書く用に2回開く**。読む用は読み取りのスレッドが、
+/// 書く用はワーカーが持つ。入力レポートはOSがハンドルごとに配る(書く用のハンドルに溜まるぶんは、
+/// OSのリングバッファが古い方から捨てる)。
 struct OpenDevice {
     /// 開いたウィンドウ。ウィンドウが消えたら、そのウィンドウが開いたものを閉じる。
     owner: String,
-    writer: Arc<Mutex<HidDevice>>,
+    /// ワーカーの受け口。要求・読み続ける・閉じるはここに入れる。
+    inbox: Sender<Input>,
+    /// 読み取りのスレッドを止める。
     stop: Arc<AtomicBool>,
 }
 
@@ -90,8 +100,12 @@ pub struct HidBridge {
     app: AppHandle,
     /// hidapiの本体。作れなかったらNoneのまま(次に使うときに作り直す)。
     api: Mutex<Option<HidApi>>,
-    open: Mutex<HashMap<u32, OpenDevice>>,
+    /// 開いているデバイス。閉じている途中のものも、ワーカーが止まるまで残す(ワーカーが自分で消す)。
+    /// **待つあいだはロックを持たない**(受け口の複製を取ってすぐ放す)。
+    open: Arc<Mutex<HashMap<u32, OpenDevice>>>,
     next_handle: AtomicU32,
+    /// 読み続けるものに付ける番号。止めるときに、差し替えたあとの別のものを止めないように。
+    next_poll: AtomicU32,
     /// 前回取った一覧。抜き差しはこれとの差で知らせる。まだ一度も取っていなければNone。
     known: Mutex<Option<Vec<HidDeviceInfo>>>,
     /// 抜き差しを確認するスレッドを、間隔を待たずに起こす。
@@ -103,8 +117,9 @@ impl HidBridge {
         Arc::new(Self {
             app,
             api: Mutex::new(None),
-            open: Mutex::new(HashMap::new()),
+            open: Arc::default(),
             next_handle: AtomicU32::new(1),
+            next_poll: AtomicU32::new(1),
             known: Mutex::new(None),
             rescan: Mutex::new(None),
         })
@@ -170,7 +185,8 @@ impl HidBridge {
         }
     }
 
-    /// デバイスを開き、届いた入力レポートを`on_report`に流す。閉じるときに使う番号を返す。
+    /// デバイスを開き、読み取りのスレッドとワーカーを動かす。閉じるときに使う番号を返す。
+    /// 自分宛てでない入力レポート(WebHIDの形で書いたものへの応答・ほかのアプリ宛て)は`on_report`に流す。
     pub fn open(
         &self,
         owner: &str,
@@ -187,50 +203,188 @@ impl HidBridge {
         };
         let handle = self.next_handle.fetch_add(1, Ordering::Relaxed);
         let stop = Arc::new(AtomicBool::new(false));
+        let (inbox, receiver) = mpsc::channel();
         let rescan = self.rescan.lock().unwrap().clone();
-        let reading = Arc::clone(&stop);
+        let (reading, reports) = (Arc::clone(&stop), inbox.clone());
         thread::Builder::new()
             .name(format!("hid-read-{handle}"))
-            .spawn(move || read_loop(&reader, &on_report, &reading, rescan))
+            .spawn(move || read_loop(&reader, &reports, &reading, rescan))
             .map_err(|e| e.to_string())?;
-        self.open.lock().unwrap().insert(
-            handle,
-            OpenDevice { owner: owner.to_owned(), writer: Arc::new(Mutex::new(writer)), stop },
-        );
+        let unclaimed: ReportSink = Box::new(move |data| on_report.send(data).is_ok());
+        let io = HidIo { inbox: receiver, writer };
+        if let Err(error) = spawn_worker(handle, io, unclaimed, Arc::clone(&self.open)) {
+            stop.store(true, Ordering::Relaxed);
+            return Err(error.to_string());
+        }
+        self.open
+            .lock()
+            .unwrap()
+            .insert(handle, OpenDevice { owner: owner.to_owned(), inbox, stop });
         Ok(handle)
     }
 
-    /// 1つのレポートを書く。先頭の1バイトはレポートID(Vialは0)。
+    /// ワーカーの受け口の複製。ロックはすぐ放す(待つあいだ持たない)。
+    fn inbox(&self, handle: u32) -> Option<Sender<Input>> {
+        self.open.lock().unwrap().get(&handle).map(|device| device.inbox.clone())
+    }
+
+    /// 1つ送って、照合に合う応答を待つ。待つのでメインスレッドから呼ばない(commands.rsはspawn_blockingで呼ぶ)。
+    pub fn send(&self, handle: u32, request: Message, options: SendOptions) -> SendOutcome {
+        let closed = || SendOutcome::Failed { message: CLOSED.to_owned() };
+        let Some(inbox) = self.inbox(handle) else { return closed() };
+        let (reply, outcome) = mpsc::channel();
+        if inbox.send(Input::Command(Command::Send { request, options, reply })).is_err() {
+            return closed();
+        }
+        // ワーカーは必ず答えるか、止まってSenderを捨てる(そのときはErrで戻る)
+        outcome.recv().unwrap_or_else(|_| closed())
+    }
+
+    /// 1つのレポートを書く(WebHIDの形のsendReport)。先頭の1バイトはレポートID(Vialは0)。
+    /// ワーカーのキューに並べるので、ほかの要求とは重ならない。
     pub fn write(&self, handle: u32, data: &[u8]) -> Result<(), String> {
-        let writer = self
-            .open
-            .lock()
-            .unwrap()
-            .get(&handle)
-            .map(|device| Arc::clone(&device.writer))
-            .ok_or("デバイスが開かれていない")?;
-        let device = writer.lock().unwrap();
-        device.write(data).map(|_| ()).map_err(|e| e.to_string())
+        let body = data.get(1..).unwrap_or_default();
+        let message = crate::link::to_message(body).ok_or("レポートが32バイトを超えている")?;
+        let inbox = self.inbox(handle).ok_or(CLOSED)?;
+        let (reply, result) = mpsc::channel();
+        inbox
+            .send(Input::Command(Command::WriteRaw { data: message, reply }))
+            .map_err(|_| CLOSED.to_owned())?;
+        result.recv().unwrap_or_else(|_| Err(CLOSED.to_owned()))
     }
 
+    /// 読み続ける(押下)。読み続けているものがあれば差し替える。止めるときに使う番号を返す。待たない。
+    pub fn start_polling(
+        &self,
+        handle: u32,
+        spec: PollSpec,
+        sink: EventSink,
+    ) -> Result<u32, String> {
+        let inbox = self.inbox(handle).ok_or(CLOSED)?;
+        let id = self.next_poll.fetch_add(1, Ordering::Relaxed);
+        inbox
+            .send(Input::Command(Command::StartPolling { id, spec, sink }))
+            .map_err(|_| CLOSED.to_owned())?;
+        Ok(id)
+    }
+
+    /// 読み続けるのをやめる。もう差し替えたあと(番号が違う)なら何もしない。待たない。
+    pub fn stop_polling(&self, handle: u32, id: u32) {
+        if let Some(inbox) = self.inbox(handle) {
+            let _ = inbox.send(Input::Command(Command::StopPolling { id }));
+        }
+    }
+
+    /// 閉じる。送ったままの要求の応答を待ってから(上限CLOSE_WAIT)戻る。待つのでメインスレッドから呼ばない。
     pub fn close(&self, handle: u32) {
-        if let Some(device) = self.open.lock().unwrap().remove(&handle) {
-            // 読み取りスレッドはREAD_POLL_MS以内に気付いて止まり、読む用のハンドルを閉じる
+        let done = self.open.lock().unwrap().get(&handle).map(request_close);
+        wait_closed(done.into_iter().collect(), CLOSE_WAIT);
+    }
+
+    /// ウィンドウが閉じたときに、そのウィンドウが開いていたデバイスを閉じる。閉じ終わりを待つ受け口を返す
+    /// (待つかどうかは呼んだ側が決める。ウィンドウのイベントはメインスレッドで来るので、そこでは待たない)。
+    /// 画面が閉じずに終わっても(エラーやリロード)、ハンドルが残り続けないようにするため。
+    /// 閉じている途中のもの(画面がhid_closeを呼んだあと)も含めるので、モードの切り替えでは
+    /// 古いウィンドウのハンドルが本当に閉じるまで待てる。
+    pub fn close_owned_by(&self, owner: &str) -> Vec<Receiver<()>> {
+        let open = self.open.lock().unwrap();
+        open.values().filter(|device| device.owner == owner).map(request_close).collect()
+    }
+}
+
+/// 読み取りのスレッドを止め、ワーカーに閉じるよう頼む。ワーカーが閉じ終わったら知らせる受け口を返す。
+/// 閉じている途中のものにもう一度頼んでもよい(知らせる先が増えるだけ)。
+fn request_close(device: &OpenDevice) -> Receiver<()> {
+    // 読み取りのスレッドはREAD_POLL_MS以内に気付いて止まり、読む用のハンドルを閉じる
+    device.stop.store(true, Ordering::Relaxed);
+    let (reply, done) = mpsc::channel();
+    let _ = device.inbox.send(Input::Command(Command::Close { reply: Some(reply) }));
+    done
+}
+
+/// 閉じ終わるのを、全部まとめて上限まで待つ。ワーカーがもういなければ(Senderが捨てられた)すぐ戻る。
+pub fn wait_closed(done: Vec<Receiver<()>>, limit: Duration) {
+    let deadline = Instant::now() + limit;
+    for receiver in done {
+        let _ = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()));
+    }
+}
+
+/// ワーカーのスレッドを動かす。内部のエラー(panic)で止まっても、読み続けている画面と待っている要求には
+/// 失敗を知らせる(知らせないと、画面は応答が途切れたことにも気付かない)。
+/// 止まったら、開いているデバイスの一覧から自分を消し、書く用のハンドルを閉じてから、閉じ終わりを知らせる。
+fn spawn_worker(
+    handle: u32,
+    io: HidIo,
+    unclaimed: ReportSink,
+    open: Arc<Mutex<HashMap<u32, OpenDevice>>>,
+) -> std::io::Result<()> {
+    thread::Builder::new().name(format!("hid-link-{handle}")).spawn(move || {
+        let mut worker = Worker::new(io, Some(unclaimed));
+        let replies = match panic::catch_unwind(AssertUnwindSafe(|| worker.run())) {
+            Ok(replies) => replies,
+            Err(_) => {
+                worker.abandon("内部のエラーで止まった(ログを見てください)");
+                Vec::new()
+            }
+        };
+        // 一覧から消すのが先(消したあとに来た要求は「開かれていない」で返る)。ロックはすぐ放す
+        let device = open.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&handle);
+        if let Some(device) = device {
             device.stop.store(true, Ordering::Relaxed);
         }
+        drop(worker); // 書く用のハンドルを閉じてから知らせる
+        for reply in replies {
+            let _ = reply.send(());
+        }
+    })?;
+    Ok(())
+}
+
+/// 本物のデバイスとの口(link.rsのIo)。
+struct HidIo {
+    inbox: Receiver<Input>,
+    writer: HidDevice,
+}
+
+impl Io for HidIo {
+    fn now(&self) -> Instant {
+        Instant::now()
     }
 
-    /// ウィンドウが閉じたときに、そのウィンドウが開いていたデバイスを閉じる。
-    /// 画面が閉じずに終わっても(エラーやリロード)、ハンドルが残り続けないようにするため。
-    pub fn close_owned_by(&self, owner: &str) {
-        let mut open = self.open.lock().unwrap();
-        open.retain(|_, device| {
-            let keep = device.owner != owner;
-            if !keep {
-                device.stop.store(true, Ordering::Relaxed);
+    fn recv(&mut self, deadline: Option<Instant>) -> Option<Input> {
+        // 応答が届けば、タイマーの刻みに関係なくすぐ起きる。時間切れの側だけ、Windowsでは最大15.6msほど遅れる
+        // ことがある(タイムアウトは200ms以上なので構わない)
+        let result = match deadline {
+            None => self.inbox.recv().map_err(|_| RecvTimeoutError::Disconnected),
+            Some(deadline) => {
+                self.inbox.recv_timeout(deadline.saturating_duration_since(Instant::now()))
+            }
+        };
+        match result {
+            Ok(input) => Some(input),
+            Err(RecvTimeoutError::Timeout) => None,
+            // 送り手がみな消えた(閉じた)
+            Err(RecvTimeoutError::Disconnected) => {
+                Some(Input::Command(Command::Close { reply: None }))
             }
-            keep
-        });
+        }
+    }
+
+    fn sleep_until(&mut self, at: Instant) {
+        // thread::sleepはWindows 10(1803以降)では高精度のタイマーで待つ。recv_timeoutのタイマーは
+        // システムの刻み(15.6ms)に丸められることがあり、最小化中はとくに戻せないので、間隔はこちらで待つ
+        let now = Instant::now();
+        if at > now {
+            thread::sleep(at - now);
+        }
+    }
+
+    fn write(&mut self, data: &Message) -> Result<(), String> {
+        // 先頭にレポートID(Vialは0)
+        let mut report = [0u8; MSG_LEN + 1];
+        report[1..].copy_from_slice(data);
+        self.writer.write(&report).map(|_| ()).map_err(|e| e.to_string())
     }
 }
 
@@ -245,9 +399,10 @@ fn ensure_api(api: &mut Option<HidApi>) -> Option<&mut HidApi> {
     api.as_mut()
 }
 
+/// 届いた入力レポートを、受け取った時刻を添えてワーカーに渡す。読めなくなったら(抜かれた)それを伝えて終わる。
 fn read_loop(
     reader: &HidDevice,
-    on_report: &Channel<Vec<u8>>,
+    inbox: &Sender<Input>,
     stop: &AtomicBool,
     rescan: Option<Sender<()>>,
 ) {
@@ -257,11 +412,14 @@ fn read_loop(
         match reader.read_timeout(&mut buffer, READ_POLL_MS) {
             Ok(0) => {}
             Ok(length) => {
-                if on_report.send(strip_report_id(&buffer[..length])).is_err() {
-                    break; // 受け取る画面が無くなった
+                let report =
+                    Report { at: Instant::now(), data: strip_report_id(&buffer[..length]) };
+                if inbox.send(Input::Report(report)).is_err() {
+                    break; // ワーカーが止まった
                 }
             }
-            Err(_) => {
+            Err(error) => {
+                let _ = inbox.send(Input::ReadFailed(error.to_string()));
                 // 抜かれたか、デバイスが消えた。次の確認を待たずに一覧を取り直して画面に知らせる
                 // (画面はすぐに切断して再接続を始める)
                 if let Some(rescan) = &rescan {
```

### 7.4 `commands.rs` / `main.rs` / `windows.rs`(差分)

`BROWSER_ARGS`のコメントは§3.14に合わせて書き直す(写しでは直していない)。書き直しの例:

```rust
/// WebView2に渡す起動オプション。
///
/// 隠れていてもタイマーを間引かせない。押下を読み続けるのはRustのスレッド(link.rs)なので、間引かれても
/// 押下は取りこぼさないが、長押しの確定(scheduleDecision)・アンロックのポーリング・再接続の待ちは
/// 画面のタイマーで動く。Chromiumの既定では、最小化したときや完全に隠れたときにタイマーが1秒に1回
/// (隠れて5分たつと1分に1回)まで間引かれ、アンロックはRMKの100msの期限に間に合わず、再接続は1分待つことになる。
/// Tauriのbackground_throttlingはWindowsでは効かないので、Chromiumのスイッチで止める。
/// (以下、--disable-featuresと全ウィンドウで同じにすることの段落はいまのまま)
```

```diff
--- a/src-tauri/src/commands.rs
+++ b/src-tauri/src/commands.rs
@@ -18,8 +18,10 @@ use tauri::{AppHandle, Manager, State, WebviewWindow};
 use tauri_plugin_autostart::ManagerExt;
 
 use crate::hid::{HidBridge, HidDeviceInfo};
+use crate::link::{SendOptions, SendOutcome, to_message};
 use crate::logfile;
 use crate::pdf;
+use crate::poll::{PollEvent, PollSpec};
 use crate::settings::{
     GrantedDevice, MAX_LAYERS, OverlayCrop, Settings, SettingsStore, SnapTarget, WindowMode,
     is_granted, is_keyboard_uid, patch, pick_renderer_patch, remembered_name, with_layer_name,
@@ -241,7 +243,8 @@ pub fn hid_remember(
     settings.remember_device(vendor_id, product_id, &name);
 }
 
-/// デバイスを開き、届いた入力レポートを`on_report`に流す。閉じるときに使う番号を返す。
+/// デバイスを開く。閉じるときに使う番号を返す。要求はhid_send / hid_poll_startで、Rustの1本のキューに並ぶ。
+/// 自分宛てでない入力レポート(hid_writeで書いたものへの応答など)は`on_report`に流す(WebHIDの形)。
 #[tauri::command]
 pub async fn hid_open(
     app: AppHandle,
@@ -254,16 +257,52 @@ pub async fn hid_open(
     spawn_blocking(move || hid.open(&owner, &path, on_report)).await.map_err(|e| e.to_string())?
 }
 
-/// 1つのレポートを書く(先頭はレポートID)。Bluetoothでは書き終わるまで数十ms待つことがある。
+/// 1つ送って、照合に合う応答を返す(link.rs)。応答・時間切れ・失敗はSendOutcomeで返す。
+/// Bluetoothでは1往復に0.5秒ほど、送り直すと数秒待つのでasyncにする。
+#[tauri::command]
+pub async fn hid_send(
+    app: AppHandle,
+    handle: u32,
+    data: Vec<u8>,
+    options: SendOptions,
+) -> Result<SendOutcome, String> {
+    let request = to_message(&data).ok_or("リクエストが32バイトを超えている")?;
+    let options = options.sanitized();
+    let hid = Arc::clone(&app.state::<Arc<HidBridge>>());
+    spawn_blocking(move || hid.send(handle, request, options)).await.map_err(|e| e.to_string())
+}
+
+/// 1つのレポートを書く(先頭はレポートID)。WebHIDの形のsendReport。応答はhid_openのon_reportに届く。
 #[tauri::command]
 pub async fn hid_write(app: AppHandle, handle: u32, data: Vec<u8>) -> Result<(), String> {
     let hid = Arc::clone(&app.state::<Arc<HidBridge>>());
     spawn_blocking(move || hid.write(handle, &data)).await.map_err(|e| e.to_string())?
 }
 
+/// 読み続ける(押下)。応答が変わったときなどだけ`on_event`に送る(poll.rsのPollEvent)。止めるときの番号を返す。
+/// 受け口に入れるだけで待たないので、asyncにしなくてよい。
 #[tauri::command]
-pub fn hid_close(handle: u32, hid: State<'_, Arc<HidBridge>>) {
-    hid.close(handle);
+pub fn hid_poll_start(
+    handle: u32,
+    spec: PollSpec,
+    on_event: Channel<PollEvent>,
+    hid: State<'_, Arc<HidBridge>>,
+) -> Result<u32, String> {
+    let spec = spec.sanitized().ok_or("リクエストが32バイトを超えている")?;
+    hid.start_polling(handle, spec, Box::new(move |event| on_event.send(event).is_ok()))
+}
+
+/// 読み続けるのをやめる。番号が違えば(もう差し替えたあとなら)何もしない。
+#[tauri::command]
+pub fn hid_poll_stop(handle: u32, id: u32, hid: State<'_, Arc<HidBridge>>) {
+    hid.stop_polling(handle, id);
+}
+
+/// 閉じる。送ったままの要求の応答を待ってから戻る(上限1秒)。待つのでasyncにする。
+#[tauri::command]
+pub async fn hid_close(app: AppHandle, handle: u32) -> Result<(), String> {
+    let hid = Arc::clone(&app.state::<Arc<HidBridge>>());
+    spawn_blocking(move || hid.close(handle)).await.map_err(|e| e.to_string())
 }
 
 /// 画面で起きたことをログに残す。スタックトレースが長いまま来るので、
```

```diff
--- a/src-tauri/src/main.rs
+++ b/src-tauri/src/main.rs
@@ -1,7 +1,9 @@
 //! アプリの入口。起動と終了の段取りだけを持つ。
 //!
 //!   windows.rs  … 通常ウィンドウ / クリック透過オーバーレイの作り分けと切り替え
-//!   hid.rs      … キーボードとのraw HID(画面からはWebHIDと同じ形に見せる)
+//!   hid.rs      … キーボードとのraw HID(開く・閉じる・抜き差し。開いたデバイスごとにスレッドを動かす)
+//!   link.rs     … 1つのデバイスへの要求を1本のキューで送るワーカー(照合・タイムアウト)
+//!   poll.rs     … 押下を読み続ける決まり(間隔・変化の検出・遅れの集計)
 //!   commands.rs … 画面から呼ばれるコマンド
 //!   settings.rs … settings.jsonの検証と読み書き
 //!   logfile.rs  … log.txt(実機で何が起きたかを残す)
@@ -17,8 +19,10 @@
 mod channel;
 mod commands;
 mod hid;
+mod link;
 mod logfile;
 mod pdf;
+mod poll;
 mod settings;
 mod shortcut;
 mod tray;
@@ -80,7 +84,10 @@ fn main() {
             commands::hid_devices,
             commands::hid_remember,
             commands::hid_open,
+            commands::hid_send,
             commands::hid_write,
+            commands::hid_poll_start,
+            commands::hid_poll_stop,
             commands::hid_close,
             commands::log_report,
             commands::log_open,
```

```diff
--- a/src-tauri/src/windows.rs
+++ b/src-tauri/src/windows.rs
@@ -21,7 +21,7 @@ use tauri::{
     WebviewWindowBuilder, WindowEvent,
 };
 
-use crate::hid::HidBridge;
+use crate::hid::{CLOSE_WAIT, HidBridge, wait_closed};
 use crate::logfile;
 use crate::settings::{
     Bounds, CropAnchor, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, OverlayCrop, Settings, SettingsStore,
@@ -148,7 +148,7 @@ impl WindowManager {
     /// 位置とサイズを引き継いだままモードを切り替える。
     ///
     /// 透明ウィンドウは作り直すしかないので、新しいウィンドウの画面は、できた瞬間から
-    /// 同じキーボードを開きに行く。古い方はまだ20msごとにmatrixを読んでいて、raw HIDの
+    /// 同じキーボードを開きに行く。古い方はまだmatrixを読み続けていて、raw HIDの
     /// 応答は同じデバイスを開いている**全員**に配られる。Vialコマンド(`0xFE`)は応答を
     /// 照合できない(hid/vial.ts)ので、両方が話していると新しい方の読み込みが壊れる。
     /// そこで先に古い方にキーボードを解放させてから、新しいウィンドウを作る。
@@ -206,6 +206,12 @@ impl WindowManager {
                 }
                 state.handover = None;
             }
+            // 返事が無かった(画面が固まっている)ときも、古いウィンドウが開いたハンドルはここで閉じる。
+            // 押下を読み続けるのはRustのスレッドなので、画面が固まっていても読み続けてしまうため。
+            // 解放済みなら何も残っていない
+            if let Some(old) = &old {
+                wait_closed(manager.hid.close_owned_by(old.label()), CLOSE_WAIT);
+            }
             let window = manager.create(next, bounds, old);
             if window.is_some() {
                 let mut state = manager.lock();
@@ -491,7 +497,8 @@ impl WindowManager {
                         .save(patch(bounds_key(mode), json!(uncrop_bounds(bounds, crop, anchor))));
                 }
             }
-            WindowEvent::Destroyed => hid.close_owned_by(this.label()),
+            // メインスレッドで来るので、閉じ終わりは待たない
+            WindowEvent::Destroyed => drop(hid.close_owned_by(this.label())),
             _ => {}
         });
         Some(window)
```

### 7.5 TS

`hid/nativeTransport.ts`(新):

```ts
/**
 * デスクトップ版の送り口。要求はすべてRustの1本のキュー(src-tauri/src/link.rs)に並べ、押下はRustが
 * 読み続けて、変わったときだけ知らせてくる(startPolling)。
 *
 * 直列化・タイムアウト・応答の照合・往復時間に合わせたタイムアウトの延長・諦めた要求への遅れた応答を
 * 捨てる処理は、Rustの側にある(ブラウザではWebHidTransportが同じことをする)。ここは結果を
 * WebHidTransportと同じ形(時間切れはTransportError、ほかはError)に直すだけ。
 */
import { NativeHidDevice, type NativePollEvent, type NativeQueueBackend } from './nativeHid'
import {
  describeCommand,
  type PollEvent,
  type PollHandle,
  type PollSpec,
  pad,
  type SendOptions,
  type Transport,
  TransportError,
  WebHidTransport
} from './transport'

/** 開いていないときに送ったら。TransportErrorにしない(待っても直らないので、セッションはすぐ切る)。 */
const NOT_OPEN = 'デバイスが開かれていない'

export class NativeTransport implements Transport {
  /** Rustが覚えている往復時間(ms)。結果と集計に載ってくる。 */
  private roundTrip: number | null = null
  /** 読み続けているもの。閉じたら、以後の知らせは渡さない。 */
  private readonly polls = new Set<{ active: boolean }>()

  constructor(
    private readonly device: NativeHidDevice,
    private readonly queue: NativeQueueBackend
  ) {}

  get label(): string {
    return this.device.productName || 'Vial keyboard'
  }

  get opened(): boolean {
    return this.device.opened
  }

  get roundTripMs(): number | null {
    return this.roundTrip
  }

  async open(): Promise<void> {
    await this.device.open()
  }

  /** 閉じる。Rustは、送ったままの要求の応答を待ってから閉じる(src-tauri/src/hid.rsのclose)。 */
  async close(): Promise<void> {
    for (const poll of this.polls) poll.active = false
    this.polls.clear()
    await this.device.close()
  }

  async send(request: Uint8Array, options: SendOptions = {}): Promise<Uint8Array> {
    // validateは関数なのでRustに渡せない。照合はechoで行う(vial.tsのsend()が両方を付ける)
    const { timeoutMs = 500, retries = 1, echo = 0, pace = 0 } = options
    const payload = pad(request)
    const handle = this.device.openHandle
    if (handle === null) throw new Error(NOT_OPEN)
    const outcome = await this.queue.send(handle, payload, { timeoutMs, retries, echo, pace })
    if (outcome.kind === 'failed') throw new Error(outcome.message)
    if (outcome.roundTripMs !== null) this.roundTrip = outcome.roundTripMs
    if (outcome.kind === 'timeout') throw timeoutError(payload)
    return outcome.data
  }

  async startPolling(spec: PollSpec, listener: (event: PollEvent) => void): Promise<PollHandle> {
    const handle = this.device.openHandle
    if (handle === null) throw new Error(NOT_OPEN)
    const request = pad(spec.request)
    const entry = { active: true }
    this.polls.add(entry)
    // 知らせは、番号が返るより先に届くことがある(最初の応答はすぐ来る)。entryは先に有効にしておく
    const id = await this.queue.startPolling(handle, { ...spec, request }, (event) => {
      if (!entry.active) return
      listener(this.convert(event, request))
    })
    return {
      stop: async () => {
        if (!entry.active) return
        entry.active = false
        this.polls.delete(entry)
        const current = this.device.openHandle
        if (current !== null) await this.queue.stopPolling(current, id)
      }
    }
  }

  private convert(event: NativePollEvent, request: Uint8Array): PollEvent {
    switch (event.kind) {
      case 'data':
        return { kind: 'data', data: event.data, at: event.atMs }
      case 'timeout':
        return { kind: 'timeout', at: event.atMs, error: timeoutError(request) }
      case 'failed':
        return { kind: 'failed', error: new Error(event.message) }
      case 'stats':
        if (event.stats.roundTripMs !== null) this.roundTrip = event.stats.roundTripMs
        return { kind: 'stats', at: event.atMs, stats: event.stats }
    }
  }
}

/** WebHidTransportの時間切れと同じ文言(どのコマンドで止まったかを含める)。 */
function timeoutError(payload: Uint8Array): TransportError {
  return new TransportError(`デバイスが応答しません(コマンド${describeCommand(payload)})`)
}

/**
 * デバイスに合う送り口を作る。デスクトップ版(Rustのキューを持つNativeHidDevice)ならNativeTransport、
 * ブラウザのWebHIDならWebHidTransport。接続(session/keyboardConnection.ts)と候補の確認(deviceProbe.ts)が使う。
 */
export function openTransport(device: HIDDevice): Transport {
  if (device instanceof NativeHidDevice && device.queue) {
    return new NativeTransport(device, device.queue)
  }
  return new WebHidTransport(device)
}
```

`session/clockBridge.ts`(新):

```ts
/**
 * 読み続ける側(Rust)の時計の時刻を、セッションの時計に直す。
 *
 * 原点が違うだけで進み方は同じ(Windowsではどちらも同じ高精度のカウンタ。Rustの`Instant`も
 * WebView2の`performance.now()`もQueryPerformanceCounterを元にしている)なので、原点の差だけを求める。
 * 差は「受け取った時刻 − 向こうの時刻」のこれまでの最小値にする。届くまでの時間(IPC)は0より大きく、
 * 最小のものが本当の差にいちばん近い。直した時刻は、受け取った時刻を超えない。
 *
 * 時刻を直すのは、エンジンに「押した時刻」として渡すため(長押しの判定時間)。ウィンドウのドラッグ中などに
 * 知らせがまとめて遅れて届いても、Rustが応答を受けた時刻で並べれば、押した間隔は崩れない。
 */
export class ClockBridge {
  private offset: number | null = null

  /** remoteMs(読み続ける側の時刻)を、receivedAt(受け取ったときのセッションの時刻)をもとに直す。 */
  toLocal(remoteMs: number, receivedAt: number): number {
    const sample = receivedAt - remoteMs
    if (this.offset === null || sample < this.offset) this.offset = sample
    return remoteMs + this.offset
  }
}
```

`session/keyboardSession.ts`(差分):

```diff
--- a/src/renderer/src/session/keyboardSession.ts
+++ b/src/renderer/src/session/keyboardSession.ts
@@ -5,6 +5,10 @@
  *                                                  ‖ 止めずに並べて読む
  *                                              reload(変わっていたらポーリングを入れ替える)
  *
+ * matrixポーリングは2通り。デスクトップ版(Transport.startPollingがある)ではRustが読み続け、
+ * 押下が変わったときだけ知らせてくる(runNativePolling)。ブラウザとモックでは、ここで1往復ずつ
+ * 読み続ける(runPolling)。
+ *
  * Reactから切り離してあるのは、非同期の後始末を確実にするため。フックの中でsetIntervalと
  * refを組み合わせると、次のことが起きやすい。
  *
@@ -22,9 +26,10 @@
 
 import type { ReportLevel } from '../../../shared/ipc'
 import { emptyMatrix, LayerEngine, type LayerSnapshot } from '../engine/layerState'
-import { type Transport, TransportError } from '../hid/transport'
+import { type PollEvent, type PollHandle, type Transport, TransportError } from '../hid/transport'
 import {
   type DefinitionCache,
+  decodeMatrixState,
   getMatrixState,
   getUnlockStatus,
   type KeyboardSnapshot,
@@ -33,6 +38,7 @@ import {
   type LoadProgress,
   loadCachedKeyboard,
   loadKeyboard,
+  matrixPollSpec,
   nextUnlockAction,
   reloadKeymap,
   toCachedKeymap,
@@ -41,6 +47,7 @@ import {
 } from '../hid/vial'
 import { buildGeometry, type KeyboardGeometry } from '../layout/geometry'
 import { messages } from '../messages'
+import { ClockBridge } from './clockBridge'
 import { LatencyStats } from './latencyStats'
 import { PollInterval } from './pollInterval'
 import { matrixKey, RoundTripStats, SLOW_LINK_MS } from './roundTripStats'
@@ -213,6 +220,8 @@ export class KeyboardSession {
   private readonly keymapCache: KeymapCache | undefined
   /** キャッシュで始めたときに、裏で確認するキーマップ。ポーリングに入ったら消える。 */
   private pendingVerify: KeyboardSnapshot | null = null
+  /** Rustが読み続けているもの(デスクトップ版)。止めるとき・差し替えるときに使う。 */
+  private nativePoll: PollHandle | null = null
   private tappingTerm: number | undefined
 
   constructor(
@@ -384,6 +393,7 @@ export class KeyboardSession {
     this.generation++
     this.listeners.clear()
     if (this.decisionTimer !== null) clearTimeout(this.decisionTimer)
+    this.nativePoll = null // 閉じればRustも読み続けるのをやめる
     await this.transport.close().catch(() => undefined)
   }
 
@@ -408,6 +418,10 @@ export class KeyboardSession {
       close: async () => undefined,
       send: async (request, options) => {
         const slow = (base.roundTripMs ?? 0) >= SLOW_LINK_MS
+        // Rustが読み続けているときは、押下を読んだ回数が画面に届かないので、間引くのもRustに任せる
+        if (base.startPolling) {
+          return base.send(request, slow ? { ...options, pace: BACKGROUND_PACE_READS } : options)
+        }
         if (slow) await this.waitForReads(readsAtLastSend + BACKGROUND_PACE_READS, gen)
         readsAtLastSend = this.matrixReads
         return base.send(request, options)
@@ -493,6 +507,10 @@ export class KeyboardSession {
 
   private fail(error: unknown): void {
     this.generation++ // 動いているループを止める
+    // Rustにも読み続けるのをやめさせる(再接続までのあいだ、キーボードに話しかけ続けないように)
+    const poll = this.nativePoll
+    this.nativePoll = null
+    void poll?.stop().catch(() => undefined)
     this.update({
       status: 'error',
       reloading: false,
@@ -635,6 +653,12 @@ export class KeyboardSession {
     // (アンロックが要るキーボードでは、それが済んでここに来る)
     const verify = this.pendingVerify
     this.pendingVerify = null
+    if (this.transport.startPolling) {
+      // Rustが読み続けるのを受け付けてから確認を始める。先に確認の要求が届くと、paceが効かない
+      await this.runNativePolling(gen, snapshot, engine)
+      if (verify && this.alive(gen)) void this.verifyCached(gen, verify)
+      return
+    }
     if (verify) void this.verifyCached(gen, verify)
     /** 応答が返らなくなった時刻。1回でも読めたらnullに戻る。 */
     let stalledSince: number | null = null
@@ -707,4 +731,97 @@ export class KeyboardSession {
       if (this.alive(gen)) this.fail(error)
     }
   }
+
+  /**
+   * Rustに押下を読み続けてもらう(デスクトップ版)。Rustは押下が変わったときなどだけ知らせてくるので、
+   * 画面の側では読みに行かない。読み続けているのを受け付けたらresolveする(知らせはそのあとも届く)。
+   *
+   * 「応答待ち」と切断の決め方(STALL_LIMIT_MS)・長押しのタイマー・遅れのログは、runPollingと同じ。
+   * 時刻はRustで応答を受けた時刻を自分の時計に直して使う(ClockBridge)。layersAt(画面に出るまでを
+   * 測る始まり)だけは、知らせを受けた時刻にする(runPollingで応答を受けた時刻に当たる)。
+   */
+  private async runNativePolling(
+    gen: number,
+    snapshot: KeyboardSnapshot,
+    engine: LayerEngine
+  ): Promise<void> {
+    const startPolling = this.transport.startPolling?.bind(this.transport)
+    if (!startPolling) return
+    const clock = new ClockBridge()
+    /** 押下が変わった回と変わらなかった回の往復。ROUND_TRIP_LOG_MSごとにログに残す。 */
+    const roundTrips = new RoundTripStats()
+    let statsLoggedAt = this.now()
+    /** 応答が返らなくなった時刻(Rustの時刻を直したもの)。1回でも読めたらnullに戻る。 */
+    let stalledSince: number | null = null
+    let roundTripPublishedAt = Number.NEGATIVE_INFINITY
+
+    const onEvent = (event: PollEvent): void => {
+      if (!this.alive(gen)) return
+      const received = this.now()
+      if (event.kind === 'failed') {
+        // 書けない・デバイスが消えた。待っても直らない
+        this.fail(event.error)
+        return
+      }
+      const at = clock.toLocal(event.at, received)
+      switch (event.kind) {
+        case 'timeout': {
+          stalledSince ??= at
+          if (at - stalledSince >= STALL_LIMIT_MS) {
+            this.fail(event.error)
+            return
+          }
+          if (!this.current.stalled) this.update({ stalled: true })
+          return
+        }
+        case 'data': {
+          if (stalledSince !== null) {
+            stalledSince = null
+            this.update({ stalled: false })
+          }
+          const matrix = decodeMatrixState(event.data, snapshot.rows, snapshot.cols)
+          this.publishLayers(engine.update(matrix, at), received)
+          this.scheduleDecision(gen, engine)
+          return
+        }
+        case 'stats': {
+          const { stats } = event
+          this.latency.addReadBatch(stats)
+          roundTrips.addBins(stats.roundTripChanged, true)
+          roundTrips.addBins(stats.roundTripUnchanged, false)
+          if (received - statsLoggedAt >= ROUND_TRIP_LOG_MS) {
+            statsLoggedAt = received
+            const line = roundTrips.flush()
+            if (line) this.log?.('info', line)
+          }
+          const latencyLine = this.latency.flushIfDue(received, stats.targetMs)
+          if (latencyLine) this.log?.('info', latencyLine)
+          if (
+            stats.roundTripMs !== null &&
+            received - roundTripPublishedAt >= ROUND_TRIP_PUBLISH_MS
+          ) {
+            roundTripPublishedAt = received
+            const rounded = Math.round(stats.roundTripMs)
+            if (rounded !== this.current.roundTripMs) this.update({ roundTripMs: rounded })
+          }
+          return
+        }
+      }
+    }
+
+    // 差し替えるとき(読み直しでキーマップが変わった)は、前のものを止めてから始める
+    const previous = this.nativePoll
+    this.nativePoll = null
+    void previous?.stop().catch(() => undefined)
+    try {
+      const handle = await startPolling(matrixPollSpec(POLL_RETRY_MS), onEvent)
+      if (!this.alive(gen)) {
+        void handle.stop().catch(() => undefined)
+        return
+      }
+      this.nativePoll = handle
+    } catch (error) {
+      if (this.alive(gen)) this.fail(error)
+    }
+  }
 }
```

`hid/transport.ts`(差分):

```diff
--- a/src/renderer/src/hid/transport.ts
+++ b/src/renderer/src/hid/transport.ts
@@ -24,6 +24,86 @@ export interface SendOptions {
    * falseを返したパケットは捨てて、タイムアウトまで待ち続ける。
    */
   validate?: (data: Uint8Array) => boolean
+  /**
+   * 応答の先頭のこのバイト数が要求と同じなら、このリクエストへの応答とみなす(validateと同じ条件を、
+   * 関数ではなく数で表したもの)。デスクトップ版はRustのキューが照合するので、関数は渡せずこちらを使う
+   * (hid/nativeTransport.ts)。0なら照合しない。vial.tsのsend()がvalidateと一緒に付ける。
+   */
+  echo?: number
+  /**
+   * 遅い接続での裏の確認: 読み続けている押下を、この回数読んでから送る。押下を読み続けているのが
+   * Rustのとき(startPollingがあるとき)だけ使う。画面の側で読み続けているときは、セッションが自分で待つ
+   * (KeyboardSession.pacedTransport)。
+   */
+  pace?: number
+}
+
+/** 応答の先頭のechoバイトが、要求と同じか(SendOptions.echo)。 */
+export function matchesEcho(request: ArrayLike<number>, data: Uint8Array, echo: number): boolean {
+  if (data.length < echo) return false
+  for (let i = 0; i < echo; i++) if (data[i] !== (request[i] ?? 0)) return false
+  return true
+}
+
+/** 1ms刻みの箱の、0でないものだけ。Rustが読んだ分の集計(src-tauri/src/poll.rsのBins)。 */
+export interface LatencyBins {
+  /** [ms, 回数]。msの小さい順。 */
+  counts: ReadonlyArray<readonly [number, number]>
+  /** 丸めない最大(ms)。空ならnull。 */
+  max: number | null
+}
+
+/** 読み続けている側(Rust)が1秒ごとに送る集計(src-tauri/src/poll.rsのStatsBatch)。 */
+export interface PollStats {
+  /** 読めた回数。 */
+  reads: number
+  /** 応答が前の回から変わった回数。 */
+  changes: number
+  /** 読む間隔を切り替えた回数。 */
+  switches: number
+  /** いまの間隔の目標(ms)。 */
+  targetMs: number
+  /** 覚えている往復時間(ms)。測っていなければnull。 */
+  roundTripMs: number | null
+  /** 読む間隔(前に読めた回の要求を出してから、この回の要求を出すまで)。 */
+  interval: LatencyBins
+  /** 往復。応答が変わった回。 */
+  roundTripChanged: LatencyBins
+  /** 往復。変わらなかった回。 */
+  roundTripUnchanged: LatencyBins
+}
+
+/** 読み続ける要求(Transport.startPolling)。 */
+export interface PollSpec {
+  /** 送るバイト列(32バイト以内)。 */
+  request: Uint8Array
+  /** 照合のバイト数(SendOptions.echo)。 */
+  echo: number
+  /** 待つ時間の最低値(ms)。 */
+  timeoutMs: number
+  /** 1回読むのに投げる回数。 */
+  retries: number
+  /** 読めなかった(時間切れ)あと、次を投げるまでの待ち(ms)。 */
+  retryDelayMs: number
+}
+
+/**
+ * 読み続けている側からの知らせ。atは読み続けている側の時計(ms)で、画面の時計とは原点が違う
+ * (session/clockBridge.tsで直す)。
+ */
+export type PollEvent =
+  /** 応答。最初の1回・応答が変わったとき・読めなかったあとで読めたときに来る。 */
+  | { kind: 'data'; data: Uint8Array; at: number }
+  /** 読めなかった(時間切れ)。読み続けている。 */
+  | { kind: 'timeout'; at: number; error: TransportError }
+  /** 書けない・読めない。読み続けるのはやめた。 */
+  | { kind: 'failed'; error: Error }
+  /** 1秒ごとの集計。 */
+  | { kind: 'stats'; at: number; stats: PollStats }
+
+export interface PollHandle {
+  /** 読み続けるのをやめる。止めたあとに届いた知らせは渡さない。二重に呼んでもよい。 */
+  stop(): Promise<void>
 }
 
 export interface Transport {
@@ -39,6 +119,14 @@ export interface Transport {
   close(): Promise<void>
   /** 32バイト以内のリクエストを送り、32バイトのレスポンスを返す。 */
   send(request: Uint8Array, options?: SendOptions): Promise<Uint8Array>
+  /**
+   * 読み続ける口(任意)。同じ要求を送り続け、応答が変わったときなどだけlistenerに知らせる。
+   * 読んでいるあいだに頼まれたsendは、同じキューに並ぶ(取り違えない)。始め直すと前のものと差し替える。
+   *
+   * デスクトップ版(NativeTransport)だけが持つ。無ければセッションが画面の側で読み続ける
+   * (ブラウザのWebHIDとモック)。
+   */
+  startPolling?(spec: PollSpec, listener: (event: PollEvent) => void): Promise<PollHandle>
 }
 
 export class TransportError extends Error {}
```

`hid/nativeHid.ts`(差分):

```diff
--- a/src/renderer/src/hid/nativeHid.ts
+++ b/src/renderer/src/hid/nativeHid.ts
@@ -7,8 +7,13 @@
  * 往復(transport.tsのWebHidTransport)は、ブラウザのWebHIDと同じコードのまま動く。
  *
  * Rustを呼ぶところはNativeHidBackendにまとめてある(platform/tauri.ts)。テストでは偽物に差し替える。
+ *
+ * 要求の往復と押下の読み取りは、WebHIDの形(sendReport / inputreport)ではなく、Rustの1本のキュー
+ * (NativeQueueBackend。src-tauri/src/link.rs)を通す(hid/nativeTransport.ts)。WebHIDの形も残してあるが、
+ * デスクトップ版では使わない(書いたものはRustのキューに並び、応答はinputreportとして届く)。
  */
 import type { HidCandidate } from '../../../shared/ipc'
+import type { PollSpec, PollStats } from './transport'
 
 /** Rustから来るデバイスの情報(src-tauri/src/hid.rsのHidDeviceInfo)。 */
 export interface NativeHidInfo {
@@ -24,6 +29,45 @@ export interface NativeHidInfo {
   bluetooth: boolean
 }
 
+/** Rustのキューに渡す送り方(src-tauri/src/link.rsのSendOptions)。 */
+export interface NativeSendOptions {
+  timeoutMs: number
+  retries: number
+  /** 応答の先頭のこのバイト数が要求と同じなら自分宛て。0なら照合しない。 */
+  echo: number
+  /** 読み続けている押下をこの回数読んでから送る。0なら待たない。 */
+  pace: number
+}
+
+/** 1回の要求の結果(src-tauri/src/link.rsのSendOutcome)。 */
+export type NativeSendOutcome =
+  | { kind: 'ok'; data: Uint8Array; roundTripMs: number | null }
+  /** 時間切れ。相手が詰まっているだけかもしれない。 */
+  | { kind: 'timeout'; roundTripMs: number | null }
+  /** 書けない・読めない・閉じた。待っても直らない。 */
+  | { kind: 'failed'; message: string }
+
+/** 読み続けているRustからの知らせ(src-tauri/src/poll.rsのPollEvent)。atMsはリンクを開いてからのms。 */
+export type NativePollEvent =
+  | { kind: 'data'; data: Uint8Array; atMs: number }
+  | { kind: 'timeout'; atMs: number }
+  | { kind: 'failed'; message: string }
+  | { kind: 'stats'; atMs: number; stats: PollStats }
+
+/** Rustの1本のキュー(src-tauri/src/link.rs)。handleはopenが返したもの。 */
+export interface NativeQueueBackend {
+  /** 1つ送って、照合に合う応答を待つ。requestは32バイト。 */
+  send(handle: number, request: Uint8Array, options: NativeSendOptions): Promise<NativeSendOutcome>
+  /** 読み続ける(読み続けているものがあれば差し替える)。止めるときに使う番号を返す。 */
+  startPolling(
+    handle: number,
+    spec: PollSpec,
+    onEvent: (event: NativePollEvent) => void
+  ): Promise<number>
+  /** 読み続けるのをやめる。番号が違えば(差し替えたあとなら)何もしない。 */
+  stopPolling(handle: number, pollId: number): Promise<void>
+}
+
 export interface NativeHidBackend {
   /** Vialのインターフェースの一覧。grantedOnlyなら一度許可したもの(VID/PID)だけ。 */
   devices(grantedOnly: boolean): Promise<NativeHidInfo[]>
@@ -41,6 +85,8 @@ export interface NativeHidBackend {
     connect(device: NativeHidInfo): void
     disconnect(device: NativeHidInfo): void
   }): () => void
+  /** Rustの1本のキュー。デスクトップ版は必ず持つ。無ければWebHIDの形で話す(hid/nativeTransport.tsのopenTransport)。 */
+  queue?: NativeQueueBackend
 }
 
 /** `HIDDevice`のうち、アプリが使うところ。 */
@@ -66,6 +112,16 @@ export class NativeHidDevice extends EventTarget {
     return this.handle !== null
   }
 
+  /** 開いているときの、Rustのハンドル。NativeTransportがキューに渡す。 */
+  get openHandle(): number | null {
+    return this.handle
+  }
+
+  /** Rustの1本のキュー。無ければ(古い偽物)WebHIDの形で話す。 */
+  get queue(): NativeQueueBackend | undefined {
+    return this.backend.queue
+  }
+
   get productName(): string {
     return this.info.productName
   }
```

`hid/vial.ts`(差分):

```diff
--- a/src/renderer/src/hid/vial.ts
+++ b/src/renderer/src/hid/vial.ts
@@ -51,7 +51,7 @@ import {
   VIAL_PROTOCOL_DYNAMIC,
   VIAL_PROTOCOL_MATRIX_TESTER
 } from './constants'
-import type { SendOptions, Transport } from './transport'
+import { matchesEcho, type PollSpec, type SendOptions, type Transport } from './transport'
 import { decompressDefinition } from './xz'
 
 export class ProtocolError extends Error {}
@@ -159,36 +159,36 @@ type StepReporter = (done: number, total: number) => void
 const LONG: SendOptions = { retries: 20, timeoutMs: 500 }
 
 /**
- * このリクエストへの応答かどうかを見分ける関数を作る。
+ * 応答の先頭の何バイトが要求と同じになるか(照合に使う。SendOptions.echo)。
  *
  * VIAコマンドはファームが`data[0]`にコマンドIDをそのまま残す(`via.c`は
- * `command_data = &data[1]`以降にしか書かない)ので、それで照合できる。
- * Vialコマンド(0xFE)は`msg[0]`から上書きしてしまうため照合できない。
+ * `command_data = &data[1]`以降にしか書かない)ので、それで照合できる。値の取得(0x02)はサブIDも、
+ * バッファ(0x12・0x0E)はオフセットと大きさもそのまま返ってくるので、そこまで比べて厳密に弾く。
+ * Vialコマンド(0xFE)は`msg[0]`から上書きしてしまうため照合できない(0を返す)。
  * 幸い0xFE系は読み込み時にしか使わず、ポーリングの本流には出てこない。
  */
-function validatorFor(request: readonly number[]): ((data: Uint8Array) => boolean) | undefined {
+export function echoLength(request: ArrayLike<number>): number {
   const id = request[0]
-  if (id === CMD_VIA_VIAL_PREFIX) return undefined
-  if (id === CMD_VIA_GET_KEYBOARD_VALUE) {
-    return (data) => data[0] === id && data[1] === request[1]
-  }
-  if (id === CMD_VIA_KEYMAP_GET_BUFFER || id === CMD_VIA_MACRO_GET_BUFFER) {
-    // オフセットとサイズもそのまま返ってくるので、取り違えを厳密に弾ける
-    return (data) =>
-      data[0] === id && data[1] === request[1] && data[2] === request[2] && data[3] === request[3]
-  }
-  return (data) => data[0] === id
+  if (id === CMD_VIA_VIAL_PREFIX) return 0
+  if (id === CMD_VIA_GET_KEYBOARD_VALUE) return 2
+  if (id === CMD_VIA_KEYMAP_GET_BUFFER || id === CMD_VIA_MACRO_GET_BUFFER) return 4
+  return 1
 }
 
-/** リクエストを組み立てて投げる。応答の照合はここで一括して付ける。 */
+/**
+ * リクエストを組み立てて投げる。応答の照合はここで一括して付ける。WebHidTransportとモックは関数(validate)で、
+ * デスクトップ版のRustのキューはバイト数(echo)で照合するので、同じ条件を両方の形で渡す。
+ */
 function send(
   transport: Transport,
   request: readonly number[],
   options: SendOptions = LONG
 ): Promise<Uint8Array> {
+  const echo = echoLength(request)
   return transport.send(new Uint8Array(request), {
     ...options,
-    validate: validatorFor(request)
+    echo,
+    validate: echo === 0 ? undefined : (data) => matchesEcho(request, data, echo)
   })
 }
 
@@ -567,18 +567,34 @@ export function decodeMatrixState(data: Uint8Array, rows: number, cols: number):
   return matrix
 }
 
+/** 押下を読む要求と、その待ち方。1回ずつ読むとき(getMatrixState)も、読み続けるとき(matrixPollSpec)も同じ。 */
+const MATRIX_REQUEST = [CMD_VIA_GET_KEYBOARD_VALUE, VIA_SWITCH_MATRIX_STATE]
+const MATRIX_OPTIONS = { retries: 3, timeoutMs: 200 } satisfies SendOptions
+
 export async function getMatrixState(
   transport: Transport,
   rows: number,
   cols: number
 ): Promise<boolean[][]> {
-  const data = await send(transport, [CMD_VIA_GET_KEYBOARD_VALUE, VIA_SWITCH_MATRIX_STATE], {
-    retries: 3,
-    timeoutMs: 200
-  })
+  const data = await send(transport, MATRIX_REQUEST, MATRIX_OPTIONS)
   return decodeMatrixState(data, rows, cols)
 }
 
+/**
+ * 押下を読み続ける要求(Transport.startPolling)。読み続ける側は応答の32バイト全体を比べて、変わったら知らせる。
+ * ファームは要求の上に押下を書いて返し、残りは要求のまま(0)なので、押下が変わらなければ応答も変わらない
+ * (docs/PROTOCOL.md §2)。retryDelayMsは、読めなかったあと次を投げるまでの待ち(セッションが決める)。
+ */
+export function matrixPollSpec(retryDelayMs: number): PollSpec {
+  return {
+    request: new Uint8Array(MATRIX_REQUEST),
+    echo: echoLength(MATRIX_REQUEST),
+    timeoutMs: MATRIX_OPTIONS.timeoutMs,
+    retries: MATRIX_OPTIONS.retries,
+    retryDelayMs
+  }
+}
+
 /** vial-guiのMatrixTest.valid()と同じ条件。 */
 export function isMatrixTestSupported(vialProtocol: number, rows: number, cols: number): boolean {
   return (
```

`session/latencyStats.ts` / `session/roundTripStats.ts`(差分):

```diff
--- a/src/renderer/src/session/latencyStats.ts
+++ b/src/renderer/src/session/latencyStats.ts
@@ -4,7 +4,11 @@
  *
  * 押下を読むたびに呼ばれるので、値は1ms刻みの箱に数えるだけにする。値を取っておかないので、
  * 8msごとに読んでも配列は伸びず、残すときの並べ替えも無い。
+ *
+ * デスクトップ版では押下をRustが読むので、読む間隔と往復はRustが同じ1ms刻みの箱に数え、1秒ごとに
+ * まとめて送ってくる(addReadBatch)。行の形は同じ。
  */
+import type { LatencyBins, PollStats } from '../hid/transport'
 
 /** 箱の上限(ms)。これを超える値はこの箱に数える(最大だけは正しい値を覚える)。タイムアウトの上限が2秒なので、それより先の分かれ方は要らない。 */
 export const LATENCY_HISTOGRAM_MAX_MS = 2000
@@ -32,6 +36,21 @@ export class LatencyHistogram {
     if (this.maximum === null || ms > this.maximum) this.maximum = ms
   }
 
+  /**
+   * 箱ごとの回数をまとめて足す(Rustが数えた分)。msは1ms刻みで来るが、念のためaddと同じく丸めて収める。
+   * 最大は、来た最大(丸めない値)と比べて大きい方。
+   */
+  addBins(bins: LatencyBins): void {
+    for (const [ms, count] of bins.counts) {
+      const bin = Math.min(LATENCY_HISTOGRAM_MAX_MS, Math.max(0, Math.round(ms)))
+      this.bins[bin] += count
+      this.total += count
+    }
+    if (bins.max !== null && (this.maximum === null || bins.max > this.maximum)) {
+      this.maximum = bins.max
+    }
+  }
+
   get count(): number {
     return this.total
   }
@@ -91,6 +110,18 @@ export class LatencyStats {
     if (changed) this.changes++
   }
 
+  /**
+   * Rustが読んだ分をまとめて足す(デスクトップ版)。往復は、変わった回と変わらなかった回を合わせて数える。
+   * 読む間隔を切り替えた回数もここに載ってくる(addSwitchは呼ばない)。
+   */
+  addReadBatch(stats: PollStats): void {
+    this.interval.addBins(stats.interval)
+    this.roundTrip.addBins(stats.roundTripChanged)
+    this.roundTrip.addBins(stats.roundTripUnchanged)
+    this.changes += stats.changes
+    this.switches += stats.switches
+  }
+
   /** 押下が画面に出た。reflectMsは応答から反映まで、paintMsは反映から描画まで。 */
   addRender(reflectMs: number, paintMs: number): void {
     this.reflect.add(reflectMs)
```

```diff
--- a/src/renderer/src/session/roundTripStats.ts
+++ b/src/renderer/src/session/roundTripStats.ts
@@ -8,6 +8,8 @@
  * 実機のログで確かめられるようにする。
  */
 
+import type { LatencyBins } from '../hid/transport'
+
 /** 何も変わらないときの往復がこれ以上なら、遅い接続(Bluetooth)とみなしてログに残す。 */
 export const SLOW_LINK_MS = 100
 
@@ -31,6 +33,14 @@ export class RoundTripStats {
     ;(changed ? this.changed : this.unchanged).push(ms)
   }
 
+  /** Rustが1ms刻みの箱に数えた分をまとめて足す(デスクトップ版)。値は箱のms(1ms刻み)になる。 */
+  addBins(bins: LatencyBins, changed: boolean): void {
+    const values = changed ? this.changed : this.unchanged
+    for (const [ms, count] of bins.counts) {
+      for (let i = 0; i < count; i++) values.push(ms)
+    }
+  }
+
   /**
    * 集めた分をログの1行にして、空に戻す。遅い接続でなければ(USBなど)null。
    * USBでも毎回残すと、ログ(最大500行)がこれで埋まってしまう。
```

`hid/deviceProbe.ts` / `session/keyboardConnection.ts`(差分):

```diff
--- a/src/renderer/src/hid/deviceProbe.ts
+++ b/src/renderer/src/hid/deviceProbe.ts
@@ -11,7 +11,7 @@
  * BLE(十数〜数十ms)より優先される。
  */
 import { CMD_VIA_VIAL_PREFIX, CMD_VIAL_GET_KEYBOARD_ID } from './constants'
-import { WebHidTransport } from './transport'
+import { openTransport } from './nativeTransport'
 
 /**
  * 1候補あたりの待ち時間。答えない候補にかかる時間は最大これ × PROBE_RETRIES。
@@ -36,12 +36,15 @@ export interface ProbeResult {
 /** VIAのファームが、知らないコマンドに返す値(via.cのid_unhandled)。 */
 const VIA_UNHANDLED = 0xff
 
-/** 1台に問い合わせて、答えるかどうかと往復時間を返す。確認したら閉じる。 */
+/**
+ * 1台に問い合わせて、答えるかどうかと往復時間を返す。確認したら閉じる。
+ * デスクトップ版ではRustのキューを通す(openTransport)。
+ */
 export async function probeDevice(
   device: HIDDevice,
   now: () => number = () => performance.now()
 ): Promise<ProbeResult> {
-  const transport = new WebHidTransport(device)
+  const transport = openTransport(device)
   try {
     await transport.open()
     const started = now()
```

```diff
--- a/src/renderer/src/session/keyboardConnection.ts
+++ b/src/renderer/src/session/keyboardConnection.ts
@@ -29,7 +29,8 @@
 import type { ReportLevel } from '../../../shared/ipc'
 import { type ProbeResult, pickResponsiveDevice } from '../hid/deviceProbe'
 import { MockTransport } from '../hid/mockTransport'
-import { isVialDevice, type Transport, VIAL_HID_FILTERS, WebHidTransport } from '../hid/transport'
+import { openTransport } from '../hid/nativeTransport'
+import { isVialDevice, type Transport, VIAL_HID_FILTERS } from '../hid/transport'
 import type { DefinitionCache, KeymapCache } from '../hid/vial'
 import { messages } from '../messages'
 import {
@@ -353,7 +354,8 @@ export class KeyboardConnection {
         (results.length > 1 ? ` (候補${results.length}個中${answered}個が応答)` : '')
     )
 
-    const open = this.options.openTransport ?? ((d: HIDDevice) => new WebHidTransport(d))
+    // デスクトップ版はRustのキュー(NativeTransport)、ブラウザはWebHidTransport
+    const open = this.options.openTransport ?? openTransport
     this.device = device
     await this.attach(open(device), true)
   }
```

`platform/tauri.ts`(差分):

```diff
--- a/src/renderer/src/platform/tauri.ts
+++ b/src/renderer/src/platform/tauri.ts
@@ -14,7 +14,14 @@ import { type EventCallback, listen } from '@tauri-apps/api/event'
 import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
 import type { AppInfo, HidCandidate, RendererApi, UpdateStatus } from '../../../shared/ipc'
 import type { GrantedDevice, Settings, WindowMode } from '../../../shared/settings'
-import { NativeHid, type NativeHidBackend, type NativeHidInfo } from '../hid/nativeHid'
+import {
+  NativeHid,
+  type NativeHidBackend,
+  type NativeHidInfo,
+  type NativePollEvent,
+  type NativeQueueBackend,
+  type NativeSendOutcome
+} from '../hid/nativeHid'
 import type { HidLike } from '../session/keyboardConnection'
 
 declare const __BUILD_TIME__: string | undefined
@@ -68,6 +75,34 @@ function subscribe<T>(event: string, handler: EventCallback<T>, own = false): ()
   }
 }
 
+/** Rustから来る形。バイト列は数の配列で届く(src-tauri/src/link.rs・poll.rs)。 */
+type WireBytes<T> = T extends { data: Uint8Array } ? Omit<T, 'data'> & { data: number[] } : T
+
+/** Rustの1本のキュー(src-tauri/src/link.rs)をつなぐ。 */
+function createQueueBackend(): NativeQueueBackend {
+  return {
+    send: async (handle, request, options) => {
+      const outcome = await invoke<WireBytes<NativeSendOutcome>>('hid_send', {
+        handle,
+        data: Array.from(request),
+        options
+      })
+      return outcome.kind === 'ok' ? { ...outcome, data: Uint8Array.from(outcome.data) } : outcome
+    },
+    startPolling: (handle, spec, onEvent) => {
+      const channel = new Channel<WireBytes<NativePollEvent>>()
+      channel.onmessage = (event) =>
+        onEvent(event.kind === 'data' ? { ...event, data: Uint8Array.from(event.data) } : event)
+      return invoke<number>('hid_poll_start', {
+        handle,
+        spec: { ...spec, request: Array.from(spec.request) },
+        onEvent: channel
+      })
+    },
+    stopPolling: (handle, pollId) => invoke('hid_poll_stop', { handle, id: pollId })
+  }
+}
+
 function createHidBackend(chooser: DeviceChooser): NativeHidBackend {
   return {
     devices: (grantedOnly) => invoke('hid_devices', { grantedOnly }),
@@ -85,6 +120,7 @@ function createHidBackend(chooser: DeviceChooser): NativeHidBackend {
     },
     write: (handle, data) => invoke('hid_write', { handle, data: Array.from(data) }),
     close: (handle) => invoke('hid_close', { handle }),
+    queue: createQueueBackend(),
     subscribe: ({ connect, disconnect }) => {
       const stops = [
         subscribe<NativeHidInfo>('hid-connect', (event) => connect(event.payload)),
```

## 8. テストの一覧

### 8.1 TS(`docs/design/tests/` → 実装を始めるときに`tests/`へ)

| ファイル | 確かめること |
|---|---|
| `fixtures/fakeNativeLink.ts` | 偽のRust(`FakeNativeBackend`)。要求はMockTransportのファーム模擬に`echo`で照合して答えさせる。読み続ける側はテストが`emit` / `emitMatrix`で知らせを流す。WebHIDの形の書き込みが呼ばれたら投げる |
| `nativePollTransport.test.ts` | `openTransport`の選び方(Rustのキュー / WebHID / キューの無い偽物)。`send`: 32バイトに詰める・待ち方とecho・paceを渡す・既定値・validateは見ない・読み込みの全要求のechoが`echoLength`と同じ・時間切れはTransportError(コマンドを含む)で往復を覚える・失敗はTransportErrorでないError・開く前は失敗・32バイト超は渡さない。`startPolling`: specを詰めて渡す・知らせを画面の形に直す(timeoutにTransportError)・statsの往復を覚える・止めたら番号で止めさせ以後は渡さない・始め直したあと前のを止めても新しい方は止まらない・閉じたら渡さない・開く前は失敗。`echoLength`の表、`matchesEcho`、`matrixPollSpec`と`getMatrixState`の待ち方が同じ。接続前の確認もキューを通る |
| `nativePollSession.test.ts` | 画面の側で押下を読みに行かず、Rustに1回だけ頼む(specの中身)。知らせで押下を反映し、`layersAt`は受け取った時刻。エンジンにはRustの時刻を渡す(まとめて遅れて届いても、受け取った瞬間にL2)。知らせが来ないあいだは長押しをタイマーで決める。時間切れで「応答待ち」、読めたら戻す。15秒でerror・Rustを止める。`failed`はすぐerror。statsから`遅れ:`の行(形がいまと同じ)と`往復:`の行。往復時間を2秒に1回まで知らせる。読み直しのあいだも反映し続ける。キーマップが変われば差し替え、前のものの知らせは使わない。アンロックが済むまで読み続けない。遅い接続の裏の確認はpace 3(画面では待たない)、速い接続はpace 0。破棄したあとの知らせでは状態を書き換えない |
| `nativePollStats.test.ts` | `ClockBridge`(最小の差・受け取った時刻を超えない)。`LatencyHistogram.addBins`(回数・最大・上限)。`LatencyStats.addReadBatch`が1回ずつ足したときと同じ行になる・変わらない窓は残さない。`RoundTripStats.addBins`が同じ行になる・USBでは残さない |

既存のテスト(`webhidTransport` / `bluetoothLatency` / `keyboardSession` / `latencySession` / `nativeHid` / `keyboardConnection`ほか)は
書き換えずに通る(ブラウザとモックのループは変わらない)。

写しで、主なテストが実装の誤りを拾うことも確かめた(エンジンに受け取った時刻を渡す・paceを付けない・`fail`でRustを
止めない、のそれぞれで該当のテストが落ちる)。

### 8.2 Rust(§7.1・§7.2の`#[cfg(test)]`)

`link.rs`: 往復時間の覚え方、タイムアウトの延ばし方と上限、諦めた要求の数え方と窓、echoの照合、送り方の範囲、
結果のJSONの形。ワーカー(偽のIoで時刻を決めて回す): 要求を1つずつ送る、ほかのアプリ宛ては捨てて受け口へ流す、
時間切れのあと遅れて届いた前の応答を捨てる(BLUETOOTH.md §3)、往復が遅ければ捨てる応答から測って延ばす、
答えないデバイスでは延ばさない、書けなければすぐ失敗し以後も失敗・読み続けるのも止まる、読めなくなったら知らせる、
変わったときだけ知らせ最初の1回は必ず、速い接続は4msごと・遅い接続は応答を受けたらすぐ、画面からの要求は読み取りの
あいだに割り込む、paceの付いた要求は読み取り3回ごと、読み続けていなければpaceは待たない、時間切れを知らせ100ms
置いて読み直し戻ったらdataを出す(遅れて届いた3つは捨てる)、1秒ごとの集計の中身、止めるのは同じ番号のときだけ・
始め直すと差し替える、閉じるときは送ったままの応答を待ち待っている要求は失敗させる、受け取る画面がいなくなったら
やめる。

`poll.rs`: 間隔の切り替え(縮める・戻す・2秒・分からなければ戻す)、遅い接続はふだんのまま、箱の数え方(四捨五入・上限・
最大は丸めない)、読み続ける要求の範囲の確認、画面に送る形(camelCaseとkind)。

`hid.rs`のスレッドの部分(`spawn_worker` / `HidIo` / `read_loop`)は、hidapiとTauriが要るのでテストしない。
規則はすべて`Worker`の側にあり、`HidIo`は待つ・書くを本物につなぐだけにしてある。

## 9. Windowsの実機で確かめること(STATUS.md §2に足す文面)

**押下をRustで読む(デスクトップ版)**の見出しで、「遅れ」の節の前に足す。今の「遅れ」の節の`目標8ms`の行は、
下の`目標4ms`の行で置き換える。

```markdown
**押下をRustで読む(デスクトップ版)**

- [ ] USBで1分ほど打つと`遅れ: …`の行が`目標4ms`で出て、`読む間隔`の中央値が4〜5ms・95%点が8ms以下。
  `往復`の中央値は1〜3ms(画面とRustの往復が入らないぶん、前の版より短い)。`切り替え`は0回(たまに1回まで)
  - `読む間隔`の中央値が16ms前後なら、Rustの待ちがWindowsのタイマーの刻みに丸められている。電源につないだときと
    電池のとき、最小化しているときで比べて書いておく
- [ ] `応答から反映`・`反映から描画`は前の版と同じくらい(受け取ってからの処理は同じ)
- [ ] ウィンドウの枠をドラッグしながら(オーバーレイなら移動つまみで動かしながら)キーを押しても、「応答待ち」に
  ならない。ドラッグをやめると表示が追いつき、ドラッグ中に押したTG / DFが効いている。ドラッグ中にSpaceを
  短く押しただけなら、L2が出たままにならない
- [ ] 最小化 → TGを押す → 戻す、で表示が合っている。最小化したまま1分ほど打ってから戻しても、すぐ今の押下が出る
- [ ] タスクマネージャーで、打っていないとき・打っているときのCPU使用率(アプリ本体とWebView2のプロセスを合わせて)が、
  前の版より増えていない(読む回数は1秒に125回から250回になるが、画面に届くのは押下が変わったときと1秒に1回だけ)
- [ ] 1時間ほど使い続けても、アプリ本体のメモリが増え続けない
- [ ] USBケーブルを抜くと、すぐ切断して再接続を待つ(「応答待ち」に15秒入らない)。挿し直すと再接続する
- [ ] Vialを開いたまま押下を見て、Vialでキーマップを読み込んでも、押下の表示と「キーマップを読み直す」が壊れない
- [ ] `Ctrl+Alt+K`で通常ウィンドウ ⇄ オーバーレイを素早く何度か切り替えても、読み込みのエラー(「未対応のプロトコル」・
  定義の展開のエラー)が出ない。BTでも同じ
- [ ] 「キーマップを読み直す」のあいだも押下が出る(USB・BT)
- [ ] Bluetoothで1分ほど打つと`遅れ:`の行が`目標20ms`で出て、`読む間隔`の中央値が`往復`の中央値とほぼ同じ(450ms前後)。
  4msにならない(往復を増やしていない)
- [ ] Bluetoothで接続した直後(「読み直し中…」のあいだ、2分ほど)も、押下が0.6秒に1回くらいは更新される
- [ ] Bluetoothで、Spaceを長押しすると0.3秒ほどでL2が出る。短く押しただけでは一瞬もL2が出ない
```

## 10. 直すドキュメントと書く内容

実装の最後(段4)で直す。理由はARCHITECTURE.md §6に移し、この文書は消す(ROADMAP §1)。

| ドキュメント | 直すところ | 書く内容 |
|---|---|---|
| ARCHITECTURE.md §2 | 図と本文 | 図に`link.rs`(ワーカー)を足し、「32バイトの往復」の矢印をワーカーから出す。本文の「Rustがするのは…直列化・タイムアウト・応答の照合は画面の側(transport.ts)で行う」を、「デスクトップ版では、要求の直列化・照合・タイムアウトと押下の読み取りはRustのワーカー(`link.rs` / `poll.rs`)が行い、画面には押下が変わったときだけ知らせる。プロトコルの組み立てと解釈・レイヤーの判定・接続の管理は画面に残る。ブラウザでは`transport.ts`が同じことをする」に。読み取りのスレッドの段落に、ワーカーとのあいだは受け口1本で状態を分け合わないことを足す |
| ARCHITECTURE.md §3 | `hid/`の表 | `nativeTransport.ts`(デスクトップ版の送り口。Rustのキューと読み続ける口)を足す。`transport.ts`の説明に「(ブラウザ)」を足す。`session/`に`clockBridge.ts`を足す。`pollInterval.ts`の説明を「ブラウザとモックで押下を読む間隔(USBは8ms、ほかは20ms)。デスクトップ版はRustの`poll.rs`(4ms)」に |
| ARCHITECTURE.md §4 | 図と箇条 | 図を§2.2の形(デスクトップ版)にし、ブラウザは今の図のとおりと一文。「読む間隔は…8ms」を「デスクトップ版は4ms(Rust)、ブラウザは8ms」に。「1回の読み取りのあいだ(USBでは8ms、…)」を4msに |
| ARCHITECTURE.md §6 | 行を書き直す | 「リクエストは1本のキューで直列化する」に「デスクトップ版はRustのデバイスごとのワーカー(`link.rs`)、ブラウザは`RequestQueue`」。「タイムアウトで諦めた要求の数を数え…」「タイムアウトは往復時間に合わせて延ばす」に「(`link.rs`の`StaleResponses` / `RoundTrip`。ブラウザは`WebHidTransport`。規則と定数は同じにする)」。「応答は照合してから受け取る」に「Rustには関数を渡せないので、同じ条件をバイト数(`echo`)でも渡す(`vial.ts`の`echoLength`)」。「モードを切り替えるときは…」に§3.8の「閉じるときは送ったままの応答を待つ」「返事が無くても古いウィンドウのハンドルをRustで閉じて待つ」。「応答が返らない時間で切断を決める」のドラッグの理由を「Bluetoothの一瞬の途切れ・省電力」に(デスクトップ版はドラッグ中も読み続ける)。「隠れていてもタイマーを間引かせない」を§3.14の表の理由に。「往復が速い接続(USB)では8msごとに読む」を§3.4に(デスクトップ版4ms・`thread::sleep`、ブラウザ8ms)。「遅れは…」に「デスクトップ版はRustが1ms刻みの箱で数えて1秒ごとに送る」 |
| ARCHITECTURE.md §6 | 行を足す | §3.1(Rustが知るのは照合のバイト数と応答の変化だけ。全体を比べる理由とRMKの根拠)、§3.2(デバイスごとのワーカー1本・受け口1本・ロック無し・読み取りのスレッドを残す理由)、§3.3(要求を先に・pace・確認は受け付けてから)、§3.6(時間切れのたびに知らせ、15秒は画面)、§3.7(書けない・読めない・panic)、§3.9(奪わない)、§3.11(時刻)、§3.13(WebHIDの形を残す) |
| ARCHITECTURE.md §7 | 足す | 「ワーカーの状態にロックを足さない(受け口で渡す)」「`HidBridge.open`のロックを持ったまま返事を待たない」「`hid_poll_start` / `hid_poll_stop`は同期のコマンド(メインスレッド)なので、受け口に入れる以外のことをしない」「`vial.ts`の`send()`はvalidateとechoを同じ`echoLength`から作る(片方だけ変えると、ブラウザとデスクトップ版で照合が食い違う)」「`link.rs`と`transport.ts`のタイムアウトの定数は同じにする」 |
| PROTOCOL.md §2 | matrix stateの節 | RMKは要求を写してから押下を書き、残りは要求のまま(`input_data = output_data`、`read_all`は`ROW * ROW_LEN`バイト)。押下が変わらなければ応答も変わらないので、デスクトップ版は応答全体を比べて変化を見る |
| PROTOCOL.md §7・§8 | 本文 | §7に「デスクトップ版はRustの`link.rs`が1本のキューで直列化する(読み続ける要求も同じキュー)」。§8に「デスクトップ版の速い接続は4ms(`poll.rs`)」 |
| PROTOCOL.md §11 | 表に行を足す | 「matrix stateの1行のバイト数: vial-qmk / vial-guiは`ceil(cols / 8)`、RMK v0.8.3は`(COL + 8) / 8`(`matrix.rs`の`ROW_LEN`)。列が8の倍数のときだけ1バイト違う。Cornix LP(7列)は同じ。アプリの`decodeMatrixState`はvial-qmkの読み方(8の倍数の列のRMKのキーボードでは読み違える。未対応)」 |
| BLUETOOTH.md | §0の注、P3 | §0の注の「往復・タイムアウト・照合は画面の側のTypeScript(`transport.ts`)にあるので」を「デスクトップ版はRustの`link.rs`、ブラウザは`transport.ts`にあり、規則は同じなので」に。P3(a)(b)に「デスクトップ版は`link.rs`の`RoundTrip` / `StaleResponses`」。P3の`pacedTransport`の段落に「デスクトップ版はRustが`pace`で間引く」 |
| DEVELOPMENT.md §4 | テストの一覧 | `nativePollTransport` / `nativePollSession` / `nativePollStats`(デスクトップ版の送り口・セッション・集計。Rustの側は偽物`fixtures/fakeNativeLink.ts`)。Rustの`#[cfg(test)]`に「`link.rs` / `poll.rs`(キュー・照合・タイムアウト・読み続ける規則。偽の`Io`で時刻を決めて回す)」 |
| DEVELOPMENT.md §6 | 「画面とRustのやり取りを足す」 | 「Rustから続けて送るもの(押下の変化)はChannelで送る。キーボードへの要求を足すときは、`link.rs`のキューを通す(書く用のハンドルに直に書かない)」 |
| STATUS.md §1 | 押下の行 | 「USBは8ms、ほかは20msごと」を「デスクトップ版はRustが読み続け、USBは4ms、ほかは往復ごと。ブラウザは8ms / 20ms」に。確かめ方に`tests/nativePollSession.test.ts`と`link.rs`のテスト |
| STATUS.md §2 | §9の文面 | 足す。いまの「遅れ」の節の`目標8ms`の行は置き換え、「Windowsならではのもの」の「最小化したときや隠れているあいだも、ポーリングが止まらない(WebView2に渡したChromiumのスイッチが効くか)」は「押下をRustで読む」の最小化の行に移す |
| STATUS.md §3 | レイヤーの判定の行 | 「1回の読み取りのあいだ(USBでは8ms)」を「(USBでは4ms)」に |
| ROADMAP.md §3 | 表 | 確認の段で、この件の行を消す(ROADMAP §1) |

## 11. 実装の順番

段ごとに`npm run check`と`npm run check:rust`が通る形に刻める。

1. **Rustだけを入れ替える**(`link.rs` / `poll.rs`を置く、`hid.rs` / `commands.rs` / `main.rs` / `windows.rs`)。
   画面は変えない。画面はいまの`hid_open` + `hid_write` + Channelのまま話し、Rustの側では`hid_write`がワーカーの
   キューに並び、応答は「自分宛てでない入力レポート」としてChannelに流れるので、**今までどおり動く**(§3.13)。
   `cargo test`で§7のRustのテストが通る。`hid_close`がasyncになるので、`platform/tauri.ts`の`close`はそのまま
   (`invoke`はもともとPromise)。
2. **画面の送り口をRustのキューにする**(`transport.ts`の型と`matchesEcho`、`vial.ts`の`echoLength` / `send()` /
   `matrixPollSpec`、`nativeHid.ts`の型と`queue`、`nativeTransport.ts`、`deviceProbe.ts`、`keyboardConnection.ts`、
   `platform/tauri.ts`の`createQueueBackend`)。`docs/design/tests/nativePollTransport.test.ts`と
   `fixtures/fakeNativeLink.ts`を`tests/`へ移す。この段ではまだセッションは`startPolling`を見ないので、押下は画面の
   ループのまま`hid_send`で1回ずつ読む(すべての要求がRustのキューを通る状態)。
3. **セッションをRustの読み続ける口に乗せる**(`clockBridge.ts`、`latencyStats.ts` / `roundTripStats.ts`の足す口、
   `keyboardSession.ts`)。`nativePollSession.test.ts`と`nativePollStats.test.ts`を`tests/`へ移す。
4. **ドキュメント**(§10)と`BROWSER_ARGS`のコメント。`docs/design/native-polling.md`と`docs/design/tests/`のこの件の
   ファイルを消す。

段1のあとと段3のあとに、Windowsで`npm run deploy:win`して動かしてもらえると、どちらの段で何が変わったかを切り分けやすい
(段1は「今までどおり動くこと」、段3は§9)。

## 12. 実機でしか分からない危うい点

- **Windowsの`thread::sleep`の精度。** 高精度のタイマーで待つ前提(§3.4)。外れると`読む間隔`が16ms前後になる
  (ログで分かる)。そのときは、ワーカーの待ちを短い眠り(1ms)の繰り返しにするか、間隔を8msにして刻みに合わせるかを
  決め直す。
- **hidapi(Windows)の書き込みが待つ時間。** BTでは書き込みそのものに数十ms以上かかることがある(いまの`hid_write`の
  コメント)。そのあいだワーカーは止まり、閉じる依頼も待つ。止まったまま返らない書き込みがあると、閉じ終わるのは
  上限(1秒)まで待ったあとになる。
- **4msごとの要求を、RMKのファームがさばけるか。** USBでは往復が数msなので収まるはずだが、キーボード側でVialの処理が
  打鍵の処理を遅らせないか(打鍵がOSに届くのが遅れないか)は実機でしか分からない。気になれば`FAST_INTERVAL`を8msに戻す
  (1か所)。
- **ClockBridgeの前提(2つの時計の進み方が同じ)。** WebView2の`performance.now()`がQueryPerformanceCounterを元にしない
  環境では、直した時刻が受け取った時刻に寄る(壊れはしないが、エンジンに渡す時刻の利点が消える)。
- **ドラッグ中に溜まった知らせ。** ドラッグのあいだも読み続け、変化はChannelに溜まって、ドラッグが終わるとまとめて届く。
  まとめて届いた分は長押しの判定に正しい時刻で入るが、`scheduleDecision`のタイマーは届いた時点で過去の時刻になっている
  ことがあり、一瞬だけ長押しの表示が出てから戻る、ということがあり得る(いまのBTのP8と同じ種類の前提)。
- **最小化中のWebView2。** Channelの知らせは隠れていても処理される前提(タイマーではないので間引かれない)。WebView2が
  隠れているあいだに画面のプロセスを止める(`TrySuspend`のような)ことがあれば、戻したときにまとめて処理される。
- **Bluetoothで閉じるときの待ち。** 送ったままの応答を待つので、モードの切り替えがBTでは最大で往復1回分(450ms前後)遅く
  なる。`hid-release`の600msに収まらなければ、Rustの側の待ち(§3.8)で拾う。
