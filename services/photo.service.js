// services/photo.service.js
//
// Semua foto yang di-upload disimpan di disk server, folder /mnt/gogo.
// Folder bisa diganti lewat env JOB_PHOTO_DIR (mis. saat development).

const fs = require('fs/promises');
const path = require('path');
const { detectImageMime } = require('./s3.service');

const PHOTO_DIR = process.env.JOB_PHOTO_DIR || '/mnt/gogo';

const EKSTENSI = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

/**
 * Nama file unik: <prefix>_<waktu>_<acak>.<ext>. Ekstensi ditentukan dari isi
 * file, bukan dari nama kiriman client. Melempar error 400 kalau bukan gambar.
 */
function buatNamaFoto(prefix, buffer) {
  const ext = EKSTENSI[detectImageMime(buffer)];
  if (!ext) {
    const error = new Error('File harus berupa gambar (JPG/PNG/WEBP).');
    error.statusCode = 400;
    throw error;
  }
  const aman = String(prefix).replace(/[^A-Za-z0-9._-]/g, '_');
  return `${aman}_${Date.now()}_${Math.round(Math.random() * 1e9)}${ext}`;
}

/**
 * Simpan (timpa) foto ke PHOTO_DIR. Ditulis ke file sementara dulu lalu
 * di-rename, supaya foto lama tidak rusak kalau penulisan gagal di tengah
 * (disk penuh, mount terputus).
 */
async function savePhoto(filename, buffer) {
  await fs.mkdir(PHOTO_DIR, { recursive: true });

  const target = path.join(PHOTO_DIR, filename);
  const temp = `${target}.${process.pid}-${Date.now()}.tmp`;
  try {
    await fs.writeFile(temp, buffer);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { PHOTO_DIR, buatNamaFoto, savePhoto };
