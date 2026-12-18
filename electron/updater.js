'use strict';
/**
 * Pembaruan otomatis dari GitHub Releases.
 * - Versi installer (NSIS): unduh di latar belakang, lalu tawarkan "Mulai ulang & pasang".
 *   Pemasangan berjalan dari dalam aplikasi, jadi peringatan SmartScreen tidak muncul lagi.
 * - Versi portable: hanya memberi tahu versi baru dan membuka halaman unduhan.
 */
const { app, dialog, shell } = require('electron');
const pembaruan = require('../src/pembaruan');

const REPO = 'Tama-G0/Persuratan-Telegram-Dirve';
const RELEASES = `https://github.com/${REPO}/releases/latest`;
const SIX_HOURS = 6 * 60 * 60 * 1000;

const newer = (a, b) => {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

function setupUpdater({ getWindow, beforeInstall, log = console }) {
  const state = { status: 'idle', versi: null, error: null, progres: 0 };
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  const enabled = app.isPackaged && process.platform === 'win32';
  let updater = null;
  let asked = false;

  const msg = (opts) => {
    const w = getWindow();
    return w ? dialog.showMessageBox(w, { title: 'Pembaruan Sistem Persuratan', ...opts }) : dialog.showMessageBox({ title: 'Pembaruan Sistem Persuratan', ...opts });
  };

  async function checkPortable(manual) {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'SistemPersuratan-Updater' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rel = await res.json();
      if (newer(rel.tag_name, app.getVersion())) {
        const r = await msg({ type: 'info', message: `Versi baru ${rel.tag_name} tersedia`, detail: `Versi Anda ${app.getVersion()}. Versi portable perlu diunduh ulang. Disarankan memakai versi installer (Setup) agar pembaruan berikutnya otomatis.`, buttons: ['Unduh sekarang', 'Nanti'], defaultId: 0, cancelId: 1 });
        if (r.response === 0) shell.openExternal(rel.html_url || RELEASES);
      } else if (manual) {
        await msg({ type: 'info', message: 'Aplikasi sudah versi terbaru', detail: `Versi ${app.getVersion()}` });
      }
    } catch (e) {
      if (manual) await msg({ type: 'warning', message: 'Gagal memeriksa pembaruan', detail: e.message });
    }
  }

  function initNsis() {
    ({ autoUpdater: updater } = require('electron-updater'));
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true; // bila ditunda, terpasang saat aplikasi ditutup
    updater.logger = { info: (m) => log.log(`[update] ${m}`), warn: (m) => log.warn(`[update] ${m}`), error: (m) => log.error(`[update] ${m}`), debug() {} };
    updater.on('checking-for-update', () => Object.assign(state, { status: 'memeriksa', error: null }));
    updater.on('update-not-available', () => Object.assign(state, { status: 'terbaru' }));
    updater.on('update-available', (info) => Object.assign(state, { status: 'mengunduh', versi: info.version, progres: 0 }));
    updater.on('download-progress', (p) => { state.progres = Math.round(p.percent || 0); const w = getWindow(); if (w) w.setProgressBar((p.percent || 0) / 100); });
    updater.on('error', (e) => { Object.assign(state, { status: 'gagal', error: e.message }); const w = getWindow(); if (w) w.setProgressBar(-1); });
    updater.on('update-downloaded', async (info) => {
      Object.assign(state, { status: 'siap', versi: info.version, progres: 100 });
      const w = getWindow();
      if (w) w.setProgressBar(-1);
      if (asked) return;
      asked = true;
      // Jendela aplikasi menampilkan dialog pembaruan sendiri (lebih rapi); dialog bawaan hanya cadangan.
      if (pembaruan.webAktif()) return;
      const r = await msg({ type: 'info', message: `Versi ${info.version} sudah diunduh`, detail: 'Mulai ulang aplikasi sekarang untuk memasang pembaruan? Data tetap aman di Telegram. Bila memilih Nanti, pembaruan dipasang otomatis saat aplikasi ditutup.', buttons: ['Mulai ulang & pasang', 'Nanti'], defaultId: 0, cancelId: 1 });
      if (r.response === 0) install();
    });
  }

  async function install() {
    try { await beforeInstall(); } catch { /* tetap pasang */ }
    updater.quitAndInstall(true, true); // senyap, lalu buka aplikasi lagi
  }

  async function check(manual = false) {
    if (!enabled) {
      if (manual) await msg({ type: 'info', message: 'Pembaruan otomatis hanya untuk aplikasi Windows yang terpasang', detail: `Versi ${app.getVersion()}` });
      return;
    }
    if (portable) return checkPortable(manual);
    if (state.status === 'siap') { asked = false; return updater.emit('update-downloaded', { version: state.versi }); }
    try {
      const r = await updater.checkForUpdates();
      if (manual) {
        const v = r && r.updateInfo && r.updateInfo.version;
        if (!v || !newer(v, app.getVersion())) await msg({ type: 'info', message: 'Aplikasi sudah versi terbaru', detail: `Versi ${app.getVersion()}` });
        else await msg({ type: 'info', message: `Versi ${v} sedang diunduh`, detail: 'Anda akan diberi tahu bila sudah siap dipasang.' });
      }
    } catch (e) {
      if (manual) await msg({ type: 'warning', message: 'Gagal memeriksa pembaruan', detail: `${e.message}\n\nPeriksa koneksi internet, atau unduh manual dari ${RELEASES}` });
    }
  }

  if (enabled && !portable) {
    try { initNsis(); } catch (e) { log.error(`[update] ${e.message}`); }
  }
  if (enabled) {
    setTimeout(() => check(false), 15000).unref();
    setInterval(() => check(false), SIX_HOURS).unref();
  }
  const api = { check, state, portable, releasesUrl: RELEASES, install: () => (state.status === 'siap' ? install() : null) };
  pembaruan.set(api);
  return api;
}

module.exports = { setupUpdater, newer };
