'use strict';
/**
 * Bot pencarian surat di Telegram (bisa dipakai dari HP):
 *   /cari <kata>   cari surat
 *   /terbaru       10 surat terakhir
 *   /surat <agenda> detail & berkas, mis. /surat SM/0001/2026
 *   /tenggat       surat yang tenggatnya dekat
 * Hanya anggota channel/grup penyimpanan yang bisa memakai bot. Surat bersifat rahasia dan surat Kerjasama tidak ditampilkan.
 */
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const tgl = (d) => { if (!d) return '-'; const [y, m, dd] = d.split('-'); return `${Number(dd)} ${BULAN[Number(m) - 1]} ${y}`; };
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const HELP = [
  '📨 <b>Bot Arsip Surat</b>',
  '',
  '/cari <i>kata</i> — cari surat (nomor, perihal, pengirim, agenda)',
  '/terbaru — 10 surat terakhir',
  '/surat <i>agenda</i> — detail & berkas, contoh: /surat SM/0001/2026',
  '/tenggat — surat yang tenggatnya dekat',
].join('\n');

const COMMANDS = [
  { command: 'cari', description: 'Cari surat' },
  { command: 'terbaru', description: '10 surat terakhir' },
  { command: 'surat', description: 'Detail surat berdasarkan nomor agenda' },
  { command: 'tenggat', description: 'Surat dengan tenggat dekat' },
  { command: 'bantuan', description: 'Cara memakai bot' },
];

