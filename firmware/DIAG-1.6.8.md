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
- 作業場と `$agent\firmware` 直下の 2 本の patch は **1.6.7**。旧 always-listen.patch の空行のずれも解消した。元のソースへの適用結果と作業場の一致、逆適用の可否を確認した。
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
- **未確認**は実機での 1.6.8 の起動、30 秒周期、長時間の再発率、USB 復旧。次の実機確認では、サーバーのフレームエラー時刻と直前直後の `ws_send_failures`、`ws_reconnects`、USB の `EspTcp` と `ws_tx` を照合する。送信失敗が増えずに再発した場合、今回の経路だけでは説明できない。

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
