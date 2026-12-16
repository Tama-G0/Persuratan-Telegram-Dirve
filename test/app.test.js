'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore } = require('../src/store');
const { createApp } = require('../src/app');

let tg, server, base, cookie, store, dataDir;
const silent = { info() {}, warn() {}, error() {} };

const config = { sessionSecret: 'x'.repeat(32), maxFileMb: 1 };

function makeStore(dir, server = tg) {
  const telegram = new TelegramClient({ token: server.token, apiBase: server.base });
  return new LetterStore({ telegram, chatId: '-100', dataDir: dir, syncDelayMs: 50, logger: silent });
}

async function req(p, opts = {}) {
  return fetch(`${base}${p}`, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) } });
}

function letterForm(overrides = {}, file = { name: 'undangan.pdf', type: 'application/pdf', body: '%PDF-1.4 surat' }) {
  const fd = new FormData();
  const fields = { jenis: 'masuk', nomor: '005/UND/2026', tanggal: '2026-12-01', pihak: 'Dinas Pendidikan', perihal: 'Undangan rapat koordinasi', sifat: 'penting', ...overrides };
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append('berkas', new Blob([file.body], { type: file.type }), file.name);
  return fd;
}

before(async () => {
  tg = await startFakeTelegram();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persuratan-'));
  store = makeStore(dataDir);
  await store.init();
  await store.setAccount('admin', 'rahasia123');
  const app = createApp({ store, config });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { server.close(); tg.server.close(); });

test('API menolak akses tanpa login', async () => {
  const r = await req('/api/letters');
  assert.strictEqual(r.status, 401);
});

test('login dengan password salah ditolak, benar diterima', async () => {
  let r = await req('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'salah' }) });
  assert.strictEqual(r.status, 401);
  r = await req('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'rahasia123' }) });
  assert.strictEqual(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
});

let firstId;
test('tambah surat mengunggah berkas ke Telegram dan memberi nomor agenda', async () => {
  const r = await req('/api/letters', { method: 'POST', body: letterForm() });
  assert.strictEqual(r.status, 201, await r.clone().text());
  const l = await r.json();
  firstId = l.id;
  assert.strictEqual(l.agenda, 'SM/0001/2026');
  assert.ok(l.file.fileId);
  const msg = tg.state.messages.get(l.file.messageId);
  assert.match(msg.caption, /Nomor: 005\/UND\/2026/);
  assert.match(msg.caption, /#SURAT_MASUK/);

  const r2 = await req('/api/letters', { method: 'POST', body: letterForm({ jenis: 'keluar', nomor: '010/SK/2026', pihak: 'Kecamatan Sukamaju', perihal: 'Balasan undangan', sifat: 'biasa' }, { name: 'balasan.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: 'doc' }) });
  assert.strictEqual(r2.status, 201);
  assert.strictEqual((await r2.json()).agenda, 'SK/0001/2026');
});

test('validasi: berkas dan field wajib', async () => {
  let r = await req('/api/letters', { method: 'POST', body: letterForm({}, null) });
  assert.strictEqual(r.status, 400);
  r = await req('/api/letters', { method: 'POST', body: letterForm({ nomor: '' }) });
  assert.strictEqual(r.status, 400);
  r = await req('/api/letters', { method: 'POST', body: letterForm({}, { name: 'virus.exe', type: 'application/octet-stream', body: 'x' }) });
  assert.strictEqual(r.status, 400);
  r = await req('/api/letters', { method: 'POST', body: letterForm({}, { name: 'besar.pdf', type: 'application/pdf', body: Buffer.alloc(2 * 1024 * 1024) }) });
  assert.strictEqual(r.status, 400);
  assert.match((await r.json()).error, /1 MB/);
});

test('pencarian dan filter', async () => {
  let items = (await (await req('/api/letters?q=undangan')).json()).items;
  assert.strictEqual(items.length, 2);
  items = (await (await req('/api/letters?q=koordinasi%20dinas')).json()).items;
  assert.strictEqual(items.length, 1);
  items = (await (await req('/api/letters?jenis=keluar')).json()).items;
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].nomor, '010/SK/2026');
  items = (await (await req('/api/letters?dari=2026-12-02')).json()).items;
  assert.strictEqual(items.length, 0);
});

test('unduh berkas dari Telegram', async () => {
  const r = await req(`/api/letters/${firstId}/file`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(await r.text(), '%PDF-1.4 surat');
  assert.match(r.headers.get('content-disposition'), /attachment; filename="undangan.pdf"/);
  const r2 = await req(`/api/letters/${firstId}/file?inline=1`);
  assert.match(r2.headers.get('content-disposition'), /^inline/);
});

test('ubah surat memperbarui caption di Telegram', async () => {
  const r = await req(`/api/letters/${firstId}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ perihal: 'Undangan rapat (revisi)', keterangan: 'Disposisi ke Kasubag' }) });
  assert.strictEqual(r.status, 200);
  const l = await r.json();
  assert.strictEqual(l.perihal, 'Undangan rapat (revisi)');
  assert.match(tg.state.messages.get(l.file.messageId).caption, /revisi/);
});

test('ekspor CSV', async () => {
  const r = await req('/api/letters/export.csv');
  const text = await r.text();
  assert.match(text, /agenda,jenis,nomor/);
  assert.match(text, /SM\/0001\/2026/);
});

test('indeks disinkronkan ke Telegram dan bisa dipulihkan di server baru', async () => {
  await store.flush();
  assert.ok(tg.state.pinned, 'indeks harus disematkan');
  const pinnedMsg = tg.state.messages.get(tg.state.pinned);
  assert.strictEqual(pinnedMsg.document.file_name, 'persuratan-index.json');

  // Server baru tanpa cache lokal -> data dipulihkan dari Telegram.
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persuratan-baru-'));
  const fresh = makeStore(freshDir);
  await fresh.init();
  assert.strictEqual(fresh.letters.length, 2);
  assert.strictEqual(fresh.get(firstId).perihal, 'Undangan rapat (revisi)');
  assert.strictEqual(fresh.counters['masuk-2026'], 1);
  assert.ok(fresh.checkLogin('admin', 'rahasia123'), 'akun ikut dipulihkan dari Telegram');
  assert.ok(!fresh.checkLogin('admin', 'salah'));

  // Sinkron berikutnya mengganti pesan indeks lama (tidak menumpuk).
  const oldIndex = tg.state.pinned;
  await req('/api/letters', { method: 'POST', body: letterForm({ nomor: '006/2026' }) });
  await store.flush();
  assert.notStrictEqual(tg.state.pinned, oldIndex);
  assert.ok(!tg.state.messages.has(oldIndex), 'indeks lama dihapus');
});

test('hapus surat menghapus pesan di Telegram', async () => {
  const l = store.get(firstId);
  const r = await req(`/api/letters/${firstId}`, { method: 'DELETE' });
  assert.strictEqual(r.status, 200);
  assert.ok(!tg.state.messages.has(l.file.messageId));
  assert.strictEqual((await req(`/api/letters/${firstId}`)).status, 404);
});

test('statistik', async () => {
  const s = await (await req('/api/stats')).json();
  assert.strictEqual(s.total, 2);
  assert.strictEqual(s.keluar, 1);
});

test('dua perangkat memakai channel yang sama tetap sinkron', async () => {
  const tg2 = await startFakeTelegram(); // channel terpisah dari tes lain
  after(() => tg2.server.close());
  const a = makeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-a-')), tg2);
  const b = makeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-b-')), tg2);
  await a.init(); await b.init();
  const file = (n) => ({ buffer: Buffer.from(n), originalname: `${n}.pdf`, mimetype: 'application/pdf', size: 1 });
  const meta = (nomor) => ({ jenis: 'keluar', nomor, tanggal: '2026-12-10', pihak: 'Y', perihal: 'Sinkron' });

  // A dan B menambah surat hampir bersamaan, sebelum saling melihat.
  const la = await a.create(meta('A-1'), file('a'));
  const lb = await b.create(meta('B-1'), file('b'));
  await a.flush(); await b.flush();
  await a.refresh({ force: true }); await a.flush();
  await b.refresh({ force: true });

  for (const s of [a, b]) {
    assert.ok(s.get(la.id) && s.get(lb.id), 'kedua surat ada di kedua perangkat');
  }

  // B mengubah, A melihat perubahannya.
  await b.update(la.id, { perihal: 'Diubah di B' });
  await b.flush();
  await a.refresh({ force: true });
  assert.strictEqual(a.get(la.id).perihal, 'Diubah di B');

  // A menghapus, B tidak memunculkannya lagi.
  await a.remove(lb.id);
  await a.flush();
  await b.refresh({ force: true });
  assert.strictEqual(b.get(lb.id), null);
  await b.update(la.id, { keterangan: 'x' }); await b.flush();
  await a.refresh({ force: true });
  assert.strictEqual(a.get(lb.id), null, 'surat terhapus tidak hidup lagi');
});
