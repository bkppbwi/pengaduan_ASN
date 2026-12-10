/**
 * Pengaduan ASN - BKPP Kabupaten Banyuwangi
 *
 * Backend Google Apps Script. Database = Google Sheet, foto = Google Drive.
 *
 * Cara pasang: Extensions > Apps Script di Google Sheet, tempel isi file ini,
 * jalankan setupAwal() sekali, lalu Deploy > New deployment > Web app.
 */

// Akun admin pertama tidak ditulis di kode. Isi di Project Settings > Script properties:
//   ADMIN_USERNAME, ADMIN_PASSWORD, dan (opsional) ADMIN_NAMA
const TZ = 'Asia/Jakarta';
const NAMA_FOLDER_FOTO = 'Foto Aduan ASN BKPP';
const TOKEN_JAM = 12;                      // lama sesi login
const MAKS_FOTO_BYTE = 3 * 1024 * 1024;
const PUTARAN_HASH = 1000;                 // jangan diubah, hash lama jadi tidak cocok
const BATAS_GAGAL = 5;                     // salah password sekian kali -> dikunci sementara
const KUNCI_MENIT = 10;
const HAPUS_SETELAH_JAM = 24;              // aduan yang sudah dijawab dihapus sekian jam setelah dijawab

const KOLOM = {
  Users:   ['id', 'role', 'username', 'nama', 'nip', 'tempat_tugas', 'salt', 'hash', 'dibuat', 'diubah'],
  Aduan:   ['id', 'nip', 'nama', 'tempat_tugas', 'isi', 'foto_id', 'tanggal', 'jam', 'status', 'diedit_tanggal', 'diedit_jam'],
  Jawaban: ['id', 'aduan_id', 'admin_username', 'admin_nama', 'isi', 'tanggal', 'jam', 'dibaca',
            'diedit_tanggal', 'diedit_jam', 'rating', 'rating_tanggal', 'rating_jam'],
  // rekap jawaban yang aduannya sudah dihapus: hanya untuk peringkat admin, tanpa isi dan tanpa data pelapor
  Arsip:   ['jawaban_id', 'admin_username', 'tanggal', 'rating', 'rating_tanggal', 'rating_jam', 'dihapus']
};


// ---------- setup (jalankan sekali, aman diulang) ----------

function setupAwal() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  Object.keys(KOLOM).forEach(function (nama) {
    let s = ss.getSheetByName(nama);
    if (!s) s = ss.insertSheet(nama);

    // semua sel berformat teks, supaya NIP 18 digit tidak berubah jadi 1,97E+17
    s.getRange('A:Z').setNumberFormat('@');

    // kolom lama dibiarkan, kolom baru ditambah di ujung kanan
    const lebar = s.getLastColumn();
    const header = lebar ? s.getRange(1, 1, 1, lebar).getValues()[0] : [];
    while (header.length && !header[header.length - 1]) header.pop();
    KOLOM[nama].forEach(function (k) {
      if (header.indexOf(k) < 0) header.push(k);
    });
    s.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    s.setFrozenRows(1);
  });

  const bawaan = ss.getSheetByName('Sheet1');
  if (bawaan && ss.getSheets().length > 1) ss.deleteSheet(bawaan);

  const prop = PropertiesService.getScriptProperties();
  const username = (prop.getProperty('ADMIN_USERNAME') || '').trim().toLowerCase();
  const password = prop.getProperty('ADMIN_PASSWORD') || '';
  const nama = prop.getProperty('ADMIN_NAMA') || 'Admin A';
  if (!username || !password) {
    throw new Error('Isi dulu ADMIN_USERNAME dan ADMIN_PASSWORD di Project Settings > Script properties.');
  }
  if (!cariUser(username)) buatUser('admin', username, nama, '', '', password);

  folderFoto();
  pasangPemicu();
  Logger.log('Setup selesai.');
}

// ---------- hapus otomatis aduan yang sudah dijawab ----------

// Pemicu berjalan tiap 30 menit, jadi penghapusan bisa terlambat paling lama sekitar 30 menit.
function pasangPemicu() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'hapusAduanTerjawab') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('hapusAduanTerjawab').timeBased().everyMinutes(30).create();
}

// Jam tersimpan sebagai teks WIB (Jakarta tidak punya waktu musim panas, jadi +07:00 selalu benar).
function waktuMs(tanggal, jam) {
  return new Date(tanggal + 'T' + jam + '+07:00').getTime();
}

