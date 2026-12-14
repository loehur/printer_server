# setup-tts.ps1 - siapkan mesin suara Bahasa Indonesia (Piper) di PC kasir.
#
# Jalankan sekali per PC:  powershell -ExecutionPolicy Bypass -File setup-tts.ps1
# Server juga memanggil skrip ini otomatis saat start kalau folder piper\ belum ada.
#
# Dua jalur pemasangan:
#  1) PORTABLE (utama) - unduh paket siap pakai dari server sendiri (~134 MB):
#     Python embeddable + onnxruntime + piper + model. Tidak perlu Python terpasang.
#  2) Cadangan - venv + pip install piper-tts, kalau unduhan paket gagal.
#
# Engine : piper (rhasspy/piper) MIT. Model: id_ID-news_tts-medium MIT.

param(
    [string]$ZipUrl = "https://github.com/loehur/printer_server/releases/download/tts-v1/piper-portable.zip",
    [switch]$Ulangi,  # dipakai internal: unduh ulang sekali kalau hasil ekstrak tidak utuh
    [switch]$NumpyLama  # khusus: pasang numpy 2.3.5 saja (CPU lama tanpa SSE4.2), lalu keluar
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

# Jalankan python lewat cmd /c: kalau dipanggil langsung, PowerShell 5.1 mengubah
# tulisan python ke stderr menjadi NativeCommandError dan skrip berhenti di tengah
# jalan (itu sebab "setup keluar dengan kode 1" padahal paket sudah terunduh).
function Jalankan-Py([string]$kode) {
    $baris = '"' + $portablePy + '" -c "' + $kode + '" 2>&1'
    $teks = (& cmd /c $baris | Out-String).Trim()
    return @{ kode = $LASTEXITCODE; teks = $teks }
}

function Test-Impor {
    if (-not (Test-Path $portablePy)) { return $true }
    return ((Jalankan-Py "import piper_tts").kode -eq 0)
}

# Sebagian PC memuat DLL dari folder modul (_core) lebih dulu daripada folder python.
# Salin juga ke sana supaya onnxruntime/numpy menemukan runtime yang benar.
function Salin-DllKeNumpy {
    if (-not (Test-Path $dllSumber)) { return }
    $kandidat = @(
        (Join-Path $piperDir "Lib\site-packages\numpy\_core"),
        (Join-Path $piperDir "Lib\site-packages\numpy\core"),
        (Join-Path $piperDir "Lib\site-packages\onnxruntime\capi")
    )
    foreach ($folder in $kandidat) {
        if (-not (Test-Path $folder)) { continue }
        foreach ($d in $dllWajib) {
            $target = Join-Path $folder $d
            $sumber = Join-Path $dllSumber $d
            if ((Test-Path $sumber) -and -not (Test-Path $target)) {
                Copy-Item $sumber $target -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

function Jenis-Pe([string]$berkas) {
    # 0x8664 = 64-bit, 0x014c = 32-bit. Salah arsitektur = "DLL init failed".
    try {
        $fs = [System.IO.File]::OpenRead($berkas)
        $buf = New-Object byte[] 4096
        [void]$fs.Read($buf, 0, 4096)
        $fs.Close()
        $pe = [BitConverter]::ToInt32($buf, 0x3C)
        $machine = [BitConverter]::ToUInt16($buf, $pe + 4)
        if ($machine -eq 0x8664) { return "x64" }
        if ($machine -eq 0x014c) { return "x86" }
        return ("0x" + $machine.ToString("X4"))
    } catch { return "?" }
}

function Tulis-Diagnosa([string]$pesan, [string]$traceback) {
    $berkas = Join-Path $root "piper-diagnosa.txt"
    $baris = @()
    $baris += "Waktu        : " + (Get-Date).ToString("s")
    $baris += "Windows      : " + [System.Environment]::OSVersion.VersionString + " (build " + [System.Environment]::OSVersion.Version.Build + ")"
    $baris += "64-bit OS    : " + [System.Environment]::Is64BitOperatingSystem
    try {
        $cpu = Get-CimInstance Win32_Processor -ErrorAction Stop | Select-Object -First 1
        $baris += "CPU          : " + $cpu.Name
    } catch { $baris += "CPU          : tidak terbaca" }
    $baris += "Folder       : " + $piperDir
    $baris += "Python       : " + $portablePy
    $baris += "Python versi : " + ((& cmd /c ('"' + $portablePy + '" -V 2>&1') | Out-String).Trim())
    $baris += ""
    $baris += "-- DLL di folder piper (nama, versi, arsitektur) --"
    foreach ($d in (Get-ChildItem -Path $piperDir -Filter "*.dll" -ErrorAction SilentlyContinue)) {
        $baris += ("   {0,-20} {1,-16} {2}" -f $d.Name, $d.VersionInfo.FileVersion, (Jenis-Pe $d.FullName))
    }
    $baris += ""
    $baris += "-- site-packages --"
    $sp = Join-Path $piperDir "Lib\site-packages"
    if (Test-Path $sp) { $baris += "   " + ((Get-ChildItem $sp -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name) -join ", ") }
    $numpyCore = Join-Path $sp "numpy\_core"
    if (Test-Path $numpyCore) {
        $baris += "-- berkas numpy/_core (*.pyd) --"
        foreach ($f in (Get-ChildItem $numpyCore -Filter "*multiarray*" -ErrorAction SilentlyContinue)) {
            $baris += ("   {0} ({1} byte, {2})" -f $f.Name, $f.Length, (Jenis-Pe $f.FullName))
        }
    }
    $baris += ""
    $baris += "-- pesan --"
    $baris += ($pesan -split "`r?`n")
    if ($traceback) {
        $baris += ""
        $baris += "-- traceback lengkap --"
        $baris += ($traceback -split "`r?`n")
    }
    $baris += ""
    $baris += "-- uji tambahan --"
    $ujiNumpy = Jalankan-Py "import numpy; print('numpy', numpy.__version__)"
    $baris += "   import numpy      : kode " + $ujiNumpy.kode + " | " + ($ujiNumpy.teks -split "`r?`n" | Select-Object -Last 1)
    $ujiOrt = Jalankan-Py "import onnxruntime; print('ort', onnxruntime.__version__)"
    $baris += "   import onnxruntime: kode " + $ujiOrt.kode + " | " + ($ujiOrt.teks -split "`r?`n" | Select-Object -Last 1)

    # Antivirus bawaan (Defender) yang meminta restart bisa berarti Memory Integrity /
    # Core Isolation ikut aktif, atau berkas piper dikarantina. Dua-duanya bisa
    # membuat DLL numpy gagal diinisialisasi.
    $baris += ""
    $baris += "-- antivirus & keamanan Windows --"
    try {
        $fav = Get-MpComputerStatus -ErrorAction Stop
        $baris += "   Defender      : antivirus=" + $fav.AntivirusEnabled + " realtime=" + $fav.RealTimeProtectionEnabled + " tamper=" + $fav.IsTamperProtected + " platform=" + $fav.AMProductVersion + " engine=" + $fav.AMEngineVersion
        $baris += "   Signature     : " + $fav.AntivirusSignatureLastUpdated
    } catch { $baris += "   Defender      : tidak bisa dibaca (" + $_.Exception.Message + ")" }
    try {
        $pref = Get-MpPreference -ErrorAction Stop
        $kec = @($pref.ExclusionPath) + @($pref.ExclusionProcess)
        $baris += "   Pengecualian  : " + (($kec | Where-Object { $_ }) -join " | ")
    } catch { }
    try {
        $dg = Get-CimInstance -Namespace root\Microsoft\Windows\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction Stop
        $baris += "   VBS           : status=" + $dg.VirtualizationBasedSecurityStatus + " layanan=" + (@($dg.SecurityServicesRunning) -join ",") + " (2 = HVCI/Memory Integrity)"
        $baris += "   CodeIntegrity : " + $dg.CodeIntegrityPolicyEnforcementStatus
    } catch { $baris += "   DeviceGuard   : tidak bisa dibaca (" + $_.Exception.Message + ")" }
    try {
        $t = @(Get-MpThreatDetection -ErrorAction Stop | Sort-Object InitialDetectionTime -Descending | Select-Object -First 5)
        if ($t.Count -gt 0) {
            foreach ($x in $t) { $baris += "   Deteksi       : " + $x.InitialDetectionTime + " | " + (@($x.Resources) -join "; ") }
        } else { $baris += "   Deteksi       : tidak ada" }
    } catch { $baris += "   Deteksi       : tidak bisa dibaca (" + $_.Exception.Message + ")" }
    $rebootCBS = Test-Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending"
    $rebootWU = Test-Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired"
    $baris += "   Menunggu restart: CBS=" + $rebootCBS + " WindowsUpdate=" + $rebootWU
    $baris | Set-Content -Path $berkas -Encoding UTF8
    return $berkas
}

function Test-Ready {
    return (Test-Path $portablePy) -and (Test-Path $model)
}

# Ekstraksi bisa terpotong (unduhan setengah, antivirus, disk penuh). Ciri paling
# jelas: _multiarray_umath jauh lebih kecil dari aslinya (~3,8 MB).
# Antivirus kadang masih memindai berkas saat tar selesai, sehingga ukuran terbaca
# kecil sesaat. Tunggu sebentar sebelum menyimpulkan paket rusak (jangan langsung
# unduh ulang 134 MB karena salah baca).
function Tunggu-PaketUtuh {
    for ($i = 0; $i -lt 15; $i++) {
        if (Test-PaketUtuh) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Test-PaketUtuh {
    $sp = Join-Path $piperDir "Lib\site-packages"
    if (-not (Test-Path $sp)) { return $false }
    $pyd = Get-ChildItem (Join-Path $sp "numpy\_core") -Filter "*multiarray*.pyd" -ErrorAction SilentlyContinue |
        Sort-Object Length -Descending | Select-Object -First 1
    if (-not $pyd) { return $false }
    # Cukup pastikan berkasnya ada dan tidak kosong. Memaksa ukuran tertentu membuat
    # PC dengan antivirus lambat dianggap "terpotong" lalu mengunduh 134 MB berulang.
    return ($pyd.Length -gt 0)
}

# NumPy 2.4+ menaikkan baseline CPU ke x86-64-v2 (SSE4.2, SSSE3, SSE4.1, POPCNT).
# Di PC kasir kelas lama (Core 2, Pentium Dual, Athlon/Phenom awal) wheel numpy 2.5
# gagal dimuat walau berkas utuh: "DLL initialization routine failed" (kode 1114).
# OPENBLAS_CORETYPE tidak menolong karena bukan soal deteksi CPU, melainkan instruksi
# yang memang tidak ada. Solusinya: pakai numpy 2.3.5 (wheel cp314 sama, baseline
# x86-64 biasa).
function Pasang-NumpyLama {
    $url = "https://files.pythonhosted.org/packages/a3/2e/235b4d96619931192c91660805e5e49242389742a7a82c27665021db690c/numpy-2.3.5-cp314-cp314-win_amd64.whl"
    $tmp = Join-Path $env:TEMP ("numpy-lama-" + (Get-Date).ToString("HHmmss"))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    $whl = Join-Path $tmp "numpy-2.3.5.whl"
    $x = Join-Path $tmp "x"
    try {
        Write-Host "   mengunduh numpy 2.3.5 (~13 MB) ..." -ForegroundColor DarkGray
        Invoke-WebRequest -Uri $url -OutFile $whl -UseBasicParsing -TimeoutSec 300
        if ((Get-Item $whl).Length -lt 10MB) { throw "berkas unduhan tidak utuh" }
        New-Item -ItemType Directory -Force -Path $x | Out-Null
        $tar = Join-Path $env:SystemRoot "System32\tar.exe"
        if (Test-Path $tar) { & $tar -xf $whl -C $x } else { Expand-Archive -Path $whl -DestinationPath $x -Force }
        $asal = Join-Path $x "numpy"
        if (-not (Test-Path $asal)) { throw "isi wheel tidak sesuai" }
        $sp = Join-Path $piperDir "Lib\site-packages"
        foreach ($nama in @("numpy", "numpy.libs")) {
            $tujuan = Join-Path $sp $nama
            if (Test-Path $tujuan) { Remove-Item $tujuan -Recurse -Force -ErrorAction SilentlyContinue }
            $sumber = Join-Path $x $nama
            if (Test-Path $sumber) { Copy-Item $sumber $tujuan -Recurse -Force }
        }
        # dist-info versi baru (yang lama dibuang supaya tidak dobel catatan versi)
        Get-ChildItem $sp -Filter "numpy-*.dist-info" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Copy-Item (Join-Path $x "numpy-2.3.5.dist-info") (Join-Path $sp "numpy-2.3.5.dist-info") -Recurse -Force
        Salin-DllKeNumpy
        $coba = Jalankan-Py "import piper_tts; import numpy; print('numpy', numpy.__version__)"
        return ($coba.kode -eq 0)
    } catch {
        Write-Host "   numpy lama gagal dipasang: $($_.Exception.Message)" -ForegroundColor Yellow
        return $false
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# Perbaiki mesin suara yang komponennya ada tetapi gagal diimpor.
# Urutan: salin DLL runtime -> pakai runtime Windows -> coba OPENBLAS_CORETYPE.
# Mengembalikan $true bila akhirnya bisa diimpor.
function Perbaiki-Tts {
    $impor = Jalankan-Py "import piper_tts"
    if ($impor.kode -eq 0) { return $true }

    Write-Host "   impor gagal, menyalin DLL runtime ke piper\ dan folder numpy/onnxruntime ..." -ForegroundColor Yellow
    Salin-DllRuntime
    Salin-DllKeNumpy
    $impor = Jalankan-Py "import piper_tts"
    if ($impor.kode -eq 0) { return $true }

    if (Test-Path $dllSumber) {
        Write-Host "   mencoba memakai runtime C++ bawaan Windows ..." -ForegroundColor Yellow
        $singkir = Join-Path $piperDir ("_dll_bawaan_" + (Get-Date).ToString("HHmmss"))
        New-Item -ItemType Directory -Force -Path $singkir | Out-Null
        foreach ($d in $dllWajib) {
            $p = Join-Path $piperDir $d
            if (Test-Path $p) { Move-Item $p (Join-Path $singkir $d) -Force -ErrorAction SilentlyContinue }
        }
        $impor = Jalankan-Py "import piper_tts"
        if ($impor.kode -eq 0) { return $true }
        foreach ($d in $dllWajib) {
            $p = Join-Path $singkir $d
            if (Test-Path $p) { Move-Item $p (Join-Path $piperDir $d) -Force -ErrorAction SilentlyContinue }
        }
        Write-Host "   (DLL bawaan dikembalikan)" -ForegroundColor DarkGray
    }

    # Sebagian PC/VM salah ditebak OpenBLAS saat mendeteksi CPU -> numpy gagal
    # inisialisasi ("DLL initialization routine failed" / kode 1114).
    foreach ($ct in @("NEHALEM", "HASWELL", "SANDYBRIDGE", "PRESCOTT", "ATOM", "ZEN")) {
        $env:OPENBLAS_CORETYPE = $ct
        Write-Host "   coba OPENBLAS_CORETYPE=$ct ..." -ForegroundColor DarkGray
        $coba = Jalankan-Py "import piper_tts"
        if ($coba.kode -eq 0) {
            Set-Content -Path (Join-Path $piperDir "coretype.txt") -Value $ct -Encoding ASCII
            Write-Host "   berhasil dengan OPENBLAS_CORETYPE=$ct (disimpan di piper\coretype.txt)" -ForegroundColor Green
            $env:OPENBLAS_CORETYPE = $null
            return $true
        }
    }
    $env:OPENBLAS_CORETYPE = $null

    # Bukan soal coretype: kemungkinan CPU lama tanpa SSE4.2. Pakai numpy 2.3.5.
    Write-Host "   mencoba numpy 2.3.5 (untuk CPU tanpa SSE4.2) ..." -ForegroundColor Yellow
    if (Pasang-NumpyLama) {
        Write-Host "   berhasil dengan numpy 2.3.5" -ForegroundColor Green
        return $true
    }

    $script:imporTerakhir = $impor
    return $false
}

if ($NumpyLama) {
    if (Pasang-NumpyLama) { Write-Host "OK: numpy lama terpasang" -ForegroundColor Green; exit 0 }
    Write-Host "GAGAL memasang numpy lama" -ForegroundColor Yellow
    exit 1
}

if (Test-Ready) {
    # Komponen sudah ada: jangan unduh ulang, coba perbaiki dulu.
    if (Perbaiki-Tts) {
        Write-Host "TTS sudah terpasang di $piperDir" -ForegroundColor Green
        exit 0
    }
    $err = ($script:imporTerakhir.teks -split "`r?`n" | Where-Object { $_ -match "Error|error|failed|gagal" } | Select-Object -Last 1)
    if (-not $err) { $err = ($script:imporTerakhir.teks -split "`r?`n" | Select-Object -Last 1) }
    $berkas = Tulis-Diagnosa $err $script:imporTerakhir.teks
    Write-Host "   mesin suara belum bisa dipakai di PC ini: $err" -ForegroundColor Yellow
    Write-Host "   rincian disimpan di $berkas - kirimkan berkas ini untuk diperiksa." -ForegroundColor Yellow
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

    if (Test-Ready -and -not (Tunggu-PaketUtuh)) {
        Write-Host "   paket tidak utuh (berkas numpy terpotong), mengunduh ulang ..." -ForegroundColor Yellow
        if (-not $Ulangi) {
            Remove-Item $piperDir -Recurse -Force -ErrorAction SilentlyContinue
            $ulang = & powershell -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -Ulangi
            exit $LASTEXITCODE
        }
        $berkas = Tulis-Diagnosa "paket tidak utuh setelah dua kali unduh (numpy terpotong)" ""
        Write-Host "   paket masih tidak utuh setelah dua kali unduh; rincian: $berkas" -ForegroundColor Yellow
        exit 0
    }

    if (Test-Ready) {
        if (-not (Perbaiki-Tts)) {
            $err = ($script:imporTerakhir.teks -split "`r?`n" | Where-Object { $_ -match "Error|error|failed|gagal" } | Select-Object -Last 1)
            if (-not $err) { $err = ($script:imporTerakhir.teks -split "`r?`n" | Select-Object -Last 1) }
            $berkas = Tulis-Diagnosa $err $script:imporTerakhir.teks
            Write-Host "   mesin suara belum bisa dipakai di PC ini: $err" -ForegroundColor Yellow
            Write-Host "   rincian disimpan di $berkas - kirimkan berkas ini untuk diperiksa." -ForegroundColor Yellow
            exit 0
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
