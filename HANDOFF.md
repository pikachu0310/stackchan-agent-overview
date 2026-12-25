# 引き継ぎ（2026-12-07 夜、12/8 に書き足し）

別の PC（実家の PC）で、この repo のサーバーを立てて作業を続けるための文書。読む人は、そこで同じアカウントの Claude Code（Claude アプリ）を使う pikachu と Claude。

結論から書く。

- 本体（StackChan）はいま実家にある。家の PC と遠隔でつなぐより、**実家の PC に同じサーバーを立てる**ほうがよい。声の遅れや途切れの調べものは、本体とサーバーが同じ LAN にあるほうが正しく測れるため。
- 本体は版 **1.6.5** で動いている。1.6.6（振り向くとき目を先に向ける）は作ったが、本体には入れていない（`data/firmware-hold/` に置いた）。
- いちばん大きな残りは **ずんだもんの声が途切れること**。サーバーは時間どおりに送れていると測れた。途切れは本体の中で起きていると見ている。原因はまだ決まっていない（下の「声の途切れ」）。
- 顔の方を向く見回りは `data/face.pause` で止めている（12/15 本人の希望）。名前を呼ばれたときだけ顔を探して向く。顔を見るたびに `data/face-trace.log` と写真が残り、`node tools/face-report.mjs` でまとまる。

---

## 0. 12/15 の状態（いちばん新しい）

- **会話の終わり方**（本人「1A」）: 名前なしで話せるのは、スタックちゃんが声を出し終えてから 15 秒だけ（`openUntil`）。前は聞こえた言葉のたびに 30 秒延びていて、友達と遊んでいる間ずっと終わらなかった。「もういいよ」などで終わる。「ゲームするね」から「ゲーム終わった」までは、呼ばれたときに 1 回だけ答える（`data/mode.json`）。決まった言い方は `phrases.mjs` がその場で受け、違う言い方は Claude が `talk_mode`・`recording` の道具で受ける。
- **直前 30 分の録音**（本人「2A」）: `rec.mjs`。[docs/DETAILS.md](docs/DETAILS.md) の「直前 30 分の録音」。
- **聞き流した言葉は 7 日で消す**: `server.mjs` の `purge()`。12/16 以降の分が対象。**12/15 までの分**（`data/transcripts` と、中身が載っている `data/stackchan.log`・`data/server.out*.log` の「聞き流した」「見送り」の行）は取り消せない削除なので、本人がこの窓に直接書いた OK を待っている。
- **会話していない間は首を止める 1.6.14**（`firmware/1.6.14/`、1.6.13 からの差分）: 待機（STANDBY）の首振りをやめ、なでられたときの首の動きは話している間と話し終えて 20 秒だけにした。それ以外は顔とハートだけ。
  - 待機の首振りは、サーバーにつながっていない STANDBY のときだけ動く作りだった。つながっている間は LISTENING なので、首を動かしていた疑いが残るのは頭のタッチの誤反応。
  - `data/firmware/` に置いた（SHA-256 `13e5272e20375b9f0ae6b39588a0b48ce5d6a3f20caefe7c2ec1e94d7298d991`、3,784,464 B）。本体が次に起動したときに入る。実機ではまだ確かめていない。
- 1.6.13 は 12/14 20:28 に本体へ入った。

## 0.3 12/13 の状態

- **雑音で起きる件**: 12/12 に Whisper へ「スタックちゃん」の手がかりを渡してから、静かな部屋の物音が「スタックちゃんとしてもらえたら」などになり、1 時間に 70〜90 回起きていた。名前が出たら手がかりなしでも確かめるようにした（38b1b13）。
- **首がよく動く・モーターがうるさい件**: サーバーの見回りは 12/7 から止まっていた。動いていたのは本体のファームの待機の首振り（`IdleMotionModifier`、4〜8 秒ごと・速さ 100〜400）と、頭のタッチを「なでられた」と取ったときの首上げ（`head_pet.h`、速さ 300〜500。pitch 20→38 の動きと合う）。
  - **1.6.13**（1.6.11 ＋この直し、`firmware/1.6.13/`）: 待機の首振りを 15〜30 秒ごと・速さ 100〜130・小さく、なでられたときも速さ 110〜140 に。シリアルに `idle_motion action` と `head_pet swipe` を出す（誤反応を数える用）。xiaozhi 側の変更はない。
  - `data/firmware/` に置いた（SHA-256 `430bb1e2…e2236e`、3,785,792 B）。本体が次に起動したときに入る。戻すときは 1.6.11 を USB で書く（下の 12/12 の節）。
  - 12/13 01:23、雑用の会話で `data/face.pause` がまた置かれた（本人が夜中にモーター音を止めたいと頼んだため）。サーバーの見回りは止まったまま。
