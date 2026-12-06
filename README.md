# stackchan-agent

スタックちゃん（M5Stack StackChan K151）の会話の頭を、XiaoZhi のクラウドから PC の Claude に差し替えるサーバー。

- 聞く: Gemini の文字起こし（月の上限は通話 Claude と共有、`agents/discord/voice/data/gemini.json`）。だめなら手元の Whisper（127.0.0.1:2022）
- 考える: `claude -p`（Opus）。体の道具（`tools.mjs`: カメラ・首・LED・音量・声・会話の記録さがし・目覚まし）と WebSearch を持つ
- 話す: VOICEVOX（:50021、落ちていたら起動し直す）。声と速さは `data/voice.json`（ふだん ずんだもん・1.1 倍）。「ゆっくり話して」と言えば Claude が変える
- 本体とは xiaozhi の WebSocket 手順で話す（`/xiaozhi/ota/`、`/xiaozhi/v1/`、カメラの `/vision`）

## 動かす

```
npm install
node server.mjs
```

ふだんはログオン時のタスク `StackChanAgent` が `run.ps1` を起動し、落ちたら起動し直す。手で動かすときは先にタスクを止める（`Stop-ScheduledTask StackChanAgent`、残った node も止める）。

`data/` に合言葉（token.txt）・ログ（stackchan.log）・写真・会話の記録（transcripts/）・目覚まし（alarms.json）・頼まれごと（inbox.md）が入る。`data/` はコミットしない。

## 本体のファームウェア

公式 repo（m5stack/StackChan）の `firmware/sdkconfig.defaults.local` に次を書いてビルドし、USB で書き込む。

```
CONFIG_OTA_URL="http://stackchan-agent.local:8003/xiaozhi/ota/"
```

サーバーが自分で mDNS に `stackchan-agent.local` を答えるので、PC の IP が変わっても本体はたどり着く。WebSocket の行き先は OTA の返事で、本体が問い合わせてきた口の IP を返す。

### ケーブルなしで更新する（Wi-Fi）

1. `firmware/CMakeLists.txt` の `PROJECT_VER` を今より上げてビルドする（本体は今より新しい版しか受け取らない）
2. `build/stack-chan.bin` を `data/firmware/stackchan-<版>.bin`（例 `stackchan-1.6.4.bin`）に置く
3. 本体を再起動する（電源ボタン）。起動時の問い合わせ（`/xiaozhi/ota/`）に新しい版を返し、本体が `/firmware/…` から取って書き換える（3.7MB で約 15 秒）。再起動せずに更新するなら、PC から `curl -X POST http://127.0.0.1:8003/tool -H "Content-Type: application/json" -d '{"name":"self.upgrade_firmware","arguments":{"url":"http://<PC の IP>:8003/firmware/stackchan-<版>.bin"}}'`

書き換えたあと本体が 20 秒動けなければ、本体は前の版に戻る。うまくいかないときは USB で書き込む。`sdkconfig` の Wi-Fi のバッファの数は変えない（PSRAM に置く設定にしたら、起動のときにサーバーを探す前で止まった）。

ケーブルなしだと、本体は 30 分さわられないと電源を切る（`firmware/main/hal/board/hal_bridge.h` の `idleShutdownTimeSeconds`。公式は 10 分。USB につないでいる間は切れない）。Setup の電源の設定から変えられる。

## 話しかけ方

1. 電源を入れると AI Agent で始まる（`firmware/stackchan-firmware.patch` で初期値を変えた。本体の Setup → AI Agent →「Start AI Agent on boot」で切り替えられる）
2. 本体は自分で通話を開き、ずっと聞いている。「スタックちゃん、〜」と名前を入れて話しかけると返事をする
3. 返事のあと 30 秒は名前なしで続けて話せる。30 秒黙ると「ひと休み」に戻り、また名前を呼ばれるまで聞き流す

遠くや寝床から呼んだとき、聞こえたかがすぐ分かるようにしてある。名前だけ（「スタックちゃん」）なら考える前に「はーい」と返し、ひと休み中に名前つきで話しかけると、考える前に短い音（ピコン）を鳴らす。夜（23〜6 時）は返事を短くする。「7 時に起こして」と言えば目覚ましを入れ、返事があるまで 2 分ごとに 5 回まで声をかける。

起きている間でも、ほかの人（VRChat・通話・Claude アプリへの音声入力）に向けた言葉だと Claude が判断したら黙り、すぐひと休みに戻る（ログに「黙った」）。スタックちゃん自身を直してほしいと声で頼むと `data/requests.md` に、ほかの用事を頼むと `data/inbox.md` にメモし、「あとで Claude アプリの受付で頼んでね」と返す（相棒の Bot には渡さない）。

