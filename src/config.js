'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let isSea = false;
try { isSea = require('node:sea').isSea(); } catch { /* Node tanpa dukungan SEA */ }

/** Folder dasar: di samping file .exe saat berjalan sebagai aplikasi tunggal, atau folder kerja saat dev. */
function baseDir() {
  return isSea ? path.dirname(process.execPath) : process.cwd();
}

// .env opsional (berguna saat pengembangan / server).
try {
  require('dotenv').config({ path: path.join(baseDir(), '.env'), quiet: true });
} catch { /* abaikan */ }

const SETTINGS_FILE = 'pengaturan.json';

function settingsPath(dataDir) {
  return path.join(dataDir, SETTINGS_FILE);
}

function readSettings(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(dataDir), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(dataDir, settings) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(settingsPath(dataDir), JSON.stringify(settings, null, 2), { mode: 0o600 });
}

/**
 * Konfigurasi diambil dari variabel lingkungan (.env) lalu dilengkapi dari
 * data/pengaturan.json yang diisi lewat halaman pengaturan awal.
 */
function loadConfig(env = process.env) {
  const dataDir = path.resolve(baseDir(), env.DATA_DIR || './data');
  const file = readSettings(dataDir);
  const cfg = {
    botToken: env.TELEGRAM_BOT_TOKEN || file.botToken || '',
    chatId: env.TELEGRAM_CHAT_ID || file.chatId || '',
    apiBase: (env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, ''),
    adminUsername: env.ADMIN_USERNAME || file.adminUsername || 'admin',
    adminPassword: env.ADMIN_PASSWORD || file.adminPassword || '',
    sessionSecret: env.SESSION_SECRET || file.sessionSecret || '',
    pendingAccount: file.pendingAccount || null,
    port: Number(env.PORT) || Number(file.port) || 3000,
    host: env.HOST || file.host || (isSea ? '127.0.0.1' : '0.0.0.0'),
    maxFileMb: Number(env.MAX_FILE_MB) || 20,
    dataDir,
    indexSyncDelayMs: env.INDEX_SYNC_DELAY_MS !== undefined ? Number(env.INDEX_SYNC_DELAY_MS) : 3000,
    botEnabled: (env.BOT_ENABLED || (file.botEnabled === false ? '0' : '1')) !== '0',
    openBrowser: env.OPEN_BROWSER ? env.OPEN_BROWSER === '1' : isSea,
    isSea,
  };
  if (!cfg.sessionSecret && cfg.botToken) {
    // Buat otomatis dan simpan supaya sesi login tetap berlaku setelah aplikasi dibuka ulang.
    cfg.sessionSecret = crypto.randomBytes(32).toString('hex');
    if (!env.SESSION_SECRET) {
      try { writeSettings(dataDir, { ...file, sessionSecret: cfg.sessionSecret }); } catch { /* abaikan */ }
    }
  }
  const missing = [];
  if (!cfg.botToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (!cfg.chatId) missing.push('TELEGRAM_CHAT_ID');
  cfg.missing = missing;
  return cfg;
}

module.exports = { loadConfig, readSettings, writeSettings, isSea, baseDir };
