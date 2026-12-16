'use strict';
// Server tiruan Telegram Bot API untuk pengujian (tanpa internet / token asli).
const express = require('express');
const multer = require('multer');

function startFakeTelegram(token = 'TEST:TOKEN') {
  const app = express();
  const upload = multer({ storage: multer.memoryStorage() });
  const state = { messages: new Map(), files: new Map(), pinned: null, nextId: 1, calls: [], sent: [], outsiders: new Set([999]), pinnedByChat: new Map(), separateChats: false };

  const ok = (res, result) => res.json({ ok: true, result });
  const fail = (res, description) => res.status(400).json({ ok: false, error_code: 400, description });

  app.use(express.json());
  app.post(`/bot${token}/:method`, upload.single('document'), (req, res) => {
    const m = req.params.method;
    const p = req.body;
    state.calls.push(m);
    switch (m) {
      case 'getMe': return ok(res, { id: 1, is_bot: true, username: 'fake_bot' });
      case 'sendMessage':
      case 'copyMessage':
        state.sent.push({ method: m, ...p });
        return ok(res, { message_id: state.nextId++ });
      case 'answerCallbackQuery':
      case 'setMyCommands':
        return ok(res, true);
      case 'getChatMember':
        if (state.outsiders.has(Number(p.user_id))) return ok(res, { status: 'left', user: { id: Number(p.user_id) } });
        return ok(res, { status: 'administrator', user: { id: Number(p.user_id) }, can_post_messages: true, can_edit_messages: true, can_delete_messages: true });
      case 'getUpdates': {
        const ups = [{ update_id: 1, my_chat_member: { chat: { id: -100, type: 'channel', title: 'Arsip' } } }]
          .filter((u) => u.update_id >= Number(p.offset || 0));
        if (ups.length || !p.timeout) return ok(res, ups);
        return setTimeout(() => ok(res, []), 1000);
      }
      case 'getChat': {
        // Sematan disimpan per channel; channel selain -100 ikut sematan -100 bila belum punya sendiri
        // (perilaku lama yang dipakai tes lain).
        const own = state.pinnedByChat.get(String(p.chat_id));
        const pinId = own !== undefined ? own : String(p.chat_id) === '-100' || !state.separateChats ? state.pinned : null;
        const pinned = pinId && state.messages.get(pinId);
        return ok(res, { id: Number(p.chat_id) || -100, type: 'channel', title: String(p.chat_id) === '-100' ? 'Arsip' : `Arsip ${p.chat_id}`, ...(pinned ? { pinned_message: pinned } : {}) });
      }
      case 'sendDocument': {
        const id = state.nextId++;
        const fileId = `file_${id}`;
        state.files.set(fileId, { buffer: req.file.buffer, path: `documents/${fileId}` });
        const msg = {
          message_id: id,
          caption: p.caption,
          document: { file_id: fileId, file_unique_id: `u${id}`, file_name: req.file.originalname, mime_type: req.file.mimetype, file_size: req.file.size },
        };
        state.messages.set(id, msg);
        return ok(res, msg);
      }
      case 'editMessageCaption': {
        const msg = state.messages.get(Number(p.message_id));
        if (!msg) return fail(res, 'Bad Request: message to edit not found');
        msg.caption = p.caption;
        return ok(res, msg);
      }
      case 'deleteMessage':
        if (!state.messages.delete(Number(p.message_id))) return fail(res, 'Bad Request: message to delete not found');
        return ok(res, true);
      case 'pinChatMessage':
        state.pinned = Number(p.message_id);
        state.pinnedByChat.set(String(p.chat_id), Number(p.message_id));
        return ok(res, true);
      case 'getFile': {
        const f = state.files.get(p.file_id);
        if (!f) return fail(res, 'Bad Request: invalid file_id');
        return ok(res, { file_id: p.file_id, file_path: f.path, file_size: f.buffer.length });
      }
      default: return fail(res, `unknown method ${m}`);
    }
  });
  app.get(`/file/bot${token}/documents/:id`, (req, res) => {
    const f = state.files.get(req.params.id);
    if (!f) return res.status(404).end();
    res.setHeader('content-length', f.buffer.length);
    res.end(f.buffer);
  });

  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, state, token, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

module.exports = { startFakeTelegram };
