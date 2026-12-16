'use strict';
const express = require('express');
const crypto = require('crypto');
const { TelegramClient } = require('./telegram');
const { serveStatic } = require('./static');
const { readSettings, writeSettings } = require('./config');
const { readRemoteIndex } = require('./store');

const NEEDED_RIGHTS = [
  ['can_post_messages', 'Kirim pesan'],
  ['can_edit_messages', 'Edit pesan'],
  ['can_delete_messages', 'Hapus pesan'],
];

/** Memeriksa token dan channel, lalu mengembalikan ringkasan atau melempar error berbahasa Indonesia. */
async function checkTelegram({ botToken, chatId, apiBase }) {
  const tg = new TelegramClient({ token: botToken, apiBase });
  let me;
  try {
    me = await tg.getMe();
  } catch {
    throw Object.assign(new Error('Token bot tidak valid. Salin ulang token dari @BotFather.'), { status: 400 });
  }
  if (!chatId) return { bot: me.username };
  let chat;
  try {
    chat = await tg.getChat(chatId);
  } catch {
    throw Object.assign(new Error('Channel tidak ditemukan. Pastikan ID benar dan bot sudah ditambahkan ke channel.'), { status: 400 });
  }
  let member;
  try {
    member = await tg.getChatMember(chatId, me.id);
  } catch {
    member = null;
  }
  if (!member || member.status !== 'administrator') {
    throw Object.assign(new Error(`Bot @${me.username} belum menjadi admin di "${chat.title || chatId}". Jadikan bot sebagai admin terlebih dahulu.`), { status: 400 });
  }
  if (chat.type === 'channel') {
    const lacking = NEEDED_RIGHTS.filter(([k]) => member[k] === false).map(([, label]) => label);
    if (lacking.length) {
      throw Object.assign(new Error(`Bot perlu izin admin: ${lacking.join(', ')}.`), { status: 400 });
    }
  }
  // Cek apakah channel ini sudah berisi data dari perangkat lain.
  let existing = null;
  try {
    const remote = await readRemoteIndex(tg, chatId);
    if (remote) {
      const users = Object.values(remote.data.users || {}).filter((u) => !u.deletedAt);
      const legacy = remote.data.account ? remote.data.account.username : null;
      existing = {
        letters: (remote.data.letters || []).length,
        account: users.length ? `${users.length} pengguna` : legacy,
      };
    }
  } catch { /* abaikan: dianggap channel baru */ }
  return { bot: me.username, chat: chat.title || String(chat.id), type: chat.type, existing };
}

/**
 * Aplikasi kecil untuk pengaturan awal (dijalankan bila token / channel / password belum ada).
 * onDone(settings) dipanggil setelah pengaturan tersimpan.
 */
function createSetupApp({ config, onDone }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20kb' }));

  app.get('/', (req, res) => res.redirect('/setup.html'));
  app.get('/index.html', (req, res) => res.redirect('/setup.html'));
  app.use(serveStatic());

  app.get('/api/setup/status', (req, res) => res.json({ setup: true }));
  app.get('/api/me', (req, res) => res.status(409).json({ error: 'Aplikasi belum diatur', setup: true }));

  // Mencari channel/grup tempat bot baru saja ditambahkan, supaya pengguna tidak perlu mencari ID manual.
  app.post('/api/setup/find-chats', async (req, res) => {
    const { botToken } = req.body || {};
    if (!botToken) return res.status(400).json({ error: 'Isi token bot terlebih dahulu' });
    const tg = new TelegramClient({ token: String(botToken).trim(), apiBase: config.apiBase });
    try {
      await tg.getMe();
    } catch {
      return res.status(400).json({ error: 'Token bot tidak valid. Salin ulang token dari @BotFather.' });
    }
    let updates;
    try {
      updates = await tg.getUpdates({ limit: 100, allowed_updates: ['my_chat_member', 'channel_post', 'message'] });
    } catch (e) {
      return res.status(400).json({ error: `Tidak bisa membaca pembaruan bot: ${e.message}` });
    }
    const chats = new Map();
    for (const u of updates) {
      const chat = (u.my_chat_member || u.channel_post || u.message || {}).chat;
      if (chat && chat.type !== 'private') chats.set(String(chat.id), { id: String(chat.id), title: chat.title || String(chat.id), type: chat.type });
    }
    res.json({ chats: [...chats.values()] });
  });

  app.post('/api/setup/test', async (req, res) => {
    const { botToken, chatId } = req.body || {};
    try {
      res.json(await checkTelegram({ botToken: String(botToken || '').trim(), chatId: String(chatId || '').trim(), apiBase: config.apiBase }));
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message });
    }
  });

  app.post('/api/setup', async (req, res) => {
    const b = req.body || {};
    const botToken = String(b.botToken || '').trim();
    const chatId = String(b.chatId || '').trim();
    const adminUsername = String(b.adminUsername || 'admin').trim() || 'admin';
    const adminPassword = String(b.adminPassword || '');
    if (!botToken || !chatId) return res.status(400).json({ error: 'Token bot dan channel wajib diisi' });
    let info;
    try {
      info = await checkTelegram({ botToken, chatId, apiBase: config.apiBase });
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    const hasAccount = !!(info.existing && info.existing.account);
    if (!hasAccount && adminPassword.length < 6) return res.status(400).json({ error: 'Password minimal 6 karakter' });
    const settings = {
      ...readSettings(config.dataDir),
      botToken,
      chatId,
      sessionSecret: config.sessionSecret || crypto.randomBytes(32).toString('hex'),
    };
    delete settings.adminPassword;
    if (!hasAccount) {
      // Password tidak disimpan apa adanya; akun dibuat di indeks Telegram saat aplikasi mulai.
      const salt = crypto.randomBytes(16).toString('hex');
      settings.pendingAccount = { username: adminUsername, salt, hash: crypto.scryptSync(adminPassword, salt, 32).toString('hex') };
    }
    writeSettings(config.dataDir, settings);
    res.json({ ok: true, ...info });
    setImmediate(() => onDone(settings));
  });

  app.use((req, res) => res.redirect('/setup.html'));
  return app;
}

module.exports = { createSetupApp, checkTelegram };
