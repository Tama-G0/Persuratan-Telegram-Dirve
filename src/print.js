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
  .kop { position: relative; display: flex; align-items: center; justify-content: center; min-height: 74px; border-bottom: 3px double #000; padding: 0 92px 8px; margin-bottom: 14px; text-align: center; }
  .kop img { position: absolute; left: 0; top: 0; width: 74px; height: 74px; object-fit: contain; }
  .kop .nm { font-size: 14pt; font-weight: bold; text-transform: uppercase; line-height: 1.3; text-wrap: balance; }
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
  // Nama instansi boleh berisi beberapa baris (Enter); tiap baris diratakan tengah.
  const nama = String(settings.namaInstansi || '').split(/\r?\n/).map(esc).join('<br>');
  return `<div class="kop"><img src="/api/logo" alt=""><div class="nm">${nama || '&nbsp;'}</div></div>`;
}

function renderAgenda({ items, filters, settings, user }) {
  if (filters.ruang === 'kerjasama') return renderKerjasama({ items, filters, settings, user });
  const jenis = filters.jenis === 'masuk' ? 'Surat Masuk' : filters.jenis === 'keluar' ? 'Surat Keluar' : 'Surat Masuk & Keluar';
  const periode = filters.dari || filters.sampai ? `Periode ${tgl(filters.dari) || '…'} s.d. ${tgl(filters.sampai) || '…'}` : 'Semua periode';
  const rows = items.map((l, i) => `<tr>
    <td>${i + 1}</td><td>${esc(l.no ?? l.agenda)}${l.batal ? '<br><b>BATAL</b>' : ''}</td><td>${esc(l.jenis === 'masuk' ? 'Masuk' : 'Keluar')}</td>
    <td>${esc(l.nomor)}</td><td>${esc(tgl(l.tanggal))}</td>
    ${filters.jenis !== 'keluar' ? `<td>${esc(l.jenis === 'masuk' ? tgl(l.tanggalDiterima) : '-')}</td>` : ''}
    <td>${esc(l.pihak)}</td><td>${esc(l.perihal)}</td><td>${esc(l.sifat)}</td>
    <td>${esc(l.disposisi.map((d) => `${d.kepada} (${d.status})`).join('; ') || '-')}</td>
    <td>${l.batal ? `Batal: ${esc(l.batal.alasan)}` : esc(l.status)}</td><td>${esc(l.pencatat || '')}</td></tr>`).join('');
  const per = items.reduce((a, l) => { a[l.jenis] = (a[l.jenis] || 0) + 1; return a; }, {});
  const body = `${kop(settings)}
<h1>Buku Agenda ${esc(jenis)}</h1>
<p class="sub">${esc(periode)} · ${items.length} surat (masuk ${per.masuk || 0}, keluar ${per.keluar || 0})</p>
<table><thead><tr><th>#</th><th>No</th><th>Jenis</th><th>Nomor Surat</th><th>Tanggal</th>
${filters.jenis !== 'keluar' ? '<th>Diterima</th>' : ''}<th>Pengirim / Tujuan</th><th>Perihal</th><th>Sifat</th><th>Disposisi</th><th>Status</th><th>Dicatat oleh</th></tr></thead>
<tbody>${rows || '<tr><td colspan="12" style="text-align:center">Tidak ada surat</td></tr>'}</tbody></table>
<p style="font-size:9pt;margin-top:10px">Dicetak ${esc(new Date().toLocaleString('id-ID'))} oleh ${esc(user.nama || user.username)}</p>`;
  return page({ title: `Buku Agenda ${jenis}`, body, landscape: true });
}

