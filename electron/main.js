'use strict';
/**
 * Aplikasi desktop: menjalankan server lokal di dalam proses dan menampilkannya
 * di jendela sendiri (tanpa membuka browser).
 */
const path = require('path');
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

// Data (pengaturan + cache) disimpan di folder profil pengguna, mis. %APPDATA%\Sistem Persuratan\data
process.env.DATA_DIR = process.env.DATA_DIR || path.join(app.getPath('userData'), 'data');
process.env.OPEN_BROWSER = '0';
// Jenis pembaruan, ditampilkan di menu aplikasi.
process.env.APP_UPDATE = !app.isPackaged ? '' : process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'otomatis';

const { start } = require('../src/server');
const { setupUpdater } = require('./updater');

let win = null;
let server = null;
let quitting = false;
let updater = null;

function createWindow(url) {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 820,
    minHeight: 560,
    title: 'Sistem Persuratan',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#f4f6fa',
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('page-title-updated', (e) => e.preventDefault());

  // Tautan luar dibuka di browser bawaan; selain itu tetap di jendela aplikasi.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    // Halaman cetak (laporan, disposisi) dibuka di jendela aplikasi baru.
    if (target.startsWith(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1100, height: 800, autoHideMenuBar: true, title: 'Cetak' } };
    }
    shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(url)) { e.preventDefault(); shell.openExternal(target); }
  });

  win.loadURL(url);
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Aplikasi',
      submenu: [
        { label: 'Muat ulang', accelerator: 'F5', click: () => win && win.webContents.reload() },
        { label: 'Buka folder data', click: () => shell.openPath(process.env.DATA_DIR) },
        { label: 'Periksa pembaruan…', click: () => updater && updater.check(true) },
        { label: `Tentang (versi ${app.getVersion()})`, click: () => dialog.showMessageBox(win, { title: 'Sistem Persuratan', message: `Sistem Persuratan versi ${app.getVersion()}`, detail: 'Arsip surat tersimpan di Telegram. Pembaruan diperiksa otomatis.\n\nDikembangkan oleh Reksa Prastama Putra.\nHak Cipta © 2026 Reksa Prastama Putra. Seluruh hak dilindungi.' }) },
        { type: 'separator' },
        { label: 'Keluar', role: 'quit' },
      ],
    },
    {
      label: 'Tampilan',
      submenu: [
        { role: 'zoomIn', label: 'Perbesar' },
        { role: 'zoomOut', label: 'Perkecil' },
        { role: 'resetZoom', label: 'Ukuran normal' },
        { role: 'togglefullscreen', label: 'Layar penuh' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: 'Alat pengembang' },
      ],
    },
  ]));
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(async () => {
  buildMenu();
  try {
    // Port 0 = pilih port kosong otomatis; server hanya bisa diakses dari komputer ini.
    server = await start({ port: Number(process.env.PORT) || 0, host: '127.0.0.1' });
  } catch (err) {
    dialog.showErrorBox('Sistem Persuratan', `Aplikasi gagal dijalankan:\n${err.message}`);
    app.exit(1);
    return;
  }
  createWindow(server.url);
  updater = setupUpdater({
    getWindow: () => win,
    // Simpan indeks terakhir ke Telegram sebelum installer menutup aplikasi.
    beforeInstall: async () => { quitting = true; await Promise.race([server.shutdown(), new Promise((r) => setTimeout(r, 10000))]); },
  });
});

app.on('window-all-closed', () => app.quit());

// Simpan indeks terakhir ke Telegram sebelum keluar.
app.on('before-quit', (e) => {
  if (quitting || !server) return;
  e.preventDefault();
  quitting = true;
  const timeout = new Promise((r) => setTimeout(r, 10000));
  Promise.race([server.shutdown(), timeout]).finally(() => app.quit());
});
