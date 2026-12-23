#requires -Version 7
# ビルドしたexeを起動して、画面が描けることだけを確かめる(CIのsmokeジョブ。
# .github/workflows/build-windows.yml)。PowerShell 7で動かすので、BOMは要らない。
#
# 合格は、ログに画面の「画面を表示した」が出て(src/renderer/src/App.tsx)、[error]の行が無いこと。
# [error]には、画面の例外・CSPで止めた読み込み・Rustのpanicが入る。
# 画面の画像は人が見るために残すだけで、合否には使わない。
param(
  [Parameter(Mandatory)] [string]$Exe,
  # 設定とログのフォルダ名。開発版は別(src-tauri/src/main.rsのDATA_DIR_NAME)
  [Parameter(Mandatory)] [string]$DataName,
  [Parameter(Mandatory)] [string]$OutDir,
  [int]$TimeoutSeconds = 60,
  # 画面が出てから、遅れて起きるエラー(起動の5秒後の更新の確認など)を待つ時間
  [int]$SettleSeconds = 10
)
$ErrorActionPreference = 'Stop'

$log = Join-Path $env:APPDATA $DataName 'log.txt'
New-Item -ItemType Directory -Force $OutDir | Out-Null

# 前からある行は数に入れない
$skip = (Test-Path $log) ? @(Get-Content $log).Count : 0
function Get-NewLines {
  if (Test-Path $log) { Get-Content $log -Encoding utf8 | Select-Object -Skip $skip }
}

function Save-Screenshot([string]$Path) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()
  } catch {
    Write-Warning "画面の画像を撮れなかった: $_"
  }
}

$failures = @()
$process = Start-Process -FilePath $Exe -PassThru
try {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $shown = $false
  while (-not $shown -and -not $process.HasExited -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $shown = [bool](Get-NewLines | Select-String -SimpleMatch '[info] renderer: 画面を表示した')
  }
  if ($shown) { Start-Sleep -Seconds $SettleSeconds }

  if ($process.HasExited) { $failures += "アプリが終了した(終了コード $($process.ExitCode))" }
  if (-not $shown) { $failures += "$TimeoutSeconds 秒以内に「画面を表示した」がログに出なかった" }
  Save-Screenshot (Join-Path (Resolve-Path $OutDir) 'screen.png')
} finally {
  # 閉じてもトレイに残るアプリなので、自分が起動したプロセスを、WebView2の子プロセスごと終わらせる
  if (-not $process.HasExited) {
    $process.Kill($true)
    $process.WaitForExit(10000) | Out-Null
  }
}

$lines = @(Get-NewLines)
'--- log.txt ---'
$lines
if (Test-Path $log) { Copy-Item $log (Join-Path $OutDir 'log.txt') }

$errors = @($lines | Select-String -SimpleMatch '[error]')
if ($errors.Count -gt 0) { $failures += "ログに[error]が $($errors.Count) 行ある" }

if ($failures.Count -gt 0) {
  $failures | ForEach-Object { "::error::起動の検査: $_" }
  exit 1
}
'起動の検査: 画面が出た'
