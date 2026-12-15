/**
 * tts.js - Text-to-Speech Bahasa Indonesia (offline) untuk print server.
 *
 * Engine : Piper (rhasspy/piper) - MIT, jalan di CPU, tanpa internet.
 * Model  : id_ID-news_tts-medium (suara perempuan, 22.05 kHz) - MIT.
 * DSP    : tts_dsp.py (numpy) - pitch +EQ, cring kasir opsional.
 * Ducking: tts_play.ps1 - volume aplikasi lain dikecilkan saat notifikasi berbunyi.
 * Player : Windows Media.SoundPlayer (WAV 16-bit PCM) lewat PowerShell.
 *
 * Pemakaian:
 *   const tts = require("./tts");
 *   await tts.speak("Terima QRIS seratus dua puluh lima ribu rupiah.");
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

const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = __dirname;
// Dua bentuk pemasangan yang didukung:
//  - portable: piper/python.exe  (paket python embed + model, tanpa install apa pun)
//  - venv    : piper/.venv/Scripts/piper.exe  (hasil pip install piper-tts)
// Portable diutamakan karena tidak butuh Python terpasang di PC kasir.
const PORTABLE_PY = process.env.TTS_PORTABLE_PY || path.join(ROOT, "piper", "python.exe");
const PIPER_EXE = process.env.TTS_PIPER_EXE || path.join(ROOT, "piper", ".venv", "Scripts", "piper.exe");
const PIPER_MODEL = process.env.TTS_MODEL_PATH || path.join(ROOT, "piper", "id_ID-news_tts-medium.onnx");
const SETUP_SCRIPT = path.join(ROOT, "setup-tts.ps1");

// Dicek setiap kali dipakai: pemasangan bisa terjadi saat server sedang jalan.
function piperPortable() {
  return fs.existsSync(PORTABLE_PY);
}
// Modul CLI-nya bernama "piper_tts" (paket lama "piper" sudah tidak punya __main__).
function piperCmd() {
  return piperPortable() ? [PORTABLE_PY, "-m", "piper_tts"] : [PIPER_EXE];
}
function pythonForDsp() {
  return piperPortable() ? PORTABLE_PY : path.join(ROOT, "piper", ".venv", "Scripts", "python.exe");
}
const TMP_DIR = path.join(os.tmpdir(), "printer-server-tts");
const DSP_SCRIPT = path.join(ROOT, "tts_dsp.py");

// Proses Piper yang tetap hidup: model dimuat sekali (bukan tiap kalimat).
const WORKER_SCRIPT = path.join(ROOT, "piper_worker.py");
const WORKER_ON = String(process.env.TTS_WORKER || "1") !== "0" && fs.existsSync(WORKER_SCRIPT);

// Cache kalimat: WAV final (sesudah DSP) disimpan per teks. Teks yang sama
// (mis. nominal & metode yang berulang) langsung diputar tanpa sintesis.
const CACHE_DIR = process.env.TTS_CACHE_DIR || path.join(ROOT, "tts-cache");
const CACHE_ON = String(process.env.TTS_CACHE || "1") !== "0";
const CACHE_MAX = Number(process.env.TTS_CACHE_MAX || 500);

// Mode "kata": kalimat disusun dari bank potongan WAV (tts-kata/) - tanpa Python/
// Piper sama sekali saat jalan. Suara per kata jelas, jeda 40 ms, super cepat.
// TTS_MODE=piper memaksa cara lama (Piper penuh per kalimat).
const MODE = String(process.env.TTS_MODE || "kata").trim().toLowerCase();
const KATA_DIR = path.join(ROOT, "tts-kata");
const KATA_JEDA_MS = Number(process.env.TTS_KATA_JEDA_MS || 40);
const KATA_INTRO = String(process.env.TTS_KATA_INTRO || "1") !== "0";

// 1.0 = kecepatan normal; 1.20 = pelan-natural (varian X2, disukai user).
const LENGTH_SCALE = Number(process.env.TTS_LENGTH_SCALE || 1.2);
// Gaya suara: ceria (pitch naik & EQ), atau varian robot.
const STYLE = String(process.env.TTS_STYLE || "ceria").trim();
const PITCH = Number(process.env.TTS_PITCH || 1.17);
// Noise generator Piper diturunkan supaya suara tidak "gemetar" (0.667/0.8 = bawaan).
const NOISE_SCALE = Number(process.env.TTS_NOISE_SCALE || 0.4);
const NOISE_W = Number(process.env.TTS_NOISE_W || 0.55);
// Lowpass di ujung atas untuk membuang gesekan hasil resampling (0 = mati).
const SMOOTH_HZ = Number(process.env.TTS_SMOOTH || 8000);
// Bunyi kasir "cring" sebelum kalimat.
const INTRO = String(process.env.TTS_INTRO || "1") !== "0";
const INTRO_GAIN = Number(process.env.TTS_INTRO_GAIN || 0.75);
// Ducking: volume APLIKASI LAIN (Chrome/YouTube/Spotify) dikecilkan, bukan volume
// master - supaya notifikasi kita tetap terdengar penuh.
const DUCK = String(process.env.TTS_DUCK || "1") !== "0";
// 1 = suara aplikasi lain dihilangkan total (mute), 0 = hanya dikecilkan ke DUCK_LEVEL.
const DUCK_MUTE = String(process.env.TTS_DUCK_MUTE || "1") !== "0";
const DUCK_LEVEL = Number(process.env.TTS_DUCK_LEVEL || 0.30);
const DUCK_DOWN_MS = Number(process.env.TTS_DUCK_DOWN_MS || 220);
const DUCK_UP_MS = Number(process.env.TTS_DUCK_UP_MS || 1500);
// Jeda setelah audio lain dimatikan, sebelum notifikasi diputar (ms).
const DUCK_PRE_MS = Number(process.env.TTS_DUCK_PRE_MS || 1000);
const DUCK_LOG = process.env.TTS_DUCK_LOG || "";
const PLAY_SCRIPT = path.join(ROOT, "tts_play.ps1");
// Piper harus bicara lebih lambat sebesar faktor pitch, karena DSP hanya
// meng-resample (tanpa time-stretch) agar tidak muncul artefak metalik.
const PIPER_LENGTH_SCALE = LENGTH_SCALE * PITCH;
// Cara ucap nama metode (model tidak selalu benar membaca singkatan).
const LABEL = {
  // "QRIS" dibaca mesin suara sebagai huruf Inggris (ku-er-i-es), kasir menyebut "Kris".
  // "BCA" ditulis sebagai huruf terpisah "B C A": espeak (Piper) membacanya
  // "be ce a" (vokal e jelas), sedangkan "Beh" membuat bunyi "beh" (ada h).
  qris: process.env.TTS_SAY_QRIS || "Kris",
  bca: process.env.TTS_SAY_BCA || "B C A",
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
    let kalimat = `Terima ${metodeKata ? `${metodeKata} ` : ""}${rupiah(total)}`;
    if (kembalian !== undefined && Number(kembalian) > 0) {
      kalimat += `, kembalian ${rupiah(kembalian)}`;
    }
    bagian.push(kalimat);
  } else {
    bagian.push("Pembayaran diterima");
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

// Status pemasangan otomatis (dipakai /tts/status dan log server).
const setupState = {
  state: "idle", // idle | ready | running | failed
  started_at: null,
  finished_at: null,
  error: null,
  log: [],
};

// Cek modul piper_tts benar-benar bisa diimpor. Folder piper bisa ADA tetapi
// isinya tidak lengkap (ekstraksi terputus / dikarantina antivirus) -> piper
// gagal dengan traceback runpy "No module named piper_tts".
let cekModulCache = { at: 0, ok: null };
function moduleOk() {
  if (!piperPortable()) return true; // venv: biar diputuskan oleh keberadaan exe
  const sekarang = Date.now();
  if (cekModulCache.ok !== null && sekarang - cekModulCache.at < 30000) {
    return cekModulCache.ok;
  }
  // Penting: pakai env yang sama dengan sintesis. Di PC yang butuh
  // OPENBLAS_CORETYPE, impor tanpa env akan gagal dan mesin suara dianggap
  // tidak siap walau pemasangannya sudah berhasil.
  const r = spawnSync(PORTABLE_PY, ["-c", "import piper_tts"], {
    timeout: 20000,
    windowsHide: true,
    env: envPy(),
  });
  cekModulCache = { at: sekarang, ok: r.status === 0 };
  return cekModulCache.ok;
}

// onnxruntime butuh runtime Visual C++ (msvcp140/vcruntime140). PC kasir yang
// belum pernah memasang aplikasi C++ tidak punya DLL ini di System32, sehingga
// "import onnxruntime" gagal dengan "DLL load failed". Kita bawa DLL-nya di
// folder dlls\ dan salin ke piper\ (app-local), jadi tidak perlu installer VC++.
const DLL_WAJIB = [
  "msvcp140.dll",
  "msvcp140_1.dll",
  "msvcp140_2.dll",
  "concrt140.dll",
  "vcruntime140.dll",
  "vcruntime140_1.dll",
];
const DLL_SUMBER = path.join(ROOT, "dlls");

function pastikanDllMsvc() {
  if (!piperPortable()) return { disalin: [], kurang: [] };
  const disalin = [];
  const kurang = [];
  for (const nama of DLL_WAJIB) {
    const target = path.join(ROOT, "piper", nama);
    if (fs.existsSync(target)) continue;
    const sumber = path.join(DLL_SUMBER, nama);
    if (!fs.existsSync(sumber)) {
      kurang.push(nama);
      continue;
    }
    try {
      fs.copyFileSync(sumber, target);
      disalin.push(nama);
    } catch (e) {
      kurang.push(nama);
    }
  }
  if (disalin.length) {
    console.log("+ DLL runtime C++ disalin ke folder piper: " + disalin.join(", "));
    invalidasiCekModul();
  }
  return { disalin, kurang };
}

function invalidasiCekModul() {
  cekModulCache = { at: 0, ok: null };
  if (typeof diagCache !== "undefined") diagCache = { at: 0, hasil: null };
}

function piperReady() {
  const engineOk = piperPortable() ? moduleOk() : fs.existsSync(PIPER_EXE);
  return engineOk && fs.existsSync(PIPER_MODEL);
}

// Cek ulang tanpa memakai cache: dipakai tepat setelah pemasangan selesai,
// karena hasil "rusak" beberapa detik sebelumnya masih tersimpan.
function piperReadyFresh() {
  invalidasiCekModul();
  const engineOk = piperPortable() ? moduleOk() : fs.existsSync(PIPER_EXE);
  return engineOk && fs.existsSync(PIPER_MODEL);
}

// Jalankan pemeriksaan impor dan simpan pesan kesalahannya. Bedanya penting:
// "No module named" = file paket tidak ada (ekstraksi/karantina),
// "DLL load failed" = runtime Visual C++ kurang, bukan paketnya rusak.
let diagCache = { at: 0, hasil: null };
function moduleDiagnosa() {
  const sekarang = Date.now();
  if (diagCache.hasil && sekarang - diagCache.at < 15000) return diagCache.hasil;

  if (!piperPortable()) {
    const hasil = { ok: fs.existsSync(PIPER_EXE), error: null, files: 0, versi: null };
    diagCache = { at: sekarang, hasil };
    return hasil;
  }

  const r = spawnSync(PORTABLE_PY, ["-c", "import piper_tts, sys; print(sys.version.split()[0])"], {
    timeout: 25000,
    windowsHide: true,
    encoding: "utf8",
    env: envPy(),
  });
  const galat = String(r.stderr || "").trim().split(/\r?\n/).filter(Boolean).pop() || null;
  let jumlah = 0;
  let adaPaket = false;
  try {
    const sp = path.join(ROOT, "piper", "Lib", "site-packages");
    jumlah = fs.readdirSync(sp).length;
    adaPaket = fs.existsSync(path.join(sp, "piper_tts"));
  } catch (_) {}

  const hasil = {
    ok: r.status === 0,
    error: galat,
    files: jumlah,
    paketAda: adaPaket,
    versi: r.status === 0 ? String(r.stdout || "").trim() : null,
  };
  diagCache = { at: sekarang, hasil };
  return hasil;
}

pastikanDllMsvc();

// Rincian apa yang kurang, supaya pesan gagal tidak menyesatkan.
function diagnosaPiper() {
  const kurang = [];
  if (!piperPortable() && !fs.existsSync(PIPER_EXE)) kurang.push("python/piper.exe tidak ada");
  if (piperPortable()) {
    const d = moduleDiagnosa();
    if (!d.ok) {
      kurang.push("impor piper_tts gagal" + (d.error ? ": " + d.error : "") +
        (!d.paketAda ? " (folder piper_tts tidak ada - ekstraksi tidak lengkap atau dikarantina antivirus)" : ""));
    }
  }
  if (!fs.existsSync(PIPER_MODEL)) kurang.push("model suara .onnx tidak ada");
  return kurang.length ? kurang.join(", ") : "semua komponen ada";
}

// Pindahkan folder piper yang rusak (bukan dihapus) supaya bisa diperiksa,
// lalu biarkan setup-tts.ps1 memasang ulang.
function singkirkanPiperRusak() {
  matikanWorker();
  const dir = path.join(ROOT, "piper");
  if (!fs.existsSync(dir)) return null;
  const tujuan = path.join(ROOT, `piper.rusak-${Date.now()}`);
  try {
    fs.renameSync(dir, tujuan);
    invalidasiCekModul();
    console.log(`PERINGATAN: Folder piper tidak lengkap, dipindah ke ${path.basename(tujuan)}`);
    return tujuan;
  } catch (e) {
    console.warn("PERINGATAN: Gagal memindahkan folder piper:", e.message);
    return null;
  }
}

/**
 * Pastikan mesin TTS tersedia. Kalau belum, jalankan setup-tts.ps1 sekali
 * (unduh model 61 MB + venv Python). Dipanggil server saat start, jadi PC
 * cabang yang baru `git pull` langsung memasang sendiri tanpa langkah manual.
 */
