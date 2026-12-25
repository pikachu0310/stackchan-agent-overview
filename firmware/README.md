# 本体のファームウェアを書き換える

M5Stack StackChan K151 の公式ファームウェア v1.6.2 に、この repo の変更を当てて書き込みます。

## 何が変わるか

- 接続先が、XiaoZhi のクラウドから自分の PC（`stackchan-agent.local`）になる
- 電源を入れると AI Agent で始まり、ずっと聞く（公式は、通話を閉じると「Hi, StackChan」かタップまで聞かない）
- シャッター音も画面表示もなしで 1 枚撮れる（顔を探すため）
- 話している間の声の途切れを減らし、首をゆっくり動かす

## 手順

[ESP-IDF v6.1](https://docs.espressif.com/projects/esp-idf/en/v6.1/esp32s3/index.html) の PowerShell で行います。`$agent` は、この repo を置いた場所に直してください。

1. 公式のソースを、土台の版で取る

   ```powershell
   $agent = "$HOME\stackchan-agent"
   $env:GIT_CONFIG_COUNT = '1'; $env:GIT_CONFIG_KEY_0 = 'core.autocrlf'; $env:GIT_CONFIG_VALUE_0 = 'false'
   git clone https://github.com/m5stack/StackChan.git
   cd StackChan
   git checkout 28b9f0c
   cd firmware
   python fetch_repos.py
   cd ..
   ```

2. 変更を、版の順に当てる

   ```powershell
   foreach ($p in 'stackchan-firmware.patch', '1.6.8\stackchan-firmware.patch', '1.6.9\stackchan-firmware.patch', '1.6.11\stackchan-firmware.patch', '1.6.13\stackchan-firmware.patch') { git apply --directory=firmware "$agent\firmware\$p" }
   foreach ($p in 'always-listen.patch', '1.6.8\always-listen.patch', '1.6.9\always-listen.patch', '1.6.11\always-listen.patch') { git -C firmware\xiaozhi-esp32 apply "$agent\firmware\$p" }
   ```

3. 接続先を自分の PC にする。`firmware\sdkconfig.defaults.local` を作り、次の 1 行を書く

   ```
   CONFIG_OTA_URL="http://stackchan-agent.local:8003/xiaozhi/ota/"
   ```

4. ビルドして、USB で書き込む（`COM3` は自分のポートに直す）

   ```powershell
   cd firmware
   idf.py build
   idf.py -p COM3 flash
   ```

改行の変換（`core.autocrlf`）を切るのは、Windows の既定のままだと変更が当たらなくなることがあるためです。

2 の順番は、公式のソース（StackChan 28b9f0c、xiaozhi-esp32 v2.5.2）に最後まで当たることを確かめてあります。

サーバーが自分で `stackchan-agent.local` に答えるので、PC の IP が変わっても本体はたどり着きます。

## 版ごとの変更

1.6.8 からは、ひとつ前の版への追加分です。

| 版 | 元の版 | 変更 |
|---|---|---|
| 1.6.7（このフォルダー直下） | 公式 1.6.2 | ずっと聞く、AI Agent で始まる、黙って撮る、目を先に動かす、話している間は本体の名前の聞き分けを止める（声の途切れが直った） |
| 1.6.8 | 1.6.7 | 送りが途中で失敗した接続には、それ以上送らない。30 秒ごとの診断 |
| 1.6.9 | 1.6.8 | 写真を、つないだままの WebSocket で返す |
| 1.6.11 | 1.6.9 | 声の途切れを数える診断 |
| 1.6.13 | 1.6.11 | 待機の首振りと、なでられたときの首の動きをゆっくり・小さくする。作者の本体に入っている版（12/15 時点） |
| 1.6.14 | 1.6.13 | 会話していない間は首を止める。**12/15 の時点で、実機では確かめていない** |

1.6.10 と 1.6.12 は使いません。内部 RAM を空ける試みでしたが、1.6.12 で音の展開が遅くなり、1.6.11 に戻しました。くわしくは [DIAG-1.6.8.md](DIAG-1.6.8.md)。

## Wi-Fi 越しに更新する

2 回目からは、ケーブルなしで更新できます。

1. `firmware/CMakeLists.txt` の `PROJECT_VER` を今より上げてビルドする（本体は、今より新しい版だけを受け取る）
2. `build/stack-chan.bin` を、サーバーの `data/firmware/stackchan-<版>.bin` に置く（例 `stackchan-1.6.15.bin`）
3. 本体を再起動する。起動時の問い合わせに新しい版を返し、本体が取りに来て書き換える（3.7MB で約 15 秒）

再起動せずに更新するときは、PC から次を送ります。

```bash
curl -X POST http://127.0.0.1:8003/tool -H "Content-Type: application/json" -d '{"name":"self.upgrade_firmware","arguments":{"url":"http://<PC の IP>:8003/firmware/stackchan-<版>.bin"}}'
```

書き換えたあと本体が 20 秒動けなければ、前の版に戻ります。うまくいかないときは USB で書き込みます。

## 気をつけること

- `sdkconfig` の Wi-Fi のバッファの数は変えない。PSRAM に置く設定にしたら、サーバーを探す前で起動が止まった。
- 本体の SETUP → Account →「Unbind & Reset」は押さない。設定が消える。
- ケーブルなしだと、30 分さわらなければ電源が切れる（公式は 10 分）。Setup の電源の設定で変えられる。
