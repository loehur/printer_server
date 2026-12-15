// rawqueue.js - memilih jalur cetak: COM (printer serial/Bluetooth) atau queue Windows (printer USB).
//
// Mode COM   : copy /b "file" COMx  (cara lama, tidak berubah)
// Mode queue : kirim file biner ke queue Windows (POS-Server) mode RAW.
//              Jalur cepat tanpa PowerShell per nota:
//                1) printraw.exe  (EXE C# winspool, tanpa spawn PowerShell / Add-Type)
//                2) rawworker.ps1 (proses PowerShell tetap hidup, Add-Type sekali saat start)
//                3) printer-raw.ps1 (cara lama, PowerShell + Add-Type tiap cetak; cadangan terakhir)
//              Jalur 2 dipakai bila printraw.exe tidak ada / tidak bisa dijalankan (mis. diblok AV);
//              jalur 3 hanya bila worker gagal start SEBELUM perintah dikirim (tidak pernah
//              mengirim ulang setelah perintah sampai ke spooler, supaya tidak dobel cetak).
//
// Pemilihan otomatis saat start:
//   mode = config.PRINT_MODE || "auto"
//   auto -> pakai queue kalau queue (default "POS-Server") sudah terpasang.
// Bisa dipaksa lewat config.local.js:  PRINT_MODE: "com" | "queue"

const path = require("path");
const fs = require("fs");
const { exec, execFile, execFileSync, spawn } = require("child_process");

const PSPATH = path.join(__dirname, "printer-raw.ps1");
const WORKERPATH = path.join(__dirname, "rawworker.ps1");
const EXEPATH = path.join(__dirname, "printraw.exe");
const PS = "powershell.exe";
const PS_ARG = ["-NoProfile", "-ExecutionPolicy", "Bypass"];

let modeTerpilih = null; // "com" | "queue"
let queueTerpakai = null;
let alasan = "";
let jalurTerakhir = ""; // "exe" | "worker" | "ps1" | "com"
let exeTidakBisa = false;

// ---------- deteksi mode (sekali, saat start) ----------

function jalankanPs(perintah, timeout = 15000) {
  try {
    return execFileSync(PS, [...PS_ARG, "-Command", perintah], {
      timeout,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  } catch (e) {
    return "";
  }
}

function cekQueue(nama) {
  if (!nama) return false;
  const out = jalankanPs(`if (Get-Printer -Name '${nama.replace(/'/g, "''")}' -ErrorAction SilentlyContinue) { 'ADA' } else { 'TIDAK' }`);
  return out === "ADA";
}

function cekPortCom(nama) {
  if (!nama) return false;
  const bersih = String(nama).replace(":", "");
  const out = jalankanPs(
    `if (Get-CimInstance Win32_SerialPort -ErrorAction SilentlyContinue | Where-Object { $_.DeviceID -eq '${bersih.replace(/'/g, "''")}' }) { 'ADA' } else { 'TIDAK' }`
  );
  return out === "ADA";
}

/**
 * Tentukan mode cetak sekali saja (hasil di-cache).
 * @param {{ PORT_NAME?: string, PRINT_MODE?: string, PRINTER_QUEUE?: string }} config
 */
function pilihMode(config = {}) {
  if (modeTerpilih) return modeTerpilih;

  const diminta = String(config.PRINT_MODE || "auto").toLowerCase();
  const queueNama = config.PRINTER_QUEUE || "POS-Server";
  const port = config.PORT_NAME || "";

  if (diminta === "queue") {
    modeTerpilih = cekQueue(queueNama) ? "queue" : "com";
    alasan = modeTerpilih === "queue" ? `diminta queue '${queueNama}'` : `queue '${queueNama}' tidak ada, kembali ke COM`;
  } else if (diminta === "com") {
    modeTerpilih = "com";
    alasan = "diminta COM";
  } else {
    // Catatan: port COM1 selalu ada di PC bermotherboard, jadi "COM ada" bukan bukti
    // ada printer di situ. Yang lebih tepercaya: queue POS-Server hanya dibuat oleh
    // fitur perbaikan untuk printer USB. Jadi queue menang.
    if (cekQueue(queueNama)) {
      modeTerpilih = "queue";
      alasan = `queue '${queueNama}' terpasang (printer USB), COM '${port}' diabaikan`;
    } else {
      modeTerpilih = "com";
      alasan = `queue '${queueNama}' belum ada, pakai COM '${port}'`;
    }
  }

  queueTerpakai = modeTerpilih === "queue" ? queueNama : null;
  return modeTerpilih;
}

// ---------- pengiriman ke COM (lama) ----------

/**
 * Perintah shell untuk mengirim file biner ke printer, sesuai mode terpilih
 * (dipertahankan untuk kompatibilitas / tampilan perintah).
 */
function perintahCetak(filePath, config = {}) {
  const mode = pilihMode(config);
  if (mode === "queue") {
    const q = (config.PRINTER_QUEUE || "POS-Server").replace(/"/g, "");
    return `"${PS}" ${PS_ARG.join(" ")} -File "${PSPATH}" -Printer "${q}" -File "${filePath}"`;
  }
  return `copy /b "${filePath}" ${config.PORT_NAME || "COM1"}`;
}

function kirimCom(filePath, config = {}, timeout = 10000) {
  const port = config.PORT_NAME || "COM1";
  const cmd = `copy /b "${filePath}" ${port}`;
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`Gagal cetak ke ${port}: ${(stderr || "").trim() || error.message}`));
        return;
      }
      jalurTerakhir = "com";
      resolve((stdout || "").trim());
    });
  });
}

