# StackChan 1.6.7 の復元と 1.6.8 の送信対策

## 版と置き場所

PowerShell で使うパスを以下にまとめた。2 本とも ESP-IDF v6.1、ESP32-S3 向けのアプリ単体。自動配信と本体書き込みは行っていない。両版のイメージ検査、パーティション表と sdkconfig.h の一致を確認した。Wi-Fi 用の PSRAM 配置は無効。

```powershell
$agent = "$HOME\github\stackchan-agent"
$repo  = "$HOME\github\StackChan"
$fw    = "$repo\firmware"
$hold  = "$agent\data\firmware-hold"
$py    = 'C:\Espressif\tools\python\v6.1\venv\Scripts\python.exe'
```

| 保留中のファイル | バイト数 | SHA-256 |
|---|---:|---|
| `$hold\stackchan-1.6.7.bin` | 3,781,360 | `3a28fab9e910b28fb183ce5ecae402e8cfa845dbf24ffedf4474079e3fe8cb2c` |
| `$hold\stackchan-1.6.8.bin` | 3,783,440 | `a3534c4c982b8a5616d6fd9be34df5341d70fdebac2472937810d8dd67ff2764` |

- **1.6.7** は公式 StackChan 28b9f0c と xiaozhi-esp32 v2.5.2（49b4380、公式の `patches/xiaozhi-esp32.patch` 適用後）が土台。家の 1.6.6 に対して、実家の引き継ぎ第 2・3 節にある非リアルタイム Speaking 時の `EnableWakeWordDetection(false)` とコメント 3 行、版番号だけを変更した。発話中の本体ウェイクワードによる割り込みは止まる。実家の診断用ログは含めない。12/12 10:31:45 の OTA 問い合わせも 1.6.7。実家のビルド成果物や実機内のバイナリとは未照合。
- 1.6.8 ビルド直後の作業場と `$agent\firmware` 直下の 2 本の patch は **1.6.7**。旧 always-listen.patch の空行のずれも解消した。元のソースへの適用結果と作業場の一致、逆適用の可否を確認した。
- **1.6.8** の変更は `$agent\firmware\1.6.8` の **追加差分** 2 本に分けた。1.6.7 の作業場から以下の順で適用する。対象の SDK 部品は変更しない。

```powershell
$delta = "$agent\firmware\1.6.8"
git -C $repo apply --directory=firmware "$delta\stackchan-firmware.patch"
git -C "$fw\xiaozhi-esp32" apply "$delta\always-listen.patch"
# この PC の ESP-IDF v6.1 用の環境でビルドする。配信・書き込みはしない。
Set-Location $fw
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'core.autocrlf'
$env:GIT_CONFIG_VALUE_0 = 'false'
$env:IDF_COMPONENT_CACHE_PATH = 'C:\Espressif\component-cache'
$env:SSL_CERT_FILE = & $py -c "import certifi; print(certifi.where())"
$env:REQUESTS_CA_BUNDLE = $env:SSL_CERT_FILE
& $py 'C:\esp\v6.1\esp-idf\tools\idf.py' --ccache -B "$HOME\tmp\sc168-build" build
```

## 送信経路を調べた結果

- 音声は `opus_codec` がキューに入れ、`Application::Run` の main タスクが `MAIN_EVENT_SEND_AUDIO` で取り出して `WebsocketProtocol::SendAudio` に渡す。会話の JSON も main から送る。MCP の受信は `tcp_receive` だが、返信は `Application::SendMcpMessage` が `Schedule` で main に渡す。
- 受信タスクから直接返す Pong と main からの送信は、78/esp-ml307（39638f2）の `src/web_socket.cc` の `Send` と `SendControlFrame` で同じ `send_mutex_` を取る。サーバーの定期合図も JSON の keepalive。音声と JSON を別タスクが同時に書くという仮説を裏付ける経路は見つからなかった。
- 平文の ws 接続では同部品の `src/esp/esp_tcp.cc` の `EspTcp::Send` が分割送信する。途中で `send()` が 0 以下を返すと、先に送ったバイト数を捨てて戻り、接続を使用可能なままにする。WebSocket は 0 まで成功扱いする。負値で音声送信に失敗しても main はキューを捨てるだけで、次の音声を同じ接続に送れる。受け手は次のフレームの先頭を前の残りとして消費し、途中のバイトをヘッダーと誤認し得る。

