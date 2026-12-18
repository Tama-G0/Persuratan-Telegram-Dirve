'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeTelegram } = require('./fake-telegram');
const { createSetupApp } = require('../src/setup');

test('pengaturan awal: cari channel, validasi, dan simpan', async (t) => {
  const tg = await startFakeTelegram();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
  let done = null;
  const app = createSetupApp({ config: { apiBase: tg.base, dataDir, sessionSecret: '' }, onDone: (s) => { done = s; } });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  t.after(() => { server.close(); tg.server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  let r = await post('/api/setup/find-chats', { botToken: 'salah' });
  assert.strictEqual(r.status, 400);
  r = await post('/api/setup/find-chats', { botToken: tg.token });
  assert.deepStrictEqual((await r.json()).chats, [{ id: '-100', title: 'Arsip', type: 'channel' }]);

  r = await post('/api/setup', { botToken: tg.token, chatId: '-100', adminPassword: '123' });
  assert.strictEqual(r.status, 400);
  r = await post('/api/setup', { botToken: tg.token, chatId: '-100', adminUsername: 'tu', adminPassword: 'rahasia1' });
  assert.strictEqual(r.status, 200, await r.clone().text());
  await new Promise((s) => setImmediate(s));
  assert.ok(done);
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'pengaturan.json'), 'utf8'));
  assert.strictEqual(saved.chatId, '-100');
  assert.strictEqual(saved.pendingAccount.username, 'tu');
  assert.ok(!JSON.stringify(saved).includes('rahasia1'), 'password tidak disimpan apa adanya');
  assert.ok(saved.sessionSecret.length >= 32);
});
