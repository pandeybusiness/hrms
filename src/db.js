'use strict';
const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 8,
  dateStrings: true, // DATE/DATETIME come back as strings: no timezone surprises
  decimalNumbers: true,
  charset: 'utf8mb4',
  timezone: 'local',
});

async function q(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}
async function row(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0] || null;
}
async function val(sql, params = []) {
  const r = await row(sql, params);
  return r ? Object.values(r)[0] : null;
}
/** Column names always come from code, never from user input. */
async function insert(table, data) {
  const cols = Object.keys(data);
  const res = await q(
    `INSERT INTO \`${table}\` (${cols.map((c) => '`' + c + '`').join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    cols.map((c) => data[c])
  );
  return res.insertId;
}
async function update(table, data, id, pk = 'id') {
  const cols = Object.keys(data);
  if (!cols.length) return;
  await q(`UPDATE \`${table}\` SET ${cols.map((c) => '`' + c + '` = ?').join(', ')} WHERE \`${pk}\` = ?`, [
    ...cols.map((c) => data[c]),
    id,
  ]);
}
/** Run fn(conn) inside a transaction. conn has .q/.row helpers. */
async function tx(fn) {
  const conn = await pool.getConnection();
  const c = {
    q: async (sql, p = []) => (await conn.query(sql, p))[0],
    row: async (sql, p = []) => ((await conn.query(sql, p))[0][0] || null),
  };
  try {
    await conn.beginTransaction();
    const out = await fn(c);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = { pool, q, row, val, insert, update, tx };
