'use strict';
const db = require('./db');

let cache = null;

async function load() {
  const rows = await db.q('SELECT k, v FROM settings');
  cache = {};
  for (const r of rows) cache[r.k] = r.v;
  return cache;
}
async function all() {
  return cache || load();
}
async function get(k, def = '') {
  const s = await all();
  return s[k] !== undefined && s[k] !== null ? s[k] : def;
}
async function num(k, def = 0) {
  const v = parseFloat(await get(k, def));
  return isNaN(v) ? def : v;
}
async function set(k, v) {
  await db.q('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [k, String(v ?? '')]);
  if (cache) cache[k] = String(v ?? '');
}
function reset() {
  cache = null;
}

module.exports = { all, get, num, set, load, reset };
