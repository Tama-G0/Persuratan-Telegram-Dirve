'use strict';
// Mode konsol: server lokal + membuka browser (npm start atau SistemPersuratan.exe).
const { start, openBrowser } = require('./server');
const { loadConfig, isSea } = require('./config');

start()
  .then(({ url, shutdown, config }) => {
    console.log(`Buka ${url} di browser. Biarkan jendela ini terbuka selama aplikasi dipakai.`);
    if (config.openBrowser) openBrowser(url);
    const stop = async () => {
      console.log('Menyimpan indeks terakhir ke Telegram...');
      await shutdown();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  })
  .catch((err) => {
    if (err.code === 'EADDRINUSE') {
      const { port, openBrowser: ob } = loadConfig();
      console.error(`Port ${port} sudah dipakai. Mungkin aplikasi sudah terbuka? Membuka browser...`);
      if (ob) openBrowser(`http://localhost:${port}`);
    } else {
      console.error(`Gagal menjalankan aplikasi: ${err.message}`);
    }
    // Di Windows, beri waktu membaca pesan sebelum jendela tertutup.
    setTimeout(() => process.exit(1), isSea ? 15000 : 0);
  });
