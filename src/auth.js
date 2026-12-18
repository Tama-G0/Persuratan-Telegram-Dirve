'use strict';
const crypto = require('crypto');

const COOKIE = 'persuratan_sesi';
const MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 jam

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function createAuth({ verify: checkLogin, lookup = (u) => u, describe = (u) => u, version = () => 0, secret }) {
  const sign = (payload) => crypto.createHmac('sha256', secret).update(payload).digest('base64url');

  function issue(user) {
    // v = versi sesi akun; berubah saat password/peran diganti sehingga sesi lama tidak berlaku.
    const payload = Buffer.from(JSON.stringify({ u: user, v: version(user), exp: Date.now() + MAX_AGE_MS })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }

  function verify(token) {
    if (!token || typeof token !== 'string') return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig || !safeEqual(sig, sign(payload))) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (!data.exp || data.exp < Date.now()) return null;
      if ((data.v || 0) !== (version(data.u) || 0)) return null;
      return data.u;
    } catch {
      return null;
    }
  }

  function readCookie(req) {
    const header = req.headers.cookie || '';
    for (const part of header.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === COOKIE) return decodeURIComponent(v.join('='));
    }
    return null;
  }

  function cookieFlags(req) {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    return `Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  }

  // Percobaan login dibatasi per IP untuk mencegah tebak password.
  const attempts = new Map();
  function tooMany(ip) {
    const now = Date.now();
    const rec = attempts.get(ip);
    if (!rec || rec.reset < now) return false;
    return rec.count >= 10;
  }
  function fail(ip) {
    const now = Date.now();
    const rec = attempts.get(ip);
    if (!rec || rec.reset < now) attempts.set(ip, { count: 1, reset: now + 15 * 60 * 1000 });
    else rec.count++;
  }

  return {
    login(req, res) {
      const ip = req.ip;
      if (tooMany(ip)) return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.' });
      const { username: u, password: p } = req.body || {};
      const user = checkLogin(String(u || ''), String(p || ''));
      if (!user) {
        fail(ip);
        return res.status(401).json({ error: 'Username atau password salah' });
      }
      attempts.delete(ip);
      res.setHeader('Set-Cookie', `${COOKIE}=${issue(user)}; ${cookieFlags(req)}; Max-Age=${MAX_AGE_MS / 1000}`);
      res.json({ user: describe(lookup(user)) });
    },
    /** Terbitkan ulang cookie (mis. setelah pengguna mengganti password sendiri). */
    renew(req, res, user) {
      res.setHeader('Set-Cookie', `${COOKIE}=${issue(user)}; ${cookieFlags(req)}; Max-Age=${MAX_AGE_MS / 1000}`);
    },
    logout(req, res) {
      res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieFlags(req)}; Max-Age=0`);
      res.json({ ok: true });
    },
    /** Middleware: hanya untuk pengguna yang login dan masih aktif. */
    require(req, res, next) {
      const user = lookup(verify(readCookie(req)));
      if (!user) {
        if (req.accepts(['json', 'html']) === 'html' && !req.path.startsWith('/api')) return res.redirect('/');
        return res.status(401).json({ error: 'Silakan login terlebih dahulu' });
      }
      req.user = user;
      next();
    },
  };
}

module.exports = { createAuth };
