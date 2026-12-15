const express = require("express");
const cors = require("cors");
const { spawn } = require("child_process");
const {
  print,
  printQRCode,
  printQRWithText,
  PORT_NAME,
} = require("./print-cmd");
const tts = require("./tts");
const setupPrinter = require("./printer_setup");
const rawqueue = require("./rawqueue");

const app = express();
const PORT = 3000;
const readline = require("readline");

// Global error handlers (prevent silent crashes)
process.on("uncaughtException", (error) => {
  console.error("\n[GAGAL] UNCAUGHT EXCEPTION:");
  console.error(error);
  console.log("\nPERINGATAN: Server tetap berjalan. Tekan CTRL+C untuk keluar.\n");
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("\n[GAGAL] UNHANDLED REJECTION:");
  console.error("Reason:", reason);
  console.log("\nPERINGATAN: Server tetap berjalan. Tekan CTRL+C untuk keluar.\n");
});

// Helper function untuk membersihkan HTML tags dari log
const stripHtmlTags = (str) => str.replace(/<[^>]*>/g, "");

const runPowerShell = (command, label) => {
  console.log(`\n${label}...\n`);
  const ps = spawn("powershell", ["-NoProfile", "-Command", command], {
    windowsHide: true,
  });

  let stdout = "";
  let stderr = "";

  ps.stdout.on("data", (data) => {
    stdout += data.toString();
  });

  ps.stderr.on("data", (data) => {
    stderr += data.toString();
  });

  ps.on("close", (code) => {
    if (code !== 0) {
      console.error(`[GAGAL] Perintah gagal (exit code ${code})`);
      if (stderr) console.error(stderr.trim());
      console.log("");
      return;
    }
    if (stderr) console.error(stderr.trim());
    console.log(stdout.trim() || "(tidak ada data)\n");
  });
};

// Middleware CORS - Izinkan semua origin
app.use(cors());

// Middleware untuk parse JSON dan text
app.use(express.json());
app.use(express.text());
app.use(express.urlencoded({ extended: true }));

