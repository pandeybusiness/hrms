'use strict';
// Company assets (laptops, phones, SIMs, ID cards…): who has what, since when, and the full history.
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const { ah, flash } = require('../middleware');

const CATS = ['Laptop', 'Desktop', 'Mobile phone', 'SIM card', 'Tablet', 'Headset', 'ID / access card', 'Vehicle', 'Furniture', 'Other'];
const STATUS = { available: 'In stock', assigned: 'Assigned', repair: 'In repair', retired: 'Retired / lost' };

router.get('/assets', ah(async (req, res) => {
  const status = STATUS[req.query.status] ? req.query.status : 'all';
  const cat = CATS.includes(req.query.cat) ? req.query.cat : '';
  const q = U.str(req.query.q, 80);
  const where = [], p = [];
  if (status !== 'all') { where.push('a.status = ?'); p.push(status); }
  if (cat) { where.push('a.category = ?'); p.push(cat); }
  if (q) { where.push('(a.name LIKE ? OR a.asset_code LIKE ? OR a.serial_no LIKE ? OR a.mobile_no LIKE ? OR e.full_name LIKE ?)'); p.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  const assets = await db.q(
    `SELECT a.*, e.full_name, e.emp_code, e.status emp_status FROM assets a LEFT JOIN employees e ON e.id = a.employee_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.category, a.name`, p
  );
  const counts = { all: 0 };
  (await db.q('SELECT status, COUNT(*) n FROM assets GROUP BY status')).forEach((r) => { counts[r.status] = Number(r.n); counts.all += Number(r.n); });
  const employees = await db.q("SELECT id, emp_code, full_name FROM employees WHERE status IN ('active','onboarding') ORDER BY full_name");
  const editId = U.intOrNull(req.query.edit);
  const histId = U.intOrNull(req.query.history);
  const history = histId ? await db.q(
    'SELECT h.*, e.full_name FROM asset_history h LEFT JOIN employees e ON e.id = h.employee_id WHERE h.asset_id = ? ORDER BY h.id DESC', [histId]
  ) : null;
  res.render('assets/list', {
    title: 'Assets', assets, counts, status, cat, q, CATS, STATUS, employees, today: U.ymd(),
    editing: editId ? await db.row('SELECT * FROM assets WHERE id = ?', [editId]) : null, isNew: req.query.new === '1',
    histAsset: histId ? await db.row('SELECT * FROM assets WHERE id = ?', [histId]) : null, history,
  });
}));

const log = (assetId, empId, action, date, note, by) => db.insert('asset_history', { asset_id: assetId, employee_id: empId, action, on_date: date, note: note || null, by_name: by });

router.post('/assets', ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  const name = U.str(b.name, 150);
  if (!name) { flash(req, 'error', 'Give the asset a name.'); return res.redirect(id ? `/assets?edit=${id}` : '/assets?new=1'); }
  const data = {
    name, asset_code: U.str(b.asset_code, 40) || null, category: CATS.includes(b.category) ? b.category : 'Other', serial_no: U.str(b.serial_no, 100) || null,
    mobile_no: String(b.mobile_no || '').replace(/[^\d+ ]/g, '').trim().slice(0, 20) || null, purchase_date: U.dateOrNull(b.purchase_date), value: Number(b.value) > 0 ? U.round2(Number(b.value)) : null, notes: U.str(b.notes, 500) || null,
  };
  if (id) {
    const cur = await db.row('SELECT * FROM assets WHERE id = ?', [id]);
    if (!cur) return res.redirect('/assets');
    if (['available', 'repair', 'retired'].includes(b.status) && cur.status !== 'assigned') data.status = b.status;
    await db.update('assets', data, id);
    flash(req, 'success', `"${name}" updated.`);
    return res.redirect('/assets');
  }
  const emp = U.intOrNull(b.employee_id);
  const nid = await db.insert('assets', { ...data, status: emp ? 'assigned' : 'available', employee_id: emp, assigned_on: emp ? U.dateOrNull(b.assigned_on) || U.ymd() : null });
  await log(nid, null, 'added', U.ymd(), null, req.session.user.name);
  if (emp) await log(nid, emp, 'assigned', U.dateOrNull(b.assigned_on) || U.ymd(), null, req.session.user.name);
  flash(req, 'success', `"${name}" added${emp ? ' and assigned' : ''}.`);
  res.redirect('/assets');
}));

router.post('/assets/:id/assign', ah(async (req, res) => {
  const a = await db.row('SELECT * FROM assets WHERE id = ?', [req.params.id]);
  const emp = await db.row('SELECT id, full_name FROM employees WHERE id = ?', [U.intOrNull(req.body.employee_id)]);
  if (!a || !emp) { flash(req, 'error', 'Choose an employee.'); return res.redirect('/assets'); }
  const date = U.dateOrNull(req.body.date) || U.ymd();
  if (a.employee_id && a.employee_id !== emp.id) await log(a.id, a.employee_id, 'returned', date, 'Re-assigned', req.session.user.name);
  await db.update('assets', { status: 'assigned', employee_id: emp.id, assigned_on: date }, a.id);
  await log(a.id, emp.id, 'assigned', date, U.str(req.body.note, 255), req.session.user.name);
  flash(req, 'success', `"${a.name}" assigned to ${emp.full_name}.`);
  const ref = String(req.get('referer') || '');
  res.redirect(ref.includes('/separations/') || ref.includes('/employees/') ? ref : '/assets');
}));

router.post('/assets/:id/return', ah(async (req, res) => {
  const a = await db.row("SELECT * FROM assets WHERE id = ? AND status = 'assigned'", [req.params.id]);
  if (a) {
    const cond = ['available', 'repair', 'retired'].includes(req.body.to) ? req.body.to : 'available';
    await db.update('assets', { status: cond, employee_id: null, assigned_on: null }, a.id);
    await log(a.id, a.employee_id, 'returned', U.dateOrNull(req.body.date) || U.ymd(), U.str(req.body.note, 255) || (cond !== 'available' ? STATUS[cond] : null), req.session.user.name);
    flash(req, 'success', `"${a.name}" returned.`);
  }
  const ref = String(req.get('referer') || '');
  res.redirect(ref.includes('/separations/') || ref.includes('/employees/') ? ref : '/assets');
}));

router.post('/assets/:id/delete', ah(async (req, res) => {
  const a = await db.row('SELECT * FROM assets WHERE id = ?', [req.params.id]);
  if (a) {
    await db.q('DELETE FROM asset_history WHERE asset_id = ?', [a.id]);
    await db.q('DELETE FROM assets WHERE id = ?', [a.id]);
    flash(req, 'success', `"${a.name}" deleted.`);
  }
  res.redirect('/assets');
}));

/** Assets currently with an employee (for profile / separation pages). */
async function assetsOf(empId) {
  return db.q("SELECT * FROM assets WHERE employee_id = ? AND status = 'assigned' ORDER BY category, name", [empId]);
}

module.exports = router;
module.exports.assetsOf = assetsOf;
module.exports.CATS = CATS;
module.exports.STATUS = STATUS;
