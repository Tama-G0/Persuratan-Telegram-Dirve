'use strict';
const path = require('path');
const express = require('express');

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/**
 * Menyajikan berkas antarmuka web. Saat berjalan sebagai .exe, berkas diambil
 * dari aset yang disematkan di dalam .exe; saat pengembangan, dari folder public/.
 */
function serveStatic() {
  let sea = null;
  try {
    const m = require('node:sea');
    if (m.isSea()) sea = m;
  } catch { /* bukan SEA */ }
  if (!sea) return express.static(PUBLIC_DIR);

  const cache = new Map();
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let name = decodeURIComponent(req.path).replace(/^\/+/, '') || 'index.html';
    if (name.includes('..')) return next();
    let buf = cache.get(name);
    if (!buf) {
      try {
        buf = Buffer.from(sea.getAsset(`public/${name}`));
        cache.set(name, buf);
      } catch {
        return next();
      }
    }
    res.setHeader('Content-Type', TYPES[path.extname(name)] || 'application/octet-stream');
    res.end(req.method === 'HEAD' ? undefined : buf);
  };
}

module.exports = { serveStatic };
