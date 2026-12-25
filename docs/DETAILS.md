# サーバーの細部

`server.mjs` を動かし続ける人、直す人のための決まりと理由です。始め方は [README](../README.md)、話しかけ方は [OVERVIEW](../OVERVIEW.md)。

## 部品とファイル

| ファイル | 役 |
|---|---|
| `server.mjs` | 本体とつながり、聞く・考える・話すを回す。本体とは XiaoZhi の WebSocket の手順で話す（`/xiaozhi/ota/`・`/xiaozhi/v1/`・`/vision`） |
| `tools.mjs` | Claude に渡す体の道具（MCP） |
| `phrases.mjs` | 「もういいよ」「ゲームするね」など、Claude を通さずその場で受ける言い方 |
| `rec.mjs` | 直前 30 分の録音 |
| `face.py` | 写真から顔を探す |
| `sleep.mjs`・`sleep-page.mjs`・`lights.mjs` | 目覚まし・そのページ・明かり（[SLEEP.md](SLEEP.md)） |
| `speech-metrics.mjs` | 速さと途切れの記録（[MEASURE.md](MEASURE.md)） |

`data/` には、合言葉（`token.txt`）、ログ（`stackchan.log`）、写真、会話の記録（`transcripts/`）、目覚まし（`alarms.json`）、メモ（`inbox.md`・`requests.md`）が入ります。**コミットしません。**

## 動かし続ける

`run.ps1` は、サーバーが落ちたら 10 秒以内に起動し直します。ログオン時のタスクに登録する手順は [HANDOFF.md](../HANDOFF.md) の「手順」。手で動かすときは、先にタスクを止めて、残った node も止めます。

```powershell
Stop-ScheduledTask StackChanAgent
```

## 聞く

- 名前を待っている間は PC の Whisper だけを使う。起きている間は、鍵（環境変数 `GEMINI_API_KEY`）があれば Gemini を使う。Gemini は話している最中から音を送れるので、話し終わった直後に文字が返る。失敗したら Whisper に戻る。
- Gemini は、月 15 時間までに抑えている。
- 部屋の物音に合わせて、声とみなす大きさを上げ下げする。
- 名前が聞こえたら、手がかり（「スタックちゃん」という語）を渡さない聞き取りでも確かめる。物音から名前を作ってしまうことがあったため。

## 考える

- `claude -p`（Opus）を起動したままにして、続けて使う。使わせるのは体の道具と WebSearch だけ。
- 時間では起動し直さない。文脈が 8 万トークンを超えたら、次の発言から新しい Claude に替え、最近 7 日の会話（約 6000 字まで）を先に読ませる。
- 話し終えてから 0.8 秒たっても答えが始まらなければ、「考え中」の顔にする。
- ほかの用事を頼まれたら `data/inbox.md` に、スタックちゃんを直してほしいと頼まれたら `data/requests.md` にメモする。

## 話す

- VOICEVOX の音を 24kHz・Opus（48kbps、60ms ごと）で送る。声と速さは `data/voice.json`（ふだんは ずんだもん・1.1 倍）。
- 最初の文は、読点で区切って先に声にする。次の文は一つだけ先に作る。
- 本体は、読み上げの開始を受けてから声を受け付ける。言い始めが切れないように、250ms 待って送る。
- 文と文の間は待たずに続けて送る。読み上げの終わりは、声が鳴り終わってから送る（本体は、そこで残りを捨てる）。
- 音の大きさは、最大 0.8 にそろえる。0.9 と音量 90 では、スピーカーが割れた。

## 会話の記録

話した言葉と返事は `data/transcripts/YYYY-MM-DD.md` に残し続けます。名前なしで聞き流した言葉は「（聞き流し）」の印をつけ、7 日で消します。`stackchan.log` には、聞き流した言葉は文字数だけを書きます。

### 直前 30 分の録音

- ファイルにするのは「今の残して」「直前の 10 分残して」と言われたときだけ。`data/recordings/` に m4a で残る。
- 「録音止めて」で止め、覚えている分も捨てる（聞き流した言葉も残さなくなる）。「録音して」でまた始める。
- 「今のなし」で、直前 10 分の音と聞き流した言葉、その間に残したファイルを消す。
- 寝ている・出かけていると見ている間は録らない。スタックちゃんが話している間は録れない。

## カメラと顔

- 顔を探す写真は、本体の `self.camera.glance`（シャッター音も画面表示もない）で撮る。撮るたびに、本体に溜まっていた 1 枚を捨てて新しく撮る。前は、前に撮った写真を見て首を向けていた。
- 写真は、つないだままの WebSocket で返す。写真ごとに HTTP の通信を開いていたころは、本体の内部 RAM が足りなくなり、つなぎ直しになることがあった。
- モデル `models/face_detection_yunet_2023mar.onnx`（[opencv_zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)、232,589 バイト）が要る。`models/` はコミットしない。無ければ、顔の方を向く動きだけ止まる。
- 見回りは、顔が見えている間は起きていれば 3 秒・ひと休み中は 8 秒ごと、見えなくなったら 8〜15 秒ごとに、見回す動きをしてから撮る。暗い部屋では動かず、1 分ごとに見る。`data/face.pause` を置くと止まる。
- カメラの画角と左右は `data/cam.json`、最後に顔が見えた向きは `data/face.json` に残す。

## ためす

| 確かめたいこと | コマンド |
|---|---|
| 会話 1 往復（本体のふりをする） | `node test-client.mjs "スタックちゃん、今日は何曜日？"` |
| 会話の終わり方・ゲーム中・録音（別の口で動かす。3 分ほど） | `node tools/talk-test.mjs` |
| 名前に気づくか | `node tools/wake-bench.mjs` |
| 声の送り（本体から声が出る） | `node tools/measure-tts.mjs --n 3` |
| 返事の速さ（本体から声が出る） | `node tools/measure-reply.mjs` |
| 顔を探した記録のまとめ | `node tools/face-report.mjs` |
