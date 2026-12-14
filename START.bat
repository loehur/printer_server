@echo off
REM tampilkan teks UTF-8 dengan benar di jendela cmd
chcp 65001 >nul
cd /d "%~dp0"
set "LOG=%~dp0start-log.txt"

if "%~1"=="--after-pull" goto :main

REM ============================================================
REM Jangan jalankan file ini langsung setelah `git pull`: cmd membaca
REM batch baris demi baris dari disk, jadi kalau pull menimpa START.bat
REM saat sedang jalan, cmd kehilangan posisi dan jendela tertutup
REM tanpa pesan. Karena itu kita jalankan SALINAN yang tidak berubah.
REM ============================================================
echo ==== %DATE% %TIME% mulai ====>>"%LOG%"
echo Pulling latest updates from Git...
REM Pakai Git for Windows bila ada. Kalau PATH berisi git lain (mis. bawaan
REM aplikasi lain yang tidak bisa menulis ke .git), pull gagal "Access is denied".
set "GITBIN=git"
if exist "%ProgramFiles%\Git\cmd\git.exe" set "GITBIN=%ProgramFiles%\Git\cmd\git.exe"
"%GITBIN%" pull >>"%LOG%" 2>&1
set "RUNNER=%~dp0_start-run.bat"
del "%RUNNER%" >nul 2>&1
copy /Y "%~f0" "%RUNNER%" >nul 2>&1
if exist "%RUNNER%" (
    call "%RUNNER%" --after-pull
    del "%RUNNER%" >nul 2>&1
) else (
    call "%~f0" --after-pull
)
exit /b

:main
REM Cek dan buat config.local.js jika tidak ada
if not exist "config.local.js" (
    echo config.local.js tidak ditemukan, membuat dari template...
    copy "config.local.example.js" "config.local.js"
    echo.
    echo ========================================
    echo config.local.js telah dibuat!
    echo Silakan edit file tersebut untuk mengubah
    echo pengaturan COM port sesuai kebutuhan.
    echo ========================================
    echo.
)

REM ============================================================
REM Pasang dependency npm HANYA kalau perlu:
REM  - node_modules belum ada, atau
REM  - package-lock.json berubah sejak instalasi terakhir
REM Jadi cabang tidak diam-diam memakai dependency lama,
REM tapi juga tidak npm install setiap kali start.
REM ============================================================
set "LOCK_NOW="
for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "(Get-FileHash -LiteralPath 'package-lock.json' -Algorithm SHA256).Hash"`) do set "LOCK_NOW=%%H"
set "LOCK_OLD="
if exist ".npm-lock-hash" set /p LOCK_OLD=<".npm-lock-hash"

if not exist "node_modules" goto :npm_install
REM Sejak node_modules berhenti di-track git, foldernya bisa ada tetapi isinya
REM terhapus saat pull. Cek beberapa paket inti supaya tidak start dengan dependency bolong.
if not exist "node_modules\express\package.json" goto :npm_install
if not exist "node_modules\serialport\package.json" goto :npm_install
if not exist "node_modules\qrcode\package.json" goto :npm_install
if not exist "node_modules\cors\package.json" goto :npm_install
if /I "%LOCK_NOW%"=="%LOCK_OLD%" goto :npm_skip

:npm_install
echo Memasang dependency npm (package-lock berubah atau node_modules belum ada)...
call npm install --omit=dev
if errorlevel 1 echo [PERINGATAN] npm install gagal, server tetap dicoba dijalankan.
>".npm-lock-hash" echo %LOCK_NOW%
goto :start

:npm_skip
echo Dependency npm sudah sesuai, tidak perlu install.

:start
echo.
echo ==== %DATE% %TIME% npm start ====>>"%LOG%"
echo Starting Print Server... (log lengkap: start-log.txt)
echo.
REM Output tetap terlihat di layar DAN disimpan ke start-log.txt (UTF-8, bisa dibaca Notepad)
npm start 2>&1 | powershell -NoProfile -Command "$input | ForEach-Object { $_ | Out-File -FilePath '%LOG%' -Encoding utf8 -Append; $_ }"

echo.
echo ========================================
echo Server berhenti dengan kode %ERRORLEVEL%.
echo Log: %LOG%
echo Kirimkan start-log.txt bila server tidak mau jalan.
echo ========================================
pause
