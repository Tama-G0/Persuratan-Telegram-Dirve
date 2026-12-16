'use strict';
const express = require('express');
const multer = require('multer');
const { Readable } = require('stream');
const { createAuth } = require('./auth');
const { serveStatic } = require('./static');

const ALLOWED_EXT = /\.(pdf|jpe?g|png|webp|docx?|xlsx?|pptx?|odt|ods|txt|zip|rar)$/i;

function createApp({ store, config }) {
  const app = express();
  const auth = createAuth({
    verify: (u, p) => (store.checkLogin(u, p) ? store.account.username : null),
    secret: config.sessionSecret,
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxFileMb * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
      // multer membaca nama berkas sebagai latin1; ubah ke UTF-8.
      file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
      if (!ALLOWED_EXT.test(file.originalname)) {
        const e = new Error('Jenis berkas tidak didukung. Gunakan PDF, gambar, dokumen Office, TXT, ZIP, atau RAR.');
        e.status = 400;
        return cb(e);
      }
      cb(null, true);
    },
  });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(serveStatic());

  const api = express.Router();
  api.post('/login', auth.login);
  api.post('/logout', auth.logout);
  api.get('/me', auth.me);
  api.get('/config', (req, res) => res.json({ maxFileMb: config.maxFileMb }));

  api.use(auth.require);

  // Statistik juga dipakai antarmuka untuk mendeteksi perubahan dari perangkat lain.
  api.get('/stats', async (req, res) => {
    await store.refresh().catch(() => {});
    res.json(store.stats());
  });

  api.get('/letters', (req, res) => {
    const { q, jenis, sifat, dari, sampai, klasifikasi } = req.query;
    res.json({ items: store.list({ q, jenis, sifat, dari, sampai, klasifikasi }) });
  });

  api.get('/letters/export.csv', (req, res) => {
    const { q, jenis, sifat, dari, sampai, klasifikasi } = req.query;
    const items = store.list({ q, jenis, sifat, dari, sampai, klasifikasi });
    const cols = ['agenda', 'jenis', 'nomor', 'tanggal', 'tanggalDiterima', 'pihak', 'perihal', 'klasifikasi', 'sifat', 'keterangan'];
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // cegah formula injection di Excel
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = [cols.concat('berkas').join(',')].concat(
      items.map((l) => cols.map((c) => esc(l[c])).concat(esc(l.file && l.file.name)).join(',')));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="daftar-surat.csv"');
    res.send('﻿' + rows.join('\r\n'));
  });

  api.get('/letters/:id', (req, res) => {
    const l = store.get(req.params.id);
    if (!l) return res.status(404).json({ error: 'Surat tidak ditemukan' });
    res.json(l);
  });

  api.post('/letters', upload.single('berkas'), async (req, res) => {
    const letter = await store.create(req.body, req.file, req.user);
    res.status(201).json(letter);
  });

  api.put('/letters/:id', async (req, res) => {
    res.json(await store.update(req.params.id, req.body));
  });

  api.delete('/letters/:id', async (req, res) => {
    const { warning } = await store.remove(req.params.id);
    res.json({ ok: true, warning });
  });

  api.get('/letters/:id/file', async (req, res) => {
    const { letter, res: tgRes } = await store.openFile(req.params.id);
    const name = letter.file.name || 'surat';
    const inline = req.query.inline === '1' && /^(application\/pdf|image\/(png|jpeg|webp))$/.test(letter.file.mime || '');
    res.setHeader('Content-Type', inline ? letter.file.mime : (letter.file.mime || 'application/octet-stream'));
    res.setHeader('Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    const len = tgRes.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    Readable.fromWeb(tgRes.body).pipe(res);
  });

  api.post('/sync', async (req, res) => {
    store._dirty = true;
    await store.flush();
    res.json(store.stats());
  });

  app.use('/api', api);

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Ukuran berkas melebihi ${config.maxFileMb} MB` : err.message;
      return res.status(400).json({ error: msg });
    }
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? `Terjadi kesalahan: ${err.message}` : err.message });
  });

  return app;
}

module.exports = { createApp };
