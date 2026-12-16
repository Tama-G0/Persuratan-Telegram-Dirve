'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { TelegramClient } = require('../src/telegram');
const { LetterStore } = require('../src/store');
const { createBot } = require('../src/bot');

test('bot pencarian: hanya anggota, cari, detail, kirim berkas, sembunyikan rahasia', async (t) => {
  const tg = await startFakeTelegram();
  t.after(() => tg.server.close());
  const telegram = new TelegramClient({ token: tg.token, apiBase: tg.base });
  const store = new LetterStore({ telegram, chatId: '-100', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'bot-')), syncDelayMs: 50, logger: { info() {}, warn() {}, error() {} } });
  await store.init();
  const file = { buffer: Buffer.from('%PDF'), originalname: 'u.pdf', mimetype: 'application/pdf', size: 4 };
  const l = await store.create({ jenis: 'masuk', nomor: '005/UND', tanggal: '2026-12-01', pihak: 'Dinas', perihal: 'Undangan rapat' }, [file]);
  await store.create({ jenis: 'masuk', nomor: 'R-1', tanggal: '2026-12-02', pihak: 'Polres', perihal: 'Undangan rahasia', sifat: 'rahasia' }, [file]);
  const bot = createBot({ store, telegram, chatId: '-100', logger: { warn() {} } });
  const msg = (text, from = 7) => ({ message: { text, chat: { id: from, type: 'private' }, from: { id: from } } });
  const last = () => tg.state.sent.at(-1);

  await bot.handleUpdate(msg('/cari undangan', 999));
  assert.match(last().text, /hanya untuk anggota/);

  await bot.handleUpdate(msg('/cari undangan'));
  assert.match(last().text, /SM\/0001\/2026/);
  assert.doesNotMatch(last().text, /rahasia/i, 'surat rahasia tidak tampil');
  assert.strictEqual(last().reply_markup.inline_keyboard[0][0].callback_data, `f:${l.id}`);

  await bot.handleUpdate(msg('rapat'));
  assert.match(last().text, /Undangan rapat/);

  await bot.handleUpdate(msg('/surat sm/0001/2026'));
  assert.match(last().text, /005\/UND/);
  await bot.handleUpdate(msg('/surat SM/0002/2026'));
  assert.match(last().text, /tidak ditemukan/);

  await bot.handleUpdate({ callback_query: { id: 'q1', data: `f:${l.id}`, from: { id: 7 }, message: { chat: { id: 7, type: 'private' } } } });
  assert.strictEqual(last().method, 'copyMessage');
  assert.strictEqual(Number(last().message_id), l.files[0].messageId);

  await bot.handleUpdate(msg('/terbaru'));
  assert.match(last().text, /Surat terbaru/);
  await bot.handleUpdate(msg('/start'));
  assert.match(last().text, /\/cari/);
});
