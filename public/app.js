'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const fmtDate = (d) => { if (!d) return '-'; const [y, m, dd] = d.split('-'); return `${Number(dd)} ${BULAN[Number(m) - 1]} ${y}`; };
  const fmtSize = (b) => !b ? '-' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;

  const state = { jenis: '', items: [], current: null, editing: null, version: null, statsTimer: null };

  async function api(path, opts = {}) {
    const res = await fetch(`/api${path}`, { credentials: 'same-origin', ...opts });
    let data = null;
    try { data = await res.json(); } catch { /* kosong */ }
    if (res.status === 401 && path !== '/login' && path !== '/me') { showLogin(); throw new Error('Sesi berakhir, silakan login lagi'); }
    if (!res.ok) throw new Error((data && data.error) || `Gagal (HTTP ${res.status})`);
    return data;
  }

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
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
  }
  async function showApp(user) {
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#user-name').textContent = user;
    await Promise.all([loadLetters(), loadStats()]);
  }
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-error').textContent = '';
    const fd = new FormData(e.target);
    try {
      const r = await api('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(fd)) });
      e.target.reset();
      await showApp(r.user);
    } catch (err) { $('#login-error').textContent = err.message; }
  });
  $('#logout-btn').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); showLogin(); });

  // ---------- data ----------
  function filterParams() {
    const fd = new FormData($('#filter-form'));
    const p = new URLSearchParams();
    for (const [k, v] of fd) if (v) p.set(k, v);
    if (state.jenis) p.set('jenis', state.jenis);
    return p;
  }

  async function loadLetters() {
    const { items } = await api(`/letters?${filterParams()}`);
    state.items = items;
    renderTable();
  }

  async function loadStats() {
    const s = await api('/stats');
    $('#st-total').textContent = s.total;
    $('#st-masuk').textContent = s.masuk;
    $('#st-keluar').textContent = s.keluar;
    $('#st-tahun').textContent = s.tahunIni;
    const el = $('#sync-status');
    if (s.lastSync && s.lastSync.ok === false) {
      el.textContent = '⚠ Sinkron Telegram tertunda';
      el.title = s.lastSync.error || '';
      el.className = 'sync warn';
    } else if (s.pendingSync) {
      el.textContent = '⟳ Menyinkronkan…'; el.title = ''; el.className = 'sync';
    } else {
      el.textContent = '✓ Tersimpan di Telegram'; el.title = s.lastSync && s.lastSync.at ? `Sinkron terakhir: ${new Date(s.lastSync.at).toLocaleString('id-ID')}` : ''; el.className = 'sync';
    }
    // Perubahan dari perangkat lain: muat ulang daftar.
    if (state.version && s.version !== state.version && !document.querySelector('dialog[open]')) loadLetters().catch(() => {});
    state.version = s.version;
    clearTimeout(state.statsTimer);
    state.statsTimer = setTimeout(() => { if (!$('#app-view').classList.contains('hidden')) loadStats().catch(() => {}); }, s.pendingSync ? 3000 : 15000);
  }

  function renderTable() {
    const body = $('#letters-body');
    body.innerHTML = state.items.map((l) => `
      <tr data-id="${esc(l.id)}">
        <td><b>${esc(l.agenda)}</b></td>
        <td><span class="badge ${esc(l.jenis)}">${l.jenis === 'masuk' ? 'Masuk' : 'Keluar'}</span></td>
        <td>${esc(l.nomor)}<div class="sub">${esc(fmtDate(l.tanggal))}</div></td>
        <td>${esc(l.pihak)}<div class="sub">${l.jenis === 'masuk' ? 'Pengirim' : 'Tujuan'}</div></td>
        <td>${esc(l.perihal)}${l.klasifikasi ? `<div class="sub">${esc(l.klasifikasi)}</div>` : ''}</td>
        <td><span class="badge sifat-${esc(l.sifat)}">${esc(l.sifat)}</span></td>
        <td class="right"><a class="btn ghost small" href="/api/letters/${encodeURIComponent(l.id)}/file" data-stop>Unduh</a></td>
      </tr>`).join('');
    $('#empty').classList.toggle('hidden', state.items.length > 0);
    const hasFilter = [...filterParams().keys()].length > 0;
    $('#empty').innerHTML = hasFilter ? 'Tidak ada surat yang cocok dengan pencarian.' : 'Belum ada surat. Klik <b>+ Tambah Surat</b> untuk mulai mengarsipkan.';
  }

  $('#letters-body').addEventListener('click', (e) => {
    if (e.target.closest('[data-stop]')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) openDetail(tr.dataset.id);
  });

  $$('.tab').forEach((b) => b.addEventListener('click', () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === b));
    state.jenis = b.dataset.jenis;
    loadLetters().catch((e) => toast(e.message, true));
  }));
  let searchTimer;
  $('#filter-form').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => loadLetters().catch((e) => toast(e.message, true)), 250); });
  $('#filter-form').addEventListener('submit', (e) => e.preventDefault());
  $('#filter-form').addEventListener('reset', () => setTimeout(() => loadLetters().catch(() => {}), 0));
  $('#export-btn').addEventListener('click', () => { window.location.href = `/api/letters/export.csv?${filterParams()}`; });

  // ---------- form ----------
  const dlg = $('#letter-dialog');
  const form = $('#letter-form');
  function syncFormLabels() {
    const masuk = form.jenis.value === 'masuk';
    $('#pihak-label').textContent = masuk ? 'Pengirim' : 'Tujuan / penerima';
    $('#diterima-wrap').classList.toggle('hidden', !masuk);
  }
  form.jenis.addEventListener('change', syncFormLabels);

  function openForm(letter = null) {
    state.editing = letter;
    form.reset();
    $('#form-error').textContent = '';
    $('#dialog-title').textContent = letter ? `Ubah Surat ${letter.agenda}` : 'Tambah Surat';
    $('#file-wrap').classList.toggle('hidden', !!letter);
    form.berkas.required = !letter;
    if (letter) {
      for (const k of ['jenis', 'sifat', 'nomor', 'tanggal', 'tanggalDiterima', 'pihak', 'perihal', 'klasifikasi', 'keterangan']) form[k].value = letter[k] || '';
    } else {
      form.jenis.value = state.jenis || 'masuk';
      const now = new Date(); form.tanggal.value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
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
        const fd = new FormData(form); fd.delete('berkas');
        await api(`/letters/${encodeURIComponent(state.editing.id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(fd)) });
        toast('Perubahan disimpan');
      } else {
        const created = await api('/letters', { method: 'POST', body: new FormData(form) });
        toast(`Surat tersimpan dengan nomor agenda ${created.agenda}`);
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
  function openDetail(id) {
    const l = state.items.find((x) => x.id === id);
    if (!l) return;
    state.current = l;
    $('#detail-title').textContent = `${l.jenis === 'masuk' ? 'Surat Masuk' : 'Surat Keluar'} · ${l.agenda}`;
    const rows = [
      ['Nomor surat', l.nomor], ['Tanggal surat', fmtDate(l.tanggal)],
      ...(l.jenis === 'masuk' ? [['Pengirim', l.pihak], ['Tanggal diterima', fmtDate(l.tanggalDiterima)]] : [['Tujuan', l.pihak]]),
      ['Perihal', l.perihal], ['Klasifikasi', l.klasifikasi || '-'], ['Sifat', l.sifat],
      ['Keterangan / disposisi', l.keterangan || '-'],
      ['Berkas', `${l.file ? l.file.name : '-'} (${fmtSize(l.file && l.file.size)})`],
      ['Dicatat', `${new Date(l.createdAt).toLocaleString('id-ID')}${l.createdBy ? ` oleh ${l.createdBy}` : ''}`],
    ];
    $('#detail-meta').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    const url = `/api/letters/${encodeURIComponent(l.id)}/file`;
    $('#detail-download').href = url;
    const mime = (l.file && l.file.mime) || '';
    const pv = $('#detail-preview');
    if (mime === 'application/pdf') pv.innerHTML = `<iframe src="${url}?inline=1" title="Pratinjau surat"></iframe>`;
    else if (/^image\/(png|jpeg|webp)$/.test(mime)) pv.innerHTML = `<img src="${url}?inline=1" alt="Pratinjau surat">`;
    else pv.innerHTML = '<p class="muted">Pratinjau tidak tersedia untuk jenis berkas ini. Silakan unduh berkas.</p>';
    ddlg.showModal();
  }
  $('#detail-edit').addEventListener('click', () => { const l = state.current; ddlg.close(); openForm(l); });
  $('#detail-delete').addEventListener('click', async () => {
    const l = state.current;
    if (!confirm(`Hapus surat ${l.agenda} (${l.nomor})? Berkas di Telegram juga akan dihapus.`)) return;
    try {
      const r = await api(`/letters/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
      ddlg.close();
      toast(r.warning || 'Surat dihapus', !!r.warning);
      await Promise.all([loadLetters(), loadStats()]);
    } catch (err) { toast(err.message, true); }
  });
  ddlg.addEventListener('close', () => { $('#detail-preview').innerHTML = ''; });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  // ---------- mulai ----------
  api('/config').then((c) => { $('#max-size').textContent = `(maks. ${c.maxFileMb} MB)`; }).catch(() => {});
  api('/me').then((r) => showApp(r.user)).catch(() => showLogin());
})();
