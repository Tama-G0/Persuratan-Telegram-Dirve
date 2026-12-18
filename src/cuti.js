'use strict';
/**
 * Formulir permintaan dan pemberian cuti pegawai (format cuti PNS/PPPK).
 * Data cuti disimpan di indeks Telegram bersama data surat, jadi bisa
 * dipakai dari semua perangkat.
 */
const crypto = require('crypto');
const { isPetugasCuti, canDecideCuti } = require('./akses');

const JENIS_CUTI = {
  tahunan: 'Cuti Tahunan',
  besar: 'Cuti Besar',
  sakit: 'Cuti Sakit',
  melahirkan: 'Cuti Melahirkan',
  penting: 'Cuti Karena Alasan Penting',
  luar: 'Cuti di Luar Tanggungan Negara',
};
const SATUAN = ['hari', 'bulan', 'tahun'];
const KEPUTUSAN = ['disetujui', 'perubahan', 'ditangguhkan', 'tidak disetujui'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CUTI_SETTINGS = {
  cutiKota: '',
  cutiKepada: '',
  cutiDi: '',
  atasanNama: '',
  atasanNip: '',
  pejabatJabatan: '',
  pejabatNama: '',
  pejabatNip: '',
  hariLibur: '', // libur nasional & cuti bersama, satu per baris
  pejabatUser: '', // akun pejabat berwenang yang memberi keputusan (kosong = semua Pimpinan)
  jatahCutiTahunan: 12,
};

const now = () => new Date().toISOString();
const str = (v, max = 300) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/**
 * Daftar hari libur dari Pengaturan: satu per baris, format "YYYY-MM-DD keterangan"
 * atau rentang "YYYY-MM-DD s/d YYYY-MM-DD keterangan".
 */
function parseLibur(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d{4}-\d{2}-\d{2})(?:\s*(?:s\/d|sd|-|–|sampai)\s*(\d{4}-\d{2}-\d{2}))?\s*(.*)$/.exec(line);
    if (!m) continue;
    const d = new Date(`${m[1]}T00:00:00Z`);
    const end = new Date(`${m[2] || m[1]}T00:00:00Z`);
    for (let i = 0; d <= end && i < 60; i++) {
      out.push({ tanggal: d.toISOString().slice(0, 10), keterangan: m[3].trim() });
      d.setUTCDate(d.getUTCDate() + 1);
    }
  }
  return out;
}

/** Hari libur (dari Pengaturan) yang jatuh pada hari kerja di rentang cuti. */
function liburDalam(text, mulai, selesai) {
  if (!DATE_RE.test(mulai || '') || !DATE_RE.test(selesai || '')) return [];
  return parseLibur(text).filter((x) => x.tanggal >= mulai && x.tanggal <= selesai
    && ![0, 6].includes(new Date(`${x.tanggal}T00:00:00Z`).getUTCDay()));
}

/** Jumlah hari kerja (Senin–Jumat, di luar hari libur) antara dua tanggal, inklusif. */
function hariKerja(mulai, selesai, libur = []) {
  const skip = new Set(libur);
  if (!DATE_RE.test(mulai || '') || !DATE_RE.test(selesai || '') || selesai < mulai) return 0;
  let n = 0;
  const d = new Date(`${mulai}T00:00:00Z`);
  const end = new Date(`${selesai}T00:00:00Z`);
  while (d <= end) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6 && !skip.has(d.toISOString().slice(0, 10))) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}

function normalizeCuti(c) {
  c = { ...c };
  if (!Array.isArray(c.catatan)) c.catatan = [];
  if (!Array.isArray(c.history)) c.history = [];
  if (!Array.isArray(c.files)) c.files = [];
  c.atasan = c.atasan || null;
  c.pejabat = c.pejabat || null;
  c.status = statusOf(c);
  return c;
}

/** Status pengajuan dihitung dari keputusan atasan dan pejabat. */
function statusOf(c) {
  if (c.pejabat && c.pejabat.keputusan) return c.pejabat.keputusan;
  if (c.atasan && c.atasan.keputusan) return c.atasan.keputusan === 'tidak disetujui' ? 'tidak disetujui' : 'menunggu pejabat';
  return 'menunggu atasan';
}