function ensureReady() {
  if (piperReady()) {
    setupState.state = "ready";
    return Promise.resolve(true);
  }
  if (setupState.state === "running") return Promise.resolve(false);
  // Folder ada tetapi tidak bisa dipakai. Jangan buru-buru dihapus: kalau python dan
  // modelnya ada, penyebabnya biasanya hal lain (runtime DLL / deteksi CPU) dan setup
  // masih bisa memperbaikinya tanpa mengunduh 134 MB lagi. Hapus hanya kalau komponen
  // intinya memang tidak ada.
  const dirPiper = path.join(ROOT, "piper");
  if (fs.existsSync(dirPiper)) {
    const adaPython = fs.existsSync(path.join(dirPiper, "python.exe"));
    const adaModel = fs.existsSync(PIPER_MODEL);
    if (!adaPython || !adaModel) {
      singkirkanPiperRusak();
    } else {
      console.log(" Folder piper ada tetapi impor gagal - mencoba perbaikan tanpa unduh ulang.");
    }
  }
  if (!fs.existsSync(SETUP_SCRIPT)) {
    setupState.state = "failed";
    setupState.error = "setup-tts.ps1 tidak ditemukan";
    return Promise.resolve(false);
  }

  setupState.state = "running";
  setupState.started_at = new Date().toISOString();
  setupState.error = null;
  setupState.log = [];
  console.log("TTS belum terpasang - mengunduh paket mesin suara (sekali saja, ~134 MB)...");

  return new Promise((resolve) => {
    const p = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SETUP_SCRIPT],
      { windowsHide: true }
    );
    const catat = (buf) => {
      const baris = buf.toString().split(/\r?\n/).filter(Boolean);
      for (const b of baris) {
        setupState.log.push(b.trim());
        console.log("   [tts-setup]", b.trim());
      }
      if (setupState.log.length > 40) setupState.log = setupState.log.slice(-40);
    };
    p.stdout.on("data", catat);
    p.stderr.on("data", catat);
    p.on("error", (err) => {
      setupState.state = "failed";
      setupState.error = err.message;
      setupState.finished_at = new Date().toISOString();
      resolve(false);
    });
    p.on("close", (code) => {
      setupState.finished_at = new Date().toISOString();
      if (code === 0) pastikanDllMsvc();
      if (code === 0 && piperReadyFresh()) {
        setupState.state = "ready";
        console.log("TTS siap dipakai.");
        resolve(true);
      } else {
        const rinci = diagnosaPiper();
        setupState.state = "failed";
        setupState.error = `setup keluar dengan kode ${code} (${rinci})`;
        console.warn("PERINGATAN: TTS gagal dipasang:", setupState.error);
        resolve(false);
      }
    });
  });
}

