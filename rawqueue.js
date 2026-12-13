// rawqueue.js - memilih jalur cetak: COM (printer serial/Bluetooth) atau queue Windows (printer USB).
//
// print-cmd.js menjalankan satu perintah shell untuk mengirim file biner ke printer.
// Modul ini yang menentukan perintahnya:
//   - COM   : copy /b "file" COM3        (cara lama, tidak berubah)
//   - queue : powershell printer-raw.ps1 (mode RAW, untuk printer USB / POS-Server)
//
// Pemilihan otomatis saat start:
//   mode = config.PRINT_MODE || "auto"
//   auto -> pakai queue kalau queue (default "POS-Server") sudah terpasang.
//           Queue hanya dibuat oleh fitur "Perbaiki konfigurasi" untuk printer USB,
//           jadi keberadaannya adalah bukti printer memang USB/printer-class.
//           Cabang dengan printer Bluetooth (COM) tidak punya queue -> tetap COM.
// Bisa dipaksa lewat config.local.js:  PRINT_MODE: "com" | "queue"

const path = require("path");
const { execFileSync } = require("child_process");

const PSPATH = path.join(__dirname, "printer-raw.ps1");
const PS = "powershell.exe";
const PS_ARG = ["-NoProfile", "-ExecutionPolicy", "Bypass"];

let modeTerpilih = null; // "com" | "queue"
let queueTerpakai = null;
let alasan = "";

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

/**
 * Perintah shell untuk mengirim file biner ke printer, sesuai mode terpilih.
 * @param {string} filePath file biner ESC/POS sementara
 * @param {{ PORT_NAME?: string, PRINT_MODE?: string, PRINTER_QUEUE?: string }} config
 */
function perintahCetak(filePath, config = {}) {
  const mode = pilihMode(config);
  if (mode === "queue") {
    const q = (config.PRINTER_QUEUE || "POS-Server").replace(/"/g, "");
    return `"${PS}" ${PS_ARG.join(" ")} -File "${PSPATH}" -Printer "${q}" -File "${filePath}"`;
  }
  return `copy /b "${filePath}" ${config.PORT_NAME || "COM1"}`;
}

function status() {
  return { mode: modeTerpilih, queue: queueTerpakai, alasan };
}

module.exports = { pilihMode, perintahCetak, status };