// Aduan berstatus Dijawab dihapus kalau jawaban terakhirnya sudah lewat HAPUS_SETELAH_JAM.
// Yang ikut terhapus: baris aduan, baris jawaban, dan foto di Drive (masuk tempat sampah).
function hapusAduanTerjawab() {
  const batas = Date.now() - HAPUS_SETELAH_JAM * 3600000;

  return kunci(function () {
    const semuaJawaban = rows('Jawaban');
    const terakhir = {};   // id aduan -> waktu jawaban terbaru
    semuaJawaban.forEach(function (j) {
      const t = waktuMs(j.tanggal, j.jam);
      if (!isNaN(t) && t > (terakhir[j.aduan_id] || 0)) terakhir[j.aduan_id] = t;
    });

    const lewat = rows('Aduan').filter(function (a) {
      return a.status === 'Dijawab' && terakhir[a.id] && terakhir[a.id] <= batas;
    });
    if (!lewat.length) return 0;

    const idLewat = {};
    lewat.forEach(function (a) { idLewat[a.id] = true; });
    const jawabanLewat = semuaJawaban.filter(function (j) { return idLewat[j.aduan_id]; });

    // 1) rekap dulu ke Arsip (dilewati kalau sudah ada, jadi aman kalau proses sempat terhenti)
    const sudahAda = {};
    rows('Arsip').forEach(function (r) { sudahAda[r.jawaban_id] = true; });
    const waktuHapus = sekarangIso();
    jawabanLewat.forEach(function (j) {
      if (sudahAda[j.id]) return;
      tambah('Arsip', {
        jawaban_id: j.id, admin_username: j.admin_username, tanggal: j.tanggal,
        rating: j.rating, rating_tanggal: j.rating_tanggal, rating_jam: j.rating_jam, dihapus: waktuHapus
      });
    });

    // 2) foto
    lewat.forEach(function (a) {
      if (!a.foto_id) return;
      try { DriveApp.getFileById(a.foto_id).setTrashed(true); } catch (e) { /* sudah hilang, abaikan */ }
    });

    // 3) baris sheet
    hapusBaris('Jawaban', jawabanLewat.map(function (j) { return j._row; }));
    hapusBaris('Aduan', lewat.map(function (a) { return a._row; }));
    return lewat.length;
  });
}

// Hapus dari baris paling bawah, supaya nomor baris lainnya tidak bergeser.
function hapusBaris(nama, daftarBaris) {
  const s = sheet(nama);
  daftarBaris.sort(function (p, q) { return q - p; }).forEach(function (r) { s.deleteRow(r); });
}


// Jalankan sekali kalau di Sheet sudah ada data lama yang jam/tanggalnya rusak.
// Semua sel dikembalikan menjadi teks. Aman diulang.
function perbaikiFormat() {
  Object.keys(KOLOM).forEach(function (nama) {
    const s = sheet(nama);
    if (!s || s.getLastRow() < 2) return;
    const area = s.getRange(2, 1, s.getLastRow() - 1, s.getLastColumn());
    const header = s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0];
    const bersih = area.getValues().map(function (baris) {
      return baris.map(function (v, i) { return teksDariSel(v, header[i]); });
    });
    area.setNumberFormat('@');
    area.setValues(bersih);
  });
  Logger.log('Format Sheet sudah diperbaiki.');
}


// ---------- pintu masuk API ----------

const AKSI_PUBLIK = { daftar: daftar, login: login };

const AKSI_PRIVAT = {
  profil: profil, updateProfil: updateProfil, gantiPassword: gantiPassword,
  buatAduan: buatAduan, editAduan: editAduan, listAduan: listAduan, foto: foto,
  jawab: jawab, editJawaban: editJawaban, tandaiDibaca: tandaiDibaca,
  beriRating: beriRating, peringkat: peringkat,
  listUser: listUser, buatAdmin: buatAdmin, resetPassword: resetPassword
};

