'use strict';
const { loadConfig } = require('./config');
const { TelegramClient } = require('./telegram');
const { LetterStore } = require('./store');
const { createApp } = require('./app');

async function main() {
  const config = loadConfig();
  if (config.missing.length) {
    console.error(`Konfigurasi belum lengkap. Isi variabel berikut di file .env: ${config.missing.join(', ')}`);
    console.error('Lihat .env.example dan README.md untuk panduan.');
    process.exit(1);
  }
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

  const app = createApp({ store, config });
  const server = app.listen(config.port, () => {
    console.log(`Aplikasi persuratan berjalan di http://localhost:${config.port}`);
  });

  const shutdown = async () => {
    console.log('Menyimpan indeks terakhir ke Telegram...');
    server.close();
    await store.flush();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`Gagal menjalankan aplikasi: ${err.message}`);
  process.exit(1);
});