/** Laporan MOU/PKS: jenis, nomor & tanggal, mitra, perihal, masa berlaku. */
function renderKerjasama({ items, filters, settings, user }) {
  const { statusBerlaku } = require('./store');
  const LBL = { aktif: 'Aktif', segera: 'Segera habis', habis: 'Habis' };
  const st = (l) => (!l.tenggat ? '-' : LBL[statusBerlaku(l)]);
  const judul = filters.kategori === 'mou' ? 'MOU' : filters.kategori === 'pks' ? 'PKS' : 'MOU & PKS';
  const periode = filters.dari || filters.sampai ? `Periode ${tgl(filters.dari) || '…'} s.d. ${tgl(filters.sampai) || '…'}` : 'Semua periode';
  const rows = items.map((l, i) => `<tr><td>${i + 1}</td><td>${esc((l.kategori || '-').toUpperCase())}</td>
    <td>${esc(l.nomor)}<br>${esc(tgl(l.tanggal))}</td><td>${esc(l.pihak)}</td><td>${esc(l.perihal)}</td>
    <td>${esc(tgl(l.tenggat) || '-')}</td><td>${l.batal ? 'Batal' : esc(st(l))}</td><td>${esc(l.pencatat || '')}</td></tr>`).join('');
  const per = items.reduce((a, l) => { const k = st(l); a[k] = (a[k] || 0) + 1; return a; }, {});
  const body = `${kop(settings)}
<h1>Laporan Kerjasama ${esc(judul)}</h1>
<p class="sub">${esc(periode)} · ${items.length} dokumen (aktif ${per.Aktif || 0}, segera habis ${per['Segera habis'] || 0}, habis ${per.Habis || 0})</p>
<table><thead><tr><th>No</th><th>Jenis</th><th>Nomor &amp; Tanggal</th><th>Mitra Kerjasama</th><th>Perihal</th><th>Masa Berlaku s/d</th><th>Status</th><th>Dicatat oleh</th></tr></thead>
<tbody>${rows || '<tr><td colspan="8" style="text-align:center">Tidak ada dokumen</td></tr>'}</tbody></table>
<p style="font-size:9pt;margin-top:10px">Dicetak ${esc(new Date().toLocaleString('id-ID'))} oleh ${esc(user.nama || user.username)}</p>`;
  return page({ title: `Laporan Kerjasama ${judul}`, body, landscape: true });
}

function renderDisposisi({ letter: l, settings, users }) {
  const nama = (u) => (u && users[String(u).toLowerCase()] ? users[String(u).toLowerCase()].nama || u : u || '-');
  const rows = l.disposisi.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.kepada)}</td><td>${esc(d.instruksi)}</td>
    <td>${esc(tgl(d.batas))}</td><td>${esc(d.status)}${d.catatan ? `<br><i>${esc(d.catatan)}</i>` : ''}</td><td>${esc(nama(d.by))}<br>${esc(tgl(d.at.slice(0, 10)))}</td></tr>`).join('');
  const body = `${kop(settings)}
