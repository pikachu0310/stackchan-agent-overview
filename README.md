# stackchan-agent

スタックちゃん（M5Stack StackChan K151）の会話の頭を、XiaoZhi のクラウドから PC の Claude に差し替えるサーバー。

- 聞く: Gemini の文字起こし（月の上限は通話 Claude と共有、`agents/discord/voice/data/gemini.json`）。だめなら手元の Whisper（127.0.0.1:2022）
- 考える: `claude -p`（Opus）。体の道具（`tools.mjs`: カメラ・首・LED・音量）と WebSearch を持つ
- 話す: VOICEVOX（:50021）
- 本体とは xiaozhi の WebSocket 手順で話す（`/xiaozhi/ota/`、`/xiaozhi/v1/`、カメラの `/vision`）

## 動かす

```
npm install
node server.mjs
```

`data/` に合言葉（token.txt）・ログ（stackchan.log）・写真が入る。`data/` はコミットしない。

## 本体のファームウェア

公式 repo（m5stack/StackChan）の `firmware/sdkconfig.defaults.local` に次を書いてビルドし、USB で書き込む。

```
CONFIG_OTA_URL="http://<この PC の LAN の IP>:8003/xiaozhi/ota/"
```

PC の IP が変わると本体がつながらなくなるので、ルーターで固定する。

## ためす

`node test-client.mjs "今日は何曜日？"` で本体のふりをして1往復ためせる（返事の音は `data/test-reply.wav`）。