function doGet() {
  return out({ ok: true, data: 'API Pengaduan ASN BKPP Banyuwangi aktif' });
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const aksi = String(req.action || '');

    if (ada(AKSI_PUBLIK, aksi)) {
      return out({ ok: true, data: AKSI_PUBLIK[aksi](req) });
    }

    const user = cekToken(req.token);
    if (!ada(AKSI_PRIVAT, aksi)) throw galat('Aksi tidak dikenal.');
    return out({ ok: true, data: AKSI_PRIVAT[aksi](req, user) });

  } catch (err) {
    // pesan galat buatan sendiri aman ditampilkan; sisanya cukup dicatat di log
    if (!err.aman) console.error(err.stack || err);
    return out({
      ok: false,
      code: err.kode || 'ERR',
      error: err.aman ? err.message : 'Terjadi gangguan di server. Silakan coba lagi.'
    });
  }
}


// ---------- akun ----------

function daftar(req) {
  const nama = bersih(req.nama, 100);
  const nip = String(req.nip || '').replace(/\s/g, '');
  const tempat = bersih(req.tempat_tugas, 150);
  const pw = String(req.password || '');

  if (nama.length < 3) throw galat('Nama lengkap wajib diisi.');
  if (!/^\d{18}$/.test(nip)) throw galat('NIP harus 18 digit angka.');
  if (tempat.length < 2) throw galat('Tempat bertugas wajib diisi.');
  if (pw.length < 8) throw galat('Password minimal 8 karakter.');

  return kunci(function () {
    if (cariUser(nip)) throw galat('NIP ini sudah terdaftar. Silakan masuk.');
    buatUser('asn', nip, nama, nip, tempat, pw);
    return { pesan: 'Akun berhasil dibuat. Silakan masuk.' };
  });
}

function login(req) {
  const username = String(req.username || '').trim().toLowerCase().substring(0, 60);
  const pw = String(req.password || '');

  cekBatasGagal(username);

  const u = cariUser(username);
  // hash tetap dihitung walau akun tidak ada, supaya waktu responsnya sama
  const hashCoba = hashPw(pw, u ? u.salt : 'garam-palsu');

  if (!u || hashCoba !== u.hash) {
    catatGagal(username);
    throw galat('NIP/username atau password salah.');
  }
  hapusGagal(username);
  return { token: buatToken(u), user: dataPublik(u) };
}

function profil(req, user) {
  return dataPublik(user);
}

function updateProfil(req, user) {
  const nama = bersih(req.nama, 100);
  const tempat = bersih(req.tempat_tugas, 150);
  if (nama.length < 3) throw galat('Nama wajib diisi.');
  if (user.role === 'asn' && tempat.length < 2) throw galat('Tempat bertugas wajib diisi.');

  kunci(function () {
    ubah('Users', user._row, { nama: nama, tempat_tugas: tempat, diubah: sekarangIso() });
  });
  user.nama = nama;
  user.tempat_tugas = tempat;
  return dataPublik(user);
}

function gantiPassword(req, user) {
  const lama = String(req.lama || '');
  const baru = String(req.baru || '');
  if (hashPw(lama, user.salt) !== user.hash) throw galat('Password lama tidak sesuai.');
  if (baru.length < 8) throw galat('Password baru minimal 8 karakter.');

  const salt = Utilities.getUuid();
  const hashBaru = hashPw(baru, salt);
  kunci(function () {
    ubah('Users', user._row, { salt: salt, hash: hashBaru, diubah: sekarangIso() });
  });

  // token lama otomatis tidak berlaku (lihat cekToken), jadi beri token baru
  // agar yang sedang login tidak ikut terlempar keluar
  user.hash = hashBaru;
  return { pesan: 'Password berhasil diganti.', token: buatToken(user) };
}


// ---------- aduan ----------

function buatAduan(req, user) {
  if (user.role !== 'asn') throw galat('Hanya akun ASN yang dapat membuat aduan.');
  const isi = cekIsi(req.isi, 10, 2000, 'Isi aduan');

  let fotoId = '';
  if (req.foto && req.foto.data) {
    const mime = String(req.foto.mime || '');
    const ekstensi = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[mime];
    if (!ekstensi) throw galat('Format foto harus JPG, PNG, atau WEBP.');

    const bytes = Utilities.base64Decode(req.foto.data);
    if (bytes.length > MAKS_FOTO_BYTE) throw galat('Ukuran foto terlalu besar (maksimal 3 MB).');

    const blob = Utilities.newBlob(bytes, mime, 'aduan-' + Date.now() + '.' + ekstensi);
    fotoId = folderFoto().createFile(blob).getId();
  }

  const w = sekarang();
  const id = Utilities.getUuid();
  kunci(function () {
    tambah('Aduan', {
      id: id, nip: user.nip, nama: user.nama, tempat_tugas: user.tempat_tugas,
      isi: isi, foto_id: fotoId, tanggal: w.tanggal, jam: w.jam, status: 'Menunggu'
    });
  });
  return { id: id, tanggal: w.tanggal, jam: w.jam };
}