function validateCuti(input) {
  const c = {
    nama: str(input.nama, 150),
    nip: str(input.nip, 40),
    jenisId: input.jenisId === 'NUP' ? 'NUP' : 'NIP', // NIP (PNS) atau NUP (non-PNS)
    jabatan: str(input.jabatan, 150),
    masaKerja: str(input.masaKerja, 60),
    unitKerja: str(input.unitKerja, 150),
    jenis: str(input.jenis, 20),
    alasan: str(input.alasan, 500),
    lama: Number(input.lama),
    satuan: str(input.satuan, 10).toLowerCase() || 'hari',
    mulai: str(input.mulai, 10),
    selesai: str(input.selesai, 10),
    alamat: str(input.alamat, 300),
    telepon: str(input.telepon, 40),
    tanggalSurat: str(input.tanggalSurat, 10),
  };
  if (!c.nama) throw httpError(400, 'Nama pegawai wajib diisi');
  if (!c.nip) throw httpError(400, 'NIP/NUP wajib diisi');
  if (!JENIS_CUTI[c.jenis]) throw httpError(400, 'Pilih jenis cuti');
  if (!c.alasan) throw httpError(400, 'Alasan cuti wajib diisi');
  if (!DATE_RE.test(c.mulai) || !DATE_RE.test(c.selesai)) throw httpError(400, 'Tanggal mulai dan selesai wajib diisi');
  if (c.selesai < c.mulai) throw httpError(400, 'Tanggal selesai tidak boleh sebelum tanggal mulai');
  if (!SATUAN.includes(c.satuan)) throw httpError(400, 'Satuan lama cuti tidak valid');
  if (!(c.lama > 0 && c.lama < 1000)) throw httpError(400, 'Lama cuti tidak valid');
  if (c.tanggalSurat && !DATE_RE.test(c.tanggalSurat)) throw httpError(400, 'Tanggal surat tidak valid');
  return c;
}

