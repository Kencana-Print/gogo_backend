// services/permintaan.service.js

const pool = require("../config/db.config");

const LOCK_NAME = "gogo_permintaan_driver_nomor";

// Form hanya butuh waktu server. Nomor TIDAK dibuat di sini lagi.
async function getFormData() {
  const [rows] = await pool.execute(
    `SELECT NOW() AS server_time,
            DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS server_local`,
  );
  return {
    serverTime: rows[0].server_time,
    serverLocal: rows[0].server_local,
  };
}

// Dipanggil hanya dari dalam submitPermintaan (saat lock sudah dipegang).
async function generateNomor(conn) {
  // Prefix bulan diambil dari MySQL, bukan toISOString() (UTC),
  // supaya tidak salah bulan pada tanggal 1 dini hari.
  const [[{ ym }]] = await conn.query(
    "SELECT DATE_FORMAT(NOW(), '%Y%m') AS ym",
  );
  const prefix = `MND.${ym}.`;

  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(CAST(RIGHT(pd_nomor, 4) AS UNSIGNED)), 0) AS max_kode
     FROM tpermintaandriver
     WHERE pd_nomor LIKE ?`,
    [`${prefix}%`],
  );

  const next = Number(rows[0].max_kode) + 1;
  return prefix + String(next).padStart(4, "0");
}

async function getSelectableJobs(searchTerm) {
  const query = `%${searchTerm}%`;

  const sql = `
        SELECT
    pd_nomor,
    pd_userpeminta AS peminta,
    pd_pengambilan AS pengambilan,
    pd_pic AS pic,
    pd_customer AS customer,
    pd_uraian AS uraian,
    pd_tipejadwal AS tipeJadwal,
    DATE_FORMAT(pd_tglkerja, '%d-%m-%Y') AS tglKerja,
    pd_jamkerja AS jamKerja,
    IF(pd_isclosed = 0, 'Belum', 'Selesai') AS status,
    pd_driver AS driver
FROM tpermintaandriver
WHERE
    pd_isclosed = 0
    AND pd_tglkerja <= CURDATE()
    AND (
        pd_nomor LIKE ? OR
        pd_userpeminta LIKE ? OR
        pd_pengambilan LIKE ? OR
        pd_customer LIKE ? OR
        pd_pic LIKE ? OR
        pd_uraian LIKE ? OR
        pd_tipejadwal LIKE ?
    )
