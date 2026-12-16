'use strict';
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const INDEX_FILENAME = 'persuratan-index.json';
const INDEX_MARKER = '#INDEX_PERSURATAN';
const JENIS = ['masuk', 'keluar'];
const SIFAT = ['biasa', 'penting', 'segera', 'rahasia'];

/**
 * Penyimpanan surat dengan Telegram sebagai basis data:
 *  - Setiap berkas surat dikirim sebagai dokumen ke channel/grup privat.
 *  - Metadata seluruh surat disimpan sebagai berkas JSON (indeks) yang juga
 *    dikirim ke channel dan disematkan (pin), sehingga data bisa dipulihkan
 *    dari Telegram kapan saja, bahkan di server baru.
 *  - Salinan indeks juga disimpan di disk lokal sebagai cache.
 */
class LetterStore {
  constructor({ telegram, chatId, dataDir, syncDelayMs = 1000, refreshMinMs = 10000, logger = console }) {
    this.tg = telegram;
    this.chatId = chatId;
    this.dataDir = dataDir;
    this.cachePath = path.join(dataDir, INDEX_FILENAME);
    this.syncDelayMs = syncDelayMs;
    this.log = logger;
    this.letters = [];
    this.deleted = {}; // { id: waktu dihapus }
    this.counters = {}; // { "masuk-2026": 12 }
    this.account = null; // { username, salt, hash, updatedAt }
    this.refreshMinMs = refreshMinMs;
    this._lastRefresh = 0;
    this._refreshing = null;
    this._mutateChain = Promise.resolve();
    this.indexMessageId = null;
    this.updatedAt = null;
    this._syncTimer = null;
    this._syncChain = Promise.resolve();
    this._dirty = false;
    this.lastSync = { at: null, ok: null, error: null };
  }

