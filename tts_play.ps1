# tts_play.ps1 — putar WAV notifikasi sambil mengecilkan audio aplikasi lain.
#
# Yang dikecilkan adalah volume SESI APLIKASI LAIN (Chrome/Spotify/YouTube), bukan
# volume master, sehingga notifikasi kita tetap terdengar penuh.
# Pola: turun cepat tapi halus, lalu naik kembali perlahan setelah audio selesai.
#
# Parameter:
#   -Wav     path WAV 16-bit PCM
#   -Duck    1 = aktifkan ducking sesi lain, 0 = putar biasa
#   -Mute    1 = suara aplikasi lain DIHILANGKAN total (default), 0 = hanya dikecilkan
#   -Level   kalau -Mute 0: target relatif volume sesi lain (0.30 = 30%)
#   -DownMs  durasi fade turun (default 220 ms)
#   -UpMs    durasi fade naik kembali (default 1500 ms)
#   -PreMs   jeda setelah audio lain dimatikan, sebelum notifikasi diputar (default 1000 ms)
#   -LogFile opsional: catat jejak (untuk uji/diagnosa)

param(
    [Parameter(Mandatory = $true)][string]$Wav,
    [int]$Duck = 1,
    [int]$Mute = 1,
    [double]$Level = 0.30,
    [int]$DownMs = 220,
    [int]$UpMs = 1500,
    [int]$PreMs = 1000,
    [string]$LogFile = ""
)

$ErrorActionPreference = "Stop"

function Tulis-Log([string]$teks) {
    if ($LogFile -ne "") {
        "$((Get-Date).ToString('HH:mm:ss.fff')) $teks" | Out-File -Append -Encoding utf8 $LogFile
    }
}

$code = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class MMDeviceEnumeratorComObject { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceCollection
{
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams,
                               [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    [PreserveSig] int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    [PreserveSig] int GetState(out int pdwState);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionManager2
{
    [PreserveSig] int GetAudioSessionControl(IntPtr pGuid, int flags, out IntPtr ctrl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr pGuid, int flags, out IntPtr vol);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator enumerator);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionEnumerator
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, out IAudioSessionControl control);
}

[ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionControl
{
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName(out IntPtr name);
    [PreserveSig] int SetDisplayName(string name, Guid ctx);
    [PreserveSig] int GetIconPath(out IntPtr path);
    [PreserveSig] int SetIconPath(string path, Guid ctx);
    [PreserveSig] int GetGroupingParam(out Guid gp);
    [PreserveSig] int SetGroupingParam(ref Guid gp, Guid ctx);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr cb);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr cb);
}

[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionControl2
{
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName(out IntPtr name);
    [PreserveSig] int SetDisplayName(string name, Guid ctx);
    [PreserveSig] int GetIconPath(out IntPtr path);
    [PreserveSig] int SetIconPath(string path, Guid ctx);
    [PreserveSig] int GetGroupingParam(out Guid gp);
    [PreserveSig] int SetGroupingParam(ref Guid gp, Guid ctx);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr cb);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr cb);
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference(bool optOut);
}

[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISimpleAudioVolume
{
    [PreserveSig] int SetMasterVolume(float level, Guid ctx);
    [PreserveSig] int GetMasterVolume(out float level);
    [PreserveSig] int SetMute(bool mute, Guid ctx);
    [PreserveSig] int GetMute(out bool mute);
}

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume
{
    [PreserveSig] int RegisterControlChangeNotify(IntPtr pNotify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr pNotify);
    [PreserveSig] int GetChannelCount(out uint pnChannelCount);
    [PreserveSig] int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    [PreserveSig] int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    [PreserveSig] int GetMasterVolumeLevel(out float pfLevelDB);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float pfLevel);
}

public class SesiAudio
{
    public ISimpleAudioVolume Volume;
    public uint Pid;
    public string Nama;
    public float Awal;
    public bool Lepas;

    // Dipanggil dari PowerShell: interop langsung ke field interface gagal
    // (PowerShell melihatnya sebagai __ComObject), jadi sediakan method.
    public void Set(float level)
    {
        if (level < 0f) level = 0f;
        if (level > 1f) level = 1f;
        int hr = Volume.SetMasterVolume(level, Guid.Empty);
        if (hr != 0) throw new Exception("SetMasterVolume 0x" + hr.ToString("X8"));
    }

    public void SetMute(bool mute)
    {
        int hr = Volume.SetMute(mute, Guid.Empty);
        if (hr != 0) throw new Exception("SetMute 0x" + hr.ToString("X8"));
    }

    public bool GetMute()
    {
        bool mute;
        int hr = Volume.GetMute(out mute);
        if (hr != 0) throw new Exception("GetMute 0x" + hr.ToString("X8"));
        return mute;
    }
}

