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

let tg, server, base, store;
const cookies = {};
const silent = { info() {}, warn() {}, error() {} };
const req = (p, opts = {}, as = 'admin') => fetch(`${base}${p}`, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(cookies[as] ? { cookie: cookies[as] } : {}) } });
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
function form(o = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ jenis: 'masuk', nomor: 'N/1', tanggal: '2026-12-01', tanggalDiterima: '2026-12-01', pihak: 'Dinas', perihal: 'Surat', sifat: 'biasa', ...o })) fd.append(k, v);
  fd.append('berkas', new Blob(['%PDF'], { type: 'application/pdf' }), 's.pdf');
  return fd;
}
const add = async (as, o) => { const r = await req('/api/letters', { method: 'POST', body: form(o) }, as); assert.strictEqual(r.status, 201, await r.clone().text()); return r.json(); };
const ids = async (as, q = '') => (await (await req(`/api/letters${q}`, {}, as)).json()).items.map((l) => l.id);

before(async () => {
  tg = await startFakeTelegram();
  store = new LetterStore({ telegram: new TelegramClient({ token: tg.token, apiBase: tg.base }), chatId: '-100', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'akses-')), syncDelayMs: 50, logger: silent });
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  const users = [['umum', 'admin_umum', 'Umum'], ['asp', 'admin_prodi', 'ASP'], ['tiprodi', 'admin_prodi', 'TI'], ['staf1', 'staf', ''], ['staf2', 'staf', ''], ['kepala', 'pimpinan', '']];
  for (const [u, role, unit] of users) await store.addUser({ username: u, nama: `Nama ${u}`, role, unit, password: 'rahasia123' });
  const app = createApp({ store, config: { sessionSecret: 'z'.repeat(32), maxFileMb: 1 } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['admin', ...users.map((x) => x[0])]) {
    const r = await req('/api/login', json('POST', { username: u, password: 'rahasia123' }), null);
    cookies[u] = r.headers.get('set-cookie').split(';')[0];
  }
});
after(() => { server.close(); tg.server.close(); });

let sAsp, sTi, sUmum, sRahasia;
test('Admin Prodi hanya melihat surat unitnya; yang lain melihat semua surat umum', async () => {
  sAsp = await add('asp', { perihal: 'Surat ASP' });
  sTi = await add('tiprodi', { perihal: 'Surat TI' });
  sUmum = await add('umum', { perihal: 'Surat umum' });
  assert.strictEqual(sAsp.unit, 'ASP');
  assert.deepStrictEqual(await ids('asp'), [sAsp.id]);
  assert.deepStrictEqual(await ids('tiprodi'), [sTi.id]);
  assert.strictEqual((await req(`/api/letters/${sTi.id}`, {}, 'asp')).status, 404);
  for (const u of ['umum', 'staf1', 'kepala', 'admin']) assert.strictEqual((await ids(u)).length, 3, u);
  assert.strictEqual((await (await req('/api/stats', {}, 'asp')).json()).total, 1);
});

test('ubah hanya oleh pencatat/Admin; hapus oleh Admin atau Admin Umum/Prodi pencatatnya', async () => {
  let r = await req(`/api/letters/${sUmum.id}`, json('PUT', { perihal: 'Diubah staf' }), 'staf1');
  assert.strictEqual(r.status, 403);
  r = await req(`/api/letters/${sUmum.id}`, json('PUT', { perihal: 'Diubah pencatat' }), 'umum');
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).bisa.ubah, true);
  assert.strictEqual((await req(`/api/letters/${sUmum.id}`, json('PUT', { status: 'diproses' }), 'staf1')).status, 200, 'status boleh');
  assert.strictEqual((await req(`/api/letters/${sUmum.id}`, { method: 'DELETE' }, 'staf1')).status, 403);
  assert.strictEqual((await req(`/api/letters/${sUmum.id}`, {}, 'umum').then((x) => x.json())).bisa.hapus, true);
  assert.strictEqual((await req(`/api/letters/${sAsp.id}`, { method: 'DELETE' }, 'tiprodi')).status, 404); // prodi lain
  const l = (await (await req(`/api/letters/${sUmum.id}`, {}, 'staf1')).json());
  assert.deepStrictEqual([l.bisa.ubah, l.bisa.hapus], [false, false]);
  assert.strictEqual((await req(`/api/letters/${sUmum.id}`, {}, 'admin').then((x) => x.json())).bisa.hapus, true);
});

