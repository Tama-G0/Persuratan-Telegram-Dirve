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
const { hariKerja } = require('../src/cuti');

let tg, server, base, store;
const cookies = {};
const silent = { info() {}, warn() {}, error() {} };

const req = (p, opts = {}, as = 'admin') => fetch(`${base}${p}`, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(cookies[as] ? { cookie: cookies[as] } : {}) } });
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function login(u, p) {
  const r = await req('/api/login', json('POST', { username: u, password: p }), null);
  assert.strictEqual(r.status, 200);
  cookies[u] = r.headers.get('set-cookie').split(';')[0];
}
const pengajuan = (o = {}) => ({
  nama: 'Pegawai Contoh', nip: '199001012020121001', jabatan: 'Staf TI', masaKerja: '1 Tahun', unitKerja: 'Unit Contoh',
  jenis: 'tahunan', alasan: 'Acara keluarga', lama: 1, satuan: 'hari', mulai: '2026-06-05', selesai: '2026-06-05',
  alamat: 'Jl. Contoh No. 1', telepon: '0812000000', ...o,
});

before(async () => {
  tg = await startFakeTelegram();
  const telegram = new TelegramClient({ token: tg.token, apiBase: tg.base });
  store = new LetterStore({ telegram, chatId: '-100', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cuti-')), syncDelayMs: 50, logger: silent });
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  await store.addUser({ username: 'pegawai1', nama: 'Pegawai Satu', role: 'pegawai', password: 'pegawai1' });
  await store.addUser({ username: 'pegawai2', role: 'pegawai', password: 'pegawai2' });
  await store.addUser({ username: 'kepala', role: 'pimpinan', password: 'kepala1' });
  await store.addUser({ username: 'petugas', role: 'staf', password: 'staf123', kepegawaian: true });
  await store.addUser({ username: 'stafbiasa', role: 'staf', password: 'staf123' });
  await store.addUser({ username: 'kepala2', role: 'pimpinan', password: 'kepala2' });
  await store.updateSettings({ cutiKota: 'Kota Contoh', cutiKepada: 'Direktur Contoh', atasanNama: 'Atasan Contoh', atasanNip: '111', pejabatNama: 'Direktur X', pejabatNip: '222', jatahCutiTahunan: 12 });
  const app = createApp({ store, config: { sessionSecret: 'y'.repeat(32), maxFileMb: 1 } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [u, p] of [['admin', 'rahasia123'], ['pegawai1', 'pegawai1'], ['pegawai2', 'pegawai2'], ['kepala', 'kepala1'], ['petugas', 'staf123'], ['stafbiasa', 'staf123'], ['kepala2', 'kepala2']]) await login(u, p);
});
after(() => { server.close(); tg.server.close(); });

test('hari kerja tidak menghitung Sabtu/Minggu', () => {
  assert.strictEqual(hariKerja('2026-06-05', '2026-06-08'), 2); // Jumat–Senin
  assert.strictEqual(hariKerja('2026-06-08', '2026-06-12'), 5);
  assert.strictEqual(hariKerja('2026-06-08', '2026-06-01'), 0);
});

let cutiId;
test('pegawai mengajukan cuti, tidak bisa melihat surat', async () => {
  assert.strictEqual((await req('/api/letters', {}, 'pegawai1')).status, 403);
  assert.strictEqual((await req('/api/stats', {}, 'pegawai1')).status, 403);
  assert.strictEqual((await req('/cetak/agenda', {}, 'pegawai1')).status, 403);

  const fd = new FormData();
  for (const [k, v] of Object.entries(pengajuan())) fd.append(k, v);
  fd.append('berkas', new Blob(['surat dokter'], { type: 'application/pdf' }), 'surat-dokter.pdf');
  let r = await req('/api/cuti', { method: 'POST', body: fd }, 'pegawai1');
  assert.strictEqual(r.status, 201, await r.clone().text());
  const c = await r.json();
  cutiId = c.id;
  assert.strictEqual(c.nomor, 'CT/0001/2026');
  assert.strictEqual(c.status, 'menunggu atasan');
  assert.strictEqual(c.pemohon, 'pegawai1');
  assert.strictEqual(c.files.length, 1);
  assert.match(tg.state.messages.get(c.files[0].messageId).caption, /#CUTI/);
  assert.deepStrictEqual(c.catatan.map((x) => x.sisa), ['12', '12', '12']);
  // Profil tersimpan untuk isian berikutnya.
  r = await req('/api/me', {}, 'pegawai1');
  assert.strictEqual((await r.json()).user.profil.nip, '199001012020121001');

  // Validasi
  r = await req('/api/cuti', json('POST', pengajuan({ selesai: '2026-06-01' })), 'pegawai1');
  assert.strictEqual(r.status, 400);
  r = await req('/api/cuti', json('POST', pengajuan({ jenis: 'liburan' })), 'pegawai1');
  assert.strictEqual(r.status, 400);
});

test('pegawai lain tidak bisa melihat pengajuan orang lain', async () => {
  assert.strictEqual((await req(`/api/cuti/${cutiId}`, {}, 'pegawai2')).status, 403);
  const r = await req('/api/cuti', {}, 'pegawai2');
  assert.strictEqual((await r.json()).items.length, 0);
  assert.strictEqual((await req(`/cetak/cuti/${cutiId}`, {}, 'pegawai2')).status, 403);
  // Petugas melihat semua.
  assert.strictEqual((await (await req('/api/cuti', {}, 'petugas')).json()).items.length, 1);
  // Staf yang bukan petugas kepegawaian tidak melihat cuti orang lain.
  assert.strictEqual((await (await req('/api/cuti', {}, 'stafbiasa')).json()).items.length, 0);
  assert.strictEqual((await req(`/api/cuti/${cutiId}`, {}, 'stafbiasa')).status, 403);
});

test('alur keputusan: atasan lalu pejabat', async () => {
  // Pegawai tidak boleh memutuskan; pejabat harus menunggu atasan.
  assert.strictEqual((await req(`/api/cuti/${cutiId}/keputusan/atasan`, json('POST', { keputusan: 'disetujui' }), 'pegawai1')).status, 403);
  assert.strictEqual((await req(`/api/cuti/${cutiId}/keputusan/pejabat`, json('POST', { keputusan: 'disetujui' }), 'kepala')).status, 400);
  assert.strictEqual((await req(`/api/cuti/${cutiId}/keputusan/atasan`, json('POST', { keputusan: 'ditangguhkan' }), 'kepala')).status, 400, 'alasan wajib');

  let r = await req(`/api/cuti/${cutiId}/keputusan/atasan`, json('POST', { keputusan: 'disetujui' }), 'kepala');
  let c = await r.json();
  assert.strictEqual(c.status, 'menunggu pejabat');
  assert.strictEqual(c.atasan.nama, 'Atasan Contoh', 'nama atasan dari pengaturan');

  // Setelah diproses, pegawai tidak bisa mengubah/membatalkan.
  assert.strictEqual((await req(`/api/cuti/${cutiId}`, json('PUT', { alasan: 'x' }), 'pegawai1')).status, 403);
  assert.strictEqual((await req(`/api/cuti/${cutiId}`, { method: 'DELETE' }, 'pegawai1')).status, 403);

  r = await req(`/api/cuti/${cutiId}/keputusan/pejabat`, json('POST', { keputusan: 'disetujui' }), 'admin');
  c = await r.json();
  assert.strictEqual(c.status, 'disetujui');
  assert.strictEqual(c.pejabat.nama, 'Direktur X');
});

test('catatan cuti oleh petugas & sisa cuti otomatis', async () => {
  assert.strictEqual(store.cutiTerpakai('199001012020121001', 2026), 1);
  let r = await req('/api/cuti/saran-catatan?nip=199001012020121001&tahun=2026', {}, 'petugas');
  assert.deepStrictEqual((await r.json()).items.map((x) => x.sisa), ['12', '12', '11']);
  assert.strictEqual((await req('/api/cuti/saran-catatan?nip=1&tahun=2026', {}, 'pegawai1')).status, 403);
  r = await req(`/api/cuti/${cutiId}`, json('PUT', { catatan: [{ tahun: '2025', sisa: '-', keterangan: '' }, { tahun: '2026', sisa: '10', keterangan: '' }] }), 'petugas');
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).catatan[1].sisa, '10');
});

test('cetak formulir cuti', async () => {
  const r = await req(`/cetak/cuti/${cutiId}`, {}, 'pegawai1');
  assert.strictEqual(r.status, 200);
  const html = await r.text();
  assert.match(html, /FORMULIR PERMINTAAN DAN PEMBERIAN CUTI/);
  assert.match(html, /Pegawai Contoh/);
  assert.match(html, /Yth\. Direktur Contoh/);
  assert.match(html, /Kota Contoh, 5 Juni 2026/);
  assert.match(html, /Direktur X/);
});

test('pembatalan oleh pemohon selama menunggu; data cuti tersinkron ke Telegram', async () => {
  let r = await req('/api/cuti', json('POST', pengajuan({ jenis: 'sakit', alasan: 'Demam', mulai: '2026-07-01', selesai: '2026-07-02', lama: 2 })), 'pegawai1');
  const c = await r.json();
  assert.strictEqual(c.nomor, 'CT/0002/2026');
  r = await req(`/api/cuti/${c.id}`, json('PUT', { alasan: 'Demam tinggi' }), 'pegawai1');
  assert.strictEqual((await r.json()).alasan, 'Demam tinggi');
  assert.strictEqual((await req(`/api/cuti/${c.id}`, { method: 'DELETE' }, 'pegawai1')).status, 200);

  await store.flush();
  const fresh = new LetterStore({ telegram: store.tg, chatId: '-100', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cuti2-')), logger: silent });
  await fresh.init();
  assert.strictEqual(fresh.cuti.length, 1);
  assert.strictEqual(fresh.getCuti(cutiId).status, 'disetujui');
  assert.ok(fresh.activity.some((a) => a.aksi === 'cuti diputuskan'));
});

test('atasan langsung dipilih: hanya atasan itu yang bisa memberi pertimbangan', async () => {
  const atasan = (await (await req('/api/cuti/atasan', {}, 'pegawai1')).json()).items.map((u) => u.username);
  assert.ok(atasan.includes('kepala') && atasan.includes('kepala2') && !atasan.includes('petugas'));
  assert.strictEqual((await req('/api/cuti', json('POST', pengajuan({ atasanUser: 'petugas', mulai: '2026-08-03', selesai: '2026-08-03' })), 'pegawai1')).status, 400);
  const c = await (await req('/api/cuti', json('POST', pengajuan({ atasanUser: 'kepala2', mulai: '2026-08-03', selesai: '2026-08-03' })), 'pegawai1')).json();
  assert.strictEqual(c.atasanUser, 'kepala2');
  // Pimpinan lain tidak bisa memberi pertimbangan atasan.
  assert.strictEqual((await req(`/api/cuti/${c.id}/keputusan/atasan`, json('POST', { keputusan: 'disetujui' }), 'kepala')).status, 403);
  const mine = (await (await req('/api/cuti', {}, 'kepala2')).json()).items.find((x) => x.id === c.id);
  assert.ok(mine && mine.bisa.atasan);
  const r = await req(`/api/cuti/${c.id}/keputusan/atasan`, json('POST', { keputusan: 'disetujui' }), 'kepala2');
  assert.strictEqual((await r.json()).status, 'menunggu pejabat');
  // Pejabat berwenang ditetapkan di pengaturan.
  await store.updateSettings({ pejabatUser: 'kepala' });
  assert.strictEqual((await req(`/api/cuti/${c.id}/keputusan/pejabat`, json('POST', { keputusan: 'disetujui' }), 'kepala2')).status, 403);
  assert.strictEqual((await (await req(`/api/cuti/${c.id}/keputusan/pejabat`, json('POST', { keputusan: 'disetujui' }), 'kepala')).json()).status, 'disetujui');
  await store.updateSettings({ pejabatUser: '' });
});

test('nomor cuti mengisi nomor kosong; petugas kepegawaian bisa menghapus', async () => {
  const buat = async (mulai) => (await (await req('/api/cuti', json('POST', pengajuan({ mulai, selesai: mulai })), 'pegawai2')).json());
  const a = await buat('2026-09-01');
  const b = await buat('2026-09-02');
  const nomorB = b.nomor;
  assert.strictEqual((await req(`/api/cuti/${b.id}`, { method: 'DELETE' }, 'stafbiasa')).status >= 400, true);
  assert.strictEqual((await req(`/api/cuti/${b.id}`, { method: 'DELETE' }, 'petugas')).status, 200);
  const c = await buat('2026-09-03');
  assert.strictEqual(c.nomor, nomorB, 'nomor yang kosong dipakai lagi');
  assert.notStrictEqual(a.nomor, c.nomor);
});
