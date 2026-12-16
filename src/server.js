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
  startReminders({ store, telegram, chatId: config.chatId });
  if (config.botEnabled) {
    createBot({ store, telegram, chatId: config.chatId }).start();
    console.log(`Bot pencarian aktif: buka @${me.username} di Telegram dan kirim /cari`);
  }
  const app = createApp({ store, config: { ...config, botUsername: me.username } });
  app.locals.backup.start();
  return { app, store };
}

/**
 * Menjalankan server aplikasi. Dipakai oleh mode konsol (.exe / npm start) dan aplikasi desktop.
 * @returns {Promise<{url: string, shutdown: () => Promise<void>}>}
 */
async function start(overrides = {}) {
  let config = { ...loadConfig(), ...overrides };
  let handler = (req, res) => { res.statusCode = 503; res.end('Sedang memulai...'); };
  let store = null;

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const port = server.address().port;
  const url = `http://localhost:${port}`;

  const launch = async () => {
    const r = await startMain(config);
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
