'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore, localDate, addDays } = require('../src/store');
const { createApp } = require('../src/app');

let tg, server, base, store;
const silent = { info() {}, warn() {}, error() {} };
const config = { sessionSecret: 'x'.repeat(32), maxFileMb: 1 };
const cookies = {};

function makeStore(dir, srv = tg) {
  const telegram = new TelegramClient({ token: srv.token, apiBase: srv.base });
  return new LetterStore({ telegram, chatId: '-100', dataDir: dir, syncDelayMs: 50, logger: silent });
}
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

async function req(p, opts = {}, as = 'admin') {
  const c = cookies[as];
  return fetch(`${base}${p}`, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(c ? { cookie: c } : {}) } });
}
const jsonReq = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function login(username, password) {
  const r = await req('/api/login', jsonReq('POST', { username, password }), null);
  if (r.status === 200) cookies[username] = r.headers.get('set-cookie').split(';')[0];
  // Password sementara diuji di fitur.test.js; di sini anggap sudah diganti.
  if (r.status === 200 && store.getUser(username)) delete store.getUser(username).gantiPassword;
  return r;
}

function letterForm(overrides = {}, files = [{ name: 'undangan.pdf', type: 'application/pdf', body: '%PDF-1.4 surat' }]) {
  const fd = new FormData();
  const fields = { jenis: 'masuk', nomor: '005/UND/2026', tanggal: '2026-12-01', pihak: 'Dinas Pendidikan', perihal: 'Undangan rapat koordinasi', sifat: 'penting', ...overrides };
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files || []) fd.append('berkas', new Blob([f.body], { type: f.type }), f.name);
  return fd;
}

