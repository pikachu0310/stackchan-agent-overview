# stackchan-agent

スタックちゃん（M5Stack StackChan K151）の会話の頭を、XiaoZhi のクラウドから PC の Claude に差し替えるサーバー。

- 聞く: Gemini の文字起こし（月の上限は通話 Claude と共有、`agents/discord/voice/data/gemini.json`）。だめなら手元の Whisper（127.0.0.1:2022）
- 考える: `claude -p`（Opus）。体の道具（`tools.mjs`: カメラ・首・LED・音量）と WebSearch を持つ
- 話す: VOICEVOX（:50021、落ちていたら起動し直す）。声と速さは `data/voice.json`（ふだん ずんだもん・1.1 倍）。「ゆっくり話して」と言えば Claude が変える
- 本体とは xiaozhi の WebSocket 手順で話す（`/xiaozhi/ota/`、`/xiaozhi/v1/`、カメラの `/vision`）

## 動かす

```
npm install
node server.mjs
```

ふだんはログオン時のタスク `StackChanAgent` が `run.ps1` を起動し、落ちたら起動し直す。手で動かすときは先にタスクを止める（`Stop-ScheduledTask StackChanAgent`、残った node も止める）。

`data/` に合言葉（token.txt）・ログ（stackchan.log）・写真が入る。`data/` はコミットしない。

## 本体のファームウェア

公式 repo（m5stack/StackChan）の `firmware/sdkconfig.defaults.local` に次を書いてビルドし、USB で書き込む。

```
CONFIG_OTA_URL="http://stackchan-agent.local:8003/xiaozhi/ota/"
```

サーバーが自分で mDNS に `stackchan-agent.local` を答えるので、PC の IP が変わっても本体はたどり着く。WebSocket の行き先は OTA の返事で、本体が問い合わせてきた口の IP を返す。

## 話しかけ方

1. 本体でランチャーの「AI Agent」を開く（Setup → AI Agent →「Start AI Agent on boot」を入れて Confirm すると、電源を入れたら最初からこれになる）
2. 本体は自分で通話を開き、ずっと聞いている。「スタックちゃん、〜」と名前を入れて話しかけると返事をする
3. 返事のあと 30 秒は名前なしで続けて話せる。30 秒黙ると「ひと休み」に戻り、また名前を呼ばれるまで聞き流す

起きている間でも、ほかの人（VRChat・通話・Claude アプリへの音声入力）に向けた言葉だと Claude が判断したら黙り、すぐひと休みに戻る（ログに「黙った」）。スタックちゃん自身を直してほしいと声で頼むと、相棒へは渡さず `data/requests.md` にメモする。

ひと休みのあいだの音は PC の Whisper だけで文字にし、外へは出さない（Gemini は起きているときだけ）。聞き流した言葉は `data/stackchan.log` に「聞き流した」と残る。「えっと」「うーん」だけのときは 3 秒待ってから考える。1 秒黙ると話し終わりとみなす。

## ずっと聞くためのファームウェアの変更

公式のファームウェアは、通話を閉じると「Hi, StackChan」かタップまで聞かない。`firmware/always-listen.patch` を `firmware/xiaozhi-esp32` に当てると、待機が 5 秒続いたら自分で通話を開く（つながらないときは間を 300 秒まで延ばす）。サーバーは 60 秒ごとに合図を送り、本体が 120 秒で通話を切らないようにする。

いまはタップで通話を止めても 5 秒で開き直すので、黙らせる手段はない。
## ためす

`node test-client.mjs "今日は何曜日？"` で本体のふりをして1往復ためせる（返事の音は `data/test-reply.wav`）。
