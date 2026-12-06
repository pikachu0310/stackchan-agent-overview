# スタックちゃんの会話サーバーを動かし続ける（ログオン時のタスク StackChanAgent から起動）。落ちたら起動し直す。
# ログは data/stackchan.log（会話）と data/server.out.log・server.err.log（Node の出力）。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$mutex = [Threading.Mutex]::new($false, 'Local\StackChanAgent')
if (-not $mutex.WaitOne(0)) { return }
Set-Location $PSScriptRoot
$env:Path = "$env:LOCALAPPDATA\Microsoft\WinGet\Links;C:\Program Files\Git\usr\bin;C:\Program Files\Git\cmd;$env:USERPROFILE\.local\bin;$env:Path"
Remove-Item Env:CLAUDECODE -ErrorAction Ignore
New-Item -ItemType Directory -Force data | Out-Null
$p = $null
while ($true) {
  if (-not $p -or $p.HasExited) {
    foreach ($f in 'data\server.out', 'data\server.err') { if (Test-Path "$f.log") { Move-Item "$f.log" "$f.prev.log" -Force } }  # 前回の分を1つ残す
    $p = Start-Process node -ArgumentList 'server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput 'data\server.out.log' -RedirectStandardError 'data\server.err.log'
  }
  Start-Sleep -Seconds 10
}
