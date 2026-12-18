'use strict';
// Fitur kecil v2.2: nomor ganda, masa berlaku MOU/PKS, laporan kerjasama, grafik, password sementara.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore, localDate, addDays } = require('../src/store');
const { createApp } = require('../src/app');
const { formatBerlaku } = require('../src/reminders');

let tg, server, base, store;
const cookies = {};
const silent = { info() {}, warn() {}, error() {} };
const req = (p, opts = {}, as = 'admin') => fetch(`${base}${p}`, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(cookies[as] ? { cookie: cookies[as] } : {}) } });
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
function form(o = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ jenis: 'masuk', nomor: 'N/1', tanggal: localDate(), tanggalDiterima: localDate(), pihak: 'Dinas', perihal: 'Surat', sifat: 'biasa', ...o })) fd.append(k, v);
  fd.append('berkas', new Blob(['%PDF'], { type: 'application/pdf' }), 's.pdf');
  return fd;
}
const add = async (as, o) => { const r = await req('/api/letters', { method: 'POST', body: form(o) }, as); assert.strictEqual(r.status, 201, await r.clone().text()); return r.json(); };
const login = async (u, p = 'rahasia123') => {
  const r = await req('/api/login', json('POST', { username: u, password: p }), null);
  assert.strictEqual(r.status, 200);
  cookies[u] = r.headers.get('set-cookie').split(';')[0];
  return (await r.json()).user;
};

