"""tts_dsp.py — olah WAV hasil Piper tanpa ffmpeg (numpy saja).

Dipakai oleh tts.js. Gaya yang tersedia:
  ceria        pitch +20%, tempo tetap, bass dipotong, treble dinaikkan  (default)
  robot_ring   seperti ceria + ring modulation 55 Hz (gaya Dalek)
  robot_soft   ring modulation 40 Hz yang dicampur suara kering (paling jelas)
  robot_crush  bit-crush 6-bit + flanger ringan (retro)

Pemakaian:
  python tts_dsp.py --in raw.wav --out final.wav --style ceria [--pitch 1.20]
"""

import argparse
import wave

import numpy as np


# ---------- I/O ----------

def read_wav(path):
    with wave.open(path) as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        sw = w.getsampwidth()
        raw = w.readframes(w.getnframes())
    if sw != 2:
        raise ValueError(f"hanya mendukung PCM 16-bit, dapat {sw * 8}-bit")
    a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a, sr


def write_wav(path, data, sr):
    data = np.clip(data, -1.0, 1.0)
    pcm = (data * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


# ---------- resampling & time-stretch ----------

def resample(x, factor):
    """Ubah laju sampel: pitch dan tempo ikut naik sebesar `factor`."""
    n_out = int(len(x) / factor)
    pos = np.arange(n_out) * factor
    return np.interp(pos, np.arange(len(x)), x).astype(np.float32)


def wsola(x, rate, sr, frame_ms=32.0, tol_ms=10.0):
    """Time-stretch (rate>1 = memendek) dengan overlap-add berbasis kemiripan."""
    frame = int(sr * frame_ms / 1000)
    hop = frame // 2
    tol = int(sr * tol_ms / 1000)
    win = np.hanning(frame).astype(np.float32)

    n_out = int(len(x) / rate)
    out = np.zeros(n_out + frame + tol, dtype=np.float32)
    wsum = np.zeros_like(out)

    read = 0.0
    write = 0
    best = 0
    while write + frame < n_out:
        base = int(read)
        if base + frame + tol >= len(x):
            break

        if write == 0:
            best = base
        else:
            ref = x[max(0, best - hop):max(0, best - hop) + frame]
            lo = max(0, base - tol)
            hi = min(len(x) - frame, base + tol)
            best, best_score = base, -np.inf
            for cand in range(lo, hi + 1, 4):
                seg = x[cand:cand + frame]
                score = float(np.dot(ref, seg))
                if score > best_score:
                    best, best_score = cand, score

        seg = x[best:best + frame] * win
        out[write:write + frame] += seg
        wsum[write:write + frame] += win

        read += frame * rate
        write += hop

    ok = wsum > 1e-6
    out[ok] /= wsum[ok]
    return out[:n_out].astype(np.float32)


def pitch_shift(x, sr, factor, stretch="none"):
    """Naikkan pitch `factor` kali.

    stretch="none"  : hanya resample — pitch naik DAN tempo ikut naik (bersih, tanpa artefak).
    stretch="wsola" : tempo dikembalikan (durasi tetap) tapi rawan artefak metalik.
    """
    if abs(factor - 1.0) < 1e-3:
        return x
    y = resample(x, factor)
    if stretch == "wsola":
        y = wsola(y, 1.0 / factor, sr)
    return y


# ---------- filter ----------

def biquad(x, b, a):
    y = np.zeros_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i, x0 in enumerate(x):
        y0 = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2
        y[i] = y0
        x2, x1 = x1, x0
        y2, y1 = y1, y0
    return y


def highpass(x, sr, freq, q=0.707):
    w0 = 2 * np.pi * freq / sr
    alpha = np.sin(w0) / (2 * q)
    cw = np.cos(w0)
    b = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]
    a = [1 + alpha, -2 * cw, 1 - alpha]
    return biquad(x, np.array(b) / a[0], np.array(a) / a[0])


def lowpass(x, sr, freq, q=0.707):
    w0 = 2 * np.pi * freq / sr
    alpha = np.sin(w0) / (2 * q)
    cw = np.cos(w0)
    b = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
    a = [1 + alpha, -2 * cw, 1 - alpha]
    return biquad(x, np.array(b) / a[0], np.array(a) / a[0])


def shelf(x, sr, freq, gain_db, q=1.0, high=True):
    """High/low shelf biquad (RBJ cookbook)."""
    A = 10 ** (gain_db / 40.0)
    w0 = 2 * np.pi * freq / sr
    cw, sw = np.cos(w0), np.sin(w0)
    alpha = sw / (2 * q)

    if high:
        b = [A * ((A + 1) + (A - 1) * cw + 2 * np.sqrt(A) * alpha),
             -2 * A * ((A - 1) + (A + 1) * cw),
             A * ((A + 1) + (A - 1) * cw - 2 * np.sqrt(A) * alpha)]
        a = [(A + 1) - (A - 1) * cw + 2 * np.sqrt(A) * alpha,
             2 * ((A - 1) - (A + 1) * cw),
             (A + 1) - (A - 1) * cw - 2 * np.sqrt(A) * alpha]
    else:
        b = [A * ((A + 1) - (A - 1) * cw + 2 * np.sqrt(A) * alpha),
             2 * A * ((A - 1) - (A + 1) * cw),
             A * ((A + 1) - (A - 1) * cw - 2 * np.sqrt(A) * alpha)]
        a = [(A + 1) + (A - 1) * cw + 2 * np.sqrt(A) * alpha,
             -2 * ((A - 1) + (A + 1) * cw),
             (A + 1) + (A - 1) * cw - 2 * np.sqrt(A) * alpha]

    return biquad(x, np.array(b) / a[0], np.array(a) / a[0])


