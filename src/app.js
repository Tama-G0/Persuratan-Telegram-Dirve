'use strict';
const express = require('express');
const multer = require('multer');
const { Readable } = require('stream');
const { createAuth } = require('./auth');
const { serveStatic } = require('./static');
const { renderAgenda, renderDisposisi, renderCuti, renderEkspedisi } = require('./print');
const { isKonsep } = require('./alur');
const { hariKerja, liburDalam } = require('./cuti');
const { RUANG, statusBerlaku } = require('./store');
const akses = require('./akses');
const { ruangAkses } = akses;
const path = require('path');
const fsSync = require('fs');

const ALLOWED_EXT = /\.(pdf|jpe?g|png|webp|heic|docx?|xlsx?|pptx?|odt|ods|txt|zip|rar)$/i;
const PREVIEW_MIME = /^(application\/pdf|image\/(png|jpeg|webp))$/;

// Hak akses per peran.
// Admin Kerjasama hanya bisa melihat ruang surat Kerjasama; ruang itu tidak terlihat
// oleh peran lain kecuali Super Admin.
const ADMIN_UNIT = ['admin_umum', 'admin_prodi', 'admin_kerjasama'];
const CAN = {
  lihat: ['superadmin', 'admin', ...ADMIN_UNIT, 'staf', 'pimpinan'],
  tulis: ['superadmin', 'admin', ...ADMIN_UNIT, 'staf'], // tambah/ubah/hapus surat & lampiran
  disposisi: ['superadmin', 'admin', ...ADMIN_UNIT, 'staf', 'pimpinan'],
  kelola: ['superadmin', 'admin'], // pengguna & pengaturan
  awasi: ['superadmin'], // log aktivitas
  cuti: ['superadmin', 'admin', ...ADMIN_UNIT, 'staf', 'pimpinan', 'pegawai'], // mengajukan cuti
  // Petugas kepegawaian ditandai per akun (lihat akses.isPetugasCuti); keputusan cuti per atasan/pejabat.
  cutiPutus: ['superadmin', 'admin', 'pimpinan'], // pertimbangan atasan & keputusan pejabat
};
const { DriveBackup, appsScript, allFiles } = require('./backup');
const { ZipWriter } = require('./zip');
const { createNotifier } = require('./notify');
const { TelegramClient } = require('./telegram');
const APP_VERSION = require('../package.json').version;
const DRIVE_KEYS = ['driveAktif', 'driveUrl', 'driveTokenBaru'];
const LOGO_BAWAAN = path.join(__dirname, '..', 'public', 'logo.png');

