@echo off
cd /d "%~dp0"

if "%~1"=="--after-pull" goto :main

echo Pulling latest updates from Git...
git pull
echo.
REM Jalankan ulang dari disk supaya START.bat versi baru (setelah pull) ikut terpakai
call "%~f0" --after-pull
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
echo Starting Print Server...
npm start
pause