  // ---------- muat, gabung & sinkron ----------

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const local = await this._readLocal();
    if (local) {
      this._apply(local.data);
      this.indexMessageId = local.messageId;
      if (local.data._pending) { this._dirty = true; this.scheduleSync(0); }
    }
    try {
      await this.refresh({ force: true });
    } catch (err) {
      this.log.warn(`[store] Gagal membaca indeks dari Telegram: ${err.message}`);
    }
    this.log.info(`[store] Indeks dimuat: ${this.letters.length} surat`);
  }

  _apply(data) {
    this.letters = Array.isArray(data.letters) ? data.letters : [];
    this.deleted = data.deleted || {};
    this.counters = data.counters || {};
    this.account = data.account || null;
    this.updatedAt = data.updatedAt || null;
  }

  _serialize() {
    return {
      app: 'persuratan-telegram-drive',
      version: 2,
      updatedAt: this.updatedAt,
      counters: this.counters,
      account: this.account,
      deleted: this.deleted,
      letters: this.letters,
    };
  }

  _fingerprint(data) {
    const d = data || this._serialize();
    return JSON.stringify([d.letters || [], d.deleted || {}, d.counters || {}, d.account || null]);
  }

  /**
   * Menggabungkan indeks dari perangkat lain ke data lokal.
   * Per surat dipakai versi dengan updatedAt terbaru; surat yang dihapus dicatat
   * sebagai "deleted" supaya tidak muncul kembali.
   */
  _merge(remote) {
    const deleted = { ...(remote.deleted || {}) };
    for (const [id, at] of Object.entries(this.deleted)) if (!deleted[id] || deleted[id] < at) deleted[id] = at;
    const byId = new Map();
    for (const l of [...(remote.letters || []), ...this.letters]) {
      const cur = byId.get(l.id);
      if (!cur || (l.updatedAt || '') > (cur.updatedAt || '')) byId.set(l.id, l);
    }
    const letters = [...byId.values()].filter((l) => !deleted[l.id] || deleted[l.id] < (l.updatedAt || ''));
    const counters = { ...(remote.counters || {}) };
    for (const [k, v] of Object.entries(this.counters)) counters[k] = Math.max(counters[k] || 0, v);
    const accounts = [remote.account, this.account].filter(Boolean)
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    this.letters = letters;
    this.deleted = deleted;
    this.counters = counters;
    this.account = accounts[0] || null;
    if ((remote.updatedAt || '') > (this.updatedAt || '')) this.updatedAt = remote.updatedAt;
  }

  /** Membaca indeks terbaru dari Telegram bila ada perubahan dari perangkat lain. */
  refresh({ force = false } = {}) {
    if (!force && Date.now() - this._lastRefresh < this.refreshMinMs) return Promise.resolve(false);
    if (this._refreshing) return this._refreshing;
    this._refreshing = (async () => {
      try {
        this._lastRefresh = Date.now();
        const remote = await readRemoteIndex(this.tg, this.chatId, this.indexMessageId);
        if (!remote) {
          if (this.letters.length || this.account) { this._dirty = true; this.scheduleSync(0); }
          return false;
        }
        if (remote.unchanged) return false;
        const before = this._fingerprint();
        this._merge(remote.data);
        this.indexMessageId = remote.messageId;
        // Ada data lokal yang belum ada di Telegram -> unggah ulang.
        if (this._fingerprint() !== this._fingerprint(remote.data)) { this._dirty = true; this.scheduleSync(0); }
        await this._writeLocal();
        return this._fingerprint() !== before;
      } finally {
        this._refreshing = null;
      }
    })();
    return this._refreshing;
  }

  async _readLocal() {
    try {
      const raw = await fs.readFile(this.cachePath, 'utf8');
      const data = JSON.parse(raw);
      return { data, messageId: data._indexMessageId || null };
    } catch {
      return null;
    }
  }

  async _writeLocal() {
    const data = { ...this._serialize(), _indexMessageId: this.indexMessageId, _pending: this._dirty };
    const tmp = `${this.cachePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, this.cachePath);
  }

  /** Menjalankan perubahan secara berurutan, setelah mengambil data terbaru dari Telegram. */
  mutate(fn) {
    const run = this._mutateChain.then(async () => {
      await this.refresh({ force: true }).catch((e) => this.log.warn(`[store] Gagal mengambil data terbaru: ${e.message}`));
      const result = await fn(); // bila fn melempar error, tidak ada yang disimpan
      this.updatedAt = new Date().toISOString();
      this._dirty = true;
      await this._writeLocal();
      this.scheduleSync();
      return result;
    });
    this._mutateChain = run.catch(() => {});
    return run;
  }

  scheduleSync(delay = this.syncDelayMs) {
    clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => {
      this._syncTimer = null;
      this.flush().catch(() => {});
    }, delay);
    if (this._syncTimer.unref) this._syncTimer.unref();
  }

  /** Mengunggah indeks terbaru ke Telegram dan menyematkannya. */
  flush() {
    clearTimeout(this._syncTimer);
    this._syncTimer = null;
    this._syncChain = this._syncChain.then(() => this._doSync()).catch(() => {});
    return this._syncChain;
  }

  async _doSync() {
    if (!this._dirty) return;
    this._dirty = false;
    try {
      // Gabungkan dulu perubahan perangkat lain agar tidak tertimpa.
      const remote = await readRemoteIndex(this.tg, this.chatId, this.indexMessageId);
      if (remote && !remote.unchanged) {
        this._merge(remote.data);
        this.indexMessageId = remote.messageId;
      }
      const previous = this.indexMessageId;
      const buffer = Buffer.from(JSON.stringify(this._serialize()));
      const msg = await this.tg.sendDocument(this.chatId, {
        buffer,
        filename: INDEX_FILENAME,
        mimetype: 'application/json',
        caption: `${INDEX_MARKER}\nIndeks basis data persuratan (${this.letters.length} surat).\nDiperbarui: ${this.updatedAt}\nJangan hapus atau lepas sematan pesan ini.`,
      });
      this.indexMessageId = msg.message_id;
      await this.tg.pinChatMessage(this.chatId, msg.message_id);
      // Bila perangkat lain menyematkan indeksnya tepat setelah kita, gabungkan lagi di putaran berikutnya.
      const check = await this.tg.getChat(this.chatId).catch(() => null);
      if (check && check.pinned_message && check.pinned_message.message_id !== msg.message_id) {
        this._lastRefresh = 0;
        setTimeout(() => this.refresh({ force: true }).catch(() => {}), 200).unref();
      }
      if (previous && previous !== msg.message_id) {
        await this.tg.deleteMessage(this.chatId, previous).catch((e) =>
          this.log.warn(`[store] Gagal menghapus indeks lama: ${e.message}`));
      }
      await this._writeLocal();
      this.lastSync = { at: new Date().toISOString(), ok: true, error: null };
    } catch (err) {
      this._dirty = true;
      this.lastSync = { at: new Date().toISOString(), ok: false, error: err.message };
      this.log.error(`[store] Sinkronisasi indeks ke Telegram gagal: ${err.message}`);
      this.scheduleSync(Math.max(this.syncDelayMs, 30000));
    }
  }

  // ---------- akun login ----------

  setAccount(username, password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 32).toString('hex');
    return this.mutate(() => { this.account = { username, salt, hash, updatedAt: new Date().toISOString() }; });
  }

  checkLogin(username, password) {
    const a = this.account;
    if (!a) return false;
    const hash = crypto.scryptSync(String(password), a.salt, 32);
    const okHash = crypto.timingSafeEqual(hash, Buffer.from(a.hash, 'hex'));
    const okUser = String(username).toLowerCase() === a.username.toLowerCase();
    return okHash && okUser;
  }

  // ---------- operasi surat ----------

  _nextAgenda(jenis, tanggal) {
    const year = String(tanggal).slice(0, 4);
    const key = `${jenis}-${year}`;
    this.counters[key] = (this.counters[key] || 0) + 1;
    return `${jenis === 'masuk' ? 'SM' : 'SK'}/${String(this.counters[key]).padStart(4, '0')}/${year}`;
  }

  list(filters = {}) {
    const q = (filters.q || '').trim().toLowerCase();
    let items = this.letters.filter((l) => {
      if (filters.jenis && l.jenis !== filters.jenis) return false;
      if (filters.sifat && l.sifat !== filters.sifat) return false;
      if (filters.dari && l.tanggal < filters.dari) return false;
      if (filters.sampai && l.tanggal > filters.sampai) return false;
      if (filters.klasifikasi && (l.klasifikasi || '').toLowerCase() !== filters.klasifikasi.toLowerCase()) return false;
      if (q) {
        const hay = [l.agenda, l.nomor, l.perihal, l.pihak, l.klasifikasi, l.keterangan, l.file && l.file.name]
          .filter(Boolean).join(' ').toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    items = items.sort((a, b) => (b.tanggal || '').localeCompare(a.tanggal || '') ||
      (b.createdAt || '').localeCompare(a.createdAt || ''));
    return items;
  }

  get(id) {
    return this.letters.find((l) => l.id === id) || null;
  }

  stats() {
    const year = String(new Date().getFullYear());
    const s = { total: this.letters.length, masuk: 0, keluar: 0, tahunIni: 0, totalBytes: 0 };
    for (const l of this.letters) {
      s[l.jenis] = (s[l.jenis] || 0) + 1;
      if ((l.tanggal || '').startsWith(year)) s.tahunIni++;
      s.totalBytes += (l.file && l.file.size) || 0;
    }
    s.lastSync = this.lastSync;
    s.pendingSync = this._dirty;
    s.version = this.updatedAt;
    return s;
  }

  async create(input, file, user) {
    const meta = validate(input);
    if (!file) throw httpError(400, 'Berkas surat wajib diunggah');
    const id = crypto.randomUUID();
    const letter = {
      id,
      agenda: '(baru)',
      ...meta,
      file: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: user || null,
    };
    const msg = await this.tg.sendDocument(this.chatId, {
      buffer: file.buffer,
      filename: file.originalname,
      mimetype: file.mimetype,
      caption: caption(letter),
    });
    const doc = msg.document || {};
    letter.file = {
      name: file.originalname,
      size: doc.file_size || file.size,
      mime: doc.mime_type || file.mimetype,
      fileId: doc.file_id,
      fileUniqueId: doc.file_unique_id,
      messageId: msg.message_id,
    };
    // Nomor agenda diambil setelah data terbaru dari perangkat lain digabung.
    await this.mutate(() => {
      letter.agenda = this._nextAgenda(meta.jenis, meta.tanggal);
      this.letters.push(letter);
    });
    await this._updateCaption(letter);
    return letter;
  }

  async update(id, input) {
    const letter = await this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat tidak ditemukan');
      const meta = validate({ ...l, ...input });
      Object.assign(l, meta, { updatedAt: new Date().toISOString() });
      return l;
    });
    await this._updateCaption(letter);
    return letter;
  }

  async _updateCaption(letter) {
    if (!letter.file || !letter.file.messageId) return;
    await this.tg.editMessageCaption(this.chatId, letter.file.messageId, caption(letter)).catch((e) => {
      if (!/not modified/i.test(e.message)) this.log.warn(`[store] Gagal memperbarui caption: ${e.message}`);
    });
  }

  async remove(id) {
    const letter = await this.mutate(() => {
      const idx = this.letters.findIndex((l) => l.id === id);
      if (idx === -1) throw httpError(404, 'Surat tidak ditemukan');
      const [l] = this.letters.splice(idx, 1);
      this.deleted[id] = new Date().toISOString();
      return l;
    });
    let warning = null;
    if (letter.file && letter.file.messageId) {
      await this.tg.deleteMessage(this.chatId, letter.file.messageId).catch((e) => {
        warning = `Data dihapus, tetapi pesan di Telegram gagal dihapus: ${e.message}`;
        this.log.warn(`[store] ${warning}`);
      });
    }
    return { letter, warning };
  }

  async openFile(id) {
    const letter = this.get(id);
    if (!letter || !letter.file) throw httpError(404, 'Surat tidak ditemukan');
    const res = await this.tg.fetchFile(letter.file.fileId);
    return { letter, res };
  }
}

/** Membaca indeks yang disematkan. Bila messageId sama dengan knownMessageId, isi berkas tidak diunduh ulang. */
async function readRemoteIndex(tg, chatId, knownMessageId = null) {
  const chat = await tg.getChat(chatId);
  const pinned = chat.pinned_message;
  if (!pinned || !pinned.document || pinned.document.file_name !== INDEX_FILENAME) return null;
  if (knownMessageId && pinned.message_id === knownMessageId) return { unchanged: true, messageId: pinned.message_id };
  const res = await tg.fetchFile(pinned.document.file_id);
  const data = JSON.parse(await res.text());
  return { data, messageId: pinned.message_id };
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(v, max = 500) {
  return v === undefined || v === null ? '' : String(v).trim().slice(0, max);
}

function validate(input) {
  const meta = {
    jenis: str(input.jenis, 10).toLowerCase(),
    nomor: str(input.nomor, 120),
    tanggal: str(input.tanggal, 10),
    tanggalDiterima: str(input.tanggalDiterima, 10),
    perihal: str(input.perihal, 300),
    pihak: str(input.pihak, 200),
    klasifikasi: str(input.klasifikasi, 100),
    sifat: str(input.sifat, 20).toLowerCase() || 'biasa',
    keterangan: str(input.keterangan, 1000),
  };
  if (!JENIS.includes(meta.jenis)) throw httpError(400, 'Jenis surat harus "masuk" atau "keluar"');
  if (!meta.nomor) throw httpError(400, 'Nomor surat wajib diisi');
  if (!DATE_RE.test(meta.tanggal)) throw httpError(400, 'Tanggal surat wajib diisi (format YYYY-MM-DD)');
  if (meta.tanggalDiterima && !DATE_RE.test(meta.tanggalDiterima)) throw httpError(400, 'Format tanggal diterima tidak valid');
  if (!meta.perihal) throw httpError(400, 'Perihal wajib diisi');
  if (!meta.pihak) throw httpError(400, meta.jenis === 'masuk' ? 'Pengirim wajib diisi' : 'Tujuan wajib diisi');
  if (!SIFAT.includes(meta.sifat)) throw httpError(400, 'Sifat surat tidak valid');
  return meta;
}

function caption(l) {
  const lines = [
    `#SURAT_${l.jenis.toUpperCase()} #${l.sifat}`,
    `Agenda: ${l.agenda}`,
    `Nomor: ${l.nomor}`,
    `Tanggal: ${l.tanggal}`,
    `${l.jenis === 'masuk' ? 'Dari' : 'Kepada'}: ${l.pihak}`,
    `Perihal: ${l.perihal}`,
  ];
  if (l.klasifikasi) lines.push(`Klasifikasi: ${l.klasifikasi}`);
  if (l.keterangan) lines.push(`Ket: ${l.keterangan}`);
  lines.push(`ID: ${l.id}`);
  return lines.join('\n').slice(0, 1024);
}

module.exports = { LetterStore, validate, caption, readRemoteIndex, INDEX_FILENAME, httpError };
