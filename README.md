# スタックちゃんを Claude で動かす

机の上の小さなロボット「スタックちゃん」（M5Stack StackChan K151）の話し相手を、もともとの接続先（XiaoZhi のクラウド）から Claude に差し替えるしくみです。自分の PC で動くサーバーと、本体のファームウェアへの変更が入っています。

作者の机で動いているものを、そのまま公開しています。**入れてすぐ動く製品ではなく、読んで、まねして、直して使うもの**です。

## できること

| 話しかける | すること |
|---|---|
| 「スタックちゃん、これ何？」 | カメラで撮り、見て答える |
| 「前に何て言ってた？」 | 前の会話の記録を探して答える |
| 「7 時に起こして」 | その時刻に、返事があるまで声をかける（2 分ごとに 5 回まで） |
| 「おやすみ」 | 寝た時刻から数えて起こす。PC をさわるか、カメラに顔を見せるまで止まらない |
| 「ゆっくり話して」 | 話す速さを変える |
| 「今の残して」 | 直前 30 分の録音をファイルに残す |
| 「ゲームするね」 | 「ゲーム終わった」まで、名前を呼んだときに 1 回だけ答える |
| 「もういいよ」 | 会話を終える |

- 返事のあと 15 秒は、名前を呼ばずに続けて話せます。
- 名前を呼ぶと、カメラで顔を探してこちらを向きます。
- 声は VOICEVOX のずんだもんです。

予定の登録や連絡など、その場で答えて終わらない頼みは受けません。メモに残すだけです。

## しくみ

![スタックちゃんの声を自分の PC が文字にし、名前を呼ばれたときだけ Claude に渡す。Claude の返事は PC で声にして本体へ返す](docs/images/flow.png)

▶ [31 秒の動く図解で見る](promo/2026-12-25/stackchan-flow.mp4)（音は、名前が聞こえた合図の「ピコン」だけ）

スタックちゃん本体は、マイク・カメラ・首・顔・スピーカーの役です。聞き取りと声作りは PC、考えるのは Claude が受け持ちます。図のほかに、続けて話している間の聞き取りだけは Gemini も使います。

### 何が家の外へ出るか

ずっと聞いているロボットなので、ここを先に書きます。

| もの | 行き先 |
|---|---|
| 名前を呼ぶ前の声 | **出ない**。PC の Whisper で文字にし、名前があるかを見る |
| 名前を呼んで話した言葉 | 文字で Claude へ。最近の会話の記録も、文字で渡すことがある |
| 続けて話している間の声 | 音のまま Gemini へ。鍵を入れなければ、これも PC の Whisper で聞く |
| 「これ何？」で撮った写真 | Claude へ |
| 顔を探すための写真 | **出ない**。PC の中で調べる |
| 直前 30 分の録音 | **出ない**。PC のメモリーに置き、頼まれたときだけファイルにする |

名前なしで聞こえた言葉も、文字にして PC に 7 日残ります。目覚ましは、朝の予定を見るために Claude に Google カレンダーを読ませます。

### 返事の速さ

聞き取りが終わってから最初の声を送るまで、2 回目の質問で 1.5 秒、Claude を起動して最初の質問で 10.2 秒でした（12/12、同じ質問で 1 回ずつ）。写真を撮ると、もっとかかります。測り方は [docs/MEASURE.md](docs/MEASURE.md)。

## 始め方

**手順 2 までは、本体が無くても試せます。** ファームウェアを書き換えるのは手順 3 からです。

### 要るもの