- 12/12 に途中で止めた「内部 RAM を空ける 1.6.13」は版の番号を譲った。作業場の途中の変更は scratchpad の `wip-1.6.13-*.patch`／tar と xiaozhi-esp32 の `git stash` に退避した。

## 0.5 12/12 の状態

- 本体は **1.6.11**（1.6.9 ＋途切れを数える診断）。家の PC のサーバーにつながっている。実家で作った 1.6.7（話している間は本体の名前の聞き分けを止める）で声の途切れは直っていて、その上に 1.6.8（送りが途中で失敗した接続にそれ以上送らない）、1.6.9（写真を今の WebSocket で返す）を重ねた。
- 1.6.12（内部 RAM を約 2 万 B 空ける）は試したが、Opus のスタックを PSRAM に置いたためデコードが最大 55.6ms（1.6.11 は 15.7ms）になったので、USB で 1.6.11 に戻した。続きは、Opus のスタックだけ内部 RAM に戻した 1.6.13（作業場で途中まで。`firmware/DIAG-1.6.8.md` の 1.6.10〜1.6.12 の節）。
- 数値は `/metrics`・`/diag` と `tools/measure-tts.mjs`、呼びかけは `tools/wake-bench.mjs`。測り方と結果は `docs/MEASURE.md`。
- 呼んでから合図までを縮める直しは途中で止め、`git stash` に置いてある（試験前）。

## 1. 全体の形

```
本体 StackChan（ESP32-S3・XiaoZhi のファーム 1.6.5＋こちらの変更）
  │  起動時に http://stackchan-agent.local:8003/xiaozhi/ota/ へ問い合わせ（mDNS で PC を探す）
  │  OTA の返事にある ws://<PC の IP>:8003/xiaozhi/v1/ へ WebSocket でつなぐ（合言葉つき）
  ▼
server.mjs（Node、:8003）
  ├ 聞く: 起きている間は Gemini（鍵があれば。無ければ Whisper）。ひと休み中は PC の Whisper（:2022）だけ
  ├ 考える: claude -p（Opus、stream-json）。体の道具は tools.mjs（MCP）
  ├ 話す: VOICEVOX（:50021）→ 24kHz → Opus 60ms ずつ → 本体へ
  ├ 顔さがし: face.py（OpenCV YuNet、models/ のモデル）
  ├ 眠りと目覚まし: sleep.mjs（ActivityWatch :5600、Google カレンダーは claude -p の Haiku 経由）
  └ 明かり: lights.mjs（SwitchBot。data/switchbot.json が無ければ何もしない）
```

細かい動きは [docs/DETAILS.md](docs/DETAILS.md)、図は [OVERVIEW.md](OVERVIEW.md)。

## 2. 実家の PC に立てる手順

家の PC ではこれで毎日動いている。実家の PC でそろえるものを、要る順に並べた。

### 要るもの

| もの | 何に使う | 無いとき |
|---|---|---|
| Git・Node 22 系（家は v22.15.1） | サーバー本体 | 動かない |
| Claude Code（`claude` が PATH にあり、ログイン済み） | 頭。`claude -p` を起動する | 返事ができない |
| VOICEVOX エンジン（:50021） | 声 | 声が出ない |
| Whisper（:2022、voicemode の whisper.cpp） | 聞き取り全部の土台。ひと休み中は名前を呼ばれたかをこれで見る | 名前で起こせない。何も聞き取れない |
| `GEMINI_API_KEY`（ユーザー環境変数）※無くてもよい | 起きている間の聞き取りを速く・正確にする | 全部 Whisper で聞く（下の「Gemini は要るか」） |
| Python 3.12＋`opencv-python` | 顔さがし（face.py） | 顔の方を向かない（ほかは動く） |
| YuNet のモデル `models/face_detection_yunet_2023mar.onnx` | 同上 | 同上 |
| ActivityWatch（:5600） | 寝た・起きたの手がかり | 目覚ましの判断が弱くなる |

