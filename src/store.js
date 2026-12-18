'use strict';
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const INDEX_FILENAME = 'persuratan-index.json';
const INDEX_MARKER = '#INDEX_PERSURATAN';
const JENIS = ['masuk', 'keluar'];
const SIFAT = ['biasa', 'penting', 'segera', 'rahasia'];
const STATUS = ['baru', 'diproses', 'selesai'];
const ROLES = ['superadmin', 'admin', 'admin_umum', 'admin_prodi', 'admin_kerjasama', 'staf', 'pimpinan', 'pegawai'];
const RANK = { superadmin: 3, admin: 2, admin_umum: 1, admin_prodi: 1, admin_kerjasama: 1, staf: 1, pimpinan: 1, pegawai: 0 };
const RUANG = ['umum', 'kerjasama'];
const { ruangAkses, BAGIAN, bagianOf } = require('./akses');
const { installCuti, normalizeCuti, CUTI_SETTINGS } = require('./cuti');
const { installAlur, isKonsep } = require('./alur');
const MAX_ACTIVITY = 2000;
const MAX_FILES = 10;
const ROMAWI = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

const DEFAULT_SETTINGS = {
  namaInstansi: '',
  kodeInstansi: '',
  formatNomor: '{no}/{kode}/{instansi}/{bulan}/{tahun}',
  pengingatAktif: true,
  pengingatJam: 7,
  ...CUTI_SETTINGS,
  // Penanda tangan lembar disposisi
  disposisiKota: '',
  disposisiJabatan: 'Pimpinan',
  disposisiNama: '',
  disposisiNip: '',
  logo: '', // data URL gambar; kosong = logo bawaan
  // Cadangan otomatis ke Google Drive (lewat Google Apps Script)
  driveAktif: false,
  driveUrl: '',
  driveToken: '',
  updatedAt: '',
};
const DISPOSISI_SETTINGS = ['disposisiKota', 'disposisiJabatan', 'disposisiNama', 'disposisiNip'];
const MAX_LOGO_CHARS = 600 * 1024;

const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(6).toString('hex');

/** Tanggal lokal (zona waktu komputer) format YYYY-MM-DD. */
function localDate(d = new Date()) {
  const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return t.toISOString().slice(0, 10);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(password), salt, 32).toString('hex') };
}

/** Menyesuaikan data surat lama (satu berkas) ke format baru (banyak lampiran). */
function normalizeLetter(l) {
  if (!Array.isArray(l.files)) {
    l.files = l.file ? [{ id: 'f1', ...l.file }] : [];
  }
  delete l.file;
  if (!Array.isArray(l.disposisi)) l.disposisi = [];
  if (!Array.isArray(l.history)) l.history = [];
  if (!STATUS.includes(l.status)) l.status = 'baru';
  if (l.tenggat === undefined) l.tenggat = '';
  if (!RUANG.includes(l.ruang)) l.ruang = 'umum';
  // Nomor urut agenda (No) dan tahunnya; data lama diambil dari teks agenda, mis. SM/0007/2026.
  if (!Number.isInteger(l.no)) {
    const m = /(\d+)\/(\d{4})$/.exec(l.agenda || '');
    l.no = m ? Number(m[1]) : null;
    if (m && !l.tahun) l.tahun = m[2];
  }
  if (!l.tahun) l.tahun = String(l.tanggal || '').slice(0, 4);
  if (!Array.isArray(l.ekspedisi)) l.ekspedisi = [];
  if (l.batal === undefined) l.batal = null;
  return l;
}

