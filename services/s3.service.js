// services/s3.service.js
//
// NEO Object Storage (S3-compatible) via AWS SDK v3, plus deteksi tipe gambar.
// Upload baru disimpan di disk (photo.service.js); NEO dipakai membaca foto lama.

const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const path = require('path');

const REQUIRED_ENV = ['NEO_ENDPOINT', 'NEO_REGION', 'NEO_BUCKET', 'NEO_ACCESS_KEY', 'NEO_SECRET_KEY'];

function getConfig() {
  const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    const err = new Error(`Konfigurasi NEO Object Storage belum lengkap: ${missing.join(', ')}`);
    err.statusCode = 500;
    throw err;
  }
  return {
    endpoint: process.env.NEO_ENDPOINT,
    region: process.env.NEO_REGION,
    bucket: process.env.NEO_BUCKET,
    accessKeyId: process.env.NEO_ACCESS_KEY,
    secretAccessKey: process.env.NEO_SECRET_KEY,
  };
}

let _client = null;
function getClient() {
  if (_client) return _client;
  const cfg = getConfig();
  _client = new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    // NEO Object Storage (S3-compatible) aman dengan path-style.
    forcePathStyle: true,
  });
  return _client;
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'upload')).replace(/[^A-Za-z0-9._-]/g, '_');
  return base || 'upload';
}

function guessContentType(filename, fallback = 'application/octet-stream') {
  const ext = path.extname(String(filename || '')).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.heic':
      return 'image/heic';
    case '.heif':
      return 'image/heif';
    case '.pdf':
      return 'application/pdf';
    default:
      return fallback;
  }
}

const IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

/**
 * Deteksi MIME gambar dari magic bytes (isi file).
 * Return null jika bukan gambar yang didukung.
 */
function detectImageMime(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 3) return null;

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length >= PNG.length && buffer.subarray(0, PNG.length).equals(PNG)) {
    return 'image/png';
  }

  if (buffer.length >= 6) {
    const head = buffer.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }

  if (buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }

  // HEIC/HEIF: offset 4 = "ftyp", brand di offset 8.
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    const heicBrands = new Set([
      'heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1',
    ]);
    if (heicBrands.has(brand)) {
      return brand === 'mif1' || brand === 'msf1' ? 'image/heif' : 'image/heic';
    }
  }

  return null;
}

/**
 * Tentukan content-type final untuk upload gambar.
 *
 * Toleran terhadap Flutter web yang (sebelum diperbaiki) mengirim
 * `application/octet-stream`: isi file dicek lewat magic bytes, lalu ekstensi,
 * baru fallback ke mimetype dari multipart.
 *
 * @returns {string|null} null jika file bukan gambar yang didukung.
 */
function resolveImageContentType({ mimetype, filename, buffer }) {
  const sniffed = detectImageMime(buffer);
  if (sniffed) return sniffed;

  const mime = String(mimetype || '').toLowerCase();

  // Flutter web mengirim `application/octet-stream` (atau tanpa mimetype).
  // Untuk kasus ini isi file WAJIB terbaca sebagai gambar lewat magic bytes;
  // jangan percaya ekstensi saja.
  if (!mime || mime === 'application/octet-stream') return null;

  if (IMAGE_MIME.has(mime)) return mime === 'image/jpg' ? 'image/jpeg' : mime;

  const fromExt = guessContentType(filename, null);
  if (fromExt && IMAGE_MIME.has(fromExt)) return fromExt;

  return null;
}

function isAllowedImageMime(mimetype) {
  const mime = String(mimetype || '').toLowerCase();
  // application/octet-stream diterima di middleware; validasi isi file
  // dilakukan setelah buffer tersedia (magic bytes).
  return IMAGE_MIME.has(mime) || mime === 'application/octet-stream' || mime === '';
}

function buildPublicUrl(bucket, key) {
  // NEO Object Storage public URL (path-style): <endpoint>/<bucket>/<key>
  const base = (process.env.NEO_PUBLIC_BASE || process.env.NEO_ENDPOINT || '').replace(/\/+$/, '');
  return `${base}/${bucket}/${key}`;
}

/**
 * Upload buffer ke NEO Object Storage.
 * @param {Object} opts
 * @param {Buffer} opts.buffer
 * @param {string} opts.filename - nama file asli (dipakai untuk content-type & sanitasi)
 * @param {string} [opts.key] - object key tujuan; jika kosong akan digenerate otomatis
 * @param {string} [opts.folder] - folder/prefix (diabaikan jika key sudah diisi)
 * @param {string} [opts.contentType]
 * @returns {Promise<{bucket:string,key:string,url:string,size:number,contentType:string}>}
 */
async function uploadBuffer({ buffer, filename, key, folder, contentType }) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error('File kosong atau tidak valid.');
    err.statusCode = 400;
    throw err;
  }

  const cfg = getConfig();
  const client = getClient();

  const safeName = sanitizeFilename(filename || 'upload.jpg');
  const finalKey = key
    ? String(key).replace(/^\/+/, '')
    : `${String(folder || 'uploads').replace(/^\/+|\/+$/g, '')}/${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeName}`;

  const finalContentType = contentType || guessContentType(safeName, 'application/octet-stream');

  const putParams = {
    Bucket: cfg.bucket,
    Key: finalKey,
    Body: buffer,
    ContentType: finalContentType,
  };
  // Opsional: set ACL via env (mis. "public-read") bila bucket butuh ACL eksplisit.
  if (process.env.NEO_OBJECT_ACL) {
    putParams.ACL = process.env.NEO_OBJECT_ACL;
  }

  await client.send(new PutObjectCommand(putParams));

  return {
    bucket: cfg.bucket,
    key: finalKey,
    url: buildPublicUrl(cfg.bucket, finalKey),
    size: buffer.length,
    contentType: finalContentType,
  };
}

/**
 * Ambil object dari NEO untuk di-stream ke client (lihat endpoint proxy).
 * Dipakai karena URL publik NEO bisa 403 bila bucket private.
 * @param {string} key - object key di bucket
 * @returns {Promise<import('@aws-sdk/client-s3').GetObjectCommandOutput>}
 */
async function getObjectStream(key) {
  if (!key) {
    const err = new Error('Object key tidak valid.');
    err.statusCode = 400;
    throw err;
  }
  const cfg = getConfig();
  return getClient().send(new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: String(key).replace(/^\/+/, ''),
  }));
}

module.exports = {
  uploadBuffer,
  buildPublicUrl,
  guessContentType,
  sanitizeFilename,
  detectImageMime,
  resolveImageContentType,
  isAllowedImageMime,
  getObjectStream,
};
