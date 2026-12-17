# Sistem Persuratan Telegram Drive

Aplikasi web untuk mengarsipkan **surat masuk** dan **surat keluar**, dengan **Telegram sebagai basis data dan penyimpanan berkas**. Tidak perlu server database atau hosting berkas terpisah.

![Tampilan aplikasi](docs/tampilan.png)

## Fitur

- **Surat masuk & keluar**: nomor, tanggal, pengirim/tujuan, perihal, klasifikasi, sifat, tenggat, status (baru, diproses, selesai), dan keterangan. Setiap surat mendapat **No urut** otomatis per jenis (masuk/keluar) yang mulai lagi dari 1 setiap ganti tahun (surat masuk menurut tahun diterima). Bila surat dihapus, nomornya dipakai lagi oleh surat berikutnya. Nomor surat keluar otomatis juga begitu. Daftar surat menampilkan tanggal diterima dan **nama pencatat** (mis. *Admin Prodi ASP*), 10 surat per halaman.
- **Lampiran lebih dari satu berkas** per surat (maks. 10): PDF, gambar, dokumen Office, TXT, ZIP/RAR. Ada tombol **📷 Foto** untuk memotret surat langsung dari kamera (di HP atau laptop berkamera).
- **Disposisi**: teruskan surat ke pejabat/bagian dengan instruksi dan batas waktu, catat tindak lanjut, lalu **cetak lembar disposisi**. Bila semua disposisi selesai, surat otomatis berstatus selesai.
- **Nomor surat keluar otomatis** sesuai format instansi, mis. `{no}/{kode}/{instansi}/{bulan}/{tahun}` → `001/UND/DISDIK/XII/2026` (diatur di **Pengaturan**).
- **Tenggat & pengingat**: setiap pagi (jam bisa diatur) aplikasi mengirim daftar surat/disposisi yang tenggatnya hari ini, besok, atau sudah lewat ke channel Telegram.
- **Laporan**: cetak **buku agenda** per periode (bulan ini, bulan lalu, tahun ini, atau rentang bebas), lalu simpan sebagai PDF. Ekspor CSV juga tersedia.
- **Banyak pengguna & peran** (diatur per akun di menu Pengguna, termasuk **Unit** seperti ASP/TI dan centang **Kepegawaian**):

  | Peran | Melihat surat | Mencatat / mengubah | Menghapus |
  |---|---|---|---|
  | Super Admin | Semua ruang | Semua | Ya |
  | Admin | Semua surat umum | Semua surat umum | Ya |
  | Admin Umum, Staf | Semua surat umum | Mencatat; mengubah hanya surat yang ia catat | Tidak |
  | Admin Prodi | Surat unitnya, yang ia catat, dan yang didisposisikan ke akun/unitnya | Mencatat; mengubah hanya surat yang ia catat | Tidak |
  | Admin Kerjasama | Hanya ruang Kerjasama (nomor `KS-...`) | Semua surat Kerjasama | Surat Kerjasama |
  | Pimpinan | Semua surat umum | Hanya status & disposisi | Tidak |
  | Pegawai | Tidak ada (hanya cuti) | - | - |

  - Surat bersifat **Rahasia** hanya terlihat oleh Super Admin, Admin, Pimpinan, pencatatnya, dan penerima disposisinya.
  - Hanya Super Admin yang bisa mengelola akun Admin dan melihat log aktivitas; harus selalu ada minimal satu Super Admin.