/**
 * Paksa pasang ulang mesin suara: pindahkan folder piper yang ada, lalu jalankan
 * setup-tts.ps1. Dipakai endpoint POST /tts/repair saat mesin suara rusak.
 */
async function repair() {
  matikanWorker();
  singkirkanPiperRusak();
  invalidasiCekModul();
  setupState.state = "idle";
  return ensureReady();
}

// OpenBLAS menebak jenis CPU saat mulai. Di sebagian PC/VM (sering di klien tipis)
// tebakannya salah sehingga numpy gagal inisialisasi: "DLL initialization routine
// failed". setup-tts.ps1 mencoba beberapa nilai OPENBLAS_CORETYPE dan menyimpan
// yang berhasil di piper/coretype.txt.
function coretypeTerpilih() {
  try {
    const v = fs.readFileSync(path.join(ROOT, "piper", "coretype.txt"), "utf8").trim();
    return v || null;
  } catch (_) {
    return null;
  }
}

function envPy() {
  const ct = coretypeTerpilih();
  if (!ct) return process.env;
  return { ...process.env, OPENBLAS_CORETYPE: ct };
}

/** Jalankan piper untuk menghasilkan WAV. */
function synthesize(teks, file) {
  return new Promise((resolve, reject) => {
    const args = [
      ...piperCmd().slice(1),
      "-m", PIPER_MODEL,
      "-f", file,
      "--length_scale", String(PIPER_LENGTH_SCALE),
      "--noise_scale", String(NOISE_SCALE),
      "--noise_w_scale", String(NOISE_W),
    ];

    const p = spawn(piperCmd()[0], args, { windowsHide: true, env: envPy() });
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

// ---------- Proses Piper tetap hidup ----------
let worker = null;
let workerSiap = null;      // Promise yang selesai saat worker mencetak {"ready":true}
let workerPending = null;   // {resolve, reject} untuk satu permintaan yang sedang jalan
let workerOffSampai = 0;    // jeda sebelum mencoba lagi setelah worker gagal

function matikanWorker() {
  const w = worker;
  worker = null;
  workerSiap = null;
  if (workerPending) {
    const p = workerPending;
    workerPending = null;
    p.reject(new Error("worker piper dihentikan"));
  }
  if (w) { try { w.kill(); } catch (_) {} }
}

function mulaiWorker() {
  if (workerSiap && worker && !worker.killed) return workerSiap;
  workerSiap = new Promise((resolve, reject) => {
    const w = spawn(piperCmd()[0], [WORKER_SCRIPT, PIPER_MODEL], {
      windowsHide: true,
      env: envPy(),
    });
    worker = w;
    let buf = "";
    let siap = false;
    let stderr = "";
    const tolak = (err) => {
      if (worker === w) { worker = null; workerSiap = null; }
      if (!siap) { siap = true; reject(err); }
      if (workerPending) {
        const p = workerPending;
        workerPending = null;
        p.reject(err);
      }
    };
    w.stderr.on("data", (d) => { stderr += d.toString(); });
    w.stdout.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.error && !siap) { tolak(new Error(msg.error)); return; }
        if (msg.ready && !siap) { siap = true; resolve(w); return; }
        if (!msg.ready && workerPending) {
          const p = workerPending;
          workerPending = null;
          if (msg.ok) p.resolve(msg);
          else p.reject(new Error(msg.error || "piper gagal"));
        }
      }
    });
    w.on("error", (err) => tolak(new Error(`worker piper tidak bisa dijalankan: ${err.message}`)));
    w.on("exit", (code) => {
      if (!siap || worker === w) {
        tolak(new Error(`worker piper berhenti (exit ${code}) ${stderr.trim().slice(-200)}`));
      }
    });
  });
  return workerSiap;
}

