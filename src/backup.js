'use strict';
// Cadangan arsip: penamaan folder/berkas yang sama untuk Google Drive dan ekspor ZIP,
// serta pengiriman cadangan otomatis ke Google Drive lewat Google Apps Script milik instansi.
const { safeName } = require('./zip');

const pad = (n) => String(n ?? '').padStart(4, '0');

/** Lokasi berkas surat di arsip: [folder...] + nama berkas. */
function letterPath(l, f) {
  const dir = [];
  if (l.ruang === 'kerjasama') dir.push('Ruang Kerjasama');
  dir.push(l.jenis === 'masuk' ? 'Surat Masuk' : 'Surat Keluar', String(l.tahun || (l.tanggal || '').slice(0, 4) || 'Tanpa Tahun'));
  const name = `${pad(l.no)} - ${safeName(l.perihal, 60)} - ${safeName(f.name, 80)}`;
  return { dir, name };
}

function cutiPath(c, f) {
  return { dir: ['Surat Cuti', String((c.mulai || c.createdAt || '').slice(0, 4) || 'Tanpa Tahun')], name: `${safeName(c.nomor, 20)} - ${safeName(c.nama, 50)} - ${safeName(f.name, 80)}` };
}

/** Semua berkas di arsip beserta pemiliknya. `ruang` null = semua ruang. */
function allFiles(store, { ruang = null, tahun = '' } = {}) {
  const out = [];
  for (const l of store.letters) {
    if (ruang && l.ruang !== ruang) continue;
    if (tahun && String(l.tahun) !== String(tahun)) continue;
    for (const f of l.files) out.push({ kind: 'surat', owner: l, file: f, ...letterPath(l, f) });
  }
  if (!ruang || ruang === 'umum') {
    for (const c of store.cuti || []) {
      if (c.deletedAt) continue;
      if (tahun && !(c.mulai || '').startsWith(String(tahun))) continue;
      for (const f of c.files || []) out.push({ kind: 'cuti', owner: c, file: f, ...cutiPath(c, f) });
    }
  }
  return out;
}

/**
 * Pengirim cadangan ke Google Drive. Aplikasi mengirim berkas ke Web App Google Apps Script
 * (dibuat sekali oleh admin di akun Google kampus), lalu skrip itu menyimpannya ke folder Drive.
 */
class DriveBackup {
  constructor({ store, logger = console, fetchImpl = fetch }) {
    this.store = store;
    this.log = logger;
    this.fetch = fetchImpl;
    this.running = null;
    this.status = { at: null, ok: null, error: null, uploaded: 0 };
    this.queue = new Map(); // fileUniqueId -> buffer (berkas baru diunggah dari perangkat ini)
    this._timer = null;
  }

  get settings() { return this.store.settings; }
  get enabled() { return !!(this.settings.driveAktif && this.settings.driveUrl && this.settings.driveToken); }