/**
 * Penyimpanan surat dengan Telegram sebagai basis data:
 *  - Setiap berkas surat dikirim sebagai dokumen ke channel/grup privat.
 *  - Metadata seluruh surat, pengguna, dan pengaturan disimpan sebagai berkas
 *    JSON (indeks) yang dikirim ke channel dan disematkan (pin), sehingga data
 *    bisa dipulihkan dari Telegram kapan saja dan dipakai dari banyak perangkat.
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
    this.cuti = [];
    this.deleted = {}; // { id: waktu dihapus permanen }
    this.sampah = []; // surat yang dihapus (bisa dipulihkan selama 30 hari)
    this.counters = {}; // { "masuk-2026": 12, "nomor-keluar-2026": 3 }
    this.users = {}; // { username_kecil: { username, nama, role, salt, hash, updatedAt, deletedAt } }
    this.settings = { ...DEFAULT_SETTINGS };
    this.meta = {}; // { pengingatTerakhir: 'YYYY-MM-DD' }
    this.activity = []; // log aktivitas: { id, at, by, aksi, detail }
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
    require('./akses').setUserLookup((name) => this.getUser(name));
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
    this.log.info(`[store] Indeks dimuat: ${this.letters.length} surat, ${this.activeUsers().length} pengguna`);
  }

  static normalize(data) {
    const d = { ...data };
    d.letters = (Array.isArray(d.letters) ? d.letters : []).map((l) => normalizeLetter({ ...l }));
    d.sampah = (Array.isArray(d.sampah) ? d.sampah : []).map((l) => normalizeLetter({ ...l }));
    d.cuti = (Array.isArray(d.cuti) ? d.cuti : []).map((c) => normalizeCuti(c));
    d.users = { ...(d.users || {}) };
    if (d.account && !Object.keys(d.users).length) {
      // Migrasi dari versi dengan satu akun.
      const a = d.account;
      d.users[a.username.toLowerCase()] = { username: a.username, nama: a.username, role: 'superadmin', salt: a.salt, hash: a.hash, updatedAt: a.updatedAt || '' };
    }
    delete d.account;
    // Pastikan selalu ada Super Admin: admin paling awal dinaikkan (data dari versi sebelum ada Super Admin).
    const active = Object.values(d.users).filter((u) => !u.deletedAt);
    if (active.length && !active.some((u) => u.role === 'superadmin')) {
      const first = active.filter((u) => u.role === 'admin')
        .sort((a, b) => String(a.createdAt || a.updatedAt || '').localeCompare(String(b.createdAt || b.updatedAt || '')) || a.username.localeCompare(b.username))[0];
      if (first) d.users[first.username.toLowerCase()] = { ...first, role: 'superadmin' };
    }
    d.activity = Array.isArray(d.activity) ? d.activity : [];
    d.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
    d.meta = d.meta || {};
    d.deleted = d.deleted || {};
    d.counters = d.counters || {};
    return d;
  }

  _apply(raw) {
    const data = LetterStore.normalize(raw);
    this.letters = data.letters;
    this.sampah = data.sampah;
    this.cuti = data.cuti;
    this.deleted = data.deleted;
    this.counters = data.counters;
    this.users = data.users;
    this.settings = data.settings;
    this.meta = data.meta;
    this.activity = data.activity;
    this.updatedAt = data.updatedAt || null;
  }

  _serialize() {
    return {
      app: 'persuratan-telegram-drive',
      version: 3,
      updatedAt: this.updatedAt,
      counters: this.counters,
      users: this.users,
      settings: this.settings,
      meta: this.meta,
      activity: this.activity,
      deleted: this.deleted,
      letters: this.letters,
      sampah: this.sampah,
      cuti: this.cuti,
    };
  }

  _fingerprint(data) {
    const d = data ? LetterStore.normalize(data) : this._serialize();
    return JSON.stringify([d.letters, d.cuti, d.deleted, d.counters, d.users, d.settings, d.meta, d.activity, d.sampah]);
  }

  /**
   * Menggabungkan indeks dari perangkat lain ke data lokal.
   * Per surat / pengguna dipakai versi dengan updatedAt terbaru; surat yang dihapus
   * dicatat sebagai "deleted" supaya tidak muncul kembali.
   */
  _merge(raw) {
    const remote = LetterStore.normalize(raw);
    const deleted = { ...remote.deleted };
    for (const [id, at] of Object.entries(this.deleted)) if (!deleted[id] || deleted[id] < at) deleted[id] = at;
    const newer = (a, b) => (!b || (a.updatedAt || '') > (b.updatedAt || '') ? a : b);
    const byId = new Map();
    // Surat aktif dan surat di tempat sampah digabung per id; versi terbaru menentukan tempatnya.
    for (const l of [...remote.letters, ...remote.sampah, ...this.letters, ...this.sampah]) byId.set(l.id, newer(l, byId.get(l.id)));
    const counters = { ...remote.counters };
    for (const [k, v] of Object.entries(this.counters)) counters[k] = Math.max(counters[k] || 0, v);
    const users = { ...remote.users };
    for (const [k, u] of Object.entries(this.users)) users[k] = newer(u, users[k]);
    const meta = { ...remote.meta };
    for (const [k, v] of Object.entries(this.meta)) if (!meta[k] || String(v) > String(meta[k])) meta[k] = v;

    const semua = [...byId.values()].filter((l) => !deleted[l.id] || deleted[l.id] < (l.updatedAt || ''));
    this.letters = semua.filter((l) => !l.dihapus);
    this.sampah = semua.filter((l) => l.dihapus);
    const cutiById = new Map();
    for (const c of [...remote.cuti, ...this.cuti]) cutiById.set(c.id, newer(c, cutiById.get(c.id)));
    this.cuti = [...cutiById.values()].filter((c) => !deleted[c.id] || deleted[c.id] < (c.updatedAt || ''));
    this.deleted = deleted;
    this.counters = counters;
    this.users = users;
    this.settings = (remote.settings.updatedAt || '') > (this.settings.updatedAt || '') ? remote.settings : this.settings;
    this.meta = meta;
    const acts = new Map();
    for (const a of [...remote.activity, ...this.activity]) acts.set(a.id, a);
    this.activity = [...acts.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_ACTIVITY);
    if ((remote.updatedAt || '') > (this.updatedAt || '')) this.updatedAt = remote.updatedAt;
    this._fixDuplicates();
  }

  /**
   * Dua komputer yang mencatat surat hampir bersamaan bisa mengambil nomor yang sama.
   * Setelah data digabung, surat yang dibuat belakangan mendapat nomor kosong berikutnya.
   * Urutannya pasti (waktu dibuat, lalu id) sehingga semua komputer memperbaiki dengan cara yang sama.
   */
  _fixDuplicates() {
    const order = (a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || String(a.id).localeCompare(String(b.id));
    const fixed = [];
    const fix = (keyOf, numOf, apply) => {
      const groups = new Map();
      for (const l of this.letters) {
        const n = numOf(l);
        if (!n) continue;
        const k = keyOf(l);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(l);
      }
      for (const list of groups.values()) {
        const used = new Set();
        for (const l of list.sort(order)) {
          const n = numOf(l);
          if (!used.has(n)) { used.add(n); continue; }
          const baru = LetterStore._firstFree(new Set([...list.map(numOf), ...used]));
          used.add(baru);
          apply(l, baru);
          fixed.push(l);
        }
      }
    };
    fix((l) => `${l.ruang}|${l.jenis}|${l.tahun}|${l.buku || ''}`, (l) => l.no, (l, n) => {
      const lama = l.agenda;
      Object.assign(l, { no: n, agenda: lama.replace(/\/\d+\//, `/${String(n).padStart(4, '0')}/`) });
      this._log(null, 'nomor ganda diperbaiki', `${lama} → ${l.agenda}`);
    });
    fix((l) => `${l.ruang}|${l.nomorTahun}`, (l) => l.nomorUrut, (l, n) => {
      const lama = l.nomor;
      l.nomorUrut = n;
      l.nomor = this.formatNomor(n, { tanggal: l.tanggal, kode: l.klasifikasi });
      this._log(null, 'nomor surat ganda diperbaiki', `${lama} → ${l.nomor}`);
    });
    for (const l of fixed) {
      l.updatedAt = now();
      if (this.tg) this._updateCaptions(l).catch(() => {});
    }
    return fixed.length;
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
          if (this.letters.length || Object.keys(this.users).length) { this._dirty = true; this.scheduleSync(0); }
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

  /** Menulis cache lokal secara berurutan (penulisan bersamaan bisa saling bentrok). */
  _writeLocal() {
    this._writeChain = (this._writeChain || Promise.resolve()).catch(() => {}).then(async () => {
      const data = { ...this._serialize(), _indexMessageId: this.indexMessageId, _pending: this._dirty };
      const tmp = `${this.cachePath}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data, null, 2));
      await fs.rename(tmp, this.cachePath);
    });
    return this._writeChain;
  }

  /** Menjalankan perubahan secara berurutan, setelah mengambil data terbaru dari Telegram. */
  mutate(fn) {
    const run = this._mutateChain.then(async () => {
      if (this._pindah) throw httpError(503, 'Arsip sedang dipindahkan ke channel baru. Tunggu sampai selesai.');
      await this.refresh({ force: true }).catch((e) => this.log.warn(`[store] Gagal mengambil data terbaru: ${e.message}`));
      const moved = this.movedInfo();
      if (moved) throw httpError(409, `Arsip sudah dipindahkan ke channel baru (${moved.ke}). Minta Super Admin membuka Pengaturan > Koneksi Telegram di komputer ini dan memilih channel baru.`);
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

  // ---------- pengguna ----------

  activeUsers() {
    return Object.values(this.users).filter((u) => !u.deletedAt);
  }

  getUser(username) {
    const u = this.users[String(username || '').toLowerCase()];
    return u && !u.deletedAt ? u : null;
  }

  publicUser(u) {
    return u ? { username: u.username, nama: u.nama || u.username, role: u.role, unit: u.unit || '', kepegawaian: bagianOf(u) === 'kepegawaian', bagian: bagianOf(u), telegram: u.telegramId ? (u.telegramNama || 'terhubung') : '', telegramId: u.telegramId ? String(u.telegramId) : '', profil: u.profil || null, ...(u.gantiPassword ? { gantiPassword: true } : {}) } : null;
  }

  checkLogin(username, password) {
    const u = this.getUser(username);
    if (!u) {
      hashPassword(password); // samakan waktu proses
      return null;
    }
    const { hash } = hashPassword(password, u.salt);
    const ok = crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.hash, 'hex'));
    return ok ? u : null;
  }

  /** Kode sekali pakai (berlaku 15 menit) untuk menghubungkan akun ke Telegram pribadi. */
  createLinkCode(username) {
    return this.mutate(() => {
      const u = this.getUser(username);
      if (!u) throw httpError(404, 'Pengguna tidak ditemukan');
      u.telegramKode = { kode: crypto.randomBytes(5).toString('hex'), exp: Date.now() + 15 * 60 * 1000 };
      u.updatedAt = now();
      return u.telegramKode.kode;
    });
  }

  /** Dipanggil bot saat pengguna mengirim kode. Mengembalikan pengguna yang terhubung, atau null. */
  linkTelegram(kode, from) {
    kode = String(kode || '').trim().toLowerCase();
    return this.mutate(() => {
      const u = this.activeUsers().find((x) => x.telegramKode && x.telegramKode.kode === kode && x.telegramKode.exp > Date.now());
      if (!u) return null;
      // Satu akun Telegram hanya untuk satu pengguna.
      for (const x of this.activeUsers()) if (x !== u && x.telegramId === from.id) { delete x.telegramId; delete x.telegramNama; x.updatedAt = now(); }
      u.telegramId = from.id;
      u.telegramNama = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : 'Telegram');
      delete u.telegramKode;
      u.updatedAt = now();
      this._log(u.username, 'telegram dihubungkan', u.telegramNama);
      return u;
    });
  }

  unlinkTelegram(username) {
    return this.mutate(() => {
      const u = this.getUser(username);
      if (!u) return;
      delete u.telegramId; delete u.telegramNama; delete u.telegramKode;
      u.updatedAt = now();
      this._log(u.username, 'telegram diputus');
    });
  }

  /** Mencatat aktivitas (dipanggil di dalam mutate). */
  _log(by, aksi, detail = '') {
    this.activity.push({ id: uid(), at: now(), by: by || null, aksi, detail: String(detail || '').slice(0, 300) });
    if (this.activity.length > MAX_ACTIVITY) this.activity = this.activity.slice(-MAX_ACTIVITY);
  }

  logActivity(by, aksi, detail) {
    return this.mutate(() => this._log(by, aksi, detail));
  }

  listActivity({ user, q, limit = 300 } = {}) {
    const ql = String(q || '').toLowerCase();
    return this.activity
      .filter((a) => (!user || String(a.by || '').toLowerCase() === user.toLowerCase())
        && (!ql || `${a.aksi} ${a.detail}`.toLowerCase().includes(ql)))
      .slice(-limit).reverse();
  }

  /** Membuat pengguna pertama (Super Admin). Dipakai saat pengaturan awal. */
  bootstrapAdmin({ username, nama, salt, hash, password }) {
    const cred = password ? hashPassword(password) : { salt, hash };
    return this.mutate(() => {
      if (this.activeUsers().length) return;
      this.users[username.toLowerCase()] = { username, nama: nama || username, role: 'superadmin', ...cred, createdAt: now(), updatedAt: now() };
      this._log(username, 'akun super admin dibuat', username);
    });
  }

  /** Memeriksa apakah `actor` boleh mengelola pengguna `target` dan memberi peran `role`. */
  _assertCanManage(actor, target, role) {
    if (!actor) return; // pemanggilan internal
    const rank = RANK[actor.role] || 0;
    if (rank < 2) throw httpError(403, 'Anda tidak punya izin mengelola pengguna');
    if (target && actor.role !== 'superadmin' && (RANK[target.role] || 0) >= 2) {
      throw httpError(403, 'Hanya Super Admin yang bisa mengubah atau menghapus akun Admin');
    }
    if (role && actor.role !== 'superadmin' && (RANK[role] || 0) >= 2) {
      throw httpError(403, 'Hanya Super Admin yang bisa memberi peran Admin atau Super Admin');
    }
  }

  _superCount() {
    return this.activeUsers().filter((x) => x.role === 'superadmin').length;
  }

  addUser({ username, nama, role, password, unit, kepegawaian, bagian }, actor = null) {
    username = str(username, 40);
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw httpError(400, 'Username 3–40 karakter: huruf, angka, titik, garis bawah, atau strip');
    if (!ROLES.includes(role)) throw httpError(400, 'Peran tidak valid');
    if (String(password || '').length < 6) throw httpError(400, 'Password minimal 6 karakter');
    this._assertCanManage(actor, null, role);
    return this.mutate(() => {
      if (this.getUser(username)) throw httpError(400, 'Username sudah dipakai');
      const bg = BAGIAN.includes(bagian) ? bagian : (!!kepegawaian && kepegawaian !== 'false' ? 'kepegawaian' : '');
      const u = { username, nama: str(nama, 100) || username, role, unit: str(unit, 60), bagian: bg, kepegawaian: bg === 'kepegawaian', ...hashPassword(password), ...(actor ? { gantiPassword: true } : {}), createdAt: now(), updatedAt: now() };
      this.users[username.toLowerCase()] = u;
      this._log(actor && actor.username, 'pengguna ditambah', `${username} (${role})`);
      return this.publicUser(u);
    });
  }

  updateUser(username, { nama, role, password, unit, kepegawaian, bagian, telegramId }, actor = null) {
    return this.mutate(() => {
      const u = this.getUser(username);
      if (!u) throw httpError(404, 'Pengguna tidak ditemukan');
      const self = actor && actor.username.toLowerCase() === u.username.toLowerCase();
      if (!self || role !== undefined) this._assertCanManage(actor, self ? null : u, role !== undefined && role !== u.role ? role : null);
      const changes = [];
      if (role !== undefined && role !== u.role) {
        if (!ROLES.includes(role)) throw httpError(400, 'Peran tidak valid');
        if (u.role === 'superadmin' && this._superCount() === 1) throw httpError(400, 'Harus ada minimal satu Super Admin');
        changes.push(`peran ${u.role} → ${role}`);
        u.role = role;
        u.sesi = (u.sesi || 0) + 1;
      }
      if (nama !== undefined && (str(nama, 100) || u.username) !== u.nama) { u.nama = str(nama, 100) || u.username; changes.push('nama'); }
      if (bagian === undefined && kepegawaian !== undefined) {
        // Formulir lama: centang Kepegawaian.
        const kp = !!kepegawaian && kepegawaian !== 'false';
        bagian = kp ? 'kepegawaian' : bagianOf(u) === 'kepegawaian' ? '' : bagianOf(u);
      }
      if (unit !== undefined || bagian !== undefined) {
        // Unit dan tugas kepegawaian menentukan akses, jadi hanya bisa diubah pengelola pengguna.
        if (self) this._assertCanManage(actor, null, null);
        if (unit !== undefined && str(unit, 60) !== (u.unit || '')) { u.unit = str(unit, 60); changes.push(`unit ${u.unit || '-'}`); }
        if (bagian !== undefined) {
          const bg = BAGIAN.includes(bagian) ? bagian : '';
          if (bg !== bagianOf(u)) { u.bagian = bg; u.kepegawaian = bg === 'kepegawaian'; changes.push(bg ? `bagian ${bg}` : 'tanpa bagian'); }
        }
      }
      if (telegramId !== undefined) {
        // ID chat Telegram pribadi (angka) untuk notifikasi; kosong = diputus.
        const id = String(telegramId ?? '').trim();
        if (id && !/^\d{5,15}$/.test(id)) throw httpError(400, 'ID Telegram harus berupa angka (5–15 digit). Cek ID Anda lewat bot @userinfobot.');
        if (id !== (u.telegramId ? String(u.telegramId) : '')) {
          if (id) {
            for (const x of this.activeUsers()) if (x !== u && String(x.telegramId || '') === id) { delete x.telegramId; delete x.telegramNama; x.updatedAt = now(); }
            u.telegramId = Number(id);
            u.telegramNama = `ID ${id}`;
          } else { delete u.telegramId; delete u.telegramNama; }
          delete u.telegramKode;
          changes.push(id ? `ID Telegram ${id}` : 'Telegram diputus');
        }
      }
      if (password !== undefined && password !== '') {
        if (String(password).length < 6) throw httpError(400, 'Password minimal 6 karakter');
        Object.assign(u, hashPassword(password));
        u.sesi = (u.sesi || 0) + 1; // keluarkan sesi lain yang masih login
        // Password yang diatur admin bersifat sementara: pengguna wajib menggantinya saat login.
        if (self) delete u.gantiPassword; else if (actor) u.gantiPassword = true;
        changes.push(self ? 'password' : 'password sementara');
      }
      u.updatedAt = now();
      if (changes.length) this._log(actor && actor.username, self ? 'akun sendiri diubah' : 'pengguna diubah', `${u.username}: ${changes.join(', ')}`);
      return this.publicUser(u);
    });
  }

  removeUser(username, actor = null) {
    return this.mutate(() => {
      const u = this.getUser(username);
      if (!u) throw httpError(404, 'Pengguna tidak ditemukan');
      this._assertCanManage(actor, u, null);
      if (u.role === 'superadmin' && this._superCount() === 1) throw httpError(400, 'Super Admin terakhir tidak bisa dihapus');
      u.deletedAt = now();
      u.updatedAt = u.deletedAt;
      this._log(actor && actor.username, 'pengguna dihapus', u.username);
    });
  }

  // ---------- pengaturan ----------

  updateSettings(input, actor = null) {
    return this.mutate(() => {
      const s = this.settings;
      if (input.namaInstansi !== undefined) s.namaInstansi = str(input.namaInstansi, 200);
      if (input.kodeInstansi !== undefined) s.kodeInstansi = str(input.kodeInstansi, 40);
      if (input.formatNomor !== undefined) {
        const f = str(input.formatNomor, 120);
        if (!f.includes('{no}')) throw httpError(400, 'Format nomor wajib memuat {no}');
        s.formatNomor = f;
      }
      if (input.pengingatAktif !== undefined) s.pengingatAktif = !!input.pengingatAktif;
      for (const k of Object.keys(CUTI_SETTINGS)) {
        if (input[k] === undefined) continue;
        if (k === 'jatahCutiTahunan') {
          const n = Number(input[k]);
          if (!(n >= 0 && n <= 365)) throw httpError(400, 'Jatah cuti tahunan tidak valid');
          s[k] = n;
        } else s[k] = str(input[k], k === 'hariLibur' ? 6000 : 200);
      }
      for (const k of DISPOSISI_SETTINGS) if (input[k] !== undefined) s[k] = str(input[k], 200);
      if (input.logo !== undefined) {
        const logo = String(input.logo || '');
        if (logo && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo)) throw httpError(400, 'Logo harus berupa gambar PNG, JPG, atau WEBP');
        if (logo.length > MAX_LOGO_CHARS) throw httpError(400, 'Ukuran logo terlalu besar (maks. ±400 KB)');
        s.logo = logo;
      }
      if (input.driveUrl !== undefined) {
        const u = str(input.driveUrl, 300);
        if (u && !/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) throw httpError(400, 'URL Web App harus diawali https://script.google.com/');
        if (/\/dev(\?|$)/.test(u)) throw httpError(400, 'Itu URL uji (/dev). Pakai URL dari Deploy > Manage deployments yang berakhiran /exec');
        s.driveUrl = u;
      }
      if (input.driveAktif !== undefined) s.driveAktif = !!input.driveAktif;
      if (input.driveTokenBaru || (s.driveAktif && !s.driveToken)) s.driveToken = crypto.randomBytes(18).toString('base64url');
      if (input.pengingatJam !== undefined) {
        const j = Number(input.pengingatJam);
        if (!(j >= 0 && j <= 23)) throw httpError(400, 'Jam pengingat 0–23');
        s.pengingatJam = Math.floor(j);
      }
      s.updatedAt = now();
      this.settings = { ...s };
      this._log(actor, 'pengaturan diubah');
      return this.settings;
    });
  }

  /** Menyusun nomor surat keluar dari format, mis. 005/UND/DISDIK/XII/2026. */
  formatNomor(n, { tanggal, kode }) {
    const d = DATE_RE.test(tanggal || '') ? tanggal : localDate();
    const [y, m] = d.split('-');
    const out = (this.settings.formatNomor || DEFAULT_SETTINGS.formatNomor)
      .replace(/\{no\}/g, String(n).padStart(3, '0'))
      .replace(/\{kode\}/g, kode || '')
      .replace(/\{instansi\}/g, this.settings.kodeInstansi || '')
      .replace(/\{bulan\}/g, ROMAWI[Number(m) - 1])
      .replace(/\{bulan_angka\}/g, m)
      .replace(/\{tahun\}/g, y);
    return out.replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '').replace(/--+/g, '-');
  }

  previewNomor({ tanggal, kode, ruang }) {
    const year = (DATE_RE.test(tanggal || '') ? tanggal : localDate()).slice(0, 4);
    return this.formatNomor(this._nextNomorUrut(year, ruang), { tanggal, kode });
  }

  /** Nomor terkecil yang belum dipakai (mulai 1). Nomor milik surat yang dihapus bisa dipakai lagi. */
  static _firstFree(used) {
    let n = 1;
    while (used.has(n)) n++;
    return n;
  }

  /** Nomor urut surat keluar otomatis; mulai lagi dari 1 setiap tahun. */
  _nextNomorUrut(year, ruang = 'umum') {
    const used = new Set(this.letters
      .filter((l) => l.nomorUrut && l.nomorTahun === year && (l.ruang || 'umum') === (ruang || 'umum'))
      .map((l) => l.nomorUrut));
    return LetterStore._firstFree(used);
  }

  // ---------- operasi surat ----------

  /**
   * Nomor urut (No) per jenis surat, per ruang, per tahun: mulai lagi dari 1 setiap
   * ganti tahun, dan nomor surat yang sudah dihapus diisi kembali.
   */
  /**
   * Nomor urut berikutnya. Tiap prodi punya buku agenda sendiri (buku = unit prodi),
   * surat lainnya memakai buku agenda umum (buku kosong).
   */
  _nextAgenda(jenis, year, ruang = 'umum', buku = '') {
    const ks = ruang === 'kerjasama';
    const used = new Set(this.letters
      .filter((l) => l.jenis === jenis && l.ruang === ruang && l.tahun === year && (l.buku || '') === (buku || '') && l.no)
      .map((l) => l.no));
    const no = LetterStore._firstFree(used);
    return { no, agenda: LetterStore._agendaCode(jenis, year, ruang, buku, no) };
  }

  static _agendaCode(jenis, year, ruang, buku, no) {
    return `${ruang === 'kerjasama' ? 'KS-' : ''}${jenis === 'masuk' ? 'SM' : 'SK'}${buku ? `-${buku}` : ''}/${String(no).padStart(4, '0')}/${year}`;
  }

  /** Buku agenda untuk surat yang dicatat pengguna ini: unit prodi untuk Admin Prodi. */
  _bukuOf(username) {
    const u = this.getUser(username);
    return u && u.role === 'admin_prodi' && u.unit ? String(u.unit).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12) : '';
  }

  /**
   * Memisahkan surat prodi lama ke buku agendanya masing-masing dan menyusun ulang
   * nomor urutnya (per tahun, urut tanggal dicatat). Surat lain tidak diubah.
   */
  separateProdiBooks(actor) {
    return this.mutate(() => {
      const groups = new Map();
      for (const l of this.letters) {
        if (l.buku || !l.no) continue;
        const buku = this._bukuOf(l.createdBy);
        if (!buku) continue;
        const k = `${l.ruang}|${l.jenis}|${l.tahun}|${buku}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(l);
      }
      let n = 0;
      for (const [k, list] of groups) {
        const buku = k.split('|')[3];
        const used = new Set(this.letters.filter((l) => l.buku === buku && `${l.ruang}|${l.jenis}|${l.tahun}|${l.buku}` === k).map((l) => l.no));
        list.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
        for (const l of list) {
          const no = LetterStore._firstFree(used);
          used.add(no);
          const lama = l.agenda;
          Object.assign(l, { buku, no, agenda: LetterStore._agendaCode(l.jenis, l.tahun, l.ruang, buku, no), updatedAt: now() });
          l.history.push({ at: now(), by: actor || null, aksi: 'nomor urut dipindah ke buku prodi', detail: `${lama} → ${l.agenda}` });
          if (this.tg) this._updateCaptions(l).catch(() => {});
          n++;
        }
      }
      if (n) this._log(actor, 'nomor urut surat prodi dipisah', `${n} surat`);
      return n;
    });
  }

  list(filters = {}) {
    const q = (filters.q || '').trim().toLowerCase();
    const today = localDate();
    let items = this.letters.filter((l) => {
      if (filters.ruang && l.ruang !== filters.ruang) return false;
      if (filters.jenis && l.jenis !== filters.jenis) return false;
      if (filters.kategori && (l.kategori || '') !== filters.kategori) return false;
      if (filters.pencatat && String(l.createdBy || '').toLowerCase() !== String(filters.pencatat).toLowerCase()) return false;
      if (filters.sifat && l.sifat !== filters.sifat) return false;
      if (filters.status === 'belum') { if (l.status === 'selesai') return false; } else if (filters.status && l.status !== filters.status) return false;
      if (filters.dari && l.tanggal < filters.dari) return false;
      if (filters.sampai && l.tanggal > filters.sampai) return false;
      if (filters.klasifikasi && (l.klasifikasi || '').toLowerCase() !== filters.klasifikasi.toLowerCase()) return false;
      if (filters.tenggat === '1' && !(l.tenggat && l.status !== 'selesai' && l.tenggat <= addDays(today, 3))) return false;
      if (filters.tanpaRahasia && l.sifat === 'rahasia') return false;
      if (filters.berlaku && statusBerlaku(l, today) !== filters.berlaku) return false;
      if (q) {
        const hay = [l.agenda, l.nomor, l.perihal, l.pihak, l.klasifikasi, l.keterangan,
          ...l.files.map((f) => f.name), ...l.disposisi.map((d) => `${d.kepada} ${d.instruksi}`)]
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

  findByAgenda(agenda) {
    const a = String(agenda || '').trim().toUpperCase();
    return this.letters.find((l) => (l.agenda || '').toUpperCase() === a) || null;
  }

  /** Surat (dan disposisi) yang belum selesai dengan tenggat dalam `days` hari ke depan atau sudah lewat. */
  dueSoon(days = 1, ruang = null) {
    const limit = addDays(localDate(), days);
    const out = [];
    for (const l of this.letters) {
      if (l.status === 'selesai' || l.batal || isKonsep(l)) continue;
      if (ruang && l.ruang !== ruang) continue;
      if (l.tenggat && l.tenggat <= limit) out.push({ letter: l, tenggat: l.tenggat, jenis: 'surat' });
      for (const d of l.disposisi) {
        if (d.status !== 'selesai' && d.batas && d.batas <= limit) out.push({ letter: l, tenggat: d.batas, jenis: 'disposisi', disposisi: d });
      }
    }
    return out.sort((a, b) => a.tenggat.localeCompare(b.tenggat));
  }

  stats(ruang = null, pred = null) {
    const year = String(new Date().getFullYear());
    const letters = this.letters.filter((l) => (!ruang || l.ruang === ruang) && (!pred || pred(l)));
    const s = { total: letters.length, masuk: 0, keluar: 0, tahunIni: 0, belumSelesai: 0, tenggatDekat: 0, totalBytes: 0 };
    const limit = addDays(localDate(), 3);
    // Grafik: jumlah surat masuk/keluar 12 bulan terakhir.
    const perBulan = {};
    const d0 = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(d0.getFullYear(), d0.getMonth() - i, 1);
      perBulan[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] = { masuk: 0, keluar: 0 };
    }
    const bulanSet = new Set(Object.keys(perBulan));
    for (const l of letters) {
      s[l.jenis] = (s[l.jenis] || 0) + 1;
      if ((l.tanggal || '').startsWith(year)) s.tahunIni++;
      const aktif = l.status !== 'selesai' && !l.batal && !isKonsep(l);
      if (aktif) s.belumSelesai++;
      if (l.ruang === 'kerjasama') {
        const b = statusBerlaku(l);
        if (b === 'segera') s.segeraHabis = (s.segeraHabis || 0) + 1;
        else if (b === 'habis') s.sudahHabis = (s.sudahHabis || 0) + 1;
      } else if (aktif && l.tenggat && l.tenggat <= limit) s.tenggatDekat++;
      const bln = (l.jenis === 'masuk' && l.tanggalDiterima ? l.tanggalDiterima : l.tanggal || '').slice(0, 7);
      if (bulanSet.has(bln) && !l.batal && !isKonsep(l)) perBulan[bln][l.jenis] = (perBulan[bln][l.jenis] || 0) + 1;
      for (const f of l.files) s.totalBytes += f.size || 0;
    }
    s.perBulan = Object.entries(perBulan).map(([bulan, v]) => ({ bulan, ...v }));
    s.lastSync = this.lastSync;
    s.pendingSync = this._dirty;
    s.dipindah = this.movedInfo();
    s.version = this.updatedAt;
    return s;
  }

  async _upload(letter, file, user, captionText = null) {
    if (this._pindah) throw httpError(503, 'Arsip sedang dipindahkan ke channel baru. Tunggu sampai selesai.');
    if (this.movedInfo()) throw httpError(409, `Arsip sudah dipindahkan ke channel baru (${this.movedInfo().ke}). Minta Super Admin membuka menu Koneksi Telegram di komputer ini.`);
    const msg = await this.tg.sendDocument(this.chatId, {
      buffer: file.buffer,
      filename: file.originalname,
      mimetype: file.mimetype,
      caption: captionText || caption(letter),
    });
    const doc = msg.document || {};
    const rec = {
      id: uid(),
      name: file.originalname,
      size: doc.file_size || file.size,
      mime: doc.mime_type || file.mimetype,
      fileId: doc.file_id,
      fileUniqueId: doc.file_unique_id,
      messageId: msg.message_id,
      addedAt: now(),
      addedBy: user || null,
    };
    if (this.onUploaded) { try { this.onUploaded(rec, file.buffer); } catch { /* abaikan */ } }
    return rec;
  }

  /** Menandai berkas sudah dicadangkan ke Google Drive. */
  markBackedUp(kind, ownerId, fileId, driveId) {
    return this.mutate(() => {
      const owner = kind === 'cuti' ? this.getCuti(ownerId) : this.get(ownerId);
      const f = owner && (owner.files || []).find((x) => x.id === fileId);
      if (!f) return;
      f.driveId = driveId;
      f.driveAt = now();
      owner.updatedAt = now();
    });
  }

  /** Surat lain (belum dibatalkan) dengan nomor surat yang sama, untuk peringatan nomor ganda. */
  findNomor(nomor, { ruang = null, jenis = null, kecuali = null } = {}) {
    const key = String(nomor || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!key || key.startsWith('(')) return [];
    return this.letters.filter((l) => l.id !== kecuali && !l.batal && (!ruang || l.ruang === ruang) && (!jenis || l.jenis === jenis)
      && String(l.nomor || '').trim().toLowerCase().replace(/\s+/g, '') === key);
  }

  /**
   * MOU/PKS yang masa berlakunya tinggal 30 atau 7 hari (atau kurang) dan belum diingatkan
   * untuk tahap itu. Sekali per hari untuk semua perangkat.
   */
  async claimBerlaku(date = localDate()) {
    return this.mutate(() => {
      if (this.meta.berlakuTerakhir === date) return null;
      this.meta.berlakuTerakhir = date;
      const sudah = this.meta.berlakuDiingatkan || {};
      const out = [];
      for (const l of this.letters) {
        if (l.ruang !== 'kerjasama' || l.batal || !l.tenggat || l.tenggat < date) continue;
        const sisa = Math.round((new Date(`${l.tenggat}T00:00:00Z`) - new Date(`${date}T00:00:00Z`)) / 86400000);
        const tahap = sisa <= 7 ? 7 : sisa <= 30 ? 30 : 0;
        if (!tahap) continue;
        const key = `${l.id}|${l.tenggat}`;
        if (sudah[key] && sudah[key] <= tahap) continue;
        sudah[key] = tahap;
        out.push({ letter: l, sisa, tahap });
      }
      // Bersihkan catatan untuk surat yang sudah habis masa berlakunya atau dihapus.
      for (const k of Object.keys(sudah)) { const [id, t] = k.split('|'); if (t < date || !this.get(id)) delete sudah[k]; }
      this.meta.berlakuDiingatkan = sudah;
      return out.sort((a, b) => a.sisa - b.sisa);
    });
  }

  /** Mengklaim tugas harian (`key` di meta) agar hanya satu perangkat yang menjalankannya per hari. */
  claimDaily(key, date = localDate()) {
    return this.mutate(() => {
      if (this.meta[key] === date) return false;
      this.meta[key] = date;
      return true;
    });
  }

  async create(input, files, user, { ruang = 'umum' } = {}) {
    const meta = validate(input);
    if (!RUANG.includes(ruang)) throw httpError(400, 'Ruang surat tidak valid');
    files = (Array.isArray(files) ? files : [files]).filter(Boolean);
    if (!files.length) throw httpError(400, 'Berkas surat wajib diunggah');
    if (files.length > MAX_FILES) throw httpError(400, `Maksimal ${MAX_FILES} berkas per surat`);
    const autoNomor = meta.jenis === 'keluar' && (input.nomorOtomatis === '1' || input.nomorOtomatis === true);
    // Surat keluar bisa dicatat sebagai konsep: nomor baru terbit setelah disetujui Pimpinan.
    const konsep = meta.jenis === 'keluar' && (input.konsep === '1' || input.konsep === true);
    if (!meta.nomor && !autoNomor) throw httpError(400, 'Nomor surat wajib diisi');
    const letter = normalizeLetter({
      id: crypto.randomUUID(),
      agenda: '(baru)',
      ...meta,
      ruang,
      unit: (this.getUser(user) || {}).unit || '',
      buku: this._bukuOf(user),
      nomor: meta.nomor || (konsep ? '(menunggu persetujuan)' : '(otomatis)'),
      ...(konsep ? { persetujuan: { status: 'menunggu', diajukan: now() }, nomorOtomatis: autoNomor, kodeSurat: str(input.kodeSurat, 40) } : {}),
      files: [],
      createdAt: now(),
      updatedAt: now(),
      createdBy: user || null,
    });
    for (const f of files) letter.files.push(await this._upload(letter, f, user));
    // Nomor agenda (dan nomor surat otomatis) diambil setelah data terbaru dari perangkat lain digabung.
    await this.mutate(() => {
      // Surat masuk dinomori menurut tahun diterima, surat keluar menurut tahun surat.
      const tahun = (meta.jenis === 'masuk' && meta.tanggalDiterima ? meta.tanggalDiterima : meta.tanggal).slice(0, 4);
      if (konsep) Object.assign(letter, { tahun, no: null, agenda: '(konsep)' });
      else Object.assign(letter, { tahun }, this._nextAgenda(meta.jenis, tahun, ruang, letter.buku));
      if (autoNomor && !konsep) {
        const year = meta.tanggal.slice(0, 4);
        letter.nomorUrut = this._nextNomorUrut(year, ruang);
        letter.nomorTahun = year;
        letter.nomor = this.formatNomor(letter.nomorUrut, { tanggal: meta.tanggal, kode: input.kodeSurat || meta.klasifikasi });
      }
      letter.history.push({ at: now(), by: user || null, aksi: konsep ? 'konsep diajukan' : 'dibuat' });
      this._log(user, 'surat dibuat', `${letter.agenda} ${letter.nomor} — ${letter.perihal}`);
      letter.updatedAt = now();
      this.letters.push(letter);
    });
    await this._updateCaptions(letter);
    return letter;
  }

  async update(id, input, user, { ruang, unit } = {}) {
    const letter = await this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat tidak ditemukan');
      const before = { ...l };
      const meta = validate({ ...l, ...input });
      if (ruang !== undefined) {
        if (!RUANG.includes(ruang)) throw httpError(400, 'Ruang surat tidak valid');
        meta.ruang = ruang;
      }
      if (!meta.nomor) throw httpError(400, 'Nomor surat wajib diisi');
      if (input.status !== undefined) {
        if (!STATUS.includes(input.status)) throw httpError(400, 'Status tidak valid');
        meta.status = input.status;
      }
      if (unit !== undefined) meta.unit = str(unit, 60);
      const pindahRuang = meta.ruang && meta.ruang !== l.ruang;
      Object.assign(l, meta, { updatedAt: now() });
      if (pindahRuang) {
        // Pindah ruang: ambil nomor urut baru di ruang tujuan.
        l.no = null;
        Object.assign(l, this._nextAgenda(l.jenis, l.tahun, l.ruang, l.buku));
      }
      const changed = Object.keys(meta).filter((k) => String(before[k] ?? '') !== String(l[k] ?? ''));
      if (changed.length) {
        l.history.push({ at: now(), by: user || null, aksi: 'diubah', detail: changed.join(', ') });
        this._log(user, 'surat diubah', `${l.agenda}: ${changed.join(', ')}`);
      }
      return l;
    });
    await this._updateCaptions(letter);
    return letter;
  }

  async _updateCaptions(letter) {
    for (const f of letter.files) {
      if (!f.messageId) continue;
      await this.tg.editMessageCaption(this.chatId, f.messageId, caption(letter)).catch((e) => {
        if (!/not modified/i.test(e.message)) this.log.warn(`[store] Gagal memperbarui caption: ${e.message}`);
      });
    }
  }

  /**
   * Menghapus surat: dipindah ke tempat sampah (berkas di Telegram tetap ada) dan
   * bisa dipulihkan selama 30 hari. Setelah itu dihapus permanen.
   */
  async remove(id, user = null) {
    const letter = await this.mutate(() => {
      const idx = this.letters.findIndex((l) => l.id === id);
      if (idx === -1) throw httpError(404, 'Surat tidak ditemukan');
      const [l] = this.letters.splice(idx, 1);
      l.dihapus = { at: now(), by: user || null };
      l.updatedAt = l.dihapus.at;
      this.sampah.push(l);
      this._log(user, 'surat dihapus', `${l.agenda} ${l.nomor} — ${l.perihal} (ke tempat sampah)`);
      return l;
    });
    return { letter, warning: null };
  }

  getSampah(id) {
    return this.sampah.find((l) => l.id === id) || null;
  }

  /** Memulihkan surat dari tempat sampah. Bila No. urutnya sudah dipakai surat lain, diberi nomor baru. */
  restore(id, user = null) {
    return this.mutate(() => {
      const idx = this.sampah.findIndex((l) => l.id === id);
      if (idx === -1) throw httpError(404, 'Surat tidak ada di tempat sampah');
      const [l] = this.sampah.splice(idx, 1);
      delete l.dihapus;
      if (l.no && this.letters.some((x) => x.jenis === l.jenis && x.ruang === l.ruang && x.tahun === l.tahun && (x.buku || '') === (l.buku || '') && x.no === l.no)) {
        const lama = l.agenda;
        Object.assign(l, this._nextAgenda(l.jenis, l.tahun, l.ruang, l.buku || ''));
        l.history.push({ at: now(), by: user || null, aksi: 'nomor urut baru saat dipulihkan', detail: `${lama} → ${l.agenda}` });
      }
      l.updatedAt = now();
      l.history.push({ at: l.updatedAt, by: user || null, aksi: 'dipulihkan dari tempat sampah' });
      this.letters.push(l);
      this._log(user, 'surat dipulihkan', `${l.agenda} ${l.nomor} — ${l.perihal}`);
      return l;
    });
  }

  /** Menghapus permanen surat di tempat sampah beserta berkasnya di Telegram. */
  async purge(id, user = null, { otomatis = false } = {}) {
    const letter = await this.mutate(() => {
      const idx = this.sampah.findIndex((l) => l.id === id);
      if (idx === -1) throw httpError(404, 'Surat tidak ada di tempat sampah');
      const [l] = this.sampah.splice(idx, 1);
      this.deleted[id] = now();
      this._log(user, otomatis ? 'sampah dikosongkan otomatis' : 'surat dihapus permanen', `${l.agenda} ${l.nomor} — ${l.perihal}`);
      return l;
    });
    let warning = null;
    for (const f of letter.files) {
      if (!f.messageId) continue;
      await this.tg.deleteMessage(this.chatId, f.messageId).catch((e) => {
        warning = `Data dihapus, tetapi pesan di Telegram gagal dihapus: ${e.message}`;
        this.log.warn(`[store] ${warning}`);
      });
    }
    return { letter, warning };
  }

  /** Menghapus permanen surat yang sudah lebih dari `days` hari di tempat sampah. */
  async purgeExpired(days = 30) {
    const batas = new Date(Date.now() - days * 86400000).toISOString();
    const lama = this.sampah.filter((l) => l.dihapus && l.dihapus.at < batas).map((l) => l.id);
    for (const id of lama) await this.purge(id, null, { otomatis: true }).catch(() => {});
    return lama.length;
  }

  /** Menandai disposisi untuk pengguna ini sudah dibaca (saat membuka surat). */
  markDibaca(id, u, disposisiIds) {
    return this.mutate(() => {
      const l = this.get(id);
      if (!l) return null;
      const me = String(u.username).toLowerCase();
      let n = 0;
      for (const d of l.disposisi) {
        if (!disposisiIds.includes(d.id)) continue;
        d.dibaca = d.dibaca || {};
        if (d.dibaca[me]) continue;
        d.dibaca[me] = now();
        n++;
      }
      if (n) l.updatedAt = now();
      return l;
    });
  }

  /** Mengisi unit surat lama (yang belum punya unit) dari unit pencatatnya saat ini. */
  fillUnits(actor) {
    return this.mutate(() => {
      let n = 0;
      for (const l of this.letters) {
        if (l.unit) continue;
        const u = this.getUser(l.createdBy);
        if (!u || !u.unit) continue;
        l.unit = u.unit;
        l.updatedAt = now();
        n++;
      }
      if (n) this._log(actor, 'unit surat lama diisi', `${n} surat`);
      return n;
    });
  }

  // ---------- lampiran ----------

  async addFiles(id, files, user) {
    const l0 = this.get(id);
    if (!l0) throw httpError(404, 'Surat tidak ditemukan');
    files = (files || []).filter(Boolean);
    if (!files.length) throw httpError(400, 'Pilih berkas yang akan dilampirkan');
    if (l0.files.length + files.length > MAX_FILES) throw httpError(400, `Maksimal ${MAX_FILES} berkas per surat`);
    const uploaded = [];
    for (const f of files) uploaded.push(await this._upload(l0, f, user));
    return this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat sudah dihapus');
      l.files.push(...uploaded);
      l.history.push({ at: now(), by: user || null, aksi: 'lampiran ditambah', detail: uploaded.map((f) => f.name).join(', ') });
      this._log(user, 'lampiran ditambah', `${l.agenda}: ${uploaded.map((f) => f.name).join(', ')}`);
      l.updatedAt = now();
      return l;
    });
  }

  /** Mengganti satu berkas surat dengan berkas baru (mis. salah unggah / versi revisi). */
  async replaceFile(id, fileId, file, user) {
    const l0 = this.get(id);
    if (!l0) throw httpError(404, 'Surat tidak ditemukan');
    if (!l0.files.some((f) => f.id === fileId)) throw httpError(404, 'Lampiran tidak ditemukan');
    if (!file) throw httpError(400, 'Pilih berkas pengganti');
    const baru = await this._upload(l0, file, user);
    let lama;
    const letter = await this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat sudah dihapus');
      const idx = l.files.findIndex((f) => f.id === fileId);
      if (idx === -1) throw httpError(404, 'Lampiran tidak ditemukan');
      lama = l.files[idx];
      l.files[idx] = baru;
      l.history.push({ at: now(), by: user || null, aksi: 'berkas diganti', detail: `${lama.name} → ${baru.name}` });
      this._log(user, 'berkas surat diganti', `${l.agenda}: ${lama.name} → ${baru.name}`);
      l.updatedAt = now();
      return l;
    }).catch(async (e) => {
      // Gagal menyimpan: hapus berkas baru yang sudah terunggah.
      if (baru.messageId) await this.tg.deleteMessage(this.chatId, baru.messageId).catch(() => {});
      throw e;
    });
    if (lama && lama.messageId) await this.tg.deleteMessage(this.chatId, lama.messageId).catch(() => {});
    return letter;
  }

  async removeFile(id, fileId, user) {
    let removed;
    const letter = await this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat tidak ditemukan');
      const idx = l.files.findIndex((f) => f.id === fileId);
      if (idx === -1) throw httpError(404, 'Lampiran tidak ditemukan');
      if (l.files.length === 1) throw httpError(400, 'Surat harus punya minimal satu berkas');
      [removed] = l.files.splice(idx, 1);
      l.history.push({ at: now(), by: user || null, aksi: 'lampiran dihapus', detail: removed.name });
      this._log(user, 'lampiran dihapus', `${l.agenda}: ${removed.name}`);
      l.updatedAt = now();
      return l;
    });
    if (removed.messageId) await this.tg.deleteMessage(this.chatId, removed.messageId).catch(() => {});
    return letter;
  }

  async openFile(id, fileId) {
    const letter = this.get(id);
    if (!letter) throw httpError(404, 'Surat tidak ditemukan');
    const file = fileId ? letter.files.find((f) => f.id === fileId) : letter.files[0];
    if (!file) throw httpError(404, 'Berkas tidak ditemukan');
    const res = await this.tg.fetchFile(file.fileId);
    return { letter, file, res };
  }

  // ---------- disposisi ----------

  addDisposisi(id, input, user) {
    const d = validateDisposisi(input);
    return this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat tidak ditemukan');
      if (d.kepadaUser) {
        const t = this.getUser(d.kepadaUser);
        if (!t || t.role === 'pegawai') throw httpError(400, 'Penerima disposisi tidak ditemukan');
        d.kepadaUser = t.username;
        if (!d.kepada) d.kepada = `${t.nama || t.username}${t.unit ? ` (${t.unit})` : ''}`;
      }
      if (!d.kepada && d.kepadaUnit) d.kepada = `Unit ${d.kepadaUnit}`;
      if (!d.kepada) throw httpError(400, 'Tujuan disposisi wajib diisi');
      const item = { id: uid(), at: now(), by: user || null, ...d, status: 'belum', catatan: '' };
      l.disposisi.push(item);
      if (l.status === 'baru') l.status = 'diproses';
      l.history.push({ at: now(), by: user || null, aksi: 'disposisi', detail: `kepada ${d.kepada}` });
      this._log(user, 'disposisi', `${l.agenda} → ${d.kepada}`);
      l.updatedAt = now();
      return l;
    });
  }

  /** Menghapus disposisi yang salah tujuan. */
  removeDisposisi(id, did, user) {
    return this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat tidak ditemukan');
      const d = l.disposisi.find((x) => x.id === did);
      if (!d) throw httpError(404, 'Disposisi tidak ditemukan');
      l.disposisi = l.disposisi.filter((x) => x.id !== did);
      if (!l.disposisi.length && l.status === 'diproses') l.status = 'baru';
      else if (l.disposisi.length && l.disposisi.every((x) => x.status === 'selesai')) l.status = 'selesai';
      l.history.push({ at: now(), by: user || null, aksi: 'disposisi dihapus', detail: `kepada ${d.kepada}` });
      this._log(user, 'disposisi dihapus', `${l.agenda} → ${d.kepada}`);
      l.updatedAt = now();
      return l;
    });
  }

  updateDisposisi(id, did, input, user) {
    return this.mutate(() => {
      const l = this.get(id);
      if (!l) throw httpError(404, 'Surat tidak ditemukan');
      const d = l.disposisi.find((x) => x.id === did);
      if (!d) throw httpError(404, 'Disposisi tidak ditemukan');
      if (input.status !== undefined) {
        if (!['belum', 'proses', 'selesai'].includes(input.status)) throw httpError(400, 'Status disposisi tidak valid');
        d.status = input.status;
      }
      if (input.catatan !== undefined) d.catatan = str(input.catatan, 500);
      d.updatedAt = now();
      d.updatedBy = user || null;
      l.history.push({ at: now(), by: user || null, aksi: 'disposisi diperbarui', detail: `${d.kepada}: ${d.status}` });
      this._log(user, 'disposisi diperbarui', `${l.agenda} → ${d.kepada}: ${d.status}`);
      // Semua disposisi selesai -> surat selesai.
      if (l.disposisi.length && l.disposisi.every((x) => x.status === 'selesai')) l.status = 'selesai';
      else if (l.status === 'selesai' && d.status !== 'selesai') l.status = 'diproses';
      l.updatedAt = now();
      return l;
    });
  }

  // ---------- pengingat ----------

  /**
   * Mengklaim jatah pengingat hari ini (supaya beberapa perangkat tidak mengirim
   * pengingat yang sama). Mengembalikan daftar item, atau null bila tidak perlu.
   */
  async claimReminder(date = localDate()) {
    return this.mutate(() => {
      if (!this.settings.pengingatAktif) return null;
      if (this.meta.pengingatTerakhir === date) return null;
      const items = this.dueSoon(1, 'umum');
      this.meta.pengingatTerakhir = date;
      return items;
    });
  }
}