function editAduan(req, user) {
  if (user.role !== 'asn') throw galat('Hanya pemilik aduan yang dapat mengedit aduan.');
  const isi = cekIsi(req.isi, 10, 2000, 'Isi aduan');

  return kunci(function () {
    const a = cari('Aduan', req.id);
    if (!a) throw galat('Aduan tidak ditemukan.');
    if (a.nip !== user.nip) throw galat('Anda hanya dapat mengedit aduan milik sendiri.');
    if (a.isi === isi) return { tidak_berubah: true };

    const w = sekarang();
    ubah('Aduan', a._row, { isi: isi, diedit_tanggal: w.tanggal, diedit_jam: w.jam });
    return { tanggal: w.tanggal, jam: w.jam };
  });
}

function listAduan(req, user) {
  const admin = user.role === 'admin';
  const semuaJawaban = rows('Jawaban');

  const aduan = rows('Aduan').filter(function (a) { return admin || a.nip === user.nip; });
  const idAduan = {};
  aduan.forEach(function (a) { idAduan[a.id] = true; });
  const jawaban = semuaJawaban.filter(function (j) { return idAduan[j.aduan_id]; });

  // terbaru di atas
  const terbaru = function (p, q) { return (q.tanggal + q.jam).localeCompare(p.tanggal + p.jam); };
  aduan.sort(terbaru);
  jawaban.sort(terbaru);

  const hasil = {
    aduan: aduan.map(function (a) {
      return {
        id: a.id, nip: a.nip, nama: a.nama, tempat_tugas: a.tempat_tugas, isi: a.isi,
        ada_foto: !!a.foto_id, tanggal: a.tanggal, jam: a.jam, status: a.status,
        diedit_tanggal: a.diedit_tanggal, diedit_jam: a.diedit_jam
      };
    }),
    jawaban: jawaban.map(function (j) {
      return {
        id: j.id, aduan_id: j.aduan_id, admin_nama: j.admin_nama, isi: j.isi,
        tanggal: j.tanggal, jam: j.jam, dibaca: j.dibaca,
        diedit_tanggal: j.diedit_tanggal, diedit_jam: j.diedit_jam,
        rating: j.rating, rating_tanggal: j.rating_tanggal, rating_jam: j.rating_jam,
        milik: j.admin_username === user.username
      };
    })
  };

  // admin sekalian dikirimi peringkat, jadi cukup satu kali panggil API
  if (admin) hasil.peringkat = hitungPeringkat(semuaJawaban, user.username);
  return hasil;
}

