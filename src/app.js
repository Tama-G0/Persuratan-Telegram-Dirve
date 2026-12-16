'use strict';
const express = require('express');
const multer = require('multer');
const { Readable } = require('stream');
const { createAuth } = require('./auth');
const { serveStatic } = require('./static');
const { renderAgenda, renderDisposisi, renderCuti } = require('./print');
const { hariKerja } = require('./cuti');
const { ruangAkses, RUANG } = require('./store');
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
  cutiPetugas: ['superadmin', 'admin', 'admin_umum', 'admin_prodi', 'staf'], // kepegawaian: lihat semua, isi catatan cuti
  cutiPutus: ['superadmin', 'admin', 'pimpinan'], // pertimbangan atasan & keputusan pejabat
};
const { DriveBackup, appsScript, allFiles } = require('./backup');
const { ZipWriter } = require('./zip');
const DRIVE_KEYS = ['driveAktif', 'driveUrl', 'driveTokenBaru'];
const LOGO_BAWAAN = path.join(__dirname, '..', 'public', 'logo.png');

function createApp({ store, config, backupFetch }) {
  const app = express();
  // Cadangan Google Drive: berkas yang baru diunggah dari perangkat ini langsung ikut dicadangkan.
  const backup = new DriveBackup({ store, ...(backupFetch ? { fetchImpl: backupFetch } : {}) });
  store.onUploaded = (rec, buf) => backup.remember(rec, buf);
  app.locals.backup = backup;
  const auth = createAuth({
    verify: (u, p) => {
      const user = store.checkLogin(u, p);
      if (!user) return null;
      store.logActivity(user.username, 'login').catch(() => {});
      return user.username;
    },
    lookup: (u) => store.getUser(u),
    describe: (u) => store.publicUser(u),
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
  const canSeeLetter = (user, l) => { const r = ruangAkses(user.role); return !r || l.ruang === r; };
  // Nama pencatat surat (mis. "Admin Prodi TI") untuk ditampilkan di daftar.
  const namaUser = (u) => { const x = u && store.users[String(u).toLowerCase()]; return (x && x.nama) || u || ''; };
  const withNama = (l) => ({ ...l, pencatat: namaUser(l.createdBy) });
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
  api.get('/config', (req, res) => res.json({ maxFileMb: config.maxFileMb, namaInstansi: store.settings.namaInstansi || '' }));
  // Logo instansi (bisa diganti di Pengaturan); dipakai juga di halaman login.
  api.get('/logo', (req, res) => {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(store.settings.logo || '');
    res.setHeader('Cache-Control', 'no-cache');
    if (m) return res.type(m[1]).send(Buffer.from(m[2], 'base64'));
    if (fsSync.existsSync(LOGO_BAWAAN)) return res.type('png').send(fsSync.readFileSync(LOGO_BAWAAN));
    res.redirect('/logo.png');
  });

  api.use(auth.require);

  api.get('/me', (req, res) => res.json({ user: store.publicUser(req.user) }));
  api.put('/me/password', async (req, res) => {
    const { lama, baru } = req.body || {};
    if (!store.checkLogin(req.user.username, lama || '')) return res.status(400).json({ error: 'Password lama salah' });
    await store.updateUser(req.user.username, { password: baru || '' }, req.user);
    res.json({ ok: true });
  });

  // Pegawai hanya bisa memakai menu cuti.
  api.use(['/letters', '/stats', '/nomor-baru'], allow('lihat'));

  // ---------- cuti ----------
  const canSeeAllCuti = (u) => CAN.cutiPetugas.includes(u.role) || CAN.cutiPutus.includes(u.role);
  const cutiFor = (req) => {
    const c = store.getCuti(req.params.id);
    if (!c) { const e = new Error('Pengajuan cuti tidak ditemukan'); e.status = 404; throw e; }
    if (!canSeeAllCuti(req.user) && String(c.pemohon).toLowerCase() !== req.user.username.toLowerCase()) {
      const e = new Error('Anda tidak punya akses ke pengajuan ini'); e.status = 403; throw e;
    }
    return c;
  };
  api.get('/cuti', allow('cuti'), async (req, res) => {
    await store.refresh().catch(() => {});
    const all = canSeeAllCuti(req.user) && req.query.saya !== '1';
    res.json({ items: store.listCuti({ user: req.user.username, all, q: req.query.q, status: req.query.status, tahun: req.query.tahun }), version: store.updatedAt });
  });
  api.get('/cuti/hari-kerja', allow('cuti'), (req, res) => res.json({ hari: hariKerja(req.query.mulai, req.query.selesai) }));
  api.get('/cuti/saran-catatan', allow('cutiPetugas'), (req, res) => {
    res.json({ items: store.saranCatatan(String(req.query.nip || ''), Number(req.query.tahun) || new Date().getFullYear()) });
  });
  api.get('/cuti/:id', allow('cuti'), (req, res) => res.json(cutiFor(req)));
  api.post('/cuti', allow('cuti'), upload.array('berkas', 5), async (req, res) => {
    res.status(201).json(await store.createCuti(req.body || {}, req.files, who(req)));
  });
  api.put('/cuti/:id', allow('cuti'), async (req, res) => {
    cutiFor(req);
    res.json(await store.updateCuti(req.params.id, req.body || {}, req.user));
  });
  api.post('/cuti/:id/keputusan/:tahap', allow('cutiPutus'), async (req, res) => {
    res.json(await store.decideCuti(req.params.id, req.params.tahap, req.body || {}, req.user));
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
    res.json(store.stats(scopeOf(req)));
  });

  const filtersOf = (req) => {
    const { q: text, jenis, sifat, status, dari, sampai, klasifikasi, tenggat } = req.query;
    return { q: text, jenis, sifat, status, dari, sampai, klasifikasi, tenggat, ruang: scopeOf(req) };
  };

  api.get('/letters', (req, res) => res.json({ items: store.list(filtersOf(req)).map(withNama) }));

  api.get('/letters/export.csv', (req, res) => {
    const items = store.list(filtersOf(req));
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

  api.get('/nomor-baru', allow('tulis'), (req, res) => {
    res.json({ nomor: store.previewNomor({ tanggal: req.query.tanggal, kode: req.query.kode, ruang: ruangAkses(req.user.role) || (req.query.ruang === 'kerjasama' ? 'kerjasama' : 'umum') }) });
  });

  api.get('/letters/:id', (req, res) => res.json(withNama(letterFor(req))));

  api.post('/letters', allow('tulis'), upload.array('berkas', 10), async (req, res) => {
    const body = req.body || {};
    const ruang = ruangAkses(req.user.role) || (body.ruang === 'kerjasama' ? 'kerjasama' : 'umum');
    res.status(201).json(await store.create(body, req.files, who(req), { ruang }));
  });

  api.put('/letters/:id', async (req, res) => {
    letterFor(req);
    const { ruang, ...body } = req.body || {};
    // Pimpinan hanya boleh mengubah status surat.
    if (!CAN.tulis.includes(req.user.role)) {
      if (Object.keys(body).some((k) => k !== 'status')) return res.status(403).json({ error: 'Anda hanya bisa mengubah status surat' });
    }
    // Hanya Super Admin yang bisa memindahkan surat antar-ruang.
    const opts = req.user.role === 'superadmin' && RUANG.includes(ruang) ? { ruang } : {};
    res.json(await store.update(req.params.id, body, who(req), opts));
  });

  api.delete('/letters/:id', allow('tulis'), async (req, res) => {
    letterFor(req);
    const { warning } = await store.remove(req.params.id, who(req));
    res.json({ ok: true, warning });
  });

  // Lampiran
  api.post('/letters/:id/files', allow('tulis'), upload.array('berkas', 10), async (req, res) => {
    letterFor(req);
    res.json(await store.addFiles(req.params.id, req.files, who(req)));
  });
  api.delete('/letters/:id/files/:fid', allow('tulis'), async (req, res) => {
    letterFor(req);
    res.json(await store.removeFile(req.params.id, req.params.fid, who(req)));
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
    res.status(201).json(await store.addDisposisi(req.params.id, req.body || {}, who(req)));
  });
  api.put('/letters/:id/disposisi/:did', allow('disposisi'), async (req, res) => {
    letterFor(req);
    res.json(await store.updateDisposisi(req.params.id, req.params.did, req.body || {}, who(req)));
  });

  // Pengguna
  api.get('/users', allow('kelola'), (req, res) => {
    res.json({ items: store.activeUsers().map((u) => store.publicUser(u)).sort((a, b) => a.username.localeCompare(b.username)) });
  });
  api.post('/users', allow('kelola'), async (req, res) => res.status(201).json(await store.addUser(req.body || {}, req.user)));
  api.put('/users/:username', allow('kelola'), async (req, res) => {
    const { nama, role, password } = req.body || {};
    res.json(await store.updateUser(req.params.username, { nama, role, password }, req.user));
  });
  api.delete('/users/:username', allow('kelola'), async (req, res) => {
    if (req.params.username.toLowerCase() === req.user.username.toLowerCase()) return res.status(400).json({ error: 'Tidak bisa menghapus akun sendiri' });
    await store.removeUser(req.params.username, req.user);
    res.json({ ok: true });
  });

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
    if (!canSeeAllCuti(req.user) && String(c.pemohon).toLowerCase() !== req.user.username.toLowerCase()) return res.status(403).type('text').send('Tidak ada akses');
    res.type('html').send(renderCuti({ cuti: c, settings: store.settings }));
  });
  const lettersOnly = (req, res, next) => (CAN.lihat.includes(req.user.role) ? next() : res.status(403).type('text').send('Tidak ada akses'));
  app.get('/cetak/agenda', auth.require, lettersOnly, (req, res) => {
    const f = filtersOf(req);
    res.type('html').send(renderAgenda({ items: store.list(f).reverse().map(withNama), filters: f, settings: store.settings, user: req.user }));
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