# ---------- efek robot ----------

def ring_mod(x, sr, freq, mix=1.0):
    t = np.arange(len(x)) / sr
    mod = np.sin(2 * np.pi * freq * t).astype(np.float32)
    wet = x * mod * 2.0
    return ((1 - mix) * x + mix * wet).astype(np.float32)


def bit_crush(x, bits=6, mix=0.9):
    levels = 2 ** bits
    wet = np.round(x * levels) / levels
    return ((1 - mix) * x + mix * wet).astype(np.float32)


def flanger(x, sr, depth_ms=2.0, rate_hz=0.5, mix=0.35):
    n = len(x)
    t = np.arange(n) / sr
    delay = (depth_ms / 1000.0 * sr * (1 + np.sin(2 * np.pi * rate_hz * t))) / 2
    out = np.zeros_like(x)
    for i in range(n):
        d = int(delay[i])
        out[i] = x[i] + mix * (x[i - d] if i - d >= 0 else 0.0)
    return out


# ---------- efek kasir "cring" ----------

def kaching(sr, dur=0.42):
    """Bunyi mesin kasir: klik laci + dua denting logam (tanpa file eksternal)."""
    n = int(sr * dur)
    t = np.arange(n) / sr
    out = np.zeros(n, dtype=np.float32)

    # 1) klik laci: noise pendek yang difilter
    klik_n = int(sr * 0.05)
    noise = np.random.default_rng(7).normal(0, 1, klik_n).astype(np.float32)
    env = np.exp(-np.linspace(0, 12, klik_n))
    klik = highpass(noise * env, sr, 1800)
    out[:klik_n] += klik * 0.55

    # 2) dua denting (bell) — nada dasar + partial logam
    for start_s, base, gain in ((0.045, 2093.0, 0.5), (0.135, 2637.0, 0.42)):
        s = int(sr * start_s)
        m = min(int(sr * 0.30), n - s)
        if m <= 0:
            continue
        tt = np.arange(m) / sr
        tone = (np.sin(2 * np.pi * base * tt)
                + 0.45 * np.sin(2 * np.pi * base * 2.41 * tt)
                + 0.22 * np.sin(2 * np.pi * base * 3.87 * tt))
        tone *= np.exp(-tt * 11.0) * gain
        out[s:s + m] += tone.astype(np.float32)

    peak = float(np.abs(out).max())
    if peak > 0:
        out = out / peak
    return out.astype(np.float32)


# ---------- pipeline ----------

def process(x, sr, style, pitch, stretch="none", intro=False, intro_gain=0.75, smooth_hz=0.0):
    x = x / (np.abs(x).max() + 1e-9) * 0.9        # normalisasi awal
    y = pitch_shift(x, sr, pitch, stretch)
    y = highpass(y, sr, 110)
    y = shelf(y, sr, 260, -3.0, high=False)       # kurangi "ngebas"
    y = shelf(y, sr, 3000, 4.0, high=True)        # tambah kecerahan
    if smooth_hz and smooth_hz > 0:               # buang gesekan/harsh di ujung atas
        y = lowpass(y, sr, smooth_hz)

    if style == "robot_ring":
        y = ring_mod(y, sr, 55, mix=1.0)
        y = highpass(y, sr, 140)
    elif style == "robot_soft":
        y = ring_mod(y, sr, 40, mix=0.45)
    elif style == "robot_crush":
        y = bit_crush(y, bits=6, mix=0.85)
        y = flanger(y, sr)
    elif style != "ceria":
        raise ValueError(f"style tidak dikenal: {style}")

    y = y / (np.abs(y).max() + 1e-9) * 0.92

    if intro:
        cring = kaching(sr) * float(intro_gain)
        jeda = np.zeros(int(sr * 0.06), dtype=np.float32)
        y = np.concatenate([cring, jeda, y]).astype(np.float32)
        y = y / (np.abs(y).max() + 1e-9) * 0.92

    return y.astype(np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out", dest="dst", required=True)
    ap.add_argument("--style", default="ceria")
    ap.add_argument("--pitch", type=float, default=1.20)
    ap.add_argument("--stretch", default="none", choices=["none", "wsola"])
    ap.add_argument("--intro", action="store_true", help="prepend bunyi kasir 'cring'")
    ap.add_argument("--intro-gain", type=float, default=0.75)
    ap.add_argument("--smooth", type=float, default=0.0, help="lowpass Hz, 0 = mati")
    args = ap.parse_args()

    x, sr = read_wav(args.src)
    y = process(x, sr, args.style, args.pitch, args.stretch, args.intro, args.intro_gain, args.smooth)
    write_wav(args.dst, y, sr)
    print(f"{args.style}: {len(x) / sr:.2f}s -> {len(y) / sr:.2f}s @ {sr} Hz")


if __name__ == "__main__":
    main()