- 1.6.8 では `main/hal/board/stackchan_ws.cc` の `FrameTcp` が平文 WebSocket の書き込み結果を検査する。全長を送れなければ、送信ロックを離す前にその接続での以後の送信を禁止する。既存の切断通知から待機・自動再接続に戻す。受信タスク自身を待つデッドロックを避けるため、ソケットの破棄は従来の所有者に任せる。HTTP、OTA、TLS、Wi-Fi バッファの設定は従来どおり。
- **再現試験**では実際の `EspTcp::Send`、`WebSocket::Send`、`SendControlFrame` をホスト上で使い、模擬した `send()` が末尾 6 B を残して次に −1 または 0 を返すようにした。後続のテスト用ペイロードを 2 通り用意し、サーバーと同じ Node.js の `ws.Receiver` で判定した。1.6.7 は `invalid opcode 6` と `RSV2 and RSV3 must be clear` を再現。1.6.8 は失敗を 1 回数え、次の音声も Pong も流さなかった。正常な分割送信は両版で音声 2 枚と Pong 1 件が通った。**家で観測した 7 件がこの失敗経路によるものかは未確定**。

## 30 秒ごとの診断

既存のメインループの 1 秒タイマーを利用し、状態遷移でリセットされない期限で 30 秒ごとに集計する。固定長 256 B の JSON 用バッファを使い、追加タスク、キュー、音声フレームごとのログは設けていない。タグ `diag` の ESP_LOGI と、接続中の WebSocket に同じ JSON を 1 行出す。未接続時はログだけで、後からまとめて送らない。模擬データ 2 行をこの PC の `speech-metrics.mjs` に通し、`/diag` の読み出しで全項目の値が一致した。

| キー | 意味 |
|---|---|
| `type` | 固定値 `"diag"` |
| `internal_free` | 内部 RAM の現在の空き B |
| `internal_min` | 起動後の内部 RAM 空きの最小値 B（IDF の各ヒープの最小値の合計） |
| `internal_largest` | 内部 RAM で確保できる最大の連続領域 B |
| `psram_free` | PSRAM の現在の空き B |
| `ws_reconnects` | 起動後、サーバーの hello まで成功した 2 回目以降の接続数。手動での開き直しも含む |
| `ws_send_failures` | 起動後の WebSocket 用 TCP 書き込み失敗の累計。ハンドシェイクや Pong も対象。未接続のスキップは含まない |
| `rssi` | Wi-Fi 受信強度 dBm。取得できないときは `null` |

## 実機で分かっている範囲

- 12/12 11:16 時点で家の PC の全ログを集計。`data/server.err.log` は 0 件、`data/stackchan.log` は 7 件（RSV1 が 3、RSV2・RSV3 が 3、opcode 3 が 1、opcode 6 は 0）。12/7 に 6 件、12/12 は 1.6.7 で 10:39:06 に 1 件。10:39:11 に再接続した。実家で報告された 15 件とは別集計。
- 1.6.7 の COM3 を DTR・RTS とも False で受動観測し、終了時に閉じた。観測した切断 2 回はいずれもサーバー起動ログの前後で、同時刻の送信失敗・不正フレームは 0 件。最後に読めた内部 RAM は空き 15,715 B、起動後最小 2,704 B。
- 11:16 時点では 1.6.8 の起動と 30 秒周期も未確認だった（11:20 の結果は末尾の 1.6.9 節）。長時間の再発率、USB 復旧は未確認。次の実機確認では、サーバーのフレームエラー時刻と直前直後の `ws_send_failures`、`ws_reconnects`、USB の `EspTcp` と `ws_tx` を照合する。送信失敗が増えずに再発した場合、今回の経路だけでは説明できない。

