@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "PY=%~dp0piper\python.exe"
if not exist "%PY%" (
    echo [X] piper\python.exe tidak ditemukan.
    echo     Jalankan START.bat sekali supaya paket TTS terpasang dulu.
    pause
    exit /b 1
)

echo ============================================================
echo  Uji mesin suara TTS
echo  Mencari nilai OPENBLAS_CORETYPE yang cocok untuk CPU PC ini.
echo  (numpy gagal start di sebagian PC karena salah mendeteksi CPU)
echo ============================================================
echo.

set "SUKSES="
set "OPENBLAS_CORETYPE="
for %%C in (NEHALEM HASWELL SANDYBRIDGE PRESCOTT ATOM ZEN) do (
    if not defined SUKSES (
        echo --- %%C ---
        set "OPENBLAS_CORETYPE=%%C"
        "%PY%" -c "import piper_tts; print('   OK: piper_tts siap')" 2>&1
        if not errorlevel 1 (
            set "SUKSES=%%C"
            >"%~dp0piper\coretype.txt" echo %%C
        )
    )
)

echo.
echo ------------------------------------------------------------
if defined SUKSES (
    echo [OK] Bekerja dengan OPENBLAS_CORETYPE=!SUKSES!
    echo      Nilai itu sudah disimpan di piper\coretype.txt
    echo      Sekarang jalankan START.bat seperti biasa.
) else (
    echo [X] Semua percobaan gagal. Mesin suara tidak bisa dipakai di PC ini.
    echo     Jalankan START.bat sekali lagi lalu kirim piper-diagnosa.txt
    echo     yang ada di folder ini.
)
echo ------------------------------------------------------------
pause
