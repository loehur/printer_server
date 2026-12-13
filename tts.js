/**
 * tts.js — Text-to-Speech Bahasa Indonesia (offline) untuk print server.
 *
 * Engine : Piper (rhasspy/piper) — MIT, jalan di CPU, tanpa internet.
 * Model  : id_ID-news_tts-medium (suara perempuan, 22.05 kHz) — MIT.
 * DSP    : tts_dsp.py (numpy) — pitch +20%, bass dipotong, treble dinaikkan.
 * Player : Windows Media.SoundPlayer (WAV 16-bit PCM) lewat PowerShell.
 *
 * Pemakaian:
 *   const tts = require("./tts");
 *   await tts.speak("Diterima QRIS seratus dua puluh lima ribu rupiah.");
 *   await tts.speakPayment({ total: 125000, metode: "QRIS" });
 *
 * Setelan lewat environment (opsional):
 *   TTS_LENGTH_SCALE  kecepatan Piper, default 0.76 (makin kecil makin cepat)
 *   TTS_STYLE         ceria | robot_ring | robot_soft | robot_crush (default ceria)
 *   TTS_PITCH         faktor pitch, default 1.20
 *   TTS_SAY_QRIS      cara ucap QRIS, default "QRIS" (alternatif: "kris")
 *   TTS_SAY_BCA       cara ucap BCA, default "BCA" (alternatif: "be se a")
 *
 * Catatan: satu antrean (queue) supaya dua notifikasi tidak tumpang tindih.
 */

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = __dirname;
const PIPER_EXE = path.join(ROOT, "piper", ".venv", "Scripts", "piper.exe");
const PIPER_MODEL = path.join(ROOT, "piper", "id_ID-news_tts-medium.onnx");
const TMP_DIR = path.join(os.tmpdir(), "printer-server-tts");

const PYTHON_EXE = path.join(ROOT, "piper", ".venv", "Scripts", "python.exe");
const DSP_SCRIPT = path.join(ROOT, "tts_dsp.py");

// 1.0 = kecepatan normal; 0.76 = noticeably lebih cepat.
const LENGTH_SCALE = Number(process.env.TTS_LENGTH_SCALE || 0.76);
// Gaya suara: ceria (pitch +20% & EQ), atau varian robot.
const STYLE = String(process.env.TTS_STYLE || "ceria").trim();
const PITCH = Number(process.env.TTS_PITCH || 1.2);
// Cara ucap nama metode (model tidak selalu benar membaca singkatan).
const LABEL = {
  qris: process.env.TTS_SAY_QRIS || "QRIS",
  bca: process.env.TTS_SAY_BCA || "BCA",
  tunai: "tunai",
  cash: "tunai",
  transfer: "transfer",
  debit: "debit",
};

const SATUAN = [
  "nol", "satu", "dua", "tiga", "empat", "lima",
  "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas",
];