function foto(req, user) {
  const a = cari('Aduan', req.aduan_id);
  if (!a || !a.foto_id) throw galat('Foto tidak ditemukan.');
  if (user.role !== 'admin' && a.nip !== user.nip) throw galat('Anda tidak berhak melihat foto ini.');

  const blob = DriveApp.getFileById(a.foto_id).getBlob();
  return { mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}


// ---------- jawaban ----------

function jawab(req, user) {
  wajibAdmin(user);
  const isi = cekIsi(req.isi, 3, 3000, 'Jawaban');

  return kunci(function () {
    const a = cari('Aduan', req.aduan_id);
    if (!a) throw galat('Aduan tidak ditemukan.');

    const w = sekarang();
    tambah('Jawaban', {
      id: Utilities.getUuid(), aduan_id: a.id, admin_username: user.username,
      admin_nama: user.nama, isi: isi, tanggal: w.tanggal, jam: w.jam
    });
    ubah('Aduan', a._row, { status: 'Dijawab' });
    return { tanggal: w.tanggal, jam: w.jam, admin_nama: user.nama };
  });
}

// Admin hanya boleh mengedit jawabannya sendiri.
function editJawaban(req, user) {
  wajibAdmin(user);
  const isi = cekIsi(req.isi, 3, 3000, 'Jawaban');

  return kunci(function () {
    const j = cari('Jawaban', req.id);
    if (!j) throw galat('Jawaban tidak ditemukan.');
    if (j.admin_username !== user.username) throw galat('Anda hanya dapat mengedit jawaban yang Anda tulis sendiri.');
    if (j.isi === isi) return { tidak_berubah: true };

    const w = sekarang();
    // "dibaca" dikosongkan supaya ASN dapat notifikasi baru.
    // Rating ikut direset karena isi jawabannya sudah beda dari yang dinilai.
    ubah('Jawaban', j._row, {
      isi: isi, diedit_tanggal: w.tanggal, diedit_jam: w.jam, dibaca: '',
      rating: '', rating_tanggal: '', rating_jam: ''
    });
    return { tanggal: w.tanggal, jam: w.jam };
  });
}

// Menandai jawaban sebagai sudah dibaca. Hanya id yang memang sudah tampil di layar ASN
// yang ditandai, jawaban yang baru masuk saat itu tetap berstatus baru.
function tandaiDibaca(req, user) {
  if (user.role !== 'asn') return { ok: true };
  const dilihat = {};
  (Array.isArray(req.ids) ? req.ids : []).forEach(function (id) { dilihat[String(id)] = true; });

  return kunci(function () {
    const punyaSaya = {};
    rows('Aduan').forEach(function (a) { if (a.nip === user.nip) punyaSaya[a.id] = true; });

    rows('Jawaban').forEach(function (j) {
      if (dilihat[j.id] && punyaSaya[j.aduan_id] && j.dibaca !== '1') {
        ubah('Jawaban', j._row, { dibaca: '1' });
      }
    });
    return { ok: true };
  });
}


// ---------- rating & admin terbaik ----------

// ASN menilai jawaban atas aduannya sendiri, 1 sampai 5 bintang.
// Boleh diganti kapan saja, yang tersimpan nilai terakhir.
function beriRating(req, user) {
  if (user.role !== 'asn') throw galat('Hanya ASN pemilik aduan yang dapat memberi penilaian.');
  const bintang = Number(req.bintang);
  if (!Number.isInteger(bintang) || bintang < 1 || bintang > 5) {
    throw galat('Penilaian harus 1 sampai 5 bintang.');
  }

  return kunci(function () {
    const j = cari('Jawaban', req.id);
    if (!j) throw galat('Jawaban tidak ditemukan.');
    const a = cari('Aduan', j.aduan_id);
    if (!a || a.nip !== user.nip) throw galat('Anda hanya dapat menilai jawaban atas aduan Anda sendiri.');

    const w = sekarang();
    ubah('Jawaban', j._row, { rating: String(bintang), rating_tanggal: w.tanggal, rating_jam: w.jam });
    return { bintang: bintang, tanggal: w.tanggal, jam: w.jam };
  });
}

function peringkat(req, user) {
  wajibAdmin(user);
  return hitungPeringkat(rows('Jawaban'), user.username);
}

// Urut dari total bintang terbanyak. Kalau sama, rata-rata yang lebih tinggi menang.
// Total dan rata-rata sama persis = peringkat kembar (urutan 1, 1, 3, ...).
function hitungPeringkat(semuaJawaban, usernameSaya) {
  const daftarAdmin = rows('Users').filter(function (u) { return u.role === 'admin'; });
  // jawaban yang aduannya sudah dihapus tetap dihitung lewat Arsip
  const semua = semuaJawaban.concat(rows('Arsip'));

  const hasil = daftarAdmin.map(function (ad) {
    const milik = semua.filter(function (j) { return j.admin_username === ad.username; });
    const dinilai = milik.filter(function (j) { return Number(j.rating) >= 1; });
    const total = dinilai.reduce(function (t, j) { return t + Number(j.rating); }, 0);
    return {
      nama: ad.nama,
      jawaban: milik.length,
      dinilai: dinilai.length,
      total: total,
      rata: dinilai.length ? Math.round(total / dinilai.length * 100) / 100 : 0,
      saya: ad.username === usernameSaya
    };
  });

  hasil.sort(function (p, q) {
    return q.total - p.total || q.rata - p.rata || p.nama.localeCompare(q.nama);
  });

  hasil.forEach(function (x, i) {
    const depan = hasil[i - 1];
    const kembar = depan && depan.total === x.total && depan.rata === x.rata;
    x.urutan = kembar ? depan.urutan : i + 1;
  });
  return hasil;
}


// ---------- kelola pengguna (admin) ----------

function listUser(req, user) {
  wajibAdmin(user);
  return rows('Users').map(dataPublik).sort(function (p, q) {
    return (p.role + p.nama).localeCompare(q.role + q.nama);
  });
}

function buatAdmin(req, user) {
  wajibAdmin(user);
  const username = String(req.username || '').trim().toLowerCase();
  const nama = bersih(req.nama, 100);
  const pw = String(req.password || '');

  if (!/^[a-z][a-z0-9._-]{2,29}$/.test(username)) {
    throw galat('Username 3-30 karakter, diawali huruf (huruf kecil, angka, titik, strip).');
  }
  if (nama.length < 3) throw galat('Nama admin wajib diisi (contoh: Admin B).');
  if (pw.length < 8) throw galat('Password minimal 8 karakter.');

  return kunci(function () {
    if (cariUser(username)) throw galat('Username sudah dipakai.');
    buatUser('admin', username, nama, '', '', pw);
    return { pesan: 'Akun admin ' + nama + ' berhasil dibuat.' };
  });
}

function resetPassword(req, user) {
  wajibAdmin(user);
  const target = cariUser(String(req.username || '').trim().toLowerCase());
  const baru = String(req.password || '');
  if (!target) throw galat('Pengguna tidak ditemukan.');
  if (baru.length < 8) throw galat('Password baru minimal 8 karakter.');

  const salt = Utilities.getUuid();
  const hashBaru = hashPw(baru, salt);
  kunci(function () {
    ubah('Users', target._row, { salt: salt, hash: hashBaru, diubah: sekarangIso() });
  });
  hapusGagal(target.username);  // sekalian buka kunci kalau akunnya sempat terkunci
  return { pesan: 'Password ' + target.nama + ' berhasil direset.' };
}


// ---------- keamanan: login, hash, token ----------

function cekBatasGagal(username) {
  const n = Number(CacheService.getScriptCache().get('gagal:' + username) || 0);
  if (n >= BATAS_GAGAL) {
    throw galat('Terlalu banyak percobaan masuk yang salah. Coba lagi sekitar ' + KUNCI_MENIT + ' menit lagi.');
  }
}

function catatGagal(username) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get('gagal:' + username) || 0) + 1;
  cache.put('gagal:' + username, String(n), KUNCI_MENIT * 60);
}