/** Masa berlaku MOU/PKS (tenggat surat kerjasama): aktif, segera (<= 30 hari), habis. */
function statusBerlaku(l, today = localDate()) {
  if (!l.tenggat) return 'aktif';
  if (l.tenggat < today) return 'habis';
  return l.tenggat <= addDays(today, 30) ? 'segera' : 'aktif';
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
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

const KATEGORI = ['mou', 'pks'];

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
    tenggat: str(input.tenggat, 10),
    // Jenis dokumen kerjasama: MOU (nota kesepahaman) atau PKS (perjanjian kerja sama).
    kategori: str(input.kategori, 10).toLowerCase(),
  };
  if (meta.kategori && !KATEGORI.includes(meta.kategori)) throw httpError(400, 'Jenis dokumen kerjasama harus MOU atau PKS');
  if (!JENIS.includes(meta.jenis)) throw httpError(400, 'Jenis surat harus "masuk" atau "keluar"');
  if (!DATE_RE.test(meta.tanggal)) throw httpError(400, 'Tanggal surat wajib diisi (format YYYY-MM-DD)');
  if (meta.tanggalDiterima && !DATE_RE.test(meta.tanggalDiterima)) throw httpError(400, 'Format tanggal diterima tidak valid');
  if (meta.tenggat && !DATE_RE.test(meta.tenggat)) throw httpError(400, 'Format tenggat tidak valid');
  if (!meta.perihal) throw httpError(400, 'Perihal wajib diisi');
  if (!meta.pihak) throw httpError(400, meta.jenis === 'masuk' ? 'Pengirim wajib diisi' : 'Tujuan wajib diisi');
  if (!SIFAT.includes(meta.sifat)) throw httpError(400, 'Sifat surat tidak valid');
  return meta;
}