async function synthesizeWorker(teks, file) {
  const w = await mulaiWorker();
  await new Promise((resolve, reject) => {
    const req = {};
    const timer = setTimeout(() => {
      if (workerPending === req) {
        workerPending = null;
        reject(new Error("piper timeout 30 detik"));
        matikanWorker();
      }
    }, 30000);
    req.resolve = (msg) => { clearTimeout(timer); resolve(msg); };
    req.reject = (err) => { clearTimeout(timer); reject(err); };
    workerPending = req;
    try {
      w.stdin.write(JSON.stringify({
        text: teks,
        out: file,
        length_scale: PIPER_LENGTH_SCALE,
        noise_scale: NOISE_SCALE,
        noise_w_scale: NOISE_W,
      }) + "\n");
    } catch (e) {
      clearTimeout(timer);
      workerPending = null;
      reject(e);
    }
  });
  if (!(fs.existsSync(file) && fs.statSync(file).size > 44)) {
    throw new Error("piper tidak menghasilkan audio");
  }
}

// Pakai worker bila bisa; kalau worker bermasalah, jatuh ke spawn per kalimat.
async function synthesizeCerdas(teks, file) {
  if (WORKER_ON && Date.now() >= workerOffSampai) {
    try {
      await synthesizeWorker(teks, file);
      return "worker";
    } catch (e) {
      matikanWorker();
      workerOffSampai = Date.now() + 60000;
      console.log("PERINGATAN: worker piper gagal (" + e.message + "), pakai cara lama 60 detik.");
    }
  }
  await synthesize(teks, file);
  return "spawn";
}

