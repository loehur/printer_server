# setup-tts.ps1 — siapkan mesin suara Bahasa Indonesia (Piper) di PC kasir.
#
# Jalankan sekali per PC:  powershell -ExecutionPolicy Bypass -File setup-tts.ps1
# Server juga memanggil skrip ini otomatis saat start kalau folder piper\ belum ada.
#
# Dua jalur pemasangan:
#  1) PORTABLE (utama) — unduh paket siap pakai dari server sendiri (~134 MB):
#     Python embeddable + onnxruntime + piper + model. Tidak perlu Python terpasang.
#  2) Cadangan — venv + pip install piper-tts, kalau unduhan paket gagal.
#
# Engine : piper (rhasspy/piper) MIT. Model: id_ID-news_tts-medium MIT.

param(
    [string]$ZipUrl = "https://github.com/loehur/printer_server/releases/download/tts-v1/piper-portable.zip"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$piperDir = Join-Path $root "piper"
$model = Join-Path $piperDir "id_ID-news_tts-medium.onnx"
$portablePy = Join-Path $piperDir "python.exe"

# onnxruntime butuh runtime C++ (msvcp140/vcruntime140). Di PC yang belum punya
# redistributable, impor gagal "DLL load failed". Kami bawa DLL-nya di folder
# dlls\ dan menyalinnya ke piper\ supaya tidak perlu installer VC++.
$dllWajib = @("msvcp140.dll","msvcp140_1.dll","msvcp140_2.dll","concrt140.dll","vcruntime140.dll","vcruntime140_1.dll")
$dllSumber = Join-Path $root "dlls"

function Salin-DllRuntime {
    if (-not (Test-Path $dllSumber)) { return }
    foreach ($d in $dllWajib) {
        $target = Join-Path $piperDir $d
        if (Test-Path $target) { continue }
        $sumber = Join-Path $dllSumber $d
        if (Test-Path $sumber) {
            Copy-Item $sumber $target -Force
            Write-Host "   + DLL $d" -ForegroundColor DarkGray
        }
    }
}

function Test-Impor {
    if (-not (Test-Path $portablePy)) { return $true }
    $out = & $portablePy -c "import piper_tts" 2>&1
    return ($LASTEXITCODE -eq 0)
}

function Test-Ready {
    return (Test-Path $portablePy) -and (Test-Path $model)
}

if (Test-Ready) {
    Write-Host "TTS sudah terpasang di $piperDir" -ForegroundColor Green
    exit 0
}

# ---------- Jalur 1: paket portable ----------
Write-Host "[1/2] Unduh paket TTS siap pakai ..."
$zip = Join-Path $env:TEMP "piper-portable.zip"
$unduhOk = $false
try {
    Invoke-WebRequest -Uri $ZipUrl -OutFile $zip -UseBasicParsing -TimeoutSec 900
    if ((Get-Item $zip).Length -gt 50MB) { $unduhOk = $true }
} catch {
    Write-Host "   unduhan gagal: $($_.Exception.Message)" -ForegroundColor Yellow
}

if ($unduhOk) {
    Write-Host "[2/2] Ekstrak ke $piperDir ..."
    if (-not (Test-Path $piperDir)) { New-Item -ItemType Directory -Force -Path $piperDir | Out-Null }

    # Expand-Archive berhenti di 135 dari 1283 file (batas panjang path Windows),
    # jadi pakai tar bawaan Windows yang menangani path panjang dengan benar.
    $tar = Join-Path $env:SystemRoot "System32\tar.exe"
    if (Test-Path $tar) {
        & $tar -xf $zip -C $root
    } else {
        Expand-Archive -Path $zip -DestinationPath $root -Force
    }
    Remove-Item $zip -Force -ErrorAction SilentlyContinue

    if (Test-Ready) {
        Salin-DllRuntime
        if (-not (Test-Impor)) {
            $err = (& $portablePy -c "import piper_tts" 2>&1 | Select-Object -Last 1)
            Write-Host "   impor piper_tts masih gagal: $err" -ForegroundColor Yellow
        }
        Write-Host "SELESAI (portable). Uji: buka http://localhost:3000/tts/test" -ForegroundColor Green
        exit 0
    }
    Write-Host "   paket terunduh tetapi struktur tidak sesuai, mencoba jalur cadangan." -ForegroundColor Yellow
}

# ---------- Jalur 2: venv + pip ----------
Write-Host "Jalur cadangan: venv + pip install piper-tts"
$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) {
    Write-Host "GAGAL: paket portable tidak bisa diunduh dan Python tidak terpasang." -ForegroundColor Red
    Write-Host "Periksa akses ke https://api.nalju.com lalu jalankan ulang skrip ini." -ForegroundColor Red
    exit 1
}

$venv = Join-Path $piperDir ".venv"
New-Item -ItemType Directory -Force -Path $piperDir | Out-Null
if (-not (Test-Path (Join-Path $venv "Scripts\python.exe"))) {
    python -m venv $venv
}
& (Join-Path $venv "Scripts\python.exe") -m pip install --quiet --disable-pip-version-check piper-tts

Write-Host "Unduh model suara ..."
if (-not (Test-Path $model)) {
    Invoke-WebRequest -Uri "https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx" -OutFile $model -UseBasicParsing
}
$modelJson = "$model.json"
if (-not (Test-Path $modelJson)) {
    Invoke-WebRequest -Uri "https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx.json" -OutFile $modelJson -UseBasicParsing
}

if ((Test-Path $model) -and (Test-Path (Join-Path $venv "Scripts\piper.exe"))) {
    Write-Host "SELESAI (venv)." -ForegroundColor Green
    exit 0
}

Write-Host "GAGAL memasang TTS." -ForegroundColor Red
exit 1