### Gemini は要るか（無くても動く）

- 使うのは、起きている間（返事のあと 15 秒の間と、名前を呼ばれたあと）の聞き取りだけ。ひと休み中の音は PC の Whisper だけで文字にし、外へ出さない。
- Gemini を使う理由は2つ。
  - **速い**: 話している最中から音を Gemini へ流し続けるので、話し終わった直後に文字が返る（`server.mjs` の `gemini()`、モデル `gemini-3.5-transcribe-live`）。Whisper は話し終わってから音をまとめて渡すので、その分あとになる。
  - **聞き違いが少ない**: 「クロード」「スタックちゃん」を語として渡している。
- 鍵が無いと `cloud()` が偽になり、起きている間も Whisper で聞く（`server.mjs` 167 行・180 行）。Gemini が失敗したときも Whisper に戻る。
- 月 15 時間までに抑えている（家の通話の Claude と時間を分け合う記録 `USED`）。
- 実家では、まず鍵なしで立ててよい。Whisper の返りが遅いと感じたら、Google AI Studio で鍵を作り、ユーザー環境変数 `GEMINI_API_KEY` に入れる。鍵は pikachu が自分で入れる。この文書にも repo にも書かない。
- 実家の PC に GPU が無いと、Whisper（large-v3-turbo）は遅くなる。そのときは鍵を入れるか、小さいモデルにする。

### 手順

1. repo を取る。
   ```powershell
   git clone https://github.com/pikachu0310/stackchan-agent-overview.git stackchan-agent
   cd stackchan-agent
   npm install
   ```
2. YuNet のモデルを `models/` に置く（opencv_zoo の `face_detection_yunet_2023mar.onnx`、約 230KB。`models/` はコミットしていない）。`pip install opencv-python`。
3. VOICEVOX を入れる。
   - サーバーは、VOICEVOX が落ちていると `%USERPROFILE%/.voicemode/services/voicevox/windows-directml/run.exe` を起動し直そうとする（`server.mjs` 25 行）。
   - 実家で別の場所に入れたなら、その行を直すか、VOICEVOX を先に起動しておく。
   - GPU が無い PC なら CPU 版を使う。CPU 版で間に合う速さかは、実家の PC で確かめる。
4. Whisper を :2022 で動かす。
   - 家では voicemode の `start-voice-services.ps1` が whisper.cpp（large-v3-turbo q5_0）を `--host 127.0.0.1 --port 2022 --inference-path /v1/audio/transcriptions -l ja` で起動している。
   - サーバーは聞き取りに失敗すると、このスクリプトを1回起動しようとする（`server.mjs` 261 行）。
5. Gemini の利用時間の記録先は `server.mjs` 33 行の `USED`（家の PC の決め打ちのパス）。
   - 実家では、そのフォルダーが無いと記録に失敗してログに出るだけで、聞き取りは動く。
   - 気になるなら `data/gemini.json` などに直す。
6. ファイアウォールで受け口を許す。
   - 家の PC はどのプロファイルも「受信を許可」になっていた。実家の PC はふつう「ブロック」。
   - 本体からの TCP 8003 と、mDNS（UDP 5353）を、プライベートのネットワークで許す。ネットワークの種類も「プライベート」にしておく。
7. 手で動かして確かめる。
   ```powershell
   node server.mjs
   ```
   - 起きたら `data/token.txt`（合言葉）が新しく作られる。中身は表に出さない。
   - 本体は起動のたびに OTA で合言葉を受け取り直すので、PC が変わっても本体側は何もしなくてよい。
8. 落ちても起動し直すように、ログオン時のタスクにする（家と同じ形）。
   ```powershell
   $a = New-ScheduledTaskAction -Execute 'C:\Program Files\PowerShell\7\pwsh.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File $PWD\run.ps1"
   Register-ScheduledTask StackChanAgent -Action $a -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)
   ```
   `run.ps1` は 10 秒ごとに node が生きているかを見て、落ちていれば起動し直す。ログは `data/server.out.log`・`data/server.err.log`、会話のログは `data/stackchan.log`。

