'use strict';
// Aturan akses surat & cuti per pengguna (bukan hanya per peran).
//  - Ruang Kerjasama hanya untuk Admin Kerjasama dan Super Admin.
//  - Surat Rahasia hanya untuk Super Admin, Admin, Pimpinan, Admin Kerjasama (di ruangnya),
//    pencatatnya, dan penerima disposisinya.
//  - Admin Prodi hanya melihat surat unitnya, surat yang ia catat, dan surat yang didisposisikan
//    kepadanya atau ke unitnya.
//  - Surat hanya bisa diubah pencatatnya (atau Admin/Super Admin); menghapus hanya Admin/Super Admin.
/** Ruang surat yang boleh diakses sebuah peran: null = semua (Super Admin). */
const ruangAkses = (role) => (role === 'superadmin' ? null : role === 'admin_kerjasama' ? 'kerjasama' : 'umum');

const lc = (s) => String(s || '').trim().toLowerCase();
/** Bagian (petugas) yang bisa ditandai per akun. */
const BAGIAN = ['kepegawaian', 'kemahasiswaan', 'akademik'];
const bagianOf = (u) => (u && BAGIAN.includes(u.bagian) ? u.bagian : u && u.kepegawaian ? 'kepegawaian' : '');
// Mencari data pengguna (dipasang oleh LetterStore) untuk mengetahui peran pencatat surat.
let userLookup = () => null;
function setUserLookup(fn) { userLookup = typeof fn === 'function' ? fn : () => null; }
/** Surat yang dicatat Admin Prodi. */
const isSuratProdi = (l) => { const c = userLookup(l.createdBy); return !!c && c.role === 'admin_prodi'; };
const PENGELOLA = ['superadmin', 'admin'];

function isPencatat(u, l) { return !!u && lc(l.createdBy) === lc(u.username); }

/** Disposisi surat ini yang ditujukan ke pengguna atau unitnya. */
function disposisiUntuk(u, l) {
  if (!u) return [];
  const me = lc(u.username);
  const unit = lc(u.unit);
  return (l.disposisi || []).filter((d) => (d.kepadaUser && lc(d.kepadaUser) === me) || (unit && d.kepadaUnit && lc(d.kepadaUnit) === unit));
}

function canSeeLetter(u, l) {
  if (!u) return false;
  const r = ruangAkses(u.role);
  if (r && l.ruang !== r) return false;
  if (u.role === 'superadmin') return true;
  const terkait = isPencatat(u, l) || disposisiUntuk(u, l).length > 0;
  if (l.sifat === 'rahasia' && !['admin', 'pimpinan', 'admin_kerjasama'].includes(u.role) && !terkait) return false;
  if (u.role === 'admin_prodi' && !terkait && !(u.unit && lc(l.unit) === lc(u.unit))) return false;
  // Petugas bagian (Kepegawaian, Kemahasiswaan, Akademik) tidak melihat surat-surat prodi,
  // kecuali yang ia catat atau didisposisikan kepadanya.
  if (bagianOf(u) && !['admin', 'pimpinan'].includes(u.role) && !terkait && isSuratProdi(l)) return false;
  return true;
}

/** Menghapus disposisi: pemberi disposisi itu sendiri, atau Admin/Super Admin. */
function canDeleteDisposisi(u, d) {
  if (!u || !d) return false;
  return PENGELOLA.includes(u.role) || lc(d.by) === lc(u.username);
}

/** Ubah data surat & lampiran. */
function canEditLetter(u, l) {
  if (!u) return false;
  if (PENGELOLA.includes(u.role)) return true;
  if (u.role === 'admin_kerjasama' && l.ruang === 'kerjasama') return true;
  return ['admin_umum', 'admin_prodi', 'staf'].includes(u.role) && isPencatat(u, l);
}

function canDeleteLetter(u, l) {
  if (!u) return false;
  if (PENGELOLA.includes(u.role)) return true;
  if (u.role === 'admin_kerjasama') return l.ruang === 'kerjasama';
  // Admin Umum dan Admin Prodi: surat yang mereka catat sendiri (masuk tempat sampah, bisa dipulihkan).
  return ['admin_umum', 'admin_prodi'].includes(u.role) && isPencatat(u, l);
}

/** Menyetujui konsep surat keluar. */
function canApproveKonsep(u, l) {
  if (!u || !canSeeLetter(u, l)) return false;
  if (u.role === 'superadmin') return true;
  if (l.ruang === 'kerjasama') return u.role === 'admin_kerjasama';
  return ['admin', 'pimpinan'].includes(u.role);
}

/** Petugas kepegawaian: melihat semua cuti dan mengisi catatan cuti. */
function isPetugasCuti(u) {
  return !!u && (PENGELOLA.includes(u.role) || bagianOf(u) === 'kepegawaian');
}

/** Boleh memberi pertimbangan atasan / keputusan pejabat untuk cuti ini? */
function canDecideCuti(u, c, tahap, settings = {}) {
  if (!u) return false;
  if (PENGELOLA.includes(u.role)) return true;
  if (tahap === 'atasan') return c.atasanUser ? lc(c.atasanUser) === lc(u.username) : u.role === 'pimpinan';
  if (tahap === 'pejabat') return settings.pejabatUser ? lc(settings.pejabatUser) === lc(u.username) : u.role === 'pimpinan';
  return false;
}

function canSeeCuti(u, c, settings) {
  if (!u) return false;
  return lc(c.pemohon) === lc(u.username) || isPetugasCuti(u) || canDecideCuti(u, c, 'atasan', settings) || canDecideCuti(u, c, 'pejabat', settings);
}

module.exports = { canDeleteDisposisi, BAGIAN, bagianOf, setUserLookup, isSuratProdi, ruangAkses, canApproveKonsep, canSeeLetter, canEditLetter, canDeleteLetter, disposisiUntuk, isPencatat, isPetugasCuti, canDecideCuti, canSeeCuti };
