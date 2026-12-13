# tts_play.ps1 — putar WAV notifikasi sambil mengecilkan volume sistem.
#
# Pola: turun cepat tapi halus (fade), lalu naik kembali perlahan setelah audio
# selesai. Tidak menambah file/dependency apa pun (interop COM disusun saat jalan).
#
# Parameter:
#   -Wav       path file WAV 16-bit PCM
#   -Duck      1 = aktifkan ducking, 0 = putar biasa
#   -Level     target volume relatif terhadap volume awal (0.35 = 35%)
#   -DownMs    durasi fade turun (default 200 ms)
#   -UpMs      durasi fade naik kembali (default 1600 ms)
#   -LogFile   opsional: catat jejak volume (untuk uji)

param(
    [Parameter(Mandatory = $true)][string]$Wav,
    [int]$Duck = 1,
    [double]$Level = 0.35,
    [int]$DownMs = 200,
    [int]$UpMs = 1600,
    [string]$LogFile = ""
)

$ErrorActionPreference = "Stop"

$code = @'
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumeratorComObject { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams,
                               [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    [PreserveSig] int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    [PreserveSig] int GetState(out int pdwState);
}

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume
{
    [PreserveSig] int RegisterControlChangeNotify(IntPtr pNotify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr pNotify);
    [PreserveSig] int GetChannelCount(out uint pnChannelCount);
    [PreserveSig] int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    [PreserveSig] int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    [PreserveSig] int GetMasterVolumeLevel(out float pfLevelDB);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float pfLevel);
}

public static class Volume
{
    private static IAudioEndpointVolume Endpoint()
    {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        IMMDevice device;
        int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device);
        if (hr != 0) throw new Exception("GetDefaultAudioEndpoint 0x" + hr.ToString("X8"));
        var iid = typeof(IAudioEndpointVolume).GUID;
        object o;
        hr = device.Activate(ref iid, 23, IntPtr.Zero, out o);
        if (hr != 0) throw new Exception("Activate 0x" + hr.ToString("X8"));
        return (IAudioEndpointVolume)o;
    }

    public static float Get()
    {
        float level;
        int hr = Endpoint().GetMasterVolumeLevelScalar(out level);
        if (hr != 0) throw new Exception("Get 0x" + hr.ToString("X8"));
        return level;
    }

    public static void Set(float level)
    {
        if (level < 0f) level = 0f;
        if (level > 1f) level = 1f;
        int hr = Endpoint().SetMasterVolumeLevelScalar(level, Guid.Empty);
        if (hr != 0) throw new Exception("Set 0x" + hr.ToString("X8"));
    }
}
'@

function Tulis-Log([string]$teks) {
    if ($LogFile -ne "") {
        "$((Get-Date).ToString('HH:mm:ss.fff')) $teks" | Out-File -Append -Encoding utf8 $LogFile
    }
}

$player = New-Object Media.SoundPlayer $Wav
$duckAktif = $false
$awal = 0.0
$target = 0.0

if ($Duck -eq 1) {
    try {
        Add-Type -TypeDefinition $code -Language CSharp
        $awal = [double][Volume]::Get()
        # Jangan pernah menaikkan volume: kalau volume awal sudah kecil, target ikut kecil.
        $target = [math]::Min($awal, [math]::Max($awal * $Level, 0.02))
        Tulis-Log ("awal={0:P0} target={1:P0} downMs={2} upMs={3}" -f $awal, $target, $DownMs, $UpMs)

        if ($target -lt ($awal - 0.02)) {
            $langkah = [math]::Max([int][math]::Floor([double]$DownMs / 25), 4)
            $jeda = [int][math]::Floor([double]$DownMs / $langkah)
            if ($jeda -lt 1) { $jeda = 1 }
            $jam = [Diagnostics.Stopwatch]::StartNew()
            for ($i = 1; $i -le $langkah; $i++) {
                $v = $awal + ($target - $awal) * ($i / $langkah)
                [Volume]::Set([float]$v)
                Start-Sleep -Milliseconds $jeda
            }
            $jam.Stop()
            Tulis-Log ("turun selesai: {0:P0} dalam {1} ms" -f $target, $jam.ElapsedMilliseconds)
            $duckAktif = $true
        } else {
            Tulis-Log "volume sudah rendah, ducking dilewati"
        }
    } catch {
        Tulis-Log ("ducking gagal: " + $_.Exception.Message)
        $duckAktif = $false
    }
}

$sw = [Diagnostics.Stopwatch]::StartNew()
$player.PlaySync()
$sw.Stop()
Tulis-Log ("audio selesai {0} ms" -f $sw.ElapsedMilliseconds)

if ($duckAktif) {
    try {
        # Naik perlahan dari volume saat ini (bisa saja kasir mengubahnya di tengah)
        $kini = [Volume]::Get()
        if ($UpMs -le 0) {
            [Volume]::Set([float]$awal)
            Tulis-Log ("pulih langsung: {0:P0}" -f $awal)
        } else {
            $langkah = [math]::Max([int][math]::Floor([double]$UpMs / 70), 8)
            $jeda = [int][math]::Floor([double]$UpMs / $langkah)
            if ($jeda -lt 1) { $jeda = 1 }
            $jam = [Diagnostics.Stopwatch]::StartNew()
            for ($i = 1; $i -le $langkah; $i++) {
                $v = $kini + ($awal - $kini) * ($i / $langkah)
                [Volume]::Set([float]$v)
                Start-Sleep -Milliseconds $jeda
            }
            [Volume]::Set([float]$awal)
            $jam.Stop()
            Tulis-Log ("pulih selesai: {0:P0} dalam {1} ms" -f $awal, $jam.ElapsedMilliseconds)
        }
    } catch {
        try { [Volume]::Set([float]$awal) } catch { }
        Tulis-Log ("pemulihan bermasalah: " + $_.Exception.Message)
    }
}