### 本体を実家の Wi‑Fi につなぐ

Wi‑Fi は、スマホのアプリ「StackChan World」（M5Stack のアカウントでログイン）から Bluetooth で本体に渡す。本体は、家の Wi‑Fi を覚えたまま実家の Wi‑Fi を足す（10 個まで覚える）。家に戻れば、そのまま家の Wi‑Fi につながる。

1. 先に実家の PC でサーバーを動かしておく（つながったらすぐ `stackchan-agent.local` に問い合わせるため。後からでも、本体は問い合わせを繰り返すのでつながる）。
2. 本体の電源を入れる。覚えている Wi‑Fi に約 60 秒つながらないと、本体は自分で再起動して「APP SETUP」の画面になる。
   - 待たずに入るなら、本体のメニューの SETUP → Wi‑Fi → Change Wi‑Fi。
3. 画面の QR から StackChan World を入れ、M5Stack のアカウントでログインする。本体の「Next」を押す。
4. 本体に「Look for me in the app to start setup.」と ID（MAC）が出る。アプリで本体を見つけ、実家の Wi‑Fi の名前とパスワードを入れる。
5. 本体に「Done! Reboot in …s.」と出て再起動し、実家の Wi‑Fi につながる。「Connect Failed. Try again?」ならパスワードか Wi‑Fi を見直す。

- **12/8 に実家で試したら、StackChan World は「Ready to Configure ~」のあと「Could not process pairing models」で止まった。** 自分で焼いたファームは、アプリとの握手の合言葉が公開版の仮の値（`hi-stack-chan`、`main/hal/utils/secret_logic/secret_logic.cpp`）なので、公式アプリに本物と認められないためと見ている（推測）。本体の側は握手なしで Wi‑Fi を受け取る（`main/hal/hal_ble.cpp` の `setWifi`）ので、アプリを通さずに渡す。
  - **かんたんな道: `tools/wifi-setup.html`**（Web Bluetooth のページ）。本体を「Look for me in the app…」の画面にし、StackChan World を閉じてから、Bluetooth のある PC か Android の Chrome / Edge でこのファイルを開く（開けないときは server.mjs を動かして `http://localhost:8003/wifi`）。Wi‑Fi の名前とパスワードを入れて「本体を選んで送る」→ 一覧の「StackChan」を選ぶ。本体が「Verifying...」→「Done! Reboot in …s.」になれば完了。
  - 予備の道: nRF Connect で「StackChan」に接続し、サービス `e2e5e5ff-1234-5678-1234-56789abcdef0` の特性 `e2e5e5e3-1234-5678-1234-56789abcdef0` に、文字列で `{"cmd":"setWifi","data":{"ssid":"<Wi‑Fi名>","password":"<パスワード>"}}` を書き込む（Android は先に MTU を 247 に）。
- ESP32-S3 は 2.4GHz の Wi‑Fi にしかつながらない。5GHz だけの Wi‑Fi は選べない。
- SETUP → Account →「Unbind & Reset」は押さない（設定が消える）。
- ここはファームのコードを読んで書いた（`main/apps/app_setup/workers/connectivity.cpp`、`main/hal/hal_network.cpp`）。実家の本体ではまだ試していない。
- 本体は `stackchan-agent.local` を mDNS で探し、答えるのは server.mjs 自身。同じ LAN で server.mjs が動いていれば、IP を書き換えなくてよい。家と実家の両方でサーバーを動かしても、LAN が別なのでぶつからない。

### 家の PC と同じでなくなるもの

- **会話の記録と記憶**（`data/transcripts/`）、目覚まし（`data/alarms.json`）、声の設定（`data/voice.json`）は `data/` にあり、repo に入っていない。実家では空から始まる。要るなら家の PC から写す。ただし `data/token.txt`・`data/phone.key`・`data/switchbot.json` は写さず、実家で作り直す。
- **明かり（SwitchBot）**は、家のライト用。実家では `data/switchbot.json` を置かないので、何もしない。
- **眠りの判断**は、ActivityWatch とその PC の入力で「PC にいる」を見ている。実家の PC だと、家とは違う生活の手がかりになる。

