# printer-setup.ps1 - deteksi & perbaikan konfigurasi printer Windows untuk printer_server.
# Dipakai oleh printer_setup.js. Semua keluaran JSON satu baris "RESULT: {...}".
#
#   -Action detect   : baca saja (tidak perlu admin)
#   -Action repair   : buat/perbaiki queue printer + port + driver (BUTUH admin)
#   -Action test     : kirim ESC/POS mentah ke queue (RAW), bukti printer hidup
#
# Contoh:
#   powershell -NoProfile -ExecutionPolicy Bypass -File printer-setup.ps1 -Action detect
#   powershell -NoProfile -ExecutionPolicy Bypass -File printer-setup.ps1 -Action repair -PrinterName POS-Server
param(
    [ValidateSet("detect", "repair", "test")][string]$Action = "detect",
    [string]$PrinterName = "POS-Server",
    [string]$DriverName = "Generic / Text Only",
    [string]$PortName = "",
    [int]$Test = 1,
    [int]$SetDefault = 0,
    [string]$OutFile = ""
)

$ErrorActionPreference = "Continue"
$USBPRINT_GUID = "{28d78fad-5a12-11d1-ae5b-0000f803a8c2}"

function Cek-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# --- Port USB (usbprint): nama port asli dibaca dari DeviceParameters perangkat ---
function Ambil-PortUsb {
    $hasil = @()
    $root = "HKLM:\SYSTEM\CurrentControlSet\Control\DeviceClasses\$USBPRINT_GUID"
    if (-not (Test-Path $root)) { return $hasil }
    foreach ($k in Get-ChildItem $root -ErrorAction SilentlyContinue) {
        $inst = ($k.PSChildName -replace "##\?#", "") -replace "#$([regex]::Escape($USBPRINT_GUID))", ""
        $inst = $inst -replace "#", "\"
        $dp = Join-Path $k.PSPath "#\Device Parameters"
        if (-not (Test-Path $dp)) { continue }
        $v = Get-ItemProperty $dp -ErrorAction SilentlyContinue
        if ($null -eq $v) { continue }
        $base = [string]$v.'Base Name'
        $num = $v.'Port Number'
        if ([string]::IsNullOrWhiteSpace($base) -or $null -eq $num) { continue }
        $nama = $base + ("{0:D3}" -f [int]$num)
        $hadir = $null -ne (Get-PnpDevice -PresentOnly -InstanceId $inst -ErrorAction SilentlyContinue)
        $hasil += [pscustomobject]@{
            port        = $nama
            instance    = $inst
            deskripsi   = [string]$v.'Port Description'
            present     = $hadir
        }
    }
    return $hasil
}

# --- Cetak ESC/POS mentah lewat spooler (RAW) ---
function Buat-BytesUji {
    $t = "PRINTER_SERVER TEST`r`n" + ("=" * 32) + "`r`n"
    $t += "ESC/POS RAW - " + (Get-Date).ToString("dd/MM/yyyy HH:mm") + "`r`n"
    $t += "Jika teks ini tercetak, konfigurasi printer sudah benar.`r`n"
    $l = New-Object System.Collections.Generic.List[byte]
    $l.AddRange([byte[]]@(0x1B, 0x40))          # init
    $l.AddRange([byte[]]@(0x1B, 0x61, 0x01))    # rata tengah
    $l.AddRange([System.Text.Encoding]::GetEncoding(437).GetBytes($t))
    $l.AddRange([byte[]]@(0x1B, 0x61, 0x00))    # rata kiri
    $l.AddRange([byte[]]@(0x0A, 0x0A, 0x0A))
    $l.AddRange([byte[]]@(0x1D, 0x56, 0x42, 0x00))  # potong
    return $l.ToArray()
}