// ---------- pengiriman queue RAW: 1) EXE ----------

function kirimExe(printer, filePath, timeout) {
  return new Promise((resolve, reject) => {
    // execFile: tidak lewat cmd.exe, jadi tidak ada shell yang ikut start
    execFile(
      EXEPATH,
      ["-Printer", printer, "-File", filePath],
      { timeout, windowsHide: true, encoding: "utf8" },
      (error, stdout, stderr) => {
        const out = (stdout || "").trim();
        if (error) {
          const tidakJalan = ["ENOENT", "EACCES", "EPERM", "UNKNOWN"].includes(error.code);
          const e = new Error(out || (stderr || "").trim() || error.message);
          e.exeGagalJalan = tidakJalan;
          reject(e);
          return;
        }
        if (out.startsWith("OK:")) {
          jalurTerakhir = "exe";
          resolve(out);
        } else {
          reject(new Error(out || "printraw.exe gagal tanpa pesan"));
        }
      }
    );
  });
}

// ---------- pengiriman queue RAW: 2) worker PowerShell tetap hidup ----------

let worker = null; // { proc, printer, siapSelesai, penunggu, mati }
let rantaiKirim = Promise.resolve(); // satu perintah per waktu ke worker

function mulaiWorker(printer) {
  if (worker && worker.printer === printer && !worker.mati && worker.siapSelesai) {
    return Promise.resolve();
  }
  if (worker) {
    try { worker.proc.kill(); } catch (e) { /* abaikan */ }
    worker = null;
  }

  const proc = spawn(PS, [...PS_ARG, "-File", WORKERPATH, "-Printer", printer], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const w = {
    proc,
    printer,
    mati: false,
    siapSelesai: false,
    buffer: "",
    penunggu: [],
    onReady: null,
    onGagal: null,
  };

  const siap = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      w.mati = true;
      try { proc.kill(); } catch (e) { /* abaikan */ }
      reject(new Error("worker PowerShell lambat start"));
    }, 20000);
    w.onReady = () => { clearTimeout(timer); resolve(); };
    w.onGagal = (err) => { clearTimeout(timer); reject(err); };
  });
  siap.catch(() => { /* ditangani saat ada yang menunggu */ });

  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    w.buffer += chunk;
    let idx;
    while ((idx = w.buffer.indexOf("\n")) >= 0) {
      const line = w.buffer.slice(0, idx).replace(/\r$/, "").trim();
      w.buffer = w.buffer.slice(idx + 1);
      if (!line) continue;
      if (!w.siapSelesai) {
        if (line === "READY") {
          w.siapSelesai = true;
          if (w.onReady) w.onReady();
        }
        continue;
      }
      const p = w.penunggu.shift();
      if (p) p.sukses(line);
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", () => { /* pesan error dibaca dari baris ERR: di stdout */ });

  const gagalSemua = (err) => {
    w.mati = true;
    if (!w.siapSelesai && w.onGagal) w.onGagal(err);
    while (w.penunggu.length) w.penunggu.shift().gagal(err);
    if (worker === w) worker = null;
  };
  proc.on("error", (err) => gagalSemua(new Error("worker PowerShell tidak bisa start: " + err.message)));
  proc.on("exit", (code) => gagalSemua(new Error("worker PowerShell berhenti (kode " + code + ")")));

  worker = w;
  return siap;
}

