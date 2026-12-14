@echo off
REM ============================================================
REM  PASANG-TTS.bat - pasang / perbaiki mesin suara (TTS).
REM  Bisa dijalankan kapan saja, termasuk saat server sedang jalan:
REM  pencetakan tidak terganggu dan jendela server tidak perlu ditutup.
REM  Log lengkap: tts-setup-log.txt di folder ini.
REM ============================================================
chcp 65001 >nul
cd /d "%~dp0"
setlocal EnableExtensions EnableDelayedExpansion
set "LOG=%~dp0tts-setup-log.txt"

echo ==== %DATE% %TIME% pasang tts ====>>"%LOG%"
echo ============================================================
echo  Pasang mesin suara notifikasi (TTS)
echo  Cetak tetap jalan. Proses ini boleh ditinggal.
echo ============================================================
echo.

if not exist "setup-tts.ps1" (
    echo [X] setup-tts.ps1 tidak ditemukan di folder ini.
    echo     Jalankan printer-server-install.bat lebih dulu.
    pause
    exit /b 1
)

echo Menjalankan pemasangan... (unduh ~134 MB bila paket belum ada)
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-tts.ps1" 2>&1 | powershell -NoProfile -Command "$input | ForEach-Object { $_ | Out-File -FilePath '%LOG%' -Encoding utf8 -Append; $_ }"

echo.
echo ------------------------------------------------------------
echo Memeriksa hasil...

REM Kalau sebelumnya sempat perlu OPENBLAS_CORETYPE tertentu, pakai nilainya.
set "CT="
if exist "%~dp0piper\coretype.txt" set /p CT=<"%~dp0piper\coretype.txt"
if defined CT set "OPENBLAS_CORETYPE=%CT%"

if not exist "%~dp0piper\python.exe" (
    echo [X] Folder piper belum ada. Pemasangan tidak selesai.
    echo     Periksa koneksi internet, lalu jalankan file ini lagi.
    goto :selesai
)

"%~dp0piper\python.exe" -c "import piper_tts; print('   OK: mesin suara siap dipakai')" 2>&1
if errorlevel 1 (
    echo.
    echo [!] Mesin suara belum bisa dipakai di PC ini.
    echo     Langkah berikutnya:
    echo       1. jalankan DIAGNOSA.bat
    echo       2. kalau tetap gagal, kirim piper-diagnosa.txt
    goto :selesai
)

echo.
echo [OK] Selesai. Uji suara dengan membuka:
echo      http://localhost:3000/tts/test

:selesai
echo ------------------------------------------------------------
echo Log: %LOG%
pause
