"""piper_worker.py - satu proses Piper yang tetap hidup untuk printer_server.

Dipanggil oleh tts.js:
    python piper_worker.py <model.onnx>

Protokol: satu JSON per baris di stdin, satu JSON per baris di stdout.
    -> {"text": "...", "out": "C:/.../x.wav", "length_scale": 1.32,
        "noise_scale": 0.4, "noise_w_scale": 0.55}
    <- {"ok": true, "ms": 151}  atau  {"ok": false, "error": "..."}

Saat siap mencetak {"ready": true}. Model dimuat SEKALI (bukan tiap kalimat),
jadi sintesis kalimat berikutnya cukup ~100-200 ms tanpa spawn Python baru.
"""

import json
import sys
import time
import wave


def tulis(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def main():
    if len(sys.argv) < 2:
        tulis({"ok": False, "error": "model.onnx belum diberikan"})
        return 1

    model = sys.argv[1]
    try:
        from piper_tts import PiperVoice, SynthesisConfig
    except Exception as e:  # module rusak / numpy DLL
        tulis({"ok": False, "error": f"piper_tts tidak bisa diimpor: {e}"})
        return 1

    try:
        t0 = time.time()
        voice = PiperVoice.load(model)
        tulis({"ready": True, "load_ms": int((time.time() - t0) * 1000)})
    except Exception as e:
        tulis({"ok": False, "error": f"model gagal dimuat: {e}"})
        return 1

    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            text = str(req.get("text") or "").strip()
            out = str(req.get("out") or "").strip()
            if not text or not out:
                raise ValueError("text/out kosong")
            cfg = SynthesisConfig(
                length_scale=float(req.get("length_scale", 1.0)),
                noise_scale=float(req.get("noise_scale", 0.667)),
                noise_w_scale=float(req.get("noise_w_scale", 0.8)),
            )
            a = time.time()
            with wave.open(out, "wb") as w:
                voice.synthesize_wav(text, w, syn_config=cfg)
            tulis({"ok": True, "ms": int((time.time() - a) * 1000)})
        except Exception as e:
            tulis({"ok": False, "error": str(e)[:400]})
    return 0


if __name__ == "__main__":
    sys.exit(main())