function Tambah-KelasRaw {
    if (-not ("RawPrinter" -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }
    [DllImport("winspool.drv", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool OpenPrinter(string src, out IntPtr hPrinter, IntPtr pd);
    [DllImport("winspool.drv", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ClosePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFOA di);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool EndDocPrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool StartPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool EndPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool WritePrinter(IntPtr hPrinter, byte[] buf, int len, out int written);

    public static string Send(string printer, byte[] data) {
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "ERR: OpenPrinter gagal (kode " + Marshal.GetLastWin32Error() + ")";
        var di = new DOCINFOA { pDocName = "printer_server test", pDataType = "RAW", pOutputFile = null };
        int job = StartDocPrinter(h, 1, di);
        if (job == 0) { int e = Marshal.GetLastWin32Error(); ClosePrinter(h); return "ERR: StartDocPrinter gagal (kode " + e + ")"; }
        StartPagePrinter(h);
        int written;
        bool ok = WritePrinter(h, data, data.Length, out written);
        int err = Marshal.GetLastWin32Error();
        EndPagePrinter(h); EndDocPrinter(h); ClosePrinter(h);
        if (!ok) return "ERR: WritePrinter gagal (kode " + err + ")";
        return "OK: " + written + " byte terkirim (job #" + job + ")";
    }
}
"@ -Language CSharp
    }
}

function Kirim-TesCetak($queue) {
    Tambah-KelasRaw
    $bytes = Buat-BytesUji
    return [RawPrinter]::Send($queue, $bytes)
}

# --- Kumpulkan keadaan sistem ---
function Ambil-Keadaan {
    $printers = @()
    foreach ($p in Get-Printer -ErrorAction SilentlyContinue) {
        $printers += [pscustomobject]@{
            nama    = $p.Name
            driver  = $p.DriverName
            port    = $p.PortName
            status  = [string]$p.PrinterStatus
            shared  = [bool]$p.Shared
        }
    }

    $ports = @()
    foreach ($pt in Get-PrinterPort -ErrorAction SilentlyContinue) {
        $ports += [pscustomobject]@{ nama = $pt.Name; deskripsi = $pt.Description }
    }

    $usb = @(Ambil-PortUsb)
    $usbHadir = @($usb | Where-Object { $_.present })

    $com = @()
    foreach ($c in Get-CimInstance Win32_SerialPort -ErrorAction SilentlyContinue) {
        $com += [pscustomobject]@{ port = $c.DeviceID; deskripsi = $c.Description; pnp = $c.PNPDeviceID }
    }

    $driver = @(Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })

    # Peringatan: queue yang tidak mungkin mencetak
    $peringatan = @()
    $namaPort = @($ports | ForEach-Object { $_.nama })
    foreach ($p in $printers) {
        if ($p.status -eq "PendingDeletion") {
            $peringatan += "Queue '$($p.nama)' sedang dihapus (PendingDeletion) - tidak bisa dipakai."
        }
        if ($p.nama -eq "Microsoft Print to PDF" -or $p.nama -like "*XPS*" -or $p.nama -like "*Fax*") { continue }
        $daftar = ($p.port -split ",") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }
        foreach ($d in $daftar) {
            if (-not ($namaPort -contains $d)) {
                $peringatan += "Queue '$($p.nama)' memakai port '$d' yang tidak ada di sistem."
            }
        }
    }

    return [pscustomobject]@{
        printers    = $printers
        ports       = $ports
        usbPorts    = $usb
        comPorts    = $com
        drivers     = $driver
        peringatan  = $peringatan
        admin       = (Cek-Admin)
    }
}

function Keluar-Json($obj) {
    $json = $obj | ConvertTo-Json -Depth 6 -Compress
    if ($OutFile) { [System.IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding($false))) }
    "RESULT: " + $json
}

# ================== AKSI ==================
$langkah = New-Object System.Collections.ArrayList
function Tambah-Langkah($status, $pesan) {
    [void]$langkah.Add([pscustomobject]@{ status = $status; pesan = $pesan })
}

