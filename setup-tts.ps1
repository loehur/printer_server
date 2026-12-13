# setup-tts.ps1 — siapkan mesin suara Bahasa Indonesia (Piper) di PC ini.
#
# Jalankan sekali per PC kasir:  powershell -ExecutionPolicy Bypass -File setup-tts.ps1
# Hasilnya: folder piper\ berisi model suara + venv Python (tidak di-commit ke git).
#
# Engine : piper (rhasspy/piper) via paket pip "piper-tts" — MIT, offline, CPU.
# Suara  : id_ID-news_tts-medium (61 MB, 22.05 kHz) — MIT.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$piperDir = Join-Path $root "piper"
$model = Join-Path $piperDir "id_ID-news_tts-medium.onnx"
$modelJson = "$model.json"
$venv = Join-Path $piperDir ".venv"

New-Item -ItemType Directory -Force -Path $piperDir | Out-Null

Write-Host "[1/4] Unduh model suara id_ID-news_tts-medium ..."
if (-not (Test-Path $model)) {
    Invoke-WebRequest -Uri "https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx" -OutFile $model -UseBasicParsing
}
if (-not (Test-Path $modelJson)) {
    Invoke-WebRequest -Uri "https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx.json" -OutFile $modelJson -UseBasicParsing
}

Write-Host "[2/4] Buat virtualenv Python ..."
if (-not (Test-Path (Join-Path $venv "Scripts\python.exe"))) {
    python -m venv $venv
}

Write-Host "[3/4] Pasang piper-tts ..."
& (Join-Path $venv "Scripts\python.exe") -m pip install --quiet --disable-pip-version-check piper-tts

Write-Host "[4/4] Tes sintesis ..."
$piperExe = Join-Path $venv "Scripts\piper.exe"
$tmpWav = Join-Path $env:TEMP "tts-setup-test.wav"
"Tes suara printer server berhasil." | & $piperExe -m $model -f $tmpWav
if ((Test-Path $tmpWav) -and ((Get-Item $tmpWav).Length -gt 1000)) {
    (New-Object Media.SoundPlayer $tmpWav).PlaySync()
    Remove-Item $tmpWav -Force
    Write-Host "SELESAI: TTS siap dipakai. Jalankan server lalu buka http://localhost:3000/tts/test" -ForegroundColor Green
} else {
    Write-Host "GAGAL: file WAV tidak terbentuk. Cek pesan error di atas." -ForegroundColor Red
    exit 1
}
