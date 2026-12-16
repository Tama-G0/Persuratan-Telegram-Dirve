'use strict';
// v1.8: konsep surat keluar, pembatalan, buku ekspedisi, notifikasi Telegram pribadi,
// sesi lama tidak berlaku, hari libur cuti, pengingat & caption surat rahasia.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore } = require('../src/store');
const { createApp } = require('../src/app');
const { createBot } = require('../src/bot');
const { hariKerja, liburDalam } = require('../src/cuti');

let tg, server, base, store, bot;
const cookies = {};
const silent = { info() {}, warn() {}, error() {} };
const req = (p, opts = {}, as = 'admin') => fetch(`${base}${p}`, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(cookies[as] ? { cookie: cookies[as] } : {}) } });
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
function form(o = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ jenis: 'keluar', nomor: '', tanggal: '2026-12-01', pihak: 'Dinas', perihal: 'Surat', sifat: 'biasa', ...o })) fd.append(k, v);
  fd.append('berkas', new Blob(['%PDF'], { type: 'application/pdf' }), 's.pdf');
  return fd;
}
const add = async (as, o) => { const r = await req('/api/letters', { method: 'POST', body: form(o) }, as); assert.strictEqual(r.status, 201, await r.clone().text()); return r.json(); };
const login = async (u, pw = 'rahasia123') => {
  const r = await req('/api/login', json('POST', { username: u, password: pw }), null);
  assert.strictEqual(r.status, 200, u);
  return r.headers.get('set-cookie').split(';')[0];
};
const until = async (fn) => { for (let i = 0; i < 50; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); } };

before(async () => {
  tg = await startFakeTelegram();
  const telegram = new TelegramClient({ token: tg.token, apiBase: tg.base });
  store = new LetterStore({ telegram, chatId: '-100', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'alur-')), syncDelayMs: 50, logger: silent });
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  for (const [u, role, unit] of [['asp', 'admin_prodi', 'ASP'], ['kepala', 'pimpinan', ''], ['staf1', 'staf', '']]) await store.addUser({ username: u, nama: `Nama ${u}`, role, unit, password: 'rahasia123' });
  const app = createApp({ store, config: { sessionSecret: 'z'.repeat(32), maxFileMb: 1, botUsername: 'fake_bot' } });
  bot = createBot({ store, telegram, chatId: '-100', logger: silent });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['admin', 'asp', 'kepala', 'staf1']) cookies[u] = await login(u);
});
after(() => { server.close(); tg.server.close(); });

test('menghubungkan Telegram lewat kode di bot, lalu tes notifikasi', async () => {
  let r = await req('/api/me/telegram', { method: 'POST' }, 'kepala');
  const k = await r.json();
  assert.match(k.link, /^https:\/\/t\.me\/fake_bot\?start=hub_[a-f0-9]+$/);
  await bot.handleUpdate({ message: { text: `/start hub_${k.kode}`, chat: { id: 5001, type: 'private' }, from: { id: 5001, first_name: 'Pak Kepala' } } });
  assert.match(tg.state.sent.at(-1).text, /terhubung/);
  assert.strictEqual((await (await req('/api/me', {}, 'kepala')).json()).user.telegram, 'Pak Kepala');
  // kode sekali pakai
  await bot.handleUpdate({ message: { text: `/hubungkan ${k.kode}`, chat: { id: 5002, type: 'private' }, from: { id: 5002, first_name: 'Orang lain' } } });
  assert.match(tg.state.sent.at(-1).text, /tidak valid/);
  r = await req('/api/me/telegram/tes', { method: 'POST' }, 'kepala');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(String(tg.state.sent.at(-1).chat_id), '5001');
  // asp juga terhubung
  const k2 = await (await req('/api/me/telegram', { method: 'POST' }, 'asp')).json();
  await bot.handleUpdate({ message: { text: `/hubungkan ${k2.kode}`, chat: { id: 6001, type: 'private' }, from: { id: 6001, first_name: 'ASP' } } });
  assert.strictEqual((await req('/api/me/telegram/tes', { method: 'POST' }, 'staf1')).status, 400);
});