<h1>Lembar Disposisi</h1>
<p class="sub">&nbsp;</p>
<table class="info">
  <tr><td style="width:170px">No. urut</td><td>: ${esc(l.no ?? l.agenda)} (${esc(l.jenis === 'masuk' ? 'surat masuk' : 'surat keluar')} ${esc(l.tahun || '')})</td><td style="width:140px">Sifat</td><td>: ${esc(l.sifat)}</td></tr>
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
<div class="ttd"><div>${esc(settings.disposisiKota || '')}${settings.disposisiKota ? ', ' : ''}${esc(tgl(new Date().toISOString().slice(0, 10)))}<br>${esc(settings.disposisiJabatan || 'Pimpinan')},<br><br><br><br><u>${settings.disposisiNama ? esc(settings.disposisiNama) : '(..............................)'}</u>${settings.disposisiNip ? `<br>NIP ${esc(settings.disposisiNip)}` : ''}</div></div>`;
  return page({ title: `Disposisi ${l.agenda}`, body });
}


const JENIS_URUT = [
  ['tahunan', '1. Cuti Tahunan'], ['besar', '2. Cuti Besar'],
  ['sakit', '3. Cuti Sakit'], ['melahirkan', '4. Cuti Melahirkan'],
  ['penting', '5. Cuti Karena Alasan Penting'], ['luar', '6. Cuti di Luar Tanggungan Negara'],
];

/** Formulir Permintaan dan Pemberian Cuti, mengikuti format formulir cuti pegawai (dengan bingkai luar). */
/** Masa kerja ditampilkan "X Tahun Y Bulan" (format formulir terbaru). */
function masaKerja(v) {
  const s = String(v || '');
  const t = /(\d+)\s*tahun/i.exec(s);
  const b = /(\d+)\s*bulan/i.exec(s);
  if (!t && !b) return s;
  return `${t ? t[1] : 0} Tahun ${b ? b[1] : 0} Bulan`;
}

function renderCuti({ cuti: c, settings: s }) {
  const idLabel = c.jenisId === 'NUP' ? 'NUP' : 'NIP';
  const v = (on) => (on ? '&#10003;' : '');
  const cap = (x) => `${x[0].toUpperCase()}${x.slice(1)}`;
  const satuan = ['hari', 'bulan', 'tahun'].map((x) => (x === c.satuan ? cap(x) : `<s>${cap(x)}</s>`)).join('/');
  const jenisRows = [0, 2, 4].map((i) => `<tr>
      <td>${esc(JENIS_URUT[i][1])}</td><td class="chk">${v(c.jenis === JENIS_URUT[i][0])}</td>
      <td>${esc(JENIS_URUT[i + 1][1])}</td><td class="chk">${v(c.jenis === JENIS_URUT[i + 1][0])}</td></tr>`).join('');
  // Catatan cuti tahunan: baris N-2, N-1, N (N = tahun cuti berjalan).
  const N = Number(String(c.mulai || c.tanggalSurat || new Date().toISOString()).slice(0, 4));
  const cat = ['N-2', 'N-1', 'N'].map((label, i) => {
    const r = (c.catatan || []).find((x) => Number(x.tahun) === N - 2 + i) || (c.catatan || [])[i] || {};
    return { label, sisa: r.sisa ?? '', keterangan: r.keterangan ?? '' };
  });
  const lain = [['besar', '2. CUTI BESAR'], ['sakit', '3. CUTI SAKIT'], ['melahirkan', '4. CUTI MELAHIRKAN'], ['penting', '5. CUTI KARENA ALASAN PENTING'], ['luar', '6. CUTI DI LUAR TANGGUNGAN NEGARA']];
  const catRows = [
    `<tr><td colspan="3">1. CUTI TAHUNAN</td><td>${lain[0][1]}</td><td class="chk">${v(c.jenis === lain[0][0])}</td></tr>`,
    `<tr><td class="c">Tahun</td><td class="c">Sisa</td><td class="c">Keterangan</td><td>${lain[1][1]}</td><td class="chk">${v(c.jenis === lain[1][0])}</td></tr>`,
    ...cat.map((r, i) => `<tr><td>${esc(r.label)}</td><td class="c">${esc(r.sisa)}</td><td class="c">${esc(r.keterangan)}</td><td>${lain[i + 2][1]}</td><td class="chk">${v(c.jenis === lain[i + 2][0])}</td></tr>`),
  ].join('');
  const alasanOf = (d, k) => (d && d.keputusan === k && d.alasan ? `<div class="al">${esc(d.alasan)}</div>` : '');
  const keputusan = (d, judul, ttdTitle, nama, nip) => {
    const k = d && d.keputusan;
    return `<table class="f kep">
  <colgroup><col style="width:15%"><col style="width:24%"><col style="width:20%"><col style="width:41%"></colgroup>
  <tr><td colspan="4" class="sec">${judul}</td></tr>
  <tr><td class="c">DISETUJUI</td><td class="c">PERUBAHAN ****</td><td class="c">DITANGGUHKAN ****</td><td class="c">TIDAK DISETUJUI ****</td></tr>
  <tr class="row-chk"><td class="chk">${v(k === 'disetujui')}</td><td class="chk">${v(k === 'perubahan')}${alasanOf(d, 'perubahan')}</td>
    <td class="chk">${v(k === 'ditangguhkan')}${alasanOf(d, 'ditangguhkan')}</td><td class="chk">${v(k === 'tidak disetujui')}${alasanOf(d, 'tidak disetujui')}</td></tr>
  <tr class="row-ttd"><td colspan="3" class="noline"></td>
    <td class="ttd-cell">${ttdTitle ? `${esc(ttdTitle)},` : '&nbsp;'}<div class="space"></div><u>(${esc(nama || '..............................')})</u><br>NIP ${esc(nip || '')}</td></tr>
</table>`;
  };
  const at = c.atasan || {};
  const pj = c.pejabat || {};
  const body = `
