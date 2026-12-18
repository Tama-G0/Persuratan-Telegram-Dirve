'use strict';
// Notifikasi ke Telegram pribadi pengguna (disposisi baru, konsep surat menunggu persetujuan,
// keputusan konsep). Pengguna menghubungkan akunnya sekali lewat kode dari aplikasi.
const akses = require('./akses');

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const lc = (s) => String(s || '').toLowerCase();
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const tgl = (d) => { if (!d) return '-'; const [y, m, dd] = d.split('-'); return `${Number(dd)} ${BULAN[Number(m) - 1]} ${y}`; };

function createNotifier({ store, logger = console }) {
  const send = async (u, text) => {
    if (!u || !u.telegramId) return false;
    try {
      await store.tg.sendMessage(u.telegramId, text, { parse_mode: 'HTML', disable_web_page_preview: true });
      return true;
    } catch (e) {
      logger.warn(`[notifikasi] gagal ke ${u.username}: ${e.message}`);
      return false;
    }
  };
  const nama = (username) => { const u = store.getUser(username); return (u && u.nama) || username || '-'; };
  // Ringkasan surat; surat rahasia hanya nomor agenda.
  const ringkas = (l) => (l.sifat === 'rahasia'
    ? `<b>${esc(l.agenda)}</b> 🔒 surat rahasia (buka aplikasi untuk melihat)`
    : `<b>${esc(l.agenda)}</b> · ${esc(l.nomor)}\n${esc(l.jenis === 'masuk' ? 'Dari' : 'Kepada')}: ${esc(l.pihak)}\nPerihal: ${esc(l.perihal)}`);

  return {
    /** Penerima disposisi (akun, atau semua akun di unit tujuan) yang bisa melihat surat itu. */
    async disposisiBaru(l, d, actor) {
      const targets = store.activeUsers().filter((u) => lc(u.username) !== lc(actor && actor.username)
        && ((d.kepadaUser && lc(d.kepadaUser) === lc(u.username)) || (d.kepadaUnit && u.unit && lc(d.kepadaUnit) === lc(u.unit)))
        && akses.canSeeLetter(u, l));
      const text = `📌 <b>Disposisi baru untuk Anda</b>\n\n${ringkas(l)}\n\nInstruksi: ${esc(d.instruksi)}${d.batas ? `\nBatas waktu: ${esc(tgl(d.batas))}` : ''}\nDari: ${esc(nama(d.by))}`;
      let n = 0;
      for (const u of targets) if (await send(u, text)) n++;
      return n;
    },
    /** Konsep surat keluar baru/diajukan ulang → para pemberi persetujuan. */
    async konsepDiajukan(l, actor) {
      const targets = store.activeUsers().filter((u) => lc(u.username) !== lc(actor && actor.username)
        && u.role !== 'superadmin' && akses.canApproveKonsep(u, l));
      const text = `✍️ <b>Konsep surat keluar menunggu persetujuan</b>\n\n${l.sifat === 'rahasia' ? '🔒 surat rahasia' : `Kepada: ${esc(l.pihak)}\nPerihal: ${esc(l.perihal)}`}\nDiajukan oleh: ${esc(nama(l.createdBy))}`;
      let n = 0;
      for (const u of targets) if (await send(u, text)) n++;
      return n;
    },
    /** Keputusan konsep → pencatat. */
    async konsepDiputuskan(l, actor) {
      const p = l.persetujuan || {};
      const ok = p.status === 'disetujui';
      const text = ok
        ? `✅ <b>Konsep surat disetujui</b> oleh ${esc(nama(actor.username))}\n\n${ringkas(l)}${p.catatan ? `\nCatatan: ${esc(p.catatan)}` : ''}`
        : `↩️ <b>Konsep surat dikembalikan</b> oleh ${esc(nama(actor.username))}\n\nPerihal: ${esc(l.sifat === 'rahasia' ? 'surat rahasia' : l.perihal)}\nCatatan perbaikan: ${esc(p.catatan)}`;
      return send(store.getUser(l.createdBy), text);
    },
    send,
  };
}

module.exports = { createNotifier };
