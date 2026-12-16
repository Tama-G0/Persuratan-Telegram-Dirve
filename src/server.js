'use strict';
const http = require('http');
const { execFile } = require('child_process');
const { loadConfig, readSettings, writeSettings } = require('./config');
const { TelegramClient } = require('./telegram');
const { LetterStore } = require('./store');
const { createApp } = require('./app');
const { createSetupApp } = require('./setup');
const { startReminders } = require('./reminders');
const { createBot } = require('./bot');

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(cmd[0], cmd[1], { windowsHide: true }, () => {});
}

async function ensureAccount(store, config) {
  if (store.activeUsers().length) {
    if (config.pendingAccount) clearPending(config);
    return;
  }
  if (config.pendingAccount) {
    await store.bootstrapAdmin(config.pendingAccount);
    clearPending(config);
    console.log(`Akun admin "${config.pendingAccount.username}" dibuat dan disimpan di Telegram`);
  } else if (config.adminPassword) {
    await store.bootstrapAdmin({ username: config.adminUsername, password: config.adminPassword });
    console.log(`Akun admin "${config.adminUsername}" dibuat dari ADMIN_PASSWORD`);
  } else {
    console.warn('Belum ada akun login. Hapus data/pengaturan.json lalu buka ulang aplikasi untuk membuat akun.');
  }
}

function clearPending(config) {
  try {
    const s = readSettings(config.dataDir);
    delete s.pendingAccount;
    writeSettings(config.dataDir, s);
  } catch { /* abaikan */ }
}

async function startMain(config) {
  const stops = [];
  const telegram = new TelegramClient({ token: config.botToken, apiBase: config.apiBase });
  const me = await telegram.getMe();
  console.log(`Terhubung sebagai bot @${me.username}`);
  const chat = await telegram.getChat(config.chatId);
  console.log(`Penyimpanan: ${chat.title || chat.id} (${chat.type})`);
  const store = new LetterStore({
    telegram,
    chatId: config.chatId,
    dataDir: config.dataDir,
    syncDelayMs: config.indexSyncDelayMs,
  });
  await store.init();
  await ensureAccount(store, config);
  // Ambil perubahan dari perangkat lain secara berkala.
  const timer = setInterval(() => store.refresh({ force: true }).catch(() => {}), 30000);
  timer.unref();
  stops.push(() => clearInterval(timer));
  const rem = startReminders({ store, telegram, chatId: config.chatId });
  if (rem && rem.stop) stops.push(rem.stop);
  if (config.botEnabled) {
    const bot = createBot({ store, telegram, chatId: config.chatId });
    bot.start();
    stops.push(() => bot.stop());
    console.log(`Bot pencarian aktif: buka @${me.username} di Telegram dan kirim /cari`);
  }
  const app = createApp({ store, config: { ...config, botUsername: me.username } });
  const bk = app.locals.backup.start();
  if (bk && bk.stop) stops.push(bk.stop);
  const stop = async () => { for (const s of stops) { try { s(); } catch { /* abaikan */ } } await store.flush(); };
  return { app, store, stop };
}

/**
 * Menjalankan server aplikasi. Dipakai oleh mode konsol (.exe / npm start) dan aplikasi desktop.
 * @returns {Promise<{url: string, shutdown: () => Promise<void>}>}
 */
async function start(overrides = {}) {
  let config = { ...loadConfig(), ...overrides };
  let handler = (req, res) => { res.statusCode = 503; res.end('Sedang memulai...'); };
  let store = null;
  let current = null;
  // Token/channel dari variabel lingkungan tidak bisa diganti dari aplikasi.
  const envLocked = !!(process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_CHAT_ID || overrides.botToken || overrides.chatId);

  /** Mengganti bot/channel penyimpanan lalu memulai ulang layanan tanpa menutup aplikasi. */
  const reconnect = async ({ botToken, chatId, clearCache }) => {
    const s = readSettings(config.dataDir);
    writeSettings(config.dataDir, { ...s, botToken, chatId });
    handler = (req, res) => { res.statusCode = 503; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: 'Sedang menghubungkan ulang ke Telegram…' })); };
    if (current) await current.stop().catch(() => {});
    if (clearCache) {
      try { require('fs').rmSync(require('path').join(config.dataDir, require('./store').INDEX_FILENAME), { force: true }); } catch { /* abaikan */ }
    }
    config = { ...loadConfig(), ...overrides };
    try {
      await launch();
    } catch (err) {
      console.error(`Gagal terhubung ke channel baru: ${err.message}`);
      writeSettings(config.dataDir, s); // kembali ke pengaturan lama
      config = { ...loadConfig(), ...overrides };
      await launch().catch(() => {});
    }
  };

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const port = server.address().port;
  const url = `http://localhost:${port}`;

  const launch = async () => {
    const r = await startMain({ ...config, reconnect, envLocked });
    current = r;
    store = r.store;
    handler = r.app;
    console.log(`Aplikasi persuratan siap di ${url}`);
  };

  if (config.missing.length) {
    console.log('Aplikasi belum diatur. Silakan lengkapi pengaturan awal.');
    handler = createSetupApp({
      config,
      onDone: async () => {
        config = { ...loadConfig(), ...overrides };
        try {
          await launch();
        } catch (err) {
          console.error(`Gagal memulai: ${err.message}`);
        }
      },
    });
  } else {
    try {
      await launch();
    } catch (err) {
      console.error(`Gagal terhubung ke Telegram: ${err.message}`);
      handler = (req, res) => {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!DOCTYPE html><meta charset="utf-8"><title>Gagal terhubung</title>
<body style="font-family:system-ui;max-width:560px;margin:60px auto;padding:0 16px;line-height:1.6">
<h2>Gagal terhubung ke Telegram</h2><p>${String(err.message).replace(/[<>&]/g, '')}</p>
<p>Periksa koneksi internet, lalu tutup dan buka ulang aplikasi.<br>
Untuk mengulang pengaturan, hapus file <code>pengaturan.json</code> di folder data aplikasi.</p></body>`);
      };
    }
  }

  const shutdown = async () => {
    server.close();
    if (store) await store.flush();
  };
  return { url, port, shutdown, openBrowser: () => openBrowser(url), config };
}

module.exports = { start, openBrowser };