test('surat rahasia hanya untuk pimpinan, admin, pencatat, dan penerima disposisi', async () => {
  sRahasia = await add('staf1', { perihal: 'Surat rahasia', sifat: 'rahasia' });
  for (const u of ['staf1', 'kepala', 'admin']) assert.ok((await ids(u)).includes(sRahasia.id), u);
  for (const u of ['staf2', 'umum']) {
    assert.ok(!(await ids(u)).includes(sRahasia.id), u);
    assert.strictEqual((await req(`/api/letters/${sRahasia.id}`, {}, u)).status, 404, u);
  }
  // Disposisi ke akun staf2 → staf2 bisa melihat dan menindaklanjuti.
  const pen = await (await req('/api/penerima', {}, 'kepala')).json();
  assert.ok(pen.users.some((u) => u.username === 'staf2') && pen.units.includes('ASP'));
  let r = await req(`/api/letters/${sRahasia.id}/disposisi`, json('POST', { kepadaUser: 'staf2', instruksi: 'Tindak lanjuti' }), 'kepala');
  assert.strictEqual(r.status, 201, await r.clone().text());
  const d = (await r.json()).disposisi[0];
  assert.strictEqual(d.kepada, 'Nama staf2');
  assert.ok((await ids('staf2')).includes(sRahasia.id));
  assert.deepStrictEqual(await ids('staf2', '?untukSaya=1'), [sRahasia.id]);
  assert.strictEqual((await (await req('/api/stats', {}, 'staf2')).json()).untukSaya, 1);
  r = await req(`/api/letters/${sRahasia.id}/disposisi/${d.id}`, json('PUT', { status: 'selesai', catatan: 'Sudah' }), 'staf2');
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await (await req('/api/stats', {}, 'staf2')).json()).untukSaya, 0);
});

test('disposisi ke unit: Admin Prodi unit itu ikut melihat surat', async () => {
  let r = await req(`/api/letters/${sTi.id}/disposisi`, json('POST', { kepadaUnit: 'ASP', instruksi: 'Mohon dikoordinasikan' }), 'kepala');
  assert.strictEqual(r.status, 201, await r.clone().text());
  assert.strictEqual((await r.json()).disposisi[0].kepada, 'Unit ASP');
  assert.ok((await ids('asp')).includes(sTi.id));
  assert.strictEqual((await req(`/api/letters/${sTi.id}/disposisi`, json('POST', { kepadaUser: 'tidakada', instruksi: 'x' }), 'kepala')).status, 400);
  // Unit hanya bisa diatur pengelola pengguna.
  r = await req('/api/users/asp', json('PUT', { unit: 'TI' }), 'admin');
  assert.strictEqual((await r.json()).unit, 'TI');
  await req('/api/users/asp', json('PUT', { unit: 'ASP' }), 'admin');
});

test('surat kerjasama bisa ditandai MOU/PKS dan difilter per jenis dokumen', async () => {
  await store.addUser({ username: 'ksama', nama: 'Admin KS', role: 'admin_kerjasama', password: 'rahasia123' });
  const r0 = await req('/api/login', json('POST', { username: 'ksama', password: 'rahasia123' }), null);
  cookies.ksama = r0.headers.get('set-cookie').split(';')[0];
  const mou = await add('ksama', { perihal: 'MOU kampus', kategori: 'mou' });
  const pks = await add('ksama', { perihal: 'PKS industri', kategori: 'pks' });
  assert.strictEqual(mou.kategori, 'mou');
  assert.deepStrictEqual(await ids('ksama', '?kategori=mou'), [mou.id]);
  assert.deepStrictEqual(await ids('ksama', '?kategori=pks'), [pks.id]);
  assert.strictEqual((await ids('ksama')).length, 2);
  const r = await req('/api/letters', { method: 'POST', body: form({ perihal: 'x', kategori: 'lain' }) }, 'ksama');
  assert.strictEqual(r.status, 400);
});

