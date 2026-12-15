// services/kegiatan.service.js

const pool = require("../config/db.config");
const { detectImageMime } = require("./s3.service");

async function checkOpenJob(userKode) {
  const sql =
    "SELECT id FROM tkegiatan WHERE kar_kode = ? AND jamakhir IS NULL LIMIT 1";
  const [rows] = await pool.execute(sql, [userKode]);
  return rows.length > 0 ? rows[0] : null;
}

async function getCheckoutFormData(userKode, nomorMinta) {
  const sql =
    "SELECT noplat, tujuan, isplan, nomor_minta FROM tkegiatan WHERE kar_kode = ? AND nomor_minta = ? AND jamakhir IS NULL";
  const [rows] = await pool.execute(sql, [userKode, nomorMinta]);
  return rows.length > 0 ? rows[0] : null;
}

async function getKegiatanDetail(kegiatanId) {
  const connection = await pool.getConnection();
  try {
    const mainSql = `
            SELECT 
                a.id,
                a.nomor_minta,
                a.noplat,
                a.tujuan,
                IF(a.isplan = 0, 'Terjadwal', 'Tidak Terjadwal') AS status,
                a.keterangan,
                b.kar_nama AS namaDriver,
                c.pd_nomor,
                c.pd_tanggal,
                c.pd_customer
            FROM tkegiatan a
            LEFT JOIN tkaryawan b ON a.kar_kode = b.kar_kode
            LEFT JOIN tpermintaandriver c ON a.nomor_minta = c.pd_nomor
            WHERE a.id = ?
        `;
    const [mainRows] = await connection.execute(mainSql, [kegiatanId]);
    if (mainRows.length === 0) return null;

    const mainData = mainRows[0];

    const subSql = `
            SELECT id, customer, jam, latitude, longitude, foto
            FROM tkegiatan_dtl
            WHERE header_id = ?
        `;
    const [subRows] = await connection.execute(subSql, [kegiatanId]);

    // Kolom foto berisi nama file (aplikasi ini) atau gambar biner (data lama).
    // Gambar biner ditampilkan lewat GET /api/uploads/db/:id.
    const subDetails = subRows.map((row) => {
      let foto = null;
      if (row.foto && row.foto.length > 0) {
        foto = detectImageMime(row.foto) ? `db/${row.id}` : row.foto.toString();
      }
      return { ...row, foto };
    });

    return { main_data: mainData, sub_details: subDetails };
  } finally {
    connection.release();
  }
}

// Foto lama yang tersimpan biner di tkegiatan_dtl. Return null kalau tidak ada.
async function getDetailFotoBiner(detailId) {
  const [rows] = await pool.execute(
    "SELECT foto FROM tkegiatan_dtl WHERE id = ?",
    [detailId],
  );
  const foto = rows[0]?.foto;
  const contentType = foto ? detectImageMime(foto) : null;
  return contentType ? { foto, contentType } : null;
}

async function getKegiatanInfo(kegiatanId) {
  const sql = `
        SELECT 
            t.noplat, 
            t.tujuan, 
            t.isplan, 
            p.pd_customer 
        FROM tkegiatan t
        LEFT JOIN tpermintaandriver p ON t.nomor_minta = p.pd_nomor
        WHERE t.id = ? AND t.jamakhir IS NULL
    `;

  const [rows] = await pool.execute(sql, [kegiatanId]);
  return rows.length > 0 ? rows[0] : null;
}

// Status pekerjaan di tpermintaandriver.pd_isclosed
const STATUS = { BELUM: 0, SELESAI: 1, CEK_IN: 2, BATAL: 4 };
const LABEL_STATUS = {
  [STATUS.BELUM]: "belum dikerjakan",
  [STATUS.SELESAI]: "sudah di-cek out (selesai)",
  [STATUS.CEK_IN]: "sudah di-cek in",
  [STATUS.BATAL]: "sudah dibatalkan",
};

