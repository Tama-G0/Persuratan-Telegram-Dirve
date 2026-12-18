'use strict';
// Mengganti bot / channel penyimpanan Telegram dari aplikasi (Super Admin):
// - "pindah": seluruh berkas diunggah ulang ke channel baru, lalu indeks ditulis di sana.
//   Channel lama diberi tanda "sudah dipindah" agar komputer lain berhenti menulis ke sana.
// - "pakai": beralih ke channel yang sudah berisi arsip (mis. komputer kedua setelah pindah).
const { allFiles } = require('./backup');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOVED_KEY = 'dipindahKe';

/** Menjalankan panggilan Telegram, menunggu bila terkena batas kecepatan (HTTP 429). */
async function withRetry(fn, tries = 8) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const m = /retry after (\d+)/i.exec(e.message || '');
      if (i >= tries || !(e.code === 429 || m)) throw e;
      await sleep(((m ? Number(m[1]) : 3) + 1) * 1000);
    }
  }
}

function installKoneksi(Store) {
  const P = Store.prototype;

  /** Info tanda pindah di indeks channel ini, atau null. */
  P.movedInfo = function movedInfo() {
    const v = this.meta && this.meta[MOVED_KEY];
    if (!v) return null;
    const [at, ...rest] = String(v).split('|');
    return { at, ke: rest.join('|') };
  };

  /**
   * Memindahkan seluruh arsip ke channel lain (boleh dengan bot lain).
   * @param {import('./telegram').TelegramClient} tg2 klien bot tujuan
   * @param {string} chat2 ID channel tujuan
   * @param {{judul?: string, onProgress?: (n:number,total:number)=>void, jeda?: number}} opts
   */
  P.migrateTo = async function migrateTo(tg2, chat2, { judul = '', onProgress = () => {}, jeda = 0 } = {}) {
    if (this._pindah) throw Object.assign(new Error('Pemindahan arsip sedang berjalan'), { status: 409 });
    await this._mutateChain;
    await this.flush();
    await this.refresh({ force: true });
    this._pindah = true;
    const gagal = [];
    try {
      const items = allFiles(this);
      let n = 0;
      onProgress(0, items.length);
      const baru = new Map();
      for (const it of items) {
        const f = it.file;
        try {
          const res = await withRetry(() => this.tg.fetchFile(f.fileId));
          const buffer = Buffer.from(await res.arrayBuffer());
          const caption = it.kind === 'surat' ? require('./store').caption(it.owner)
            : `#CUTI ${it.owner.nomor || ''}\nPemohon: ${it.owner.nama || ''}`.slice(0, 1024);
          const msg = await withRetry(() => tg2.sendDocument(chat2, { buffer, filename: f.name, mimetype: f.mime, caption }));
          const doc = msg.document || {};
          baru.set(f, { fileId: doc.file_id, fileUniqueId: doc.file_unique_id, messageId: msg.message_id });
        } catch (e) {
          gagal.push({ name: f.name, error: e.message });
        }
        onProgress(++n, items.length);
        if (jeda) await sleep(jeda);
      }
      // Tandai channel lama: komputer lain yang masih memakai channel ini berhenti menyimpan ke sana.
      this.meta[MOVED_KEY] = `${new Date().toISOString()}|${judul || chat2}`;
      this.updatedAt = new Date().toISOString();
      this._dirty = true;
      await this._doSync();
      if (this._dirty) throw new Error(`Gagal menandai channel lama: ${this.lastSync.error || ''}`);
      // Beralih ke channel baru.
      delete this.meta[MOVED_KEY];
      for (const [f, v] of baru) Object.assign(f, v);
      this.tg = tg2;
      this.chatId = chat2;
      this.indexMessageId = null;
      this._lastRefresh = 0;
      this.updatedAt = new Date().toISOString();
      this._log(null, 'arsip dipindah ke channel baru', `${judul || chat2}: ${baru.size} berkas${gagal.length ? `, ${gagal.length} gagal` : ''}`);
      this._dirty = true;
      await this._doSync(); // bila gagal, dicoba ulang otomatis ke channel baru
      return { berkas: items.length, dipindah: baru.size, gagal, peringatan: this._dirty ? `Indeks belum tersimpan di channel baru: ${this.lastSync.error || ''}` : '' };
    } finally {
      this._pindah = false;
    }
  };
}

module.exports = { installKoneksi, withRetry, MOVED_KEY };