/** Angka -> kata Bahasa Indonesia (125000 -> "seratus dua puluh lima ribu"). */
function angkaKeKata(nilai) {
  let n = Math.round(Math.abs(Number(nilai) || 0));
  if (n < 12) return SATUAN[n];
  if (n < 20) return `${SATUAN[n - 10]} belas`;
  if (n < 100) {
    const sisa = n % 10;
    return `${SATUAN[Math.floor(n / 10)]} puluh${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  if (n < 200) {
    const sisa = n % 100;
    return `seratus${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  if (n < 1000) {
    const sisa = n % 100;
    return `${SATUAN[Math.floor(n / 100)]} ratus${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  if (n < 2000) {
    const sisa = n % 1000;
    return `seribu${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  if (n < 1e6) {
    const sisa = n % 1000;
    return `${angkaKeKata(Math.floor(n / 1000))} ribu${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  if (n < 1e9) {
    const sisa = n % 1e6;
    return `${angkaKeKata(Math.floor(n / 1e6))} juta${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  if (n < 1e12) {
    const sisa = n % 1e9;
    return `${angkaKeKata(Math.floor(n / 1e9))} miliar${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
  }
  const sisa = n % 1e12;
  return `${angkaKeKata(Math.floor(n / 1e12))} triliun${sisa ? ` ${angkaKeKata(sisa)}` : ""}`;
}

function rupiah(nilai) {
  return `${angkaKeKata(nilai)} rupiah`;
}

/** Kalimat notifikasi pembayaran kasir laundry. */
function buildPaymentSpeech({ total, metode, nama, cabang, kembalian } = {}) {
  const bagian = [];

  // Nama metode diucapkan sesuai peta LABEL (mis. "kris" untuk QRIS).
  const kunci = String(metode || "").trim().toLowerCase();
  const metodeKata = LABEL[kunci] || String(metode || "").trim();

  // Dibuat pendek: makin pendek kalimat, makin cepat kasir mendengar konfirmasinya.
  if (total !== undefined && total !== null && total !== "") {
    let kalimat = `Diterima ${metodeKata ? `${metodeKata} ` : ""}${rupiah(total)}`;
    if (kembalian !== undefined && Number(kembalian) > 0) {
      kalimat += `, kembalian ${rupiah(kembalian)}`;
    }
    bagian.push(kalimat);
  } else {
    bagian.push("Diterima pembayaran");
  }

  if (ada(nama)) bagian.push(`Terima kasih ${nama}`);
  if (ada(cabang)) bagian.push(`Cabang ${cabang}`);

  return `${bagian.join(". ")}.`;
}

function ada(v) {
  return v !== undefined && v !== null && String(v).trim() !== "";
}

function sanitize(teks) {
  return String(teks || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[*_`<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function ensureTmp() {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
}

let antrean = Promise.resolve();
let lastResult = null;

/** Jalankan piper untuk menghasilkan WAV. */
function synthesize(teks, file) {
  return new Promise((resolve, reject) => {
    const args = ["-m", PIPER_MODEL, "-f", file];
    if (LENGTH_SCALE !== 1.0) args.push("--length_scale", String(LENGTH_SCALE));

    const p = spawn(PIPER_EXE, args, { windowsHide: true });
    let stderr = "";
    p.stderr.on("data", (d) => { stderr += d.toString(); });
    p.stdout.on("data", () => {});
    p.on("error", (err) => reject(new Error(`piper tidak bisa dijalankan: ${err.message}`)));
    p.on("close", (code) => {
      if (code === 0 && fs.existsSync(file) && fs.statSync(file).size > 44) resolve();
      else reject(new Error(`piper gagal (exit ${code}): ${stderr.trim().slice(0, 200)}`));
    });

    p.stdin.write(teks);
    p.stdin.end();
  });
}

/** Olah WAV: pitch + EQ (+ efek robot) lewat tts_dsp.py. */
function shape(src, dst) {
  return new Promise((resolve, reject) => {
    const args = [DSP_SCRIPT, "--in", src, "--out", dst, "--style", STYLE, "--pitch", String(PITCH)];
    const p = spawn(PYTHON_EXE, args, { windowsHide: true });
    let stderr = "";
    p.stderr.on("data", (d) => { stderr += d.toString(); });
    p.stdout.on("data", () => {});
    p.on("error", (err) => reject(new Error(`DSP tidak bisa dijalankan: ${err.message}`)));
    p.on("close", (code) => {
      if (code === 0 && fs.existsSync(dst) && fs.statSync(dst).size > 44) resolve();
      else reject(new Error(`DSP gagal (exit ${code}): ${stderr.trim().slice(-200)}`));
    });
  });
}

/** Putar WAV sampai selesai (blocking sesuai durasi audio). */
function play(file) {
  return new Promise((resolve, reject) => {
    const cmd = `(New-Object Media.SoundPlayer '${file.replace(/'/g, "''")}').PlaySync()`;
    const p = spawn("powershell", ["-NoProfile", "-Command", cmd], { windowsHide: true });
    let stderr = "";
    p.stderr.on("data", (d) => { stderr += d.toString(); });
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`playback gagal (exit ${code}): ${stderr.trim().slice(0, 200)}`));
    });
  });
}

async function doSpeak(teks) {
  if (!fs.existsSync(PIPER_EXE) || !fs.existsSync(PIPER_MODEL)) {
    throw new Error("Piper belum siap: cek folder piper/.venv dan model id_ID-news_tts-medium.onnx");
  }

  const bersih = sanitize(teks);
  if (!bersih) throw new Error("Teks kosong");

  ensureTmp();
  const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const file = path.join(TMP_DIR, `tts-${stamp}.wav`);
  const shaped = path.join(TMP_DIR, `tts-${stamp}-${STYLE}.wav`);
  const mulai = Date.now();

  try {
    await synthesize(bersih, file);
    const selesaiSynth = Date.now();
    await shape(file, shaped);
    const selesaiDsp = Date.now();
    await play(shaped);
    lastResult = {
      text: bersih,
      file: shaped,
      style: STYLE,
      synth_ms: selesaiSynth - mulai,
      dsp_ms: selesaiDsp - selesaiSynth,
      total_ms: Date.now() - mulai,
      at: new Date().toISOString(),
    };
    return lastResult;
  } finally {
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (_) {}
    try { if (fs.existsSync(shaped)) fs.unlinkSync(shaped); } catch (_) {}
  }
}

/** Ucapkan teks (masuk antrean; janji selesai setelah audio selesai diputar). */
function speak(teks) {
  const job = antrean.then(() => doSpeak(teks));
  antrean = job.catch(() => {});
  return job;
}

function speakPayment(data) {
  return speak(buildPaymentSpeech(data));
}

function status() {
  return {
    ok: fs.existsSync(PIPER_EXE) && fs.existsSync(PIPER_MODEL),
    engine: "piper",
    model: "id_ID-news_tts-medium",
    piper: PIPER_EXE,
    model_path: PIPER_MODEL,
    length_scale: LENGTH_SCALE,
    style: STYLE,
    pitch: PITCH,
    label: LABEL,
    last: lastResult,
  };
}

module.exports = { speak, speakPayment, buildPaymentSpeech, angkaKeKata, rupiah, status };
