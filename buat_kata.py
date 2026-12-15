"""buat_kata.py - bangun bank potongan WAV untuk mode "kata" (tanpa Piper saat jalan).

Dijalankan SEKALI oleh pembuat (butuh Piper terpasang), hasilnya di-commit:
    piper/python.exe buat_kata.py

Menghasilkan di folder tts-kata/:
  - satu WAV per kata/frasa (Terima, B C A, Kris, rupiah, kata angka, ...)
  - _intro.wav : bunyi "cring" kasir

Semua potongan sudah diolah DSP yang sama dengan mode Piper (ceria, pitch 1.1,
lowpass 8000) dengan length_scale 1.32, lalu heningnya dipotong. Saat server
jalan, kalimat cukup disusun: intro + potongan-potongan (jeda 40 ms) -> WAV.
Tidak ada Python/Piper yang dijalankan lagi.
"""

import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import tts_dsp  # noqa: E402

PY = ROOT / "piper" / "python.exe"
MODEL = ROOT / "piper" / "id_ID-news_tts-medium.onnx"
DSP = ROOT / "tts_dsp.py"
OUT = ROOT / "tts-kata"

# slug -> teks yang diucapkan
POTONGAN = {
    "terima": "Terima",
    "kasih": "kasih",
    "rupiah": "rupiah",
    "kris": "Kris",
    "bca": "B C A",
    "tunai": "tunai",
    "transfer": "transfer",
    "debit": "debit",
    "pembayaran": "pembayaran",
    "diterima": "diterima",
    "kembalian": "kembalian",
    "cabang": "cabang",
    "nol": "nol",
    "satu": "satu",
    "dua": "dua",
    "tiga": "tiga",
    "empat": "empat",
    "lima": "lima",
    "enam": "enam",
    "tujuh": "tujuh",
    "delapan": "delapan",
    "sembilan": "sembilan",
    "sepuluh": "sepuluh",
    "sebelas": "sebelas",
    "belas": "belas",
    "puluh": "puluh",
    "ratus": "ratus",
    "seratus": "seratus",
    "ribu": "ribu",
    "seribu": "seribu",
    "juta": "juta",
    "miliar": "miliar",
    "triliun": "triliun",
}

# 1.21: tempo dipercepat sedikit (disamakan dengan tempo contoh GadisNeural yang disukai)
LENGTH = 1.21
NOISE = 0.4
NOISE_W = 0.55
PITCH = 1.17
SMOOTH = 8000
PRE = 0.015
POST = 0.030
THR = 0.004


def baca(path):
    with wave.open(str(path)) as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        raw = w.readframes(w.getnframes())
    a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a, sr


def tulis(path, a, sr):
    a = np.clip(a, -1.0, 1.0)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((a * 32767.0).astype(np.int16).tobytes())


def potong_hening(a, sr, pre=PRE, post=POST, thr=THR):
    idx = np.where(np.abs(a) > thr)[0]
    if len(idx) == 0:
        return a
    a0 = max(0, idx[0] - int(pre * sr))
    a1 = min(len(a), idx[-1] + int(post * sr))
    return a[a0:a1]


def syntese(teks, keluar):
    subprocess.run(
        [str(PY), "-m", "piper_tts", "-m", str(MODEL), "-f", str(keluar),
         "--length_scale", str(LENGTH), "--noise_scale", str(NOISE),
         "--noise_w_scale", str(NOISE_W)],
        input=teks.encode("utf-8"), check=True, capture_output=True,
    )


def main():
    if not PY.exists():
        print("Piper belum terpasang:", PY)
        return 1
    OUT.mkdir(exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="buat-kata-"))
    for slug, teks in POTONGAN.items():
        raw = tmp / f"{slug}-raw.wav"
        bersih = tmp / f"{slug}-bersih.wav"
        jadi = tmp / f"{slug}-jadi.wav"
        syntese(teks, raw)
        a, sr = baca(raw)
        a = potong_hening(a, sr)
        tulis(bersih, a, sr)
        # DSP sama persis dengan mode Piper (tanpa intro; intro terpisah)
        subprocess.run(
            [str(PY), str(DSP), "--in", str(bersih), "--out", str(jadi),
             "--style", "ceria", "--pitch", str(PITCH), "--smooth", str(SMOOTH)],
            check=True, capture_output=True,
        )
        b, sr2 = baca(jadi)
        tulis(OUT / f"{slug}.wav", b, sr2)
        print(f"{slug:12s} {len(b)/sr2:.2f}s  <- {teks!r}")

    # intro "cring", puncak 0.75 seperti hasil DSP mode Piper
    sr = 22050
    cring = tts_dsp.kaching(sr) * 0.75
    puncak = float(np.abs(cring).max()) or 1.0
    cring = cring / puncak * 0.75
    tulis(OUT / "_intro.wav", cring.astype(np.float32), sr)
    print(f"_intro       {len(cring)/sr:.2f}s")
    print("selesai:", len(POTONGAN) + 1, "file di", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
