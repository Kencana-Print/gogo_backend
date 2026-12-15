// middleware/uploadJobPhoto.js
//
// Upload foto keterangan driver (Update Status).
// File diterima sebagai multipart/form-data lalu disimpan ke disk server
// oleh controller (services/photo.service.js).
// Di sini kita hanya validasi & menahan file di memory (buffer).
//
// Implementasi disatukan dengan middleware/uploadImage.js agar aturan
// validasi (termasuk toleransi application/octet-stream dari Flutter web)
// konsisten di semua endpoint.

module.exports = require('./uploadImage');
