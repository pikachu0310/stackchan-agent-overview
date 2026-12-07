# 引き継ぎ（2026-12-07 夜）

別の PC（実家の PC）で、この repo のサーバーを立てて作業を続けるための文書。読む人は、そこで同じアカウントの Claude Code（Claude アプリ）を使う pikachu と Claude。

結論から書く。

- 本体（StackChan）はいま実家にある。家の PC と遠隔でつなぐより、**実家の PC に同じサーバーを立てる**ほうがよい。声の遅れや途切れの調べものは、本体とサーバーが同じ LAN にあるほうが正しく測れるため。
- 本体は版 **1.6.5** で動いている。1.6.6（振り向くとき目を先に向ける）は作ったが、本体には入れていない（`data/firmware-hold/` に置いた）。
- いちばん大きな残りは **ずんだもんの声が途切れること**。サーバーは時間どおりに送れていると測れた。途切れは本体の中で起きていると見ている。原因はまだ決まっていない（下の「声の途切れ」）。
- 顔の方を向く見回りは止めてある（`data/face.pause`）。

---

## 1. 全体の形

```
本体 StackChan（ESP32-S3・XiaoZhi のファーム 1.6.5＋こちらの変更）
  │  起動時に http://stackchan-agent.local:8003/xiaozhi/ota/ へ問い合わせ（mDNS で PC を探す）
  │  OTA の返事にある ws://<PC の IP>:8003/xiaozhi/v1/ へ WebSocket でつなぐ（合言葉つき）
  ▼
server.mjs（Node、:8003）
  ├ 聞く: 起きている間は Gemini（GEMINI_API_KEY）。ひと休み中は PC の Whisper（:2022）だけ
  ├ 考える: claude -p（Opus、stream-json）。体の道具は tools.mjs（MCP）
  ├ 話す: VOICEVOX（:50021）→ 24kHz → Opus 60ms ずつ → 本体へ
  ├ 顔さがし: face.py（OpenCV YuNet、models/ のモデル）
  ├ 眠りと目覚まし: sleep.mjs（ActivityWatch :5600、Google カレンダーは claude -p の Haiku 経由）
  └ 明かり: lights.mjs（SwitchBot。data/switchbot.json が無ければ何もしない）
```

細かい動きは [README.md](README.md)、図は [OVERVIEW.md](OVERVIEW.md)。

## 2. 実家の PC に立てる手順

家の PC ではこれで毎日動いている。実家の PC でそろえるものを、要る順に並べた。

### 要るもの

| もの | 何に使う | 無いとき |
|---|---|---|
| Git・Node 22 系（家は v22.15.1） | サーバー本体 | 動かない |
| Claude Code（`claude` が PATH にあり、ログイン済み） | 頭。`claude -p` を起動する | 返事ができない |
| VOICEVOX エンジン（:50021） | 声 | 声が出ない |
| `GEMINI_API_KEY`（ユーザー環境変数） | 起きている間の聞き取り | Whisper だけで聞く（下） |
| Whisper（:2022、voicemode の whisper.cpp） | ひと休み中の聞き取り・名前を呼ばれたかの判定 | 名前で起こせない |
| Python 3.12＋`opencv-python` | 顔さがし（face.py） | 顔の方を向かない（ほかは動く） |
| YuNet のモデル `models/face_detection_yunet_2023mar.onnx` | 同上 | 同上 |
| ActivityWatch（:5600） | 寝た・起きたの手がかり | 目覚ましの判断が弱くなる |

鍵（`GEMINI_API_KEY`）は pikachu が自分で入れる。この文書にも repo にも書かない。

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

- 本体の Setup の Wi‑Fi の設定から、実家の Wi‑Fi を入れる（画面に従う。この手順は家では確かめていない）。
- 本体は `stackchan-agent.local` を mDNS で探す。答えるのは server.mjs 自身。なので、同じ LAN で server.mjs が動いていれば、IP を書き換えなくてよい。
- 家と実家の両方でサーバーを動かしても、LAN が別なのでぶつからない。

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
- 1.6.6: `CMakeLists.txt` の `PROJECT_VER` を 1.6.6 にしたもの。`data/firmware-hold/stackchan-1.6.6.bin` に置いてあり、本体には入れていない。入れるときは `data/firmware/` に移して本体を再起動する（README の「ケーブルなしで更新する」）。
- 実家の PC でビルドしない限り、`.bin` は家の PC にしか無い（`data/` はコミットしていない）。実家では、本体に入っている 1.6.5 のまま使える。
- **やってはいけないこと**: `sdkconfig` の Wi‑Fi のバッファを PSRAM に置く設定にしない。前に試して、起動のときにサーバーを探す前で止まった（README 41 行）。12/7 にこれを直す案として出したのは誤りで、取り下げる。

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
  - 声への影響を疑って、`data/face.pause` を置いて止めてある。消せば動く。
- **写真が撮れない**（17:33、`data/requests.md`）: 「こっち見て」で look を2回呼んで、どちらも「Failed to upload photo」。まだ調べていない。
- **頭をなでたときの声の反応**: pikachu が「今はやめておく」と言ったので入れていない。
- **最終的にほしい形**（02:05 の頼み）: 「パソコンのケーブルを抜いた状態でもうまく動くようにしてほしい」。ケーブルなしだと、本体は 30 分さわられないと電源を切る（README）。

## 6. よく使う操作

- サーバーだけを起動し直す（タスクが 10 秒以内に起動し直す）。ほかの node を止めないよう、ポートで選ぶ。
  ```powershell
  $id = (Get-NetTCPConnection -State Listen -LocalPort 8003).OwningProcess; Stop-Process -Id $id -Force
  ```
- 手で動かすときは、先にタスクを止める: `Stop-ScheduledTask StackChanAgent`、そのあと上の行で node を止める。
- 会話を1往復ためす（本体のふりをする）: `node test-client.mjs "今日は何曜日？"`
- 本体の道具を直に呼ぶ: `POST http://127.0.0.1:8003/tool`、本文 `{"name":"<道具>","arguments":{…}}`（say・本体の MCP の道具・`self.upgrade_firmware` など）。
- ファームの更新を Wi‑Fi で入れる: README の「ケーブルなしで更新する」。

## 7. 決まりと注意

- 合言葉や鍵（`data/token.txt`・`data/phone.key`・`data/switchbot.json`・`GEMINI_API_KEY`）は、画面にもファイルにも出さない。`data/` はコミットしない。この repo は公開している。
- コミットの本文は日本語。
- 動作を変えるときは、本人の頼み（`data/requests.md` と、会話の原文）に照らして決める。

## 8. 関係する場所

- この repo（公開）: https://github.com/pikachu0310/stackchan-agent-overview
- ファームの元: https://github.com/m5stack/StackChan（v1.6.2）、xiaozhi-esp32 v2.5.2
- 家の PC の作業場（実家からは見えない）: `C:\Users\pikac\github\stackchan-agent`（この repo）、`C:\Users\pikac\github\StackChan\firmware`（ファームの作業場）
- 表情・かわいく動かす事例の調べもの（家の PC）: `C:\Users\pikac\research\stackchan-expression\`