  async call(body) {
    const res = await this.fetch(this.settings.driveUrl, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: this.settings.driveToken, ...body }),
      redirect: 'follow',
      signal: AbortSignal.timeout(180000),
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`HTTP ${res.status}: Web App menolak akses. Deploy ulang dengan "Who has access: Anyone" (bukan "Anyone with Google account" atau "hanya domain"), lalu pakai URL dari Deploy (berakhiran /exec, bukan /dev)`);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch {
      throw new Error(res.ok ? 'Jawaban Google Apps Script tidak dikenali. Pastikan Web App di-deploy dengan akses "Anyone".' : `HTTP ${res.status}`);
    }
    if (!data.ok) throw new Error(data.error || 'Gagal menyimpan ke Google Drive');
    return data;
  }

  ping() { return this.call({ action: 'ping' }); }

  /** Dipanggil setelah berkas baru dikirim ke Telegram: simpan isinya sebentar agar tidak perlu diunduh ulang. */
  remember(rec, buffer) {
    if (!this.enabled || !rec || !rec.fileUniqueId) return;
    this.queue.set(rec.fileUniqueId, buffer);
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.run({ onlyQueued: true }).catch(() => {}), 3000);
    if (this._timer.unref) this._timer.unref();
  }

  pendingCount() {
    return allFiles(this.store).filter((x) => !x.file.driveId).length;
  }

  /** Mencadangkan semua berkas yang belum ada di Drive (atau hanya yang baru diunggah). */
  run({ onlyQueued = false, withIndex = !onlyQueued } = {}) {
    if (!this.enabled) return Promise.resolve(null);
    if (this.running) return this.running;
    this.running = this._run({ onlyQueued, withIndex }).finally(() => { this.running = null; });
    return this.running;
  }

  async _run({ onlyQueued, withIndex }) {
    let uploaded = 0;
    try {
      const items = allFiles(this.store).filter((x) => !x.file.driveId && (!onlyQueued || this.queue.has(x.file.fileUniqueId)));
      for (const it of items) {
        let buf = this.queue.get(it.file.fileUniqueId);
        if (!buf) {
          const r = await this.store.tg.fetchFile(it.file.fileId);
          buf = Buffer.from(await r.arrayBuffer());
        }
        const res = await this.call({ action: 'upload', path: it.dir, name: it.name, mime: it.file.mime || 'application/octet-stream', data: buf.toString('base64') });
        this.queue.delete(it.file.fileUniqueId);
        await this.store.markBackedUp(it.kind, it.owner.id, it.file.id, res.id || 'ok');
        uploaded++;
      }
      if (withIndex) {
        const data = Buffer.from(JSON.stringify(this.store._serialize(), null, 1));
        await this.call({ action: 'upload', path: ['Data'], name: 'data-persuratan.json', mime: 'application/json', replace: true, data: data.toString('base64') });
      }
      this.status = { at: new Date().toISOString(), ok: true, error: null, uploaded };
      if (uploaded) this.log.info(`[cadangan] ${uploaded} berkas dicadangkan ke Google Drive`);
    } catch (e) {
      this.status = { at: new Date().toISOString(), ok: false, error: e.message, uploaded };
      this.log.warn(`[cadangan] gagal: ${e.message}`);
    }
    return this.status;
  }

  /** Penyapuan harian: hanya satu perangkat per hari yang menjalankannya. */
  start(intervalMs = 15 * 60 * 1000) {
    const tick = async () => {
      if (!this.enabled) return;
      if (await this.store.claimDaily('cadanganTerakhir')) await this.run();
    };
    const t = setInterval(() => tick().catch(() => {}), intervalMs);
    if (t.unref) t.unref();
    const t2 = setTimeout(() => tick().catch(() => {}), 60000);
    if (t2.unref) t2.unref();
    return { tick, stop: () => clearInterval(t) };
  }
}

/** Kode Google Apps Script yang ditempel admin di script.google.com. */
function appsScript(token) {
  return `// Sistem Persuratan: penerima cadangan ke Google Drive.
// 1) Buka https://script.google.com dengan akun Google kampus, buat proyek baru, tempel kode ini.
// 2) Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Lalu Deploy dan izinkan aksesnya.
// 3) Salin URL Web App (berakhiran /exec) ke Pengaturan aplikasi.
const TOKEN = '${token}';
const FOLDER_UTAMA = 'Arsip Sistem Persuratan';

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    if (req.token !== TOKEN) return out({ ok: false, error: 'Token cadangan salah' });
    let folder = sub(DriveApp.getRootFolder(), FOLDER_UTAMA);
    (req.path || []).forEach(function (p) { folder = sub(folder, String(p)); });
    if (req.action === 'ping') return out({ ok: true, folder: folder.getUrl() });
    if (req.replace) {
      const old = folder.getFilesByName(req.name);
      while (old.hasNext()) old.next().setTrashed(true);
    }
    const blob = Utilities.newBlob(Utilities.base64Decode(req.data), req.mime || 'application/octet-stream', req.name);
    const f = folder.createFile(blob);
    return out({ ok: true, id: f.getId() });
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  }
}

function sub(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
}

module.exports = { DriveBackup, appsScript, allFiles, letterPath, cutiPath };
