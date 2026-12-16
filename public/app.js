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
  const ROLE_LABEL = { superadmin: 'Super Admin', admin: 'Admin', staf: 'Staf', pimpinan: 'Pimpinan' };
  const RANK = { superadmin: 3, admin: 2, staf: 1, pimpinan: 1 };
  const CAN = { tulis: ['superadmin', 'admin', 'staf'], disposisi: ['superadmin', 'admin', 'staf', 'pimpinan'], kelola: ['superadmin', 'admin'], awasi: ['superadmin'] };

  const state = { me: null, jenis: '', items: [], current: null, currentFile: null, editing: null, version: null, statsTimer: null, settings: {} };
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
  function showLogin() {
    state.me = null;
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
    $$('dialog[open]').forEach((d) => d.close());
  }
  async function showApp(user) {
    state.me = user;
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#user-name').textContent = user.nama || user.username;
    $('#user-role').textContent = ROLE_LABEL[user.role] || user.role;
    $('#user-role').className = `badge role${user.role === 'superadmin' ? ' super' : ''}`;
    $$('[data-perm]').forEach((el) => el.classList.toggle('hidden', !can(el.dataset.perm)));
    await Promise.all([loadLetters(), loadStats(), loadSettings()]);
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
  $('#logout-btn').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); showLogin(); });

  async function loadSettings() {
    state.settings = await api('/settings');
    $('#brand-name').textContent = state.settings.namaInstansi || 'Sistem Persuratan';
    document.title = state.settings.namaInstansi ? `Persuratan · ${state.settings.namaInstansi}` : 'Sistem Persuratan';
  }

  // ---------- daftar ----------
  function filterParams() {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData($('#filter-form'))) if (v) p.set(k, v);
    if (state.jenis) p.set('jenis', state.jenis);
    return p;
  }

  async function loadLetters() {
    const { items } = await api(`/letters?${filterParams()}`);
    state.items = items;
    renderTable();
    if (state.current && $('#detail-dialog').open) {
      const fresh = items.find((x) => x.id === state.current.id);
      if (fresh && fresh.updatedAt !== state.current.updatedAt) renderDetail(fresh);
    }
  }

  async function loadStats() {
    const s = await api('/stats');
    $('#st-total').textContent = s.total;
    $('#st-masuk').textContent = s.masuk;
    $('#st-keluar').textContent = s.keluar;
    $('#st-belum').textContent = s.belumSelesai;
    $('#st-tenggat').textContent = s.tenggatDekat;
    const el = $('#sync-status');
    if (s.lastSync && s.lastSync.ok === false) {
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
    }
    state.version = s.version;
    clearTimeout(state.statsTimer);
    state.statsTimer = setTimeout(() => { if (state.me) loadStats().catch(() => {}); }, s.pendingSync ? 3000 : 15000);
  }

  function dueLabel(l) {
    if (!l.tenggat || l.status === 'selesai') return '';
    const t = today();
    if (l.tenggat < t) return `<div class="due late">⚠ Lewat tenggat ${esc(fmtDate(l.tenggat))}</div>`;
    if (l.tenggat <= addDays(t, 3)) return `<div class="due soon">⏰ Tenggat ${esc(fmtDate(l.tenggat))}</div>`;
    return `<div class="sub">Tenggat ${esc(fmtDate(l.tenggat))}</div>`;
  }

  function renderTable() {
    $('#letters-body').innerHTML = state.items.map((l) => `
      <tr data-id="${esc(l.id)}">
        <td><b>${esc(l.agenda)}</b>${l.sifat !== 'biasa' ? `<div><span class="badge sifat-${esc(l.sifat)}">${esc(l.sifat)}</span></div>` : ''}</td>
        <td><span class="badge ${esc(l.jenis)}">${l.jenis === 'masuk' ? 'Masuk' : 'Keluar'}</span></td>
        <td>${esc(l.nomor)}<div class="sub">${esc(fmtDate(l.tanggal))}</div></td>
        <td>${esc(l.pihak)}<div class="sub">${l.jenis === 'masuk' ? 'Pengirim' : 'Tujuan'}</div></td>
        <td>${esc(l.perihal)}<div class="sub">${l.files.length > 1 ? `📎 ${l.files.length} berkas` : ''}${l.disposisi.length ? ` · ➡ ${l.disposisi.length} disposisi` : ''}</div></td>
        <td><span class="badge st-${esc(l.status)}">${esc(l.status)}</span>${dueLabel(l)}</td>
        <td class="right"><a class="btn ghost small" href="/api/letters/${encodeURIComponent(l.id)}/file" data-stop>Unduh</a></td>
      </tr>`).join('');
    const empty = $('#empty');
    empty.classList.toggle('hidden', state.items.length > 0);
    const hasFilter = [...filterParams().keys()].length > 0;
    empty.innerHTML = hasFilter ? 'Tidak ada surat yang cocok.' : can('tulis') ? 'Belum ada surat. Klik <b>+ Tambah Surat</b> untuk mulai mengarsipkan.' : 'Belum ada surat.';
  }

  $('#letters-body').addEventListener('click', (e) => {
    if (e.target.closest('[data-stop]')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) openDetail(tr.dataset.id);
  });

  function setTab(jenis) {
    $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.jenis === jenis));
    state.jenis = jenis;
  }
  $$('.tab').forEach((b) => b.addEventListener('click', () => { setTab(b.dataset.jenis); reload(); }));
  const reload = () => loadLetters().catch((e) => toast(e.message, true));

  // Kartu statistik sebagai filter cepat.
  $$('.stat').forEach((b) => b.addEventListener('click', () => {
    const f = $('#filter-form');
    f.reset();
    const q = b.dataset.quick;
    setTab(q === 'masuk' || q === 'keluar' ? q : '');
    if (q === 'belum') f.status.value = 'belum';
    f.tenggat.value = q === 'tenggat' ? '1' : '';
    $$('.stat').forEach((x) => x.classList.toggle('active', x === b && q !== ''));
    reload();
  }));

  let searchTimer;
  $('#filter-form').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(reload, 250); });
  $('#filter-form').addEventListener('submit', (e) => e.preventDefault());
  $('#filter-form').addEventListener('reset', () => { $$('.stat').forEach((x) => x.classList.remove('active')); setTimeout(reload, 0); });
  $('#export-btn').addEventListener('click', () => { window.location.href = `/api/letters/export.csv?${filterParams()}`; });

  // ---------- form surat ----------
  const dlg = $('#letter-dialog');
  const form = $('#letter-form');
  async function updateAutoPreview() {
    if (!form.nomorOtomatis.checked) { $('#auto-preview').textContent = ''; return; }
    try {
      const r = await api(`/nomor-baru?${new URLSearchParams({ tanggal: form.tanggal.value, kode: form.klasifikasi.value })}`);
      $('#auto-preview').textContent = `→ ${r.nomor}`;
    } catch { /* abaikan */ }
  }
  function syncFormLabels() {
    const masuk = form.jenis.value === 'masuk';
    $('#pihak-label').textContent = masuk ? 'Pengirim' : 'Tujuan / penerima';
    $('#diterima-wrap').classList.toggle('hidden', !masuk);
    $('#auto-wrap').classList.toggle('hidden', masuk || !!state.editing);
    if (masuk) form.nomorOtomatis.checked = false;
    form.nomor.disabled = form.nomorOtomatis.checked;
    form.nomor.required = !form.nomorOtomatis.checked;
    updateAutoPreview();
  }
  form.jenis.addEventListener('change', syncFormLabels);
  form.nomorOtomatis.addEventListener('change', syncFormLabels);
  form.tanggal.addEventListener('change', updateAutoPreview);
  form.klasifikasi.addEventListener('input', () => { clearTimeout(form._t); form._t = setTimeout(updateAutoPreview, 300); });

  function openForm(letter = null) {
    state.editing = letter;
    form.reset();
    $('#form-error').textContent = '';
    $('#dialog-title').textContent = letter ? `Ubah Surat ${letter.agenda}` : 'Tambah Surat';
    $('#file-wrap').classList.toggle('hidden', !!letter);
    $('#status-wrap').classList.toggle('hidden', !letter);
    form.berkas.required = !letter;
    if (letter) {
      for (const k of ['jenis', 'sifat', 'nomor', 'tanggal', 'tanggalDiterima', 'pihak', 'perihal', 'klasifikasi', 'keterangan', 'tenggat', 'status']) form[k].value = letter[k] || '';
    } else {
      form.jenis.value = state.jenis || 'masuk';
      form.tanggal.value = today();
      if (form.jenis.value === 'masuk') form.tanggalDiterima.value = today();
    }
    syncFormLabels();
    dlg.showModal();
  }
  $('#add-btn').addEventListener('click', () => openForm());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#save-btn');
    btn.disabled = true; btn.textContent = state.editing ? 'Menyimpan…' : 'Mengunggah ke Telegram…';
    $('#form-error').textContent = '';
    try {
      if (state.editing) {
        const fd = new FormData(form); fd.delete('berkas'); fd.delete('nomorOtomatis');
        const l = await api(`/letters/${encodeURIComponent(state.editing.id)}`, json('PUT', Object.fromEntries(fd)));
        toast('Perubahan disimpan');
        if ($('#detail-dialog').open) renderDetail(l);
      } else {
        const fd = new FormData(form);
        if (form.nomorOtomatis.checked) fd.set('nomor', '');
        const created = await api('/letters', { method: 'POST', body: fd });
        toast(`Tersimpan: agenda ${created.agenda}${form.nomorOtomatis.checked ? `, nomor ${created.nomor}` : ''}`);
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
  }

  function renderDetail(l) {
    state.current = l;
    $('#detail-title').textContent = `${l.jenis === 'masuk' ? 'Surat Masuk' : 'Surat Keluar'} · ${l.agenda}`;
    const statusCtl = CAN.disposisi.includes(state.me.role)
      ? `<select id="status-select">${['baru', 'diproses', 'selesai'].map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select>`
      : esc(l.status);
    const rows = [
      ['Nomor surat', esc(l.nomor)], ['Tanggal surat', esc(fmtDate(l.tanggal))],
      ...(l.jenis === 'masuk' ? [['Pengirim', esc(l.pihak)], ['Tanggal diterima', esc(fmtDate(l.tanggalDiterima))]] : [['Tujuan', esc(l.pihak)]]),
      ['Perihal', esc(l.perihal)], ['Klasifikasi', esc(l.klasifikasi || '-')], ['Sifat', esc(l.sifat)],
      ['Status', statusCtl], ['Tenggat', `${esc(fmtDate(l.tenggat))}${dueLabel(l)}`],
      ['Keterangan', esc(l.keterangan || '-')],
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
        ${can('tulis') && l.files.length > 1 ? `<button class="x" data-del="${esc(f.id)}" title="Hapus lampiran">✕</button>` : ''}
      </li>`).join('');
    showPreview(l);

    // disposisi
    const canDispo = can('disposisi');
    $('#dispo-list').innerHTML = l.disposisi.length ? l.disposisi.map((d) => `
      <div class="dispo" data-did="${esc(d.id)}">
        <div class="head"><b>➡ ${esc(d.kepada)}</b><span class="badge st-${d.status === 'proses' ? 'diproses' : d.status === 'belum' ? 'baru' : 'selesai'}">${esc(d.status)}</span></div>
        <div>${esc(d.instruksi)}</div>
        <div class="meta">oleh ${esc(d.by || '-')} · ${esc(fmtTime(d.at))}${d.batas ? ` · batas ${esc(fmtDate(d.batas))}` : ''}</div>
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
  }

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

  $('#dispo-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    const l = await act(() => api(`/letters/${encodeURIComponent(state.current.id)}/disposisi`, json('POST', body)), 'Disposisi ditambahkan');
    if (l) e.target.reset();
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
    if (!confirm(`Hapus surat ${l.agenda} (${l.nomor})? Semua berkasnya di Telegram juga akan dihapus.`)) return;
    try {
      const r = await api(`/letters/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
      ddlg.close();
      toast(r.warning || 'Surat dihapus', !!r.warning);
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
        <td><input data-f="nama" value="${esc(u.nama)}"></td>
        <td><select data-f="role" ${locked(u) ? 'disabled' : ''}>${roleOptions(u.role)}</select></td>
        <td><input data-f="password" type="password" placeholder="${locked(u) ? 'dikunci' : 'kosongkan bila tetap'}" autocomplete="new-password" ${locked(u) ? 'disabled' : ''}></td>
        <td class="right">${locked(u) ? '<span class="muted">🔒 hanya Super Admin</span>' : `<button class="btn ghost small" data-save>Simpan</button>
          ${isMe(u) ? '' : '<button class="btn danger small" data-remove>Hapus</button>'}`}</td>
      </tr>`).join('');
    $('#user-form select[name=role]').innerHTML = roleOptions('staf');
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
        $$('[data-f]', tr).forEach((el) => { if (!el.disabled) body[el.dataset.f] = el.value; });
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
    await loadSettings().catch(() => {});
    const s = state.settings;
    for (const k of ['namaInstansi', 'kodeInstansi', 'formatNomor', 'pengingatJam']) sform[k].value = s[k] ?? '';
    sform.pengingatAktif.checked = !!s.pengingatAktif;
    $('#settings-error').textContent = '';
    formatPreview();
    sdlg.showModal();
  });
  sform.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = Object.fromEntries(new FormData(sform));
      body.pengingatAktif = sform.pengingatAktif.checked;
      await api('/settings', json('PUT', body));
      await loadSettings();
      sdlg.close();
      toast('Pengaturan disimpan');
    } catch (err) { $('#settings-error').textContent = err.message; }
  });

  // ---------- ganti password ----------
  $('#me-btn').addEventListener('click', () => { $('#password-form').reset(); $('#password-error').textContent = ''; $('#password-dialog').showModal(); });
  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/me/password', json('PUT', Object.fromEntries(new FormData(e.target))));
      $('#password-dialog').close();
      toast('Password diganti');
    } catch (err) { $('#password-error').textContent = err.message; }
  });

  // ---------- laporan ----------
  const rform = $('#report-form');
  $('#report-btn').addEventListener('click', () => {
    rform.jenis.value = state.jenis;
    $('#report-dialog').showModal();
  });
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
    window.open(`/cetak/agenda?${p}`, '_blank');
    $('#report-dialog').close();
  });

  // ---------- mulai ----------
  api('/config').then((c) => { $('#max-size').textContent = `(maks. ${c.maxFileMb} MB per berkas)`; }).catch(() => {});
  fetch('/api/me', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : Promise.reject(r)))
    .then((r) => showApp(r.user))
    .catch(() => showLogin());
})();
