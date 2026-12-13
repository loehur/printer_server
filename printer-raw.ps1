# printer-raw.ps1 - kirim file biner (ESC/POS) ke queue printer Windows mode RAW.
# Dipakai printer_server ketika printer terpasang sebagai perangkat USB (bukan COM).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File printer-raw.ps1 -Printer "POS-Server" -File "C:\...\temp.bin"
param(
    [Parameter(Mandatory = $true)][string]$Printer,
    [Parameter(Mandatory = $true)][string]$File
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $File)) {
    Write-Output "ERR: file tidak ditemukan: $File"
    exit 1
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawQueue {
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

    public static string Kirim(string printer, byte[] data) {
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "ERR: OpenPrinter gagal (kode " + Marshal.GetLastWin32Error() + ")";
        var di = new DOCINFOA { pDocName = "printer_server", pDataType = "RAW", pOutputFile = null };
        int job = StartDocPrinter(h, 1, di);
        if (job == 0) { int e = Marshal.GetLastWin32Error(); ClosePrinter(h); return "ERR: StartDocPrinter gagal (kode " + e + ")"; }
        StartPagePrinter(h);
        int total = 0, written;
        const int blok = 32768;
        try {
            while (total < data.Length) {
                int sisa = data.Length - total;
                int n = sisa < blok ? sisa : blok;
                byte[] potong = new byte[n];
                Array.Copy(data, total, potong, 0, n);
                if (!WritePrinter(h, potong, n, out written)) {
                    int err = Marshal.GetLastWin32Error();
                    return "ERR: WritePrinter gagal (kode " + err + ")";
                }
                total += written;
                if (written <= 0) break;
            }
        } finally {
            EndPagePrinter(h); EndDocPrinter(h); ClosePrinter(h);
        }
        return "OK: " + total + " byte (job #" + job + ")";
    }
}
"@ -Language CSharp

try {
    $bytes = [System.IO.File]::ReadAllBytes($File)
    $hasil = [RawQueue]::Kirim($Printer, $bytes)
    Write-Output $hasil
    if ($hasil -like "OK:*") { exit 0 } else { exit 2 }
} catch {
    Write-Output ("ERR: " + $_.Exception.Message)
    exit 3
}