let konsep;
test('konsep surat keluar: nomor terbit setelah disetujui Pimpinan, notifikasi terkirim', async () => {
  const sebelum = tg.state.sent.length;
  konsep = await add('asp', { konsep: '1', nomorOtomatis: '1', perihal: 'Permohonan kunjungan' });
  assert.strictEqual(konsep.persetujuan.status, 'menunggu');
  assert.strictEqual(konsep.no, null);
  assert.strictEqual(konsep.nomor, '(menunggu persetujuan)');
  await until(() => tg.state.sent.slice(sebelum).some((m) => String(m.chat_id) === '5001'));
  assert.ok(tg.state.sent.slice(sebelum).some((m) => String(m.chat_id) === '5001' && /persetujuan/i.test(m.text)));
  // Surat biasa sesudahnya mendapat No. 1, konsep belum memakai nomor.
  const biasa = await add('asp', { nomor: 'M/1', perihal: 'Surat biasa' });
  assert.strictEqual(biasa.no, 1);
  let s = await (await req('/api/stats', {}, 'kepala')).json();
  assert.strictEqual(s.menungguPersetujuan, 1);
  // staf/pencatat tidak bisa menyetujui
  assert.strictEqual((await req(`/api/letters/${konsep.id}/persetujuan`, json('POST', { setuju: true }), 'asp')).status, 403);
  assert.strictEqual((await req(`/api/letters/${konsep.id}/ekspedisi`, json('POST', {}), 'asp')).status, 400);
  // dikembalikan wajib dengan catatan, lalu diajukan ulang
  assert.strictEqual((await req(`/api/letters/${konsep.id}/persetujuan`, json('POST', { setuju: false }), 'kepala')).status, 400);
  let r = await req(`/api/letters/${konsep.id}/persetujuan`, json('POST', { setuju: false, catatan: 'Perbaiki tujuan' }), 'kepala');
  assert.strictEqual((await r.json()).persetujuan.status, 'ditolak');
  await until(() => tg.state.sent.some((m) => String(m.chat_id) === '6001' && /Perbaiki tujuan/.test(m.text)));
  r = await req(`/api/letters/${konsep.id}/ajukan-ulang`, { method: 'POST' }, 'asp');
  assert.strictEqual((await r.json()).persetujuan.status, 'menunggu');
  const list = await (await req('/api/letters?konsep=menunggu', {}, 'kepala')).json();
  assert.deepStrictEqual(list.items.map((l) => l.id), [konsep.id]);
  r = await req(`/api/letters/${konsep.id}/persetujuan`, json('POST', { setuju: true, tanggal: '2026-12-05' }), 'kepala');
  konsep = await r.json();
  assert.strictEqual(konsep.persetujuan.status, 'disetujui');
  assert.strictEqual(konsep.no, 2);
  assert.strictEqual(konsep.tanggal, '2026-12-05');
  assert.doesNotMatch(konsep.nomor, /menunggu|otomatis/);
  s = await (await req('/api/stats', {}, 'kepala')).json();
  assert.strictEqual(s.menungguPersetujuan, 0);
});

test('buku ekspedisi: catat pengiriman & penerimaan, cetak', async () => {
  let r = await req(`/api/letters/${konsep.id}/ekspedisi`, json('POST', { tanggal: '2026-12-06', cara: 'pos', resi: 'RR123' }), 'asp');
  assert.strictEqual(r.status, 201);
  let l = await r.json();
  const e = l.ekspedisi[0];
  assert.strictEqual(e.penerima, 'Dinas');
  r = await req(`/api/letters/${konsep.id}/ekspedisi/${e.id}`, json('PUT', { diterimaOleh: 'Bu Sari', tanggalTerima: '2026-12-08' }), 'asp');
  l = await r.json();
  assert.strictEqual(l.ekspedisi[0].diterimaOleh, 'Bu Sari');
  const html = await (await req('/cetak/ekspedisi?dari=2026-12-01&sampai=2026-12-31', {}, 'admin')).text();
  assert.match(html, /Buku Ekspedisi/);
  assert.match(html, /RR123/);
  assert.match(html, /Bu Sari/);
});

test('surat dibatalkan tetap tercatat dan nomornya tidak dipakai ulang', async () => {
  assert.strictEqual((await req(`/api/letters/${konsep.id}/batal`, json('POST', {}), 'asp')).status, 400);
  assert.strictEqual((await req(`/api/letters/${konsep.id}/batal`, json('POST', { alasan: 'x' }), 'staf1')).status, 403);
  let r = await req(`/api/letters/${konsep.id}/batal`, json('POST', { alasan: 'Salah tujuan' }), 'asp');
  const l = await r.json();
  assert.strictEqual(l.batal.alasan, 'Salah tujuan');
  assert.strictEqual(l.no, 2);
  const baru = await add('asp', { nomor: 'M/3', perihal: 'Sesudah batal' });
  assert.strictEqual(baru.no, 3);
  const agenda = await (await req('/cetak/agenda?jenis=keluar', {}, 'admin')).text();
  assert.match(agenda, /BATAL/);
  assert.match(agenda, /Salah tujuan/);
  r = await req(`/api/letters/${konsep.id}/pulihkan`, { method: 'POST' }, 'asp');
  assert.strictEqual((await r.json()).batal, null);
});

test('disposisi ke unit mengirim notifikasi ke akun unit itu', async () => {
  const m = await add('admin', { jenis: 'masuk', nomor: 'X/9', tanggalDiterima: '2026-12-02', perihal: 'Undangan rapat' });
  const sebelum = tg.state.sent.length;
  const r = await req(`/api/letters/${m.id}/disposisi`, json('POST', { kepadaUnit: 'ASP', instruksi: 'Mohon hadir' }), 'kepala');
  assert.strictEqual(r.status, 201, await r.clone().text());
  await until(() => tg.state.sent.slice(sebelum).some((x) => String(x.chat_id) === '6001'));
  const msg = tg.state.sent.slice(sebelum).find((x) => String(x.chat_id) === '6001');
  assert.match(msg.text, /Mohon hadir/);
});

