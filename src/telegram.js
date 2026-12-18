'use strict';

/**
 * Klien minimal Telegram Bot API.
 * Token bot hanya dipakai di sisi server dan tidak pernah dikirim ke browser.
 */
class TelegramError extends Error {
  constructor(method, description, code) {
    super(`Telegram ${method} gagal: ${description}`);
    this.method = method;
    this.code = code;
  }
}

class TelegramClient {
  constructor({ token, apiBase = 'https://api.telegram.org' }) {
    if (!token) throw new Error('Token bot Telegram belum diisi');
    this.token = token;
    this.apiBase = apiBase;
  }

  async call(method, params = {}) {
    const res = await fetch(`${this.apiBase}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
    });
    return this._parse(method, res);
  }

  async _parse(method, res) {
    let body;
    try {
      body = await res.json();
    } catch {
      throw new TelegramError(method, `respon tidak valid (HTTP ${res.status})`, res.status);
    }
    if (!body.ok) throw new TelegramError(method, body.description || 'tidak diketahui', body.error_code);
    return body.result;
  }

  getMe() {
    return this.call('getMe');
  }

  getChat(chatId) {
    return this.call('getChat', { chat_id: chatId });
  }

  getChatMember(chatId, userId) {
    return this.call('getChatMember', { chat_id: chatId, user_id: userId });
  }

  getUpdates(params = {}) {
    return this.call('getUpdates', params);
  }

  sendMessage(chatId, text, extra = {}) {
    return this.call('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...extra });
  }

  copyMessage(chatId, fromChatId, messageId) {
    return this.call('copyMessage', { chat_id: chatId, from_chat_id: fromChatId, message_id: messageId });
  }

  answerCallbackQuery(id, text) {
    return this.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) });
  }

  setMyCommands(commands) {
    return this.call('setMyCommands', { commands });
  }

  async sendDocument(chatId, { buffer, filename, mimetype, caption }) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) form.append('caption', caption);
    form.append('disable_content_type_detection', 'true');
    form.append('document', new Blob([buffer], { type: mimetype || 'application/octet-stream' }), filename);
    const res = await fetch(`${this.apiBase}/bot${this.token}/sendDocument`, { method: 'POST', body: form });
    return this._parse('sendDocument', res);
  }

  editMessageCaption(chatId, messageId, caption) {
    return this.call('editMessageCaption', { chat_id: chatId, message_id: messageId, caption });
  }

  deleteMessage(chatId, messageId) {
    return this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
  }

  pinChatMessage(chatId, messageId) {
    return this.call('pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true });
  }

  getFile(fileId) {
    return this.call('getFile', { file_id: fileId });
  }

  /** Mengambil isi berkas sebagai Response fetch (bisa di-stream). */
  async fetchFile(fileId) {
    const info = await this.getFile(fileId);
    if (!info.file_path) throw new TelegramError('getFile', 'berkas tidak tersedia (mungkin > 20 MB)');
    const res = await fetch(`${this.apiBase}/file/bot${this.token}/${info.file_path}`);
    if (!res.ok) throw new TelegramError('downloadFile', `HTTP ${res.status}`, res.status);
    return res;
  }
}

module.exports = { TelegramClient, TelegramError };