| もの | 何に使う | 無いと |
|---|---|---|
| Windows の PC と Node.js 22 | サーバー | 動かない |
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code)（ログイン済み） | 考える。話すたびに Claude の利用量を使う | 返事ができない |
| [VOICEVOX](https://voicevox.hiroshiba.jp/)（ポート 50021） | 声を作る | 声が出ない |
| Whisper のサーバー（ポート 2022） | 聞き取り | 名前に気づけない |
| M5Stack StackChan K151 | 本体 | 手順 2 まで |
| [ESP-IDF v6.1](https://docs.espressif.com/projects/esp-idf/en/v6.1/esp32s3/index.html) | 本体の書き換え | 手順 2 まで |
| Gemini の鍵 | 続けて話すときの聞き取りを速くする | Whisper で聞く |
| Python 3.12・`opencv-python`・[YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) | 顔を探す | 顔の方を向かない |

Whisper は、whisper.cpp のサーバーを `--port 2022 --inference-path /v1/audio/transcriptions -l ja` で動かします（作者のモデルは large-v3-turbo。GPU が無いと遅くなります）。

ファームウェアの変更は K151 用です。自作のスタックちゃんなど、ほかの機体では確かめていません。

### 1. サーバーを動かす

VOICEVOX と Whisper を先に起動してから、次を実行します。

```powershell
git clone -c core.autocrlf=false https://github.com/pikachu0310/stackchan-agent-overview.git stackchan-agent
cd stackchan-agent
npm install
node server.mjs
```

### 2. 本体なしで話してみる

別の画面で、本体のふりをして 1 往復ためします。返事の声が `data/test-reply.wav` にできれば成功です。

```powershell
node test-client.mjs "スタックちゃん、今日は何曜日？"
```

### 3. 本体を書き換える

公式のファームウェア v1.6.2 に、この repo の変更を順に当てて書き込みます。コマンドと順番は [firmware/README.md](firmware/README.md)。

書き換えても、公式ツールの M5Burner で元のファームウェアに戻せます（[戻せることの説明がある記事](https://zenn.dev/april_sugar/articles/stackchan-getting-started)）。

### 4. Wi-Fi につないで、呼ぶ

本体と PC を同じネットワークにつなぎ、「スタックちゃん」と呼びます。「はーい」と返れば完成です。

### つまずきやすい所

- **公式アプリで Wi-Fi を渡せない**: 自分で書き込んだファームウェアは、公式アプリの StackChan World で止まることがありました。サーバーを動かした PC の Chrome か Edge で `http://localhost:8003/wifi` を開くと、Bluetooth で渡せます。
- **Wi-Fi が一覧に出ない**: 本体がつながるのは 2.4GHz だけです。
- **本体が PC を見つけない**: PC のファイアウォールで、TCP 8003 と UDP 5353 を「プライベート」のネットワークに許します。
- **作者の PC の場所が書かれたまま**: `server.mjs` の `VOICEVOX_EXE`・`USED`・`start-voice-services.ps1` と、`sleep.mjs` の `PRESENCE_NOW` は、自分の環境に合わせて直します。
- **最初の返事が遅い**: Claude を起動して最初の質問だけ、時間がかかります。

## もっと知る

| 知りたいこと | 文書 |
|---|---|
| 話しかけ方の細かい決まり、Claude が使える体の道具 | [OVERVIEW.md](OVERVIEW.md) |
| 寝た時刻から起こす目覚まし | [docs/SLEEP.md](docs/SLEEP.md) |
| サーバーの設定、記録、カメラ、声の細部 | [docs/DETAILS.md](docs/DETAILS.md) |
| 本体の書き換えと、版ごとの変更 | [firmware/README.md](firmware/README.md) |
| 速さと聞き取りの測定 | [docs/MEASURE.md](docs/MEASURE.md) |
| 開発の引き継ぎと、いまの問題 | [HANDOFF.md](HANDOFF.md) |

## 使っているもの

- スタックちゃんは、ししかわさん（[@stack_chan](https://x.com/stack_chan)）が生んだオープンソースのロボットです（[stack-chan/stack-chan](https://github.com/stack-chan/stack-chan)、Apache License 2.0）。図と動画のロボットは、この repo のために描いた簡単な絵です。
- 本体のファームウェア: [m5stack/StackChan](https://github.com/m5stack/StackChan)（MIT License、Copyright (c) 2026 M5Stack Technology CO LTD）と [78/xiaozhi-esp32](https://github.com/78/xiaozhi-esp32)
- 声: VOICEVOX:ずんだもん
- 聞き取り: [Whisper](https://github.com/openai/whisper)、Gemini
- 顔さがし: [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)
- 図と動画の文字: M PLUS Rounded 1c（SIL Open Font License 1.1）