## 3. 本体とファームウェア

- 本体: M5Stack StackChan K151（ESP32-S3、PSRAM 8MB）。いまの版は **1.6.5**。
- ファームの元: 公式 repo m5stack/StackChan の v1.6.2（コミット 28b9f0c）に、`firmware/` の2つの patch を当てたもの。
  - `stackchan-firmware.patch`: StackChan 側（起動時に AI Agent、カメラ、待機の動き、目を先に向ける `gaze_lead.h` ほか）
  - `always-listen.patch`: xiaozhi-esp32（v2.5.2）側。ずっと聞くための変更
  - 12/7 の時点で、家の作業場の変更と、この2つの patch は1行も違わないことを確かめた。patch の版は 1.6.6（`PROJECT_VER`）。本体に入っている 1.6.5 の patch は、コミット da5b326 の版
- ビルド: ESP-IDF v6.1（家は `C:\esp\v6.1\esp-idf`）。`firmware/sdkconfig.defaults.local` に `CONFIG_OTA_URL="http://stackchan-agent.local:8003/xiaozhi/ota/"`。
- 1.6.6: `CMakeLists.txt` の `PROJECT_VER` を 1.6.6 にしたもの。`data/firmware-hold/stackchan-1.6.6.bin` に置いてあり、本体には入れていない。入れるときは `data/firmware/` に移して本体を再起動する（[firmware/README.md](firmware/README.md) の「Wi-Fi 越しに更新する」）。
- 実家の PC でビルドしない限り、`.bin` は家の PC にしか無い（`data/` はコミットしていない）。実家では、本体に入っている 1.6.5 のまま使える。
- **やってはいけないこと**: `sdkconfig` の Wi‑Fi のバッファを PSRAM に置く設定にしない。前に試して、起動のときにサーバーを探す前で止まった（[firmware/README.md](firmware/README.md) の「気をつけること」）。12/7 にこれを直す案として出したのは誤りで、取り下げる。

## 4. 声の途切れ（いちばん大きな残り）

### 起きていること

- 頼み（12/7 02:05、`data/requests.md`）: 「ずんだもんの音声読み上げがなんかノイズがかかったような感じになってる、ちょっと途切れるというか途切れ途切れになる」。
- 12/7 夕方、録音（m4a）を添えて「まだ声が途切れている」。0.5 秒おきくらいに途切れる。

### 測って分かったこと

| 調べたこと | 結果 |
|---|---|
| サーバーが送る速さ | 時間どおり。「166 枚（10.0 秒分）を 9.3 秒で送った。遅れ最大 0ms」。`server.mjs` の play() に、送りが 200ms 以上遅れたらログに出す行を足した（コミット bcafcae。`TTS_DEBUG=1` で毎回出る） |
| VOICEVOX の出力 | 途切れていない（送る前の PCM を書き出して確かめた） |
| Opus に直す速さ | 1 枚 0.35ms。十分速い |
| カメラの点けっぱなし | 本体を起動し直した直後でも途切れたので、これではない |
| 本体の内部 RAM（SRAM） | 話している間、空きが約 7KB、いちばん少ないとき 268B まで落ちた。起動直後のいちばん少ないときは約 5,500B |
| 本体の Wi‑Fi の受け | 受けのバッファが小さい（固定 3、動的 6、TCP の窓 5,760B） |

送る側（サーバー・VOICEVOX・Opus）は問題が無い。**途切れは本体の中で起きている**と見ている。疑っているのは、話している間に内部 RAM がほぼ尽きること。尽きると Wi‑Fi の受けや音のデコードが詰まる。ただし、これは確かめていない。

### 本体の作り（調べるときに要る所）

- 音の受け: `xiaozhi-esp32/main/application.cc` 572 行あたり。状態が Speaking のときだけ音を受け、デコードの待ち行列（20 枚）がいっぱいなら捨てる。
- サーバーは先に 12 枚（0.72 秒分）まで送って待つ（`server.mjs` の `AHEAD`）。
- 本体では AFE（音の前処理）が2つ動いている。

