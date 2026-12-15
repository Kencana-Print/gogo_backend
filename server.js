// server.js

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');

// Import rute-rute
const karyawanRouter = require('./routes/karyawan.routes');
const versionRouter = require('./routes/version.routes');
const kegiatanRouter = require('./routes/kegiatan.routes');
const jobRouter = require('./routes/job.routes');
const kendaraanRouter = require('./routes/kendaraan.routes');
const monitoringRouter = require('./routes/monitoring.routes');
const perawatanRouter = require('./routes/perawatan.routes');
const permintaanRouter = require('./routes/permintaan.routes');
const authRouter = require('./routes/auth.routes');
const notificationsRouter = require('./routes/notifications.routes');
const visitRouter = require('./routes/visit.routes');
const uploadRouter = require('./routes/upload.routes');
const { PHOTO_DIR } = require('./services/photo.service');
const { getDetailFotoBiner } = require('./services/kegiatan.service');

const app = express();
const port = process.env.PORT || 4000;

const corsOptions = {
  origin: '*',
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
  preflightContinue: false,
  optionsSuccessStatus: 204,
};

app.options('*', cors(corsOptions));
app.use(cors(corsOptions));

// Middleware untuk parsing JSON / form-urlencoded
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Foto lama yang tersimpan biner di database (detail kegiatan)
app.get('/api/uploads/db/:id', async (req, res) => {
  try {
    const data = await getDetailFotoBiner(req.params.id);
    if (!data) return res.sendStatus(404);
    res.type(data.contentType).send(data.foto);
  } catch (error) {
    console.error('Foto database error:', error);
    res.sendStatus(500);
  }
});
// Semua foto upload (/mnt/gogo)
app.use('/api/uploads', express.static(PHOTO_DIR, {
  setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
}));
// Folder lama di dalam backend (file yang di-upload sebelum pindah)
app.use('/api/uploads', express.static(path.join(__dirname, 'uploads')));

app.use('/api/karyawan', karyawanRouter);
app.use('/api/app-version', versionRouter);
app.use('/api/kegiatan', kegiatanRouter);
app.use('/api/jobs', jobRouter);
app.use('/api/kendaraan', kendaraanRouter);
app.use('/api/monitoring', monitoringRouter);
app.use('/api/perawatan', perawatanRouter);
app.use('/api/permintaan', permintaanRouter);
app.use('/api/auth', authRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/visit', visitRouter);
// Backend-mediated upload ke NEO Object Storage (S3 API)
app.use('/api/upload', uploadRouter);

// Error handler fallback (termasuk error multer yang tidak tertangkap di route)
app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, message: 'Ukuran file melebihi batas maksimal.' });
  }
  return res.status(400).json({ success: false, message: err.message || 'Terjadi kesalahan pada server.' });
});

app.listen(port, () => {
  console.log(`Server berjalan di http://localhost:${port}`);
});
