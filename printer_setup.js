// printer_setup.js - deteksi & perbaikan konfigurasi printer Windows.
//
// Cara kerja:
//  - detect : jalankan printer-setup.ps1 -Action detect (tidak butuh admin) -> JSON
//  - repair : jalankan skrip yang sama dengan hak Administrator (UAC sekali),
//             hasil ditulis ke file sementara karena proses elevated tidak mewarisi stdout
//  - test   : kirim ESC/POS mentah (RAW) ke queue, sebagai bukti printer benar-benar hidup
//
// Yang ditangani: nama port USB yang tidak perlu dicari manual (dibaca dari
// DeviceParameters perangkat), queue yang menunjuk port mati / sedang dihapus,
// driver "Generic / Text Only" (cukup untuk cetak RAW, tanpa rendering).

const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFile } = require("child_process");

const ROOT = path.dirname(__filename);
const SCRIPT = path.join(ROOT, "printer-setup.ps1");
const QUEUE_DEFAULT = process.env.PRINTER_QUEUE || "POS-Server";

const PS = "powershell.exe";
const PS_ARGS = ["-NoProfile", "-ExecutionPolicy", "Bypass"];

function jalankan(args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile(PS, [...PS_ARGS, "-File", SCRIPT, ...args], { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !stdout) {
        return reject(new Error((stderr || err.message || "").trim()));
      }
      const baris = String(stdout || "")
        .split(/\r?\n/)
        .find((l) => l.trim().startsWith("RESULT:"));
      if (!baris) {
        return reject(new Error("Skrip tidak mengembalikan hasil. " + (stderr || "").trim().slice(0, 200)));
      }
      try {
        resolve(JSON.parse(baris.replace(/^\s*RESULT:\s*/, "")));
      } catch (e) {
        reject(new Error("Hasil skrip tidak valid: " + e.message));
      }
    });
  });
}

async function detect() {
  const hasil = await jalankan(["-Action", "detect", "-PrinterName", QUEUE_DEFAULT]);
  hasil.queueDefault = QUEUE_DEFAULT;
  return hasil;
}

// Proses elevated: stdout tidak kembali ke induk, jadi hasil dibaca dari file.
async function repair(opsi = {}) {
  const queue = opsi.printer || QUEUE_DEFAULT;
  const out = path.join(os.tmpdir(), `printer-repair-${Date.now()}.json`);

  const argumen = ["-Action", "repair", "-PrinterName", queue, "-OutFile", out];
  if (opsi.port) argumen.push("-PortName", String(opsi.port));
  argumen.push("-Test", opsi.test === false ? "0" : "1");
  argumen.push("-SetDefault", opsi.setDefault ? "1" : "0");

  const daftarArg = [...PS_ARGS, "-File", SCRIPT, ...argumen]
    .map((a) => `'${String(a).replace(/'/g, "''")}'`)
    .join(",");

  const perintah = `$p = Start-Process -FilePath '${PS}' -Verb RunAs -Wait -PassThru -ArgumentList ${daftarArg}; exit $p.ExitCode`;

  await new Promise((resolve, reject) => {
    execFile(PS, ["-NoProfile", "-Command", perintah], { timeout: 180000, windowsHide: true }, (err) => {
      // err muncul kalau UAC dibatalkan (kode 1223). Biarkan ditangani di bawah.
      resolve(err ? err : null);
    });
  }).then((err) => {
    if (err && !fs.existsSync(out)) {
      const pesan = String(err.message || "");
      if (/1223|cancel/i.test(pesan)) {
        throw new Error("Izin Administrator dibatalkan. Perbaikan tidak dijalankan.");
      }
    }
  });

  if (!fs.existsSync(out)) {
    throw new Error("Perbaikan tidak menghasilkan laporan. Kemungkinan izin Administrator ditolak.");
  }
  const isi = fs.readFileSync(out, "utf8");
  try {
    fs.unlinkSync(out);
  } catch (_) {}
  const hasil = JSON.parse(isi);
  hasil.queueDefault = queue;
  return hasil;
}

async function testCetak(opsi = {}) {
  const queue = opsi.printer || QUEUE_DEFAULT;
  return jalankan(["-Action", "test", "-PrinterName", queue]);
}

module.exports = { detect, repair, testCetak, QUEUE_DEFAULT };