function createApp({ store, config, backupFetch }) {
  const app = express();
  // Cadangan Google Drive: berkas yang baru diunggah dari perangkat ini langsung ikut dicadangkan.
  const backup = new DriveBackup({ store, ...(backupFetch ? { fetchImpl: backupFetch } : {}) });
  store.onUploaded = (rec, buf) => backup.remember(rec, buf);
  app.locals.backup = backup;
  const notify = createNotifier({ store, logger: { warn() {} } });
  app.locals.notify = notify;
  const auth = createAuth({
    verify: (u, p) => {
      const user = store.checkLogin(u, p);
      if (!user) return null;
      store.logActivity(user.username, 'login').catch(() => {});
      return user.username;
    },
    lookup: (u) => store.getUser(u),
    describe: (u) => store.publicUser(u),
    version: (u) => (store.getUser(u) || {}).sesi || 0,
    secret: config.sessionSecret,
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxFileMb * 1024 * 1024, files: 10 },
    fileFilter: (req, file, cb) => {
      // multer membaca nama berkas sebagai latin1; ubah ke UTF-8.
      file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
      if (!ALLOWED_EXT.test(file.originalname)) {
        const e = new Error(`Jenis berkas "${file.originalname}" tidak didukung. Gunakan PDF, gambar, dokumen Office, TXT, ZIP, atau RAR.`);
        e.status = 400;
        return cb(e);
      }
      cb(null, true);
    },
  });
  const allow = (perm) => (req, res, next) => {
    if (!CAN[perm].includes(req.user.role)) return res.status(403).json({ error: 'Anda tidak punya izin untuk tindakan ini' });
    next();
  };
  const who = (req) => req.user.username;
  // Ruang surat yang terlihat pengguna: 'umum', 'kerjasama', atau null (semua, Super Admin).
  const scopeOf = (req) => {
    const r = ruangAkses(req.user.role);
    if (r) return r;
    return RUANG.includes(req.query.ruang) ? req.query.ruang : null;
  };
  const canSeeLetter = akses.canSeeLetter;
  const forbid = (msg) => { const e = new Error(msg); e.status = 403; return e; };
  // Nama pencatat surat (mis. "Admin Prodi TI") untuk ditampilkan di daftar.
  const namaUser = (u) => { const x = u && store.users[String(u).toLowerCase()]; return (x && x.nama) || u || ''; };
  const withNama = (l, u) => ({
    ...l,
    pencatat: namaUser(l.createdBy),
    disposisi: (l.disposisi || []).map((d) => (d.dibaca ? { ...d, dibacaOleh: Object.entries(d.dibaca).sort((a, b) => a[1].localeCompare(b[1])).map(([k, at]) => ({ nama: namaUser(k), at })) } : d)),
    ...(u ? { bisa: {
      ubah: akses.canEditLetter(u, l), hapus: akses.canDeleteLetter(u, l), untukSaya: akses.disposisiUntuk(u, l).map((d) => d.id),
      hapusDisposisi: (l.disposisi || []).filter((d) => akses.canDeleteDisposisi(u, d)).map((d) => d.id),
      setujui: !!(l.persetujuan && l.persetujuan.status === 'menunggu') && akses.canApproveKonsep(u, l),
      kirim: l.jenis === 'keluar' && !isKonsep(l) && !l.batal && CAN.tulis.includes(u.role),
    } } : {}),
  });
  const letterFor = (req) => {
    const l = store.get(req.params.id);
    if (!l || !canSeeLetter(req.user, l)) { const e = new Error('Surat tidak ditemukan'); e.status = 404; throw e; }
    return l;
  };

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(express.json({ limit: '700kb' }));
  app.use(serveStatic());

  const api = express.Router();
  api.post('/login', auth.login);
  api.post('/logout', auth.logout);
  api.get('/config', (req, res) => res.json({ maxFileMb: config.maxFileMb, namaInstansi: store.settings.namaInstansi || '', versi: APP_VERSION, pembaruan: process.env.APP_UPDATE || '' }));
  // Logo instansi (bisa diganti di Pengaturan); dipakai juga di halaman login.
  api.get('/logo', (req, res) => {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(store.settings.logo || '');
    res.setHeader('Cache-Control', 'no-cache');
    if (m) return res.type(m[1]).send(Buffer.from(m[2], 'base64'));
    if (fsSync.existsSync(LOGO_BAWAAN)) return res.type('png').send(fsSync.readFileSync(LOGO_BAWAAN));
    res.redirect('/logo.png');
  });

  // Status pembaruan aplikasi desktop: hanya untuk jendela aplikasi di komputer ini (localhost).
  const lokal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  api.get('/pembaruan', (req, res) => {
    const p = require('./pembaruan');
    const u = p.get();
    if (!lokal(req) || !u) return res.json({ status: 'tidak-ada' });
    p.touch();
    const s = u.state;
    res.json({ status: s.status, versi: s.versi, progres: s.progres, error: s.error, versiSaatIni: APP_VERSION });
  });
  api.post('/pembaruan/pasang', (req, res) => {
    const u = require('./pembaruan').get();
    if (!lokal(req) || !req.is('application/json') || !u || u.state.status !== 'siap') return res.status(400).json({ error: 'Belum ada pembaruan yang siap dipasang' });
    res.json({ ok: true });
    setTimeout(() => u.install(), 300);
  });

  api.use(auth.require);

  // Notifikasi Telegram pribadi
  api.post('/me/telegram', async (req, res) => {
    const kode = await store.createLinkCode(req.user.username);
    const bot = config.botUsername || '';
    res.json({ kode, bot, link: bot ? `https://t.me/${bot}?start=hub_${kode}` : '', perintah: `/hubungkan ${kode}` });
  });
  // Mengganti ID Telegram sendiri secara manual (mis. pindah HP/akun Telegram).
  api.put('/me/telegram', async (req, res) => {
    const u = await store.updateUser(req.user.username, { telegramId: (req.body || {}).telegramId ?? '' }, req.user);
    res.json({ user: u });
  });
  api.delete('/me/telegram', async (req, res) => { await store.unlinkTelegram(req.user.username); res.json({ ok: true }); });
  api.post('/me/telegram/tes', async (req, res) => {
    const ok = await notify.send(req.user, '🔔 Tes notifikasi dari Sistem Persuratan berhasil.');
    if (!ok) return res.status(400).json({ error: 'Belum terhubung, atau Anda belum menekan Start di bot Telegram' });
    res.json({ ok: true });
  });
  api.get('/me', (req, res) => res.json({ user: store.publicUser(req.user), petugasCuti: akses.isPetugasCuti(req.user) }));
  api.put('/me/password', async (req, res) => {
    const { lama, baru } = req.body || {};
    if (!store.checkLogin(req.user.username, lama || '')) return res.status(400).json({ error: 'Password lama salah' });
    await store.updateUser(req.user.username, { password: baru || '' }, req.user);
    auth.renew(req, res, req.user.username); // perangkat ini tetap login, sesi lain keluar
    res.json({ ok: true });
  });

  // Password sementara dari admin wajib diganti sebelum memakai aplikasi.
  api.use((req, res, next) => (req.user && req.user.gantiPassword
    ? res.status(403).json({ error: 'Ganti password sementara Anda terlebih dahulu', gantiPassword: true }) : next()));

  // Pegawai hanya bisa memakai menu cuti.
  api.use(['/letters', '/stats', '/nomor-baru'], allow('lihat'));

  // ---------- cuti ----------
  const canSeeCuti = (u, c) => akses.canSeeCuti(u, c, store.settings);
  const cutiOut = (u, c) => ({
    ...c,
    bisa: { atasan: akses.canDecideCuti(u, c, 'atasan', store.settings), pejabat: akses.canDecideCuti(u, c, 'pejabat', store.settings), petugas: akses.isPetugasCuti(u) },
  });
  const cutiFor = (req) => {
    const c = store.getCuti(req.params.id);
    if (!c) { const e = new Error('Pengajuan cuti tidak ditemukan'); e.status = 404; throw e; }
    if (!canSeeCuti(req.user, c)) throw forbid('Anda tidak punya akses ke pengajuan ini');
    return c;
  };
  api.get('/cuti', allow('cuti'), async (req, res) => {
    await store.refresh().catch(() => {});
    const all = req.query.saya !== '1';
    const items = store.listCuti({ user: req.user.username, all, q: req.query.q, status: req.query.status, tahun: req.query.tahun })
      .filter((c) => canSeeCuti(req.user, c)).map((c) => cutiOut(req.user, c));
    res.json({ items, version: store.updatedAt });
  });
  api.get('/cuti/hari-kerja', allow('cuti'), (req, res) => {
    const libur = liburDalam(store.settings.hariLibur, req.query.mulai, req.query.selesai);
    res.json({ hari: hariKerja(req.query.mulai, req.query.selesai, libur.map((x) => x.tanggal)), libur });
  });
  // Daftar akun Pimpinan untuk dipilih sebagai atasan langsung.
  api.get('/cuti/atasan', allow('cuti'), (req, res) => {
    res.json({ items: store.activeUsers().filter((u) => u.role === 'pimpinan').map((u) => ({ username: u.username, nama: u.nama || u.username, unit: u.unit || '' })) });
  });
  api.get('/cuti/saran-catatan', (req, res, next) => (akses.isPetugasCuti(req.user) ? next() : next(forbid('Khusus petugas kepegawaian'))), (req, res) => {
    res.json({ items: store.saranCatatan(String(req.query.nip || ''), Number(req.query.tahun) || new Date().getFullYear()) });
  });
  api.get('/cuti/:id', allow('cuti'), (req, res) => res.json(cutiOut(req.user, cutiFor(req))));
  api.post('/cuti', allow('cuti'), upload.array('berkas', 5), async (req, res) => {
    res.status(201).json(cutiOut(req.user, await store.createCuti(req.body || {}, req.files, who(req))));
  });
  api.put('/cuti/:id', allow('cuti'), async (req, res) => {
    cutiFor(req);
    res.json(cutiOut(req.user, await store.updateCuti(req.params.id, req.body || {}, req.user)));
  });
  api.post('/cuti/:id/keputusan/:tahap', async (req, res) => {
    cutiFor(req);
    res.json(cutiOut(req.user, await store.decideCuti(req.params.id, req.params.tahap, req.body || {}, req.user)));
  });
  api.delete('/cuti/:id', allow('cuti'), async (req, res) => {
    cutiFor(req);
    await store.removeCuti(req.params.id, req.user);
    res.json({ ok: true });
  });
  api.get('/cuti/:id/files/:fid', allow('cuti'), async (req, res) => {
    const c = cutiFor(req);
    const f = c.files.find((x) => x.id === req.params.fid);
    if (!f) return res.status(404).json({ error: 'Berkas tidak ditemukan' });
    const tgRes = await store.tg.fetchFile(f.fileId);
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${(f.name || 'lampiran').replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name || 'lampiran')}`);
    Readable.fromWeb(tgRes.body).pipe(res);
  });

  // Statistik juga dipakai antarmuka untuk mendeteksi perubahan dari perangkat lain.
  api.get('/stats', async (req, res) => {
    await store.refresh().catch(() => {});
    const s = store.stats(scopeOf(req), (l) => canSeeLetter(req.user, l));
    s.menungguPersetujuan = store.letters.filter((l) => l.persetujuan && l.persetujuan.status === 'menunggu' && akses.canApproveKonsep(req.user, l)).length;
    s.untukSaya = store.letters.filter((l) => canSeeLetter(req.user, l) && akses.disposisiUntuk(req.user, l).some((d) => d.status !== 'selesai')).length;
    res.json(s);
  });

  const filtersOf = (req) => {
    const { q: text, jenis, sifat, status, dari, sampai, klasifikasi, tenggat, kategori, pencatat, berlaku } = req.query;
    return { q: text, jenis, sifat, status, dari, sampai, klasifikasi, tenggat, kategori, pencatat, berlaku: ['aktif', 'segera', 'habis'].includes(berlaku) ? berlaku : '', ruang: scopeOf(req) };
  };

  const visibleList = (req) => store.list(filtersOf(req)).filter((l) => canSeeLetter(req.user, l)
    && (req.query.untukSaya !== '1' || akses.disposisiUntuk(req.user, l).length > 0)
    && (req.query.konsep !== 'menunggu' || (l.persetujuan && l.persetujuan.status === 'menunggu' && akses.canApproveKonsep(req.user, l))));
  api.get('/letters', (req, res) => res.json({ items: visibleList(req).map((l) => withNama(l, req.user)) }));

  api.get('/letters/export.csv', (req, res) => {
    const items = visibleList(req);
    const esc0 = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    if (scopeOf(req) === 'kerjasama') {
      // Laporan kerjasama: jenis MOU/PKS, mitra, dan masa berlaku.
      const head = ['no', 'tahun', 'agenda', 'jenis_surat', 'jenis_kerjasama', 'nomor', 'tanggal', 'mitra', 'perihal', 'masa_berlaku', 'status_berlaku', 'status', 'keterangan', 'dicatat_oleh', 'berkas'];
      const LBL = { aktif: 'Aktif', segera: 'Segera habis', habis: 'Habis' };
      const rows = [head.join(',')].concat(items.map((l) => [l.no, l.tahun, l.agenda, l.jenis, (l.kategori || '').toUpperCase(), l.nomor, l.tanggal, l.pihak, l.perihal,
        l.tenggat || '', l.tenggat ? LBL[statusBerlaku(l)] : '', l.status, l.keterangan, namaUser(l.createdBy), l.files.map((f) => f.name).join('; ')].map(esc0).join(',')));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="daftar-kerjasama.csv"');
      return res.send('\ufeff' + rows.join('\r\n'));
    }
    const cols = ['no', 'tahun', 'agenda', 'jenis', 'nomor', 'tanggal', 'tanggalDiterima', 'pihak', 'perihal', 'klasifikasi', 'sifat', 'status', 'tenggat', 'keterangan'];
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // cegah formula injection di Excel
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = [cols.concat('dicatat_oleh', 'berkas', 'disposisi').join(',')].concat(items.map((l) => cols.map((c) => esc(l[c]))
      .concat(esc(namaUser(l.createdBy)), esc(l.files.map((f) => f.name).join('; ')), esc(l.disposisi.map((d) => `${d.kepada} (${d.status})`).join('; '))).join(',')));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="daftar-surat.csv"');
    res.send('﻿' + rows.join('\r\n'));
  });

  // Peringatan nomor surat ganda saat mencatat/mengubah surat.
  api.get('/letters/cek-nomor', allow('tulis'), (req, res) => {
    const ruang = ruangAkses(req.user.role) || (req.query.ruang === 'kerjasama' ? 'kerjasama' : 'umum');
    const jenis = ['masuk', 'keluar'].includes(req.query.jenis) ? req.query.jenis : null;
    const found = store.findNomor(req.query.nomor, { ruang, jenis, kecuali: req.query.kecuali || null });
    const terlihat = found.filter((l) => canSeeLetter(req.user, l));
    res.json({ jumlah: found.length, surat: terlihat.slice(0, 5).map((l) => ({ id: l.id, agenda: l.agenda, perihal: l.sifat === 'rahasia' ? '(rahasia)' : l.perihal, tanggal: l.tanggal })) });
  });

  api.get('/nomor-baru', allow('tulis'), (req, res) => {
    res.json({ nomor: store.previewNomor({ tanggal: req.query.tanggal, kode: req.query.kode, ruang: ruangAkses(req.user.role) || (req.query.ruang === 'kerjasama' ? 'kerjasama' : 'umum') }) });
  });

  api.post('/letters/pisah-buku-prodi', allow('kelola'), async (req, res) => res.json({ jumlah: await store.separateProdiBooks(req.user.username) }));
  api.post('/letters/isi-unit', allow('kelola'), async (req, res) => res.json({ jumlah: await store.fillUnits(who(req)) }));

  api.get('/letters/:id', (req, res) => res.json(withNama(letterFor(req), req.user)));

  api.post('/letters', allow('tulis'), upload.array('berkas', 10), async (req, res) => {
    const body = req.body || {};
    const ruang = ruangAkses(req.user.role) || (body.ruang === 'kerjasama' ? 'kerjasama' : 'umum');
    const created = await store.create(body, req.files, who(req), { ruang });
    if (created.persetujuan) notify.konsepDiajukan(created, req.user).catch(() => {});
    res.status(201).json(withNama(created, req.user));
  });

  api.put('/letters/:id', async (req, res) => {
    const l = letterFor(req);
    const { ruang, ...body } = req.body || {};
    // Selain pencatat (dan Admin), pengguna hanya boleh mengubah status surat.
    const onlyStatus = Object.keys(body).every((k) => k === 'status');
    if (!akses.canEditLetter(req.user, l)) {
      if (!onlyStatus || !(CAN.disposisi.includes(req.user.role))) {
        return res.status(403).json({ error: CAN.tulis.includes(req.user.role) ? 'Surat ini hanya bisa diubah oleh pencatatnya atau Admin' : 'Anda hanya bisa mengubah status surat' });
      }
    }
    // Hanya Super Admin yang bisa memindahkan surat antar-ruang.
    const opts = req.user.role === 'superadmin' && RUANG.includes(ruang) ? { ruang } : {};
    // Unit surat hanya bisa diubah Admin/Super Admin.
    if (body.unit !== undefined) { if (['superadmin', 'admin'].includes(req.user.role)) opts.unit = body.unit; delete body.unit; }
    res.json(withNama(await store.update(req.params.id, body, who(req), opts), req.user));
  });

  // Disposisi untuk saya ditandai sudah dibaca saat surat dibuka.
  api.post('/letters/:id/dibaca', async (req, res) => {
    const l = letterFor(req);
    const ids = akses.disposisiUntuk(req.user, l).map((d) => d.id);
    const out = ids.length ? await store.markDibaca(l.id, req.user, ids) : l;
    res.json(withNama(out || l, req.user));
  });

  // Tempat sampah: surat yang dihapus bisa dipulihkan selama 30 hari.
  const sampahFor = (req) => {
    const l = store.getSampah(req.params.id);
    if (!l || !canSeeLetter(req.user, l) || !akses.canDeleteLetter(req.user, l)) { const e = new Error('Surat tidak ada di tempat sampah'); e.status = 404; throw e; }
    return l;
  };
  api.get('/sampah', allow('tulis'), (req, res) => {
    const items = store.sampah.filter((l) => canSeeLetter(req.user, l) && akses.canDeleteLetter(req.user, l))
      .sort((a, b) => b.dihapus.at.localeCompare(a.dihapus.at))
      .map((l) => ({ id: l.id, agenda: l.agenda, no: l.no, jenis: l.jenis, nomor: l.nomor, perihal: l.perihal, pihak: l.pihak, tanggal: l.tanggal, ruang: l.ruang, kategori: l.kategori || '', berkas: l.files.length, dihapus: { at: l.dihapus.at, oleh: namaUser(l.dihapus.by) } }));
    res.json({ items, hariSimpan: 30, bisaHapusPermanen: req.user.role === 'superadmin' });
  });
  api.post('/sampah/:id/pulihkan', allow('tulis'), async (req, res) => {
    sampahFor(req);
    res.json(withNama(await store.restore(req.params.id, who(req)), req.user));
  });
  api.delete('/sampah/:id', allow('tulis'), async (req, res) => {
    sampahFor(req);
    if (req.user.role !== 'superadmin') throw forbid('Hapus permanen hanya bisa dilakukan Super Admin');
    const { warning } = await store.purge(req.params.id, who(req));
    res.json({ ok: true, warning });
  });

  // Lonceng notifikasi: hal yang menunggu tindakan pengguna ini.
  api.get('/notifikasi', (req, res) => {
    const u = req.user;
    const me = String(u.username).toLowerCase();
    const items = [];
    if (CAN.lihat.includes(u.role)) {
      for (const l of store.letters) {
        if (l.batal || !canSeeLetter(u, l)) continue;
        for (const d of akses.disposisiUntuk(u, l)) {
          if (d.status === 'selesai' || (d.dibaca && d.dibaca[me])) continue;
          items.push({ jenis: 'disposisi', letterId: l.id, at: d.at, judul: `Disposisi baru dari ${namaUser(d.by)}`, isi: l.sifat === 'rahasia' ? `${l.agenda} (rahasia)` : `${l.perihal} · ${d.instruksi}` });
        }
        if (l.persetujuan && l.persetujuan.status === 'menunggu' && akses.canApproveKonsep(u, l)) {
          items.push({ jenis: 'konsep', letterId: l.id, at: l.persetujuan.diajukan || l.createdAt, judul: `Konsep surat keluar dari ${namaUser(l.createdBy)}`, isi: l.perihal });
        }
      }
    }
    const pejabat = store.settings.pejabatUser;
    for (const c of store.cuti || []) {
      const atasan = c.status === 'menunggu atasan' && (c.atasanUser ? String(c.atasanUser).toLowerCase() === me : u.role === 'pimpinan');
      const pj = c.status === 'menunggu pejabat' && (pejabat ? String(pejabat).toLowerCase() === me : u.role === 'pimpinan');
      if (atasan || pj) items.push({ jenis: 'cuti', cutiId: c.id, at: c.updatedAt || c.createdAt, judul: `Cuti ${c.nama} menunggu ${atasan ? 'pertimbangan Anda' : 'keputusan Anda'}`, isi: `${c.nomor || ''} · ${c.lama || ''} ${c.satuan || ''}`.trim() });
    }
    items.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    res.json({ jumlah: items.length, items: items.slice(0, 30) });
  });

  api.delete('/letters/:id', allow('tulis'), async (req, res) => {
    if (!akses.canDeleteLetter(req.user, letterFor(req))) throw forbid('Surat ini hanya bisa dihapus pencatatnya (Admin Umum/Prodi), Admin, atau Super Admin');
    const { warning } = await store.remove(req.params.id, who(req));
    res.json({ ok: true, warning });
  });

  // Pembatalan: nomor tetap tercatat di buku agenda.
  api.post('/letters/:id/batal', allow('tulis'), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Surat hanya bisa dibatalkan oleh pencatatnya atau Admin');
    res.json(withNama(await store.cancelLetter(req.params.id, req.body || {}, who(req)), req.user));
  });
  api.post('/letters/:id/pulihkan', allow('tulis'), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Tidak bisa mencabut pembatalan surat ini');
    res.json(withNama(await store.restoreLetter(req.params.id, who(req)), req.user));
  });

  // Persetujuan konsep surat keluar
  api.post('/letters/:id/persetujuan', async (req, res) => {
    const l = letterFor(req);
    if (!akses.canApproveKonsep(req.user, l)) throw forbid('Hanya Pimpinan yang bisa menyetujui konsep surat');
    const out = await store.decideKonsep(req.params.id, req.body || {}, who(req));
    notify.konsepDiputuskan(out, req.user).catch(() => {});
    res.json(withNama(out, req.user));
  });
  api.post('/letters/:id/ajukan-ulang', allow('tulis'), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Konsep hanya bisa diajukan ulang oleh pencatatnya');
    const out = await store.resubmitKonsep(req.params.id, who(req));
    notify.konsepDiajukan(out, req.user).catch(() => {});
    res.json(withNama(out, req.user));
  });

  // Buku ekspedisi (pengiriman surat keluar)
  api.post('/letters/:id/ekspedisi', allow('tulis'), async (req, res) => {
    letterFor(req);
    res.status(201).json(withNama(await store.addEkspedisi(req.params.id, req.body || {}, who(req)), req.user));
  });
  api.put('/letters/:id/ekspedisi/:eid', allow('tulis'), async (req, res) => {
    letterFor(req);
    res.json(withNama(await store.updateEkspedisi(req.params.id, req.params.eid, req.body || {}, who(req)), req.user));
  });
  api.delete('/letters/:id/ekspedisi/:eid', allow('tulis'), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Data pengiriman hanya bisa dihapus pencatat surat atau Admin');
    res.json(withNama(await store.removeEkspedisi(req.params.id, req.params.eid, who(req)), req.user));
  });

  // Lampiran
  api.post('/letters/:id/files', allow('tulis'), upload.array('berkas', 10), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Lampiran hanya bisa ditambah oleh pencatat surat atau Admin');
    res.json(withNama(await store.addFiles(req.params.id, req.files, who(req)), req.user));
  });
  api.post('/letters/:id/files/:fid/ganti', allow('tulis'), upload.single('berkas'), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Berkas hanya bisa diganti oleh pencatat surat atau Admin');
    res.json(withNama(await store.replaceFile(req.params.id, req.params.fid, req.file, who(req)), req.user));
  });
  api.delete('/letters/:id/files/:fid', allow('tulis'), async (req, res) => {
    if (!akses.canEditLetter(req.user, letterFor(req))) throw forbid('Lampiran hanya bisa dihapus oleh pencatat surat atau Admin');
    res.json(withNama(await store.removeFile(req.params.id, req.params.fid, who(req)), req.user));
  });
  const sendFile = async (req, res) => {
    letterFor(req);
    const { file, res: tgRes } = await store.openFile(req.params.id, req.params.fid);
    const name = file.name || 'surat';
    const inline = req.query.inline === '1' && PREVIEW_MIME.test(file.mime || '');
    res.setHeader('Content-Type', file.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    const len = tgRes.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    Readable.fromWeb(tgRes.body).pipe(res);
  };
  api.get('/letters/:id/file', sendFile);
  api.get('/letters/:id/files/:fid', sendFile);

  // Disposisi
  api.post('/letters/:id/disposisi', allow('disposisi'), async (req, res) => {
    letterFor(req);
    const out = await store.addDisposisi(req.params.id, req.body || {}, who(req));
    notify.disposisiBaru(out, out.disposisi[out.disposisi.length - 1], req.user).catch(() => {});
    res.status(201).json(withNama(out, req.user));
  });
  api.put('/letters/:id/disposisi/:did', allow('disposisi'), async (req, res) => {
    letterFor(req);
    // Siapa pun yang berhak disposisi boleh memperbarui; penerima selalu boleh menindaklanjuti.
    res.json(withNama(await store.updateDisposisi(req.params.id, req.params.did, req.body || {}, who(req)), req.user));
  });

  api.delete('/letters/:id/disposisi/:did', allow('disposisi'), async (req, res) => {
    const l = letterFor(req);
    const d = (l.disposisi || []).find((x) => x.id === req.params.did);
    if (!d) return res.status(404).json({ error: 'Disposisi tidak ditemukan' });
    if (!akses.canDeleteDisposisi(req.user, d)) throw forbid('Disposisi hanya bisa dihapus oleh pemberinya atau Admin');
    res.json(withNama(await store.removeDisposisi(req.params.id, req.params.did, who(req)), req.user));
  });

  // Penerima disposisi: akun (selain Pegawai) dan unit yang bisa melihat ruang surat itu.
  api.get('/penerima', allow('disposisi'), (req, res) => {
    const ruang = req.query.ruang === 'kerjasama' ? 'kerjasama' : 'umum';
    const users = store.activeUsers().filter((u) => u.role !== 'pegawai' && (ruangAkses(u.role) === null || ruangAkses(u.role) === ruang))
      .map((u) => ({ username: u.username, nama: u.nama || u.username, role: u.role, unit: u.unit || '' }))
      .sort((a, b) => a.nama.localeCompare(b.nama));
    const units = [...new Set(users.map((u) => u.unit).filter(Boolean))].sort();
    res.json({ users, units: ruang === 'kerjasama' ? [] : units });
  });

  // Pengguna
  api.get('/users', allow('kelola'), (req, res) => {
    res.json({ items: store.activeUsers().map((u) => store.publicUser(u)).sort((a, b) => a.username.localeCompare(b.username)) });
  });
  api.post('/users', allow('kelola'), async (req, res) => res.status(201).json(await store.addUser(req.body || {}, req.user)));
  api.put('/users/:username', allow('kelola'), async (req, res) => {
    const { nama, role, password, unit, kepegawaian, bagian, telegramId } = req.body || {};
    res.json(await store.updateUser(req.params.username, { nama, role, password, unit, kepegawaian, bagian, telegramId }, req.user));
  });
  api.delete('/users/:username', allow('kelola'), async (req, res) => {
    if (req.params.username.toLowerCase() === req.user.username.toLowerCase()) return res.status(400).json({ error: 'Tidak bisa menghapus akun sendiri' });
    await store.removeUser(req.params.username, req.user);
    res.json({ ok: true });
  });

  // ---------- koneksi Telegram (Super Admin): ganti bot / channel penyimpanan ----------
  const koneksi = { status: null }; // progres pemindahan arsip
  const superOnly = (req, res, next) => (req.user.role === 'superadmin' ? next() : res.status(403).json({ error: 'Hanya Super Admin yang bisa mengganti koneksi Telegram' }));
  const koneksiTarget = (req) => {
    const b = req.body || {};
    const botToken = String(b.botToken || '').trim() || config.botToken || (store.tg && store.tg.token) || '';
    const chatId = String(b.chatId || '').trim();
    if (!chatId) throw Object.assign(new Error('Isi ID channel baru'), { status: 400 });
    if (chatId === String(store.chatId) && botToken === (store.tg && store.tg.token)) throw Object.assign(new Error('Bot dan channel itu sedang dipakai'), { status: 400 });
    return { botToken, chatId, ganti: botToken !== (store.tg && store.tg.token) };
  };
  const cekTelegram = (t) => require('./setup').checkTelegram({ ...t, apiBase: config.apiBase || 'https://api.telegram.org' });
  api.get('/koneksi', superOnly, async (req, res) => {
    const chat = await store.tg.getChat(store.chatId).catch(() => null);
    res.json({
      bot: config.botUsername || '', chatId: String(store.chatId), chat: chat ? chat.title || String(chat.id) : '',
      bisa: typeof config.reconnect === 'function', terkunci: !!config.envLocked, status: koneksi.status, dipindah: store.movedInfo(),
    });
  });
  api.post('/koneksi/cek', superOnly, async (req, res) => {
    const t = koneksiTarget(req);
    const info = await cekTelegram(t);
    res.json({ ...info, gantiBot: t.ganti, berkas: allFiles(store).length });
  });
  api.post('/koneksi', superOnly, async (req, res) => {
    if (typeof config.reconnect !== 'function') return res.status(400).json({ error: 'Koneksi tidak bisa diganti dari aplikasi pada mode ini' });
    if (config.envLocked) return res.status(400).json({ error: 'Token/channel diatur lewat .env (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID). Ubah di file .env lalu jalankan ulang.' });
    if (koneksi.status && koneksi.status.jalan) return res.status(409).json({ error: 'Pemindahan arsip sedang berjalan' });
    const t = koneksiTarget(req);
    const mode = (req.body || {}).mode === 'pakai' ? 'pakai' : 'pindah';
    const info = await cekTelegram(t);
    const ada = !!(info.existing && (info.existing.letters || info.existing.account));
    if (mode === 'pakai' && !ada) return res.status(400).json({ error: 'Channel itu belum berisi arsip. Pilih "Pindahkan arsip ke channel baru".' });
    if (mode === 'pindah' && ada) return res.status(400).json({ error: 'Channel itu sudah berisi arsip lain. Pilih "Pakai arsip yang ada di channel itu", atau gunakan channel kosong.' });
    store._log(req.user.username, mode === 'pakai' ? 'koneksi telegram diganti' : 'pemindahan arsip dimulai', `${info.chat}${t.ganti ? ` (bot @${info.bot})` : ''}`);
    if (mode === 'pakai') {
      koneksi.status = { mode, jalan: false, selesai: true, chat: info.chat, at: new Date().toISOString() };
      res.json({ ok: true, mode, ...info });
      setImmediate(() => config.reconnect({ botToken: t.botToken, chatId: t.chatId, clearCache: true }).catch((e) => console.error(`[koneksi] ${e.message}`)));
      return;
    }
    koneksi.status = { mode, jalan: true, n: 0, total: allFiles(store).length, chat: info.chat, mulai: new Date().toISOString() };
    res.status(202).json({ ok: true, mode, ...info });
    const tg2 = t.ganti ? new TelegramClient({ token: t.botToken, apiBase: config.apiBase || 'https://api.telegram.org' }) : store.tg;
    store.migrateTo(tg2, t.chatId, { judul: info.chat, onProgress: (n, total) => Object.assign(koneksi.status, { n, total }) })
      .then(async (hasil) => {
        Object.assign(koneksi.status, { jalan: false, selesai: true, hasil });
        await config.reconnect({ botToken: t.botToken, chatId: t.chatId, clearCache: false });
      })
      .catch((e) => Object.assign(koneksi.status, { jalan: false, selesai: false, error: e.message }));
  });
  api.get('/koneksi/status', superOnly, (req, res) => res.json({ status: koneksi.status }));

  // Pengaturan instansi
  // Token cadangan hanya untuk Super Admin.
  const settingsFor = (req) => (req.user.role === 'superadmin' ? store.settings : { ...store.settings, driveToken: store.settings.driveToken ? '•••' : '' });
  api.get('/settings', (req, res) => res.json(settingsFor(req)));
  api.put('/settings', allow('kelola'), async (req, res) => {
    const body = { ...(req.body || {}) };
    if (req.user.role !== 'superadmin') {
      if (DRIVE_KEYS.some((k) => body[k] !== undefined && body[k] !== store.settings[k])) return res.status(403).json({ error: 'Pengaturan cadangan hanya bisa diubah Super Admin' });
      for (const k of DRIVE_KEYS) delete body[k];
    }
    delete body.driveToken;
    await store.updateSettings(body, who(req));
    res.json(settingsFor(req));
  });

  // Cadangan Google Drive (Super Admin)
  api.get('/cadangan', allow('awasi'), (req, res) => {
    res.json({ aktif: backup.enabled, belum: backup.pendingCount(), status: backup.status, berjalan: !!backup.running, script: appsScript(store.settings.driveToken || 'AKTIFKAN-DULU-CADANGAN') });
  });
  api.post('/cadangan/tes', allow('awasi'), async (req, res) => {
    if (!store.settings.driveUrl || !store.settings.driveToken) return res.status(400).json({ error: 'Isi URL Web App lalu simpan pengaturan dulu' });
    try { res.json(await backup.call({ action: 'ping' })); } catch (e) { res.status(400).json({ error: `Gagal terhubung ke Google Drive: ${e.message}` }); }
  });
  api.post('/cadangan/sekarang', allow('awasi'), async (req, res) => {
    if (!backup.enabled) return res.status(400).json({ error: 'Cadangan Google Drive belum diaktifkan' });
    const p = backup.run();
    if (req.query.tunggu === '1') return res.json(await p);
    res.json({ mulai: true });
  });

  // Ekspor arsip lengkap (ZIP): semua berkas + data. Admin hanya mendapat ruang yang boleh ia lihat.
  api.get('/arsip.zip', allow('kelola'), async (req, res) => {
    const ruang = scopeOf(req);
    const tahun = /^\d{4}$/.test(req.query.tahun || '') ? req.query.tahun : '';
    const items = allFiles(store, { ruang, tahun });
    store.logActivity(who(req), 'ekspor arsip ZIP', `${items.length} berkas${tahun ? `, tahun ${tahun}` : ''}${ruang ? `, ruang ${ruang}` : ''}`).catch(() => {});
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="arsip-persuratan${tahun ? `-${tahun}` : ''}-${new Date().toISOString().slice(0, 10)}.zip"`);
    const zip = new ZipWriter(res);
    const gagal = [];
    for (const it of items) {
      try {
        const r = await store.tg.fetchFile(it.file.fileId);
        await zip.add(`${it.dir.join('/')}/${it.name}`, Buffer.from(await r.arrayBuffer()), new Date(it.file.addedAt || Date.now()));
      } catch (e) {
        if (res.destroyed) return;
        gagal.push(`${it.dir.join('/')}/${it.name}: ${e.message}`);
      }
    }
    const letters = store.letters.filter((l) => (!ruang || l.ruang === ruang) && (!tahun || String(l.tahun) === tahun));
    const cols = ['no', 'tahun', 'jenis', 'nomor', 'tanggal', 'tanggalDiterima', 'pihak', 'perihal', 'klasifikasi', 'sifat', 'status', 'tenggat', 'keterangan'];
    const q = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return `"${x.replace(/"/g, '""')}"`; };
    const csv = [cols.concat('ruang', 'dicatat_oleh', 'berkas').join(','), ...letters.map((l) => cols.map((c) => q(l[c])).concat(q(l.ruang), q(namaUser(l.createdBy)), q(l.files.map((f) => f.name).join('; '))).join(','))].join('\r\n');
    await zip.add('Daftar Surat.csv', '\ufeff' + csv);
    const data = req.user.role === 'superadmin' && !ruang && !tahun
      ? store._serialize()
      : { letters, cuti: ruang === 'kerjasama' ? [] : store.cuti.filter((c) => !tahun || (c.mulai || '').startsWith(tahun)) };
    await zip.add('Data/data-persuratan.json', JSON.stringify(data, null, 1));
    await zip.add('BACA SAYA.txt', [
      'Arsip Sistem Persuratan', `Diekspor: ${new Date().toLocaleString('id-ID')} oleh ${req.user.username}`,
      `Jumlah berkas: ${items.length - gagal.length}`, '',
      'Folder Surat Masuk / Surat Keluar / Surat Cuti dikelompokkan per tahun.',
      'Nama berkas: No urut - perihal - nama berkas asli.',
      'Daftar Surat.csv bisa dibuka di Excel. Data/data-persuratan.json berisi seluruh data aplikasi.',
      ...(gagal.length ? ['', 'Berkas yang gagal diunduh dari Telegram:', ...gagal] : []),
    ].join('\r\n'));
    await zip.finish();
  });

  // Log aktivitas (Super Admin)
  api.get('/activity', allow('awasi'), (req, res) => {
    res.json({ items: store.listActivity({ user: req.query.user, q: req.query.q, limit: 500 }) });
  });
  api.get('/activity/export.csv', allow('awasi'), (req, res) => {
    const items = store.listActivity({ user: req.query.user, q: req.query.q, limit: 100000 });
    const esc = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return `"${x.replace(/"/g, '""')}"`; };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="log-aktivitas.csv"');
    res.send('\ufeff' + ['waktu,pengguna,aksi,detail', ...items.map((a) => [a.at, a.by, a.aksi, a.detail].map(esc).join(','))].join('\r\n'));
  });

  api.post('/sync', async (req, res) => {
    await store.refresh({ force: true });
    store._dirty = true;
    await store.flush();
    res.json(store.stats());
  });

  app.use('/api', api);

  // Halaman cetak (buka di jendela baru, lalu Cetak / Simpan sebagai PDF)
  app.get('/cetak/cuti/:id', auth.require, (req, res) => {
    const c = store.getCuti(req.params.id);
    if (!c) return res.status(404).type('text').send('Pengajuan cuti tidak ditemukan');
    if (!canSeeCuti(req.user, c)) return res.status(403).type('text').send('Tidak ada akses');
    res.type('html').send(renderCuti({ cuti: c, settings: store.settings }));
  });
  const lettersOnly = (req, res, next) => (CAN.lihat.includes(req.user.role) ? next() : res.status(403).type('text').send('Tidak ada akses'));
  app.get('/cetak/agenda', auth.require, lettersOnly, (req, res) => {
    const f = filtersOf(req);
    res.type('html').send(renderAgenda({ items: store.list(f).filter((l) => canSeeLetter(req.user, l) && !isKonsep(l)).reverse().map((l) => withNama(l)), filters: f, settings: store.settings, user: req.user }));
  });
  app.get('/cetak/ekspedisi', auth.require, lettersOnly, (req, res) => {
    const f = filtersOf(req);
    const rows = [];
    for (const l of store.list({ ruang: f.ruang, jenis: 'keluar' }).filter((x) => canSeeLetter(req.user, x))) {
      for (const e of l.ekspedisi || []) {
        if (f.dari && e.tanggal < f.dari) continue;
        if (f.sampai && e.tanggal > f.sampai) continue;
        rows.push({ letter: l, e });
      }
    }
    rows.sort((a, b) => a.e.tanggal.localeCompare(b.e.tanggal) || a.e.at.localeCompare(b.e.at));
    res.type('html').send(renderEkspedisi({ rows, filters: f, settings: store.settings, user: req.user }));
  });
  app.get('/cetak/disposisi/:id', auth.require, lettersOnly, (req, res) => {
    const l = store.get(req.params.id);
    if (!l || !canSeeLetter(req.user, l)) return res.status(404).type('text').send('Surat tidak ditemukan');
    res.type('html').send(renderDisposisi({ letter: l, settings: store.settings, users: store.users }));
  });

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Ukuran berkas melebihi ${config.maxFileMb} MB`
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Maksimal 10 berkas sekali unggah' : err.message;
      return res.status(400).json({ error: msg });
    }
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? `Terjadi kesalahan: ${err.message}` : err.message });
  });

  return app;
}

module.exports = { createApp, CAN };