function hapusGagal(username) {
  CacheService.getScriptCache().remove('gagal:' + username);
}

function hex(bytes) {
  return bytes.map(function (b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
}

function hashPw(pw, salt) {
  let d = salt + pw;
  for (let i = 0; i < PUTARAN_HASH; i++) {
    d = hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, d + salt));
  }
  return d;
}

function rahasia() {
  const prop = PropertiesService.getScriptProperties();
  let s = prop.getProperty('RAHASIA');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    prop.setProperty('RAHASIA', s);
  }
  return s;
}

function tandatangan(isi) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(isi, rahasia()));
}

// Token memuat potongan hash password. Kalau password diganti atau direset,
// token lama otomatis mati.
function buatToken(u) {
  const isi = Utilities.base64EncodeWebSafe(JSON.stringify({
    id: u.id,
    v: u.hash.substring(0, 12),
    exp: Date.now() + TOKEN_JAM * 3600000
  }));
  return isi + '.' + tandatangan(isi);
}

function cekToken(token) {
  const gagal = function () { return galat('Sesi berakhir. Silakan masuk kembali.', 'AUTH'); };
  const bagian = String(token || '').split('.');
  if (bagian.length !== 2 || tandatangan(bagian[0]) !== bagian[1]) throw gagal();

  let d;
  try {
    d = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(bagian[0])).getDataAsString());
  } catch (e) {
    throw gagal();
  }
  if (!d.exp || d.exp < Date.now()) throw gagal();

  const u = cari('Users', d.id);
  if (!u || u.hash.substring(0, 12) !== d.v) throw gagal();
  return u;
}


// ---------- alat bantu: sheet ----------

function sheet(nama) {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nama);
}