function validateDisposisi(input) {
  const d = {
    kepada: str(input.kepada, 150),
    kepadaUser: str(input.kepadaUser, 40),
    kepadaUnit: str(input.kepadaUnit, 60),
    instruksi: str(input.instruksi, 1000),
    batas: str(input.batas, 10),
  };
  if (!d.kepada && !d.kepadaUser && !d.kepadaUnit) throw httpError(400, 'Tujuan disposisi wajib diisi');
  if (!d.instruksi) throw httpError(400, 'Isi instruksi disposisi');
  if (d.batas && !DATE_RE.test(d.batas)) throw httpError(400, 'Format batas waktu tidak valid');
  return d;
}

function caption(l) {
  const tanda = l.batal ? '#BATAL ' : isKonsep(l) ? '#KONSEP ' : '';
  return tanda + captionIsi(l);
}

function captionIsi(l) {
  // Surat Kerjasama: keterangan di Telegram dibuat seminimal mungkin.
  if (l.ruang === 'kerjasama') return `#KERJASAMA #SURAT_${l.jenis.toUpperCase()}\nAgenda: ${l.agenda}\nID: ${l.id}`;
  // Surat rahasia: isi tidak ditulis di Telegram.
  if (l.sifat === 'rahasia') return `#RAHASIA #SURAT_${l.jenis.toUpperCase()}\nAgenda: ${l.agenda}\nID: ${l.id}`;
  const lines = [
    `#SURAT_${l.jenis.toUpperCase()} #${l.sifat}`,
    `Agenda: ${l.agenda}`,
    `Nomor: ${l.nomor}`,
    `Tanggal: ${l.tanggal}`,
    `${l.jenis === 'masuk' ? 'Dari' : 'Kepada'}: ${l.pihak}`,
    `Perihal: ${l.perihal}`,
  ];
  if (l.klasifikasi) lines.push(`Klasifikasi: ${l.klasifikasi}`);
  if (l.tenggat) lines.push(`Tenggat: ${l.tenggat}`);
  if (l.keterangan) lines.push(`Ket: ${l.keterangan}`);
  lines.push(`ID: ${l.id}`);
  return lines.join('\n').slice(0, 1024);
}

installCuti(LetterStore);
installAlur(LetterStore);
require('./koneksi').installKoneksi(LetterStore);

module.exports = {
  LetterStore, validate, caption, readRemoteIndex, localDate, addDays, hashPassword, statusBerlaku,
  INDEX_FILENAME, ROLES, RANK, RUANG, ruangAkses, STATUS, httpError,
};