// ---------- Cache kalimat ----------
function sidikKata() {
  try {
    const a = fs.statSync(path.join(KATA_DIR, "terima.wav"));
    const b = fs.statSync(path.join(KATA_DIR, "bca.wav"));
    return `${a.size}-${Math.round(a.mtimeMs)}-${b.size}-${Math.round(b.mtimeMs)}`;
  } catch (_) { return "-"; }
}

function kunciCache(teks) {
  const bahan = JSON.stringify([teks, MODE, KATA_JEDA_MS, KATA_INTRO, sidikKata(), STYLE, PITCH, LENGTH_SCALE, NOISE_SCALE, NOISE_W, SMOOTH_HZ, INTRO, INTRO_GAIN]);
  return crypto.createHash("sha1").update(bahan).digest("hex");
}

function ambilCache(teks) {
  if (!CACHE_ON) return null;
  const f = path.join(CACHE_DIR, kunciCache(teks) + ".wav");
  try {
    if (fs.statSync(f).size > 44) return f;
  } catch (_) {}
  return null;
}

function simpanCache(teks, shaped) {
  if (!CACHE_ON) return;
  try {
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
    const f = path.join(CACHE_DIR, kunciCache(teks) + ".wav");
    if (!fs.existsSync(f)) fs.copyFileSync(shaped, f);
    rapikanCache();
  } catch (_) {}
}