test('surat rahasia: caption Telegram minimal dan notifikasi tanpa isi', async () => {
  const sebelum = tg.state.sent.length;
  const m = await add('admin', { jenis: 'masuk', nomor: 'R/1', tanggalDiterima: '2026-12-02', sifat: 'rahasia', perihal: 'Pemeriksaan disiplin', pihak: 'Inspektorat' });
  const caption = [...tg.state.messages.values()].map((x) => x.caption || '').find((c) => c.includes(m.agenda)) || '';
  assert.ok(caption, 'caption ada');
  assert.doesNotMatch(caption, /Pemeriksaan disiplin|Inspektorat/);
  await req(`/api/letters/${m.id}/disposisi`, json('POST', { kepadaUser: 'asp', instruksi: 'Tindak lanjuti' }), 'admin');
  await until(() => tg.state.sent.slice(sebelum).some((x) => String(x.chat_id) === '6001'));
  const msg = tg.state.sent.slice(sebelum).find((x) => String(x.chat_id) === '6001');
  assert.doesNotMatch(msg.text, /Pemeriksaan disiplin|Inspektorat/);
});

test('ganti password: sesi lama di perangkat lain keluar, perangkat ini tetap login', async () => {
  const lain = await login('staf1');
  const r = await req('/api/me/password', json('PUT', { lama: 'rahasia123', baru: 'baru12345' }), 'staf1');
  assert.strictEqual(r.status, 200);
  const baru = r.headers.get('set-cookie');
  assert.ok(baru, 'cookie baru diterbitkan');
  cookies.staf1 = baru.split(';')[0];
  assert.strictEqual((await req('/api/me', {}, 'staf1')).status, 200);
  cookies.lama = lain;
  assert.strictEqual((await req('/api/me', {}, 'lama')).status, 401);
});

test('hari libur tidak dihitung sebagai hari cuti', () => {
  const teks = '2026-12-24 Cuti bersama\n2026-12-25 Natal\n2027-01-01 Tahun Baru\nbukan tanggal';
  const libur = liburDalam(teks, '2026-12-21', '2026-12-31');
  assert.deepStrictEqual(libur.map((x) => x.tanggal), ['2026-12-24', '2026-12-25']);
  assert.strictEqual(hariKerja('2026-12-21', '2026-12-31'), 9);
  assert.strictEqual(hariKerja('2026-12-21', '2026-12-31', libur.map((x) => x.tanggal)), 7);
  const rentang = liburDalam('2027-03-19 s/d 2027-03-24 Idul Fitri', '2027-03-15', '2027-03-31');
  assert.deepStrictEqual(rentang.map((x) => x.tanggal), ['2027-03-19', '2027-03-22', '2027-03-23', '2027-03-24']);
});

test('pengingat harian tidak memuat isi surat rahasia', () => {
  const { formatReminder } = require('../src/reminders');
  const text = formatReminder([
    { jenis: 'surat', tenggat: '2026-12-10', letter: { sifat: 'rahasia', agenda: 'SM/0009/2026', nomor: 'R/77', perihal: 'Pemeriksaan disiplin' } },
    { jenis: 'surat', tenggat: '2026-12-10', letter: { sifat: 'biasa', agenda: 'SM/0010/2026', nomor: 'B/1', perihal: 'Undangan rapat' } },
  ], '2026-12-10');
  assert.match(text, /SM\/0009\/2026/);
  assert.doesNotMatch(text, /Pemeriksaan disiplin|R\/77/);
  assert.match(text, /Undangan rapat/);
});

test('ganti ID Telegram: sendiri lewat menu, atau oleh Admin di menu Pengguna', async () => {
  let r = await req('/api/me/telegram', json('PUT', { telegramId: 'abc' }), 'asp');
  assert.strictEqual(r.status, 400);
  r = await req('/api/me/telegram', json('PUT', { telegramId: '7007007' }), 'asp');
  assert.strictEqual((await r.json()).user.telegramId, '7007007');
  assert.strictEqual((await req('/api/me/telegram/tes', { method: 'POST' }, 'asp')).status, 200);
  assert.strictEqual(String(tg.state.sent.at(-1).chat_id), '7007007');
  // Admin memindahkan ID yang sama ke akun lain: akun lama otomatis terlepas.
  r = await req('/api/users/kepala', json('PUT', { telegramId: '7007007' }), 'admin');
  assert.strictEqual((await r.json()).telegramId, '7007007');
  assert.strictEqual((await (await req('/api/me', {}, 'asp')).json()).user.telegramId, '');
  // Staf tidak bisa mengubah akun orang lain.
  assert.strictEqual((await req('/api/users/kepala', json('PUT', { telegramId: '1234567' }), 'asp')).status, 403);
  r = await req('/api/users/kepala', json('PUT', { telegramId: '' }), 'admin');
  assert.strictEqual((await r.json()).telegram, '');
});
