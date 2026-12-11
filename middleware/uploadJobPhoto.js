// middleware/uploadJobPhoto.js
//
// Upload foto keterangan driver (Update Status).
// Backend-mediated: file diterima sebagai multipart/form-data lalu
// diteruskan ke NEO Object Storage (S3 API) oleh controller/service.
// Di sini kita hanya validasi & menahan file di memory (buffer).
//
// Implementasi disatukan dengan middleware/uploadImage.js agar aturan
// validasi (termasuk toleransi application/octet-stream dari Flutter web)
// konsisten di semua endpoint.

module.exports = require('./uploadImage');