/** Menambahkan operasi cuti ke LetterStore. */
function installCuti(Store) {
  const P = Store.prototype;

  P.listCuti = function listCuti({ user, all, q, status, tahun } = {}) {
    const ql = String(q || '').toLowerCase();
    return this.cuti
      .filter((c) => (all || String(c.pemohon).toLowerCase() === String(user || '').toLowerCase())
        && (!status || (status === 'menunggu' ? c.status.startsWith('menunggu') : c.status === status))
        && (!tahun || (c.mulai || '').startsWith(String(tahun)))
        && (!ql || `${c.nama} ${c.nip} ${c.alasan} ${JENIS_CUTI[c.jenis]} ${c.unitKerja}`.toLowerCase().includes(ql)))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  };

  P.getCuti = function getCuti(id) {
    return this.cuti.find((c) => c.id === id) || null;
  };

  /** Jumlah hari cuti tahunan yang sudah disetujui untuk NIP tertentu pada suatu tahun. */
  P.cutiTerpakai = function cutiTerpakai(nip, tahun, kecuali = null) {
    return this.cuti
      .filter((c) => c.id !== kecuali && c.nip === nip && c.jenis === 'tahunan' && c.status === 'disetujui'
        && c.satuan === 'hari' && (c.mulai || '').startsWith(String(tahun)))
      .reduce((n, c) => n + Number(c.lama || 0), 0);
  };

  /** Saran isi tabel catatan cuti tahunan (N-2, N-1, N). Bisa diubah petugas kepegawaian. */
  P.saranCatatan = function saranCatatan(nip, tahun) {
    const jatah = Number(this.settings.jatahCutiTahunan) || 12;
    return [tahun - 2, tahun - 1, tahun].map((t) => ({
      tahun: String(t),
      sisa: String(Math.max(0, jatah - this.cutiTerpakai(nip, t))),
      keterangan: '',
    }));
  };

  /** Akun atasan langsung yang dipilih pemohon (harus Pimpinan/Admin). */
  P._atasanUser = function _atasanUser(v) {
    const name = str(v, 40);
    if (!name) return '';
    const u = this.getUser(name);
    if (!u || !['pimpinan', 'admin', 'superadmin'].includes(u.role)) throw httpError(400, 'Atasan langsung harus akun Pimpinan');
    return u.username;
  };

  P.createCuti = async function createCuti(input, files, user) {
    const data = validateCuti(input);
    data.atasanUser = this._atasanUser(input.atasanUser);
    const uploaded = [];
    for (const f of (files || []).filter(Boolean)) {
      uploaded.push(await this._upload(null, f, user, `#CUTI #${data.jenis}\nPemohon: ${data.nama} (${data.nip})\n${JENIS_CUTI[data.jenis]}: ${data.mulai} s/d ${data.selesai}\nAlasan: ${data.alasan}`.slice(0, 1024)));
    }
    return this.mutate(() => {
      const year = data.mulai.slice(0, 4);
      const c = normalizeCuti({
        id: crypto.randomUUID(),
        ...data,
        pemohon: user,
        tanggalSurat: data.tanggalSurat || data.mulai,
        catatan: data.jenis === 'tahunan' ? this.saranCatatan(data.nip, Number(year)) : [],
        files: uploaded,
        createdAt: now(),
        updatedAt: now(),
        history: [{ at: now(), by: user, aksi: 'diajukan' }],
      });
      // Nomor cuti mengisi nomor yang kosong (mis. karena pengajuan dihapus), jadi mengikuti jumlah yang ada.
      const used = new Set(this.cuti.map((x) => new RegExp(`^CT/(\\d+)/${year}$`).exec(x.nomor || '')).filter(Boolean).map((m) => Number(m[1])));
      let no = 1;
      while (used.has(no)) no++;
      c.nomor = `CT/${String(no).padStart(4, '0')}/${year}`;
      this.cuti.push(c);
      // Simpan profil pegawai untuk pengisian otomatis berikutnya.
      const u = this.getUser(user);
      if (u) {
        u.profil = { nama: data.nama, nip: data.nip, jenisId: data.jenisId, jabatan: data.jabatan, masaKerja: data.masaKerja, unitKerja: data.unitKerja, alamat: data.alamat, telepon: data.telepon };
        u.updatedAt = now();
      }
      this._log(user, 'cuti diajukan', `${c.nomor} ${c.nama}: ${JENIS_CUTI[c.jenis]} ${c.lama} ${c.satuan} (${c.mulai} s/d ${c.selesai})`);
      return c;
    });
  };

  P.updateCuti = function updateCuti(id, input, actor) {
    return this.mutate(() => {
      const c = this.getCuti(id);
      if (!c) throw httpError(404, 'Pengajuan cuti tidak ditemukan');
      const own = String(c.pemohon).toLowerCase() === actor.username.toLowerCase();
      const petugas = isPetugasCuti(actor);
      if (!petugas && !(own && c.status === 'menunggu atasan')) throw httpError(403, 'Pengajuan ini tidak bisa diubah lagi');
      Object.assign(c, validateCuti({ ...c, ...input }));
      if (input.atasanUser !== undefined && (own || petugas) && c.status === 'menunggu atasan') c.atasanUser = this._atasanUser(input.atasanUser);
      if (input.catatan !== undefined) {
        if (!petugas) throw httpError(403, 'Catatan cuti diisi oleh petugas kepegawaian');
        c.catatan = (Array.isArray(input.catatan) ? input.catatan : []).slice(0, 6).map((r) => ({
          tahun: str(r.tahun, 10), sisa: str(r.sisa, 10), keterangan: str(r.keterangan, 100),
        }));
      }
      c.updatedAt = now();
      c.history.push({ at: now(), by: actor.username, aksi: 'diubah' });
      this._log(actor.username, 'cuti diubah', `${c.nomor} ${c.nama}`);
      return c;
    });
  };

  /** Pertimbangan atasan langsung (bagian VII) atau keputusan pejabat (bagian VIII). */
  P.decideCuti = function decideCuti(id, tahap, input, actor) {
    if (!['atasan', 'pejabat'].includes(tahap)) throw httpError(400, 'Tahap tidak valid');
    const keputusan = str(input.keputusan, 20).toLowerCase();
    if (!KEPUTUSAN.includes(keputusan)) throw httpError(400, 'Pilih keputusan');
    const alasan = str(input.alasan, 300);
    if (keputusan !== 'disetujui' && !alasan) throw httpError(400, 'Tuliskan alasan untuk keputusan ini');
    return this.mutate(() => {
      const c = this.getCuti(id);
      if (!c) throw httpError(404, 'Pengajuan cuti tidak ditemukan');
      if (tahap === 'pejabat' && !(c.atasan && c.atasan.keputusan)) throw httpError(400, 'Menunggu pertimbangan atasan langsung terlebih dahulu');
      const s = this.settings;
      if (!canDecideCuti(actor, c, tahap, s)) {
        throw httpError(403, tahap === 'atasan' ? 'Hanya atasan langsung yang dipilih pemohon yang bisa memberi pertimbangan' : 'Hanya pejabat berwenang yang bisa memberi keputusan');
      }
      c[tahap] = {
        keputusan,
        alasan,
        nama: str(input.nama, 150) || (tahap === 'atasan' ? s.atasanNama : s.pejabatNama),
        nip: str(input.nip, 40) || (tahap === 'atasan' ? s.atasanNip : s.pejabatNip),
        jabatan: tahap === 'pejabat' ? (str(input.jabatan, 100) || s.pejabatJabatan) : '',
        at: now(),
        by: actor.username,
      };
      if (tahap === 'atasan' && c.pejabat && keputusan === 'tidak disetujui') c.pejabat = null;
      c.status = statusOf(c);
      c.updatedAt = now();
      c.history.push({ at: now(), by: actor.username, aksi: `${tahap === 'atasan' ? 'pertimbangan atasan' : 'keputusan pejabat'}: ${keputusan}` });
      this._log(actor.username, tahap === 'atasan' ? 'cuti dipertimbangkan' : 'cuti diputuskan', `${c.nomor} ${c.nama}: ${keputusan}`);
      return c;
    });
  };

  P.removeCuti = function removeCuti(id, actor) {
    return this.mutate(() => {
      const idx = this.cuti.findIndex((c) => c.id === id);
      if (idx === -1) throw httpError(404, 'Pengajuan cuti tidak ditemukan');
      const c = this.cuti[idx];
      const own = String(c.pemohon).toLowerCase() === actor.username.toLowerCase();
      if (!isPetugasCuti(actor) && !(own && c.status === 'menunggu atasan')) {
        throw httpError(403, 'Pengajuan ini tidak bisa dibatalkan');
      }
      this.cuti.splice(idx, 1);
      this.deleted[id] = now();
      this._log(actor.username, own ? 'cuti dibatalkan' : 'cuti dihapus', `${c.nomor} ${c.nama}`);
      return c;
    });
  };
}

module.exports = { installCuti, normalizeCuti, statusOf, hariKerja, parseLibur, liburDalam, validateCuti, JENIS_CUTI, KEPUTUSAN, CUTI_SETTINGS };
