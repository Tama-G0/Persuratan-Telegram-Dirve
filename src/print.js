'use strict';
// Halaman siap cetak (Cetak / Simpan sebagai PDF dari jendela cetak).

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tgl = (d) => { if (!d) return '-'; const [y, m, dd] = d.split('-'); return `${Number(dd)} ${BULAN[Number(m) - 1]} ${y}`; };

function page({ title, body, landscape }) {
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 14mm; }
  body { font: 11pt/1.4 "Times New Roman", serif; color: #000; margin: 0; padding: 24px; }
  h1 { font-size: 15pt; text-align: center; margin: 0 0 2px; text-transform: uppercase; }
  .sub { text-align: center; margin: 0 0 14px; }
  .kop { text-align: center; border-bottom: 3px double #000; padding-bottom: 8px; margin-bottom: 14px; }
  .kop b { font-size: 14pt; text-transform: uppercase; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 4px 6px; vertical-align: top; font-size: 10pt; }
  th { background: #eee; }
  .info td { border: 0; padding: 2px 4px; font-size: 11pt; }
  .box { border: 1px solid #000; padding: 8px 10px; min-height: 60px; }
  .ttd { margin-top: 30px; display: flex; justify-content: flex-end; }
  .ttd div { text-align: center; width: 240px; }
  .toolbar { position: fixed; top: 10px; right: 10px; font-family: system-ui, sans-serif; }
  .toolbar button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 0; background: #2a7ae2; color: #fff; cursor: pointer; }
  @media print { .toolbar { display: none; } body { padding: 0; } }
</style></head><body>
<div class="toolbar"><button onclick="window.print()">🖨 Cetak / Simpan PDF</button></div>
${body}
</body></html>`;
}

function kop(settings) {
  if (!settings.namaInstansi) return '';
  return `<div class="kop"><b>${esc(settings.namaInstansi)}</b></div>`;
}

function renderAgenda({ items, filters, settings, user }) {
  const jenis = filters.jenis === 'masuk' ? 'Surat Masuk' : filters.jenis === 'keluar' ? 'Surat Keluar' : 'Surat Masuk & Keluar';
  const periode = filters.dari || filters.sampai ? `Periode ${tgl(filters.dari) || '…'} s.d. ${tgl(filters.sampai) || '…'}` : 'Semua periode';
  const rows = items.map((l, i) => `<tr>
    <td>${i + 1}</td><td>${esc(l.agenda)}</td><td>${esc(l.jenis === 'masuk' ? 'Masuk' : 'Keluar')}</td>
    <td>${esc(l.nomor)}</td><td>${esc(tgl(l.tanggal))}</td>
    ${filters.jenis !== 'keluar' ? `<td>${esc(l.jenis === 'masuk' ? tgl(l.tanggalDiterima) : '-')}</td>` : ''}
    <td>${esc(l.pihak)}</td><td>${esc(l.perihal)}</td><td>${esc(l.sifat)}</td>
    <td>${esc(l.disposisi.map((d) => `${d.kepada} (${d.status})`).join('; ') || '-')}</td>
    <td>${esc(l.status)}</td></tr>`).join('');
  const per = items.reduce((a, l) => { a[l.jenis] = (a[l.jenis] || 0) + 1; return a; }, {});
  const body = `${kop(settings)}
<h1>Buku Agenda ${esc(jenis)}</h1>
<p class="sub">${esc(periode)} · ${items.length} surat (masuk ${per.masuk || 0}, keluar ${per.keluar || 0})</p>
<table><thead><tr><th>No</th><th>Agenda</th><th>Jenis</th><th>Nomor Surat</th><th>Tanggal</th>
${filters.jenis !== 'keluar' ? '<th>Diterima</th>' : ''}<th>Pengirim / Tujuan</th><th>Perihal</th><th>Sifat</th><th>Disposisi</th><th>Status</th></tr></thead>
<tbody>${rows || '<tr><td colspan="11" style="text-align:center">Tidak ada surat</td></tr>'}</tbody></table>
<p style="font-size:9pt;margin-top:10px">Dicetak ${esc(new Date().toLocaleString('id-ID'))} oleh ${esc(user.nama || user.username)}</p>`;
  return page({ title: `Buku Agenda ${jenis}`, body, landscape: true });
}

function renderDisposisi({ letter: l, settings, users }) {
  const nama = (u) => (u && users[String(u).toLowerCase()] ? users[String(u).toLowerCase()].nama || u : u || '-');
  const rows = l.disposisi.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.kepada)}</td><td>${esc(d.instruksi)}</td>
    <td>${esc(tgl(d.batas))}</td><td>${esc(d.status)}${d.catatan ? `<br><i>${esc(d.catatan)}</i>` : ''}</td><td>${esc(nama(d.by))}<br>${esc(tgl(d.at.slice(0, 10)))}</td></tr>`).join('');
  const body = `${kop(settings)}
<h1>Lembar Disposisi</h1>
<p class="sub">&nbsp;</p>
<table class="info">
  <tr><td style="width:170px">Nomor agenda</td><td>: ${esc(l.agenda)}</td><td style="width:140px">Sifat</td><td>: ${esc(l.sifat)}</td></tr>
  <tr><td>Nomor surat</td><td>: ${esc(l.nomor)}</td><td>Tanggal surat</td><td>: ${esc(tgl(l.tanggal))}</td></tr>
  <tr><td>${l.jenis === 'masuk' ? 'Asal surat' : 'Tujuan'}</td><td>: ${esc(l.pihak)}</td><td>Diterima</td><td>: ${esc(tgl(l.tanggalDiterima))}</td></tr>
  <tr><td>Perihal</td><td colspan="3">: ${esc(l.perihal)}</td></tr>
  ${l.tenggat ? `<tr><td>Tenggat</td><td colspan="3">: ${esc(tgl(l.tenggat))}</td></tr>` : ''}
</table>
<h3 style="margin:16px 0 6px">Diteruskan kepada</h3>
<table><thead><tr><th style="width:28px">No</th><th>Kepada</th><th>Instruksi</th><th>Batas waktu</th><th>Status</th><th>Oleh</th></tr></thead>
<tbody>${rows || '<tr><td colspan="6" style="height:120px"></td></tr>'}</tbody></table>
<h3 style="margin:16px 0 6px">Catatan</h3>
<div class="box">${esc(l.keterangan)}</div>
<div class="ttd"><div>${esc(tgl(new Date().toISOString().slice(0, 10)))}<br>Pimpinan,<br><br><br><br>(..............................)</div></div>`;
  return page({ title: `Disposisi ${l.agenda}`, body });
}

module.exports = { renderAgenda, renderDisposisi };