## USB で 1.6.7 に戻す

**以下は将来の復旧用。今回実行していない。** 先頭の PowerShell 変数を設定する。自動配信先 `$agent\data\firmware` に 1.6.7 より新しい配信対象があると再起動時に再更新されるため、先に確認する。通常の OTA は新しい版だけを選ぶ。USB ログの読み取りを止め、COM3 が対象の K151 であることを確認し、書き込み完了まで電源を保つ。

`$fw\partitions.csv` と生成された `build\partition_table\partition-table.bin` の両方で、アプリは `ota_0 = 0x20000`、`ota_1 = 0x510000`、各 `0x4f0000` B。起動先を決める `otadata` は `0xd000` から 8,192 B。factory がないので、初期値ならブートローダーは ota_0 を選ぶ。

**起動スロットが不明、または ota_1 の場合**は、同じビルドの全 FF の初期選択データと、ota_0 のアプリだけを書き戻す。NVS、ブートローダー、パーティション表、ota_1、assets には書かない。

```powershell
$app = "$hold\stackchan-1.6.7.bin"
$ota = "$fw\build\ota_data_initial.bin"
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $app).Hash -ne '3a28fab9e910b28fb183ce5ecae402e8cfa845dbf24ffedf4474079e3fe8cb2c') { throw '1.6.7 の SHA-256 が一致しません' }
$bytes = [IO.File]::ReadAllBytes($ota)
if ($bytes.Length -ne 8192 -or ($bytes -ne 255).Count -ne 0) { throw 'otadata の初期値が不正です' }
& $py -m esptool --chip esp32s3 --port COM3 --baud 460800 write-flash 0xd000 $ota 0x20000 $app
if ($LASTEXITCODE -ne 0) { throw '書き込みに失敗しました' }
```

**ota_0 が起動対象と確認済みの場合**は、上の書き込みコマンドの代わりにアプリだけを書ける。2 通りを続けて実行する必要はない。

```powershell
& $py -m esptool --chip esp32s3 --port COM3 --baud 460800 write-flash 0x20000 $app
```

書き込みの検証成功後、再起動時にサーバーの OTA 問い合わせが 1.6.7 になり、発話後にマイク入力が戻ることを確認する。フラッシュ全体の消去は不要。

## 1.6.9

**通常の写真も既存の WebSocket で返す。** 1.6.8 の送信対策と診断は維持した。引き継ぎによると、実機は 12/12 11:20 に 1.6.8 に更新済み。起動・接続・30 秒ごとの診断を確認済み（`ws_send_failures` 0、`internal_min` 9,328 B、RSSI −43 dBm）。

