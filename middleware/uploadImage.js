// middleware/uploadImage.js
//
// Multer memory-storage bersama untuk upload gambar (backend-mediated ke NEO).
// File tidak disimpan ke disk; buffer diteruskan ke services/s3.service.js.
//
// Catatan: validasi di sini hanya berbasis mimetype multipart. Flutter web
// bisa mengirim `application/octet-stream`, jadi mimetype tersebut diloloskan
// dan validasi sebenarnya dilakukan pada isi file (magic bytes) di controller
// lewat `resolveImageContentType`.

const multer = require('multer');
const { isAllowedImageMime } = require('../services/s3.service');

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // maks. 10 MB
  fileFilter: function (req, file, cb) {
    if (!isAllowedImageMime(file.mimetype)) {
      return cb(new Error('File harus berupa gambar (JPG/PNG/WEBP).'));
    }
    cb(null, true);
  },
});

module.exports = uploadImage;
