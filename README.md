# Aplikasi Pengaduan ASN – BKPP Kabupaten Banyuwangi

Frontend di **GitHub Pages**, database di **Google Sheet**, foto di **Google Drive**, penghubung berupa **Google Apps Script**.

```
Browser (GitHub Pages: index.html)  →  Apps Script (Code.gs)  →  Google Sheet + Drive
```

## Isi paket
| File | Fungsi |
|---|---|
| `Code.gs` | Backend (API, login, aduan, jawaban, kelola admin) |
| `index.html` | Tampilan aplikasi (satu file, logo sudah tersemat) |
| `logo-banyuwangi.png` | Lambang daerah tanpa latar (cadangan, ukuran penuh) |

## Langkah 1 – Siapkan database dan backend
1. Buka Google Sheet baru, beri nama misalnya **Database Pengaduan ASN**.
2. Menu **Extensions > Apps Script**. Hapus kode bawaan, tempel seluruh isi `Code.gs`.
3. Buka **Project Settings** (ikon roda gigi) > **Script properties** > **Add script property**, lalu isi:
   | Property | Nilai |
   |---|---|
   | `ADMIN_USERNAME` | `adminbkpp` |
   | `ADMIN_PASSWORD` | `123456` |
   | `ADMIN_NAMA` | `Admin A` (opsional) |

   Dengan cara ini username dan password admin awal **tidak tertulis di kode**.
4. Kembali ke editor, pilih fungsi **setupAwal**, klik **Run**, lalu izinkan akses (Sheet dan Drive).
   Sheet `Users`, `Aduan`, `Jawaban` dan akun admin pertama dibuat otomatis.
   Setelah berhasil, kedua property `ADMIN_USERNAME` dan `ADMIN_PASSWORD` boleh dihapus (password di Sheet sudah tersimpan sebagai hash).
5. Klik **Deploy > New deployment > Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Salin **Web app URL** (berakhiran `/exec`).

## Langkah 2 – Pasang di GitHub Pages
1. Buat repository baru di GitHub (misalnya `pengaduan-asn`).
2. Buka `index.html`, ganti nilai `API_URL` dengan Web app URL dari langkah 1.
3. Unggah `index.html` ke repository.
4. **Settings > Pages**, pilih branch `main`, folder `/ (root)`, Save.
5. Alamat aplikasi: `https://NAMA-AKUN.github.io/pengaduan-asn/`

## Cara pakai
**ASN**
- Daftar dengan nama lengkap, NIP (18 digit), tempat bertugas, dan password.
- Menu **Aduan saya**: tabel aduan dan tombol **Tulis aduan** (foto opsional).
- Menu **Jawaban admin**: tabel jawaban, berisi nama admin yang menjawab, tanggal, dan jam dijawab.
- Menu **Profil**: ubah nama, tempat bertugas (jika pindah tugas), dan password.

**Admin**
- Masuk memakai username admin pada kolom NIP di halaman login.
- **Aduan masuk**: lihat semua aduan, cari, saring status, klik **Jawab**.
- **Pengguna & admin**: buat akun admin lain (misalnya Admin B, C, D) dan reset password pengguna yang lupa.
- Nama tampilan admin (misalnya "Admin A") otomatis tercantum pada setiap jawaban.

## Pengingat, notifikasi, dan edit
- **Admin:** banner "N aduan belum terjawab" tampil di semua halaman admin, lengkap dengan angka pada menu "Aduan masuk". Tombol "Lihat aduan" langsung menyaring aduan yang menunggu. Judul tab browser juga memuat angkanya, misalnya `(3) Pengaduan ASN`.
- **ASN:** banner "N jawaban baru dari admin" dan angka pada menu "Jawaban admin". Setelah halaman jawaban dibuka, jawaban ditandai sudah dibaca dan sempat diberi label "Baru". Jawaban yang diedit admin akan menjadi notifikasi baru.
- Data diperbarui otomatis tiap 60 detik selama aplikasi terbuka.
- **Edit:** ASN dapat mengedit aduan miliknya, admin dapat mengedit jawaban yang ia tulis sendiri. Setiap edit menampilkan keterangan "Diedit [tanggal], pukul [jam] WIB" di bawah teks. Foto aduan tidak dapat diganti setelah terkirim.

