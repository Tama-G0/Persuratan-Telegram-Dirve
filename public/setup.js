'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const form = $('#setup-form');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const data = () => Object.fromEntries(new FormData(form));
  const err = (m) => { $('#setup-error').textContent = m || ''; if (m) $('#setup-ok').textContent = ''; };
  const ok = (m) => { $('#setup-ok').textContent = m || ''; if (m) $('#setup-error').textContent = ''; };

  async function post(path, body) {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `Gagal (HTTP ${res.status})`);
    return j;
  }

  // Jika aplikasi sudah diatur, kembali ke halaman utama.
  fetch('/api/setup/status').then((r) => { if (r.status !== 200) location.replace('/'); }).catch(() => {});

  $('#find-btn').addEventListener('click', async () => {
    const btn = $('#find-btn');
    btn.disabled = true; $('#find-msg').textContent = 'Mencari…'; $('#chat-list').innerHTML = '';
    try {
      const { chats } = await post('/api/setup/find-chats', { botToken: form.botToken.value.trim() });
      if (!chats.length) {
        $('#find-msg').textContent = 'Belum ada channel ditemukan. Pastikan bot sudah jadi admin, kirim satu pesan di channel, lalu coba lagi.';
      } else {
        $('#find-msg').textContent = 'Pilih channel penyimpanan:';
        $('#chat-list').innerHTML = chats.map((c) => `
          <label class="chat-item"><input type="radio" name="pick" value="${esc(c.id)}"> <b>${esc(c.title)}</b> <span class="muted">${esc(c.type)} · ${esc(c.id)}</span></label>`).join('');
        if (chats.length === 1) { form.chatId.value = chats[0].id; $('#chat-list input').checked = true; form.chatId.dispatchEvent(new Event('input')); }
      }
    } catch (e) {
      $('#find-msg').textContent = e.message;
    } finally { btn.disabled = false; }
  });
  $('#chat-list').addEventListener('change', (e) => { if (e.target.name === 'pick') form.chatId.value = e.target.value; });

  // Channel yang sudah dipakai komputer lain: tidak perlu membuat akun baru.
  function showExisting(ex) {
    const has = !!(ex && ex.account);
    $('#account-step').classList.toggle('hidden', has);
    $('#existing-step').classList.toggle('hidden', !has);
    form.adminPassword.required = !has;
    form.adminUsername.required = !has;
    if (has) $('#existing-msg').innerHTML = `Channel ini sudah berisi <b>${ex.letters} surat</b> dan <b>${esc(ex.account)}</b> dari perangkat lain. Setelah disimpan, login dengan akun Anda yang sudah ada.`;
  }
  let checkTimer;
  form.chatId.addEventListener('input', () => {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      const d = data();
      if (d.botToken && d.chatId) post('/api/setup/test', { botToken: d.botToken, chatId: d.chatId }).then((r) => showExisting(r.existing)).catch(() => showExisting(null));
    }, 600);
  });
  $('#chat-list').addEventListener('change', () => form.chatId.dispatchEvent(new Event('input')));

  $('#test-btn').addEventListener('click', async () => {
    const btn = $('#test-btn'); btn.disabled = true; err(); ok('Menguji…');
    try {
      const d = data();
      const r = await post('/api/setup/test', { botToken: d.botToken, chatId: d.chatId });
      ok(r.chat ? `Berhasil: bot @${r.bot} siap menyimpan surat di "${r.chat}".` : `Token valid (bot @${r.bot}). Sekarang isi ID channel.`);
      showExisting(r.existing);
    } catch (e) { err(e.message); } finally { btn.disabled = false; }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#save-btn'); btn.disabled = true; btn.textContent = 'Menyimpan…'; err(); ok();
    try {
      const d = data(); delete d.pick;
      const r = await post('/api/setup', d);
      ok(`Tersimpan. Menghubungkan ke "${r.chat}"…`);
      for (let i = 0; i < 40; i++) {
        await new Promise((s) => setTimeout(s, 500));
        const s = await fetch('/api/setup/status').catch(() => null);
        if (s && s.status !== 200) { location.replace('/'); return; }
      }
      err('Aplikasi belum siap. Tutup lalu buka ulang aplikasi.');
    } catch (e2) { err(e2.message); btn.disabled = false; btn.textContent = 'Simpan & mulai'; }
  });
})();
