'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const fmtDate = (d) => { if (!d) return '-'; const [y, m, dd] = d.split('-'); return `${Number(dd)} ${BULAN[Number(m) - 1]} ${y}`; };
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '-');
  const fmtSize = (b) => !b ? '-' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;
  const today = () => { const n = new Date(); return new Date(n - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const ROLE_LABEL = { superadmin: 'Super Admin', admin: 'Admin', admin_umum: 'Admin Umum', admin_prodi: 'Admin Prodi', admin_kerjasama: 'Admin Kerjasama', staf: 'Staf', pimpinan: 'Pimpinan', pegawai: 'Pegawai' };
  const RANK = { superadmin: 3, admin: 2, admin_umum: 1, admin_prodi: 1, admin_kerjasama: 1, staf: 1, pimpinan: 1, pegawai: 0 };
  const UNIT = ['admin_umum', 'admin_prodi', 'admin_kerjasama'];
  const CAN = {
    tulis: ['superadmin', 'admin', ...UNIT, 'staf'], disposisi: ['superadmin', 'admin', ...UNIT, 'staf', 'pimpinan'],
    kelola: ['superadmin', 'admin'], awasi: ['superadmin'], lihat: ['superadmin', 'admin', ...UNIT, 'staf', 'pimpinan'],
    cutiPutus: ['superadmin', 'admin', 'pimpinan'],
  };

  const state = { me: null, jenis: '', ruang: '', items: [], current: null, currentFile: null, editing: null, version: null, statsTimer: null, settings: {} };
  const isSuper = () => state.me && state.me.role === 'superadmin';
  const can = (perm) => state.me && CAN[perm].includes(state.me.role);

  async function api(path, opts = {}) {
    const res = await fetch(`/api${path}`, { credentials: 'same-origin', ...opts });
    let data = null;
    try { data = await res.json(); } catch { /* kosong */ }
    if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('Sesi berakhir, silakan login lagi'); }
    if (!res.ok) throw new Error((data && data.error) || `Gagal (HTTP ${res.status})`);
    return data;
  }
  const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  let toastTimer;
  function toast(msg, err = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast${err ? ' err' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), err ? 6000 : 3000);
  }

  // ---------- login ----------
  async function loadLoginInfo() {
    try {
      const c = await (await fetch('/api/config')).json();
      setInstansi($('#login-instansi'), c.namaInstansi);
      if (c.versi) $('#about-versi').textContent = `Versi ${c.versi}`;
      if (c.pembaruan === 'otomatis' && !state.updMulai) { state.updMulai = true; cekPembaruan(); }
      if (c.versi) $('#side-versi').textContent = `Versi ${c.versi}${c.pembaruan === 'otomatis' ? ' · pembaruan otomatis' : c.pembaruan === 'portable' ? ' · portable' : ''}`;
      $('#login-instansi').classList.toggle('hidden', !c.namaInstansi);
    } catch { /* abaikan */ }
  }
  // Nama instansi bisa beberapa baris; ditampilkan rata tengah.
  function setInstansi(el, nama) {
    el.innerHTML = String(nama || '').split(/\r?\n/).map(esc).join('<br>');
  }
  function refreshLogos() {
    const v = encodeURIComponent(state.settings.updatedAt || Date.now());
    $$('img[src^="/api/logo"]').forEach((img) => { img.src = `/api/logo?v=${v}`; });
  }

  function showLogin() {
    state.me = null;
    closeMenu();
    loadLoginInfo();
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
    $$('dialog[open]').forEach((d) => d.close());
  }
  async function showApp(user) {
    state.me = user;
    if (user.gantiPassword) {
      $('#login-view').classList.add('hidden');
      $('#app-view').classList.remove('hidden');
      await wajibGantiPassword();
      user.gantiPassword = false;
    }
    idle.reset();
    loadLoginInfo();
    try { state.petugasCuti = !!(await api('/me')).petugasCuti; } catch { state.petugasCuti = false; }
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#user-name').textContent = user.nama || user.username;
    $('#user-role').textContent = ROLE_LABEL[user.role] || user.role;
    $('#side-user-name').textContent = user.nama || user.username;
    $('#side-user-role').textContent = ROLE_LABEL[user.role] || user.role;
    $('#side-avatar').textContent = String(user.nama || user.username).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    $('#user-role').className = `badge role${user.role === 'superadmin' ? ' super' : user.role === 'admin_kerjasama' ? ' ks' : ''}`;
    $$('[data-perm]').forEach((el) => el.classList.toggle('hidden', !can(el.dataset.perm)));
    $('#side-ruang').classList.toggle('hidden', !isSuper());
    const penyetuju = ['superadmin', 'admin', 'pimpinan', 'admin_kerjasama'].includes(user.role);
    $('#nav-setuju').classList.toggle('hidden', !penyetuju);
    $('#st-setuju-card').classList.toggle('hidden', !penyetuju);
    $('#tg-btn').classList.toggle('hidden', !can('lihat'));
    $('#sampah-btn').classList.toggle('hidden', !['superadmin', 'admin', 'admin_kerjasama', 'admin_umum', 'admin_prodi'].includes(user.role));
    $('#notif-panel').classList.add('hidden');
    loadNotif().catch(() => {});
    $('#side-surat-title').textContent = user.role === 'admin_kerjasama' ? 'Surat Kerjasama' : 'Surat';
    state.ruang = ''; state.jenis = ''; state.page = 1;
    // Filter dari sesi akun sebelumnya tidak terbawa.
    for (const el of $('#filter-form').elements) if (el.name) el.value = '';
    $$('.stat').forEach((x) => x.classList.remove('active'));
    $$('.tab[data-jenis]').forEach((x) => x.classList.toggle('active', x.dataset.jenis === ''));
    state.kategori = '';
    $$('.tab[data-kategori]').forEach((x) => x.classList.toggle('active', x.dataset.kategori === ''));
    $('#tabs-ks').classList.toggle('hidden', user.role !== 'admin_kerjasama');
    $('#tabs-ks').previousElementSibling.classList.toggle('hidden', user.role === 'admin_kerjasama');
    $('#thead-ks').classList.toggle('hidden', user.role !== 'admin_kerjasama');
    // Admin Kerjasama: filter "sifat" diganti MOU/PKS.
    $('#filter-sifat').classList.toggle('hidden', user.role === 'admin_kerjasama');
    $('#filter-kategori').classList.toggle('hidden', user.role !== 'admin_kerjasama');
    $('#filter-kategori').value = '';
    $('#filter-berlaku').classList.toggle('hidden', user.role !== 'admin_kerjasama');
    $('#filter-status').classList.toggle('hidden', user.role === 'admin_kerjasama');
    $('.c-tenggat .stat-label').textContent = user.role === 'admin_kerjasama' ? 'Segera habis' : 'Tenggat ≤ 3 hari';
    $('.c-tenggat .stat-label').title = user.role === 'admin_kerjasama' ? 'Masa berlaku MOU/PKS habis dalam 30 hari' : 'Tenggat dalam 3 hari';
    state.sort = null; markSort();
    $('#thead-umum').classList.toggle('hidden', user.role === 'admin_kerjasama');
    const jam = new Date().getHours();
    const sapa = jam < 11 ? 'Selamat pagi' : jam < 15 ? 'Selamat siang' : jam < 18 ? 'Selamat sore' : 'Selamat malam';
    $('#hero-greet').textContent = `${sapa}, ${user.nama || user.username} 👋`;
    $('#hero-date').textContent = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    $('#hero-sub').textContent = user.role === 'admin_kerjasama' ? 'Ruang surat Kerjasama. Hanya Anda dan Super Admin yang bisa melihat surat di sini.' : 'Arsip surat masuk & keluar, tersimpan aman di Telegram.';
    $('#cuti-tab-all').closest('.tabs').classList.toggle('hidden', !seeAllCuti());
    cutiState.scope = seeAllCuti() ? 'semua' : 'saya';
    $$('#cuti-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.scope === cutiState.scope));
    await loadSettings();
    if (can('lihat')) {
      await Promise.all([loadLetters(), loadStats()]);
      showView(state.view === 'cuti' ? 'cuti' : 'surat');
    } else {
      pollCuti();
      showView('cuti');
    }
  }
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-error').textContent = '';
    try {
      const r = await api('/login', json('POST', Object.fromEntries(new FormData(e.target))));
      e.target.reset();
      await showApp(r.user);
    } catch (err) { $('#login-error').textContent = err.message; }
  });
  $('#pw-toggle').addEventListener('click', () => {
    const i = $('#login-form input[name=password]');
    i.type = i.type === 'password' ? 'text' : 'password';
    $('#pw-toggle').textContent = i.type === 'password' ? 'LIHAT' : 'SEMBUNYI';
  });
  const keluar = async () => { await api('/logout', { method: 'POST' }).catch(() => {}); showLogin(); };

  // Keluar otomatis setelah 30 menit tanpa aktivitas (mouse, keyboard, sentuh).
  const IDLE_MS = 30 * 60 * 1000;
  const idle = {
    last: Date.now(),
    reset() { idle.last = Date.now(); },
  };
  ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach((ev) => window.addEventListener(ev, () => { idle.last = Date.now(); }, { passive: true, capture: true }));
  setInterval(async () => {
    if (!state.me || Date.now() - idle.last < IDLE_MS) return;
    await keluar();
    $('#login-error').textContent = 'Anda keluar otomatis karena tidak ada aktivitas selama 30 menit.';
  }, 20000);

  // Password sementara dari admin: wajib diganti sebelum memakai aplikasi.
  function wajibGantiPassword() {
    return new Promise((resolve) => {
      const d = $('#password-dialog');
      $('#password-form').reset();
      $('#password-error').textContent = '';
      $('#password-title').textContent = 'Buat password baru';
      $('#password-lama-label').textContent = 'Password sementara dari admin';
      $('#password-note').classList.remove('hidden');
      $('#password-batal').textContent = 'Keluar';
      d.dataset.wajib = '1';
      d._selesai = resolve;
      d.showModal();
    });
  }
  $('#password-dialog').addEventListener('cancel', (e) => { if (e.target.dataset.wajib) e.preventDefault(); });
  $('#password-batal').addEventListener('click', (e) => {
    const d = $('#password-dialog');
    if (!d.dataset.wajib) return;
    e.stopImmediatePropagation();
    delete d.dataset.wajib; d.close(); keluar();
  }, true);

  $('#logout-btn').addEventListener('click', () => tanyaKeluar());
  // Konfirmasi keluar (dialog sendiri, bukan kotak bawaan).
  const tanyaKeluar = () => {
    $('#logout-who').textContent = state.me ? `${state.me.nama || state.me.username} · ${ROLE_LABEL[state.me.role] || state.me.role}` : '';
    $('#logout-dialog').showModal();
  };
  $('#logout-top').addEventListener('click', tanyaKeluar);
  $('#logout-yes').addEventListener('click', () => { $('#logout-dialog').close(); keluar(); });

  async function loadSettings() {
    const before = state.settings.updatedAt;
    state.settings = await api('/settings');
    const nama = state.settings.namaInstansi || '';
    $('#brand-name').textContent = nama.replace(/\s*\r?\n\s*/g, ' ') || 'Sistem Persuratan';
    setInstansi($('#side-instansi'), nama || 'Sistem Persuratan');
    document.title = nama ? `Persuratan · ${nama.replace(/\s*\r?\n\s*/g, ' ')}` : 'Sistem Persuratan';
    if (before !== state.settings.updatedAt) refreshLogos();
  }

  // ---------- menu samping ----------
  const side = $('#side-menu');
  function openMenu() {
    side.classList.add('open'); side.setAttribute('aria-hidden', 'false');
    $('#side-backdrop').classList.remove('hidden'); $('#menu-btn').setAttribute('aria-expanded', 'true');
  }
  function closeMenu() {
    side.classList.remove('open'); side.setAttribute('aria-hidden', 'true');
    $('#side-backdrop').classList.add('hidden'); $('#menu-btn').setAttribute('aria-expanded', 'false');
  }
  $('#menu-btn').addEventListener('click', () => (side.classList.contains('open') ? closeMenu() : openMenu()));
  $('#side-backdrop').addEventListener('click', closeMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && side.classList.contains('open')) closeMenu(); });
  side.addEventListener('click', (e) => { if (e.target.closest('.side-item')) closeMenu(); });
  function markMenu() {
    $$('.side-item').forEach((b) => b.classList.remove('active'));
    const untuk = $('#filter-form').untukSaya.value === '1';
    if (state.view === 'cuti') $('#nav-cuti').classList.add('active');
    else if (state.view === 'statistik') $('#nav-statistik').classList.add('active');
    else if (untuk) $('#nav-untuk').classList.add('active');
    else if ($('#filter-form').konsep.value) $('#nav-setuju').classList.add('active');
    else {
      const j = $(`.side-item[data-menu-jenis="${state.jenis}"]`); if (j) j.classList.add('active');
      if (isSuper()) { const r = $(`.side-item[data-menu-ruang="${state.ruang}"]`); if (r) r.classList.add('active'); }
    }
    const ruangLabel = { umum: 'Ruang Umum', kerjasama: 'Ruang Kerjasama' }[state.ruang];
    const jenisLabel = { masuk: 'Surat Masuk', keluar: 'Surat Keluar' }[state.jenis] || 'Semua Surat';
    $('#view-title').textContent = state.view === 'cuti' ? 'Surat Cuti' : state.view === 'statistik' ? 'Statistik Surat'
      : `${state.me && state.me.role === 'admin_kerjasama' ? 'Kerjasama · ' : ''}${jenisLabel}${ruangLabel ? ` · ${ruangLabel}` : ''}`;
  }
  $$('[data-menu-jenis]').forEach((b) => b.addEventListener('click', () => {
    $('#filter-form').untukSaya.value = ''; $('#filter-form').konsep.value = '';
    setTab(b.dataset.menuJenis); showView('surat'); reload();
  }));
  $('#nav-untuk').addEventListener('click', () => {
    const f = $('#filter-form'); f.reset(); f.untukSaya.value = '1'; setTab(''); showView('surat');
  });
  $('#nav-setuju').addEventListener('click', () => {
    const f = $('#filter-form'); f.reset(); f.konsep.value = 'menunggu'; setTab(''); showView('surat');
  });
  $$('[data-menu-ruang]').forEach((b) => b.addEventListener('click', () => {
    state.ruang = b.dataset.menuRuang; showView('surat'); reload(); loadStats().catch(() => {});
  }));

  // ---------- daftar ----------
  function filterParams() {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData($('#filter-form'))) if (v) p.set(k, v);
    if (state.jenis) p.set('jenis', state.jenis);
    if (state.kategori && isKs()) p.set('kategori', state.kategori);
    if (state.ruang && isSuper()) p.set('ruang', state.ruang);
    return p;
  }

  async function loadLetters() {
    const { items } = await api(`/letters?${filterParams()}`);
    state.items = items;
    isiFilterNama(items);
    renderTable();
    if (state.current && $('#detail-dialog').open) {
      const fresh = items.find((x) => x.id === state.current.id);
      if (fresh && fresh.updatedAt !== state.current.updatedAt) renderDetail(fresh);
    }
  }

  // Pilihan filter Nama: pencatat surat yang terlihat oleh pengguna ini.
  function isiFilterNama(items) {
    const sel = $('#filter-nama');
    const now = sel.value;
    state.namaPencatat = state.namaPencatat || new Map();
    if (!now) state.namaPencatat.clear();
    for (const l of items) if (l.createdBy) state.namaPencatat.set(l.createdBy.toLowerCase(), l.pencatat || l.createdBy);
    const opts = [...state.namaPencatat.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    sel.innerHTML = '<option value="">Semua nama</option>' + opts.map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
    sel.value = now;
  }

  async function loadStats() {
    const s = await api(`/stats${state.ruang && isSuper() ? `?ruang=${state.ruang}` : ''}`);
    $('#st-total').textContent = s.total;
    $('#st-masuk').textContent = s.masuk;
    $('#st-keluar').textContent = s.keluar;
    $('#st-belum').textContent = s.belumSelesai;
    $('#st-tenggat').textContent = isKs() ? (s.segeraHabis || 0) : s.tenggatDekat;
    renderChart(s.perBulan || []);
    $('#st-untuk').textContent = s.untukSaya || 0;
    $('#st-setuju').textContent = s.menungguPersetujuan || 0;
    $('#nav-setuju-n').textContent = s.menungguPersetujuan || '';
    $('#nav-setuju-n').classList.toggle('hidden', !s.menungguPersetujuan);
    const el = $('#sync-status');
    if (s.dipindah) {
      el.textContent = '⚠ Arsip sudah dipindah ke channel baru'; el.title = `Ke: ${s.dipindah.ke}. Super Admin perlu memilih channel baru di menu Koneksi Telegram.`; el.className = 'sync warn';
    } else if (s.lastSync && s.lastSync.ok === false) {
      el.textContent = '⚠ Sinkron Telegram tertunda'; el.title = s.lastSync.error || ''; el.className = 'sync warn';
    } else if (s.pendingSync) {
      el.textContent = '⟳ Menyinkronkan…'; el.title = ''; el.className = 'sync';
    } else {
      el.textContent = '✓ Tersimpan di Telegram'; el.title = s.lastSync && s.lastSync.at ? `Sinkron terakhir: ${fmtTime(s.lastSync.at)}` : ''; el.className = 'sync';
    }
    // Perubahan dari perangkat lain: muat ulang daftar.
    if (state.version && s.version !== state.version && !$('#letter-dialog').open) {
      loadLetters().catch(() => {});
      loadSettings().catch(() => {});
      if (state.view === 'cuti' && !$('#cuti-dialog').open) loadCuti().catch(() => {});
    }
    state.version = s.version;
    clearTimeout(state.statsTimer);
    state.statsTimer = setTimeout(() => { if (state.me) loadStats().catch(() => {}); }, s.pendingSync ? 3000 : 15000);
  }

  // Grafik batang jumlah surat masuk/keluar per bulan.
  const BLN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  function renderChart(rows) {
    const el = $('#chart-bulan');
    const key = JSON.stringify(rows);
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    const tot = rows.reduce((a, r) => ({ masuk: a.masuk + r.masuk, keluar: a.keluar + r.keluar }), { masuk: 0, keluar: 0 });
    const puncak = rows.reduce((a, r) => (r.masuk + r.keluar > a.masuk + a.keluar ? r : a), rows[0] || { masuk: 0, keluar: 0, bulan: '' });
    const nmBulan = (b) => { const [y, m] = b.split('-'); return `${BLN[Number(m) - 1]} ${y}`; };
    $('#chart-sum').innerHTML = `<div><b>${tot.masuk + tot.keluar}</b><span>Total surat</span></div><div><b class="c-m">${tot.masuk}</b><span>Surat masuk</span></div><div><b class="c-k">${tot.keluar}</b><span>Surat keluar</span></div><div><b>${((tot.masuk + tot.keluar) / 12).toFixed(1).replace('.', ',')}</b><span>Rata-rata per bulan</span></div>${puncak.bulan && puncak.masuk + puncak.keluar ? `<div><b>${nmBulan(puncak.bulan)}</b><span>Bulan tersibuk (${puncak.masuk + puncak.keluar} surat)</span></div>` : ''}`;
    $('#chart-tabel').innerHTML = [...rows].reverse().map((r) => `<tr><td>${nmBulan(r.bulan)}</td><td class="right">${r.masuk}</td><td class="right">${r.keluar}</td><td class="right"><b>${r.masuk + r.keluar}</b></td></tr>`).join('')
      + `<tr class="total"><td><b>Jumlah</b></td><td class="right"><b>${tot.masuk}</b></td><td class="right"><b>${tot.keluar}</b></td><td class="right"><b>${tot.masuk + tot.keluar}</b></td></tr>`;
    const max = Math.max(1, ...rows.map((r) => Math.max(r.masuk, r.keluar)));
    if (!rows.some((r) => r.masuk || r.keluar)) { el.innerHTML = '<p class="muted chart-empty">Belum ada surat dalam 12 bulan terakhir.</p>'; return; }
    el.innerHTML = rows.map((r) => {
      const [y, m] = r.bulan.split('-');
      const h = (n) => `${Math.round((n / max) * 100)}%`;
      return `<div class="bar-col" title="${BLN[Number(m) - 1]} ${y}: ${r.masuk} masuk, ${r.keluar} keluar">
        <div class="bars"><span class="bar masuk" style="height:${h(r.masuk)}">${r.masuk ? `<em>${r.masuk}</em>` : ''}</span><span class="bar keluar" style="height:${h(r.keluar)}">${r.keluar ? `<em>${r.keluar}</em>` : ''}</span></div>
        <span class="bar-lbl">${BLN[Number(m) - 1]}${m === '01' ? ` ${y.slice(2)}` : ''}</span></div>`;
    }).join('');
  }

  // Surat kerjasama (MOU/PKS): tenggat berarti masa berlaku dokumen.
  const isKsLetter = (l) => l.ruang === 'kerjasama';
  function dueLabel(l) {
    if (isKsLetter(l)) {
      if (!l.tenggat) return '';
      const t = today();
      if (l.tenggat < t) return `<div class="due late">⚠ Masa berlaku habis ${esc(fmtDate(l.tenggat))}</div>`;
      if (l.tenggat <= addDays(t, 30)) return `<div class="due soon">⏰ Masa berlaku s/d ${esc(fmtDate(l.tenggat))}</div>`;
      return `<div class="sub">Masa berlaku s/d ${esc(fmtDate(l.tenggat))}</div>`;
    }
    if (!l.tenggat || l.status === 'selesai') return '';
    const t = today();
    if (l.tenggat < t) return `<div class="due late">⚠ Lewat tenggat ${esc(fmtDate(l.tenggat))}</div>`;
    if (l.tenggat <= addDays(t, 3)) return `<div class="due soon">⏰ Tenggat ${esc(fmtDate(l.tenggat))}</div>`;
    return `<div class="sub">Tenggat ${esc(fmtDate(l.tenggat))}</div>`;
  }

  // Jumlah baris per halaman (10/25/50), diingat di perangkat ini.
  const PAGE_SIZES = [10, 25, 50];
  let PAGE_SIZE = PAGE_SIZES.includes(Number(localStorage.getItem('pageSize'))) ? Number(localStorage.getItem('pageSize')) : 10;
  // Warna tetap untuk tiap nama pencatat agar mudah dibedakan.
  const CHIP = [['#e0f2fe', '#075985'], ['#fce7f3', '#9d174d'], ['#dcfce7', '#166534'], ['#fef3c7', '#92400e'], ['#ede9fe', '#5b21b6'],
    ['#ffe4e6', '#9f1239'], ['#ccfbf1', '#115e59'], ['#ffedd5', '#9a3412'], ['#e0e7ff', '#3730a3'], ['#f3e8ff', '#7e22ce'], ['#ecfccb', '#3f6212'], ['#cffafe', '#155e75']];
  function nameChip(label, key) {
    let h = 0;
    for (const ch of String(key || label).toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const [bg, fg] = CHIP[h % CHIP.length];
    const initials = String(label).split(/\s+/).filter(Boolean).slice(-2).map((w) => w[0]).join('').toUpperCase();
    return `<span class="name-chip" style="--bg:${bg};--fg:${fg}"><i>${esc(initials || '?')}</i>${esc(label)}</span>`;
  }
  const isKonsep = (l) => !!(l.persetujuan && l.persetujuan.status !== 'disetujui');
  const noLabel = (l) => (isKonsep(l) ? `Konsep Surat Keluar: ${l.perihal}`
    : `${l.jenis === 'masuk' ? 'Surat Masuk' : 'Surat Keluar'} No. ${l.no ?? l.agenda}${l.tahun ? ` (${l.tahun})` : ''}`);
  const konsepBadge = (l) => (!isKonsep(l) ? ''
    : l.persetujuan.status === 'ditolak' ? '<div><span class="badge st-tolak">Konsep dikembalikan</span></div>' : '<div><span class="badge konsep">Konsep · menunggu</span></div>');

  function renderPager(total) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const pager = $('#pager');
    pager.classList.toggle('hidden', total <= PAGE_SIZES[0]);
    if (total <= PAGE_SIZES[0]) { pager.innerHTML = ''; return; }
    const cur = state.page;
    // Tampilkan halaman pertama, terakhir, dan dua di sekitar halaman aktif.
    const nums = [...new Set([1, pages, cur - 1, cur, cur + 1].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
    const btns = [];
    nums.forEach((n, i) => {
      if (i && n - nums[i - 1] > 1) btns.push('<span class="gap">…</span>');
      btns.push(`<button type="button" data-page="${n}" class="${n === cur ? 'active' : ''}">${n}</button>`);
    });
    const from = (cur - 1) * PAGE_SIZE + 1;
    const sizeSel = `<label class="inline page-size">Tampilkan <select id="page-size">${PAGE_SIZES.map((n) => `<option ${n === PAGE_SIZE ? 'selected' : ''}>${n}</option>`).join('')}</select> per halaman</label>`;
    pager.innerHTML = `<span class="muted">Menampilkan ${from}–${Math.min(total, cur * PAGE_SIZE)} dari ${total} surat</span>${sizeSel}
      <div class="pages"><button type="button" data-page="${cur - 1}" ${cur === 1 ? 'disabled' : ''}>‹ Sebelumnya</button>${btns.join('')}
      <button type="button" data-page="${cur + 1}" ${cur === pages ? 'disabled' : ''}>Berikutnya ›</button></div>`;
  }
  $('#pager').addEventListener('change', (e) => {
    if (e.target.id !== 'page-size') return;
    PAGE_SIZE = Number(e.target.value);
    localStorage.setItem('pageSize', String(PAGE_SIZE));
    state.page = 1;
    renderTable();
  });
  $('#pager').addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b || b.disabled) return;
    state.page = Number(b.dataset.page);
    renderTable();
    $('#letters-view .table-wrap').scrollIntoView({ block: 'start', behavior: 'smooth' });
  });

  function renderTable() {
    const total = state.items.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    state.page = Math.min(Math.max(1, state.page || 1), pages);
    const shown = sortedItems().slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);
    $('#letters-body').innerHTML = isKs() ? shown.map((l) => `
      <tr data-id="${esc(l.id)}" class="${l.batal ? 'is-batal' : ''}">
        <td class="col-no"><b class="no">${esc(l.no ?? (l.persetujuan ? '–' : l.agenda))}</b>${l.batal ? '<div><span class="badge batal">Batal</span></div>' : ''}${konsepBadge(l)}${l.sifat !== 'biasa' ? `<div><span class="badge sifat-${esc(l.sifat)}">${esc(l.sifat)}</span></div>` : ''}</td>
        <td>${l.kategori ? `<span class="badge ks">${esc(KATEGORI_LABEL[l.kategori] || l.kategori)}</span>` : '<span class="muted">-</span>'}</td>
        <td>${esc(l.nomor)}<div class="sub">${esc(fmtDate(l.tanggal))}</div></td>
        <td>${esc(l.pihak)}</td>
        <td>${esc(l.perihal)}<div class="sub">${l.files.length > 1 ? `📎 ${l.files.length} berkas` : ''}${l.disposisi.length ? ` · ➡ ${l.disposisi.length} disposisi` : ''}</div>${dueLabel(l)}</td>
      </tr>`).join('') : shown.map((l) => `
      <tr data-id="${esc(l.id)}" class="${l.batal ? 'is-batal' : ''}">
        <td class="col-no"><b class="no">${esc(l.no ?? (l.persetujuan ? '–' : l.agenda))}</b>${l.batal ? '<div><span class="badge batal">Batal</span></div>' : ''}${konsepBadge(l)}${isSuper() && l.ruang === 'kerjasama' ? '<div><span class="badge ks">Kerjasama</span></div>' : ''}${l.sifat !== 'biasa' ? `<div><span class="badge sifat-${esc(l.sifat)}">${esc(l.sifat)}</span></div>` : ''}</td>
        <td><span class="badge ${esc(l.jenis)}">${l.jenis === 'masuk' ? 'Masuk' : 'Keluar'}</span>${l.kategori ? `<div><span class="badge ks">${esc(KATEGORI_LABEL[l.kategori] || l.kategori)}</span></div>` : ''}</td>
        <td>${esc(l.nomor)}<div class="sub">${esc(fmtDate(l.tanggal))}</div></td>
        <td class="nowrap">${l.jenis === 'masuk' ? esc(fmtDate(l.tanggalDiterima)) : '<span class="muted">-</span>'}</td>
        <td>${esc(l.pihak)}<div class="sub">${l.jenis === 'masuk' ? 'Pengirim' : 'Tujuan'}</div></td>
        <td>${esc(l.perihal)}<div class="sub">${l.files.length > 1 ? `📎 ${l.files.length} berkas` : ''}${l.disposisi.length ? ` · ➡ ${l.disposisi.length} disposisi` : ''}</div>${dueLabel(l)}</td>
        <td>${nameChip(l.pencatat || l.createdBy || '-', l.createdBy)}</td>
      </tr>`).join('');
    renderPager(total);
    const empty = $('#empty');
    empty.classList.toggle('hidden', state.items.length > 0);
    const hasFilter = [...filterParams().keys()].length > 0;
    empty.innerHTML = hasFilter ? 'Tidak ada surat yang cocok.' : can('tulis') ? 'Belum ada surat. Klik <b>+ Tambah Surat</b> untuk mulai mengarsipkan.' : 'Belum ada surat.';
  }

  // Urutkan kolom No, Tanggal, Perihal (klik: naik, klik lagi: turun, klik ketiga: urutan bawaan).
  function sortedItems() {
    const s = state.sort;
    if (!s) return state.items;
    const val = {
      no: (l) => (l.no == null ? Infinity : Number(l.tahun || 0) * 1e6 + Number(l.no)),
      tanggal: (l) => l.tanggal || '',
      perihal: (l) => String(l.perihal || '').toLowerCase(),
    }[s.key];
    const cmp = (a, b) => { const x = val(a); const y = val(b); return typeof x === 'number' ? x - y : x.localeCompare(y, 'id'); };
    return [...state.items].sort((a, b) => cmp(a, b) * s.dir);
  }
  function markSort() {
    $$('th[data-sort]').forEach((th) => {
      const on = state.sort && state.sort.key === th.dataset.sort;
      th.classList.toggle('sorted', !!on);
      th.dataset.dir = on ? (state.sort.dir > 0 ? '▲' : '▼') : '⇅';
      th.title = 'Klik untuk mengurutkan';
    });
  }
  $$('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.sort;
    const s = state.sort;
    state.sort = !s || s.key !== k ? { key: k, dir: 1 } : s.dir === 1 ? { key: k, dir: -1 } : null;
    state.page = 1;
    markSort();
    renderTable();
  }));
  markSort();

  $('#letters-body').addEventListener('click', (e) => {
    if (e.target.closest('[data-stop]')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) openDetail(tr.dataset.id);
  });

  function setTab(jenis) {
    $$('.tab[data-jenis]').forEach((x) => x.classList.toggle('active', x.dataset.jenis === jenis));
    state.jenis = jenis;
    markMenu();
  }
  $$('.tab[data-jenis]').forEach((b) => b.addEventListener('click', () => { setTab(b.dataset.jenis); reload(); }));
  // Admin Kerjasama: tab Semua / MOU / PKS.
  const isKs = () => state.me && state.me.role === 'admin_kerjasama';
  function setKategori(k) {
    state.kategori = k;
    $('#filter-kategori').value = k;
    $$('.tab[data-kategori]').forEach((x) => x.classList.toggle('active', x.dataset.kategori === k));
  }
  $$('.tab[data-kategori]').forEach((b) => b.addEventListener('click', () => { setKategori(b.dataset.kategori); reload(); }));
  const KATEGORI_LABEL = { mou: 'MOU', pks: 'PKS' };
  const reload = () => { state.page = 1; return loadLetters().catch((e) => toast(e.message, true)); };

  // Kartu statistik sebagai filter cepat.
  $$('.stat').forEach((b) => b.addEventListener('click', () => {
    const f = $('#filter-form');
    f.reset();
    const q = b.dataset.quick;
    setTab(q === 'masuk' || q === 'keluar' ? q : '');
    if (q === 'belum') f.status.value = 'belum';
    f.tenggat.value = q === 'tenggat' && !isKs() ? '1' : '';
    f.berlaku.value = q === 'tenggat' && isKs() ? 'segera' : '';
    f.untukSaya.value = q === 'untuk' ? '1' : '';
    f.konsep.value = q === 'setuju' ? 'menunggu' : '';
    $$('.stat').forEach((x) => x.classList.toggle('active', x === b && q !== ''));
    reload();
  }));

  let searchTimer;
  $('#filter-form').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(reload, 250); });
  // Filter tanggal berada di sebelah Ekspor CSV (tetap bagian dari form filter).
  $$('.toolbar-actions input[form=filter-form]').forEach((el) => el.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(reload, 250); }));
  $('#filter-kategori').addEventListener('change', (e) => { setKategori(e.target.value); reload(); });
  $('#filter-form').addEventListener('submit', (e) => e.preventDefault());
  $('#filter-form').addEventListener('reset', (e) => { e.target.tenggat.value = ''; e.target.untukSaya.value = ''; e.target.konsep.value = ''; $$('.stat').forEach((x) => x.classList.remove('active')); setTimeout(reload, 0); });
  $('#export-btn').addEventListener('click', () => { window.location.href = `/api/letters/export.csv?${filterParams()}`; });

  // ---------- form surat ----------
  const dlg = $('#letter-dialog');
  const form = $('#letter-form');
  async function updateAutoPreview() {
    if (!form.nomorOtomatis.checked) { $('#auto-preview').textContent = ''; return; }
    try {
      const r = await api(`/nomor-baru?${new URLSearchParams({ tanggal: form.tanggal.value, kode: form.klasifikasi.value, ruang: form.ruang.value })}`);
      $('#auto-preview').textContent = `→ ${r.nomor}`;
    } catch { /* abaikan */ }
  }
  function syncFormLabels() {
    const masuk = form.jenis.value === 'masuk';
    const ks = form.ruang.value === 'kerjasama' || isKs();
    $('#pihak-label').textContent = ks ? 'Mitra kerjasama' : masuk ? 'Pengirim' : 'Tujuan / penerima';
    $('#tenggat-label').textContent = ks ? 'Masa berlaku sampai' : 'Tenggat / batas tindak lanjut';
    $('#diterima-wrap').classList.toggle('hidden', !masuk);
    $('#kategori-wrap').classList.toggle('hidden', form.ruang.value !== 'kerjasama' && !isKs());
    $('#sifat-wrap').classList.toggle('hidden', isKs());
    $('#auto-wrap').classList.toggle('hidden', masuk || !!state.editing);
    $('#konsep-wrap').classList.toggle('hidden', masuk || !!state.editing);
    if (masuk) { form.nomorOtomatis.checked = false; form.konsep.checked = false; }
    form.nomor.disabled = form.nomorOtomatis.checked;
    form.nomor.required = !form.nomorOtomatis.checked && !form.konsep.checked;
    $('#save-btn').textContent = form.konsep.checked ? 'Ajukan konsep' : 'Simpan';
    updateAutoPreview();
  }
  form.jenis.addEventListener('change', syncFormLabels);
  form.nomorOtomatis.addEventListener('change', syncFormLabels);
  form.konsep.addEventListener('change', syncFormLabels);
  form.tanggal.addEventListener('change', updateAutoPreview);
  form.ruang.addEventListener('change', () => { syncFormLabels(); });
  form.klasifikasi.addEventListener('input', () => { clearTimeout(form._t); form._t = setTimeout(updateAutoPreview, 300); });

  // Peringatan bila nomor surat sudah pernah dicatat.
  async function cekNomorGanda() {
    const el = $('#nomor-ganda');
    const nomor = form.nomor.value.trim();
    state.nomorGanda = 0;
    if (!nomor || form.nomorOtomatis.checked) { el.classList.add('hidden'); return; }
    try {
      const p = new URLSearchParams({ nomor, jenis: form.jenis.value, ruang: form.ruang.value || 'umum' });
      if (state.editing) p.set('kecuali', state.editing.id);
      const r = await api(`/letters/cek-nomor?${p}`);
      if (form.nomor.value.trim() !== nomor) return;
      state.nomorGanda = r.jumlah;
      if (!r.jumlah) { el.classList.add('hidden'); return; }
      const daftar = r.surat.map((s) => `<b>${esc(s.agenda)}</b> ${esc(s.perihal)} (${esc(fmtDate(s.tanggal))})`).join('; ');
      el.innerHTML = `⚠ Nomor surat ini sudah dipakai ${r.jumlah} surat lain${daftar ? `: ${daftar}` : ''}. Periksa lagi agar tidak tercatat dua kali.`;
      el.classList.remove('hidden');
    } catch { el.classList.add('hidden'); }
  }
  form.nomor.addEventListener('input', () => { clearTimeout(form._n); form._n = setTimeout(cekNomorGanda, 400); });
  form.jenis.addEventListener('change', cekNomorGanda);

  // Seret & lepas berkas ke formulir surat.
  function showFileNames() {
    const files = [...form.berkas.files];
    $('#file-names').innerHTML = files.map((f) => `<span>📄 ${esc(f.name)}</span>`).join('');
  }
  form.berkas.addEventListener('change', showFileNames);
  const fw = $('#file-wrap');
  const hasFiles = (e) => [...(e.dataTransfer && e.dataTransfer.types) || []].includes('Files');
  fw.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); fw.classList.add('drop-on'); });
  fw.addEventListener('dragleave', () => fw.classList.remove('drop-on'));
  fw.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    fw.classList.remove('drop-on');
    const dt = new DataTransfer();
    for (const f of form.berkas.files) dt.items.add(f);
    for (const f of e.dataTransfer.files) dt.items.add(f);
    form.berkas.files = dt.files;
    showFileNames();
  });

  function openForm(letter = null) {
    state.editing = letter;
    form.reset();
    $('#nomor-ganda').classList.add('hidden'); state.nomorGanda = 0; $('#file-names').innerHTML = '';
    $('#form-error').textContent = '';
    $('#dialog-title').textContent = letter ? `Ubah ${noLabel(letter)}` : 'Tambah Surat';
    $('#file-wrap').classList.toggle('hidden', !!letter);
    $('#status-wrap').classList.toggle('hidden', !letter);
    form.berkas.required = !letter;
    $('#ruang-wrap').classList.toggle('hidden', !isSuper());
    $('#unit-wrap').classList.toggle('hidden', !(letter && can('kelola')));
    form.unit.value = letter ? letter.unit || '' : '';
    form.ruang.value = letter ? letter.ruang || 'umum' : state.ruang || 'umum';
    if (letter) {
      form.kategori.value = letter.kategori || '';
      // Pilihan "Rahasia" sudah dihapus; hanya muncul untuk surat lama yang memang rahasia.
      const rh = form.sifat.querySelector('option[value=rahasia]');
      if (letter.sifat === 'rahasia' && !rh) form.sifat.insertAdjacentHTML('beforeend', '<option value="rahasia">Rahasia</option>');
      if (letter.sifat !== 'rahasia' && rh) rh.remove();
      for (const k of ['jenis', 'sifat', 'nomor', 'tanggal', 'tanggalDiterima', 'pihak', 'perihal', 'klasifikasi', 'keterangan', 'tenggat', 'status']) form[k].value = letter[k] || '';
    } else {
      const rh = form.sifat.querySelector('option[value=rahasia]');
      if (rh) rh.remove();
      form.jenis.value = state.jenis || 'masuk';
      form.kategori.value = isKs() ? state.kategori || '' : '';
      form.tanggal.value = today();
      if (form.jenis.value === 'masuk') form.tanggalDiterima.value = today();
    }
    syncFormLabels();
    dlg.showModal();
    if (letter) cekNomorGanda();
  }
  $('#add-btn').addEventListener('click', () => openForm());
  $('#hero-add').addEventListener('click', () => openForm());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.nomorGanda && !form.nomorOtomatis.checked && !confirm(`Nomor surat "${form.nomor.value.trim()}" sudah dipakai ${state.nomorGanda} surat lain. Tetap simpan?`)) return;
    const btn = $('#save-btn');
    btn.disabled = true; btn.textContent = state.editing ? 'Menyimpan…' : 'Mengunggah ke Telegram…';
    $('#form-error').textContent = '';
    try {
      if (state.editing) {
        const fd = new FormData(form); fd.delete('berkas'); fd.delete('nomorOtomatis');
        if (!isSuper()) fd.delete('ruang');
        if (!can('kelola')) fd.delete('unit');
        const l = await api(`/letters/${encodeURIComponent(state.editing.id)}`, json('PUT', Object.fromEntries(fd)));
        toast('Perubahan disimpan');
        if ($('#detail-dialog').open) renderDetail(l);
      } else {
        const fd = new FormData(form);
        if (!isSuper()) fd.delete('ruang');
        fd.delete('unit');
        if (form.nomorOtomatis.checked) fd.set('nomor', '');
        const created = await api('/letters', { method: 'POST', body: fd });
        toast(isKonsep(created) ? 'Konsep diajukan. No. urut & nomor surat terbit setelah disetujui Pimpinan.'
          : `Tersimpan: ${noLabel(created)}${form.nomorOtomatis.checked ? `, nomor ${created.nomor}` : ''}`);
      }
      dlg.close();
      await Promise.all([loadLetters(), loadStats()]);
    } catch (err) {
      $('#form-error').textContent = err.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Simpan';
    }
  });

  // ---------- detail ----------
  const ddlg = $('#detail-dialog');
  async function openDetail(id) {
    let l = state.items.find((x) => x.id === id);
    try { l = await api(`/letters/${encodeURIComponent(id)}`); } catch { /* pakai data daftar */ }
    if (!l) return;
    state.currentFile = null;
    renderDetail(l);
    ddlg.showModal();
    // Disposisi untuk saya yang belum dibaca: tandai sudah dibaca.
    const me = state.me.username.toLowerCase();
    if (l.disposisi.some((d) => (l.bisa && (l.bisa.untukSaya || []).includes(d.id)) && !(d.dibaca && d.dibaca[me]))) {
      api(`/letters/${encodeURIComponent(id)}/dibaca`, { method: 'POST' }).then((x) => { if (state.current && state.current.id === x.id) renderDetail(x); loadNotif().catch(() => {}); }).catch(() => {});
    }
  }

  function renderDetail(l) {
    state.current = l;
    $('#detail-title').textContent = noLabel(l);
    const statusCtl = CAN.disposisi.includes(state.me.role)
      ? `<select id="status-select">${['baru', 'diproses', 'selesai'].map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select>`
      : esc(l.status);
    const rows = [
      ['No. urut', isKonsep(l) ? '<span class="muted">terbit setelah konsep disetujui</span>' : esc(`${l.no ?? l.agenda}${l.tahun ? ` / ${l.tahun}` : ''}`)], ['Nomor surat', esc(l.nomor)], ['Tanggal surat', esc(fmtDate(l.tanggal))],
      ...(isKsLetter(l) ? [['Mitra kerjasama', esc(l.pihak)]] : l.jenis === 'masuk' ? [['Pengirim', esc(l.pihak)], ['Tanggal diterima', esc(fmtDate(l.tanggalDiterima))]] : [['Tujuan', esc(l.pihak)]]),
      ...(l.kategori || l.ruang === 'kerjasama' ? [['Jenis dokumen', esc(KATEGORI_LABEL[l.kategori] || '-')]] : []),
      ['Perihal', esc(l.perihal)], ['Klasifikasi', esc(l.klasifikasi || '-')], ['Sifat', esc(l.sifat)],
      ...(isSuper() ? [['Ruang', l.ruang === 'kerjasama' ? '<span class="badge ks">Ruang Kerjasama</span>' : 'Ruang Umum']] : []),
      ['Status', statusCtl], [isKsLetter(l) ? 'Masa berlaku sampai' : 'Tenggat', `${esc(fmtDate(l.tenggat))}${dueLabel(l)}`],
      ['Keterangan', esc(l.keterangan || '-')],
      ['Dicatat oleh', esc(l.pencatat || l.createdBy || '-')],
    ];
    $('#detail-meta').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
    const sel = $('#status-select');
    if (sel) sel.addEventListener('change', () => act(() => api(`/letters/${encodeURIComponent(l.id)}`, json('PUT', { status: sel.value })), 'Status diperbarui'));

    // lampiran
    if (!state.currentFile || !l.files.some((f) => f.id === state.currentFile)) state.currentFile = l.files[0] && l.files[0].id;
    $('#file-list').innerHTML = l.files.map((f) => `
      <li data-fid="${esc(f.id)}" class="${f.id === state.currentFile ? 'active' : ''}">
        <span class="fname" title="${esc(f.name)}">📄 ${esc(f.name)}</span><span class="muted">${esc(fmtSize(f.size))}</span>
        <a class="btn ghost small" href="${fileUrl(l, f)}" data-stop title="Unduh">⬇</a>
        ${l.bisa && l.bisa.ubah ? `<button class="btn ghost small" data-ganti="${esc(f.id)}" title="Ganti / unggah ulang berkas ini">🔄 Ganti</button>` : ''}
        ${l.bisa && l.bisa.ubah && l.files.length > 1 ? `<button class="x" data-del="${esc(f.id)}" title="Hapus lampiran">✕</button>` : ''}
      </li>`).join('');
    showPreview(l);

    // disposisi
    const canDispo = can('disposisi');
    $('#dispo-list').innerHTML = l.disposisi.length ? l.disposisi.map((d) => `
      <div class="dispo" data-did="${esc(d.id)}">
        <div class="head"><b>➡ ${esc(d.kepada)}</b>${l.bisa && (l.bisa.untukSaya || []).includes(d.id) ? '<span class="badge ks">untuk Anda</span>' : ''}<span class="badge st-${d.status === 'proses' ? 'diproses' : d.status === 'belum' ? 'baru' : 'selesai'}">${esc(d.status)}</span>${l.bisa && (l.bisa.hapusDisposisi || []).includes(d.id) ? '<button type="button" class="x dispo-del" data-ddel title="Hapus disposisi ini (salah tujuan)">✕</button>' : ''}</div>
        <div>${esc(d.instruksi)}</div>
        <div class="meta">oleh ${esc(d.by || '-')} · ${esc(fmtTime(d.at))}${d.batas ? ` · batas ${esc(fmtDate(d.batas))}` : ''}</div>
        <div class="meta baca ${d.dibacaOleh && d.dibacaOleh.length ? 'sudah' : ''}">${d.dibacaOleh && d.dibacaOleh.length ? `✓✓ Dibaca ${d.dibacaOleh.map((x) => `${esc(x.nama)} (${esc(fmtTime(x.at))})`).join(', ')}` : '✓ Belum dibaca'}</div>
        ${d.catatan ? `<div class="meta">Catatan: ${esc(d.catatan)}</div>` : ''}
        ${canDispo ? `<div class="edit">
          <select data-dstatus>${['belum', 'proses', 'selesai'].map((s) => `<option ${s === d.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
          <input data-dnote placeholder="Catatan tindak lanjut" value="${esc(d.catatan)}" maxlength="500">
        </div>` : ''}
      </div>`).join('') : '<p class="muted">Belum ada disposisi.</p>';

    $('#history-list').innerHTML = [...l.history].reverse().slice(0, 30).map((h) =>
      `<li><b>${esc(h.aksi)}</b>${h.detail ? ` (${esc(h.detail)})` : ''} · ${esc(h.by || '-')} · ${esc(fmtTime(h.at))}</li>`).join('') || '<li>-</li>';

    $('#detail-download').href = fileUrl(l, l.files.find((f) => f.id === state.currentFile));
    $('#detail-print').classList.toggle('hidden', l.jenis !== 'masuk' && !l.disposisi.length);
    const bisa = l.bisa || {};
    $('#detail-edit').classList.toggle('hidden', !bisa.ubah);
    $('#detail-delete').classList.toggle('hidden', !bisa.hapus);
    $('#detail-dialog .row-actions').classList.toggle('hidden', !bisa.ubah);
    $('#detail-batal').classList.toggle('hidden', !bisa.ubah || !!l.batal || isKonsep(l));
    $('#detail-pulihkan').classList.toggle('hidden', !bisa.ubah || !l.batal);
    renderAlur(l);
    renderEkspedisi(l);
    loadPenerima(l).catch(() => {});
  }

  // Kotak status di atas detail: surat batal, konsep menunggu/dikembalikan.
  function renderAlur(l) {
    const box = $('#detail-alur');
    const p = l.persetujuan;
    const bisa = l.bisa || {};
    let html = '';
    if (l.batal) {
      html = `<div class="alur-box batal">⛔ <b>Surat ini dibatalkan</b> · ${esc(l.batal.by || '-')} · ${esc(fmtTime(l.batal.at))}<br>Alasan: ${esc(l.batal.alasan)}
        <div class="muted small-note">Nomornya tetap tercatat di buku agenda dan tidak dipakai ulang.</div></div>`;
    } else if (p && p.status === 'menunggu') {
      html = `<div class="alur-box konsep">📝 <b>Konsep menunggu persetujuan Pimpinan.</b> No. urut${l.nomorOtomatis ? ' dan nomor surat' : ''} terbit setelah disetujui.
        ${bisa.setujui ? `<label>Tanggal surat<input type="date" id="ks-tanggal" value="${esc(l.tanggal)}"></label>
          <textarea id="ks-catatan" rows="2" maxlength="500" placeholder="Catatan (wajib bila dikembalikan untuk perbaikan)"></textarea>
          <div class="row"><button type="button" class="btn primary small" id="ks-setuju">✓ Setujui &amp; terbitkan nomor</button>
          <button type="button" class="btn danger small" id="ks-tolak">↩ Kembalikan untuk perbaikan</button></div>` : ''}</div>`;
    } else if (p && p.status === 'ditolak') {
      html = `<div class="alur-box ditolak">↩ <b>Konsep dikembalikan</b> oleh ${esc(p.oleh || '-')} · ${esc(fmtTime(p.at))}<br>Catatan: ${esc(p.catatan || '-')}
        ${bisa.ubah ? '<div class="row"><span class="muted">Perbaiki dengan tombol Ubah / ganti lampiran, lalu:</span><button type="button" class="btn primary small" id="ks-ulang">Ajukan ulang</button></div>' : ''}</div>`;
    } else if (p && p.status === 'disetujui') {
      html = `<div class="alur-box" style="background:#ecfdf5;border:1px solid #86efac">✓ Konsep disetujui ${esc(p.oleh || '')} · ${esc(fmtTime(p.at))}${p.catatan ? `<br>Catatan: ${esc(p.catatan)}` : ''}</div>`;
    }
    box.innerHTML = html;
    const putus = (setuju) => act(() => api(`/letters/${encodeURIComponent(l.id)}/persetujuan`, json('POST', { setuju, catatan: $('#ks-catatan').value, tanggal: $('#ks-tanggal').value })),
      setuju ? 'Konsep disetujui, nomor surat terbit' : 'Konsep dikembalikan ke pencatat');
    if ($('#ks-setuju')) $('#ks-setuju').addEventListener('click', () => putus(true));
    if ($('#ks-tolak')) $('#ks-tolak').addEventListener('click', () => putus(false));
    if ($('#ks-ulang')) $('#ks-ulang').addEventListener('click', () => act(() => api(`/letters/${encodeURIComponent(l.id)}/ajukan-ulang`, { method: 'POST' }), 'Konsep diajukan ulang'));
  }

  const CARA = { langsung: 'Diantar langsung', kurir: 'Kurir', pos: 'Pos', ekspedisi: 'Jasa ekspedisi', email: 'Email', lainnya: 'Lainnya' };
  function renderEkspedisi(l) {
    const show = l.jenis === 'keluar' && !isKonsep(l);
    $('#eksp-wrap').classList.toggle('hidden', !show);
    if (!show) return;
    const bisa = l.bisa || {};
    const list = l.ekspedisi || [];
    $('#eksp-list').innerHTML = list.length ? list.map((e) => `
      <div class="dispo eksp" data-eid="${esc(e.id)}">
        <div class="head"><b>📦 ${esc(e.penerima)}</b><span class="badge ${e.diterimaOleh ? 'st-selesai' : 'st-diproses'}">${e.diterimaOleh ? 'diterima' : 'dikirim'}</span></div>
        <div class="meta">${esc(fmtDate(e.tanggal))} · ${esc(CARA[e.cara] || e.cara)}${e.resi ? ` · ${esc(e.resi)}` : ''} · dicatat ${esc(e.by || '-')}</div>
        ${e.diterimaOleh ? `<div class="meta">Diterima oleh ${esc(e.diterimaOleh)}${e.tanggalTerima ? `, ${esc(fmtDate(e.tanggalTerima))}` : ''}</div>` : ''}
        ${bisa.kirim ? `<div class="terima"><input data-eterima placeholder="Diterima oleh" value="${esc(e.diterimaOleh)}" maxlength="150"><input data-etgl type="date" value="${esc(e.tanggalTerima)}">
          ${bisa.ubah ? '<button type="button" class="btn ghost small" data-edel title="Hapus catatan pengiriman">✕</button>' : ''}</div>` : ''}
      </div>`).join('') : '<p class="muted">Belum dicatat pengirimannya.</p>';
    const f = $('#eksp-form');
    f.classList.toggle('hidden', !bisa.kirim);
    if (!f.tanggal.value) f.tanggal.value = today();
  }
  $('#eksp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const l = await act(() => api(`/letters/${encodeURIComponent(state.current.id)}/ekspedisi`, json('POST', Object.fromEntries(new FormData(e.target)))), 'Pengiriman dicatat di buku ekspedisi');
    if (l) { e.target.reset(); e.target.tanggal.value = today(); }
  });
  $('#eksp-list').addEventListener('change', (e) => {
    const box = e.target.closest('[data-eid]');
    if (!box) return;
    const body = { diterimaOleh: box.querySelector('[data-eterima]').value, tanggalTerima: box.querySelector('[data-etgl]').value };
    if (body.diterimaOleh && !body.tanggalTerima) body.tanggalTerima = today();
    act(() => api(`/letters/${encodeURIComponent(state.current.id)}/ekspedisi/${encodeURIComponent(box.dataset.eid)}`, json('PUT', body)), 'Data penerimaan disimpan');
  });
  $('#eksp-list').addEventListener('click', (e) => {
    const del = e.target.closest('[data-edel]');
    if (!del || !confirm('Hapus catatan pengiriman ini?')) return;
    act(() => api(`/letters/${encodeURIComponent(state.current.id)}/ekspedisi/${encodeURIComponent(del.closest('[data-eid]').dataset.eid)}`, { method: 'DELETE' }), 'Catatan pengiriman dihapus');
  });
  $('#detail-batal').addEventListener('click', () => {
    const l = state.current;
    $('#batal-form').reset();
    $('#batal-info').textContent = `${noLabel(l)} · ${l.nomor}`;
    $('#batal-dialog').showModal();
  });
  $('#batal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const l = await act(() => api(`/letters/${encodeURIComponent(state.current.id)}/batal`, json('POST', { alasan: e.target.alasan.value })), 'Surat ditandai BATAL');
    if (l) $('#batal-dialog').close();
  });
  $('#detail-pulihkan').addEventListener('click', () => {
    if (!confirm('Cabut pembatalan surat ini?')) return;
    act(() => api(`/letters/${encodeURIComponent(state.current.id)}/pulihkan`, { method: 'POST' }), 'Pembatalan dicabut');
  });

  const fileUrl = (l, f) => (f ? `/api/letters/${encodeURIComponent(l.id)}/files/${encodeURIComponent(f.id)}` : '#');

  function showPreview(l) {
    const f = l.files.find((x) => x.id === state.currentFile);
    const pv = $('#detail-preview');
    if (!f) { pv.innerHTML = ''; return; }
    const url = fileUrl(l, f);
    const key = `${l.id}:${f.id}`;
    if (pv.dataset.key === key) return;
    pv.dataset.key = key;
    if (f.mime === 'application/pdf') pv.innerHTML = `<iframe src="${url}?inline=1" title="Pratinjau surat"></iframe>`;
    else if (/^image\/(png|jpeg|webp)$/.test(f.mime || '')) pv.innerHTML = `<img src="${url}?inline=1" alt="Pratinjau surat">`;
    else pv.innerHTML = '<p class="muted">Pratinjau tidak tersedia untuk jenis berkas ini. Silakan unduh berkas.</p>';
  }

  $('#file-list').addEventListener('click', async (e) => {
    if (e.target.closest('[data-stop]')) return;
    const del = e.target.closest('[data-del]');
    const l = state.current;
    const ganti = e.target.closest('[data-ganti]');
    if (ganti) {
      e.stopPropagation();
      const inp = $('#ganti-file');
      inp.dataset.fid = ganti.dataset.ganti;
      inp.value = '';
      inp.click();
      return;
    }
    if (del) {
      e.stopPropagation();
      const f = l.files.find((x) => x.id === del.dataset.del);
      if (!confirm(`Hapus lampiran "${f.name}"?`)) return;
      return act(() => api(`/letters/${encodeURIComponent(l.id)}/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' }), 'Lampiran dihapus');
    }
    const li = e.target.closest('li[data-fid]');
    if (li) { state.currentFile = li.dataset.fid; renderDetail(l); }
  });

  async function uploadAttachments(input) {
    if (!input.files.length) return;
    const fd = new FormData();
    for (const f of input.files) fd.append('berkas', f);
    toast('Mengunggah lampiran ke Telegram…');
    await act(() => api(`/letters/${encodeURIComponent(state.current.id)}/files`, { method: 'POST', body: fd }), 'Lampiran ditambahkan');
    input.value = '';
  }
  $('#add-file').addEventListener('change', (e) => uploadAttachments(e.target));
  // Seret & lepas berkas ke jendela detail untuk menambah lampiran.
  ddlg.addEventListener('dragover', (e) => {
    if (!hasFiles(e) || !can('tulis') || !state.current) return;
    e.preventDefault();
    ddlg.classList.add('drop-on');
  });
  ddlg.addEventListener('dragleave', (e) => { if (e.target === ddlg || !ddlg.contains(e.relatedTarget)) ddlg.classList.remove('drop-on'); });
  ddlg.addEventListener('drop', (e) => {
    if (!hasFiles(e) || !can('tulis') || !state.current) return;
    e.preventDefault();
    ddlg.classList.remove('drop-on');
    const files = [...e.dataTransfer.files];
    if (files.length && confirm(`Tambahkan ${files.length} berkas sebagai lampiran?\n${files.map((f) => `• ${f.name}`).join('\n')}`)) uploadAttachments({ files, value: '' });
  });
  $('#ganti-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const l = state.current;
    const lama = l.files.find((f) => f.id === e.target.dataset.fid);
    if (!confirm(`Ganti berkas "${lama ? lama.name : ''}" dengan "${file.name}"? Berkas lama akan dihapus dari Telegram.`)) { e.target.value = ''; return; }
    const fd = new FormData();
    fd.append('berkas', file);
    toast('Mengunggah berkas pengganti ke Telegram…');
    const out = await act(() => api(`/letters/${encodeURIComponent(l.id)}/files/${encodeURIComponent(e.target.dataset.fid)}/ganti`, { method: 'POST', body: fd }), 'Berkas surat diganti');
    if (out) { const pv = $('#detail-preview'); pv.dataset.key = ''; state.currentFile = out.files.find((f) => f.name === file.name)?.id || state.currentFile; showPreview(out); }
    e.target.value = '';
  });
  $('#add-photo').addEventListener('change', (e) => uploadAttachments(e.target));

  // Menjalankan aksi pada surat yang sedang dibuka, lalu memperbarui tampilan.
  async function act(fn, okMsg) {
    try {
      const l = await fn();
      if (l && l.id) renderDetail(l);
      if (okMsg) toast(okMsg);
      loadLetters().catch(() => {});
      loadStats().catch(() => {});
      return l;
    } catch (err) { toast(err.message, true); return null; }
  }

  // Pilihan penerima disposisi: akun, unit, atau tulis sendiri.
  let penerimaKey = null;
  async function loadPenerima(l) {
    const key = l.ruang || 'umum';
    if (penerimaKey === key) return;
    const { users, units } = await api(`/penerima?ruang=${encodeURIComponent(key)}`);
    penerimaKey = key;
    $('#dispo-tujuan').innerHTML = '<option value="">— Diteruskan kepada —</option>'
      + (units.length ? `<optgroup label="Unit">${units.map((u) => `<option value="unit:${esc(u)}">Unit ${esc(u)}</option>`).join('')}</optgroup>` : '')
      + `<optgroup label="Akun">${users.filter((u) => u.username !== state.me.username).map((u) => `<option value="user:${esc(u.username)}">${esc(u.nama)}${u.unit ? ` (${esc(u.unit)})` : ''} · ${esc(ROLE_LABEL[u.role] || u.role)}</option>`).join('')}</optgroup>`
      + '<option value="lain">Lainnya (tulis sendiri)…</option>';
  }
  $('#dispo-tujuan').addEventListener('change', () => {
    const lain = $('#dispo-tujuan').value === 'lain';
    $('#dispo-kepada').classList.toggle('hidden', !lain);
    $('#dispo-kepada').required = lain;
    if (lain) $('#dispo-kepada').focus();
  });
  // Instruksi cepat disposisi.
  $('#dispo-chips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    const ta = $('#dispo-form').instruksi;
    const t = b.textContent.trim();
    const cur = ta.value.trim();
    if (!cur.toLowerCase().includes(t.toLowerCase())) ta.value = cur ? `${cur.replace(/[.;,]$/, '')}; ${t.toLowerCase()}` : t;
    ta.focus();
  });

  $('#dispo-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    const t = body.tujuan || '';
    delete body.tujuan;
    if (t.startsWith('user:')) { body.kepadaUser = t.slice(5); body.kepada = ''; }
    else if (t.startsWith('unit:')) { body.kepadaUnit = t.slice(5); body.kepada = ''; }
    const l = await act(() => api(`/letters/${encodeURIComponent(state.current.id)}/disposisi`, json('POST', body)), 'Disposisi ditambahkan');
    if (l) { e.target.reset(); $('#dispo-kepada').classList.add('hidden'); $('#dispo-kepada').required = false; }
  });
  $('#dispo-list').addEventListener('click', (e) => {
    const del = e.target.closest('[data-ddel]');
    if (!del) return;
    const box = del.closest('[data-did]');
    const d = state.current.disposisi.find((x) => x.id === box.dataset.did);
    if (!confirm(`Hapus disposisi kepada "${d ? d.kepada : ''}"? Gunakan ini bila disposisi salah tujuan.`)) return;
    act(() => api(`/letters/${encodeURIComponent(state.current.id)}/disposisi/${encodeURIComponent(box.dataset.did)}`, { method: 'DELETE' }), 'Disposisi dihapus');
  });
  $('#dispo-list').addEventListener('change', (e) => {
    const box = e.target.closest('[data-did]');
    if (!box) return;
    const body = e.target.matches('[data-dstatus]') ? { status: e.target.value } : { catatan: e.target.value };
    act(() => api(`/letters/${encodeURIComponent(state.current.id)}/disposisi/${encodeURIComponent(box.dataset.did)}`, json('PUT', body)), 'Disposisi diperbarui');
  });

  $('#detail-edit').addEventListener('click', () => openForm(state.current));
  $('#detail-print').addEventListener('click', () => window.open(`/cetak/disposisi/${encodeURIComponent(state.current.id)}`, '_blank'));
  $('#detail-delete').addEventListener('click', async () => {
    const l = state.current;
    if (!confirm(`Hapus ${noLabel(l)} (${l.nomor})?\n\nSurat dipindah ke Tempat Sampah dan bisa dipulihkan selama 30 hari.\n\nSaran: untuk surat yang tidak jadi dipakai, gunakan "Batalkan surat" agar nomornya tetap tercatat.`)) return;
    try {
      const r = await api(`/letters/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
      ddlg.close();
      toast(r.warning || 'Surat dipindah ke Tempat Sampah', !!r.warning);
      await Promise.all([loadLetters(), loadStats()]);
    } catch (err) { toast(err.message, true); }
  });
  ddlg.addEventListener('close', () => { const pv = $('#detail-preview'); pv.innerHTML = ''; pv.dataset.key = ''; state.current = null; });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  // ---------- pengguna ----------
  const udlg = $('#users-dialog');
  const isMe = (u) => u.username.toLowerCase() === state.me.username.toLowerCase();
  // Admin biasa tidak bisa mengubah akun Admin/Super Admin lain.
  const locked = (u) => !isMe(u) && state.me.role !== 'superadmin' && RANK[u.role] >= 2;
  const roleOptions = (current) => Object.entries(ROLE_LABEL)
    .filter(([k]) => state.me.role === 'superadmin' || RANK[k] < 2 || k === current)
    .map(([k, v]) => `<option value="${k}" ${k === current ? 'selected' : ''}>${v}</option>`).join('');

  async function loadUsers() {
    const { items } = await api('/users');
    $('#users-body').innerHTML = items.map((u) => `
      <tr data-user="${esc(u.username)}">
        <td><b>${esc(u.username)}</b></td>
        <td><input data-f="nama" value="${esc(u.nama)}">${u.gantiPassword ? '<div class="sub" title="Pengguna belum mengganti password sementara">🔑 password sementara</div>' : ''}</td>
        <td><select data-f="role" ${locked(u) ? 'disabled' : ''}>${roleOptions(u.role)}</select></td>
        <td><input data-f="unit" value="${esc(u.unit || '')}" placeholder="-" list="unit-list" maxlength="60" ${locked(u) ? 'disabled' : ''}></td>
        <td><select data-f="bagian" ${locked(u) ? 'disabled' : ''}>${[['', '-'], ['kepegawaian', 'Kepegawaian'], ['kemahasiswaan', 'Kemahasiswaan'], ['akademik', 'Akademik']].map(([v, t]) => `<option value="${v}" ${(u.bagian || '') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
        <td><input data-f="telegramId" value="${esc(u.telegramId || '')}" placeholder="-" inputmode="numeric" maxlength="15" size="11" title="${esc(u.telegram ? `Terhubung: ${u.telegram}` : 'ID chat Telegram untuk notifikasi; kosongkan untuk memutus')}" ${locked(u) ? 'disabled' : ''}></td>
        <td><input data-f="password" type="password" placeholder="${locked(u) ? 'dikunci' : 'reset: password sementara'}" title="Isi untuk mereset password. Pengguna wajib menggantinya saat login." autocomplete="new-password" ${locked(u) ? 'disabled' : ''}></td>
        <td class="right">${locked(u) ? '<span class="muted">🔒 hanya Super Admin</span>' : `<button class="btn ghost small" data-save>Simpan</button>
          ${isMe(u) ? '' : '<button class="btn danger small" data-remove>Hapus</button>'}`}</td>
      </tr>`).join('');
    $('#user-form select[name=role]').innerHTML = roleOptions('staf');
    $('#unit-list').innerHTML = [...new Set(items.map((u) => u.unit).filter(Boolean))].map((u) => `<option value="${esc(u)}">`).join('');
  }
  $('#users-btn').addEventListener('click', async () => {
    $('#users-error').textContent = '';
    try { await loadUsers(); udlg.showModal(); } catch (e) { toast(e.message, true); }
  });
  $('#users-body').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-user]');
    if (!tr) return;
    const name = tr.dataset.user;
    $('#users-error').textContent = '';
    try {
      if (e.target.matches('[data-save]')) {
        const body = {};
        $$('[data-f]', tr).forEach((el) => { if (!el.disabled) body[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value; });
        await api(`/users/${encodeURIComponent(name)}`, json('PUT', body));
        toast(`Pengguna ${name} disimpan`);
        await loadUsers();
      } else if (e.target.matches('[data-remove]')) {
        if (!confirm(`Hapus pengguna ${name}?`)) return;
        await api(`/users/${encodeURIComponent(name)}`, { method: 'DELETE' });
        toast(`Pengguna ${name} dihapus`);
        await loadUsers();
      }
    } catch (err) { $('#users-error').textContent = err.message; }
  });
  $('#pisah-buku').addEventListener('click', async () => {
    if (!confirm('Surat lama yang dicatat Admin Prodi akan diberi No. urut baru di buku agenda prodinya (mulai dari 1, urut waktu dicatat). Nomor surat tidak berubah. Lanjutkan?')) return;
    try { const r = await api('/letters/pisah-buku-prodi', { method: 'POST' }); toast(`${r.jumlah} surat prodi dipindah ke buku agendanya`); reload(); loadStats().catch(() => {}); } catch (e) { $('#users-error').textContent = e.message; }
  });
  $('#fill-units').addEventListener('click', async () => {
    try { const r = await api('/letters/isi-unit', { method: 'POST' }); toast(`${r.jumlah} surat lama diberi unit`); reload(); } catch (e) { $('#users-error').textContent = e.message; }
  });
  $('#user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#users-error').textContent = '';
    try {
      const u = await api('/users', json('POST', Object.fromEntries(new FormData(e.target))));
      e.target.reset();
      toast(`Pengguna ${u.username} ditambahkan`);
      await loadUsers();
    } catch (err) { $('#users-error').textContent = err.message; }
  });

  // ---------- log aktivitas (Super Admin) ----------
  const adlg = $('#activity-dialog');
  const aform = $('#activity-form');
  async function loadActivity() {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(aform)) if (v) p.set(k, v);
    const { items } = await api(`/activity?${p}`);
    $('#activity-body').innerHTML = items.map((a) => `<tr><td class="nowrap">${esc(fmtTime(a.at))}</td><td><b>${esc(a.by || 'sistem')}</b></td><td>${esc(a.aksi)}</td><td>${esc(a.detail)}</td></tr>`).join('')
      || '<tr><td colspan="4" class="muted">Belum ada aktivitas.</td></tr>';
    $('#activity-export').href = `/api/activity/export.csv?${p}`;
  }
  $('#activity-btn').addEventListener('click', async () => {
    try {
      const { items } = await api('/users');
      aform.user.innerHTML = '<option value="">Semua pengguna</option>' + items.map((u) => `<option value="${esc(u.username)}">${esc(u.nama)} (${esc(u.username)})</option>`).join('');
      await loadActivity();
      adlg.showModal();
    } catch (e) { toast(e.message, true); }
  });
  aform.addEventListener('input', () => { clearTimeout(aform._t); aform._t = setTimeout(() => loadActivity().catch(() => {}), 250); });
  aform.addEventListener('submit', (e) => e.preventDefault());

  // ---------- pengaturan ----------
  const sdlg = $('#settings-dialog');
  const SETTING_FIELDS = ['namaInstansi', 'kodeInstansi', 'formatNomor', 'pengingatJam', 'disposisiJabatan', 'disposisiKota', 'disposisiNama', 'disposisiNip', 'cutiKota', 'cutiKepada', 'cutiDi', 'atasanNama', 'atasanNip', 'pejabatJabatan', 'pejabatNama', 'pejabatNip', 'pejabatUser', 'jatahCutiTahunan', 'hariLibur'];
  const sform = $('#settings-form');
  function formatPreview() {
    const d = today().split('-');
    const rom = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][Number(d[1]) - 1];
    $('#format-preview').textContent = (sform.formatNomor.value || '')
      .replace(/\{no\}/g, '001').replace(/\{kode\}/g, 'UND').replace(/\{instansi\}/g, sform.kodeInstansi.value || '')
      .replace(/\{bulan\}/g, rom).replace(/\{bulan_angka\}/g, d[1]).replace(/\{tahun\}/g, d[0])
      .replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '');
  }
  sform.addEventListener('input', formatPreview);
  $('#settings-btn').addEventListener('click', async () => {
    await Promise.all([loadSettings().catch(() => {}), loadPimpinan()]);
    const s = state.settings;
    for (const k of SETTING_FIELDS) sform[k].value = s[k] ?? '';
    sform.pengingatAktif.checked = !!s.pengingatAktif;
    logoBaru = undefined;
    $('#logo-preview').src = `/api/logo?v=${encodeURIComponent(s.updatedAt || '')}`;
    $('#settings-error').textContent = '';
    formatPreview();
    sdlg.showModal();
  });
  sform.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = Object.fromEntries(new FormData(sform));
      body.pengingatAktif = sform.pengingatAktif.checked;
      if (logoBaru !== undefined) body.logo = logoBaru;
      await api('/settings', json('PUT', body));
      await loadSettings();
      sdlg.close();
      toast('Pengaturan disimpan');
    } catch (err) { $('#settings-error').textContent = err.message; }
  });

  // Logo: diperkecil di perangkat (maks. 320 px) lalu disimpan sebagai data URL di indeks Telegram.
  let logoBaru;
  $('#logo-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image(); im.onload = () => resolve(im); im.onerror = () => reject(new Error('Gambar tidak bisa dibaca'));
        im.src = URL.createObjectURL(file);
      });
      const scale = Math.min(1, 320 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      logoBaru = c.toDataURL('image/png');
      if (logoBaru.length > 550 * 1024) logoBaru = c.toDataURL('image/jpeg', 0.9);
      $('#logo-preview').src = logoBaru;
    } catch (err) { $('#settings-error').textContent = err.message; }
  });
  $('#logo-reset').addEventListener('click', () => { logoBaru = ''; $('#logo-preview').src = '/logo.png'; });

  // ---------- cadangan & ekspor ----------
  const bdlg = $('#backup-dialog');
  const dform = $('#drive-form');
  let bkScript = '';
  async function loadBackup() {
    $('#backup-error').textContent = '';
    const years = [...new Set(state.items.map((l) => l.tahun).filter(Boolean))].sort().reverse();
    const thisYear = today().slice(0, 4);
    if (!years.includes(thisYear)) years.unshift(thisYear);
    $('#zip-tahun').innerHTML = '<option value="">Semua tahun</option>' + years.map((y) => `<option>${esc(y)}</option>`).join('');
    updateZipLink();
    if (!can('awasi')) return;
    await loadSettings().catch(() => {});
    dform.driveAktif.checked = !!state.settings.driveAktif;
    dform.driveUrl.value = state.settings.driveUrl || '';
    const b = await api('/cadangan');
    bkScript = b.script;
    const st = b.status || {};
    $('#bk-status').innerHTML = !b.aktif ? '<span class="badge">Belum aktif</span>'
      : `<span class="badge ${st.ok === false ? 'st-tolak' : 'st-selesai'}">${b.berjalan ? '⟳ Sedang mencadangkan…' : st.ok === false ? '⚠ Gagal' : '✓ Aktif'}</span>
         <span>${b.belum ? `${b.belum} berkas belum tersalin ke Drive` : 'Semua berkas sudah tersalin ke Drive'}</span>
         ${st.at ? `<span class="muted">· terakhir ${esc(fmtTime(st.at))}${st.error ? `: ${esc(st.error)}` : ''}</span>` : ''}`;
  }
  function updateZipLink() {
    const p = new URLSearchParams();
    if ($('#zip-tahun').value) p.set('tahun', $('#zip-tahun').value);
    if (state.ruang && isSuper()) p.set('ruang', state.ruang);
    $('#zip-link').href = `/api/arsip.zip?${p}`;
  }
  $('#zip-tahun').addEventListener('change', updateZipLink);
  $('#zip-link').addEventListener('click', () => toast('Menyiapkan arsip ZIP… unduhan akan mulai sebentar lagi'));
  $('#backup-btn').addEventListener('click', async () => {
    bdlg.showModal();
    loadBackup().catch((e) => { $('#backup-error').textContent = e.message; });
  });
  const bkAct = async (fn, ok) => {
    $('#backup-error').textContent = '';
    try { const r = await fn(); if (ok) toast(typeof ok === 'function' ? ok(r) : ok); await loadBackup(); } catch (e) { $('#backup-error').textContent = e.message; }
  };
  dform.addEventListener('submit', (e) => {
    e.preventDefault();
    bkAct(() => api('/settings', json('PUT', { driveAktif: dform.driveAktif.checked, driveUrl: dform.driveUrl.value })), 'Pengaturan cadangan disimpan');
  });
  $('#bk-copy').addEventListener('click', async () => {
    if (!state.settings.driveToken) { $('#backup-error').textContent = 'Centang Aktifkan lalu klik Simpan dulu agar token dibuat.'; return; }
    try { await navigator.clipboard.writeText(bkScript); toast('Kode skrip disalin. Tempel di script.google.com'); } catch {
      const w = window.open('', '_blank'); if (w) { w.document.title = 'Kode skrip'; w.document.body.innerHTML = `<pre style="white-space:pre-wrap">${esc(bkScript)}</pre>`; }
    }
  });
  $('#bk-test').addEventListener('click', () => bkAct(() => api('/cadangan/tes', { method: 'POST' }), 'Terhubung ke Google Drive ✓'));
  $('#bk-run').addEventListener('click', () => bkAct(() => api('/cadangan/sekarang', { method: 'POST' }), 'Pencadangan dimulai di latar belakang'));
  $('#bk-token').addEventListener('click', () => {
    if (!confirm('Buat token baru? Kode skrip di Google Apps Script harus ditempel ulang.')) return;
    bkAct(() => api('/settings', json('PUT', { driveTokenBaru: true })), 'Token baru dibuat. Salin dan tempel ulang kode skripnya.');
  });

  // ---------- ganti password ----------
  // ---------- koneksi Telegram (Super Admin) ----------
  const kform = $('#koneksi-form');
  function koneksiProgres(st) {
    $('#koneksi-progres').classList.remove('hidden');
    const pct = st.total ? Math.round((st.n / st.total) * 100) : (st.selesai ? 100 : 0);
    $('#koneksi-bar').style.width = `${pct}%`;
    $('#koneksi-teks').textContent = st.error ? `Gagal: ${st.error}`
      : st.jalan ? `Memindahkan berkas ${st.n} dari ${st.total} ke "${st.chat}"… Jangan tutup aplikasi.`
      : st.selesai ? `Selesai: ${st.hasil ? `${st.hasil.dipindah} dari ${st.hasil.berkas} berkas dipindah${st.hasil.gagal.length ? `, ${st.hasil.gagal.length} gagal (${st.hasil.gagal.slice(0, 3).map((g) => g.name).join(', ')})` : ''}. ` : ''}Menghubungkan ulang…` : '';
  }
  async function tungguSiap() {
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try { const r = await fetch('/api/stats'); if (r.status === 200 || r.status === 401) { const s = r.status === 200 ? await r.json() : {}; if (!s.dipindah) { location.reload(); return; } } } catch { /* tunggu */ }
    }
    $('#koneksi-error').textContent = 'Aplikasi belum terhubung kembali. Tutup lalu buka ulang aplikasi.';
  }
  $('#koneksi-btn').addEventListener('click', async () => {
    kform.reset();
    $('#koneksi-error').textContent = '';
    ['#koneksi-cek', '#koneksi-mode', '#koneksi-progres'].forEach((s) => $(s).classList.add('hidden'));
    $('#koneksi-apply').disabled = true;
    try {
      const k = await api('/koneksi');
      $('#koneksi-now').innerHTML = `Sekarang: bot <b>@${esc(k.bot)}</b>, channel <b>${esc(k.chat || '-')}</b> <span class="muted">(${esc(k.chatId)})</span>
        ${k.dipindah ? `<div class="error">⚠ Arsip channel ini sudah dipindah ke "${esc(k.dipindah.ke)}". Isi ID channel baru dan pilih "Pakai arsip yang sudah ada".</div>` : ''}
        ${k.terkunci ? '<div class="error">Token/channel diatur lewat file .env, ubah di sana.</div>' : ''}`;
      if (k.status && k.status.jalan) koneksiProgres(k.status);
    } catch (e) { $('#koneksi-error').textContent = e.message; }
    $('#koneksi-dialog').showModal();
  });
  kform.addEventListener('input', (e) => { if (e.target.name !== 'mode') { $('#koneksi-apply').disabled = true; $('#koneksi-cek').classList.add('hidden'); $('#koneksi-mode').classList.add('hidden'); } });
  $('#koneksi-cek-btn').addEventListener('click', async () => {
    $('#koneksi-error').textContent = '';
    try {
      const r = await api('/koneksi/cek', json('POST', { botToken: kform.botToken.value, chatId: kform.chatId.value }));
      const ada = !!(r.existing && (r.existing.letters || r.existing.account));
      $('#koneksi-cek').innerHTML = `<div class="alur-box" style="background:#ecfdf5;border:1px solid #86efac">✓ Bot <b>@${esc(r.bot)}</b> sudah admin di <b>${esc(r.chat)}</b>.<br>
        ${ada ? `Channel ini sudah berisi arsip: ${esc(r.existing.letters)} surat, ${esc(r.existing.account || '-')}.` : `Channel ini kosong. ${r.berkas} berkas akan dipindahkan (perkiraan ${Math.max(1, Math.ceil(r.berkas / 20))} menit karena batas kecepatan Telegram).`}</div>`;
      $('#koneksi-cek').classList.remove('hidden');
      $('#koneksi-mode').classList.remove('hidden');
      kform.mode.value = ada ? 'pakai' : 'pindah';
      $('#koneksi-apply').disabled = false;
    } catch (e) { $('#koneksi-error').textContent = e.message; }
  });
  kform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = kform.mode.value;
    if (!confirm(mode === 'pindah' ? 'Pindahkan seluruh arsip ke channel baru? Selama proses, surat tidak bisa ditambah atau diubah.' : 'Beralih ke arsip di channel itu? Aplikasi akan memuat ulang.')) return;
    $('#koneksi-error').textContent = '';
    $('#koneksi-apply').disabled = true;
    try {
      await api('/koneksi', json('POST', { botToken: kform.botToken.value, chatId: kform.chatId.value, mode }));
      kform.botToken.value = '';
      if (mode === 'pakai') { koneksiProgres({ selesai: true }); return tungguSiap(); }
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        let st;
        try { st = (await api('/koneksi/status')).status; } catch { st = null; }
        if (!st) break; // layanan sedang dimulai ulang
        koneksiProgres(st);
        if (st.error) { $('#koneksi-apply').disabled = false; return; }
        if (st.selesai) break;
      }
      koneksiProgres({ selesai: true });
      tungguSiap();
    } catch (err) { $('#koneksi-error').textContent = err.message; $('#koneksi-apply').disabled = false; }
  });

  // ---------- notifikasi Telegram pribadi ----------
  async function renderTg() {
    const { user } = await api('/me');
    const linked = !!user.telegram;
    $('#tg-status').innerHTML = linked ? `<p>✅ Terhubung ke akun Telegram <b>${esc(user.telegram)}</b> (ID ${esc(user.telegramId)}).</p>` : '<p>Belum terhubung.</p>';
    $('#tg-id').value = user.telegramId || '';
    $('#tg-unlink').classList.toggle('hidden', !linked);
    $('#tg-test').classList.toggle('hidden', !linked);
    $('#tg-link').textContent = linked ? 'Ganti akun Telegram' : 'Hubungkan';
    return linked;
  }
  $('#tg-btn').addEventListener('click', async () => {
    $('#tg-error').textContent = ''; $('#tg-kode').classList.add('hidden');
    try { await renderTg(); } catch (e) { $('#tg-error').textContent = e.message; }
    $('#tg-dialog').showModal();
  });
  $('#tg-link').addEventListener('click', async () => {
    $('#tg-error').textContent = '';
    try {
      const r = await api('/me/telegram', { method: 'POST' });
      $('#tg-kode').innerHTML = `${r.link ? `<p>1. Klik <a href="${esc(r.link)}" target="_blank" rel="noopener"><b>buka bot @${esc(r.bot)}</b></a> lalu tekan <b>Start</b>.</p><p>Atau kirim ke bot:</p>` : '<p>Kirim pesan ini ke bot Telegram persuratan:</p>'}
        <p><code>${esc(r.perintah)}</code></p><p class="muted small-note">Kode berlaku 15 menit. Setelah bot membalas "terhubung", klik <b>Kirim tes</b>.</p>`;
      $('#tg-kode').classList.remove('hidden');
      clearInterval(state.tgTimer);
      let n = 0;
      state.tgTimer = setInterval(async () => {
        if (!$('#tg-dialog').open || ++n > 60) return clearInterval(state.tgTimer);
        try { if (await renderTg()) { clearInterval(state.tgTimer); $('#tg-kode').classList.add('hidden'); toast('Telegram terhubung'); } } catch { /* abaikan */ }
      }, 5000);
    } catch (e) { $('#tg-error').textContent = e.message; }
  });
  $('#tg-id-save').addEventListener('click', async () => {
    $('#tg-error').textContent = '';
    try { await api('/me/telegram', json('PUT', { telegramId: $('#tg-id').value.trim() })); await renderTg(); toast('ID Telegram disimpan'); } catch (e) { $('#tg-error').textContent = e.message; }
  });
  $('#tg-test').addEventListener('click', async () => {
    $('#tg-error').textContent = '';
    try { await api('/me/telegram/tes', { method: 'POST' }); toast('Pesan tes terkirim, cek Telegram Anda'); } catch (e) { $('#tg-error').textContent = e.message; }
  });
  $('#tg-unlink').addEventListener('click', async () => {
    if (!confirm('Putuskan notifikasi Telegram?')) return;
    try { await api('/me/telegram', { method: 'DELETE' }); await renderTg(); toast('Notifikasi Telegram diputus'); } catch (e) { $('#tg-error').textContent = e.message; }
  });

  $('#me-btn').addEventListener('click', () => {
    $('#password-form').reset(); $('#password-error').textContent = '';
    $('#password-title').textContent = 'Ganti password'; $('#password-lama-label').textContent = 'Password lama';
    $('#password-note').classList.add('hidden'); $('#password-batal').textContent = 'Batal';
    $('#password-dialog').showModal();
  });
  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = Object.fromEntries(new FormData(e.target));
      if (body.baru !== body.ulang) throw new Error('Ulangi password baru belum sama');
      if (body.baru === body.lama) throw new Error('Password baru harus berbeda dari password lama');
      await api('/me/password', json('PUT', { lama: body.lama, baru: body.baru }));
      const d = $('#password-dialog');
      const wajib = d.dataset.wajib;
      delete d.dataset.wajib;
      d.close();
      toast('Password diganti');
      if (wajib && d._selesai) { d._selesai(); d._selesai = null; }
    } catch (err) { $('#password-error').textContent = err.message; }
  });

  // ---------- lonceng notifikasi ----------
  const NOTIF_ICON = { disposisi: '➡', konsep: '✅', cuti: '📝' };
  async function loadNotif() {
    if (!state.me) return;
    const r = await api('/notifikasi');
    state.notif = r;
    renderNotif();
  }
  function renderNotif() {
    const r = state.notif || { jumlah: 0, items: [] };
    const u = state.upd || {};
    const upd = ['mengunduh', 'siap'].includes(u.status);
    const n = $('#notif-n');
    n.textContent = upd && !r.jumlah ? (u.status === 'siap' ? '1' : '⬇') : r.jumlah > 9 ? '9+' : String(r.jumlah + (upd && u.status === 'siap' ? 1 : 0));
    n.classList.toggle('hidden', !r.jumlah && !upd);
    $('#notif-btn').classList.toggle('downloading', u.status === 'mengunduh');
    const updHtml = !upd ? '' : u.status === 'mengunduh'
      ? `<div class="notif-item upd"><span class="ni">⬇</span><span class="grow"><b>Mengunduh pembaruan${u.versi ? ` v${esc(u.versi)}` : ''}</b><small>${esc(String(u.progres || 0))}% · aplikasi tetap bisa dipakai</small><span class="upd-bar"><i style="width:${Math.max(2, u.progres || 0)}%"></i></span></span></div>`
      : `<button type="button" class="notif-item upd siap" data-jenis="pembaruan"><span class="ni">🚀</span><span><b>Pembaruan v${esc(u.versi || '')} siap dipasang</b><small>Klik untuk muat ulang &amp; pasang</small></span></button>`;
    $('#notif-list').innerHTML = updHtml + (r.items.length ? r.items.map((x) => `
      <button type="button" class="notif-item" data-jenis="${esc(x.jenis)}" data-id="${esc(x.letterId || x.cutiId)}">
        <span class="ni">${NOTIF_ICON[x.jenis] || '•'}</span>
        <span><b>${esc(x.judul)}</b><small>${esc(x.isi || '')}</small><small class="muted">${esc(fmtTime(x.at))}</small></span>
      </button>`).join('') : (upd ? '' : '<p class="muted notif-empty">Tidak ada yang menunggu. 👍</p>'));
  }

  // ---------- pembaruan aplikasi desktop ----------
  async function cekPembaruan() {
    let u;
    try { u = await (await fetch('/api/pembaruan')).json(); } catch { u = null; }
    clearTimeout(state.updTimer);
    if (!u || u.status === 'tidak-ada') return;
    const lama = state.upd || {};
    state.upd = u;
    renderNotif();
    if (u.status === 'siap' && lama.status !== 'siap' && !state.updDitunda) {
      $('#update-versi').textContent = `Versi ${u.versi}`;
      if (!$('#update-dialog').open) $('#update-dialog').showModal();
    }
    state.updTimer = setTimeout(cekPembaruan, u.status === 'mengunduh' ? 2000 : 30000);
  }
  $('#update-dialog').addEventListener('close', () => { state.updDitunda = true; });
  $('#update-yes').addEventListener('click', async () => {
    const b = $('#update-yes');
    b.disabled = true; b.textContent = 'Memasang…';
    try { await api('/pembaruan/pasang', json('POST', {})); toast('Memasang pembaruan, aplikasi akan terbuka kembali…'); } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = '↻ Muat ulang & pasang'; }
  });
  setInterval(() => { if (state.me) loadNotif().catch(() => {}); }, 30000);
  $('#notif-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const p = $('#notif-panel');
    p.classList.toggle('hidden');
    $('#notif-btn').setAttribute('aria-expanded', String(!p.classList.contains('hidden')));
    if (!p.classList.contains('hidden')) loadNotif().catch(() => {});
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.notif-wrap')) $('#notif-panel').classList.add('hidden'); });
  $('#notif-list').addEventListener('click', (e) => {
    const b = e.target.closest('.notif-item');
    if (!b || !b.dataset.jenis) return;
    $('#notif-panel').classList.add('hidden');
    if (b.dataset.jenis === 'pembaruan') { state.updDitunda = false; $('#update-versi').textContent = `Versi ${state.upd.versi}`; $('#update-dialog').showModal(); return; }
    if (b.dataset.jenis === 'cuti') { showView('cuti'); openCutiDetail(b.dataset.id); } else openDetail(b.dataset.id);
  });

  // ---------- tempat sampah ----------
  async function loadSampah() {
    const r = await api('/sampah');
    $('#sampah-body').innerHTML = r.items.map((l) => {
      const sisa = Math.max(0, r.hariSimpan - Math.floor((Date.now() - new Date(l.dihapus.at)) / 864e5));
      return `<tr data-sid="${esc(l.id)}">
        <td><b class="no">${esc(l.no ?? l.agenda)}</b><div class="sub">${l.jenis === 'masuk' ? 'Masuk' : 'Keluar'}${l.kategori ? ` · ${esc(l.kategori.toUpperCase())}` : ''}</div></td>
        <td>${esc(l.nomor)}<div class="sub">${esc(fmtDate(l.tanggal))}</div></td>
        <td>${esc(l.perihal)}<div class="sub">${esc(l.pihak)}</div></td>
        <td>${esc(fmtTime(l.dihapus.at))}<div class="sub">oleh ${esc(l.dihapus.oleh || '-')} · terhapus permanen dalam ${sisa} hari</div></td>
        <td class="right nowrap"><button class="btn ghost small" data-pulih>↩ Pulihkan</button>${r.bisaHapusPermanen ? ' <button class="btn danger small" data-permanen>Hapus permanen</button>' : ''}</td></tr>`;
    }).join('');
    $('#sampah-empty').classList.toggle('hidden', r.items.length > 0);
  }
  $('#sampah-btn').addEventListener('click', async () => {
    closeMenu();
    try { await loadSampah(); $('#sampah-dialog').showModal(); } catch (err) { toast(err.message, true); }
  });
  $('#sampah-body').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-sid]');
    if (!tr) return;
    const id = encodeURIComponent(tr.dataset.sid);
    try {
      if (e.target.closest('[data-pulih]')) {
        const l = await api(`/sampah/${id}/pulihkan`, { method: 'POST' });
        toast(`Dipulihkan: ${noLabel(l)}`);
      } else if (e.target.closest('[data-permanen]')) {
        if (!confirm('Hapus permanen surat ini beserta semua berkasnya di Telegram? Tindakan ini tidak bisa dibatalkan.')) return;
        const r = await api(`/sampah/${id}`, { method: 'DELETE' });
        toast(r.warning || 'Surat dihapus permanen', !!r.warning);
      } else return;
      await Promise.all([loadSampah(), loadLetters(), loadStats()]);
    } catch (err) { toast(err.message, true); }
  });

  // ---------- bantuan ----------
  $('#help-btn').addEventListener('click', () => { closeMenu(); $('#help-dialog').showModal(); });
  $('#about-btn').addEventListener('click', () => { closeMenu(); $('#about-dialog').showModal(); });

  // ---------- laporan ----------
  const rform = $('#report-form');
  $('#report-btn').addEventListener('click', () => {
    rform.jenis.value = state.jenis;
    if (rform.ruang) rform.ruang.value = state.ruang;
    $('#report-ruang-wrap').classList.toggle('hidden', !isSuper());
    rform.kategori.value = isKs() ? state.kategori || '' : '';
    rform.berlaku.value = '';
    rform.querySelector('#report-type option[value=agenda]').textContent = isKs() ? 'Laporan MOU/PKS (masa berlaku)' : 'Buku agenda surat';
    rform.querySelector('#report-type option[value=ekspedisi]').hidden = isKs();
    if (isKs()) rform.laporan.value = 'agenda';
    syncReport();
    $('#report-dialog').showModal();
  });
  function syncReport() {
    const eksp = rform.laporan.value === 'ekspedisi';
    $('#report-jenis-wrap').classList.toggle('hidden', eksp);
    $('#report-status-wrap').classList.toggle('hidden', eksp || isKs());
    const ks = !eksp && (isKs() || rform.ruang.value === 'kerjasama');
    $('#report-kategori-wrap').classList.toggle('hidden', !ks);
    $('#report-berlaku-wrap').classList.toggle('hidden', !ks);
    $('#report-jenis-wrap').classList.toggle('hidden', eksp || isKs());
  }
  rform.ruang.addEventListener('change', syncReport);
  rform.laporan.addEventListener('change', syncReport);
  $$('[data-range]').forEach((b) => b.addEventListener('click', () => {
    const [y, m] = today().split('-').map(Number);
    const pad = (n) => String(n).padStart(2, '0');
    const last = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    if (b.dataset.range === 'bulan') { rform.dari.value = `${y}-${pad(m)}-01`; rform.sampai.value = `${y}-${pad(m)}-${last(y, m)}`; }
    if (b.dataset.range === 'bulan-lalu') { const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1; rform.dari.value = `${py}-${pad(pm)}-01`; rform.sampai.value = `${py}-${pad(pm)}-${last(py, pm)}`; }
    if (b.dataset.range === 'tahun') { rform.dari.value = `${y}-01-01`; rform.sampai.value = `${y}-12-31`; }
  }));
  rform.addEventListener('submit', (e) => {
    e.preventDefault();
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(rform)) if (v) p.set(k, v);
    const jenisLap = p.get('laporan') === 'ekspedisi' ? 'ekspedisi' : 'agenda';
    p.delete('laporan');
    if (jenisLap === 'ekspedisi') { p.delete('jenis'); p.delete('status'); }
    window.open(`/cetak/${jenisLap}?${p}`, '_blank');
    $('#report-dialog').close();
  });


  // ---------- cuti ----------
  const JENIS_CUTI = { tahunan: 'Cuti Tahunan', besar: 'Cuti Besar', sakit: 'Cuti Sakit', melahirkan: 'Cuti Melahirkan', penting: 'Cuti Karena Alasan Penting', luar: 'Cuti di Luar Tanggungan Negara' };
  const KEPUTUSAN = ['disetujui', 'perubahan', 'ditangguhkan', 'tidak disetujui'];
  const cutiState = { scope: 'semua', items: [], current: null, editing: null };
  const seeAllCuti = () => state.me && (state.petugasCuti || CAN.cutiPutus.includes(state.me.role));
  const statusClass = (s) => (s === 'disetujui' ? 'st-selesai' : s.startsWith('menunggu') ? 'st-baru' : s === 'tidak disetujui' ? 'st-tolak' : 'st-diproses');

  function showView(name) {
    state.view = name;
    $('#letters-view').classList.toggle('hidden', name !== 'surat');
    $('#cuti-view').classList.toggle('hidden', name !== 'cuti');
    $('#statistik-view').classList.toggle('hidden', name !== 'statistik');
    if (name === 'statistik') { $('#chart-bulan').dataset.key = ''; loadStats().catch(() => {}); }
    markMenu();
    if (name === 'cuti') loadCuti().catch((e) => toast(e.message, true));
  }
  $('#nav-surat').addEventListener('click', () => showView('surat'));
  $('#nav-cuti').addEventListener('click', () => showView('cuti'));
  $('#nav-statistik').addEventListener('click', () => showView('statistik'));

  async function loadCuti() {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData($('#cuti-filter'))) if (v) p.set(k, v);
    if (cutiState.scope === 'saya' || !seeAllCuti()) p.set('saya', '1');
    const { items } = await api(`/cuti?${p}`);
    cutiState.items = items;
    $('#cuti-body').innerHTML = items.map((c) => `
      <tr data-cid="${esc(c.id)}">
        <td><b>${esc(c.nomor)}</b><div class="sub">${esc(fmtDate((c.createdAt || '').slice(0, 10)))}</div></td>
        <td>${esc(c.nama)}<div class="sub">${esc(c.nip)}</div></td>
        <td>${esc(JENIS_CUTI[c.jenis] || c.jenis)}<div class="sub">${esc(c.alasan)}</div></td>
        <td>${esc(fmtDate(c.mulai))}${c.selesai !== c.mulai ? ` – ${esc(fmtDate(c.selesai))}` : ''}</td>
        <td>${esc(c.lama)} ${esc(c.satuan)}</td>
        <td><span class="badge ${statusClass(c.status)}">${esc(c.status)}</span></td>
        <td class="right"><button class="btn ghost small" data-print="${esc(c.id)}">🖨 Cetak</button></td>
      </tr>`).join('');
    $('#cuti-empty').classList.toggle('hidden', items.length > 0);
    if (cutiState.current && $('#cuti-detail').open) {
      const fresh = items.find((x) => x.id === cutiState.current.id);
      if (fresh && fresh.updatedAt !== cutiState.current.updatedAt) renderCutiDetail(fresh);
    }
  }
  $$('#cuti-tabs .tab').forEach((b) => b.addEventListener('click', () => {
    $$('#cuti-tabs .tab').forEach((x) => x.classList.toggle('active', x === b));
    cutiState.scope = b.dataset.scope;
    loadCuti().catch((e) => toast(e.message, true));
  }));
  $('#cuti-filter').addEventListener('input', () => { clearTimeout(cutiState.t); cutiState.t = setTimeout(() => loadCuti().catch(() => {}), 250); });
  $('#cuti-filter').addEventListener('submit', (e) => e.preventDefault());
  $('#cuti-filter').addEventListener('reset', () => setTimeout(() => loadCuti().catch(() => {}), 0));
  $('#cuti-body').addEventListener('click', (e) => {
    const pr = e.target.closest('[data-print]');
    if (pr) { window.open(`/cetak/cuti/${encodeURIComponent(pr.dataset.print)}`, '_blank'); return; }
    const tr = e.target.closest('tr[data-cid]');
    if (tr) openCutiDetail(tr.dataset.cid);
  });

  // Form pengajuan
  const cform = $('#cuti-form');
  $('#jenis-grid').innerHTML = Object.entries(JENIS_CUTI).map(([k, v], i) =>
    `<label class="check jenis"><input type="radio" name="jenis" value="${k}" ${i === 0 ? 'required' : ''}> ${i + 1}. ${esc(v)}</label>`).join('');
  async function hitungLama() {
    const { mulai, selesai } = { mulai: cform.mulai.value, selesai: cform.selesai.value };
    if (!mulai || !selesai) return;
    if (selesai < mulai) { $('#lama-hint').textContent = 'Tanggal selesai sebelum tanggal mulai'; return; }
    try {
      const r = await api(`/cuti/hari-kerja?mulai=${mulai}&selesai=${selesai}`);
      if (cform.satuan.value === 'hari') cform.lama.value = r.hari;
      $('#lama-hint').textContent = `${r.hari} hari kerja (Senin–Jumat${r.libur && r.libur.length ? `, di luar ${r.libur.length} hari libur: ${r.libur.map((x) => `${fmtDate(x.tanggal)}${x.keterangan ? ` ${x.keterangan}` : ''}`).join('; ')}` : ''})`;
    } catch { /* abaikan */ }
  }
  cform.mulai.addEventListener('change', () => { if (!cform.selesai.value || cform.selesai.value < cform.mulai.value) cform.selesai.value = cform.mulai.value; hitungLama(); });
  cform.selesai.addEventListener('change', hitungLama);

  let pimpinanList = [];
  async function loadPimpinan() {
    try { pimpinanList = (await api('/cuti/atasan')).items; } catch { pimpinanList = []; }
    const opts = '<option value="">— Semua Pimpinan —</option>' + pimpinanList.map((p) => `<option value="${esc(p.username)}">${esc(p.nama)}${p.unit ? ` (${esc(p.unit)})` : ''}</option>`).join('');
    $('#cuti-atasan').innerHTML = opts;
    $('#pejabat-user').innerHTML = opts;
  }
  async function openCutiForm(c = null) {
    cutiState.editing = c;
    cform.reset();
    await loadPimpinan();
    cform.atasanUser.value = c ? c.atasanUser || '' : (state.me.profil && state.me.profil.atasanUser) || '';
    $('#cuti-error').textContent = '';
    $('#lama-hint').textContent = '';
    $('#cuti-dialog-title').textContent = c ? `Ubah Pengajuan ${c.nomor}` : 'Ajukan Cuti';
    $('#cuti-save').textContent = c ? 'Simpan' : 'Ajukan';
    $('#cuti-file-wrap').classList.toggle('hidden', !!c);
    const src = c || { ...(state.me.profil || {}), nama: (state.me.profil && state.me.profil.nama) || state.me.nama, tanggalSurat: today(), satuan: 'hari' };
    cform.jenisId.value = (c ? c.jenisId : state.me.profil && state.me.profil.jenisId) || 'NIP';
    for (const k of ['nama', 'nip', 'jabatan', 'masaKerja', 'unitKerja', 'alasan', 'mulai', 'selesai', 'lama', 'satuan', 'alamat', 'telepon', 'tanggalSurat']) {
      if (src[k] !== undefined && src[k] !== null) cform[k].value = src[k];
    }
    if (c) { const r = cform.querySelector(`input[name=jenis][value="${c.jenis}"]`); if (r) r.checked = true; }
    // Masa kerja: X Tahun Y Bulan.
    const mk = String(cform.masaKerja.value || '');
    cform.mkTahun.value = (/(\d+)\s*tahun/i.exec(mk) || [])[1] || '';
    cform.mkBulan.value = (/(\d+)\s*bulan/i.exec(mk) || [])[1] || '';
    $('#cuti-dialog').showModal();
  }
  $('#cuti-add').addEventListener('click', () => openCutiForm());
  const syncMasaKerja = () => {
    const t = cform.mkTahun.value; const b = cform.mkBulan.value;
    cform.masaKerja.value = t || b ? `${Number(t) || 0} Tahun ${Number(b) || 0} Bulan` : '';
  };
  cform.mkTahun.addEventListener('input', syncMasaKerja);
  cform.mkBulan.addEventListener('input', syncMasaKerja);
  cform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#cuti-save');
    btn.disabled = true;
    $('#cuti-error').textContent = '';
    try {
      if (cutiState.editing) {
        const fd = new FormData(cform); fd.delete('berkas');
        const c = await api(`/cuti/${encodeURIComponent(cutiState.editing.id)}`, json('PUT', Object.fromEntries(fd)));
        toast('Pengajuan diperbarui');
        if ($('#cuti-detail').open) renderCutiDetail(c);
      } else {
        const c = await api('/cuti', { method: 'POST', body: new FormData(cform) });
        state.me.profil = { nama: c.nama, nip: c.nip, jenisId: c.jenisId, jabatan: c.jabatan, masaKerja: c.masaKerja, unitKerja: c.unitKerja, alamat: c.alamat, telepon: c.telepon, atasanUser: c.atasanUser };
        toast(`Cuti diajukan dengan nomor ${c.nomor}`);
      }
      $('#cuti-dialog').close();
      await loadCuti();
    } catch (err) { $('#cuti-error').textContent = err.message; } finally { btn.disabled = false; }
  });

  // Detail & keputusan
  const cdlg = $('#cuti-detail');
  async function openCutiDetail(id) {
    try { renderCutiDetail(await api(`/cuti/${encodeURIComponent(id)}`)); cdlg.showModal(); } catch (e) { toast(e.message, true); }
  }
  function decisionBox(c, tahap) {
    const d = c[tahap];
    const title = tahap === 'atasan' ? 'VII. Pertimbangan atasan langsung' : 'VIII. Keputusan pejabat yang berwenang';
    const s = state.settings;
    const canDecide = !!(c.bisa && c.bisa[tahap]) && (tahap === 'atasan' || (c.atasan && c.atasan.keputusan));
    const done = d && d.keputusan
      ? `<p><span class="badge ${statusClass(d.keputusan)}">${esc(d.keputusan)}</span>${d.alasan ? ` — ${esc(d.alasan)}` : ''}</p>
         <p class="muted small-note">${esc(d.nama || '-')}${d.nip ? ` · NIP ${esc(d.nip)}` : ''} · dicatat ${esc(d.by)} ${esc(fmtTime(d.at))}</p>`
      : `<p class="muted">${tahap === 'pejabat' && !(c.atasan && c.atasan.keputusan) ? 'Menunggu pertimbangan atasan.' : 'Belum ada keputusan.'}</p>`;
    const formHtml = canDecide ? `
      <form class="decide" data-tahap="${tahap}">
        <div class="kep">${KEPUTUSAN.map((k) => `<label class="check"><input type="radio" name="keputusan" value="${k}" ${d && d.keputusan === k ? 'checked' : ''} required> ${k}</label>`).join('')}</div>
        <input name="alasan" placeholder="Alasan (wajib selain disetujui)" maxlength="300" value="${esc(d ? d.alasan : '')}">
        <div class="row2"><input name="nama" placeholder="Nama pejabat" value="${esc((d && d.nama) || (tahap === 'atasan' ? s.atasanNama : s.pejabatNama) || '')}">
        <input name="nip" placeholder="NIP" value="${esc((d && d.nip) || (tahap === 'atasan' ? s.atasanNip : s.pejabatNip) || '')}"></div>
        <button class="btn primary small" type="submit">${d && d.keputusan ? 'Perbarui keputusan' : 'Simpan keputusan'}</button>
      </form>` : '';
    return `<h3 class="sub-h">${title}</h3>${done}${formHtml}`;
  }
  function renderCutiDetail(c) {
    cutiState.current = c;
    $('#cd-title').textContent = `Cuti ${c.nomor} · ${c.nama}`;
    const rows = [
      ['Status', `<span class="badge ${statusClass(c.status)}">${esc(c.status)}</span>`],
      ['Pegawai', `${esc(c.nama)}<br><span class="muted">${esc(c.nip)}</span>`],
      ['Jabatan / unit', `${esc(c.jabatan || '-')}<br><span class="muted">${esc(c.unitKerja || '-')} · masa kerja ${esc(c.masaKerja || '-')}</span>`],
      ['Jenis cuti', esc(JENIS_CUTI[c.jenis])],
      ['Atasan langsung', esc(c.atasanUser ? (pimpinanList.find((p) => p.username === c.atasanUser) || {}).nama || c.atasanUser : 'Semua Pimpinan')],
      ['Alasan', esc(c.alasan)],
      ['Lama', `${esc(c.lama)} ${esc(c.satuan)} · ${esc(fmtDate(c.mulai))} s/d ${esc(fmtDate(c.selesai))}`],
      ['Alamat selama cuti', `${esc(c.alamat || '-')}${c.telepon ? ` · ${esc(c.telepon)}` : ''}`],
      ['Lampiran', c.files.length ? c.files.map((f) => `<a href="/api/cuti/${encodeURIComponent(c.id)}/files/${encodeURIComponent(f.id)}">📄 ${esc(f.name)}</a>`).join('<br>') : '-'],
    ];
    $('#cd-meta').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
    const petugas = !!state.petugasCuti;
    const cat = [...c.catatan];
    while (cat.length < 3) cat.push({ tahun: '', sisa: '', keterangan: '' });
    $('#cd-catatan').innerHTML = cat.slice(0, 3).map((r) => `<tr>${['tahun', 'sisa', 'keterangan'].map((k) =>
      `<td>${petugas ? `<input data-k="${k}" value="${esc(r[k])}">` : esc(r[k] || '-')}</td>`).join('')}</tr>`).join('');
    $('#cd-catatan-actions').classList.toggle('hidden', !petugas);
    $('#cd-atasan').innerHTML = decisionBox(c, 'atasan');
    $('#cd-pejabat').innerHTML = decisionBox(c, 'pejabat');
    $('#cd-history').innerHTML = [...c.history].reverse().map((h) => `<li><b>${esc(h.aksi)}</b> · ${esc(h.by || '-')} · ${esc(fmtTime(h.at))}</li>`).join('');
    const own = c.pemohon && c.pemohon.toLowerCase() === state.me.username.toLowerCase();
    const waiting = c.status === 'menunggu atasan';
    $('#cd-edit').classList.toggle('hidden', !(petugas || (own && waiting)));
    $('#cd-delete').classList.toggle('hidden', !(['superadmin', 'admin'].includes(state.me.role) || state.petugasCuti || (own && waiting)));
    $('#cd-delete').textContent = own && waiting ? 'Batalkan pengajuan' : 'Hapus';
  }
  cdlg.addEventListener('submit', async (e) => {
    const f = e.target.closest('form.decide');
    if (!f) return;
    e.preventDefault();
    try {
      const c = await api(`/cuti/${encodeURIComponent(cutiState.current.id)}/keputusan/${f.dataset.tahap}`, json('POST', Object.fromEntries(new FormData(f))));
      renderCutiDetail(c);
      toast('Keputusan disimpan');
      loadCuti().catch(() => {});
    } catch (err) { toast(err.message, true); }
  });
  $('#cd-catatan-save').addEventListener('click', async () => {
    const catatan = $$('#cd-catatan tr').map((tr) => Object.fromEntries($$('input', tr).map((i) => [i.dataset.k, i.value])))
      .filter((r) => r.tahun || r.sisa || r.keterangan);
    try {
      renderCutiDetail(await api(`/cuti/${encodeURIComponent(cutiState.current.id)}`, json('PUT', { catatan })));
      toast('Catatan cuti disimpan');
    } catch (err) { toast(err.message, true); }
  });
  $('#cd-catatan-saran').addEventListener('click', async () => {
    const c = cutiState.current;
    try {
      const { items } = await api(`/cuti/saran-catatan?nip=${encodeURIComponent(c.nip)}&tahun=${(c.mulai || today()).slice(0, 4)}`);
      $$('#cd-catatan tr').forEach((tr, i) => { if (items[i]) $$('input', tr).forEach((inp) => { inp.value = items[i][inp.dataset.k] ?? ''; }); });
      toast('Sisa cuti dihitung dari cuti tahunan yang sudah disetujui. Periksa lalu simpan.');
    } catch (err) { toast(err.message, true); }
  });
  $('#cd-print').addEventListener('click', () => window.open(`/cetak/cuti/${encodeURIComponent(cutiState.current.id)}`, '_blank'));
  $('#cd-edit').addEventListener('click', () => openCutiForm(cutiState.current));
  $('#cd-delete').addEventListener('click', async () => {
    const c = cutiState.current;
    if (!confirm(`${$('#cd-delete').textContent} cuti ${c.nomor} (${c.nama})?`)) return;
    try {
      await api(`/cuti/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      cdlg.close();
      toast('Pengajuan cuti dihapus');
      await loadCuti();
    } catch (err) { toast(err.message, true); }
  });

  // Pegawai tidak memakai statistik surat; cek perubahan cuti dari perangkat lain secara berkala.
  function pollCuti() {
    clearTimeout(state.statsTimer);
    state.statsTimer = setTimeout(() => {
      if (!state.me) return;
      if (state.view === 'cuti' && !$('#cuti-dialog').open) loadCuti().catch(() => {});
      pollCuti();
    }, 20000);
  }

  // ---------- mulai ----------
  api('/config').then((c) => { $('#max-size').textContent = `(maks. ${c.maxFileMb} MB per berkas)`; }).catch(() => {});
  fetch('/api/me', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : Promise.reject(r)))
    .then((r) => showApp(r.user))
    .catch(() => showLogin());
})();