before(async () => {
  tg = await startFakeTelegram();
  store = makeStore(tmp('persuratan-'));
  await store.init();
  await store.bootstrapAdmin({ username: 'admin', password: 'rahasia123' });
  const app = createApp({ store, config });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { server.close(); tg.server.close(); });

test('API menolak akses tanpa login', async () => {
  assert.strictEqual((await req('/api/letters', {}, null)).status, 401);
  assert.strictEqual((await req('/cetak/agenda', { headers: { accept: 'text/html' } }, null)).status, 302);
});

test('login dengan password salah ditolak, benar diterima', async () => {
  assert.strictEqual((await login('admin', 'salah')).status, 401);
  const r = await login('admin', 'rahasia123');
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.deepStrictEqual((await r.json()).user, { username: 'admin', nama: 'admin', role: 'superadmin', unit: '', kepegawaian: false, bagian: '', telegram: '', telegramId: '', profil: null });
});

let firstId;
test('tambah surat dengan beberapa berkas, nomor agenda otomatis', async () => {
  const r = await req('/api/letters', { method: 'POST', body: letterForm({ tenggat: localDate() }, [
    { name: 'undangan.pdf', type: 'application/pdf', body: '%PDF-1.4 surat' },
    { name: 'lampiran.png', type: 'image/png', body: 'png' },
  ]) });
  assert.strictEqual(r.status, 201, await r.clone().text());
  const l = await r.json();
  firstId = l.id;
  assert.strictEqual(l.agenda, 'SM/0001/2026');
  assert.strictEqual(l.files.length, 2);
  assert.strictEqual(l.status, 'baru');
  assert.strictEqual(l.history[0].aksi, 'dibuat');
  const msg = tg.state.messages.get(l.files[0].messageId);
  assert.match(msg.caption, /Agenda: SM\/0001\/2026/);
});

test('nomor surat keluar otomatis sesuai format', async () => {
  let r = await req('/api/settings', jsonReq('PUT', { kodeInstansi: 'DISDIK', formatNomor: '{no}/{kode}/{instansi}/{bulan}/{tahun}' }));
  assert.strictEqual(r.status, 200);
  r = await req('/api/nomor-baru?tanggal=2026-12-05&kode=UND');
  assert.strictEqual((await r.json()).nomor, '001/UND/DISDIK/XII/2026');
  r = await req('/api/letters', { method: 'POST', body: letterForm({ jenis: 'keluar', nomor: '', nomorOtomatis: '1', klasifikasi: 'UND', tanggal: '2026-12-05', pihak: 'Kecamatan Sukamaju', perihal: 'Balasan undangan', sifat: 'biasa' }) });
  assert.strictEqual(r.status, 201, await r.clone().text());
  const l = await r.json();
  assert.strictEqual(l.nomor, '001/UND/DISDIK/XII/2026');
  assert.strictEqual(l.agenda, 'SK/0001/2026');
  assert.match(tg.state.messages.get(l.files[0].messageId).caption, /Nomor: 001\/UND\/DISDIK\/XII\/2026/);
  r = await req('/api/nomor-baru?tanggal=2026-12-05&kode=UND');
  assert.strictEqual((await r.json()).nomor, '002/UND/DISDIK/XII/2026');
});

test('validasi: berkas dan field wajib', async () => {
  assert.strictEqual((await req('/api/letters', { method: 'POST', body: letterForm({}, []) })).status, 400);
  assert.strictEqual((await req('/api/letters', { method: 'POST', body: letterForm({ nomor: '' }) })).status, 400);
  assert.strictEqual((await req('/api/letters', { method: 'POST', body: letterForm({}, [{ name: 'virus.exe', type: 'application/octet-stream', body: 'x' }]) })).status, 400);
  const r = await req('/api/letters', { method: 'POST', body: letterForm({}, [{ name: 'besar.pdf', type: 'application/pdf', body: Buffer.alloc(2 * 1024 * 1024) }]) });
  assert.strictEqual(r.status, 400);
  assert.match((await r.json()).error, /1 MB/);
});

test('pencarian dan filter', async () => {
  const get = async (q) => (await (await req(`/api/letters?${q}`)).json()).items;
  assert.strictEqual((await get('q=undangan')).length, 2);
  assert.strictEqual((await get('q=koordinasi%20dinas')).length, 1);
  assert.strictEqual((await get('jenis=keluar')).length, 1);
  assert.strictEqual((await get('dari=2026-12-02')).length, 1);
  assert.strictEqual((await get('tenggat=1')).length, 1);
  assert.strictEqual((await get('status=belum')).length, 2);
});

test('lampiran: unduh, tambah, hapus', async () => {
  const l = store.get(firstId);
  let r = await req(`/api/letters/${firstId}/file`);
  assert.strictEqual(await r.text(), '%PDF-1.4 surat');
  assert.match(r.headers.get('content-disposition'), /attachment; filename="undangan.pdf"/);
  r = await req(`/api/letters/${firstId}/files/${l.files[1].id}?inline=1`);
  assert.strictEqual(await r.text(), 'png');
  assert.match(r.headers.get('content-disposition'), /^inline/);

  const fd = new FormData();
  fd.append('berkas', new Blob(['foto'], { type: 'image/jpeg' }), 'foto.jpg');
  r = await req(`/api/letters/${firstId}/files`, { method: 'POST', body: fd });
  assert.strictEqual(r.status, 200);
  const after = await r.json();
  assert.strictEqual(after.files.length, 3);
  const removed = after.files[1];
  r = await req(`/api/letters/${firstId}/files/${removed.id}`, { method: 'DELETE' });
  assert.strictEqual((await r.json()).files.length, 2);
  assert.ok(!tg.state.messages.has(removed.messageId));
});

test('disposisi: tambah, ubah status, surat otomatis selesai', async () => {
  let r = await req(`/api/letters/${firstId}/disposisi`, jsonReq('POST', { kepada: 'Kasubag Umum', instruksi: 'Hadiri dan laporkan', batas: localDate() }));
  assert.strictEqual(r.status, 201);
  let l = await r.json();
  assert.strictEqual(l.status, 'diproses');
  const did = l.disposisi[0].id;
  assert.strictEqual(store.dueSoon(1).filter((x) => x.jenis === 'disposisi').length, 1);
  r = await req(`/api/letters/${firstId}/disposisi/${did}`, jsonReq('PUT', { status: 'selesai', catatan: 'Sudah dihadiri' }));
  l = await r.json();
  assert.strictEqual(l.disposisi[0].status, 'selesai');
  assert.strictEqual(l.status, 'selesai');
  r = await req(`/cetak/disposisi/${firstId}`);
  const html = await r.text();
  assert.match(html, /Lembar Disposisi/);
  assert.match(html, /Kasubag Umum/);
});

test('ubah surat memperbarui caption dan riwayat', async () => {
  const r = await req(`/api/letters/${firstId}`, jsonReq('PUT', { perihal: 'Undangan rapat (revisi)', status: 'diproses' }));
  const l = await r.json();
  assert.strictEqual(l.perihal, 'Undangan rapat (revisi)');
  for (const f of l.files) assert.match(tg.state.messages.get(f.messageId).caption, /revisi/);
  assert.match(l.history.at(-1).detail, /perihal/);
});

test('pengguna & peran: staf dan pimpinan', async () => {
  let r = await req('/api/users', jsonReq('POST', { username: 'budi', nama: 'Budi', role: 'staf', password: 'staf123' }));
  assert.strictEqual(r.status, 201);
  r = await req('/api/users', jsonReq('POST', { username: 'bos', nama: 'Bu Kepala', role: 'pimpinan', password: 'bos123' }));
  assert.strictEqual(r.status, 201);
  assert.strictEqual((await req('/api/users', jsonReq('POST', { username: 'budi', role: 'staf', password: 'xxxxxx' }))).status, 400);
  await login('budi', 'staf123');
  await login('bos', 'bos123');

  // Staf bisa menambah surat tapi tidak bisa kelola pengguna.
  r = await req('/api/letters', { method: 'POST', body: letterForm({ nomor: '007/2026', perihal: 'Dari staf' }) }, 'budi');
  assert.strictEqual(r.status, 201);
  const staffLetter = await r.json();
  assert.strictEqual(staffLetter.createdBy, 'budi');
  assert.strictEqual((await req('/api/users', {}, 'budi')).status, 403);

  // Pimpinan: tidak bisa menambah/menghapus, bisa disposisi dan ubah status saja.
  assert.strictEqual((await req('/api/letters', { method: 'POST', body: letterForm() }, 'bos')).status, 403);
  assert.strictEqual((await req(`/api/letters/${staffLetter.id}`, { method: 'DELETE' }, 'bos')).status, 403);
  assert.strictEqual((await req(`/api/letters/${staffLetter.id}`, jsonReq('PUT', { perihal: 'x' }), 'bos')).status, 403);
  assert.strictEqual((await req(`/api/letters/${staffLetter.id}`, jsonReq('PUT', { status: 'diproses' }), 'bos')).status, 200);
  r = await req(`/api/letters/${staffLetter.id}/disposisi`, jsonReq('POST', { kepada: 'Budi', instruksi: 'Tindak lanjuti' }), 'bos');
  assert.strictEqual(r.status, 201);

  // Ganti password sendiri.
  assert.strictEqual((await req('/api/me/password', jsonReq('PUT', { lama: 'salah', baru: 'baru123' }), 'budi')).status, 400);
  assert.strictEqual((await req('/api/me/password', jsonReq('PUT', { lama: 'staf123', baru: 'baru123' }), 'budi')).status, 200);
  assert.strictEqual((await login('budi', 'baru123')).status, 200);

  // Super Admin terakhir tidak bisa diturunkan; pengguna yang dihapus langsung kehilangan akses.
  assert.strictEqual((await req('/api/users/admin', jsonReq('PUT', { role: 'staf' }))).status, 400);
  assert.strictEqual((await req('/api/users/admin', { method: 'DELETE' })).status, 400);
  assert.strictEqual((await req('/api/users/bos', { method: 'DELETE' })).status, 200);
  assert.strictEqual((await req('/api/letters', {}, 'bos')).status, 401);
});

test('super admin: admin biasa tidak bisa mengelola admin lain, log aktivitas', async () => {
  let r = await req('/api/users', jsonReq('POST', { username: 'adm2', nama: 'Admin Dua', role: 'admin', password: 'adm222' }));
  assert.strictEqual(r.status, 201);
  await req('/api/users', jsonReq('POST', { username: 'adm3', role: 'admin', password: 'adm333' }));
  await login('adm2', 'adm222');

  // Admin biasa: boleh kelola staf, tidak boleh menyentuh admin / super admin.
  assert.strictEqual((await req('/api/users', jsonReq('POST', { username: 'staf9', role: 'staf', password: 'staf99' }), 'adm2')).status, 201);
  assert.strictEqual((await req('/api/users', jsonReq('POST', { username: 'adm4', role: 'admin', password: 'adm444' }), 'adm2')).status, 403);
  assert.strictEqual((await req('/api/users/staf9', jsonReq('PUT', { role: 'admin' }), 'adm2')).status, 403);
  assert.strictEqual((await req('/api/users/adm3', jsonReq('PUT', { password: 'diganti' }), 'adm2')).status, 403);
  assert.strictEqual((await req('/api/users/admin', { method: 'DELETE' }, 'adm2')).status, 403);
  assert.strictEqual((await req('/api/users/admin', jsonReq('PUT', { role: 'staf' }), 'adm2')).status, 403);
  assert.strictEqual((await req('/api/activity', {}, 'adm2')).status, 403, 'log hanya untuk super admin');

  // Super admin bisa semuanya, termasuk menaikkan admin jadi super admin.
  assert.strictEqual((await req('/api/users/adm3', { method: 'DELETE' })).status, 200);
  assert.strictEqual((await req('/api/users/adm2', jsonReq('PUT', { role: 'superadmin' }))).status, 200);
  assert.strictEqual((await req('/api/users/adm2', jsonReq('PUT', { role: 'admin' }))).status, 200);

  r = await req('/api/activity');
  const items = (await r.json()).items;
  const aksi = items.map((a) => `${a.by}:${a.aksi}`);
  assert.ok(aksi.includes('adm2:login'));
  assert.ok(aksi.includes('admin:pengguna dihapus'));
  assert.ok(aksi.includes('admin:surat dibuat'));
  assert.ok(aksi.includes('budi:surat dibuat'));
  r = await req('/api/activity?user=adm2');
  assert.ok((await r.json()).items.every((a) => a.by === 'adm2'));
  r = await req('/api/activity/export.csv');
  assert.match(await r.text(), /waktu,pengguna,aksi,detail/);
});

test('laporan buku agenda dan ekspor CSV', async () => {
  let r = await req('/cetak/agenda?jenis=masuk&dari=2026-12-01&sampai=2026-12-31');
  const html = await r.text();
  assert.match(html, /Buku Agenda Surat Masuk/);
  assert.match(html, /005\/UND\/2026/);
  assert.match(html, /<th>No<\/th>/);
  assert.doesNotMatch(html, /001\/UND\/DISDIK/);
  r = await req('/api/letters/export.csv');
  const text = await r.text();
  assert.match(text, /agenda,jenis,nomor/);
  assert.match(text, /Kasubag Umum/);
});

test('indeks disinkronkan ke Telegram dan bisa dipulihkan di server baru', async () => {
  await store.flush();
  assert.strictEqual(tg.state.messages.get(tg.state.pinned).document.file_name, 'persuratan-index.json');
  const fresh = makeStore(tmp('persuratan-baru-'));
  await fresh.init();
  assert.strictEqual(fresh.letters.length, store.letters.length);
  assert.strictEqual(fresh.get(firstId).perihal, 'Undangan rapat (revisi)');
  assert.ok(fresh.checkLogin('admin', 'rahasia123'), 'akun ikut dipulihkan dari Telegram');
  assert.ok(fresh.checkLogin('budi', 'baru123'));
  assert.ok(!fresh.getUser('bos'));
  assert.strictEqual(fresh.settings.kodeInstansi, 'DISDIK');
  assert.strictEqual(fresh.getUser('admin').role, 'superadmin');
  assert.ok(fresh.activity.length > 5, 'log aktivitas ikut tersimpan di Telegram');

  const oldIndex = tg.state.pinned;
  await req('/api/letters', { method: 'POST', body: letterForm({ nomor: '006/2026' }) });
  await store.flush();
  assert.notStrictEqual(tg.state.pinned, oldIndex);
  assert.ok(!tg.state.messages.has(oldIndex), 'indeks lama dihapus');
});

test('hapus surat: ke tempat sampah, bisa dipulihkan, lalu hapus permanen menghapus berkas di Telegram', async () => {
  const l = store.get(firstId);
  assert.strictEqual((await req(`/api/letters/${firstId}`, { method: 'DELETE' })).status, 200);
  assert.strictEqual((await req(`/api/letters/${firstId}`)).status, 404);
  for (const f of l.files) assert.ok(tg.state.messages.has(f.messageId)); // berkas masih ada selama di sampah
  let sampah = await (await req('/api/sampah')).json();
  assert.deepStrictEqual(sampah.items.map((x) => x.id), [firstId]);
  // Dipulihkan: kembali ke daftar dengan No. urut yang sama.
  let r = await req(`/api/sampah/${firstId}/pulihkan`, { method: 'POST' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).agenda, l.agenda);
  assert.strictEqual((await req(`/api/letters/${firstId}`)).status, 200);
  // Hapus lagi, lalu hapus permanen.
  await req(`/api/letters/${firstId}`, { method: 'DELETE' });
  r = await req(`/api/sampah/${firstId}`, { method: 'DELETE' });
  assert.strictEqual(r.status, 200);
  for (const f of l.files) assert.ok(!tg.state.messages.has(f.messageId));
  sampah = await (await req('/api/sampah')).json();
  assert.strictEqual(sampah.items.length, 0);
  assert.ok(store.deleted[firstId]);
});

test('data versi lama (satu berkas, satu akun) dimigrasi otomatis', () => {
  const d = LetterStore.normalize({
    account: { username: 'lama', salt: 'aa', hash: 'bb' },
    letters: [{ id: 'x', jenis: 'masuk', file: { name: 'a.pdf', fileId: 'f', messageId: 9 } }],
  });
  assert.strictEqual(d.users.lama.role, 'superadmin');
  assert.strictEqual(d.letters[0].files[0].name, 'a.pdf');
  assert.deepStrictEqual(d.letters[0].disposisi, []);
  assert.strictEqual(d.letters[0].status, 'baru');
});

test('data v1.1 tanpa super admin: admin paling awal dinaikkan', () => {
  const d = LetterStore.normalize({ users: {
    b: { username: 'b', role: 'admin', createdAt: '2026-02-01' },
    a: { username: 'a', role: 'admin', createdAt: '2026-01-01' },
    s: { username: 's', role: 'staf', createdAt: '2025-01-01' },
  } });
  assert.strictEqual(d.users.a.role, 'superadmin');
  assert.strictEqual(d.users.b.role, 'admin');
});

test('dua perangkat memakai channel yang sama tetap sinkron', async () => {
  const tg2 = await startFakeTelegram(); // channel terpisah dari tes lain
  after(() => tg2.server.close());
  const a = makeStore(tmp('pc-a-'), tg2);
  const b = makeStore(tmp('pc-b-'), tg2);
  await a.init(); await b.init();
  const file = (n) => ({ buffer: Buffer.from(n), originalname: `${n}.pdf`, mimetype: 'application/pdf', size: 1 });
  const meta = (nomor) => ({ jenis: 'keluar', nomor, tanggal: '2026-12-10', pihak: 'Y', perihal: 'Sinkron' });

  const la = await a.create(meta('A-1'), [file('a')]);
  const lb = await b.create(meta('B-1'), [file('b')]);
  await a.flush(); await b.flush();
  await a.refresh({ force: true }); await a.flush();
  await b.refresh({ force: true });
  for (const s of [a, b]) assert.ok(s.get(la.id) && s.get(lb.id), 'kedua surat ada di kedua perangkat');
  // Kedua perangkat mencatat bersamaan (sama-sama No 1): setelah digabung nomornya tidak ganda.
  assert.deepStrictEqual([a.get(la.id).no, a.get(lb.id).no].sort(), [1, 2]);
  await a.flush(); await b.refresh({ force: true });
  assert.deepStrictEqual([b.get(la.id).no, b.get(lb.id).no], [a.get(la.id).no, a.get(lb.id).no]);

  await b.update(la.id, { perihal: 'Diubah di B' });
  await b.flush();
  await a.refresh({ force: true });
  assert.strictEqual(a.get(la.id).perihal, 'Diubah di B');

  await a.remove(lb.id);
  await a.flush();
  await b.refresh({ force: true });
  assert.strictEqual(b.get(lb.id), null);
  await b.update(la.id, { keterangan: 'x' }); await b.flush();
  await a.refresh({ force: true });
  assert.strictEqual(a.get(lb.id), null, 'surat terhapus tidak hidup lagi');

  // Pengguna yang ditambah di A bisa login di B.
  await a.addUser({ username: 'sari', role: 'staf', password: 'sari123' });
  await a.flush();
  await b.refresh({ force: true });
  assert.ok(b.checkLogin('sari', 'sari123'));
});

test('pengingat tenggat hanya dikirim sekali per hari', async () => {
  const { formatReminder } = require('../src/reminders');
  const r = await req('/api/letters', { method: 'POST', body: letterForm({ nomor: 'T-1', perihal: 'Batas besok', tenggat: addDays(localDate(), 1) }) });
  assert.strictEqual(r.status, 201);
  const items = await store.claimReminder('2099-01-01');
  assert.ok(items.length >= 1);
  assert.match(formatReminder(items), /Pengingat tenggat/);
  assert.strictEqual(await store.claimReminder('2099-01-01'), null);
});

test('ruang Kerjasama: hanya Admin Kerjasama dan Super Admin yang bisa melihat', async () => {
  for (const [username, role] of [['ks1', 'admin_kerjasama'], ['umum1', 'admin_umum'], ['prodi1', 'admin_prodi']]) {
    const r = await req('/api/users', jsonReq('POST', { username, nama: username, role, password: 'rahasia123' }));
    assert.strictEqual(r.status, 201, await r.clone().text());
    assert.strictEqual((await login(username, 'rahasia123')).status, 200);
  }
  // Admin Kerjasama menambah surat: otomatis masuk ruang Kerjasama dengan nomor agenda sendiri.
  let r = await req('/api/letters', { method: 'POST', body: letterForm({ nomor: 'MOU-1', perihal: 'Nota kesepahaman industri', ruang: 'umum' }) }, 'ks1');
  assert.strictEqual(r.status, 201, await r.clone().text());
  const ks = await r.json();
  assert.strictEqual(ks.ruang, 'kerjasama');
  assert.match(ks.agenda, /^KS-SM\/0001\//);
  // Keterangan di Telegram minimal (tanpa perihal).
  const msg = [...tg.state.messages.values()].find((m) => m.caption && m.caption.includes(ks.id));
  assert.ok(msg && /#KERJASAMA/.test(msg.caption) && !/kesepahaman/.test(msg.caption));

  // Admin Kerjasama hanya melihat ruangnya.
  let items = (await (await req('/api/letters', {}, 'ks1')).json()).items;
  assert.ok(items.length === 1 && items[0].id === ks.id);
  assert.strictEqual((await (await req('/api/stats', {}, 'ks1')).json()).total, 1);

  // Peran lain (termasuk Admin biasa) tidak bisa melihat surat Kerjasama sama sekali.
  for (const u of ['umum1', 'prodi1', 'budi']) {
    if (!cookies[u]) continue;
    items = (await (await req('/api/letters?q=kesepahaman', {}, u)).json()).items;
    assert.strictEqual(items.length, 0, u);
    assert.strictEqual((await req(`/api/letters/${ks.id}`, {}, u)).status, 404, u);
    assert.strictEqual((await req(`/api/letters/${ks.id}/files/${ks.files[0].id}`, {}, u)).status, 404, u);
    assert.strictEqual((await req(`/cetak/disposisi/${ks.id}`, {}, u)).status, 404, u);
    assert.strictEqual((await req(`/api/letters/${ks.id}`, jsonReq('PUT', { status: 'selesai' }), u)).status, 404, u);
  }
  const umumList = (await (await req('/api/letters', {}, 'umum1')).json()).items;
  assert.ok(umumList.length > 0 && umumList.every((l) => l.ruang === 'umum'));
  // Admin Kerjasama tidak bisa membuka surat ruang umum.
  assert.strictEqual((await req(`/api/letters/${umumList[0].id}`, {}, 'ks1')).status, 404);

  // Super Admin melihat semua, bisa memfilter per ruang, dan memindahkan ruang.
  items = (await (await req('/api/letters?ruang=kerjasama')).json()).items;
  assert.deepStrictEqual(items.map((l) => l.id), [ks.id]);
  assert.ok((await (await req('/api/letters')).json()).items.some((l) => l.id === ks.id));
  r = await req(`/api/letters/${ks.id}`, jsonReq('PUT', { ruang: 'umum' }));
  assert.strictEqual((await r.json()).ruang, 'umum');
  r = await req(`/api/letters/${ks.id}`, jsonReq('PUT', { ruang: 'kerjasama' }));
  assert.strictEqual((await r.json()).ruang, 'kerjasama');
  // Admin Kerjasama tidak bisa memindahkan ruang.
  r = await req(`/api/letters/${ks.id}`, jsonReq('PUT', { ruang: 'umum', perihal: 'Nota kesepahaman industri' }), 'ks1');
  assert.strictEqual((await r.json()).ruang, 'kerjasama');
  // Bot & pengingat tidak menampilkan surat Kerjasama.
  assert.ok(!store.dueSoon(400, 'umum').some((x) => x.letter.id === ks.id));
});

test('pengaturan disposisi & logo: nama pimpinan dan logo tampil di cetakan', async () => {
  const png = `data:image/png;base64,${fs.readFileSync(path.join(__dirname, '..', 'public', 'logo.png')).toString('base64')}`;
  let r = await req('/api/settings', jsonReq('PUT', { namaInstansi: 'PSDKU Contoh\nDi Kabupaten Contoh', disposisiJabatan: 'Koordinator', disposisiNama: 'Nama Pimpinan', disposisiNip: '19800101', logo: png }));
  assert.strictEqual(r.status, 200, await r.clone().text());
  assert.strictEqual((await req('/api/settings', jsonReq('PUT', { logo: 'data:text/html;base64,AAAA' }))).status, 400);
  r = await req('/api/logo', {}, null);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'image/png');
  const c = await (await req('/api/config', {}, null)).json();
  assert.match(c.namaInstansi, /PSDKU Contoh/);
  const l = (await (await req('/api/letters')).json()).items.find((x) => x.ruang === 'umum');
  const html = await (await req(`/cetak/disposisi/${l.id}`)).text();
  assert.match(html, /src="\/api\/logo"/);
  assert.match(html, /PSDKU Contoh<br>Di Kabupaten Contoh/);
  assert.match(html, /Koordinator,/);
  assert.match(html, /Nama Pimpinan/);
  assert.match(html, /NIP 19800101/);
  await req('/api/settings', jsonReq('PUT', { logo: '' }));
});

test('No urut: mulai dari 1 tiap tahun dan nomor surat terhapus dipakai lagi', async () => {
  const add = async (o) => { const r = await req('/api/letters', { method: 'POST', body: letterForm({ nomor: 'X', perihal: 'Uji nomor', ...o }) }); assert.strictEqual(r.status, 201, await r.clone().text()); return r.json(); };
  const a = await add({ tanggal: '2031-03-01', tanggalDiterima: '2031-03-02' });
  const b = await add({ tanggal: '2031-03-05', tanggalDiterima: '2031-03-05' });
  assert.deepStrictEqual([a.no, b.no, a.tahun], [1, 2, '2031']);
  // Surat bertanggal Desember tetapi diterima Januari masuk nomor urut tahun diterima.
  const c = await add({ tanggal: '2031-12-30', tanggalDiterima: '2032-01-02' });
  assert.deepStrictEqual([c.no, c.tahun], [1, '2032']);
  // Hapus No 1 → surat berikutnya mengisi No 1 lagi.
  assert.strictEqual((await req(`/api/letters/${a.id}`, { method: 'DELETE' })).status, 200);
  const d = await add({ tanggal: '2031-04-01', tanggalDiterima: '2031-04-01' });
  assert.strictEqual(d.no, 1);
  const e = await add({ tanggal: '2031-04-02', tanggalDiterima: '2031-04-02' });
  assert.strictEqual(e.no, 3);
  // Nomor surat keluar otomatis juga mulai dari 1 tiap tahun dan mengisi nomor yang kosong.
  const k1 = await add({ jenis: 'keluar', nomor: '', nomorOtomatis: '1', tanggal: '2033-01-10', klasifikasi: 'UND' });
  const k2 = await add({ jenis: 'keluar', nomor: '', nomorOtomatis: '1', tanggal: '2033-01-11', klasifikasi: 'UND' });
  assert.deepStrictEqual([k1.no, k1.nomorUrut, k2.nomorUrut], [1, 1, 2]);
  await req(`/api/letters/${k1.id}`, { method: 'DELETE' });
  const k3 = await add({ jenis: 'keluar', nomor: '', nomorOtomatis: '1', tanggal: '2033-02-01', klasifikasi: 'UND' });
  assert.deepStrictEqual([k3.no, k3.nomorUrut], [1, 1]);
  const k4 = await add({ jenis: 'keluar', nomor: '', nomorOtomatis: '1', tanggal: '2034-01-02', klasifikasi: 'UND' });
  assert.deepStrictEqual([k4.no, k4.nomorUrut], [1, 1]);
  // Nama pencatat ikut di daftar.
  const items = (await (await req('/api/letters?q=Uji nomor')).json()).items;
  assert.ok(items.every((l) => l.pencatat === 'admin'));
});
