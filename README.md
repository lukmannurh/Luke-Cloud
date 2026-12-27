# Luke Cloud

Penyimpanan file pribadi untuk keluarga dan teman. Aplikasi web yang bisa
dipasang sebagai PWA di HP.

File disimpan sebagai dokumen di grup Telegram privat. Metadata file
(nama, folder, pemilik) disimpan di Supabase Postgres.

Live: https://luke-cloud.vercel.app

## Fitur

- Upload, download, hapus, rename, pindah, dan salin file/folder
- Maksimal **500MB per file**, diunggah per potongan 3,5MB dengan progres
  dan retry otomatis per potongan
- Pool 6 bot Telegram: potongan file dibagi bergantian ke semua bot
  (least-loaded), bot yang kena limit 429/error diistirahatkan sementara
  dan potongan dialihkan ke bot lain
- Lima grup penyimpanan menurut jenis file: Docs, Images, Videos,
  Compressed, dan 101 (lainnya)
- Daftar hanya dengan kode undangan sekali pakai. Satu kode untuk satu
  akun, kedaluwarsa 7 hari
- Profile: nama tampilan dan ubah password (password lama diverifikasi)
- Share link publik per file/folder, bisa dimatikan lagi kapan saja
- PWA: bisa dipasang di layar utama HP, halaman offline sederhana
- Tampilan mobile-first, responsif dari HP sampai desktop

## Keamanan dan batas jujur

- File **tidak terenkripsi end-to-end**. File tersimpan apa adanya
  (plaintext) di server Telegram. Jangan simpan file yang sangat rahasia.
- Token bot Telegram hanya ada di server (env Vercel), tidak pernah
  masuk bundle browser.
- Setiap potongan file ditandatangani server (HMAC) dan tercatat di
  registry. Referensi potongan palsu tidak bisa dipakai untuk membaca
  atau menghapus file orang lain.
- Database memakai Row Level Security: user hanya bisa mengakses
  file/folder miliknya, kecuali yang sengaja dibagikan pemiliknya.
- Bergantung pada Telegram: bila bot dicabut dari grup atau Telegram
  mengubah aturan Bot API, upload/download bisa berhenti. Ini bukan
  layanan dengan SLA.
- Batas Telegram Bot API: kirim dokumen maks 50MB per file dan unduh
  maks 20MB per file. Potongan 3,5MB membuat keduanya aman.
- Jalur Play Store: PWA ini bisa dibungkus Trusted Web Activity
  (Bubblewrap). Syaratnya verifikasi domain (Digital Asset Links) dan
  akun Google Play Developer berbayar. Belum dirilis ke Play Store.

## Cara pakai

1. Minta kode undangan ke pemilik.
2. Buka situs, pilih **Create an account**, isi nama, username,
   password, dan kode undangan.
3. Login, lalu upload file dari menu **New** atau tombol **+** di HP.
4. Untuk berbagi: menu titik tiga pada file/folder, **Share link**.
   Link publik bisa dimatikan lewat **Stop sharing**.
5. Ubah nama dan password di menu **Profile**.

Login Google dan guest tetap membutuhkan kode undangan untuk akun baru.

## Arsitektur

- **Frontend**: React + Vite + TypeScript, PWA (manifest + service
  worker yang hanya meng-cache app shell/static, tidak pernah API,
  auth, atau file privat).
- **API** (`api/`, Vercel Functions): semua akses Telegram server-side.
  - `POST /api/storage/upload` — potongan maks 4MB, Bot API
    `sendDocument`, rotasi pool bot, tanda tangan HMAC per potongan.
  - `POST /api/storage/download` — unduh per segmen maks 4MB, akses
    diputuskan RLS (pemilik) atau anonim untuk node yang dibagikan.
  - `POST /api/storage/delete` — khusus pemilik, hapus pesan potongan
    lalu baris file.
  - `POST /api/notify` — notifikasi terautentikasi, allowlist chat.
- **Database**: Supabase Postgres + RLS. Migrasi di `supabase/migrations/`.

## Menjalankan sendiri

Butuh akun Supabase, Vercel, dan bot Telegram yang jadi admin di lima
grup penyimpanan.

```bash
npm install
npm run dev     # pengembangan
npm run build   # type-check + build produksi
npm test        # unit test
```

Env yang dibutuhkan ada di `.env.example`. Nilai secret hanya diisi di
Vercel Environment Variables, tidak pernah di-commit, dan tidak pernah
memakai awalan `VITE_` (variabel `VITE_` masuk bundle publik).

## Lisensi

Proyek pribadi. Semua hak dilindungi pemilik repo.