ORDER BY pd_tglkerja DESC;
    `;

  // Kirim parameter query untuk setiap placeholder '?'
  const [rows] = await pool.execute(sql, [
    query,
    query,
    query,
    query,
    query,
    query,
    query,
  ]);
  return rows;
}

// Tanggal kerja boleh hari H s/d H+MAX_HARI_TGLKERJA (berdasarkan tanggal DB)
const MAX_HARI_TGLKERJA = 7;

// Aturan sama dengan _updateTipeJadwal di app Flutter.
// selisih = hari antara tanggal kerja dan hari ini; jam = 'HH:mm:ss' server.
function hitungTipeJadwal(selisih, jam) {
  if (selisih > 0) return "Terjadwal";
  const [h, m] = jam.split(":").map(Number);
  if (h > 13 || (h === 13 && m >= 30)) return "Keterlaluan";
  if (h >= 10) return "Tidak Terjadwal";
  return "Terjadwal";
}

async function submitPermintaan(data) {
  const conn = await pool.getConnection();
  let locked = false;

  try {
    // Semua acuan waktu diambil dari server (MySQL), bukan dari device,
    // dalam satu query supaya tanggal dan jamnya konsisten.
    const [[waktu]] = await conn.query(
      `SELECT DATEDIFF(?, CURDATE()) AS selisih,
              DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS tgl,
              DATE_FORMAT(NOW(), '%H:%i:%s') AS jam`,
      [data.pd_tglkerja],
    );
    const selisih = waktu.selisih;
    if (selisih === null || selisih < 0 || selisih > MAX_HARI_TGLKERJA) {
      const err = new Error(
        `Tanggal kerja hanya boleh hari ini s/d ${MAX_HARI_TGLKERJA} hari ke depan.`,
      );
      err.statusCode = 400;
      throw err;
    }

    // Nilai dari client untuk kolom-kolom ini diabaikan
    const pdTanggal = waktu.tgl;
    const pdJamMinta = waktu.jam;
    const pdTipeJadwal = hitungTipeJadwal(selisih, pdJamMinta);

    // Hanya satu proses yang boleh membuat nomor pada satu waktu.
    // Lock dipegang sampai COMMIT selesai, jadi proses berikutnya
    // selalu melihat nomor terakhir yang sudah tersimpan.
    const [lockRows] = await conn.query("SELECT GET_LOCK(?, 10) AS got", [
      LOCK_NAME,
    ]);
    if (Number(lockRows[0].got) !== 1) {
      const err = new Error("Server sedang sibuk, silakan coba lagi.");
      err.statusCode = 503;
      throw err;
    }
    locked = true;

    await conn.beginTransaction();

    const nomor = await generateNomor(conn);

    await conn.execute(
      `INSERT INTO tpermintaandriver
        (pd_nomor, pd_tanggal, pd_tipejadwal, pd_pengambilan, pd_customer, pd_pic,
         pd_uraian, pd_jamkerja, pd_status, pd_jamminta, pd_userpeminta, pd_tglkerja)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        nomor,
        pdTanggal,
        pdTipeJadwal,
        data.pd_pengambilan,
        data.pd_customer,
        data.pd_pic,
        data.pd_uraian,
        data.pd_jamkerja,
        data.pd_status,
        pdJamMinta,
        data.pd_userpeminta,
        data.pd_tglkerja,
      ],
    );

    // Detail: baris yang SPK dan keterangannya sama-sama kosong dilewati
    const items = Array.isArray(data.items) ? data.items : [];
    let nourut = 1;
    for (const item of items) {
      const spk = String(item.spk || "").trim();
      const ket = String(item.keterangan || "").trim();
      const penerima = String(item.penerima || "").trim();
      if (!spk && !ket) continue;

      await conn.execute(
        `INSERT INTO tpermintaandriver_dtl
          (pdd_nomor, pdd_nourut, pdd_spk, pdd_ket, pdd_penerima)
         VALUES (?, ?, ?, ?, ?)`,
        [nomor, nourut++, spk, ket, penerima],
      );
    }

    await conn.commit();
    return { nomor };
  } catch (error) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw error;
  } finally {
    if (locked) {
      try {
        await conn.query("SELECT RELEASE_LOCK(?)", [LOCK_NAME]);
      } catch (_) {}
    }
    conn.release();
  }
}

// Pencarian SPK / Memo SPK / SO (sama dengan versi web)
async function searchSpk(keyword) {
  const term = `%${keyword}%`;
  const sql = `
    SELECT * FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, 'SPK' AS Tipe
      FROM kencanaprint.tspk
      WHERE (spk_nomor LIKE ? OR spk_nama LIKE ?)
      UNION ALL
      SELECT mspk_nomor AS Nomor, mspk_nama AS Nama, 'MEMO' AS Tipe
      FROM kencanaprint.tmemospk
      WHERE (mspk_nomor LIKE ? OR mspk_nama LIKE ?)
      UNION ALL
      SELECT so_nomor AS Nomor, so_nama AS Nama, 'SO' AS Tipe
      FROM kencanaprint.tsalesorder
      WHERE (so_nomor LIKE ? OR so_nama LIKE ?)
    ) x
    ORDER BY (Nomor = ?) DESC, (Nomor LIKE ?) DESC, Nomor DESC
    LIMIT 50
  `;
  const [rows] = await pool.query(sql, [
    term,
    term,
    term,
    term,
    term,
    term,
    keyword,
    `${keyword}%`,
  ]);
  return rows;
}

module.exports = {
  getFormData,
  getSelectableJobs,
  submitPermintaan,
  searchSpk,
};