**1.6.7 の原因**　[実機調査](../docs/MEASURE.md#写真の実機調査) では 2 回とも JPEG 生成に成功。2 回目は認証済み HTTP ヘッダー 319 B だけ届き、本文は 0 B。`Write` はエラーを返さず、サーバーは本文を待ち、本体は `GetStatusCode` で 15 秒後にタイムアウトした。内部 RAM の逼迫による TCP 送信停滞が有力。失敗した割り当てまでは特定できていない。

- `mcp_server.cc` の `take_photo` は `Capture()` 後に `EspVideo::Explain` で平文 HTTP（TLS なし）を追加していた。接続前後の内部空きは 11,267 → 5,547 B と 11,911 → 5,371 B。接続後の最大連続領域は 3,328 B と 2,304 B。初回に起動後最小が 2,704 → 104 B まで落ちた。
- 1.6.7 の ELF と `78__esp-ml307` のコードで確認した。`EspTcp::Connect` の受信タスクは内部に 4,096 ＋ 352 B。ほかに `HttpClient` 412 B、`EspTcp` 60 B、イベントグループ 40 B × 2 が必要。JPEG キュー 412 B（40 × 8 ＋ 92）は接続前から存在する。
- 既定の 320 × 240 ではフレームとプレビューは各 153,600 B 相当で PSRAM。JPEG 出力枠 180,736 B は旧版も PSRAM 優先。`Explain` は JPEG を PSRAM に複製し、HTTP の `Write` でもチャンク用に全体をコピーしていた。

**変更**　`main/hal/hal_mcp.cpp` で `glance` と JPEG 変換を共通化。通常撮影は `StackChanCamera::Capture()` のシャッター音とプレビューを残し、`glance` は無音・表示なし。出力を PSRAM に指定し、`vision.url` の有無にかかわらず HTTP を省いた。WebSocket の上限 65,535 B に合わせ、JPEG が 46,080 B（Base64 で 61,440 B）を超えた場合だけ同じ画像を品質 80 → 60 → 40 と再圧縮する。収まらなければエラーを返す。

**サーバー変更は不要。** `question` は従来どおり必須。返事は `glance` と同じ `image/jpeg` で、`server.mjs` の `imageOf(r)` が `content[].image` 内の Base64 を読む。通常撮影時は無音を強制する `STACKCHAN_LOOK_WS=1` を外す。

**成果物**　`C:\Users\pikac\github\stackchan-agent\data\firmware-hold\stackchan-1.6.9.bin`（3,783,872 B、SHA-256 `2514a9eac3ed61ed8967101b4340bb561ea65505ce535d7dc0b890682309cffb`）。作業場は 1.6.9。[本体側](1.6.9/stackchan-firmware.patch) と [xiaozhi 側](1.6.9/always-listen.patch) は 1.6.8 からの追加差分。適用結果の一致、逆適用、`scan_secrets.py` を確認した。

**確認範囲**　ESP-IDF v6.1 でビルドし、版とイメージを検査。パーティション表と `sdkconfig.h` は 1.6.8 と一致。PC で撮影・圧縮を模擬し、MCP 応答を `takePhoto()` と `imageOf()` に通した。上限・再圧縮・無音撮影で元のバイト列と一致。再圧縮時も撮影 1 回、HTTP 0 回。

**実機は未確認。** 自動配信先への配置、COM3 の使用、書き込みはしていない。1.6.9 を実機で試すかが判断待ち。確認項目は音、プレビュー、写真保存、撮影前後の `internal_min` と `ws_send_failures`、接続の維持。

## 1.6.10

**内部 RAM は約 28 KB 空く見込み。** 1.6.9 の待機時は空き約 16,000 B、最小約 9,070 B、最大連続 7,680 B。引き継ぎでは 1.6.9 の写真は 2 回とも 1.2〜1.4 秒で到着。写真と 30 秒ごとの診断は維持した。

| 主な用途 | 1.6.9 の内訳と変更（B） |
|---|---|
| 静的な内部 RAM | `idf.py size-components` と同じ map で DIRAM 207,948 → 204,988。1.6.9 の上位は JPEG 28,478、Bluetooth 21,345、SPI flash 18,995、main 14,422（内部実行コード含む）。main は 11,462 に減少 |
| Opus | `opus_codec` のスタック 24,576 を同じ容量で PSRAM へ。失敗時は内部で再試行。管理領域 352 は内部のまま |
| 音声キュー | ELF でデコード 1,336、録音テスト 1,336、送信 328。計 3,000 を音声サービス生成時に一括確保。512 B 超は PSRAM 優先。上限や順序は維持 |
| マイク・AFE | 10 ms ごとの入力 960 と変換後約 640 を再利用。AFE は従来から PSRAM 優先。60 ms の PCM 1,920 ごとに受け渡し、端数が出たときのコピーと詰め直しを省いた |
| DMA・Wi-Fi | LVGL 320 × 20 × 2 ＝ 12,800、I2S 出力 5,760・入力 11,520（設定値）。Wi-Fi は固定受信 3 枚で約 4,800、動的上限は受信 6 枚・送信 32 枚。配置はすべて維持 |

キューと Opus スタックを PSRAM に置ければ、静的領域の減少 2,960 ＋ Opus 24,576 ＝ **27,536 B**。キュー分は静的差分に含む。Application は 3,720 → 728 B、測定用の静的変数は 32 B 増。ツール登録などの動的確保分は未控除。

**スタック割当量**　Opus 24,576、main 8,704、taskLVGL 7,168、audio_input 6,144、sys_evt 4,608、audio_output・audio_afe・stackchan・esp_timer・tcp_receive 各 4,096、tcpip 3,584 B。audio_afe は元から PSRAM。

**最大使用量は実機未測定。** 1.6.9 のログに記録がないため容量は縮めていない。1.6.10 で会話・撮影後、この PC から以下で取得する。`peak_used` は割当量から `uxTaskGetStackHighWaterMark` の最小残量を引いた値。`queue_psram` と `tasks.opus_codec.psram` は配置、`afe_*_delta` は AFE 生成前後のヒープ差（他処理を含む）。

```powershell
$r = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8003/tool' -ContentType 'application/json' -Body '{"name":"self.get_task_stacks","arguments":{}}'
$r.result | ConvertFrom-Json | ConvertTo-Json -Depth 5
```

**成果物**　`C:\Users\pikac\github\stackchan-agent\data\firmware-hold\stackchan-1.6.10.bin`（3,786,032 B、SHA-256 `30a5ecf77f74421100e53eb7c1f414ba9b5a88ccdac70796de47210a764c31f3`）。作業場は 1.6.10。[本体側](1.6.10/stackchan-firmware.patch)・[xiaozhi 側](1.6.10/always-listen.patch) は 1.6.9 からの追加差分。

**確認**　ESP-IDF v6.1 でビルドし、版・ハッシュ・設定とパーティション表の一致、差分の適用と逆適用、`scan_secrets.py` を確認。`server.mjs` の `newer` と本体の `Ota::IsNewVersionAvailable` は両方 1.6.10 を新しいと判定。PC の模擬試験で新旧 841,812 サンプルから得た 870 フレームと端数が一致。100 回の入力（失敗 3 回）で作業領域の確保 197 → 2 回。キュー順序、配置切替、測定用 JSON も模擬確認した。

**判断待ち**　1.6.10 を実機で試すかどうか。配信先への配置、COM3 使用、書き込みなし。実機の起動、音声の途切れ、写真、長時間の空き、OTA 時の音声停止・再開は未確認。

## 1.6.11・1.6.12

**比較用。実機での採否は未定。** `data/firmware-hold/` に保管。両版で診断は同じ。差分は各行の元の版に適用し、2 組を重ねない。作業場は 1.6.12。

| アプリ | サイズ | 追加差分と比較条件 |
|---|---:|---|
| [stackchan-1.6.11.bin](../data/firmware-hold/stackchan-1.6.11.bin) | 3,785,648 B | [1.6.9 から](1.6.11/)。Opus は内部 RAM |
| [stackchan-1.6.12.bin](../data/firmware-hold/stackchan-1.6.12.bin) | 3,787,872 B | [1.6.10 から](1.6.12/)。Opus は PSRAM 優先。キュー配置・入力処理も含むためスタック単独の比較ではない |

両版とも元の版から静的な内部 RAM は 96 B 増（ELF の `.dram0.data`＋`.dram0.bss`）。1.6.11 は 76,969 B、1.6.12 は 74,009 B。動的確保とスタックの使用量は別。

**diag**　発話中 5 秒、待機中 30 秒ごと（既存の 1 秒タイマーを使用）。短い発話も測れるよう開始時と再生完了時にも送る。通常 1 枚あたり時刻を 5 回読み、既存のロック内で集計。送信はメインタスクで行い、毎フレームのログや全タスクの走査を避けた。WebSocket は毎回全項目を送る。発話中の UART は待ち時間を抑えるため短縮表示（模擬データで本文 94〜100 B）。`rx` は受信/再生、`d` は破棄、`u` は出力不足、`dec` は遅い展開/起動後最大/発話内最大、`o` は遅い出力、`g` は受信の間隔超過、`i` は CPU 空き。

| 追加キー | 意味（枚数・回数は起動以来の累計） |
|---|---|
| `received_frames` / `played_frames` | 発話中の受信枚数（破棄を含む）／出力関数が戻った枚数。効果音を除く |
| `decode_drops` / `output_underruns` | デコード待ち満杯で破棄／再生キューが空で待ち、同じ発話の次の音が来た回数。初回・正常終了の待ちは除く。I2S の無音を直接測る値ではない |
| `slow_decodes` / `slow_outputs` / `rx_gaps` | Opus 展開 30 ms 超／出力処理 120 ms 超／同じ発話内の受信間隔 150 ms 超 |
| `max_decode_us` / `speech_max_decode_us` | 展開時間の最大値（µs）。起動以来／発話ごと |
| `idle0_pct` / `idle1_pct` | 前回からの各コアの空き。2 コア合計で 100%、各 0〜50%。初回・開始時・100 ms 未満などは `null` |
| `speech_id` / `speech_start` / `speaking` | 発話番号（待機中 0）／開始標識／再生中。終了時は同じ番号で `speaking=false` |

[集計](../speech-metrics.mjs) は同じ接続・発話の開始と終了の差を `/metrics` の `speech[].diag` に保存する。`dropped`・`underruns` は破棄・出力不足、`max_decode_us` は発話内最大、CPU 空きは区間の最低値。終了値を最長 4 秒待ち、未完了は途切れの合計から除く。

**窓の Claude が実機で比べる手順（提案）**

1. レビュー後にサーバーの変更を反映し **1.6.11 → 1.6.12** の順で試す。逆順の OTA は不可。1.6.12 は上の `self.get_task_stacks` で `tasks.opus_codec.psram` と `queue_psram` がともに `true` か確かめる。
2. 各版とも同じ場所・音量・設定（標準 60 ms、AHEAD 12）で、`C:\Users\pikac\github\stackchan-agent` から `node tools/measure-tts.mjs --n 1` で予熱し、`node tools/measure-tts.mjs --n 10` で定型文 10 回。表と `/metrics?n=10`、待機時の `internal_free` 3 回分を記録する。
3. **採用案**　両版とも 10 回すべてで `complete=true`、送信＝受信＝再生、drop・underrun・slow decode・slow out・rx gap がすべて 0、最大展開時間 30 ms 以下、再接続・送信失敗の増加なし。さらに 1.6.12 の待機時空き中央値が 20 KiB 以上改善（見込み約 27 KiB に余裕を取った目安）。欠測や通信の乱れは記録して再試験し、悪化が再現すれば保留する。

**確認済み**　ESP-IDF v6.1 でビルドし、版・チェックサム・ハッシュ、設定とパーティション表、差分の適用と逆適用、秘密のスキャンを確認。本体とサーバーはともに 1.6.12 > 1.6.11 > 1.6.10 > 1.6.9（各 16 通り）。両版で同じ模擬入力から得た 8 件の JSON が一致。PC でしきい値・待ちの除外・短い発話・末尾の遅れや欠落・集計表を模擬確認した。

**未確認**　実機の配置・CPU 負荷・音切れ・長時間の安定性。サーバー再起動、実機書き込み、COM3 使用、自動配信先への配置なし。