- **Disposisi ke akun atau unit**: pilih penerima dari daftar akun/unit (atau tulis sendiri). Penerima melihat surat itu di menu **📌 Disposisi untuk Saya** dan bisa mencatat tindak lanjutnya.
- **Log aktivitas** (khusus Super Admin): siapa login, menambah, mengubah, menghapus surat, mengelola pengguna, dan mengubah pengaturan, lengkap dengan waktu. Bisa difilter per pengguna dan diekspor ke CSV. Setiap surat juga menyimpan **riwayat**-nya sendiri.
- **Formulir cuti pegawai** (menu 📝 Cuti), mengikuti format *Formulir Permintaan dan Pemberian Cuti*:
  - Pegawai mengisi data diri (tersimpan untuk pengajuan berikutnya), jenis cuti (tahunan, besar, sakit, melahirkan, alasan penting, di luar tanggungan negara), alasan, tanggal, dan alamat selama cuti. Lama cuti dihitung otomatis dalam hari kerja. Lampiran pendukung (mis. surat dokter) bisa diunggah.
  - Hanya **petugas kepegawaian** (akun yang dicentang *Kepegawaian*, serta Admin/Super Admin) yang melihat semua pengajuan dan mengisi **catatan cuti** (sisa cuti N-2, N-1, N). Tombol *Hitung otomatis* menghitung dari jatah tahunan dikurangi cuti tahunan yang sudah disetujui.
  - Pegawai memilih **atasan langsung**-nya; hanya atasan itu yang melihat dan memberi **pertimbangan**. **Keputusan pejabat berwenang** diberikan oleh akun pejabat yang dipilih di Pengaturan (bila kosong: semua Pimpinan). Pilihan keputusan: disetujui, perubahan, ditangguhkan, tidak disetujui + alasan.
  - **Cetak formulir** satu halaman A4 lengkap dengan tanda centang, siap ditandatangani. Kota, tujuan surat, dan nama/NIP atasan serta pejabat diatur di Pengaturan.
  - Peran **Pegawai**: hanya bisa mengajukan, melihat, mengubah, atau membatalkan cuti miliknya sendiri selama belum diproses. Pegawai tidak bisa melihat arsip surat.
- **Bot pencarian di HP**: kirim `/cari undangan`, `/terbaru`, `/surat SM/0001/2026`, atau `/tenggat` ke bot di Telegram, lalu tekan tombol untuk menerima berkasnya. Hanya anggota channel penyimpanan yang bisa memakai bot, dan surat bersifat *rahasia* tidak ditampilkan.
- **Menu samping**: ketuk ikon ✉ di kiri atas untuk membuka menu Surat (semua/masuk/keluar), Surat Cuti, Laporan, Pengguna, Pengaturan, Log Aktivitas, Ganti Password, dan Keluar. Super Admin juga bisa memilih ruang (Semua, Umum, Kerjasama).
- **Logo & kop instansi**: logo tampil di halaman login, menu, kop buku agenda, dan lembar disposisi. Logo bawaan bisa diganti di Pengaturan. Nama instansi boleh dua baris dan selalu rata tengah.
- **Lembar disposisi**: jabatan, nama, NIP pimpinan, dan kota tanda tangan diatur di Pengaturan.
- **Konsep surat keluar (v1.8)**: centang *Ajukan sebagai konsep* saat menambah surat keluar. Pimpinan (atau Admin) melihatnya di menu **Persetujuan Konsep**, lalu menyetujui atau mengembalikan dengan catatan. No. urut dan nomor surat otomatis baru terbit setelah disetujui, jadi tidak ada nomor yang terbuang.
- **Batalkan surat (v1.8)**: surat yang tidak jadi dipakai ditandai *BATAL* beserta alasannya. Datanya tetap tercatat di buku agenda dan nomornya tidak dipakai ulang. Tombol Hapus tetap ada untuk Admin bila surat salah input.
- **Buku ekspedisi (v1.8)**: catat pengiriman surat keluar (tanggal, cara kirim, no. resi) dan siapa yang menerima. Cetak lewat menu Laporan, pilih *Buku ekspedisi*.
- **Notifikasi Telegram pribadi (v1.8)**: dari menu **🔔 Notifikasi Telegram**, tiap pengguna menghubungkan akun Telegram-nya sekali. Bot lalu mengirim pesan pribadi saat ada disposisi untuk dia/unitnya, konsep yang perlu disetujui, atau keputusan atas konsepnya. Bot harus berjalan (`BOT_ENABLED` tidak `0`).
- **Tampilan v2.1**: tab Semua/MOU/PKS, tabel & filter khusus Admin Kerjasama (mitra kerjasama, masa berlaku); filter Nama pencatat; filter tanggal di sebelah Ekspor CSV; pilihan sifat Rahasia dihapus; Bagian Kepegawaian/Kemahasiswaan/Akademik (tidak melihat surat prodi kecuali didisposisikan); kartu statistik satu baris mengikuti layar; tombol Keluar di bilah atas; menu samping baru.
- **Ganti ID Telegram (v1.9)**: tiap pengguna bisa mengganti akun Telegram notifikasinya (menu 🔔, tombol *Ganti akun Telegram* atau isi ID manual), dan Admin bisa mengisi/menghapus kolom *ID Telegram* di menu Pengguna.
- **Ganti bot / channel penyimpanan (v1.9)**: Super Admin membuka menu **📡 Koneksi Telegram**, mengisi token bot baru (opsional) dan ID channel baru, klik *Cek koneksi*, lalu memilih *Pindahkan arsip* (semua berkas diunggah ulang ke channel kosong; channel lama tetap jadi cadangan dan ditandai sudah dipindah) atau *Pakai arsip yang sudah ada* (untuk komputer lain sesudah pindah). Komputer yang masih memakai channel lama tidak bisa menyimpan sampai diarahkan ke channel baru. Bila token/channel diisi lewat `.env`, ubah di file itu.
- **Hari libur (v1.8)**: daftar libur nasional & cuti bersama di Pengaturan tidak dihitung sebagai hari cuti.
- **Keamanan (v1.8)**: isi surat rahasia tidak ikut di pengingat harian, keterangan berkas di channel, maupun notifikasi; ganti password atau peran membuat sesi lama di perangkat lain keluar; nomor ganda dari dua komputer yang mencatat bersamaan diperbaiki otomatis.
- Pencarian dan filter (jenis, sifat, status, rentang tanggal, tenggat), pratinjau PDF/gambar, sinkron otomatis antar-komputer.

