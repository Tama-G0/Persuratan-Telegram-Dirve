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


const JENIS_URUT = [
  ['tahunan', '1. Cuti Tahunan'], ['besar', '2. Cuti Besar'],
  ['sakit', '3. Cuti Sakit'], ['melahirkan', '4. Cuti Melahirkan'],
  ['penting', '5. Cuti Karena Alasan Penting'], ['luar', '6. Cuti di Luar Tanggungan Negara'],
];

/** Formulir Permintaan dan Pemberian Cuti, mengikuti format formulir cuti pegawai. */
function renderCuti({ cuti: c, settings: s }) {
  const v = (on) => (on ? '&#10003;' : '');
  const satuan = ['hari', 'bulan', 'tahun'].map((x) => (x === c.satuan ? `${x[0].toUpperCase()}${x.slice(1)}` : `<s>${x[0].toUpperCase()}${x.slice(1)}</s>`)).join('/');
  const jenisRows = [0, 2, 4].map((i) => `<tr>
      <td class="w35">${esc(JENIS_URUT[i][1])}</td><td class="chk">${v(c.jenis === JENIS_URUT[i][0])}</td>
      <td class="w35">${esc(JENIS_URUT[i + 1][1])}</td><td class="chk">${v(c.jenis === JENIS_URUT[i + 1][0])}</td></tr>`).join('');
  const cat = [...(c.catatan || [])];
  while (cat.length < 3) cat.push({ tahun: '', sisa: '', keterangan: '' });
  const lain = [['besar', '2. CUTI BESAR'], ['sakit', '3. CUTI SAKIT'], ['melahirkan', '4. CUTI MELAHIRKAN'], ['penting', '5. CUTI KARENA ALASAN PENTING'], ['luar', '6. CUTI DI LUAR TANGGUNGAN NEGARA']];
  const catRows = [
    `<tr><td colspan="2">1. CUTI TAHUNAN</td><td class="chk">${v(c.jenis === 'tahunan')}</td><td>${lain[0][1]}</td><td class="chk">${v(c.jenis === lain[0][0])}</td></tr>`,
    `<tr><td class="c">Tahun</td><td class="c">Sisa</td><td class="c">Keterangan</td><td>${lain[1][1]}</td><td class="chk">${v(c.jenis === lain[1][0])}</td></tr>`,
    ...cat.slice(0, 3).map((r, i) => `<tr><td class="c">${esc(r.tahun)}</td><td class="c">${esc(r.sisa)}</td><td class="c">${esc(r.keterangan)}</td><td>${lain[i + 2][1]}</td><td class="chk">${v(c.jenis === lain[i + 2][0])}</td></tr>`),
  ].join('');
  const keputusanTable = (d) => {
    const k = d && d.keputusan;
    return `<tr><th>DISETUJUI</th><th>PERUBAHAN ****</th><th>DITANGGUHKAN ****</th><th>TIDAK DISETUJUI ****</th></tr>
      <tr class="tall"><td class="chk">${v(k === 'disetujui')}</td><td class="chk">${v(k === 'perubahan')}${k === 'perubahan' ? `<div class="al">${esc(d.alasan)}</div>` : ''}</td>
      <td class="chk">${v(k === 'ditangguhkan')}${k === 'ditangguhkan' ? `<div class="al">${esc(d.alasan)}</div>` : ''}</td>
      <td class="chk">${v(k === 'tidak disetujui')}${k === 'tidak disetujui' ? `<div class="al">${esc(d.alasan)}</div>` : ''}</td></tr>`;
  };
  const ttd = (title, nama, nip) => `<td colspan="2" class="blank"></td><td colspan="2" class="ttdc2">${title ? `${esc(title)},` : ''}<br><br><br><u>(${esc(nama || '..............................')})</u><br>NIP ${esc(nip || '')}</td>`;
  const at = c.atasan || {};
  const pj = c.pejabat || {};
  const body = `
<div class="kepada">
  <div>${esc(s.cutiKota || '')}${s.cutiKota ? ', ' : ''}${esc(tgl(c.tanggalSurat || c.mulai))}</div><br>
  <div>Kepada</div>
  <div>Yth. ${esc(s.cutiKepada || '..............................')}</div>
  <div style="padding-left:18px">di.</div>
  <div style="padding-left:40px"><u>${esc(s.cutiDi || '..........')}</u></div>
</div>
<h2 class="judul">FORMULIR PERMINTAAN DAN PEMBERIAN CUTI</h2>

<table class="f">
  <tr><th colspan="4" class="sec">I.&nbsp;&nbsp; DATA PEGAWAI</th></tr>
  <tr><td class="w15">Nama</td><td class="w35">${esc(c.nama)}</td><td class="w15">NIP/NUP</td><td>${esc(c.nip)}</td></tr>
  <tr><td>Jabatan</td><td>${esc(c.jabatan)}</td><td>Masa Kerja</td><td>${esc(c.masaKerja)}</td></tr>
  <tr><td>Unit Kerja</td><td colspan="3">${esc(c.unitKerja)}</td></tr>
</table>

<table class="f">
  <tr><th colspan="4" class="sec">II.&nbsp;&nbsp; JENIS CUTI YANG DIAMBIL **</th></tr>
  ${jenisRows}
</table>

<table class="f">
  <tr><th class="sec">III.&nbsp;&nbsp; ALASAN CUTI</th></tr>
  <tr><td>${esc(c.alasan)}</td></tr>
</table>

<table class="f">
  <tr><th colspan="6" class="sec">IV.&nbsp;&nbsp; LAMANYA CUTI</th></tr>
  <tr><td class="w10">Selama</td><td class="c">${esc(c.lama)} ${satuan} *</td><td class="c">Mulai Tanggal</td><td class="c">${esc(tgl(c.mulai))}</td><td class="c w5">s/d</td><td class="c">${esc(tgl(c.selesai))}</td></tr>
</table>

<table class="f">
  <tr><th colspan="5" class="sec">V.&nbsp;&nbsp; CATATAN CUTI ***</th></tr>
  ${catRows}
</table>

<table class="f">
  <tr><th colspan="3" class="sec">VI.&nbsp;&nbsp; ALAMAT SELAMA MENJALANKAN CUTI</th></tr>
  <tr><td class="c w35">Alamat Lengkap</td><td class="c w15">Telepon</td><td rowspan="2" class="ttdc">Hormat Saya,<br><br><br><br><u>(${esc(c.nama)})</u><br>NIP/NUP ${esc(c.nip)}</td></tr>
  <tr class="tall"><td>${esc(c.alamat)}</td><td>${esc(c.telepon)}</td></tr>
</table>

<table class="f">
  <tr><th colspan="4" class="sec">VII.&nbsp;&nbsp; PERTIMBANGAN ATASAN LANGSUNG **</th></tr>
  ${keputusanTable(c.atasan)}
  <tr>${ttd('', at.nama || s.atasanNama, at.nip || s.atasanNip)}</tr>
</table>

<table class="f">
  <tr><th colspan="4" class="sec">VIII.&nbsp;&nbsp; KEPUTUSAN PEJABAT YANG BERWENANG MEMBERIKAN CUTI **</th></tr>
  ${keputusanTable(c.pejabat)}
  <tr>${ttd(pj.jabatan || s.pejabatJabatan || 'Direktur', pj.nama || s.pejabatNama, pj.nip || s.pejabatNip)}</tr>
</table>

<div class="catatan">
  <b>Catatan :</b>
  <table class="nb">
    <tr><td>*</td><td>Coret yang tidak perlu</td></tr>
    <tr><td>**</td><td>Pilih salah satu dengan memberi tanda centang (&#10003;)</td></tr>
    <tr><td>***</td><td>diisi oleh pejabat yang menangani bidang kepegawaian sebelum Pegawai mengajukan Cuti</td></tr>
    <tr><td>****</td><td>diberi tanda centang dan alasannya.</td></tr>
    <tr><td colspan="2">N = Cuti tahun berjalan &nbsp;·&nbsp; N-1 = Sisa cuti 1 tahun sebelumnya &nbsp;·&nbsp; N-2 = Sisa cuti 2 tahun sebelumnya</td></tr>
  </table>
</div>
<style>
  @page { size: A4 portrait; margin: 9mm 12mm; }
  body { font-size: 10pt; line-height: 1.25; }
  .kepada { margin-left: 46%; line-height: 1.35; }
  .judul { text-align: center; font-size: 12.5pt; font-weight: normal; margin: 8px 0 6px; }
  table.f { width: 100%; border-collapse: collapse; margin-bottom: 5px; }
  table.f th, table.f td { border: 1px solid #000; padding: 1px 5px; font-size: 9.5pt; font-weight: normal; text-align: left; }
  table.f th.sec { font-weight: bold; }
  table.f tr:first-child th.sec { border-bottom: 1px solid #000; }
  table.f th:not(.sec) { text-align: center; background: none; }
  .c { text-align: center !important; }
  .chk { text-align: center !important; width: 60px; font-size: 12pt; }
  .w5 { width: 5%; } .w10 { width: 10%; } .w15 { width: 15%; } .w35 { width: 35%; }
  .tall td { height: 18px; vertical-align: top; }
  .ttdc { text-align: center !important; vertical-align: top; }
  .ttdc2 { text-align: center !important; padding-top: 6px !important; }
  .blank { border-right: 1px solid #000; }
  .al { font-size: 9pt; text-align: left; }
  .catatan { font-size: 8.5pt; margin-left: 20px; }
  table.nb td { border: 0; padding: 0 8px 0 0; font-size: 8.5pt; }
</style>`;
  return page({ title: `Formulir Cuti ${c.nama}`, body });
}

module.exports = { renderAgenda, renderDisposisi, renderCuti };
