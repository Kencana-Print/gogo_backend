// controllers/job.controller.js

const jobService = require('../services/job.service');
const { uploadBuffer, resolveImageContentType } = require('../services/s3.service');

async function getAllBatalJobs(req, res) {
    try {
        const jobList = await jobService.getBatalJobs();
        res.json({ success: true, data: jobList });
    } catch (error) {
        console.error("Controller Error:", error);
        res.status(500).json({ success: false, message: 'Gagal mengambil data job batal' });
    }
}

async function getCheckoutList(req, res) {
    const driverName = req.query.driver_name;

    if (!driverName) {
        return res.status(400).json({ success: false, message: 'Nama driver tidak boleh kosong.' });
    }

    try {
        const jobList = await jobService.getCheckoutList(driverName);
        res.json({ success: true, data: jobList });
    } catch (error) {
        console.error("Controller Error:", error);
        res.status(500).json({ success: false, message: 'Gagal mengambil daftar check out' });
    }
}

// 'YYYY-MM-DD' dan tanggalnya benar-benar ada (menolak 2026-02-30 dsb.)
function isTanggalValid(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

async function getAllActiveJobs(req, res) {
    // ?status=belum|proses|close|batal (tanpa parameter = perilaku APK lama)
    const statusKey = String(req.query.status || '').trim().toLowerCase();
    if (statusKey && !jobService.FILTER_STATUS[statusKey]) {
        return res.status(400).json({
            success: false,
            message: 'Status tidak valid. Pilih: belum, proses, close, batal.'
        });
    }

    // ?dari=YYYY-MM-DD (opsional): hanya pd_tglkerja >= tanggal ini
    const dari = String(req.query.dari || '').trim();
    if (dari && !isTanggalValid(dari)) {
        return res.status(400).json({
            success: false,
            message: 'Tanggal filter tidak valid (format YYYY-MM-DD).'
        });
    }

    try {
        const { rows, terpotong } = await jobService.getActiveJobs(statusKey, dari || null);
        res.json({
            success: true,
            data: rows,
            terpotong,
            batas: terpotong ? jobService.MAX_BARIS_RIWAYAT : null
        });
    } catch (error) {
        console.error("Controller Error:", error);
        res.status(500).json({ success: false, message: 'Gagal mengambil data daftar job' });
    }
}

async function getJobDetail(req, res) {
    const nomorJob = req.params.nomor_job;

    if (!nomorJob) {
        return res.status(400).json({ success: false, message: 'Nomor job tidak boleh kosong.' });
    }

    try {
        const detailList = await jobService.getJobDetail(nomorJob);
        res.json({ success: true, data: detailList });
    } catch (error) {
        console.error("Controller Error:", error);
        res.status(500).json({ success: false, message: 'Gagal mengambil detail pekerjaan' });
    }
}

// PUT /api/jobs/:nomor_job/note-driver  body: { kar_kode, note }
async function updateNoteDriver(req, res) {
    const nomor = String(req.params.nomor_job || '').trim();
    const karKode = String(req.body?.kar_kode || '').trim();
    const note = String(req.body?.note ?? '').trim();

    if (!nomor || !karKode) {
        return res.status(400).json({ success: false, message: 'Parameter tidak lengkap.' });
    }

    try {
        await jobService.updateNoteDriver(nomor, karKode, note);
        res.json({ success: true, message: 'Keterangan status berhasil disimpan.', note });
    } catch (error) {
        console.error("Controller Error:", error);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: status === 500 ? 'Gagal menyimpan keterangan status' : error.message
        });
    }
}

// POST /api/jobs/:nomor_job/photo  multipart: kar_kode, foto
// Backend-mediated upload: file diteruskan ke NEO Object Storage (S3 API).
async function uploadNoteDriverPhoto(req, res) {
    const nomor = String(req.params.nomor_job || '').trim();
    const karKode = String(req.body?.kar_kode || '').trim();

    if (!nomor || !karKode || !req.file) {
        return res.status(400).json({
            success: false,
            message: 'Parameter tidak lengkap. Kirim kar_kode dan file foto.'
        });
    }

    try {
        // Toleran terhadap multipart tanpa content-type gambar (Flutter web):
        // tentukan dari magic bytes / ekstensi.
        const contentType = resolveImageContentType({
            mimetype: req.file.mimetype,
            filename: req.file.originalname,
            buffer: req.file.buffer,
        });
        if (!contentType) {
            return res.status(400).json({
                success: false,
                message: 'File harus berupa gambar (JPG/PNG/WEBP).'
            });
        }

        // Validasi hak akses & status job SEBELUM upload ke object storage.
        await jobService.assertCanUploadJobPhoto(nomor, karKode);

        // Nama file/object key = nomor permintaan + .jpg (sesuai permintaan).
        const safeNomor = nomor.replace(/[^A-Za-z0-9._-]/g, '_');
        const key = `${safeNomor}.jpg`;

        const uploaded = await uploadBuffer({
            buffer: req.file.buffer,
            filename: `${safeNomor}.jpg`,
            key,
            contentType,
        });

        // Simpan URL publik (supaya frontend bisa tampilkan langsung).
        const row = await jobService.addJobPhoto(nomor, karKode, uploaded.url);

        res.json({
            success: true,
            message: 'Foto keterangan status berhasil disimpan.',
            data: {
                ...row,
                url: uploaded.url,
                key: uploaded.key,
            }
        });
    } catch (error) {
        console.error("Controller Error:", error);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: status === 500 ? 'Gagal menyimpan foto keterangan status' : error.message
        });
    }
}

module.exports = {
    updateNoteDriver,
    uploadNoteDriverPhoto,
    getAllBatalJobs,
    getCheckoutList,
    getAllActiveJobs,
    getJobDetail
};
