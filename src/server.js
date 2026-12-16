'use strict';
const http = require('http');
const { execFile } = require('child_process');
const { loadConfig } = require('./config');
const { TelegramClient } = require('./telegram');
const { LetterStore } = require('./store');
const { createApp } = require('./app');
const { createSetupApp } = require('./setup');

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(cmd[0], cmd[1], { windowsHide: true }, () => {});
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
  return { app: createApp({ store, config }), store };
}

async function main() {
  let config = loadConfig();
  let handler = (req, res) => { res.statusCode = 503; res.end('Sedang memulai...'); };
  let store = null;

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  }).catch((err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${config.port} sudah dipakai. Mungkin aplikasi sudah terbuka? Membuka browser...`);
      if (config.openBrowser) openBrowser(`http://localhost:${config.port}`);
    }
    throw err;
  });
  const url = `http://localhost:${config.port}`;

  const launch = async () => {
    const r = await startMain(config);
    store = r.store;
    handler = r.app;
    console.log(`\nAplikasi persuratan siap di ${url}`);
  };

  if (config.missing.length) {
    console.log('Aplikasi belum diatur. Silakan lengkapi pengaturan awal di browser.');
    handler = createSetupApp({
      config,
      onDone: async () => {
        config = loadConfig();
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
      console.error('Periksa koneksi internet, token bot, dan ID channel (data/pengaturan.json atau .env).');
      handler = (req, res) => {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(`Gagal terhubung ke Telegram: ${err.message}\n\nPeriksa koneksi internet, lalu tutup dan buka ulang aplikasi.\nUntuk mengulang pengaturan, hapus file data/pengaturan.json.`);
      };
    }
  }

  console.log(`Buka ${url} di browser. Biarkan jendela ini terbuka selama aplikasi dipakai.`);
  if (config.openBrowser) openBrowser(url);

  const shutdown = async () => {
    console.log('Menyimpan indeks terakhir ke Telegram...');
    server.close();
    if (store) await store.flush();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`Gagal menjalankan aplikasi: ${err.message}`);
  // Di Windows, beri waktu membaca pesan sebelum jendela tertutup.
  setTimeout(() => process.exit(1), require('./config').isSea ? 15000 : 0);
});