function rapikanCache() {
  try {
    const nama = fs.readdirSync(CACHE_DIR).filter((n) => n.endsWith(".wav"));
    if (nama.length <= CACHE_MAX) return;
    const info = nama.map((n) => {
      const f = path.join(CACHE_DIR, n);
      let m = 0;
      try { m = fs.statSync(f).mtimeMs; } catch (_) {}
      return { f, m };
    });
    info.sort((a, b) => a.m - b.m);
    for (const x of info.slice(0, info.length - CACHE_MAX)) {
      try { fs.unlinkSync(x.f); } catch (_) {}
    }
  } catch (_) {}
}

// ---------- Mode kata: bank potongan WAV (tts-kata/) ----------
function kataSiap() {
  try {
    return fs.existsSync(path.join(KATA_DIR, "terima.wav")) &&
      fs.existsSync(path.join(KATA_DIR, "bca.wav")) &&
      (!KATA_INTRO || fs.existsSync(path.join(KATA_DIR, "_intro.wav")));
  } catch (_) {
    return false;
  }
}

/** Baca WAV PCM 16-bit mono -> { sr, data }. Null kalau format tidak didukung. */
function bacaWavPcm(file) {
  let b;
  try { b = fs.readFileSync(file); } catch (_) { return null; }
  if (b.length < 44 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") return null;
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= b.length) {
    const id = b.toString("ascii", pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    if (id === "fmt " && pos + 24 <= b.length) {
      fmt = {
        audio: b.readUInt16LE(pos + 8),
        ch: b.readUInt16LE(pos + 10),
        sr: b.readUInt32LE(pos + 12),
        bits: b.readUInt16LE(pos + 22),
      };
    } else if (id === "data") {
      data = b.subarray(pos + 8, Math.min(b.length, pos + 8 + size));
    }
    pos += 8 + size + (size % 2);
  }
  if (!fmt || !data || fmt.audio !== 1 || fmt.ch !== 1 || fmt.bits !== 16) return null;
  return { sr: fmt.sr, data };
}

/** "Terima B C A seratus ribu rupiah." -> ["terima","bca","seratus","ribu","rupiah"] */
function tokenKata(teks) {
  let t = String(teks || "").toLowerCase().replace(/\bb\s+c\s+a\b/g, " bca ");
  t = t.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.split(" ") : [];
}

/** Susun kalimat dari potongan. Null kalau ada kata yang tidak ada bank-nya. */
function susunKata(teks, tujuan) {
  const token = tokenKata(teks);
  if (!token.length) return null;
  const pieces = [];
  let sr = 0;
  for (const tk of token) {
    if (!/^[a-z]+$/.test(tk)) return null; // angka mentah: jangan diterka
    const w = bacaWavPcm(path.join(KATA_DIR, tk + ".wav"));
    if (!w) return null;
    if (!sr) sr = w.sr;
    if (w.sr !== sr) return null;
    pieces.push(w.data);
  }
  let intro = null;
  if (KATA_INTRO) {
    intro = bacaWavPcm(path.join(KATA_DIR, "_intro.wav"));
    if (!intro || intro.sr !== sr) return null;
  }
  const jeda = (ms) => Buffer.alloc(Math.max(1, Math.round((sr * ms) / 1000)) * 2);
  const bagian = [];
  if (intro) { bagian.push(intro.data); bagian.push(jeda(60)); }
  pieces.forEach((d, i) => {
    if (i) bagian.push(jeda(KATA_JEDA_MS));
    bagian.push(d);
  });
  const pcm = Buffer.concat(bagian);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(tujuan, Buffer.concat([h, pcm]));
  return { sr, potongan: pieces.length, durasi_ms: Math.round(pcm.length / 2 / sr * 1000) };
}

function modeUcap() {
  if (MODE !== "piper" && kataSiap()) return "kata";
  if (piperReady()) return "piper";
  return null;
}

function siapUcap() {
  return !!modeUcap();
}

process.on("exit", () => { try { if (worker) worker.kill(); } catch (_) {} });

/** Olah WAV: pitch + EQ (+ efek robot) lewat tts_dsp.py. */
function shape(src, dst) {
  return new Promise((resolve, reject) => {
    const args = [
      DSP_SCRIPT,
      "--in", src,
      "--out", dst,
      "--style", STYLE,
      "--pitch", String(PITCH),
      "--smooth", String(SMOOTH_HZ),
    ];
    if (INTRO) args.push("--intro", "--intro-gain", String(INTRO_GAIN));
    const p = spawn(pythonForDsp(), args, { windowsHide: true, env: envPy() });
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

/** Putar WAV sampai selesai (blocking sesuai durasi audio), dengan ducking volume. */
function play(file) {
  return new Promise((resolve, reject) => {
    const pakaiSkrip = fs.existsSync(PLAY_SCRIPT);
    const args = pakaiSkrip
      ? [
          "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PLAY_SCRIPT,
          "-Wav", file,
          "-Duck", DUCK ? "1" : "0",
          "-Mute", DUCK_MUTE ? "1" : "0",
          "-Level", String(DUCK_LEVEL),
          "-DownMs", String(DUCK_DOWN_MS),
          "-UpMs", String(DUCK_UP_MS),
          "-PreMs", String(DUCK_PRE_MS),
        ]
      : ["-NoProfile", "-Command", `(New-Object Media.SoundPlayer '${file.replace(/'/g, "''")}').PlaySync()`];
    if (pakaiSkrip && DUCK_LOG) args.push("-LogFile", DUCK_LOG);

    const p = spawn("powershell", args, { windowsHide: true });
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
  const bersih = sanitize(teks);
  if (!bersih) throw new Error("Teks kosong");
  if (!siapUcap()) {
    throw new Error(
      "Mesin TTS belum siap: bank kata (tts-kata) tidak ada dan Piper belum terpasang"
    );
  }

  // Kalimat yang teksnya sama persis (nominal + metode berulang) -> putar
  // WAV cache, tanpa sintesis/DSP sama sekali.
  const mulai = Date.now();
  const dariCache = ambilCache(bersih);
  if (dariCache) {
    await play(dariCache);
    lastResult = {
      text: bersih,
      file: dariCache,
      style: STYLE,
      cached: true,
      synth_ms: 0,
      dsp_ms: 0,
      total_ms: Date.now() - mulai,
      at: new Date().toISOString(),
    };
    return lastResult;
  }

  ensureTmp();
  const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const file = path.join(TMP_DIR, `tts-${stamp}.wav`);
  const shaped = path.join(TMP_DIR, `tts-${stamp}-${STYLE}.wav`);

  // Mode kata: susun dari potongan WAV. Tidak ada Python/Piper yang dijalankan.
  if (MODE !== "piper" && kataSiap()) {
    const fileKata = path.join(TMP_DIR, `tts-kata-${stamp}.wav`);
    const hasilKata = susunKata(bersih, fileKata);
    if (hasilKata) {
      try {
        simpanCache(bersih, fileKata);
        await play(fileKata);
        lastResult = {
          text: bersih,
          file: fileKata,
          style: "kata",
          cached: false,
          cara: "kata",
          potongan: hasilKata.potongan,
          synth_ms: 0,
          dsp_ms: 0,
          total_ms: Date.now() - mulai,
          at: new Date().toISOString(),
        };
        return lastResult;
      } finally {
        try { if (fs.existsSync(fileKata)) fs.unlinkSync(fileKata); } catch (_) {}
      }
    }
    // Ada kata di luar bank: kalau Piper tidak ada, gagal dengan jelas.
    if (!piperReady()) {
      throw new Error("Kata tidak ada di bank tts-kata dan Piper belum terpasang: " + bersih.slice(0, 80));
    }
  }

  try {
    const cara = await synthesizeCerdas(bersih, file);
    const selesaiSynth = Date.now();
    await shape(file, shaped);
    const selesaiDsp = Date.now();
    simpanCache(bersih, shaped);
    await play(shaped);
    lastResult = {
      text: bersih,
      file: shaped,
      style: STYLE,
      cached: false,
      cara,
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
    ok: siapUcap(),
    mode: modeUcap(),
    kata_siap: kataSiap(),
    kata_dir: KATA_DIR,
    kata_jeda_ms: KATA_JEDA_MS,
    kata_intro: KATA_INTRO,
    mode_set: MODE,
    // Kalau mesin sudah ada, laporkan "ready" walau bootstrap tidak pernah dipanggil.
    setup: piperReady() ? { ...setupState, state: "ready" } : setupState,
    engine: modeUcap() === "kata" ? "kata" : "piper",
    model: "id_ID-news_tts-medium",
    piper: piperPortable() ? PORTABLE_PY : PIPER_EXE,
    portable: piperPortable(),
    diag: moduleDiagnosa(),
    model_path: PIPER_MODEL,
    length_scale: LENGTH_SCALE,
    piper_length_scale: PIPER_LENGTH_SCALE,
    style: STYLE,
    pitch: PITCH,
    noise_scale: NOISE_SCALE,
    noise_w: NOISE_W,
    smooth_hz: SMOOTH_HZ,
    intro: INTRO,
    intro_gain: INTRO_GAIN,
    duck: DUCK,
    duck_mute: DUCK_MUTE,
    duck_level: DUCK_LEVEL,
    duck_down_ms: DUCK_DOWN_MS,
    duck_up_ms: DUCK_UP_MS,
    duck_pre_ms: DUCK_PRE_MS,
    label: LABEL,
    worker: WORKER_ON,
    worker_aktif: !!(worker && !worker.killed),
    cache: CACHE_ON,
    cache_dir: CACHE_DIR,
    cache_max: CACHE_MAX,
    last: lastResult,
  };
}

module.exports = {
  speak,
  speakPayment,
  buildPaymentSpeech,
  angkaKeKata,
  rupiah,
  status,
  modeUcap,
  siapUcap,
  kataSiap,
  ensureReady,
  piperReady,
  piperReadyFresh,
  repair,
};