## Penilaian bintang dan Admin terbaik
- Setelah aduan dijawab, ASN dapat memberi 1 sampai 5 bintang pada setiap jawaban lewat menu "Jawaban admin". Nilai bisa diubah; yang tersimpan adalah nilai terakhir beserta tanggal dan jamnya.
- Penilaian melekat pada jawaban, sehingga bintang masuk ke admin yang menulis jawaban tersebut.
- Menu admin "Admin terbaik" menampilkan peringkat berdasarkan total bintang terbanyak, dengan rata-rata, jumlah jawaban dinilai, dan jumlah jawaban ditulis sebagai pembanding. Admin dengan total dan rata-rata yang sama berbagi peringkat.
- Jika admin mengedit jawabannya, penilaian bintang pada jawaban itu direset.

## Memperbarui versi yang sudah terpasang
Jika sebelumnya sudah memasang versi lama: tempel ulang `Code.gs`, jalankan **setupAwal** sekali lagi (menambahkan kolom baru ke Sheet tanpa menghapus data; untuk menjalankan ulang, isi lagi `ADMIN_USERNAME` dan `ADMIN_PASSWORD` di Script properties), lalu **Deploy > Manage deployments > Edit > New version**. Unggah juga `index.html` yang baru ke GitHub dan isi ulang `API_URL`. Semua pengguna yang sedang login akan diminta masuk lagi satu kali.

## Perbaikan pada versi ini
- Rating dan peringkat diuji ulang: nilai di luar 1-5 ditolak, ASN hanya bisa menilai jawaban atas aduannya sendiri, peringkat kembar kini berbagi nomor.
- Jawaban yang masuk persis saat ASN membuka halaman tidak lagi otomatis ditandai "sudah dibaca" tanpa sempat tampil.
- Pesan galat pada formulir di halaman Profil (misalnya password lama salah) sebelumnya bisa tidak terlihat setelah dialog pernah dibuka. Sekarang selalu tampil.
- Menekan bintang tidak lagi menggambar ulang seluruh tabel (halaman tidak meloncat), dan tombol dinonaktifkan selama menyimpan.
- Isian formulir masuk/daftar tidak hilang saat terjadi galat.
- Tab Profil dan Pengguna tidak digambar ulang oleh pembaruan otomatis, jadi ketikan tidak terhapus. Halaman lain hanya digambar ulang jika datanya berubah.
- Foto yang masih diproses saat tombol Kirim ditekan sekarang ditunggu, tidak terlewat.
- Peringkat ikut dimuat bersama aduan, jadi admin tidak perlu menunggu tiga panggilan terpisah dan angkanya ikut segar tiap 60 detik.
- Aksi API diperiksa dengan `hasOwnProperty`, pesan galat internal server tidak lagi bocor ke layar.
- Setelah password diganti atau direset, sesi lama otomatis tidak berlaku.
- Login dikunci 10 menit setelah 5 kali salah password (mengurangi tebak-tebakan password).
- Penulisan ke Sheet lebih cepat (satu kali tulis per baris).

## Keamanan yang sudah ada
- Password disimpan sebagai hash bergaram, bukan teks asli.
- Sesi login memakai token bertanda tangan, berlaku 12 jam.
- ASN hanya bisa melihat aduan dan foto miliknya sendiri. Foto disimpan privat di Drive dan hanya dibuka lewat aplikasi.
- Semua tampilan teks di-escape untuk mencegah XSS.

## Catatan penting
- **Jangan bagikan akses Google Sheet** ke orang lain. Siapa pun yang bisa membuka Sheet bisa melihat seluruh data.
- Password awal pada contoh di atas lemah (dan kurang dari 8 karakter). Ganti segera setelah login pertama lewat menu Profil (password baru minimal 8 karakter).
- Setiap kali `Code.gs` diubah, lakukan **Deploy > Manage deployments > Edit > New version** agar perubahan aktif. URL tidak berubah.
- Jika akun Google instansi membatasi opsi "Anyone", minta administrator Google Workspace mengizinkannya, atau deploy dengan akun Google pribadi.
- Kuota gratis Apps Script cukup untuk penggunaan satu instansi, tetapi bukan untuk lalu lintas sangat besar.
- Tidak ada fitur hapus aduan. Jika perlu, hapus baris langsung di Google Sheet.
