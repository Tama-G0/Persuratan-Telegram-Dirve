'use strict';
// Alur tambahan surat: pembatalan (nomor tetap tercatat), persetujuan konsep surat keluar,
// dan buku ekspedisi (pengiriman surat keluar).
const crypto = require('crypto');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CARA_KIRIM = ['langsung', 'kurir', 'pos', 'ekspedisi', 'email', 'lainnya'];
const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(6).toString('hex');
const str = (v, max = 300) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const localDate = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

/** Konsep surat keluar yang belum disetujui. */
const isKonsep = (l) => !!(l.persetujuan && l.persetujuan.status !== 'disetujui');

function installAlur(Store) {
  const P = Store.prototype;

  // ---------- batal ----------
  /** Membatalkan surat: data & nomornya tetap ada di buku agenda dengan tanda BATAL. */
  P.cancelLetter = async function cancelLetter(id, { alasan }, user) {
    alasan = str(alasan, 300);
    if (!alasan) throw httpError(400, 'Tuliskan alasan pembatalan');
    const l = await this.mutate(() => {
      const x = this.get(id);
      if (!x) throw httpError(404, 'Surat tidak ditemukan');
      if (x.batal) throw httpError(400, 'Surat sudah dibatalkan');
      x.batal = { at: now(), by: user || null, alasan };
      x.history.push({ at: now(), by: user || null, aksi: 'dibatalkan', detail: alasan });
      this._log(user, 'surat dibatalkan', `${x.agenda} ${x.nomor}: ${alasan}`);
      x.updatedAt = now();
      return x;
    });
    await this._updateCaptions(l);
    return l;
  };

  P.restoreLetter = async function restoreLetter(id, user) {
    const l = await this.mutate(() => {
      const x = this.get(id);
      if (!x) throw httpError(404, 'Surat tidak ditemukan');
      if (!x.batal) return x;
      x.batal = null;
      x.history.push({ at: now(), by: user || null, aksi: 'pembatalan dicabut' });
      this._log(user, 'pembatalan surat dicabut', `${x.agenda} ${x.nomor}`);
      x.updatedAt = now();
      return x;
    });
    await this._updateCaptions(l);
    return l;
  };

  // ---------- persetujuan konsep surat keluar ----------
  /** Keputusan Pimpinan atas konsep surat keluar. Disetujui: nomor urut (dan nomor surat otomatis) terbit. */
  P.decideKonsep = async function decideKonsep(id, { setuju, catatan, tanggal }, user) {
    catatan = str(catatan, 500);
    const ok = setuju === true || setuju === 'true' || setuju === '1';
    if (!ok && !catatan) throw httpError(400, 'Tuliskan catatan perbaikan untuk pencatat');
    if (tanggal && !DATE_RE.test(tanggal)) throw httpError(400, 'Format tanggal surat tidak valid');
    const l = await this.mutate(() => {
      const x = this.get(id);
      if (!x) throw httpError(404, 'Surat tidak ditemukan');
      if (!x.persetujuan || x.persetujuan.status !== 'menunggu') throw httpError(400, 'Surat ini tidak sedang menunggu persetujuan');
      x.persetujuan = { ...x.persetujuan, status: ok ? 'disetujui' : 'ditolak', oleh: user || null, at: now(), catatan };
      if (ok) {
        if (tanggal) x.tanggal = tanggal;
        x.tahun = x.tanggal.slice(0, 4);
        Object.assign(x, this._nextAgenda('keluar', x.tahun, x.ruang, x.buku));
        if (x.nomorOtomatis) {
          x.nomorTahun = x.tanggal.slice(0, 4);
          x.nomorUrut = this._nextNomorUrut(x.nomorTahun, x.ruang);
          x.nomor = this.formatNomor(x.nomorUrut, { tanggal: x.tanggal, kode: x.kodeSurat || x.klasifikasi });
        }
      }
      x.history.push({ at: now(), by: user || null, aksi: ok ? 'konsep disetujui' : 'konsep dikembalikan', detail: catatan });
      this._log(user, ok ? 'konsep surat disetujui' : 'konsep surat dikembalikan', `${ok ? `${x.agenda} ${x.nomor}` : x.perihal}${catatan ? `: ${catatan}` : ''}`);
      x.updatedAt = now();
      return x;
    });
    await this._updateCaptions(l);
    return l;
  };

  /** Pencatat mengajukan ulang konsep yang dikembalikan. */
  P.resubmitKonsep = function resubmitKonsep(id, user) {
    return this.mutate(() => {
      const x = this.get(id);
      if (!x) throw httpError(404, 'Surat tidak ditemukan');
      if (!x.persetujuan || x.persetujuan.status !== 'ditolak') throw httpError(400, 'Konsep ini tidak sedang dikembalikan');
      x.persetujuan = { status: 'menunggu', diajukan: now(), oleh: null, at: null, catatan: '', riwayat: [...(x.persetujuan.riwayat || []), { at: x.persetujuan.at, oleh: x.persetujuan.oleh, catatan: x.persetujuan.catatan }] };
      x.history.push({ at: now(), by: user || null, aksi: 'konsep diajukan ulang' });
      this._log(user, 'konsep surat diajukan ulang', x.perihal);
      x.updatedAt = now();
      return x;
    });
  };

  // ---------- buku ekspedisi ----------
  P.addEkspedisi = function addEkspedisi(id, input, user) {
    const e = {
      id: uid(),
      tanggal: str(input.tanggal, 10) || localDate(),
      penerima: str(input.penerima, 200),
      cara: CARA_KIRIM.includes(input.cara) ? input.cara : 'langsung',
      resi: str(input.resi, 100),
      diterimaOleh: str(input.diterimaOleh, 150),
      tanggalTerima: str(input.tanggalTerima, 10),
      catatan: str(input.catatan, 300),
      at: now(),
      by: user || null,
    };
    if (!DATE_RE.test(e.tanggal)) throw httpError(400, 'Format tanggal kirim tidak valid');
    if (e.tanggalTerima && !DATE_RE.test(e.tanggalTerima)) throw httpError(400, 'Format tanggal terima tidak valid');
    return this.mutate(() => {
      const x = this.get(id);
      if (!x) throw httpError(404, 'Surat tidak ditemukan');
      if (x.jenis !== 'keluar') throw httpError(400, 'Buku ekspedisi hanya untuk surat keluar');
      if (isKonsep(x)) throw httpError(400, 'Konsep belum disetujui, surat belum bisa dikirim');
      if (!e.penerima) e.penerima = x.pihak;
      x.ekspedisi = [...(x.ekspedisi || []), e];
      x.history.push({ at: now(), by: user || null, aksi: 'dikirim', detail: `${e.penerima} (${e.cara})` });
      this._log(user, 'surat dikirim', `${x.agenda} → ${e.penerima}`);
      x.updatedAt = now();
      return x;
    });
  };

  P.updateEkspedisi = function updateEkspedisi(id, eid, input, user) {
    return this.mutate(() => {
      const x = this.get(id);
      const e = x && (x.ekspedisi || []).find((y) => y.id === eid);
      if (!e) throw httpError(404, 'Data pengiriman tidak ditemukan');
      if (input.diterimaOleh !== undefined) e.diterimaOleh = str(input.diterimaOleh, 150);
      if (input.tanggalTerima !== undefined) {
        const t = str(input.tanggalTerima, 10);
        if (t && !DATE_RE.test(t)) throw httpError(400, 'Format tanggal terima tidak valid');
        e.tanggalTerima = t;
      }
      if (input.resi !== undefined) e.resi = str(input.resi, 100);
      if (input.catatan !== undefined) e.catatan = str(input.catatan, 300);
      e.updatedAt = now();
      x.history.push({ at: now(), by: user || null, aksi: 'pengiriman diperbarui', detail: e.diterimaOleh ? `diterima ${e.diterimaOleh}` : '' });
      x.updatedAt = now();
      return x;
    });
  };

  P.removeEkspedisi = function removeEkspedisi(id, eid, user) {
    return this.mutate(() => {
      const x = this.get(id);
      if (!x) throw httpError(404, 'Surat tidak ditemukan');
      const before = (x.ekspedisi || []).length;
      x.ekspedisi = (x.ekspedisi || []).filter((y) => y.id !== eid);
      if (x.ekspedisi.length === before) throw httpError(404, 'Data pengiriman tidak ditemukan');
      x.history.push({ at: now(), by: user || null, aksi: 'data pengiriman dihapus' });
      x.updatedAt = now();
      return x;
    });
  };
}

module.exports = { installAlur, isKonsep, CARA_KIRIM };
