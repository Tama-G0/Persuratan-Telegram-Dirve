'use strict';
// Jembatan status pembaruan otomatis (aplikasi desktop) ke antarmuka web di jendela aplikasi.
// Server berjalan di proses yang sama dengan Electron, jadi cukup berbagi objek ini.
let provider = null;
let lastSeen = 0;

module.exports = {
  set(p) { provider = p; },
  get() { return provider; },
  /** Antarmuka web baru saja menanyakan status (berarti bisa menampilkan dialog sendiri). */
  touch() { lastSeen = Date.now(); },
  webAktif() { return Date.now() - lastSeen < 90 * 1000; },
};