ひと休みのあいだの音は PC の Whisper だけで文字にし、外へは出さない（Gemini は起きているときだけ）。聞き流した言葉は `data/stackchan.log` に「聞き流した」と残る。「えっと」「うーん」だけのときは 3 秒待ってから考える。1 秒黙ると話し終わりとみなす。

## 会話の記録と記憶

聞いた言葉と返事は、日ごとに `data/transcripts/YYYY-MM-DD.md` へずっと残す（「- 時:分:秒 だれ: 言葉」）。名前を呼ばれず聞き流した言葉も「（聞き流し）」として残す。

頭（`claude -p`）は時間では作り直さない。文脈が 8 万トークンを超えたら次の発言から新しい頭に替え、そのとき最近 7 日の会話（聞き流しを除き、約 6000 字）を先に読ませる。もっと前のことは、Claude が道具 `recall` で記録を探す。

## 本人の方を向く

サーバーがときどき本体のカメラで黙って 1 枚撮り（`self.camera.glance`。シャッター音も画面表示もない）、`face.py` で顔を探して首を向ける。顔が見えている間は、起きていれば 3 秒・ひと休み中は 8 秒ごとに確かめて向き直す。顔が見えなくなったら 8〜15 秒ごとに、ゆっくり見回す・ぴょこっと上を向く・きょろきょろする・最後に顔が見えた方へ戻る、のどれかをしてから撮って探す。しばらくぶりに顔を見つけると、少しのあいだ嬉しい顔をする。暗い部屋（寝ている）では動かず、1 分ごとに見るだけにする。話している・しゃべっている間は撮らない（撮ると本体の手が回らず、声が途切れる）。名前を呼ばれたときは「はーい」を言い終えてから向く。

本体のカメラは 1 枚ぶんしか溜めないので、前は「前に撮ったときの写真」を見て首を向けていた。`self.camera.glance` は撮るたびに溜まっていた 1 枚を捨てて新しく撮り、JPEG にして道具の返事に入れ、今の WebSocket で返す（1.6.5 から。前は写真ごとに `/vision` へ新しい HTTP の通信を開いていて、本体の内部 RAM が足りなくなり、送信が止まって WebSocket が壊れ、つなぎ直しになることがあった）。本体の気ままな首振り（待機中）は、サーバーが首を動かしたあと 30 秒は止まる。呼ばれたのに顔が見えないときは、最後に顔が見えた向き（`data/face.json`）、左、正面、右の順に首を振って探し、見つからなければ最後に顔が見えた向きに戻る。カメラの画角と左右は、向き直したあとの写真で顔が真ん中に寄ったかを見て合わせ、`data/cam.json` に残す。

顔さがしには OpenCV の YuNet のモデル `models/face_detection_yunet_2023mar.onnx`（github.com/opencv/opencv_zoo の models/face_detection_yunet/、232,589 バイト）が要る。`models/` はコミットしない。ないときは顔の方を向く動きだけ止まり、ほかは動く。暗い部屋では顔が見えない。

## 声

VOICEVOX の音を 24kHz に落とし、Opus（48kbps、60ms ごと）で本体へ送る。本体は読み上げの開始（tts start）を受けてから声を受け付けるので、開始のあと 250ms 待って送り始める（前は言い始めが切れた）。文と文の間は待たずに続けて送り、本体の受け皿（20 コマ）を切らさない。読み上げの終わり（tts stop）は、送った声が鳴り終わってから送る（本体は stop で残りを捨てる）。大きさは最大 0.8 にそろえる（前の 0.9 と音量 90 で、スピーカーが割れていた）。

本体側（`firmware/stackchan-firmware.patch`）: しゃべっている間に首を動かす処理が描画の鍵を持ったまま 100ms 待っていたのを、待ってから鍵を取るようにした。首のサーボは、遅れた分だけ進める（前は遅れると首がカクカク遅くなった）。

## ずっと聞くためのファームウェアの変更

公式のファームウェアは、通話を閉じると「Hi, StackChan」かタップまで聞かない。`firmware/always-listen.patch` を `firmware/xiaozhi-esp32` に当てると、待機が 5 秒続いたら自分で通話を開く（つながらないときは間を 300 秒まで延ばす）。サーバーは 60 秒ごとに合図を送り、本体が 120 秒で通話を切らないようにする。

いまはタップで通話を止めても 5 秒で開き直すので、黙らせる手段はない。

ほかに公式 repo（m5stack/StackChan）へ当てる変更は `firmware/stackchan-firmware.patch`（repo の `firmware/` で `git apply`）: 黙って撮る道具 `self.camera.glance`、電源を入れたら AI Agent で始める、サーバーが首を動かしたら気ままな首振りを 30 秒止める、首の動きと声の途切れの修正、電池で 30 分さわられないと電源を切る、版 1.6.5。

## ためす

`node test-client.mjs "今日は何曜日？"` で本体のふりをして1往復ためせる（返事の音は `data/test-reply.wav`）。