public static class Audio
{
    private static IAudioSessionManager2 Manager()
    {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        IMMDevice device;
        int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device);   // eRender, eMultimedia
        if (hr != 0) throw new Exception("GetDefaultAudioEndpoint 0x" + hr.ToString("X8"));
        var iid = typeof(IAudioSessionManager2).GUID;
        object o;
        hr = device.Activate(ref iid, 23, IntPtr.Zero, out o);
        if (hr != 0) throw new Exception("Activate 0x" + hr.ToString("X8"));
        return (IAudioSessionManager2)o;
    }

    public static float MasterLevel()
    {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        IMMDevice device;
        enumerator.GetDefaultAudioEndpoint(0, 1, out device);
        var iid = typeof(IAudioEndpointVolume).GUID;
        object o;
        device.Activate(ref iid, 23, IntPtr.Zero, out o);
        float level;
        ((IAudioEndpointVolume)o).GetMasterVolumeLevelScalar(out level);
        return level;
    }

    public static List<SesiAudio> Sessions()
    {
        var hasil = new List<SesiAudio>();
        var mgr = Manager();
        IAudioSessionEnumerator ses;
        mgr.GetSessionEnumerator(out ses);
        int count; ses.GetCount(out count);

        for (int i = 0; i < count; i++)
        {
            IAudioSessionControl ctl;
            ses.GetSession(i, out ctl);
            var ctl2 = (IAudioSessionControl2)ctl;
            uint pid; ctl2.GetProcessId(out pid);
            int st; ctl2.GetState(out st);
            if (st != 1 && st != 2) continue;      // hanya sesi aktif / sedang jalan

            var vol = (ISimpleAudioVolume)ctl;
            float v; vol.GetMasterVolume(out v);

            string nama = "?";
            try { nama = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }

            hasil.Add(new SesiAudio { Volume = vol, Pid = pid, Nama = nama, Awal = v, Lepas = false });
        }
        return hasil;
    }
}

'@

$sesi = @()
$duckAktif = $false
$player = New-Object Media.SoundPlayer $Wav

if ($Duck -eq 1) {
    try {
        Add-Type -TypeDefinition $code -Language CSharp
        $semua = [Audio]::Sessions()
        # Lewati sesi milik proses ini sendiri dan system sounds (pid 0).
        $sesi = @($semua | Where-Object { $_.Pid -ne 0 -and $_.Pid -ne $PID -and $_.Awal -gt 0.01 })
        foreach ($x in $sesi) {
            try { $x | Add-Member -NotePropertyName AwalMute -NotePropertyValue $x.GetMute() -Force } catch { $x | Add-Member -NotePropertyName AwalMute -NotePropertyValue $false -Force }
        }

        $daftar = ($sesi | ForEach-Object { "$($_.Nama)($($_.Pid))=$([math]::Round($_.Awal*100))%" }) -join ", "
        Tulis-Log ("sesi lain: " + $(if ($daftar) { $daftar } else { "(tidak ada)" }))

        if ($sesi.Count -gt 0) {
            $jam = [Diagnostics.Stopwatch]::StartNew()
            $jumlah = 0
            $mode = if ($Mute -eq 1) { "mute total" } else { "level $([math]::Round($Level*100))%" }

            foreach ($s in $sesi) {
                if ($s.Lepas) { continue }
                try {
                    if ($Mute -eq 1) {
                        # Volume 0 dulu, baru mute: saat nanti di-unmute tidak ada "ledakan" suara.
                        $s.Set([float]0)
                        $s.SetMute($true)
                    } else {
                        $s.Set([float]($s.Awal * $Level))
                    }
                    $jumlah++
                } catch {
                    $s.Lepas = $true
                    Tulis-Log ("gagal ducking: " + $_.Exception.Message)
                }
            }

            $jam.Stop()
            Tulis-Log ("ducking: {0} sesi {1}, {2} ms" -f $jumlah, $mode, $jam.ElapsedMilliseconds)
            $duckAktif = $jumlah -gt 0
        } else {
            Tulis-Log "tidak ada sesi aplikasi lain, ducking dilewati"
        }
    } catch {
        Tulis-Log ("ducking gagal: " + $_.Exception.Message)
        $duckAktif = $false
    }
}

if ($duckAktif -and $PreMs -gt 0) {
    Tulis-Log ("jeda {0} ms sebelum notifikasi" -f $PreMs)
    Start-Sleep -Milliseconds $PreMs
}

$sw = [Diagnostics.Stopwatch]::StartNew()
$player.PlaySync()
$sw.Stop()
Tulis-Log ("audio selesai {0} ms" -f $sw.ElapsedMilliseconds)

if ($duckAktif) {
    try {
        $aktif = @($sesi | Where-Object { -not $_.Lepas })

        # Tahap 1: kembalikan ke volume 0 dulu (aman saat unmute), lalu buka mute.
        foreach ($s in $aktif) {
            try { $s.Set([float]0) } catch { $s.Lepas = $true }
        }
        foreach ($s in $aktif) {
            if ($s.Lepas) { continue }
            if ($Mute -eq 1 -and -not $s.AwalMute) {
                try { $s.SetMute($false) } catch { }
            }
        }

        # Tahap 2: naik perlahan dari 0 ke volume aslinya.
        $langkah = [math]::Max([int][math]::Floor([double]$UpMs / 70), 8)
        $jeda = [math]::Max([int][math]::Floor([double]$UpMs / $langkah), 1)
        $jam = [Diagnostics.Stopwatch]::StartNew()

        for ($i = 1; $i -le $langkah; $i++) {
            $rasio = $i / $langkah
            foreach ($s in $aktif) {
                if ($s.Lepas) { continue }
                try { $s.Set([float]($s.Awal * $rasio)) } catch { $s.Lepas = $true }
            }
            Start-Sleep -Milliseconds $jeda
        }

        foreach ($s in $aktif) {
            if ($s.Lepas) { continue }
            try { $s.Set([float]$s.Awal) } catch { }
        }
        $jam.Stop()
        Tulis-Log ("pulih selesai: {0} ms" -f $jam.ElapsedMilliseconds)
    } catch {
        foreach ($s in $sesi) {
            if ($s.Lepas) { continue }
            try { $s.Set([float]$s.Awal); if ($Mute -eq 1 -and -not $s.AwalMute) { $s.SetMute($false) } } catch { }
        }
        Tulis-Log ("pemulihan bermasalah: " + $_.Exception.Message)
    }
}