function kirimWorker(printer, filePath, timeout) {
  const hasil = rantaiKirim.catch(() => {}).then(async () => {
    try {
      await mulaiWorker(printer);
    } catch (err) {
      const e = new Error(err.message);
      e.tahap = "siap"; // gagal sebelum perintah dikirim -> boleh jatuh ke printer-raw.ps1
      throw e;
    }
    const w = worker;
    if (!w || w.mati) {
      const e = new Error("worker PowerShell tidak tersedia");
      e.tahap = "siap";
      throw e;
    }
    return new Promise((resolve, reject) => {
      const p = {
        sukses: (line) => {
          clearTimeout(timer);
          if (line.startsWith("OK:")) {
            jalurTerakhir = "worker";
            resolve(line);
          } else {
            reject(new Error(line || "worker PowerShell gagal tanpa pesan"));
          }
        },
        gagal: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        const i = w.penunggu.indexOf(p);
        if (i >= 0) w.penunggu.splice(i, 1);
        w.mati = true;
        try { w.proc.kill(); } catch (e) { /* abaikan */ }
        if (worker === w) worker = null;
        reject(new Error(`Timeout: cetak melebihi ${Math.round(timeout / 1000)} detik (worker)`));
      }, timeout);
      w.penunggu.push(p);
      w.proc.stdin.write(filePath + "\n");
    });
  });
  rantaiKirim = hasil.catch(() => {});
  return hasil;
}

// ---------- pengiriman queue RAW: 3) cadangan lama (printer-raw.ps1) ----------

function kirimPs1(printer, filePath, timeout) {
  const cmd = `"${PS}" ${PS_ARG.join(" ")} -File "${PSPATH}" -Printer "${printer}" -File "${filePath}"`;
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
      const out = (stdout || "").trim();
      if (error) {
        reject(new Error(out || (stderr || "").trim() || error.message));
        return;
      }
      if (out.startsWith("OK:")) {
        jalurTerakhir = "ps1";
        resolve(out);
      } else {
        reject(new Error(out || "printer-raw.ps1 gagal tanpa pesan"));
      }
    });
  });
}

// ---------- pengiriman queue RAW utama ----------

async function kirimQueue(printer, filePath, timeout) {
  // 1) EXE cepat
  if (!exeTidakBisa && fs.existsSync(EXEPATH)) {
    try {
      return await kirimExe(printer, filePath, timeout);
    } catch (e) {
      if (!e.exeGagalJalan) throw e; // error printer sungguhan -> jangan kirim ulang
      exeTidakBisa = true;
      console.log("[INFO] printraw.exe tidak bisa dijalankan, pakai worker PowerShell:", e.message);
    }
  }

  // 2) worker PowerShell tetap hidup
  try {
    return await kirimWorker(printer, filePath, timeout);
  } catch (e) {
    if (e.tahap !== "siap") throw e; // sudah dikirim / timeout -> jangan kirim ulang
    console.log("[INFO] worker PowerShell tidak siap, pakai printer-raw.ps1:", e.message);
  }

  // 3) cadangan lama
  return kirimPs1(printer, filePath, timeout);
}

/**
 * Kirim satu file biner ESC/POS ke printer sesuai mode terpilih.
 * @param {string} filePath
 * @param {object} config
 * @param {number} timeoutMs
 * @returns {Promise<string>} baris hasil dari pengirim ("OK: ...")
 */
function kirim(filePath, config = {}, timeoutMs = 10000) {
  const mode = pilihMode(config);
  if (mode === "queue") {
    const q = (config.PRINTER_QUEUE || "POS-Server").replace(/"/g, "");
    return kirimQueue(q, filePath, timeoutMs);
  }
  return kirimCom(filePath, config, timeoutMs);
}

function ringkas(config = {}) {
  const mode = pilihMode(config);
  if (mode === "queue") {
    const q = (config.PRINTER_QUEUE || "POS-Server").replace(/"/g, "");
    const punyaExe = !exeTidakBisa && fs.existsSync(EXEPATH);
    return `queue '${q}' mode RAW via ${punyaExe ? "printraw.exe" : "worker PowerShell"}`;
  }
  return `COM ${config.PORT_NAME || "COM1"} (copy /b)`;
}

function status() {
  return {
    mode: modeTerpilih,
    queue: queueTerpakai,
    alasan,
    jalur: modeTerpilih === "queue" ? (jalurTerakhir || (fs.existsSync(EXEPATH) ? "exe" : "worker")) : "com",
    workerHidup: !!(worker && !worker.mati && worker.siapSelesai),
  };
}

module.exports = { pilihMode, perintahCetak, kirim, ringkas, status };
