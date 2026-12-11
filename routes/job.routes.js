// routes/job.routes.js

const express = require('express');
const router = express.Router();
const jobController = require('../controllers/job.controller');
const uploadJobPhoto = require('../middleware/uploadJobPhoto');

// Bungkus multer supaya error (file kebesaran / bukan gambar) dijawab JSON,
// bukan halaman error HTML bawaan Express.
function fotoUpload(req, res, next) {
  uploadJobPhoto.single('foto')(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.code === 'LIMIT_FILE_SIZE'
          ? 'Ukuran foto terlalu besar (maks. 10 MB).'
          : (err.message || 'Gagal mengunggah foto.'),
      });
    }
    next();
  });
}

router.get('/', jobController.getAllActiveJobs);
router.get('/batal', jobController.getAllBatalJobs);
router.get('/checkout-list', jobController.getCheckoutList);
router.get('/:nomor_job/detail', jobController.getJobDetail);
router.put('/:nomor_job/note-driver', jobController.updateNoteDriver);
router.post('/:nomor_job/photo', fotoUpload, jobController.uploadNoteDriverPhoto);

module.exports = router;
