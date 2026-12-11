// routes/upload.routes.js
//
// Endpoint upload generik (backend-mediated) ke NEO Object Storage (S3 API).
// Flutter mengirim multipart/form-data -> backend -> NEO.

const express = require('express');
const router = express.Router();
const upload = require('../middleware/uploadImage');
const {
  uploadBuffer,
  resolveImageContentType,
  getObjectStream,
} = require('../services/s3.service');

function singleImage(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.code === 'LIMIT_FILE_SIZE'
          ? 'Ukuran gambar melebihi batas maksimal 10 MB.'
          : (err.message || 'Gagal mengunggah gambar.'),
      });
    }
    next();
  });
}

// POST /api/upload/image
// multipart/form-data:
// - file     (wajib) : gambar
// - folder   (opsional): prefix folder di bucket, default "images"
// - filename (opsional): nama file yang diinginkan
router.post('/image', singleImage, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "File gambar tidak ditemukan. Kirim dengan field name 'file'.",
      });
    }

    const folder = String(req.body?.folder || 'images').trim() || 'images';
    const filename = String(req.body?.filename || req.file.originalname || 'upload.jpg');

    // Toleran terhadap multipart tanpa content-type gambar (Flutter web):
    // tentukan dari magic bytes / ekstensi.
    const contentType = resolveImageContentType({
      mimetype: req.file.mimetype,
      filename,
      buffer: req.file.buffer,
    });
    if (!contentType) {
      return res.status(400).json({
        success: false,
        message: 'File harus berupa gambar (JPG/PNG/WEBP/GIF).',
      });
    }

    const result = await uploadBuffer({
      buffer: req.file.buffer,
      filename,
      folder,
      contentType,
    });

    return res.status(201).json({
      success: true,
      message: 'Gambar berhasil diunggah.',
      data: {
        url: result.url,
        key: result.key,
        bucket: result.bucket,
        size: result.size,
        contentType: result.contentType,
      },
    });
  } catch (err) {
    console.error('Upload image error:', err);
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: status === 500 ? (err.message || 'Gagal mengunggah gambar.') : err.message,
    });
  }
});

// GET /api/upload/file?url=<url NEO>
//
// Proxy baca object dari NEO lewat S3 (GetObject). Dipakai frontend untuk
// menampilkan foto: URL publik NEO bisa 403 bila bucket private, dan
// Flutter web (CanvasKit) butuh CORS yang tidak selalu tersedia di bucket.
router.get('/file', async (req, res) => {
  const key = extractObjectKey(req.query.url);
  if (!key) {
    return res.status(400).json({
      success: false,
      message: 'Parameter url tidak valid atau bukan berasal dari NEO Object Storage.',
    });
  }

  try {
    const obj = await getObjectStream(key);
    if (obj.ContentType) res.setHeader('Content-Type', obj.ContentType);
    if (obj.ContentLength != null) {
      res.setHeader('Content-Length', String(obj.ContentLength));
    }
    res.setHeader('Cache-Control', 'private, max-age=300');

    if (obj.Body && typeof obj.Body.pipe === 'function') {
      return obj.Body.pipe(res);
    }
    const bytes = await obj.Body.transformToByteArray();
    return res.end(Buffer.from(bytes));
  } catch (err) {
    console.error('Proxy file error:', err);
    const status =
      err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404
        ? 404
        : err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: status === 404 ? 'File tidak ditemukan.' : 'Gagal mengambil file.',
    });
  }
});

/**
 * Ambil object key dari URL NEO (path-style /<bucket>/<key> atau
 * virtual-host <bucket>.<endpoint>/<key>). Menolak host lain (anti-SSRF).
 */
function extractObjectKey(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return null;

  let parsed;
  let publicBase;
  try {
    parsed = new URL(raw);
    publicBase = new URL(process.env.NEO_PUBLIC_BASE || process.env.NEO_ENDPOINT || '');
  } catch (_) {
    return null;
  }

  const bucket = String(process.env.NEO_BUCKET || '');
  if (!bucket) return null;
  if (parsed.host !== publicBase.host) return null;

  let pathname = parsed.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch (_) {
    // pakai pathname apa adanya
  }

  const path = pathname.replace(/^\/+/, '');
  if (!path) return null;

  // Path-style: https://nos.jkt-1.neo.id/<bucket>/<key>
  const prefix = `${bucket}/`;
  if (path.startsWith(prefix)) return path.slice(prefix.length);

  // Virtual-host style: https://<bucket>.<endpoint>/<key>
  if (parsed.host.startsWith(`${bucket}.`)) return path;

  return null;
}

module.exports = router;