### 次に試すこと（案。どれもまだやっていない）

1. 話している間だけ、名前を聞くための AFE（またはウェイクワード）を止め、内部 RAM を空ける。
2. ほかの内部 RAM の使い道を減らす（タスクのスタック、LVGL の描画の領域など）。Wi‑Fi のバッファは動かさない（上の「やってはいけないこと」）。
3. 話している間の各タスクの CPU を測る（顔の描画・首の動きと取り合っていないか）。
4. 公式のままのファーム（こちらの変更なし）で同じ文を読ませて比べる。公式でも途切れるなら、こちらの変更のせいではない。
5. `AHEAD` を 12 から増減させて、途切れ方が変わるかを見る（本体は 20 枚まで持てる）。

### ためし方の注意

- **Git Bash の `curl -d` で日本語を送らない**。文字が化けて VOICEVOX がでたらめな長い音を作る。12/7 はこれで「18 秒の音を作っている」と見誤り、サーバーを疑った。正しく測り直すと、サーバーは問題が無かった。
- 言わせるときは Node で送る。
  ```js
  // say.mjs: node say.mjs "こんにちは、ずんだもんなのだ"
  const t = Date.now()
  const r = await fetch('http://127.0.0.1:8003/tool', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'say', arguments: { text: process.argv[2] } }) })
  console.log(await r.text(), (Date.now() - t) / 1000, 's')
  ```
- 本体のシリアルのログ（USB、家では COM3、115200）は、pyserial で読む。家では、ふだんの python には pyserial が無いので、ESP-IDF の venv の python を使った。
  ```python
  import serial, time, sys
  s = serial.Serial(); s.port = 'COM3'; s.baudrate = 115200; s.timeout = 0.2
  s.dtr = False; s.rts = False
  s.open()
  # 本体を再起動させたいときだけ次の行（USB シリアルでは dtr を書き直さないと効かなかった）
  s.rts = True; s.dtr = s.dtr; time.sleep(0.2); s.rts = False; s.dtr = s.dtr
  end = time.time() + float(sys.argv[1]); buf = b''
  while time.time() < end: buf += s.read(4096)
  sys.stdout.write(buf.decode('utf8', 'replace'))
  ```

## 5. そのほかの状態（12/7 夜）

- **名前で起こす（ウェイクワード）**
  - 頼み: 呼びかけても全然反応しない。
  - 部屋の物音に合わせて、声とみなすしきい値を上げ下げするようにした（5b3af12）。
  - 部屋がうるさいときの聞き違い（サクちゃん・サッカちゃん など）も名前とみなすようにした（010b1d8、`server.mjs` の `ALIKE`・`NAME_RE`）。
  - 17:32 に1回、名前で起きた。まだ確かとは言えない。
- **考え中の顔**: 話し終えて 0.8 秒たっても返事が来ないとき、目を少し細めた顔にする（a61e1dc）。
- **顔の方を向く見回り**
  - 頼み（02:05）: 「顔を見るのがうまく動いてなさそう」。
  - 声への影響を疑って、`data/face.pause` を置いて止めてあった。途切れの原因は別（1.6.7 で直した）だったので、12/13 に戻した。
- **写真が撮れない**（17:33、`data/requests.md`）: 「こっち見て」で look を2回呼んで、どちらも「Failed to upload photo」。まだ調べていない。
- **頭をなでたときの声の反応**: pikachu が「今はやめておく」と言ったので入れていない。
- **最終的にほしい形**（02:05 の頼み）: 「パソコンのケーブルを抜いた状態でもうまく動くようにしてほしい」。ケーブルなしだと、本体は 30 分さわられないと電源を切る（[firmware/README.md](firmware/README.md)）。

## 5.5 これまでの改善（12/6 夜〜12/7）

コミットの順。くわしくは `git log`。

