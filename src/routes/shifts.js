'use strict';
// Shifts: timings, grace, full / half day hours, weekly offs and who works in which shift.
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const svc = require('../services');
const { ah, flash } = require('../middleware');

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MISSED = { present: 'Count as present', half_day: 'Count as half day', absent: 'Count as absent' };

router.get('/shifts', ah(async (req, res) => {
  const status = ['active', 'inactive', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const shifts = await db.q(
    `SELECT s.*, (SELECT COUNT(*) FROM employees e WHERE e.status IN ('active','onboarding') AND (e.shift_id = s.id OR (s.is_default = 1 AND (e.shift_id IS NULL OR e.shift_id NOT IN (SELECT id FROM shifts WHERE active = 1))))) emps
     FROM shifts s ${status === 'all' ? '' : 'WHERE s.active = ' + (status === 'active' ? 1 : 0)} ORDER BY s.is_default DESC, s.name`
  );
  const employees = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, e.shift_id, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.status IN ('active','onboarding') ORDER BY e.full_name`
  );
  const departments = await db.q('SELECT id, name FROM departments ORDER BY name');
  res.render('attendance/shifts', {
    title: 'Shifts', shifts, employees, departments, status, DAYS, MISSED, minutes: svc.shiftMinutes,
    edit: U.intOrNull(req.query.edit), assign: U.intOrNull(req.query.assign), isNew: req.query.new === '1',
  });
}));

router.post('/shifts', ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  const start = String(b.start_time || '').slice(0, 5);
  const end = String(b.end_time || '').slice(0, 5);
  const name = U.str(b.name, 100);
  const back = id ? `/shifts?edit=${id}` : '/shifts?new=1';
  if (!name || !TIME.test(start) || !TIME.test(end) || start === end) { flash(req, 'error', 'Give the shift a name and valid start / end times.'); return res.redirect(back); }
  const full = Math.max(0, Math.min(24, Number(b.full_day_hours) || 0));
  const half = Math.max(0, Math.min(full || 24, Number(b.half_day_hours) || 0));
  const offs = [].concat(b.weekly_off || []).map((x) => parseInt(x, 10)).filter((x) => x >= 0 && x <= 6);
  const data = {
    name, start_time: start, end_time: end,
    shift_type: b.shift_type === 'flexible' ? 'flexible' : 'fixed',
    grace_minutes: Math.max(0, Math.min(240, parseInt(b.grace_minutes, 10) || 0)),
    early_in_minutes: Math.max(0, Math.min(720, parseInt(b.early_in_minutes, 10) || 0)),
    full_day_hours: full, half_day_hours: half,
    weekly_off: [...new Set(offs)].sort().join(','),
    missed_out: MISSED[b.missed_out] ? b.missed_out : 'half_day',
    color: /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#0b74de',
    active: b.active === '0' ? 0 : 1,
    updated_at: U.nowSql(),
  };
  let sid = id;
  if (id) {
    const cur = await db.row('SELECT * FROM shifts WHERE id = ?', [id]);
    if (!cur) return res.redirect('/shifts');
    if (cur.is_default && !data.active) { flash(req, 'error', 'The default shift cannot be made inactive. Make another shift the default first.'); return res.redirect(back); }
    await db.update('shifts', data, id);
  } else {
    sid = await db.insert('shifts', data);
    if (!(await db.val('SELECT COUNT(*) FROM shifts WHERE is_default = 1 AND active = 1'))) await db.q('UPDATE shifts SET is_default = 1 WHERE id = ?', [sid]);
  }
  svc.invalidateShifts();
  flash(req, 'success', `Shift "${name}" saved.`);
  res.redirect(id ? '/shifts' : `/shifts?assign=${sid}`);
}));

router.post('/shifts/:id/default', ah(async (req, res) => {
  const sh = await db.row('SELECT * FROM shifts WHERE id = ? AND active = 1', [req.params.id]);
  if (sh) {
    await db.q('UPDATE shifts SET is_default = (id = ?)', [sh.id]);
    svc.invalidateShifts();
    flash(req, 'success', `"${sh.name}" is now the default shift (used for everyone without a shift).`);
  }
  res.redirect('/shifts');
}));

router.post('/shifts/:id/copy', ah(async (req, res) => {
  const sh = await db.row('SELECT * FROM shifts WHERE id = ?', [req.params.id]);
  if (!sh) return res.redirect('/shifts');
  const { id, created_at, updated_at, is_default, ...rest } = sh; // eslint-disable-line no-unused-vars
  const nid = await db.insert('shifts', { ...rest, name: `${sh.name} (Copy)`.slice(0, 100), is_default: 0 });
  svc.invalidateShifts();
  res.redirect(`/shifts?edit=${nid}`);
}));

router.post('/shifts/:id/delete', ah(async (req, res) => {
  const sh = await db.row('SELECT * FROM shifts WHERE id = ?', [req.params.id]);
  if (!sh) return res.redirect('/shifts');
  if (sh.is_default) { flash(req, 'error', 'The default shift cannot be deleted.'); return res.redirect('/shifts'); }
  const n = await db.val('SELECT COUNT(*) FROM employees WHERE shift_id = ?', [sh.id]);
  await db.q('UPDATE employees SET shift_id = NULL WHERE shift_id = ?', [sh.id]);
  await db.q('DELETE FROM shifts WHERE id = ?', [sh.id]);
  svc.invalidateShifts();
  flash(req, 'success', `Shift "${sh.name}" deleted.${n ? ` ${n} employee(s) moved to the default shift.` : ''}`);
  res.redirect('/shifts');
}));

/** Put the ticked employees in a shift (others already in it stay unless unticked). */
router.post('/shifts/:id/assign', ah(async (req, res) => {
  const sh = await db.row('SELECT * FROM shifts WHERE id = ?', [req.params.id]);
  if (!sh) return res.redirect('/shifts');
  const ids = [].concat(req.body.emp || []).map((x) => parseInt(x, 10)).filter(Boolean);
  const target = sh.is_default ? null : sh.id;
  // employees unticked from this shift go back to the default shift
  if (!sh.is_default) {
    if (ids.length) await db.q('UPDATE employees SET shift_id = NULL WHERE shift_id = ? AND id NOT IN (?)', [sh.id, ids]);
    else await db.q('UPDATE employees SET shift_id = NULL WHERE shift_id = ?', [sh.id]);
  }
  if (ids.length) await db.q('UPDATE employees SET shift_id = ? WHERE id IN (?)', [target, ids]);
  flash(req, 'success', `${ids.length} employee(s) in "${sh.name}".`);
  res.redirect('/shifts');
}));

module.exports = router;
