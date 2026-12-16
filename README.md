# Sistem Persuratan Telegram Drive

Aplikasi web untuk mengarsipkan **surat masuk** dan **surat keluar**, dengan **Telegram sebagai basis data dan penyimpanan berkas**. Tidak perlu server database atau hosting berkas terpisah.

![Tampilan aplikasi](docs/tampilan.png)

## Fitur

- Catat surat masuk & keluar: nomor surat, tanggal, pengirim/tujuan, perihal, klasifikasi, sifat (biasa/penting/segera/rahasia), keterangan/disposisi.
- Nomor agenda otomatis per tahun (`SM/0001/2026`, `SK/0001/2026`).
- Unggah berkas surat (PDF, gambar, dokumen Office, TXT, ZIP/RAR) langsung ke channel Telegram.
- Pencarian dan filter (jenis, sifat, rentang tanggal), pratinjau PDF/gambar, unduh berkas.
- Ubah dan hapus surat (caption/pesan di Telegram ikut diperbarui/dihapus).
- Ekspor daftar surat ke CSV (bisa dibuka di Excel).
- Login admin untuk melindungi arsip.

## Cara kerja Telegram sebagai basis data

1. Setiap surat dikirim bot sebagai **dokumen** ke channel/grup privat, dengan caption berisi ringkasan metadata (bisa dicari juga langsung dari aplikasi Telegram, misalnya dengan tagar `#SURAT_MASUK`).
2. Seluruh metadata surat disimpan dalam berkas **`persuratan-index.json`** yang juga dikirim ke channel lalu **disematkan (pin)**. Setiap ada perubahan, indeks baru dikirim, disematkan, dan indeks lama dihapus.
3. Saat aplikasi dijalankan (termasuk di server/komputer baru), aplikasi membaca pesan yang disematkan dan memulihkan seluruh data dari Telegram.
4. Salinan indeks juga disimpan di folder `data/` sebagai cache lokal.

> ⚠️ Jangan hapus atau lepas sematan pesan `persuratan-index.json` di channel. Jika terlanjur, jalankan ulang aplikasi di komputer yang masih punya folder `data/`, lalu indeks akan diunggah ulang otomatis.

## Versi siap pakai (.exe untuk Windows)

1. Unduh `SistemPersuratan.exe` (dari halaman **Releases**, atau dari tab **Actions** → build terakhir → *Artifacts*).
2. Taruh di folder sendiri, misalnya `C:\SistemPersuratan\`, lalu klik dua kali.
3. Browser terbuka otomatis ke halaman **Pengaturan Awal**. Isi token bot, pilih channel (tombol *Cari channel* mendeteksi otomatis), dan buat password login.
4. Selesai. Selanjutnya cukup buka `SistemPersuratan.exe`, lalu login.

Catatan:
- Biarkan jendela hitam (konsol) tetap terbuka selama aplikasi dipakai. Tutup jendela itu untuk keluar.
- Pengaturan dan cache disimpan di folder `data\` di samping `.exe`. File `data\pengaturan.json` berisi token bot, jadi jangan dibagikan. Untuk mengulang pengaturan, hapus file itu.
- Windows SmartScreen mungkin memperingatkan karena `.exe` belum ditandatangani. Klik **More info → Run anyway**.
- Secara default aplikasi hanya bisa dibuka dari komputer itu sendiri (`localhost`). Agar bisa dibuka dari komputer lain di jaringan kantor, tambahkan `"host": "0.0.0.0"` di `data\pengaturan.json`.

Membuat `.exe` sendiri: `npm install` lalu `npm run build:exe` (hasilnya di `dist/`). Bisa dijalankan di Windows maupun Linux/macOS.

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
| `ADMIN_PASSWORD` | ya | Password login aplikasi. |
| `SESSION_SECRET` | tidak | String acak panjang untuk menandatangani sesi login. |
| `PORT` | tidak | Default `3000`. |
| `MAX_FILE_MB` | tidak | Batas ukuran berkas, default `20`. |
| `DATA_DIR` | tidak | Folder cache indeks lokal, default `./data`. |

File `.env` sudah masuk `.gitignore`.

## Batasan

- **Ukuran berkas maksimal 20 MB.** Bot API Telegram bisa mengunggah sampai 50 MB, tetapi hanya bisa *mengunduh* berkas sampai 20 MB, sehingga batas default dibuat 20 MB agar semua surat tetap bisa diunduh dari aplikasi.
- Satu akun admin (belum ada manajemen banyak pengguna).
- Gunakan HTTPS (misalnya lewat reverse proxy) bila aplikasi diakses dari internet.

## Pengujian

```bash
npm test
```

Pengujian memakai server tiruan Telegram Bot API, jadi tidak butuh token asli maupun koneksi internet.

## Struktur proyek

```
src/
  server.js    # titik masuk: cek konfigurasi, koneksi bot, jalankan server
  app.js       # rute HTTP / API
  store.js     # logika surat + sinkronisasi indeks ke Telegram
  telegram.js  # klien Telegram Bot API
  auth.js      # login & sesi
  config.js    # baca .env / data/pengaturan.json
  setup.js     # halaman pengaturan awal
  static.js    # sajikan antarmuka web (juga dari dalam .exe)
scripts/build-exe.js  # pembuat .exe
public/        # antarmuka web (HTML, CSS, JS)
test/          # pengujian + server tiruan Telegram
```