before(async () => {
  tg = await startFakeTelegram();
  store = new LetterStore({ telegram: new TelegramClient({ token: tg.token, apiBase: tg.base }), chatId: '-100', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitur-')), syncDelayMs: 50, logger: silent });
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  for (const [u, role] of [['umum', 'admin_umum'], ['kerja', 'admin_kerjasama']]) await store.addUser({ username: u, nama: `Nama ${u}`, role, password: 'rahasia123' });
  const app = createApp({ store, config: { sessionSecret: 'z'.repeat(32), maxFileMb: 1 } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['admin', 'umum', 'kerja']) await login(u);
});
after(() => { server.close(); tg.server.close(); });

test('peringatan nomor surat ganda (per jenis & ruang, abaikan spasi/huruf besar)', async () => {
  const s = await add('umum', { nomor: '005/UND/XII/2026', perihal: 'Undangan rapat' });
  const cek = async (q, as = 'umum') => (await req(`/api/letters/cek-nomor?${new URLSearchParams(q)}`, {}, as)).json();
  let r = await cek({ nomor: '005/und/XII/2026 ', jenis: 'masuk' });
  assert.strictEqual(r.jumlah, 1);
  assert.strictEqual(r.surat[0].perihal, 'Undangan rapat');
  assert.strictEqual((await cek({ nomor: '005/UND/XII/2026', jenis: 'keluar' })).jumlah, 0);
  assert.strictEqual((await cek({ nomor: '005/UND/XII/2026', jenis: 'masuk', kecuali: s.id })).jumlah, 0);
  // Ruang kerjasama terpisah dari ruang umum.
  assert.strictEqual((await cek({ nomor: '005/UND/XII/2026', jenis: 'masuk' }, 'kerja')).jumlah, 0);
  assert.strictEqual((await cek({ nomor: '', jenis: 'masuk' })).jumlah, 0);
});

test('masa berlaku MOU/PKS: filter, statistik, tidak dihitung tenggat', async () => {
  const t = localDate();
  await add('kerja', { nomor: 'MOU/1', kategori: 'mou', pihak: 'Univ A', perihal: 'Kerjasama riset', tenggat: addDays(t, 200) });
  await add('kerja', { nomor: 'MOU/2', kategori: 'mou', pihak: 'Univ B', perihal: 'Kerjasama magang', tenggat: addDays(t, 20) });
  await add('kerja', { nomor: 'PKS/3', kategori: 'pks', pihak: 'PT C', perihal: 'PKS lama', tenggat: addDays(t, -5) });
  const nomor = async (q) => (await (await req(`/api/letters?${q}`, {}, 'kerja')).json()).items.map((l) => l.nomor).sort();
  assert.deepStrictEqual(await nomor('berlaku=aktif'), ['MOU/1']);
  assert.deepStrictEqual(await nomor('berlaku=segera'), ['MOU/2']);
  assert.deepStrictEqual(await nomor('berlaku=habis'), ['PKS/3']);
  const s = await (await req('/api/stats', {}, 'kerja')).json();
  assert.strictEqual(s.segeraHabis, 1);
  assert.strictEqual(s.sudahHabis, 1);
  assert.strictEqual(s.tenggatDekat, 0);
  assert.strictEqual(s.perBulan.length, 12);
  assert.strictEqual(s.perBulan[11].bulan, t.slice(0, 7));
  assert.strictEqual(s.perBulan[11].masuk, 3);
});

test('pengingat masa berlaku: tahap 30 lalu 7 hari, sekali per tahap', async () => {
  const t = localDate();
  let items = await store.claimBerlaku(t);
  assert.deepStrictEqual(items.map((x) => [x.letter.nomor, x.tahap]), [['MOU/2', 30]]);
  assert.match(formatBerlaku(items), /Univ B/);
  assert.strictEqual(await store.claimBerlaku(t), null); // sudah hari ini
  assert.deepStrictEqual(await store.claimBerlaku(addDays(t, 1)), []); // tahap 30 sudah
  items = await store.claimBerlaku(addDays(t, 14)); // sisa 6 hari
  assert.deepStrictEqual(items.map((x) => [x.letter.nomor, x.tahap, x.sisa]), [['MOU/2', 7, 6]]);
  assert.deepStrictEqual(await store.claimBerlaku(addDays(t, 15)), []);
});

test('CSV dan laporan cetak kerjasama memuat jenis, mitra, masa berlaku', async () => {
  const csv = await (await req('/api/letters/export.csv', {}, 'kerja')).text();
  const head = csv.replace(/^\ufeff/, '').split('\r\n')[0];
  assert.match(head, /jenis_kerjasama/);
  assert.match(head, /mitra/);
  assert.match(head, /masa_berlaku/);
  assert.match(csv, /"MOU","MOU\/2"/);
  assert.match(csv, /Segera habis/);
  const html = await (await req('/cetak/agenda?kategori=mou', {}, 'kerja')).text();
  assert.match(html, /Laporan Kerjasama MOU/);
  assert.match(html, /Univ A/);
  assert.doesNotMatch(html, /PT C/);
  // Ruang umum tetap memakai buku agenda biasa.
  assert.match(await (await req('/cetak/agenda', {}, 'umum')).text(), /Buku Agenda/);
});

test('password sementara dari admin wajib diganti sebelum memakai aplikasi', async () => {
  let r = await req('/api/users', json('POST', { username: 'baru', nama: 'Pegawai Baru', role: 'staf', password: 'sementara1' }));
  assert.strictEqual(r.status, 201);
  let u = await login('baru', 'sementara1');
  assert.strictEqual(u.gantiPassword, true);
  assert.strictEqual((await req('/api/letters', {}, 'baru')).status, 403);
  assert.strictEqual((await req('/api/me', {}, 'baru')).status, 200);
  r = await req('/api/me/password', json('PUT', { lama: 'sementara1', baru: 'pribadi123' }), 'baru');
  assert.strictEqual(r.status, 200);
  cookies.baru = r.headers.get('set-cookie').split(';')[0];
  assert.strictEqual((await req('/api/letters', {}, 'baru')).status, 200);
  assert.strictEqual((await (await req('/api/me', {}, 'baru')).json()).user.gantiPassword, undefined);
  // Reset oleh admin: sementara lagi.
  r = await req('/api/users/baru', json('PUT', { password: 'reset1234' }));
  assert.strictEqual(r.status, 200);
  u = await login('baru', 'reset1234');
  assert.strictEqual(u.gantiPassword, true);
  // Mengganti password sendiri (bukan sementara) tidak memberi tanda.
  r = await req('/api/me/password', json('PUT', { lama: 'rahasia123', baru: 'rahasia456' }), 'umum');
  assert.strictEqual(r.status, 200);
  cookies.umum = r.headers.get('set-cookie').split(';')[0];
  assert.strictEqual(store.getUser('umum').gantiPassword, undefined);
});

test('tempat sampah: nomor terpakai diberi nomor baru saat dipulihkan; kedaluwarsa dihapus otomatis', async () => {
  const a = await add('umum', { nomor: 'TS/1', perihal: 'Akan dihapus' });
  const lain = await add('admin', { nomor: 'TS/0', perihal: 'Dicatat admin' });
  assert.strictEqual((await req(`/api/letters/${lain.id}`, { method: 'DELETE' }, 'umum')).status, 403); // bukan catatannya
  assert.strictEqual((await req(`/api/letters/${a.id}`, { method: 'DELETE' }, 'umum')).status, 200); // catatannya sendiri
  assert.ok((await (await req('/api/sampah', {}, 'umum')).json()).items.some((x) => x.id === a.id));
  const b = await add('umum', { nomor: 'TS/2', perihal: 'Mengisi nomor kosong' });
  assert.strictEqual(b.no, a.no);
  // Sinkron antarperangkat: surat di sampah tetap di sampah setelah digabung.
  store._merge(store._serialize());
  assert.ok(store.getSampah(a.id));
  const r = await req(`/api/sampah/${a.id}/pulihkan`, { method: 'POST' });
  const back = await r.json();
  assert.notStrictEqual(back.no, b.no);
  assert.ok(back.history.some((h) => h.aksi === 'nomor urut baru saat dipulihkan'));
  // Hanya Super Admin yang bisa hapus permanen.
  await req(`/api/letters/${a.id}`, { method: 'DELETE' });
  store.getSampah(a.id).dihapus.at = '2020-01-01T00:00:00.000Z';
  assert.strictEqual(await store.purgeExpired(30), 1);
  assert.strictEqual(store.getSampah(a.id), null);
});

test('lonceng notifikasi dan tanda dibaca pada disposisi', async () => {
  const s = await add('admin', { nomor: 'NT/1', perihal: 'Untuk ditindaklanjuti' });
  let r = await req(`/api/letters/${s.id}/disposisi`, json('POST', { kepadaUser: 'umum', instruksi: 'Mohon ditindaklanjuti' }));
  assert.strictEqual(r.status, 201, await r.clone().text());
  let n = await (await req('/api/notifikasi', {}, 'umum')).json();
  assert.ok(n.items.some((x) => x.jenis === 'disposisi' && x.letterId === s.id));
  r = await req(`/api/letters/${s.id}/dibaca`, { method: 'POST' }, 'umum');
  const l = await r.json();
  assert.strictEqual(l.disposisi[0].dibacaOleh[0].nama, 'Nama umum');
  n = await (await req('/api/notifikasi', {}, 'umum')).json();
  assert.ok(!n.items.some((x) => x.letterId === s.id));
  // Pemberi disposisi melihat siapa yang sudah membaca.
  const lihat = await (await req(`/api/letters/${s.id}`)).json();
  assert.strictEqual(lihat.disposisi[0].dibacaOleh.length, 1);
});