function createBot({ store, telegram, chatId, logger = console }) {
  const memberCache = new Map();

  async function isMember(userId) {
    const c = memberCache.get(userId);
    if (c && c.until > Date.now()) return c.ok;
    let ok = false;
    try {
      const m = await telegram.getChatMember(chatId, userId);
      ok = ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
    } catch { ok = false; }
    memberCache.set(userId, { ok, until: Date.now() + 10 * 60 * 1000 });
    return ok;
  }

  // Surat rahasia dan surat ruang Kerjasama tidak ditampilkan lewat bot.
  const hidden = (l) => !l || l.sifat === 'rahasia' || l.ruang === 'kerjasama';
  const visible = (items) => items.filter((l) => !hidden(l));

  function line(l) {
    const icon = l.jenis === 'masuk' ? '📥' : '📤';
    const st = l.status === 'selesai' ? '✅' : l.status === 'diproses' ? '🔄' : '🆕';
    return `${icon} <b>${esc(l.agenda)}</b> ${st}\n${esc(l.nomor)} · ${esc(tgl(l.tanggal))}\n${esc(l.pihak)} — ${esc(l.perihal)}`;
  }

  function keyboard(items) {
    return {
      inline_keyboard: items.slice(0, 10).map((l) => [{ text: `📎 Kirim berkas ${l.agenda}`, callback_data: `f:${l.id}` }]),
    };
  }

  async function sendList(chat, title, items) {
    if (!items.length) return telegram.sendMessage(chat, `${title}\n\nTidak ada surat yang cocok.`, { parse_mode: 'HTML' });
    const shown = items.slice(0, 10);
    const more = items.length > shown.length ? `\n\n…dan ${items.length - shown.length} surat lainnya. Perjelas kata kunci.` : '';
    return telegram.sendMessage(chat, `${title}\n\n${shown.map(line).join('\n\n')}${more}`, { parse_mode: 'HTML', reply_markup: keyboard(shown) });
  }

  async function sendDetail(chat, l) {
    const lines = [line(l), ''];
    if (l.klasifikasi) lines.push(`Klasifikasi: ${esc(l.klasifikasi)}`);
    lines.push(`Sifat: ${esc(l.sifat)} · Status: ${esc(l.status)}`);
    if (l.tenggat) lines.push(`Tenggat: ${esc(tgl(l.tenggat))}`);
    for (const d of l.disposisi) lines.push(`➡️ ${esc(d.kepada)}: ${esc(d.instruksi)} (${esc(d.status)})`);
    lines.push(`Berkas: ${l.files.length}`);
    return telegram.sendMessage(chat, lines.join('\n'), { parse_mode: 'HTML', reply_markup: keyboard([l]) });
  }

  async function sendFiles(chat, l) {
    for (const f of l.files) {
      if (f.messageId) await telegram.copyMessage(chat, chatId, f.messageId);
    }
  }

  async function handleUpdate(u) {
    if (u.callback_query) {
      const q = u.callback_query;
      if (!q.message || q.message.chat.type !== 'private') return;
      if (!(await isMember(q.from.id))) return telegram.answerCallbackQuery(q.id, 'Akses ditolak');
      const id = String(q.data || '').replace(/^f:/, '');
      const l = store.get(id);
      if (hidden(l)) return telegram.answerCallbackQuery(q.id, 'Surat tidak ditemukan');
      await telegram.answerCallbackQuery(q.id, 'Mengirim berkas…');
      return sendFiles(q.message.chat.id, l);
    }
    const msg = u.message;
    if (!msg || !msg.text || msg.chat.type !== 'private') return;
    const chat = msg.chat.id;
    // Menghubungkan akun aplikasi untuk notifikasi (tidak perlu jadi anggota channel).
    const link = /^\/(?:start\s+hub_|hubungkan\s+)([a-f0-9]{6,20})\s*$/i.exec(msg.text.trim());
    if (link) {
      await store.refresh({ force: true }).catch(() => {});
      const user = await store.linkTelegram(link[1], msg.from);
      return telegram.sendMessage(chat, user
        ? `✅ Akun <b>${esc(user.nama || user.username)}</b> terhubung. Notifikasi disposisi dan persetujuan surat akan dikirim ke sini.`
        : 'Kode tidak valid atau sudah kedaluwarsa. Buat kode baru dari menu Notifikasi Telegram di aplikasi.', { parse_mode: 'HTML' });
    }
    if (!(await isMember(msg.from.id))) {
      return telegram.sendMessage(chat, 'Maaf, bot ini hanya untuk anggota channel arsip surat. Minta admin menambahkan Anda ke channel.');
    }
    await store.refresh().catch(() => {});
    const [cmdRaw, ...rest] = msg.text.trim().split(/\s+/);
    const cmd = cmdRaw.toLowerCase().replace(/@.*$/, '');
    const arg = rest.join(' ');
    switch (cmd) {
      case '/start':
      case '/bantuan':
      case '/help':
        return telegram.sendMessage(chat, HELP, { parse_mode: 'HTML' });
      case '/cari':
        if (!arg) return telegram.sendMessage(chat, 'Tulis kata kuncinya, contoh: /cari undangan rapat');
        return sendList(chat, `🔎 Hasil pencarian "<b>${esc(arg)}</b>":`, visible(store.list({ q: arg })));
      case '/terbaru':
        return sendList(chat, '🗂 <b>Surat terbaru</b>', visible([...store.letters]
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))));
      case '/tenggat': {
        const seen = new Set();
        const items = store.dueSoon(3).map((x) => x.letter).filter((l) => !seen.has(l.id) && seen.add(l.id));
        return sendList(chat, '⏰ <b>Tenggat dalam 3 hari</b>', visible(items));
      }
      case '/surat': {
        const l = store.findByAgenda(arg);
        if (hidden(l)) return telegram.sendMessage(chat, 'Surat dengan nomor agenda itu tidak ditemukan.');
        return sendDetail(chat, l);
      }
      default:
        // Teks biasa dianggap pencarian.
        if (!msg.text.startsWith('/')) {
          return sendList(chat, `🔎 Hasil pencarian "<b>${esc(msg.text)}</b>":`, visible(store.list({ q: msg.text })));
        }
        return telegram.sendMessage(chat, HELP, { parse_mode: 'HTML' });
    }
  }

  let running = false;
  let offset = 0;
  async function loop() {
    while (running) {
      try {
        const updates = await telegram.getUpdates({ offset, timeout: 30, allowed_updates: ['message', 'callback_query'] });
        for (const u of updates) {
          offset = u.update_id + 1;
          await handleUpdate(u).catch((e) => logger.warn(`[bot] ${e.message}`));
        }
      } catch (e) {
        // 409: bot sedang dilayani perangkat lain -> coba lagi nanti.
        const wait = e.code === 409 ? 60000 : 10000;
        if (e.code !== 409) logger.warn(`[bot] ${e.message}`);
        await new Promise((r) => setTimeout(r, wait).unref());
      }
    }
  }

  return {
    handleUpdate,
    start() {
      if (running) return;
      running = true;
      telegram.setMyCommands(COMMANDS).catch(() => {});
      loop();
    },
    stop() { running = false; },
  };
}

module.exports = { createBot };
