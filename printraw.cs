// printraw.cs - kirim file biner (ESC/POS) ke queue printer Windows mode RAW.
// Versi EXE dari printer-raw.ps1: dijalankan langsung tanpa PowerShell / Add-Type,
// jadi hemat waktu 0.4-2 detik per nota.
//
//   printraw.exe -Printer "POS-Server" -File "C:\...\temp_print.txt"
//
// Keluaran: "OK: <n> byte (job #<id>)" (exit 0) atau "ERR: ..." (exit 2).

using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawQueue
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFOA
    {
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

    public static string Kirim(string printer, byte[] data)
    {
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero))
            return "ERR: OpenPrinter gagal (kode " + Marshal.GetLastWin32Error() + ")";

        var di = new DOCINFOA { pDocName = "printer_server", pDataType = "RAW", pOutputFile = null };
        int job = StartDocPrinter(h, 1, di);
        if (job == 0)
        {
            int e = Marshal.GetLastWin32Error();
            ClosePrinter(h);
            return "ERR: StartDocPrinter gagal (kode " + e + ")";
        }

        StartPagePrinter(h);
        int total = 0, written;
        const int blok = 32768;
        try
        {
            while (total < data.Length)
            {
                int sisa = data.Length - total;
                int n = sisa < blok ? sisa : blok;
                byte[] potong = new byte[n];
                Array.Copy(data, total, potong, 0, n);
                if (!WritePrinter(h, potong, n, out written))
                {
                    int err = Marshal.GetLastWin32Error();
                    return "ERR: WritePrinter gagal (kode " + err + ")";
                }
                total += written;
                if (written <= 0) break;
            }
        }
        finally
        {
            EndPagePrinter(h); EndDocPrinter(h); ClosePrinter(h);
        }
        return "OK: " + total + " byte (job #" + job + ")";
    }

    public static int Main(string[] args)
    {
        string printer = null, file = null;
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "-Printer" || args[i] == "/Printer") printer = args[i + 1];
            else if (args[i] == "-File" || args[i] == "/File") file = args[i + 1];
        }
        if (string.IsNullOrEmpty(printer) || string.IsNullOrEmpty(file))
        {
            Console.WriteLine("ERR: parameter -Printer dan -File wajib diisi");
            return 1;
        }
        if (!File.Exists(file))
        {
            Console.WriteLine("ERR: file tidak ditemukan: " + file);
            return 1;
        }

        try
        {
            byte[] bytes = File.ReadAllBytes(file);
            string hasil = Kirim(printer, bytes);
            Console.WriteLine(hasil);
            return hasil.StartsWith("OK:") ? 0 : 2;
        }
        catch (Exception e)
        {
            Console.WriteLine("ERR: " + e.Message);
            return 3;
        }
    }
}
