'use strict';
// Penulis berkas ZIP sederhana (tanpa kompresi, "stored") yang ditulis bertahap ke stream.
// Berkas surat umumnya PDF/gambar yang sudah terkompresi, jadi tanpa kompresi pun ukurannya hampir sama.
const zlib = require('zlib');

function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

class ZipWriter {
  /** @param {import('stream').Writable} out */
  constructor(out) {
    this.out = out;
    this.offset = 0;
    this.entries = [];
    this.names = new Set();
  }

  _write(buf) {
    this.offset += buf.length;
    return new Promise((resolve, reject) => {
      const ok = this.out.write(buf, (err) => (err ? reject(err) : null));
      if (ok) resolve(); else this.out.once('drain', resolve);
    });
  }

  /** Nama unik di dalam ZIP (tambah (2), (3), ... bila bentrok). */
  _unique(name) {
    let n = name;
    let i = 2;
    while (this.names.has(n.toLowerCase())) {
      const dot = name.lastIndexOf('.');
      n = dot > name.lastIndexOf('/') ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
      i++;
    }
    this.names.add(n.toLowerCase());
    return n;
  }

  async add(name, data, mtime = new Date()) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    if (this.offset + buf.length > 0xfffffff0) throw new Error('Arsip terlalu besar (lebih dari 4 GB); ekspor per tahun');
    const fname = Buffer.from(this._unique(name), 'utf8');
    const crc = zlib.crc32(buf) >>> 0;
    const { time, date } = dosTime(mtime);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // versi
    head.writeUInt16LE(0x0800, 6); // nama berkas UTF-8
    head.writeUInt16LE(0, 8); // stored
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(buf.length, 18);
    head.writeUInt32LE(buf.length, 22);
    head.writeUInt16LE(fname.length, 26);
    head.writeUInt16LE(0, 28);
    this.entries.push({ fname, crc, size: buf.length, offset: this.offset, time, date });
    await this._write(head);
    await this._write(fname);
    await this._write(buf);
  }

  async finish() {
    const start = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(0, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.size, 20);
      c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.fname.length, 28);
      c.writeUInt32LE(e.offset, 42);
      await this._write(c);
      await this._write(e.fname);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.offset - start, 12);
    end.writeUInt32LE(start, 16);
    await this._write(end);
    await new Promise((resolve) => this.out.end(resolve));
  }
}

/** Nama aman untuk berkas/folder di Windows. */
function safeName(s, max = 80) {
  return String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[. ]+$/, '') || 'tanpa-nama';
}

module.exports = { ZipWriter, safeName };
