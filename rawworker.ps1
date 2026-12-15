# rawworker.ps1 - proses PowerShell tetap hidup untuk cetak RAW lewat queue Windows.
# Add-Type (compile C#) hanya sekali saat start; setiap nota cukup mengirim path file
# lewat stdin dan worker menjawab satu baris: "OK: ..." atau "ERR: ...".
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File rawworker.ps1 -Printer "POS-Server"
#
# Protokol:
#   start   -> worker mencetak "READY" setelah C# siap
#   stdin   -> satu baris path file biner per perintah
#   stdout  -> satu baris hasil untuk setiap perintah ("OK: ..." / "ERR: ...")
param(
    [Parameter(Mandatory = $true)][string]$Printer
)

$ErrorActionPreference = "Stop"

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

[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $file = $line.Trim()
    if ($file -eq "") { continue }
    try {
        if (-not (Test-Path -LiteralPath $file)) {
            [Console]::Out.WriteLine("ERR: file tidak ditemukan: $file")
        } else {
            $bytes = [System.IO.File]::ReadAllBytes($file)
            [Console]::Out.WriteLine([RawQueue]::Kirim($Printer, $bytes))
        }
    } catch {
        [Console]::Out.WriteLine("ERR: " + $_.Exception.Message)
    }
    [Console]::Out.Flush()
}