<div class="sheet">
  <div class="kepada">
    <div>${esc(s.cutiKota || '')}${s.cutiKota ? ', ' : ''}${esc(tgl(c.tanggalSurat || c.mulai))}</div>
    <div class="gap"></div>
    <div>Kepada</div>
    <div>Yth. ${(s.cutiKepada || '..............................').split(/\r?\n/).map(esc).join('<br>')}</div>
    <div class="ind1">di.</div>
    <div class="ind2"><u>${esc(s.cutiDi || '..........')}</u></div>
  </div>
  <div class="judul">FORMULIR PERMINTAAN DAN PEMBERIAN CUTI</div>

  <table class="f">
    <colgroup><col style="width:16%"><col style="width:39%"><col style="width:15%"><col style="width:30%"></colgroup>
    <tr><td colspan="4" class="sec">I.&nbsp;&nbsp; DATA PEGAWAI</td></tr>
    <tr><td>Nama</td><td>${esc(c.nama)}</td><td>${idLabel}</td><td class="c">${esc(c.nip)}</td></tr>
    <tr><td>Jabatan</td><td>${esc(c.jabatan)}</td><td>Masa Kerja</td><td class="c">${esc(masaKerja(c.masaKerja))}</td></tr>
    <tr><td>Unit Kerja</td><td colspan="3">${esc(c.unitKerja)}</td></tr>
  </table>

  <table class="f">
    <colgroup><col style="width:41%"><col style="width:9%"><col style="width:41%"><col style="width:9%"></colgroup>
    <tr><td colspan="4" class="sec">II.&nbsp;&nbsp; JENIS CUTI YANG DIAMBIL **</td></tr>
    ${jenisRows}
  </table>

  <table class="f">
    <tr><td class="sec">III.&nbsp;&nbsp; ALASAN CUTI</td></tr>
    <tr><td>${esc(c.alasan)}</td></tr>
  </table>

  <table class="f">
    <colgroup><col style="width:11%"><col style="width:23%"><col style="width:19%"><col style="width:19%"><col style="width:8%"><col style="width:20%"></colgroup>
    <tr><td colspan="6" class="sec">IV.&nbsp;&nbsp; LAMANYA CUTI</td></tr>
    <tr><td>Selama</td><td class="c">${esc(c.lama)} ${satuan} *</td><td class="c">Mulai Tanggal</td><td class="c">${esc(tgl(c.mulai))}</td><td class="c">s/d</td><td class="c">${esc(tgl(c.selesai))}</td></tr>
  </table>

  <table class="f">
    <colgroup><col style="width:12%"><col style="width:12%"><col style="width:14%"><col style="width:50%"><col style="width:12%"></colgroup>
    <tr><td colspan="5" class="sec">V.&nbsp;&nbsp; CATATAN CUTI ***</td></tr>
    ${catRows}
  </table>

  <table class="f">
    <colgroup><col style="width:38%"><col style="width:20%"><col style="width:42%"></colgroup>
    <tr><td colspan="3" class="sec">VI.&nbsp;&nbsp; ALAMAT SELAMA MENJALANKAN CUTI</td></tr>
    <tr><td class="c">Alamat Lengkap</td><td class="c">Telpon</td><td rowspan="2" class="ttd-cell top">Hormat Saya,<div class="space"></div><u>(${esc(c.nama)})</u><br>${idLabel} ${esc(c.nip)}</td></tr>
    <tr class="alamat"><td>${esc(c.alamat)}</td><td>${esc(c.telepon)}</td></tr>
  </table>

  ${keputusan(c.atasan, 'VII.&nbsp;&nbsp; PERTIMBANGAN ATASAN LANGSUNG **', '', at.nama || s.atasanNama, at.nip || s.atasanNip)}
  ${keputusan(c.pejabat, 'VIII.&nbsp;&nbsp; KEPUTUSAN PEJABAT YANG BERWENANG MEMBERIKAN CUTI **', '', pj.nama || s.pejabatNama, pj.nip || s.pejabatNip)}

  <div class="catatan">
    <b>Catatan :</b>
    <table class="nb">
      <colgroup><col style="width:9%"><col></colgroup>
      <tr><td>*</td><td>Coret yang tidak perlu</td></tr>
      <tr><td>**</td><td>Pilih salah satu dengan memberi tanda centang (&#10003;)</td></tr>
      <tr><td>***</td><td>diisi oleh pejabat yang menangani bidang kepegawaian sebelum PNS mengajukan Cuti</td></tr>
      <tr><td>****</td><td>diberi tanda centang dan alasannya.</td></tr>
      <tr><td>N &nbsp;&nbsp;=</td><td>Cuti tahun berjalan</td></tr>
      <tr><td>N-1 =</td><td>Sisa cuti 1 tahun sebelumnya</td></tr>
      <tr><td>N-2 =</td><td>Sisa cuti 2 tahun sebelumnya</td></tr>
    </table>
  </div>
</div>
<style>
  @page { size: A4 portrait; margin: 7mm 10mm; }
  * { box-sizing: border-box; }
  html { background: #e9ecf1; }
  body { font: 10pt/1.15 "Times New Roman", Times, serif; padding: 16px 0 40px; }
  .sheet { width: 190mm; max-width: 100%; margin: 0 auto; background: #fff; border: 1.2pt solid #000; padding: 4mm 6mm 3mm; box-shadow: 0 2px 12px rgba(0,0,0,.15); }
  .kepada { margin-left: 52%; }
  .kepada .gap { height: 5pt; }
  .kepada .ind1 { padding-left: 14pt; }
  .kepada .ind2 { padding-left: 34pt; }
  .judul { text-align: center; font-size: 12.5pt; margin: 6pt 0 5pt; }
  table.f { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0 0 4pt; }
  table.f td { border: 0.8pt solid #000; padding: 1pt 4pt; font-size: 9.5pt; vertical-align: middle; overflow-wrap: anywhere; background: none; }
  table.f td.sec { font-weight: bold; }
  .c { text-align: center; }
  .chk { text-align: center; font-size: 11pt; }
  .row-chk td { height: 15pt; }
  .al { font-size: 8.5pt; text-align: left; }
  table.f td.noline { border: 0; }
  td.ttd-cell { text-align: center; vertical-align: bottom; padding: 3pt 4pt; }
  td.ttd-cell.top { vertical-align: top; }
  td.ttd-cell .space { height: 26pt; }
  .row-ttd td { height: 46pt; }
  table.f.kep { margin-bottom: 5pt; }
  tr.alamat td { height: 40pt; vertical-align: top; }
  .catatan { font-size: 8.5pt; line-height: 1.2; margin: 1pt 0 0 6mm; }
  .catatan > b { text-decoration: underline; }
  table.nb { width: 100%; border-collapse: collapse; }
  table.nb { width: auto; }
  table.nb td { border: 0; padding: 0; font-size: 8.5pt; line-height: 1.2; vertical-align: top; }
  table.nb td:first-child { width: 16mm; white-space: nowrap; }
  @media print {
    html { background: #fff; }
    body { padding: 0; }
    .sheet { width: auto; max-width: none; margin: 0 0.6mm; box-shadow: none; }
  }
</style>`;
  return page({ title: `Formulir Cuti ${c.nama}`, body });
}

const CARA = { langsung: 'Diantar langsung', kurir: 'Kurir', pos: 'Pos', ekspedisi: 'Jasa ekspedisi', email: 'Email', lainnya: 'Lainnya' };

/** Buku ekspedisi: catatan pengiriman surat keluar, dengan kolom paraf penerima. */
function renderEkspedisi({ rows, filters, settings, user }) {
  const periode = filters.dari || filters.sampai ? `Periode ${tgl(filters.dari) || '…'} s.d. ${tgl(filters.sampai) || '…'}` : 'Semua periode';
  const body = `${kop(settings)}
<h1>Buku Ekspedisi Surat Keluar</h1>
<p class="sub">${esc(periode)} · ${rows.length} pengiriman</p>
<table><thead><tr><th>#</th><th>Tgl kirim</th><th>No</th><th>Nomor &amp; tanggal surat</th><th>Perihal</th><th>Dikirim kepada</th><th>Cara / resi</th><th>Diterima oleh</th><th style="width:90px">Paraf</th></tr></thead>
<tbody>${rows.map(({ letter: l, e }, i) => `<tr><td>${i + 1}</td><td>${esc(tgl(e.tanggal))}</td><td>${esc(l.no ?? l.agenda)}</td>
  <td>${esc(l.nomor)}<br>${esc(tgl(l.tanggal))}</td><td>${esc(l.sifat === 'rahasia' ? '(rahasia)' : l.perihal)}</td><td>${esc(e.penerima)}</td>
  <td>${esc(CARA[e.cara] || e.cara)}${e.resi ? `<br>${esc(e.resi)}` : ''}</td>
  <td>${esc(e.diterimaOleh || '')}${e.tanggalTerima ? `<br>${esc(tgl(e.tanggalTerima))}` : ''}</td><td></td></tr>`).join('')
  || '<tr><td colspan="9" style="text-align:center">Belum ada pengiriman</td></tr>'}</tbody></table>
<p style="font-size:9pt;margin-top:10px">Dicetak ${esc(new Date().toLocaleString('id-ID'))} oleh ${esc(user.nama || user.username)}</p>`;
  return page({ title: 'Buku Ekspedisi', body, landscape: true });
}

module.exports = { renderAgenda, renderDisposisi, renderCuti, renderEkspedisi };