// Sheet kadang mengubah teks "08:00:00" atau "2026-12-10" menjadi tipe tanggal sendiri.
// Di sini nilai seperti itu dikembalikan ke teks sesuai nama kolomnya.
function teksDariSel(v, kolom) {
  if (v === undefined || v === null) return '';
  if (!(v instanceof Date)) return String(v);
  const zona = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  if (kolom === 'jam' || /_jam$/.test(kolom)) return Utilities.formatDate(v, zona, 'HH:mm:ss');
  if (kolom === 'dibuat' || kolom === 'diubah') return Utilities.formatDate(v, zona, "yyyy-MM-dd'T'HH:mm:ss");
  return Utilities.formatDate(v, zona, 'yyyy-MM-dd');
}

// Baca seluruh sheet jadi array objek. _row = nomor baris di sheet (untuk update).
function rows(nama) {
  const s = sheet(nama);
  if (!s || s.getLastRow() < 2) return [];
  const data = s.getDataRange().getValues();
  const header = data.shift();
  return data.map(function (baris, i) {
    const o = { _row: i + 2 };
    header.forEach(function (k, c) { o[k] = teksDariSel(baris[c], k); });
    return o;
  });
}

function cari(nama, id) {
  return rows(nama).filter(function (x) { return x.id === id; })[0];
}

function cariUser(username) {
  return rows('Users').filter(function (u) { return u.username === username; })[0];
}

function tambah(nama, obj) {
  const s = sheet(nama);
  const header = s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0];
  const sel = s.getRange(s.getLastRow() + 1, 1, 1, header.length);
  // format teks diatur dulu, baru diisi, supaya jam dan tanggal tidak diubah Sheet
  sel.setNumberFormat('@');
  sel.setValues([header.map(function (k) { return obj[k] === undefined ? '' : String(obj[k]); })]);
}

// Ubah beberapa kolom di satu baris, dengan satu kali tulis.
function ubah(nama, baris, isian) {
  const s = sheet(nama);
  const lebar = s.getLastColumn();
  const header = s.getRange(1, 1, 1, lebar).getValues()[0];
  const sel = s.getRange(baris, 1, 1, lebar);
  const nilai = sel.getValues()[0].map(function (v, i) { return teksDariSel(v, header[i]); });

  Object.keys(isian).forEach(function (k) {
    const c = header.indexOf(k);
    if (c >= 0) nilai[c] = String(isian[k]);
  });
  sel.setNumberFormat('@');
  sel.setValues([nilai]);
}

function buatUser(role, username, nama, nip, tempat, pw) {
  const salt = Utilities.getUuid();
  tambah('Users', {
    id: Utilities.getUuid(), role: role, username: username, nama: nama, nip: nip,
    tempat_tugas: tempat, salt: salt, hash: hashPw(pw, salt),
    dibuat: sekarangIso(), diubah: sekarangIso()
  });
}

function folderFoto() {
  const it = DriveApp.getFoldersByName(NAMA_FOLDER_FOTO);
  return it.hasNext() ? it.next() : DriveApp.createFolder(NAMA_FOLDER_FOTO);
}


// ---------- alat bantu: umum ----------

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function ada(obj, kunciObj) {
  return Object.prototype.hasOwnProperty.call(obj, kunciObj);
}

// Galat buatan sendiri: pesannya boleh dibaca pengguna.
function galat(pesan, kode) {
  const e = new Error(pesan);
  e.kode = kode || 'ERR';
  e.aman = true;
  return e;
}

function wajibAdmin(u) {
  if (u.role !== 'admin') throw galat('Khusus admin.');
}

function bersih(v, maks) {
  return String(v || '').replace(/\s+/g, ' ').trim().substring(0, maks);
}

function cekIsi(v, min, maks, label) {
  const isi = String(v || '').trim();
  if (isi.length < min) throw galat(label + ' minimal ' + min + ' karakter.');
  if (isi.length > maks) throw galat(label + ' maksimal ' + maks + ' karakter.');
  return isi;
}

function dataPublik(u) {
  return {
    id: u.id, role: u.role, username: u.username, nama: u.nama,
    nip: u.nip, tempat_tugas: u.tempat_tugas, dibuat: u.dibuat
  };
}

function kunci(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    throw galat('Server sedang sibuk, coba lagi sebentar lagi.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function sekarang() {
  const d = new Date();
  return {
    tanggal: Utilities.formatDate(d, TZ, 'yyyy-MM-dd'),
    jam: Utilities.formatDate(d, TZ, 'HH:mm:ss')
  };
}

function sekarangIso() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss");
}
