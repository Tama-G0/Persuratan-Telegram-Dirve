'use strict';
// v1.9: ganti bot / channel penyimpanan dari aplikasi.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore, readRemoteIndex } = require('../src/store');
const { createApp } = require('../src/app');

const silent = { info() {}, warn() {}, error() {} };
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
let tg1, tg2, servers = [];
before(async () => { tg1 = await startFakeTelegram(); tg2 = await startFakeTelegram('B2:TOKEN'); });
after(() => { for (const s of servers) s.close(); tg1.server.close(); tg2.server.close(); });

const mkStore = (tg, dir) => new LetterStore({ telegram: new TelegramClient({ token: tg.token, apiBase: tg.base }), chatId: '-100', dataDir: dir || fs.mkdtempSync(path.join(os.tmpdir(), 'kon-')), syncDelayMs: 30, logger: silent });

test('pindah arsip ke bot & channel baru: berkas diunggah ulang, channel lama ditandai', async () => {
  const store = mkStore(tg1);
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  const user = 'admin';
  const file = (name, isi) => ({ buffer: Buffer.from(isi), originalname: name, mimetype: 'application/pdf', size: isi.length });
  const a = await store.create({ jenis: 'masuk', nomor: 'A/1', tanggal: '2026-12-01', tanggalDiterima: '2026-12-01', pihak: 'Dinas', perihal: 'Satu', sifat: 'biasa' }, [file('a.pdf', '%PDF-a')], user);
  await store.create({ jenis: 'masuk', nomor: 'A/2', tanggal: '2026-12-02', tanggalDiterima: '2026-12-02', pihak: 'Dinas', perihal: 'Dua', sifat: 'biasa' }, [file('b.pdf', '%PDF-b'), file('c.pdf', '%PDF-c')], user);
  await store.flush();
  const progres = [];
  const client2 = new TelegramClient({ token: tg2.token, apiBase: tg2.base });
  const hasil = await store.migrateTo(client2, '-100', { judul: 'Arsip Baru', onProgress: (n, t) => progres.push(`${n}/${t}`) });
  assert.deepStrictEqual({ berkas: hasil.berkas, dipindah: hasil.dipindah, gagal: hasil.gagal.length }, { berkas: 3, dipindah: 3, gagal: 0 });
  assert.strictEqual(progres.at(-1), '3/3');
  // Berkas bisa dibuka dari bot baru.
  const l = store.get(a.id);
  assert.ok(tg2.state.files.has(l.files[0].fileId), 'fileId dari bot baru');
  // Indeks baru tersemat di channel baru tanpa tanda pindah, berisi semua surat & pengguna.
  const baru = await readRemoteIndex(client2, '-100');
  assert.strictEqual(baru.data.letters.length, 2);
  assert.ok(baru.data.users.admin);
  assert.ok(!(baru.data.meta || {}).dipindahKe);
  // Channel lama ditandai; komputer lain yang masih memakainya tidak bisa menyimpan.
  const lain = mkStore(tg1);
  await lain.init();
  assert.match(lain.movedInfo().ke, /Arsip Baru/);
  await assert.rejects(lain.create({ jenis: 'masuk', nomor: 'X', tanggal: '2026-12-03', tanggalDiterima: '2026-12-03', pihak: 'P', perihal: 'Q', sifat: 'biasa' }, [file('x.pdf', '%PDF-x')], user), /sudah dipindahkan/);
  assert.ok(lain.stats(null, () => true).dipindah);
});

test('API koneksi: hanya Super Admin, cek koneksi, mode pakai menghubungkan ulang', async () => {
  const tg3 = await startFakeTelegram();
  after(() => tg3.server.close());
  const store = mkStore(tg3);
  await store.init();
  await store.bootstrapAdmin({ username: 'boss', password: 'rahasia123' }).catch(() => {});
  await store.addUser({ username: 'adm', nama: 'Adm', role: 'admin', password: 'rahasia123' }, null).catch(() => {});
  const calls = [];
  const app = createApp({ store, config: { sessionSecret: 'k'.repeat(32), maxFileMb: 1, botUsername: 'fake_bot', botToken: tg3.token, apiBase: tg3.base, reconnect: async (x) => { calls.push(x); } } });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u) => (await fetch(`${base}/api/login`, json('POST', { username: u, password: 'rahasia123' }))).headers.get('set-cookie').split(';')[0];
  const supers = store.activeUsers().filter((u) => u.role === 'superadmin').map((u) => u.username);
  const sa = await login(supers[0]);
  const adm = await login('adm');
  const call = (p, opts, c) => fetch(`${base}/api${p}`, { ...opts, headers: { ...(opts && opts.headers), cookie: c } });
  assert.strictEqual((await call('/koneksi', {}, adm)).status, 403);
  const k = await (await call('/koneksi', {}, sa)).json();
  assert.strictEqual(k.bot, 'fake_bot');
  assert.ok(!JSON.stringify(k).includes(tg3.token), 'token tidak bocor');
  assert.strictEqual((await call('/koneksi/cek', json('POST', { chatId: '-100' }), sa)).status, 400); // channel yang sama
  const cek = await (await call('/koneksi/cek', json('POST', { chatId: '-1002' }), sa)).json();
  assert.ok(cek.existing, 'channel tiruan sudah berisi arsip');
  let r = await call('/koneksi', json('POST', { chatId: '-1002', mode: 'pindah' }), sa);
  assert.strictEqual(r.status, 400);
  assert.match((await r.json()).error, /sudah berisi arsip/);
  r = await call('/koneksi', json('POST', { chatId: '-1002', mode: 'pakai' }), sa);
  assert.strictEqual(r.status, 200);
  await new Promise((res) => setTimeout(res, 50));
  assert.deepStrictEqual(calls, [{ botToken: tg3.token, chatId: '-1002', clearCache: true }]);
});