function errorStatus(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

// Pindah status pd_isclosed dari `dari` ke `ke` secara atomik. Kalau statusnya
// bukan `dari` (misal sudah diproses orang lain), lempar error 404/409.
async function ubahStatus(conn, nomor, dari, ke, aksi, extraSet = "", extraParams = []) {
  const [res] = await conn.execute(
    `UPDATE tpermintaandriver SET pd_isclosed = ?${extraSet}
     WHERE pd_nomor = ? AND pd_isclosed = ?`,
    [ke, ...extraParams, nomor, dari],
  );
  if (res.affectedRows === 1) return;

  const [rows] = await conn.execute(
    "SELECT pd_isclosed FROM tpermintaandriver WHERE pd_nomor = ?",
    [nomor],
  );
  if (rows.length === 0) {
    throw errorStatus(`No. permintaan ${nomor} tidak ditemukan.`, 404);
  }
  const label = LABEL_STATUS[rows[0].pd_isclosed] ?? `berstatus ${rows[0].pd_isclosed}`;
  throw errorStatus(`Tidak bisa ${aksi}: permintaan ${nomor} ${label}.`, 409);
}

async function submitCheckin(checkinData) {
  const nomor = String(checkinData.nomor_minta || "").trim();
  if (!nomor) throw errorStatus("No. permintaan tidak boleh kosong.", 400);

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // Nama driver dari kar_kode (dulu diisi trigger tkegiatan_before_insert,
    // yang sekarang dinonaktifkan). pd_driver dipakai daftar cek out,
    // history job dan notifikasi, jadi wajib terisi.
    const [kar] = await conn.execute(
      "SELECT kar_nama FROM tkaryawan WHERE kar_kode = ?",
      [checkinData.kar_kode ?? null],
    );
    if (kar.length === 0) {
      throw errorStatus("Driver tidak ditemukan.", 400);
    }

    // Hanya permintaan berstatus Belum (0) yang boleh di-cek in -> 2
    await ubahStatus(
      conn,
      nomor,
      STATUS.BELUM,
      STATUS.CEK_IN,
      "cek in",
      ", pd_driver = ?",
      [kar[0].kar_nama],
    );

    const [result] = await conn.execute(
      `INSERT INTO tkegiatan (tanggal, kar_kode, noplat, tujuan, isplan, nomor_minta, jamawal)
       VALUES (NOW(), ?, ?, ?, ?, ?, NOW())`,
      [
        checkinData.kar_kode,
        checkinData.noplat,
        checkinData.tujuan,
        checkinData.isplan,
        nomor,
      ],
    );

    await conn.commit();
    return result;
  } catch (error) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw error;
  } finally {
    conn.release();
  }
}

async function submitCheckout(checkoutData) {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    let sql1 = `
            UPDATE tkegiatan 
            SET tanggal2 = NOW(), jamakhir = NOW(), keterangan = ?, standby = ?
        `;
    const params1 = [checkoutData.keterangan, checkoutData.standby];
    if (checkoutData.fotoPath) {
      sql1 += ", foto = ?";
      params1.push(checkoutData.fotoPath);
    }
    sql1 += " WHERE kar_kode = ? AND nomor_minta = ? AND jamakhir IS NULL";
    params1.push(checkoutData.kar_kode, checkoutData.nomor_minta);
    await connection.execute(sql1, params1);

    // Hanya permintaan berstatus Cek In (2) yang boleh di-cek out -> 1
    await ubahStatus(
      connection,
      checkoutData.nomor_minta,
      STATUS.CEK_IN,
      STATUS.SELESAI,
      "cek out",
      ", pd_penerima = ?",
      [checkoutData.penerima ?? null],
    );

    await connection.commit();
    return { success: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function submitKegiatanDetail(detailData) {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const latitude = detailData.latitude === "" ? null : detailData.latitude;
    const longitude = detailData.longitude === "" ? null : detailData.longitude;

    if (detailData.id) {
      // === UPDATE jika ada id
      const sql = `
                UPDATE tkegiatan_dtl 
                SET customer = ?, latitude = ?, longitude = ?, foto = ?, jam = NOW()
                WHERE id = ?
            `;
      const params = [
        detailData.customer,
        latitude,
        longitude,
        detailData.foto_path,
        detailData.id,
      ];
      await connection.execute(sql, params);
    } else {
      // === INSERT baru
      const [idRows] = await connection.execute(
        "SELECT IFNULL(MAX(id), 0) + 1 as new_id FROM tkegiatan_dtl"
      );
      const newId = idRows[0].new_id;

      const sql = `
                INSERT INTO tkegiatan_dtl (id, header_id, customer, latitude, longitude, jam, foto) 
                VALUES (?, ?, ?, ?, ?, NOW(), ?)
            `;
      const params = [
        newId,
        detailData.header_id,
        detailData.customer,
        latitude,
        longitude,
        detailData.foto_path,
      ];
      await connection.execute(sql, params);
    }

    await connection.commit();
    return { success: true };
  } catch (error) {
    await connection.rollback();
    console.error("Service/Database Error:", error);
    throw error;
  } finally {
    connection.release();
  }
}

async function getDetailsByKegiatanId(kegiatanId) {
  const sql = `
        SELECT 
            id,
            customer,
            foto,
            latitude,
            longitude
        FROM 
            tkegiatan_dtl 
        WHERE 
            kegiatan_id = ?
    `;

  const [rows] = await pool.execute(sql, [kegiatanId]);
  return rows;
}

module.exports = {
  checkOpenJob,
  getCheckoutFormData,
  getKegiatanDetail,
  getDetailFotoBiner,
  getKegiatanInfo,
  submitCheckin,
  submitCheckout,
  submitKegiatanDetail,
  getDetailsByKegiatanId,
};
