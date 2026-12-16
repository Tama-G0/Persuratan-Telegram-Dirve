'use strict';
const { localDate } = require('./store');

const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const tgl = (d) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${BULAN[Number(m) - 1]} ${y}`; };

function formatReminder(items, today = localDate()) {
  const lines = ['⏰ <b>Pengingat tenggat surat</b>', ''];
  for (const it of items) {
    const l = it.letter;
    const when = it.tenggat < today ? `⚠️ lewat (${tgl(it.tenggat)})` : it.tenggat === today ? '🔴 hari ini' : `🟡 ${tgl(it.tenggat)}`;
    const what = it.jenis === 'disposisi' ? `Disposisi ke ${esc(it.disposisi.kepada)}` : 'Surat';
    // Surat rahasia: hanya nomor agenda, tanpa nomor surat, perihal, atau tujuan disposisi.
    if (l.sifat === 'rahasia') lines.push(`${when} · ${it.jenis === 'disposisi' ? 'Disposisi' : 'Surat'} 🔒 rahasia\n<b>${esc(l.agenda)}</b>`);
    else lines.push(`${when} · ${what}\n<b>${esc(l.agenda)}</b> ${esc(l.nomor)}\n${esc(l.perihal)}`);
    lines.push('');
  }
  lines.push('#PENGINGAT');
  return lines.join('\n').slice(0, 4000);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

/**
 * Mengirim pengingat harian ke channel penyimpanan untuk surat/disposisi yang
 * tenggatnya hari ini, besok, atau sudah lewat. Hanya sekali per hari untuk semua perangkat.
 */
function startReminders({ store, telegram, chatId, intervalMs = 10 * 60 * 1000, logger = console }) {
  async function tick() {
    try {
      const hour = new Date().getHours();
      if (!store.settings.pengingatAktif || hour < (store.settings.pengingatJam ?? 7)) return;
      if (store.meta.pengingatTerakhir === localDate()) return;
      const items = await store.claimReminder();
      if (items && items.length) {
        await telegram.sendMessage(chatId, formatReminder(items), { parse_mode: 'HTML' });
        logger.info(`[pengingat] ${items.length} pengingat dikirim`);
      }
    } catch (e) {
      logger.warn(`[pengingat] gagal: ${e.message}`);
    }
  }
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  setTimeout(tick, 15000).unref();
  return { tick, stop: () => clearInterval(timer) };
}

module.exports = { startReminders, formatReminder };
