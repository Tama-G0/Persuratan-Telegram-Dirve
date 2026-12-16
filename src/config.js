'use strict';
require('dotenv').config();
const path = require('path');

function loadConfig(env = process.env) {
  const cfg = {
    botToken: env.TELEGRAM_BOT_TOKEN || '',
    chatId: env.TELEGRAM_CHAT_ID || '',
    apiBase: (env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, ''),
    adminUsername: env.ADMIN_USERNAME || 'admin',
    adminPassword: env.ADMIN_PASSWORD || '',
    sessionSecret: env.SESSION_SECRET || '',
    port: Number(env.PORT) || 3000,
    maxFileMb: Number(env.MAX_FILE_MB) || 20,
    dataDir: path.resolve(env.DATA_DIR || './data'),
    indexSyncDelayMs: env.INDEX_SYNC_DELAY_MS !== undefined ? Number(env.INDEX_SYNC_DELAY_MS) : 3000,
  };
  const missing = [];
  if (!cfg.botToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (!cfg.chatId) missing.push('TELEGRAM_CHAT_ID');
  if (!cfg.adminPassword) missing.push('ADMIN_PASSWORD');
  if (!cfg.sessionSecret) missing.push('SESSION_SECRET');
  cfg.missing = missing;
  return cfg;
}

module.exports = { loadConfig };