// Endpoint POST /print
app.post("/print", async (req, res) => {
  try {
    // Check jika request adalah QR Code (data_b64)
    if (req.body.data_b64) {
      const qrData = req.body.data_b64;

      if (!qrData || qrData.trim() === "") {
        return res.status(400).json({
          success: false,
          error: "data_b64 tidak boleh kosong",
        });
      }

      console.log(
        `\nMenerima request QR Code: "${qrData.substring(0, 50)}${
          qrData.length > 50 ? "..." : ""
        }"`
      );

      // Print QR Code
      await printQRCode(qrData);

      return res.json({
        success: true,
        message: "QR Code berhasil dicetak",
        data: {
          type: "qrcode",
          data: qrData,
          port: PORT_NAME,
        cetak: rawqueue.status(),
          cetak: rawqueue.status(),
        },
      });
    }

    // Jika bukan QR Code, ambil text dari body (support JSON dan plain text)
    let text;

    if (typeof req.body === "string") {
      // Plain text
      text = req.body;
    } else if (req.body.text) {
      // JSON dengan property "text"
      text = req.body.text;
    } else if (req.body.message) {
      // JSON dengan property "message"
      text = req.body.message;
    } else {
      // Convert object ke string
      text = JSON.stringify(req.body);
    }

    if (!text || text.trim() === "") {
      return res.status(400).json({
        success: false,
        error: "Body tidak boleh kosong",
      });
    }

    // Log tanpa HTML tags agar lebih rapi
    const cleanText = stripHtmlTags(text);
    const preview =
      cleanText.length > 100 ? cleanText.substring(0, 100) + "..." : cleanText;
    console.log(`\nMenerima request print: "${preview}"`);

    // Ambil parameter margin dan feed (default 0)
    const margin_top = parseInt(req.body.margin_top) || 0;
    const feed_lines = parseInt(req.body.feed_lines) || 0;

    // Cetak ke printer dengan margin dan feed
    await print(text, margin_top, feed_lines);

    res.json({
      success: true,
      message: "Data berhasil dicetak",
      data: {
        type: "text",
        text: text,
        margin_top: margin_top,
        feed_lines: feed_lines,
        port: PORT_NAME,
        cetak: rawqueue.status(),
      },
    });
  } catch (error) {
    console.error("[GAGAL] Error saat print:", error.message);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// Endpoint POST /printqr - Print QR Code dengan text
app.post("/printqr", async (req, res) => {
  try {
    const { qr_string, text } = req.body;

    // Validasi qr_string
    if (!qr_string || qr_string.trim() === "") {
      return res.status(400).json({
        success: false,
        error: "qr_string tidak boleh kosong",
      });
    }

    console.log(`\nMenerima request Print QR:`);
    console.log(
      `   QR: ${qr_string.substring(0, 50)}${
        qr_string.length > 50 ? "..." : ""
      }`
    );
    if (text)
      console.log(
        `   Text: ${text.substring(0, 50)}${text.length > 50 ? "..." : ""}`
      );

    // Ambil parameter margin dan feed (default 0)
    const margin_top = parseInt(req.body.margin_top) || 0;
    const feed_lines = parseInt(req.body.feed_lines) || 0;

    // Print QR Code + Text dengan margin dan feed
    await printQRWithText(qr_string, text || "", margin_top, feed_lines);

    res.json({
      success: true,
      message: "QR Code berhasil dicetak",
      data: {
        qr_string: qr_string,
        text: text || "",
        margin_top: margin_top,
        feed_lines: feed_lines,
        port: PORT_NAME,
        cetak: rawqueue.status(),
      },
    });
  } catch (error) {
    console.error("[GAGAL] Error saat print QR:", error.message);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// Endpoint GET / (Info)
app.get("/", (req, res) => {
  res.json({
    name: "Print Server",
    version: "1.0.0",
    status: "running",
    port: PORT_NAME,
    endpoints: {
      print: {
        method: "POST",
        path: "/print",
        description: "Cetak text atau QR code ke printer",
        examples: {
          text: { text: "Hello Printer" },
          qrcode: { data_b64: "https://example.com" },
        },
      },
      printqr: {
        method: "POST",
        path: "/printqr",
        description: "Cetak QR Code dengan text di bawahnya",
        examples: {
          qr_only: { qr_string: "https://example.com" },
          qr_with_text: {
            qr_string: "https://example.com",
            text: "Scan untuk info lebih lanjut",
          },
        },
      },
      health: {
        method: "GET",
        path: "/health",
        description: "Cek status server",
      },
    },
  });
});

// Endpoint GET /health
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    port: PORT_NAME,
    cetak: rawqueue.status(),
  });
});

// ===== TTS Bahasa Indonesia (Piper, offline) =====

// GET /tts/status -> kesiapan engine + hasil terakhir
app.get("/tts/status", (req, res) => {
  res.json({ ...tts.status(), queue: true });
});

// POST /tts/install -> pasang / perbaiki mesin suara atas permintaan pengguna.
// (Tidak dijalankan otomatis saat start supaya pencetakan tidak terganggu.)
app.post("/tts/install", async (req, res) => {
  try {
    const ok = await tts.ensureReady();
    res.status(ok ? 200 : 503).json({ ok, status: tts.status() });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message, status: tts.status() });
  }
});

