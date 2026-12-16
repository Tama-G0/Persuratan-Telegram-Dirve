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
  constructor({ telegram, chatId, dataDir, syncDelayMs = 3000, logger = console }) {
    this.tg = telegram;
    this.chatId = chatId;
    this.dataDir = dataDir;
    this.cachePath = path.join(dataDir, INDEX_FILENAME);
    this.syncDelayMs = syncDelayMs;
    this.log = logger;
    this.letters = [];
    this.counters = {}; // { "masuk-2026": 12 }
    this.indexMessageId = null;
    this.updatedAt = null;
    this._syncTimer = null;
    this._syncChain = Promise.resolve();
    this._dirty = false;
    this.lastSync = { at: null, ok: null, error: null };
  }

  // ---------- muat & simpan ----------

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const local = await this._readLocal();
    let remote = null;
    try {
      remote = await this._readRemote();
    } catch (err) {
      this.log.warn(`[store] Gagal membaca indeks dari Telegram: ${err.message}`);
    }
    // Pakai versi yang paling baru.
    const pick = [local, remote]
      .filter(Boolean)
      .sort((a, b) => String(b.data.updatedAt || '').localeCompare(String(a.data.updatedAt || '')))[0];
    if (pick) {
      this._apply(pick.data);
      // Pesan indeks yang sedang disematkan di Telegram selalu jadi acuan untuk dihapus saat sinkron berikutnya.
      this.indexMessageId = (remote && remote.messageId) || (local && local.messageId) || null;
      this.log.info(`[store] Indeks dimuat dari ${pick.source}: ${this.letters.length} surat`);
      if (pick.source === 'lokal' && (!remote || remote.data.updatedAt !== pick.data.updatedAt)) {
        this._dirty = true;
        this.scheduleSync(0);
      }
    } else {
      this.log.info('[store] Belum ada indeks, mulai dari kosong');
    }
  }

  _apply(data) {
    this.letters = Array.isArray(data.letters) ? data.letters : [];
    this.counters = data.counters || {};
    this.updatedAt = data.updatedAt || null;
  }

  _serialize() {
    return {
      app: 'persuratan-telegram-drive',
      version: 1,
      updatedAt: this.updatedAt,
      counters: this.counters,
      letters: this.letters,
    };
  }

  async _readLocal() {
    try {
      const raw = await fs.readFile(this.cachePath, 'utf8');
      const data = JSON.parse(raw);
      return { source: 'lokal', data, messageId: data._indexMessageId || null };
    } catch {
      return null;
    }
  }

  async _readRemote() {
    const chat = await this.tg.getChat(this.chatId);
    const pinned = chat.pinned_message;
    if (!pinned || !pinned.document || pinned.document.file_name !== INDEX_FILENAME) return null;
    const res = await this.tg.fetchFile(pinned.document.file_id);
    const data = JSON.parse(await res.text());
    return { source: 'Telegram', data, messageId: pinned.message_id };
  }

  async _writeLocal() {
    const data = { ...this._serialize(), _indexMessageId: this.indexMessageId };
    const tmp = `${this.cachePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, this.cachePath);
  }

  async _touch() {
    this.updatedAt = new Date().toISOString();
    this._dirty = true;
    await this._writeLocal();
    this.scheduleSync();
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
    const previous = this.indexMessageId;
    try {
      const buffer = Buffer.from(JSON.stringify(this._serialize()));
      const msg = await this.tg.sendDocument(this.chatId, {
        buffer,
        filename: INDEX_FILENAME,
        mimetype: 'application/json',
        caption: `${INDEX_MARKER}\nIndeks basis data persuratan (${this.letters.length} surat).\nDiperbarui: ${this.updatedAt}\nJangan hapus atau lepas sematan pesan ini.`,
      });
      this.indexMessageId = msg.message_id;
      await this.tg.pinChatMessage(this.chatId, msg.message_id);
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
    return s;
  }

  async create(input, file, user) {
    const meta = validate(input);
    if (!file) throw httpError(400, 'Berkas surat wajib diunggah');
    const id = crypto.randomUUID();
    const agenda = this._nextAgenda(meta.jenis, meta.tanggal);
    const letter = {
      id,
      agenda,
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
    this.letters.push(letter);
    await this._touch();
    return letter;
  }

  async update(id, input) {
    const letter = this.get(id);
    if (!letter) throw httpError(404, 'Surat tidak ditemukan');
    const meta = validate({ ...letter, ...input });
    Object.assign(letter, meta, { updatedAt: new Date().toISOString() });
    if (letter.file && letter.file.messageId) {
      await this.tg.editMessageCaption(this.chatId, letter.file.messageId, caption(letter)).catch((e) => {
        if (!/not modified/i.test(e.message)) this.log.warn(`[store] Gagal memperbarui caption: ${e.message}`);
      });
    }
    await this._touch();
    return letter;
  }

  async remove(id) {
    const idx = this.letters.findIndex((l) => l.id === id);
    if (idx === -1) throw httpError(404, 'Surat tidak ditemukan');
    const [letter] = this.letters.splice(idx, 1);
    let warning = null;
    if (letter.file && letter.file.messageId) {
      await this.tg.deleteMessage(this.chatId, letter.file.messageId).catch((e) => {
        warning = `Data dihapus, tetapi pesan di Telegram gagal dihapus: ${e.message}`;
        this.log.warn(`[store] ${warning}`);
      });
    }
    await this._touch();
    return { letter, warning };
  }

  async openFile(id) {
    const letter = this.get(id);
    if (!letter || !letter.file) throw httpError(404, 'Surat tidak ditemukan');
    const res = await this.tg.fetchFile(letter.file.fileId);
    return { letter, res };
  }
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

module.exports = { LetterStore, validate, caption, INDEX_FILENAME, httpError };