test('petugas bagian (Kepegawaian/Kemahasiswaan/Akademik) tidak melihat surat prodi; filter nama', async () => {
  for (const [u, bagian] of [['kpg', 'kepegawaian'], ['mhs', 'kemahasiswaan'], ['akd', 'akademik']]) {
    await store.addUser({ username: u, nama: `Bagian ${u}`, role: 'staf', bagian, password: 'rahasia123' });
    const r = await req('/api/login', json('POST', { username: u, password: 'rahasia123' }), null);
    cookies[u] = r.headers.get('set-cookie').split(';')[0];
  }
  const prodi = await add('asp', { perihal: 'Surat prodi khusus' });
  const umum = await add('umum', { perihal: 'Surat umum bagian' });
  for (const u of ['kpg', 'mhs', 'akd']) {
    const list = await ids(u);
    assert.ok(!list.includes(prodi.id), `${u} tidak melihat surat prodi`);
    assert.ok(list.includes(umum.id), `${u} melihat surat umum`);
  }
  assert.ok((await ids('staf1')).includes(prodi.id), 'staf biasa tetap melihat');
  await req(`/api/letters/${prodi.id}/disposisi`, json('POST', { kepadaUser: 'mhs', instruksi: 'Tindak lanjuti' }), 'admin');
  assert.ok((await ids('mhs')).includes(prodi.id));
  const me = async (u) => (await (await req('/api/me', {}, u)).json());
  assert.strictEqual((await me('kpg')).petugasCuti, true);
  assert.strictEqual((await me('mhs')).petugasCuti, false);
  assert.strictEqual((await me('akd')).user.bagian, 'akademik');
  const byAsp = await ids('admin', '?pencatat=ASP');
  assert.ok(byAsp.includes(prodi.id) && !byAsp.includes(umum.id));
});

test('hapus disposisi salah tujuan; buku agenda prodi terpisah', async () => {
  const m = await add('umum', { perihal: 'Surat salah dispo' });
  let l = await (await req(`/api/letters/${m.id}/disposisi`, json('POST', { kepadaUnit: 'TI', instruksi: 'Salah tujuan' }), 'kepala')).json();
  const did = l.disposisi[0].id;
  assert.ok(l.bisa.hapusDisposisi.includes(did));
  assert.strictEqual((await req(`/api/letters/${m.id}/disposisi/${did}`, { method: 'DELETE' }, 'staf1')).status, 403);
  l = await (await req(`/api/letters/${m.id}/disposisi/${did}`, { method: 'DELETE' }, 'kepala')).json();
  assert.strictEqual(l.disposisi.length, 0);
  assert.strictEqual(l.status, 'baru');
  // Buku agenda prodi: surat baru ASP mulai dari nomor kecil sendiri, bukan meneruskan buku umum.
  await store.addUser({ username: 'asp2', nama: 'ASP Dua', role: 'admin_prodi', unit: 'ASP', password: 'rahasia123' });
  const r0 = await req('/api/login', json('POST', { username: 'asp2', password: 'rahasia123' }), null);
  cookies.asp2 = r0.headers.get('set-cookie').split(';')[0];
  const baru = await add('asp2', { perihal: 'Buku prodi' });
  assert.match(baru.agenda, /^SM-ASP\/\d{4}\/2026$/);
  const umum = await add('umum', { perihal: 'Buku umum' });
  assert.match(umum.agenda, /^SM\/\d{4}\/2026$/);
  // Surat prodi lama (dicatat sebelum ada buku prodi) dipindah ke buku prodinya.
  const lama = store.letters.find((x) => x.buku === 'ASP');
  await store.mutate(() => { delete lama.buku; lama.no = 99; });
  const n = (await (await req('/api/letters/pisah-buku-prodi', { method: 'POST' }, 'admin')).json()).jumlah;
  assert.ok(n >= 1);
  const asp = store.letters.filter((x) => x.buku === 'ASP' && x.jenis === 'masuk' && x.tahun === '2026').map((x) => x.no).sort((a, b) => a - b);
  assert.deepStrictEqual(asp, asp.map((_, i) => i + 1), 'nomor buku ASP berurutan dari 1');
});

test('ganti berkas surat: berkas lama diganti, hanya pencatat/Admin', async () => {
  const s = await add('umum', { perihal: 'Surat ganti berkas' });
  const fid = s.files[0].id;
  const lamaMsg = s.files[0].messageId;
  const fd = () => { const f = new FormData(); f.append('berkas', new Blob(['%PDF-baru'], { type: 'application/pdf' }), 'revisi.pdf'); return f; };
  assert.strictEqual((await req(`/api/letters/${s.id}/files/${fid}/ganti`, { method: 'POST', body: fd() }, 'staf1')).status, 403);
  const r = await req(`/api/letters/${s.id}/files/${fid}/ganti`, { method: 'POST', body: fd() }, 'umum');
  assert.strictEqual(r.status, 200, await r.clone().text());
  const l = await r.json();
  assert.strictEqual(l.files.length, 1);
  assert.strictEqual(l.files[0].name, 'revisi.pdf');
  assert.ok(l.history.some((h) => h.aksi === 'berkas diganti'));
  const isi = await (await req(`/api/letters/${s.id}/files/${l.files[0].id}`, {}, 'umum')).text();
  assert.strictEqual(isi, '%PDF-baru');
  assert.strictEqual((await req(`/api/letters/${s.id}/files/${fid}`, {}, 'umum')).status, 404);
  assert.ok(lamaMsg);
});