// POST /tts/repair -> paksa pasang ulang mesin suara (folder piper dipindah, unduh ulang)
app.post("/tts/repair", async (req, res) => {
  try {
    const ok = await tts.repair();
    res.status(ok ? 200 : 503).json({ ok, status: tts.status() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// GET /tts/test -> ucapkan contoh (buka di browser untuk cek suara)
app.get("/tts/test", async (req, res) => {
  try {
    const hasil = await tts.speakPayment({
      total: Number(req.query.total || 125000),
      metode: req.query.metode || "tunai",
    });
    res.json({ ok: true, ...hasil });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// POST /tts/say  { text }  -> ucapkan teks bebas
app.post("/tts/say", async (req, res) => {
  if (!tts.siapUcap()) {
    return res.status(503).json({
      ok: false,
      error: "Mesin TTS belum siap (sedang dipasang otomatis). Coba lagi beberapa menit.",
      setup: tts.status().setup,
    });
  }

  const teks = typeof req.body === "string" ? req.body : req.body?.text;

  if (!teks || !String(teks).trim()) {
    return res.status(400).json({ ok: false, error: "Field 'text' wajib diisi" });
  }

  // wait=0 -> langsung balas, audio tetap diantrekan di latar belakang
  if (String(req.query.wait) === "0") {
    tts.speak(teks).catch((e) => console.error("[GAGAL] TTS:", e.message));
    return res.json({ ok: true, queued: true, text: String(teks).trim() });
  }

  try {
    const hasil = await tts.speak(teks);
    res.json({ ok: true, ...hasil });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// POST /tts/payment  { total, metode, kembalian, nama, cabang }  -> notifikasi kasir
app.post("/tts/payment", async (req, res) => {
  if (!tts.siapUcap()) {
    return res.status(503).json({
      ok: false,
      error: "Mesin TTS belum siap (sedang dipasang otomatis). Coba lagi beberapa menit.",
      setup: tts.status().setup,
    });
  }

  const data = req.body || {};
  const kalimat = tts.buildPaymentSpeech({
    total: data.total,
    metode: data.metode,
    kembalian: data.kembalian,
    nama: data.nama,
    cabang: data.cabang,
  });

  if (String(req.query.wait) === "0") {
    tts.speakPayment(data).catch((e) => console.error("[GAGAL] TTS:", e.message));
    return res.json({ ok: true, queued: true, text: kalimat });
  }

  try {
    const hasil = await tts.speakPayment(data);
    res.json({ ok: true, ...hasil });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// Start server
// ===== Konfigurasi Printer (deteksi port + perbaikan queue) =====

// GET /printer -> halaman UI
app.get("/printer", (req, res) => {
  res.sendFile(require("path").join(__dirname, "printer-ui.html"));
});

// GET /printer/status -> deteksi (read-only, tidak butuh admin)
app.get("/printer/status", async (req, res) => {
  try {
    const hasil = await setupPrinter.detect();
    res.json(hasil);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// POST /printer/repair -> buat/perbaiki queue + port + driver (UAC sekali)
app.post("/printer/repair", async (req, res) => {
  try {
    const hasil = await setupPrinter.repair({
      port: req.body?.port,
      printer: req.body?.printer,
      test: true,
    });
    res.json(hasil);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// POST /printer/test -> kirim ESC/POS mentah ke queue
app.post("/printer/test", async (req, res) => {
  try {
    const hasil = await setupPrinter.testCetak({ printer: req.body?.printer });
    res.json(hasil);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.listen(PORT, async () => {
  console.log(`
Host: http://localhost:${PORT}
Printer Port: ${PORT_NAME}

Endpoints:
   - GET  /          - Server info
   - GET  /health    - Health check
   - POST /print     - Print text
   - POST /printqr   - Print QR Code with text
   - GET  /tts/status  - Status TTS (Piper, Bahasa Indonesia)
   - GET  /tts/test    - Ucapkan contoh pembayaran
   - POST /tts/say     - Ucapkan teks bebas { text }
   - POST /tts/payment - Notifikasi pembayaran { total, metode }

Keyboard Shortcuts:
   - Tekan 't' + Enter = Test Print
   - Tekan 'q' + Enter = Test QR Print (dengan input panjang karakter)
   - Tekan 'p' + Enter = Periksa konfigurasi printer (port terdeteksi)
   - Tekan 'fix' + Enter = Perbaiki konfigurasi printer (butuh admin)
   - Buka http://localhost:3000/printer = Halaman konfigurasi printer
   - Tekan 'usb' + Enter = List port printer USB
   - Tekan 'com' + Enter = List port COM/serial
   - Tekan 'x' + Enter = Exit Server
   - Tekan 's' + Enter = Test Suara (pilih metode & nominal)
   - Ketik 's qris 125000' = uji suara langsung tanpa tanya-jawab
   - Tekan 'h' + Enter = Help

Printer Ready!
`);

  // Status TTS ditampilkan sesudah banner, tanpa memasang/mengunduh apa pun.
  // Pencetakan tetap langsung siap walau mesin suara belum ada atau rusak.
  setImmediate(() => {
    let mode = null;
    try { mode = tts.modeUcap(); } catch (e) { mode = null; }
    console.log(mode === "kata"
      ? "TTS Ready (mode kata, tanpa Piper)"
      : mode === "piper"
        ? "TTS Ready (mesin suara siap dipakai)"
        : "TTS Belum siap (jalankan PASANG-TTS.bat bila butuh suara)");
  });

  // Setup keyboard input listener
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  // Listen untuk keyboard input
  // --- Uji suara interaktif: tekan 's' lalu jawab metode & nominal ---
  let ttsPrompt = null; // { tahap: "metode" | "nominal", metode: "QRIS" | "BCA" }

  const METODE_SAH = { qris: "QRIS", bca: "BCA", tunai: "tunai", transfer: "transfer" };

  function tanyaMetode() {
    ttsPrompt = { tahap: "metode", metode: null };
    rl.question("\nMetode [QRIS/BCA] (Enter = QRIS): ", (jawab) => {
      const m = jawab.trim().toLowerCase();
      ttsPrompt.metode = METODE_SAH[m] || "QRIS";
      if (m && !METODE_SAH[m]) {
        console.log(`   metode "${jawab.trim()}" tidak dikenal, dipakai QRIS.`);
      }
      tanyaNominal();
    });
  }

  function tanyaNominal() {
    if (!ttsPrompt) return;
    ttsPrompt.tahap = "nominal";
    rl.question("Nominal (mis. 125000, Enter = 125000): ", (jawab) => {
      const bersih = jawab.replace(/[^0-9]/g, "");
      const total = bersih ? parseInt(bersih, 10) : 125000;
      const metode = ttsPrompt ? ttsPrompt.metode : "QRIS";
      ttsPrompt = null;

      if (!tts.siapUcap()) {
        console.log("\nPERINGATAN: Mesin TTS belum siap. Tunggu pemasangan selesai (cek /tts/status).\n");
        return;
      }

      const kalimat = tts.buildPaymentSpeech({ total, metode });
      console.log(`\nMengucapkan: ${kalimat}`);
      tts
        .speakPayment({ total, metode })
        .then((h) => console.log(`Suara selesai (${h.total_ms} ms).\n`))
        .catch((e) => console.error("[GAGAL] Gagal memutar suara:", e.message, "\n"));
    });
  }

  /** Format singkat: "s qris 125000" - langsung tanpa tanya-jawab. */
  function ujiSuaraSekaliJalan(argumen) {
    const bagian = argumen.split(/\s+/).filter(Boolean);
    const metode = METODE_SAH[(bagian[0] || "").toLowerCase()] || "QRIS";
    const angka = (bagian[1] || "").replace(/[^0-9]/g, "");
    const total = angka ? parseInt(angka, 10) : 125000;

    if (!tts.siapUcap()) {
      console.log("\nPERINGATAN: Mesin TTS belum siap. Tunggu pemasangan selesai (cek /tts/status).\n");
      return;
    }
    console.log(`\n${tts.buildPaymentSpeech({ total, metode })}`);
    tts
      .speakPayment({ total, metode })
      .then((h) => console.log(`Suara selesai (${h.total_ms} ms).\n`))
      .catch((e) => console.error("[GAGAL] Gagal memutar suara:", e.message, "\n"));
  }

  rl.on("line", async (input) => {
    const key = input.trim().toLowerCase();

    // Saat sesi tanya-jawab uji suara aktif, baris ini milik rl.question.
    if (ttsPrompt) return;

    if (key === "s" || key.startsWith("s ")) {
      const arg = input.trim().slice(1).trim();
      if (arg) {
        ujiSuaraSekaliJalan(arg);
      } else {
        tanyaMetode();
      }
    } else if (key === "t") {
      // Test Print
      console.log("\nTest Print...");
      try {
        const timestamp = new Date().toLocaleString("id-ID");
        await print(
          `<center><b>TEST PRINT</b></center>\n` +
            `Printer: ${PORT_NAME}\n` +
            `Port: ${PORT}\n` +
            `Time: ${timestamp}\n` +
            `Status: Online`
        );
        console.log("Test print berhasil!\n");
      } catch (error) {
        console.error("[GAGAL] Test print gagal:", error.message);
        console.error("   Pastikan printer terhubung ke", PORT_NAME, "\n");
      }
    } else if (key === "q") {
      // Test QR Print dengan input panjang karakter
      console.log("\nTest QR Print");

      // Fungsi untuk generate random string
      const generateRandomString = (length) => {
        const chars =
          "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        let result = "";
        for (let i = 0; i < length; i++) {
          result += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return result;
      };

      // Pause line listener dan tanya panjang karakter
      rl.pause();

      const question = (query) => {
        return new Promise((resolve) => {
          rl.question(query, resolve);
        });
      };

      (async () => {
        try {
          const answer = await question(
            "Berapa karakter QR yang ingin dicetak? (max 300): "
          );
          const length = parseInt(answer);

          if (isNaN(length) || length <= 0) {
            console.log("[GAGAL] Input tidak valid. Harus angka positif.\n");
            rl.resume();
            return;
          }

          if (length > 300) {
            console.log("[GAGAL] Maksimal 300 karakter!\n");
            rl.resume();
            return;
          }

          console.log(`\nGenerating QR dengan ${length} karakter...`);
          const randomData = generateRandomString(length);
          console.log(
            `   Data: ${randomData.substring(0, 50)}${length > 50 ? "..." : ""}`
          );
          console.log(`   Panjang: ${randomData.length} karakter\n`);

          await printQRWithText(randomData, `Test QR - ${length} chars`);
          console.log("Test QR print berhasil!\n");
        } catch (error) {
          console.error("[GAGAL] Test QR print gagal:", error.message, "\n");
        } finally {
          rl.resume();
        }
      })();
    } else if (key === "p" || key === "printer") {
      (async () => {
        try {
          const s = await setupPrinter.detect();
          const usb = (s.usbPencetak || []).filter((u) => u.present);
          console.log("\nKonfigurasi printer:");
          console.log("   Port terdeteksi : " + (s.saranPort || "(tidak ada)"));
          console.log("   Queue " + s.queueDefault + "  : " + (s.queueAda ? "sudah ada di " + s.queuePort : "belum ada"));
          if (usb.length) console.log("   Perangkat USB   : " + usb.map((u) => u.port + " (" + u.deskripsi + ")").join(", "));
          (s.peringatan || []).forEach((w) => console.log("   PERINGATAN: " + w));
          console.log("\n   Ketik 'fix' + Enter untuk memperbaiki (butuh izin Administrator).");
          console.log("   Atau buka http://localhost:3000/printer di browser.\n");
        } catch (e) {
          console.error("[GAGAL] " + e.message + "\n");
        }
      })();
    } else if (key === "fix") {
      (async () => {
        try {
          console.log("\nMemperbaiki konfigurasi printer (izin Administrator mungkin diminta)...");
          const h = await setupPrinter.repair({});
          (h.langkah || []).forEach((l) => console.log("   [" + l.status + "] " + l.pesan));
          console.log("");
        } catch (e) {
          console.error("[GAGAL] " + e.message + "\n");
        }
      })();
    } else if (key === "usb") {
      runPowerShell(
        "Get-PrinterPort | Where-Object { $_.Name -like 'USB*' } | Format-Table Name, Description, PrinterHostAddress -AutoSize",
        "Daftar port printer USB"
      );
    } else if (key === "com") {
      runPowerShell(
        "Get-CimInstance Win32_SerialPort | Select-Object -ExpandProperty DeviceID",
        "Daftar port COM/serial"
      );
    } else if (key === "x" || key === "exit" || key === "quit") {
      // Exit server
      console.log("\nServer shutting down...");
      rl.close();
      process.exit(0);
    } else if (key === "h") {
      // Help
      console.log(`
 Keyboard Shortcuts:
   t = Test Print (text)
   s = Test Suara (pilih metode & nominal)
   q = Test QR Print (akan tanya panjang karakter, max 300)
   p   = Periksa konfigurasi printer (deteksi port + queue)
   fix = Perbaiki konfigurasi printer (buat queue RAW, butuh admin)
   usb = List port printer USB (Get-PrinterPort)
   com = List port COM/serial (Win32_SerialPort)
   x = Exit Server (atau ketik 'exit' / 'quit')
   h = Help (this message)
`);
    }
  });
});
