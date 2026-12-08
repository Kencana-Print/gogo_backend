// services/job.service.js

const pool = require("../config/db.config");

async function getBatalJobs() {
  const sql = `
        SELECT
            pd_nomor,
            pd_customer,
            pd_tipejadwal,
            pd_uraian,
            TIME_FORMAT(pd_jamkerja, '%H:%i') as pd_jamkerja,
            pd_userpeminta,
            'Batal' as status,
            pd_driver,
            DATE_FORMAT(pd_tglkerja, '%d-%m-%Y') as pd_tglKerja
        FROM tpermintaandriver 
        WHERE pd_isclosed = 4
        ORDER BY pd_tanggal DESC
    `;

  const [rows] = await pool.execute(sql);
  return rows;
}

async function getCheckoutList(driverName) {
  const sql = `
        SELECT 
            pd_nomor,
            pd_tipejadwal,
            CONCAT(pd_customer, ' => ', pd_uraian) as uraian,
            pd_jamkerja,
            pd_userpeminta,
            DATE_FORMAT(pd_tglkerja, '%Y-%m-%d') as pd_tglKerja
        FROM tpermintaandriver 
        WHERE pd_isclosed = 2 -- hanya yang sudah Cek In
        AND pd_tglkerja <= CURDATE()
        AND pd_driver = ?
        ORDER BY pd_tanggal
    `;

  const [rows] = await pool.execute(sql, [driverName]);
  return rows;
}

// Filter status Daftar Job -> nilai pd_isclosed
const FILTER_STATUS = {
  belum: { nilai: 0, urut: "ASC" },
  proses: { nilai: 2, urut: "ASC" },
  close: { nilai: 1, urut: "DESC" }, // puluhan ribu baris: terbaru dulu, dibatasi
  batal: { nilai: 4, urut: "DESC" },
};
const MAX_BARIS_RIWAYAT = 300; // batas untuk Close/Batal

/**
 * statusKey: 'belum' | 'proses' | 'close' | 'batal', atau kosong (APK lama:
 * Belum + Proses seperti perilaku sebelumnya).
 * dariTanggal: 'YYYY-MM-DD' (opsional) -> hanya pd_tglkerja >= tanggal ini.
 * Return { rows, terpotong } — terpotong=true kalau data melebihi batas.
 */
async function getActiveJobs(statusKey, dariTanggal) {
  let where;
  let orderBy;
  let limit = null;
  const params = [];

  if (!statusKey) {
    where = "pd_isclosed NOT IN (1, 4)";
    orderBy = "p.pd_tglkerja, p.pd_jamkerja, p.pd_nomor";
  } else {
    const f = FILTER_STATUS[statusKey];
    where = "pd_isclosed = ?";
    params.push(f.nilai);
    // Pakai p.kolom: tanpa prefix, MySQL mengurutkan berdasarkan alias
    // pd_tglKerja (teks dd-mm-yyyy hasil DATE_FORMAT), bukan tanggal asli.
    orderBy = `p.pd_tglkerja ${f.urut}, p.pd_jamkerja ${f.urut}, p.pd_nomor ${f.urut}`;
    if (f.urut === "DESC") limit = MAX_BARIS_RIWAYAT;
  }

  if (dariTanggal) {
    where += " AND p.pd_tglkerja >= ?";
    params.push(dariTanggal);
  }

  // Ambil 1 baris lebih untuk tahu apakah data terpotong
  const sql = `
        SELECT
            pd_nomor,
            pd_customer,
            pd_tipejadwal,
            pd_uraian,
            pd_jamkerja,
            pd_userpeminta,
            CASE pd_isclosed
              WHEN 0 THEN 'Belum'
              WHEN 2 THEN 'Proses'
              WHEN 1 THEN 'Close'
              WHEN 4 THEN 'Batal'
              ELSE 'Proses'
            END as status,
            pd_driver,
            DATE_FORMAT(pd_tglkerja, '%d-%m-%Y') as pd_tglKerja,
            pd_pengambilan,
            pd_pic,
            pd_notedriver
        FROM tpermintaandriver p
        WHERE ${where}
        AND pd_tanggal <= CURDATE()
        ORDER BY ${orderBy}
        ${limit ? `LIMIT ${limit + 1}` : ""}
    `;

  const [rows] = await pool.execute(sql, params);
  const terpotong = limit !== null && rows.length > limit;
  return { rows: terpotong ? rows.slice(0, limit) : rows, terpotong };
}

async function getJobDetail(nomorJob) {
  const sql = `
        SELECT 
            pdd_nomor,
            pdd_nourut,
            pdd_spk,
            pdd_ket,
            pdd_penerima
        FROM tpermintaandriver_dtl
        WHERE pdd_nomor = ?
    `;

  const [rows] = await pool.execute(sql, [nomorJob]);
  return rows;
}

const MAX_NOTE_DRIVER = 100; // = panjang kolom pd_notedriver varchar(100)

function errorStatus(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * Simpan keterangan status (pd_notedriver) untuk job yang sedang Cek In (2).
 * Hanya karyawan dengan kar_isdriver = 1 yang boleh.
 */
async function updateNoteDriver(nomor, karKode, note) {
  const [kar] = await pool.execute(
    "SELECT kar_isdriver FROM tkaryawan WHERE kar_kode = ?",
    [karKode],
  );
  if (kar.length === 0 || Number(kar[0].kar_isdriver) !== 1) {
    throw errorStatus("Hanya driver yang boleh mengupdate keterangan status.", 403);
  }

  // Hitung per karakter (bukan per unit UTF-16) seperti MySQL varchar
  if ([...note].length > MAX_NOTE_DRIVER) {
    throw errorStatus(`Keterangan maksimal ${MAX_NOTE_DRIVER} karakter.`, 400);
  }

  const [res] = await pool.execute(
    `UPDATE tpermintaandriver SET pd_notedriver = ?
     WHERE pd_nomor = ? AND pd_isclosed = 2`,
    [note, nomor],
  );
  if (res.affectedRows === 1) return;

  // 0 baris: nomor tidak ada, status bukan Cek In, atau isinya sama persis
  const [rows] = await pool.execute(
    "SELECT pd_isclosed FROM tpermintaandriver WHERE pd_nomor = ?",
    [nomor],
  );
  if (rows.length === 0) {
    throw errorStatus(`No. permintaan ${nomor} tidak ditemukan.`, 404);
  }
  if (Number(rows[0].pd_isclosed) !== 2) {
    throw errorStatus(
      `Keterangan hanya bisa diupdate saat job berstatus Cek In. ` +
        `Permintaan ${nomor} statusnya sudah berubah, silakan refresh.`,
      409,
    );
  }
  // Status masih 2 dan isi tidak berubah: anggap berhasil
}

module.exports = {
  FILTER_STATUS,
  MAX_BARIS_RIWAYAT,
  updateNoteDriver,
  getBatalJobs,
  getCheckoutList,
  getActiveJobs,
  getJobDetail,
};
