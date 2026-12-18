'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore } = require('../src/store');
const { createApp } = require('../src/app');

let tg, server, base, store, cookie;
const drive = []; // panggilan ke "Google Apps Script" tiruan
let driveDown = false;
const fakeDrive = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (driveDown) return new Response('<html>error</html>', { status: driveDown === 401 ? 401 : 500 });
  if (body.token !== store.settings.driveToken) return Response.json({ ok: false, error: 'Token cadangan salah' });
  drive.push(body);
  return Response.json({ ok: true, id: `drv${drive.length}`, folder: 'https://drive.google.com/x' });
};
const silent = { info() {}, warn() {}, error() {} };

const req = (p, opts = {}) => fetch(`${base}${p}`, { ...opts, headers: { ...(opts.headers || {}), cookie } });
const jsonReq = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
function letterForm(o = {}, name = 'surat.pdf', body = '%PDF-1.4 isi surat') {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ jenis: 'masuk', nomor: '1/A/2026', tanggal: '2026-12-01', tanggalDiterima: '2026-12-02', pihak: 'Dinas', perihal: 'Undangan rapat', sifat: 'biasa', ...o })) fd.append(k, v);
  fd.append('berkas', new Blob([body], { type: 'application/pdf' }), name);
  return fd;
}

before(async () => {
  tg = await startFakeTelegram();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadangan-'));
  store = new LetterStore({ telegram: new TelegramClient({ token: tg.token, apiBase: tg.base }), chatId: '-100', dataDir: dir, syncDelayMs: 50, logger: silent });
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  const app = createApp({ store, config: { sessionSecret: 'y'.repeat(32), maxFileMb: 1 }, backupFetch: fakeDrive });
  app.locals.backup.log = silent;
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/login`, jsonReq('POST', { username: 'admin', password: 'rahasia123' }));
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); tg.server.close(); });

test('surat sebelum cadangan aktif ikut dicadangkan saat "Cadangkan sekarang"', async () => {
  assert.strictEqual((await req('/api/letters', { method: 'POST', body: letterForm() })).status, 201);
  assert.strictEqual((await req('/api/cadangan/sekarang', { method: 'POST' })).status, 400);
  assert.strictEqual((await req('/api/settings', jsonReq('PUT', { driveUrl: 'https://contoh.com/x' }))).status, 400);
  assert.strictEqual((await req('/api/settings', jsonReq('PUT', { driveUrl: 'https://script.google.com/macros/s/abc/dev' }))).status, 400);
  let r = await req('/api/settings', jsonReq('PUT', { driveAktif: true, driveUrl: 'https://script.google.com/macros/s/abc/exec' }));
  const s = await r.json();
  assert.ok(s.driveToken && s.driveToken.length >= 20);
  r = await (await req('/api/cadangan')).json();
  assert.strictEqual(r.belum, 1);
  assert.match(r.script, new RegExp(`const TOKEN = '${s.driveToken}'`));
  assert.ok((await (await req('/api/cadangan/tes', { method: 'POST' })).json()).ok);
  r = await (await req('/api/cadangan/sekarang?tunggu=1', { method: 'POST' })).json();
  assert.strictEqual(r.ok, true);
  const up = drive.find((d) => d.action === 'upload' && d.name.endsWith('surat.pdf'));
  assert.deepStrictEqual(up.path, ['Surat Masuk', '2026']);
  assert.match(up.name, /^0001 - Undangan rapat - surat\.pdf$/);
  assert.strictEqual(Buffer.from(up.data, 'base64').toString(), '%PDF-1.4 isi surat');
  assert.ok(drive.some((d) => d.name === 'data-persuratan.json' && d.replace));
  assert.strictEqual((await (await req('/api/cadangan')).json()).belum, 0);
});

test('surat baru langsung dicadangkan otomatis', async () => {
  const n = drive.length;
  const r = await req('/api/letters', { method: 'POST', body: letterForm({ jenis: 'keluar', nomor: '2/B/2026', perihal: 'Balasan' }, 'balasan.pdf', 'isi balasan') });
  const l = await r.json();
  for (let i = 0; i < 60 && !store.get(l.id).files[0].driveId; i++) await new Promise((x) => setTimeout(x, 100));
  assert.ok(store.get(l.id).files[0].driveId);
  const up = drive.slice(n).find((d) => d.name.endsWith('balasan.pdf'));
  assert.deepStrictEqual(up.path, ['Surat Keluar', '2026']);
});

test('Drive gagal: status dicatat, berkas tetap menunggu dicadangkan', async () => {
  driveDown = 401;
  const t = await req('/api/cadangan/tes', { method: 'POST' });
  assert.match((await t.json()).error, /Who has access: Anyone/);
  driveDown = true;
  await req('/api/letters', { method: 'POST', body: letterForm({ nomor: '3/C/2026', perihal: 'Lain' }, 'lain.pdf') });
  const r = await (await req('/api/cadangan/sekarang?tunggu=1', { method: 'POST' })).json();
  assert.strictEqual(r.ok, false);
  assert.strictEqual((await (await req('/api/cadangan')).json()).belum, 1);
  driveDown = false;
  assert.strictEqual((await (await req('/api/cadangan/sekarang?tunggu=1', { method: 'POST' })).json()).ok, true);
  assert.strictEqual((await (await req('/api/cadangan')).json()).belum, 0);
});

test('admin biasa tidak bisa mengubah atau melihat token cadangan', async () => {
  await req('/api/users', jsonReq('POST', { username: 'adm2', role: 'admin', password: 'rahasia123' }));
  const r = await fetch(`${base}/api/login`, jsonReq('POST', { username: 'adm2', password: 'rahasia123' }));
  const c2 = r.headers.get('set-cookie').split(';')[0];
  delete store.getUser('adm2').gantiPassword; // password sementara diuji di fitur.test.js
  const s = await (await fetch(`${base}/api/settings`, { headers: { cookie: c2 } })).json();
  assert.strictEqual(s.driveToken, '•••');
  const put = await fetch(`${base}/api/settings`, { ...jsonReq('PUT', { driveUrl: 'https://script.google.com/macros/s/lain/exec' }), headers: { cookie: c2, 'content-type': 'application/json' } });
  assert.strictEqual(put.status, 403);
  assert.strictEqual((await fetch(`${base}/api/cadangan`, { headers: { cookie: c2 } })).status, 403);
  assert.strictEqual((await fetch(`${base}/api/settings`, { ...jsonReq('PUT', { namaInstansi: 'X' }), headers: { cookie: c2, 'content-type': 'application/json' } })).status, 200);
});

test('ekspor arsip ZIP berisi semua berkas, daftar CSV, dan data', async () => {
  const r = await req('/api/arsip.zip');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'application/zip');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  const zipPath = path.join(dir, 'a.zip');
  fs.writeFileSync(zipPath, Buffer.from(await r.arrayBuffer()));
  const py = `import zipfile,sys,json
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(json.dumps(sorted(z.namelist())))
print(z.read('Surat Masuk/2026/0001 - Undangan rapat - surat.pdf').decode())`;
  const out = execFileSync('python3', ['-c', py, zipPath]).toString().trim().split('\n');
  const names = JSON.parse(out[0]);
  assert.ok(names.includes('Surat Keluar/2026/0001 - Balasan - balasan.pdf'), names.join(', '));
  assert.ok(names.includes('Daftar Surat.csv') && names.includes('Data/data-persuratan.json') && names.includes('BACA SAYA.txt'));
  assert.strictEqual(out[1], '%PDF-1.4 isi surat');
  const r2 = await req('/api/arsip.zip?tahun=2030');
  fs.writeFileSync(zipPath, Buffer.from(await r2.arrayBuffer()));
  const names2 = JSON.parse(execFileSync('python3', ['-c', py.split('\n').slice(0, 3).join('\n'), zipPath]).toString());
  assert.ok(!names2.some((n) => n.startsWith('Surat Masuk/')));
});