| いつ | したこと |
|---|---|
| 12/6 23時 | 会話サーバーを作った。XiaoZhi のクラウドの代わりに PC の Claude が答える |
| 12/7 0時台 | 聞き取りのしきい値、声を聞き取りやすく（ずんだもん 1.1 倍）、mDNS で PC を探す（IP が変わってもつながる）、ログオン時に起動 |
| 12/7 0時台 | ずっと聞いて、名前で呼べば答える。ほかの人への言葉には黙る。自分を直す頼みは `data/requests.md` に残す |
| 12/7 1時台 | 会話をずっと残す（頭を替えても記録を読ませて忘れない）。名前だけなら「はーい」、寝床から呼んだときはピコン |
| 12/7 2〜3時 | 顔さがしを YuNet に。呼ばれて顔が見えないときは首を振って探す（本体 1.6.5） |
| 12/7 14時台 | 寝た・起きたを見て、寝た時刻から 7.5 時間で起こす目覚まし（遅くて 12 時、朝に予定があれば 1 時間前）。明かり・スマホのページ |
| 12/7 15時台 | 聞いている間も目を動かし、振り向くときは目を先に向ける（本体 1.6.6、未導入）。考え中の顔 |
| 12/7 17時台 | 部屋の物音に合わせて声のしきい値を上げ下げ。うるさいときの名前の聞き違いも拾う。声の送りが遅れたらログに出す |

## 5.6 かわいく動かす案（12/7 の調べものから）

12/7 15時台に「かわいく動く・顔をかわいくする」の事例を調べた（家の PC の `research/stackchan-expression`。原文は家の PC にだけある）。そこから、この本体でできそうなこと。

- **目を先に動かし、顔があとから付いてくる**: 作者が生き生きして見える元だと書いている。1.6.6 に入れた（まだ本体に入れていない）。
- **待機の動きが止まっている恐れ**: 本体の待機中の首と目の動き・呼吸は、状態が STANDBY のときだけ付く。ずっと聞く変更で STANDBY に戻らなくなっているなら、待機の動きが出ていない。コードを読んだだけで、本体では確かめていない。
- **撫でたときの反応**: 本体にはハートと照れの顔がもう入っている。声で反応する案は、pikachu が「今はやめておく」と言ったので保留。
- **顔の差分を描き替える**: 生成した絵から半目・閉じ目・口の差分を作り、まばたきさせた例がある。
- **気をつけること**: サーボを最高速で動かすだけでは生き物らしく見えない。同じ動きを繰り返すと、長く使ううちに飽きられる。

## 6. よく使う操作

- サーバーだけを起動し直す（タスクが 10 秒以内に起動し直す）。ほかの node を止めないよう、ポートで選ぶ。
  ```powershell
  $id = (Get-NetTCPConnection -State Listen -LocalPort 8003).OwningProcess; Stop-Process -Id $id -Force
  ```
- 手で動かすときは、先にタスクを止める: `Stop-ScheduledTask StackChanAgent`、そのあと上の行で node を止める。
- 会話を1往復ためす（本体のふりをする）: `node test-client.mjs "スタックちゃん、今日は何曜日？"`（名前がないと答えない）
- 会話の終わり方・ゲーム中・録音を通しでためす（今の記録には触らない）: `node tools/talk-test.mjs`
- 本体の道具を直に呼ぶ: `POST http://127.0.0.1:8003/tool`、本文 `{"name":"<道具>","arguments":{…}}`（say・本体の MCP の道具・`self.upgrade_firmware` など）。
- ファームの更新を Wi‑Fi で入れる: [firmware/README.md](firmware/README.md) の「Wi-Fi 越しに更新する」。

## 7. 決まりと注意

- 合言葉や鍵（`data/token.txt`・`data/phone.key`・`data/switchbot.json`・`GEMINI_API_KEY`）は、画面にもファイルにも出さない。`data/` はコミットしない。この repo は公開している。
- コミットの本文は日本語。
- 動作を変えるときは、本人の頼み（`data/requests.md` と、会話の原文）に照らして決める。

## 8. 関係する場所

- この repo（公開）: https://github.com/pikachu0310/stackchan-agent-overview
- ファームの元: https://github.com/m5stack/StackChan（v1.6.2）、xiaozhi-esp32 v2.5.2
- 家の PC の作業場（実家からは見えない）: `C:\Users\pikac\github\stackchan-agent`（この repo）、`C:\Users\pikac\github\StackChan\firmware`（ファームの作業場）
- 表情・かわいく動かす事例の調べもの（家の PC）: `C:\Users\pikac\research\stackchan-expression\`