switch ($Action) {
    "detect" {
        $k = Ambil-Keadaan
        $usbHadir = @($k.usbPorts | Where-Object { $_.present })
        $saranPort = ""
        if ($usbHadir.Count -gt 0) { $saranPort = $usbHadir[0].port }
        elseif ($k.comPorts.Count -gt 0) {
            $kandidat = $k.comPorts | Where-Object { $_.pnp -notlike "ACPI*" }
            if ($kandidat) { $saranPort = $kandidat[0].port } else { $saranPort = $k.comPorts[0].port }
        }

        $queueDikenal = @($k.printers | Where-Object { $_.nama -eq $PrinterName }) | Select-Object -First 1

        Keluar-Json ([pscustomobject]@{
            ok            = $true
            action        = "detect"
            admin         = $k.admin
            printerServer = $PrinterName
            saranPort     = $saranPort
            queueAda      = [bool]$queueDikenal
            queuePort     = if ($queueDikenal) { $queueDikenal.port } else { "" }
            usbPencetak   = $usbHadir
            comPorts      = $k.comPorts
            printers      = $k.printers
            drivers       = $k.drivers
            peringatan    = $k.peringatan
        })
    }

    "repair" {
        if (-not (Cek-Admin)) {
            Keluar-Json ([pscustomobject]@{
                ok = $false; action = "repair"
                error = "Butuh Administrator. Jalankan ulang dengan hak admin (UAC)."
            })
            break
        }

        $k = Ambil-Keadaan
        $target = $PortName
        if (-not $target) {
            $usbHadir = @($k.usbPorts | Where-Object { $_.present })
            if ($usbHadir.Count -gt 0) { $target = $usbHadir[0].port }
        }
        if (-not $target) {
            Keluar-Json ([pscustomobject]@{ ok = $false; action = "repair"; error = "Tidak ada printer USB/COM yang terdeteksi. Cek kabel/printer lalu ulangi." })
            break
        }
        Tambah-Langkah "info" "Port target: $target"

        # 1. Pastikan port terdaftar di monitor USB (kadang hilang walau perangkat ada)
        $portAda = @(Get-PrinterPort -Name $target -ErrorAction SilentlyContinue).Count -gt 0
        if (-not $portAda -and $target -like "USB*") {
            $dev = $k.usbPorts | Where-Object { $_.port -eq $target } | Select-Object -First 1
            if ($dev) {
                try {
                    $key = "HKLM:\SYSTEM\CurrentControlSet\Control\Print\Monitors\USB Monitor\Ports\$target"
                    New-Item -Path $key -Force | Out-Null
                    New-ItemProperty -Path $key -Name "Device Id" -Value $dev.instance -PropertyType String -Force | Out-Null
                    $induk = ($dev.instance -split "\\")[0..1] -join "\"
                    Tambah-Langkah "ok" "Port $target didaftarkan ulang ke monitor USB"
                } catch {
                    Tambah-Langkah "gagal" ("Gagal mendaftarkan port: " + $_.Exception.Message)
                }
            }
            $portAda = @(Get-PrinterPort -Name $target -ErrorAction SilentlyContinue).Count -gt 0
        }
        if (-not $portAda) {
            Tambah-Langkah "gagal" "Port '$target' tidak dikenal sistem. Coba cabut & colok ulang printer."
        } else {
            Tambah-Langkah "ok" "Port '$target' tersedia"
        }

        # 2. Driver
        $driverSiap = @(Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue).Count -gt 0
        if (-not $driverSiap) {
            try { Add-PrinterDriver -Name $DriverName -ErrorAction Stop; $driverSiap = $true; Tambah-Langkah "ok" "Driver '$DriverName' dipasang" }
            catch { Tambah-Langkah "gagal" ("Driver gagal dipasang: " + $_.Exception.Message) }
        } else {
            Tambah-Langkah "ok" "Driver '$DriverName' sudah ada"
        }

        # 3. Queue printer_server
        $queue = Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue
        if ($queue) {
            if ($queue.PortName -ne $target) {
                try {
                    Set-Printer -Name $PrinterName -PortName $target -ErrorAction Stop
                    Tambah-Langkah "ok" "Queue '$PrinterName' dipindah dari '$($queue.PortName)' ke '$target'"
                } catch { Tambah-Langkah "gagal" ("Gagal memindah queue: " + $_.Exception.Message) }
            } else {
                Tambah-Langkah "ok" "Queue '$PrinterName' sudah di port '$target'"
            }
        } else {
            try {
                Add-Printer -Name $PrinterName -DriverName $DriverName -PortName $target -ErrorAction Stop
                Tambah-Langkah "ok" "Queue '$PrinterName' dibuat (driver '$DriverName', port '$target')"
            } catch { Tambah-Langkah "gagal" ("Gagal membuat queue: " + $_.Exception.Message) }
        }

        # 4. Default printer (opsional; jangan ubah setelan kasir tanpa diminta)
        if ($SetDefault -eq 1) {
            try {
                (Get-CimInstance -ClassName Win32_Printer -Filter "Name='$PrinterName'").SetDefaultPrinter() | Out-Null
                Tambah-Langkah "ok" "Queue '$PrinterName' dijadikan printer default"
            } catch { Tambah-Langkah "peringatan" ("Gagal set default: " + $_.Exception.Message) }
        } else {
            Tambah-Langkah "info" "Printer default tidak diubah (opsional, pakai -SetDefault 1)"
        }

        # 5. Cetak tes
        if ($Test -eq 1) {
            $hasil = Kirim-TesCetak $PrinterName
            if ($hasil -like "OK:*") { Tambah-Langkah "ok" ("Tes cetak: " + $hasil) }
            else { Tambah-Langkah "gagal" ("Tes cetak: " + $hasil) }
        }

        Keluar-Json ([pscustomobject]@{
            ok      = $true
            action  = "repair"
            port    = $target
            printer = $PrinterName
            langkah = $langkah
        })
    }

    "test" {
        $q = $PrinterName
        if (-not (Get-Printer -Name $q -ErrorAction SilentlyContinue)) {
            Keluar-Json ([pscustomobject]@{ ok = $false; action = "test"; error = "Queue '$q' belum ada. Jalankan perbaikan dulu." })
            break
        }
        $hasil = Kirim-TesCetak $q
        Keluar-Json ([pscustomobject]@{ ok = ($hasil -like "OK:*"); action = "test"; hasil = $hasil })
    }
}