## Cadangan arsip

Telegram tetap menjadi penyimpanan utama, ditambah dua lapis cadangan (menu **💾 Cadangan & Ekspor Arsip**):

- **Ekspor arsip lengkap (ZIP)**: Admin/Super Admin mengunduh semua berkas surat dan lampiran cuti, `Daftar Surat.csv` (bisa dibuka di Excel), dan seluruh data aplikasi dalam satu ZIP. Isinya dikelompokkan per folder `Surat Masuk/2026`, `Surat Keluar/2026`, `Surat Cuti/2026`. Bisa per tahun.
- **Cadangan otomatis ke Google Drive** (diatur Super Admin): setiap surat baru langsung disalin ke Google Drive kampus. Tiap hari, satu perangkat juga mencadangkan berkas yang belum tersalin serta `Data/data-persuratan.json`. Aplikasi mengirim berkas ke **Google Apps Script** milik akun kampus sendiri, jadi tidak perlu Google Cloud Console:
  1. Centang *Aktifkan* lalu *Simpan* (token rahasia dibuat otomatis).
  2. *Salin kode skrip*, buka [script.google.com](https://script.google.com) dengan akun kampus, tempel, lalu simpan.
  3. *Deploy → New deployment → Web app* (Execute as: Me, Who has access: Anyone).
  4. Tempel URL Web App (`.../exec`) di aplikasi, *Simpan*, lalu *Tes koneksi*.

  Berkas tersimpan di folder **Arsip Sistem Persuratan** di Drive akun tersebut. Skrip hanya menerima permintaan yang membawa token rahasia.

## Cara kerja Telegram sebagai basis data

1. Setiap surat dikirim bot sebagai **dokumen** ke channel/grup privat, dengan caption berisi ringkasan metadata (bisa dicari juga langsung dari aplikasi Telegram, misalnya dengan tagar `#SURAT_MASUK`).
2. Seluruh metadata surat disimpan dalam berkas **`persuratan-index.json`** yang juga dikirim ke channel lalu **disematkan (pin)**. Setiap ada perubahan, indeks baru dikirim, disematkan, dan indeks lama dihapus.
3. Saat aplikasi dijalankan (termasuk di server/komputer baru), aplikasi membaca pesan yang disematkan dan memulihkan seluruh data dari Telegram.
4. Salinan indeks juga disimpan di folder `data/` sebagai cache lokal.

> ⚠️ Jangan hapus atau lepas sematan pesan `persuratan-index.json` di channel. Jika terlanjur, jalankan ulang aplikasi di komputer yang masih punya folder `data/`, lalu indeks akan diunggah ulang otomatis.

## Aplikasi desktop Windows (tanpa browser)

Aplikasi berjalan di jendelanya sendiri. Data tetap online di Telegram, jadi bisa dipakai dari banyak komputer sekaligus.

1. Unduh dari tab **Actions** (build terakhir → *Artifacts* → `SistemPersuratan-Windows`) atau dari halaman **Releases**:
   - `SistemPersuratan-Setup-x.y.z.exe`: installer, membuat shortcut di Desktop dan Start Menu.
   - `SistemPersuratan-Portable-x.y.z.exe`: langsung jalan tanpa instalasi (cocok untuk flashdisk).
2. Buka aplikasinya. Di komputer pertama, isi **Pengaturan Awal**: token bot, pilih channel (tombol *Cari channel* mendeteksi otomatis), dan buat akun login.
3. Di komputer lain, pasang aplikasi yang sama lalu isi token bot dan channel yang sama. Aplikasi akan mendeteksi data yang sudah ada, jadi cukup login dengan akun yang sama.

Catatan:
- Pengaturan dan cache disimpan di `%APPDATA%\Sistem Persuratan\data` (menu **Aplikasi → Buka folder data**). File `pengaturan.json` berisi token bot, jadi jangan dibagikan. Untuk mengulang pengaturan, hapus file itu.
- Windows SmartScreen mungkin memperingatkan karena aplikasi belum ditandatangani. Klik **More info → Run anyway**.

### Pembaruan otomatis (v2.0)
Mulai versi 2.0, aplikasi versi installer (`SistemPersuratan-Setup-x.y.z.exe`) memeriksa GitHub Releases saat dibuka dan setiap 6 jam. Versi baru diunduh di latar belakang, lalu muncul tawaran **Mulai ulang & pasang** (bila memilih *Nanti*, pembaruan dipasang saat aplikasi ditutup). Karena dipasang dari dalam aplikasi, peringatan Windows SmartScreen tidak muncul lagi. Pemeriksaan manual: menu **Aplikasi → Periksa pembaruan…**. Versi portable hanya memberi tahu dan membuka halaman unduhan.

Untuk menerbitkan versi baru: naikkan `version` di `package.json`, lalu buat tag `vX.Y.Z` dan push. Workflow akan membangun dan melampirkan `latest.yml`, installer, dan `.blockmap` ke Release.

### Sinkron antar-perangkat

- Setiap perubahan langsung dikirim ke Telegram. Aplikasi lain memeriksa perubahan setiap 15–30 detik dan daftar surat diperbarui otomatis.
- Sebelum menyimpan, aplikasi selalu mengambil data terbaru dulu lalu menggabungkannya, sehingga perubahan dari komputer lain tidak tertimpa. Surat yang dihapus dicatat supaya tidak muncul kembali.
- Bila dua komputer menambah surat pada detik yang hampir sama, kedua surat tetap tersimpan, tetapi nomor agendanya bisa sama. Nomor surat resmi tidak terpengaruh.
- Semua akun pengguna (password disimpan dalam bentuk hash scrypt) dan pengaturan ikut tersimpan di indeks Telegram.
- Bot pencarian hanya dijalankan oleh satu komputer pada satu waktu (aturan Telegram). Bila beberapa komputer terbuka, salah satu otomatis melayani bot.
- Berkas surat juga bisa dilihat langsung dari aplikasi Telegram di HP: buka channel penyimpanan dan cari dengan tagar seperti `#SURAT_MASUK`.

### Versi konsol (opsional)

`npm run build:exe` membuat `dist/SistemPersuratan.exe` tunggal yang membuka antarmuka di browser. Cocok dijadikan server di jaringan kantor (tambahkan `"host": "0.0.0.0"` di `data/pengaturan.json`).

### Membuat installer sendiri

```bash
npm install
npm run dist:win     # di Windows -> release/SistemPersuratan-Setup-*.exe dan -Portable-*.exe
npm run desktop      # menjalankan aplikasi desktop dari kode sumber
```

## Menjalankan dari kode sumber

### 1. Buat bot Telegram
1. Buka [@BotFather](https://t.me/BotFather), kirim `/newbot`, ikuti langkahnya.
2. Simpan **token** yang diberikan (format `123456789:ABC...`). Token ini rahasia.

### 2. Buat channel privat untuk penyimpanan
1. Buat **channel baru** (Private).
2. Tambahkan bot sebagai **Administrator** dengan izin: *Post Messages*, *Edit Messages*, *Delete Messages*, dan *Pin Messages* (untuk grup: *Pin Messages*).
3. Cari **ID channel**: teruskan (forward) satu pesan dari channel ke [@userinfobot](https://t.me/userinfobot) atau [@RawDataBot](https://t.me/RawDataBot). ID channel berbentuk `-100xxxxxxxxxx`.

### 3. Jalankan aplikasi
Butuh [Node.js](https://nodejs.org) versi 22 atau lebih baru.

```bash
npm install
cp .env.example .env    # lalu isi token, ID channel, password, dll.
npm start
```

Buka <http://localhost:3000>. Jika `.env` belum diisi, halaman pengaturan awal akan muncul. Lalu login dengan `ADMIN_USERNAME` / `ADMIN_PASSWORD` dari `.env`.

### Konfigurasi (`.env`)

| Variabel | Wajib | Keterangan |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | ya | Token dari BotFather. **Jangan pernah di-commit.** |
| `TELEGRAM_CHAT_ID` | ya | ID channel/grup penyimpanan, contoh `-1001234567890`. |
| `ADMIN_USERNAME` | tidak | Default `admin`. |
| `ADMIN_PASSWORD` | tidak | Membuat akun login bila channel belum punya akun. Setelah itu akun di Telegram yang dipakai. |
| `SESSION_SECRET` | tidak | String acak panjang untuk menandatangani sesi login. |
| `PORT` | tidak | Default `3000`. |
| `MAX_FILE_MB` | tidak | Batas ukuran berkas, default `20`. |
| `BOT_ENABLED` | tidak | `0` untuk mematikan bot pencarian. Default aktif. |
| `DATA_DIR` | tidak | Folder cache indeks lokal, default `./data`. |

File `.env` sudah masuk `.gitignore`.

## Batasan

- **Ukuran berkas maksimal 20 MB.** Bot API Telegram bisa mengunggah sampai 50 MB, tetapi hanya bisa *mengunduh* berkas sampai 20 MB, sehingga batas default dibuat 20 MB agar semua surat tetap bisa diunduh dari aplikasi.
- Gunakan HTTPS (misalnya lewat reverse proxy) bila aplikasi diakses dari internet.
- Pemisahan ruang Kerjasama berlaku di aplikasi. Berkasnya tetap tersimpan di channel Telegram yang sama, jadi siapa pun yang menjadi **anggota channel** itu di aplikasi Telegram masih bisa melihat berkasnya. Batasi anggota channel hanya untuk pengelola.

## Pengujian

```bash
npm test
```

Pengujian memakai server tiruan Telegram Bot API, jadi tidak butuh token asli maupun koneksi internet.

## Struktur proyek

```
src/
  cli.js       # titik masuk mode konsol
  server.js    # cek konfigurasi, koneksi bot, jalankan server
  app.js       # rute HTTP / API
  store.js     # logika surat + sinkronisasi indeks ke Telegram
  telegram.js  # klien Telegram Bot API
  auth.js      # login & sesi
  config.js    # baca .env / data/pengaturan.json
  setup.js     # halaman pengaturan awal
  static.js    # sajikan antarmuka web (juga dari dalam .exe)
  bot.js       # bot pencarian Telegram
  reminders.js # pengingat tenggat harian
  print.js     # halaman cetak buku agenda & lembar disposisi
scripts/build-exe.js  # pembuat .exe konsol
electron/main.js      # aplikasi desktop (jendela sendiri)
public/        # antarmuka web (HTML, CSS, JS)
test/          # pengujian + server tiruan Telegram
```
