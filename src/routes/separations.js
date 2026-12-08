'use strict';
// Separation (exit) workflow: resignation / termination -> notice period -> exit checklist -> exited.
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const { ah, flash } = require('../middleware');

const TYPES = { resignation: 'Resignation', termination: 'Termination', absconding: 'Absconding', retirement: 'Retirement', contract_end: 'End of contract', other: 'Other' };
const REASONS = ['Better opportunity', 'Higher studies', 'Personal / family reasons', 'Relocation', 'Health reasons', 'Compensation', 'Work environment', 'Performance', 'Misconduct', 'Long absence', 'Other'];
const STATUS = { in_notice: 'Serving notice', completed: 'Exited', cancelled: 'Withdrawn' };
const CHECK = [
  ['handover', 'Work handover done'], ['assets', 'Company assets returned (laptop, phone, SIM)'], ['idcard', 'ID card / access card returned'],
  ['email', 'Official email & software access removed'], ['leaves', 'Leave balance settled'], ['fnf', 'Full & final settlement processed'],
  ['relieving', 'Relieving / experience letter issued'], ['interview', 'Exit interview done'],
];

const parseCheck = (s) => { try { return JSON.parse(s || '{}') || {}; } catch (e) { return {}; } };

router.get('/separations', ah(async (req, res) => {
  const status = ['in_notice', 'completed', 'cancelled', 'all'].includes(req.query.status) ? req.query.status : 'in_notice';
  const rows = await db.q(
    `SELECT s.*, e.full_name, e.emp_code, e.designation, e.date_of_joining, e.email, e.mailbox_id, e.mailbox_locked_at, d.name dept FROM separations s JOIN employees e ON e.id = s.employee_id
     LEFT JOIN departments d ON d.id = e.department_id ${status === 'all' ? '' : 'WHERE s.status = ?'} ORDER BY ${status === 'in_notice' ? 's.last_day' : 's.created_at DESC'}`,
    status === 'all' ? [] : [status]
  );
  rows.forEach((r) => { const c = parseCheck(r.checklist); r.done = CHECK.filter((x) => c[x[0]]).length; });
  const today = U.ymd();
  const counts = {};
  (await db.q('SELECT status, COUNT(*) n FROM separations GROUP BY status')).forEach((r) => { counts[r.status] = Number(r.n); });
  const month = today.slice(0, 7);
  const kpi = {
    notice: counts.in_notice || 0,
    thisMonth: Number(await db.val("SELECT COUNT(*) FROM separations WHERE status <> 'cancelled' AND DATE_FORMAT(last_day, '%Y-%m') = ?", [month])),
    overdue: Number(await db.val("SELECT COUNT(*) FROM separations WHERE status = 'in_notice' AND last_day < ?", [today])),
    year: Number(await db.val("SELECT COUNT(*) FROM separations WHERE status = 'completed' AND YEAR(last_day) = ?", [today.slice(0, 4)])),
  };
  const employees = await db.q(
    `SELECT e.id, e.emp_code, e.full_name FROM employees e WHERE e.status = 'active'
     AND NOT EXISTS (SELECT 1 FROM separations s WHERE s.employee_id = e.id AND s.status = 'in_notice') ORDER BY e.full_name`
  );
  res.render('separations/list', {
    title: 'Separations', rows, status, counts, kpi, today, employees, TYPES, REASONS, STATUS, CHECK,
    openNew: req.query.new === '1', preEmp: U.intOrNull(req.query.emp),
  });
}));

router.post('/separations', ah(async (req, res) => {
  const b = req.body;
  const emp = await db.row("SELECT id, full_name FROM employees WHERE id = ? AND status = 'active'", [U.intOrNull(b.employee_id)]);
  const resign = U.dateOrNull(b.resign_date) || U.ymd();
  const notice = Math.max(0, Math.min(180, parseInt(b.notice_days, 10) || 0));
  const last = U.dateOrNull(b.last_day) || U.addDays(resign, notice);
  if (!emp) { flash(req, 'error', 'Choose an active employee.'); return res.redirect('/separations?new=1'); }
  if (last < resign) { flash(req, 'error', 'Last working day cannot be before the resignation date.'); return res.redirect(`/separations?new=1&emp=${emp.id}`); }
  if (await db.val("SELECT COUNT(*) FROM separations WHERE employee_id = ? AND status = 'in_notice'", [emp.id])) {
    flash(req, 'error', `${emp.full_name} already has an open separation.`); return res.redirect('/separations');
  }
  const reason = REASONS.includes(b.reason) ? b.reason : U.str(b.reason, 100) || null;
  const id = await db.insert('separations', {
    employee_id: emp.id, sep_type: TYPES[b.sep_type] ? b.sep_type : 'resignation', reason, remarks: U.str(b.remarks, 2000) || null,
    resign_date: resign, notice_days: notice, last_day: last, rehire: b.rehire ? 1 : 0, created_by: req.session.user.name, checklist: '{}',
  });
  // the employee stays active until the last day; the dashboards show them as "on notice"
  await db.update('employees', { exit_date: last, exit_reason: [TYPES[b.sep_type] || 'Resignation', reason].filter(Boolean).join(' – '), updated_at: U.nowSql() }, emp.id);
  flash(req, 'success', `Separation started for ${emp.full_name}. Last working day ${U.fdate(last)}.`);
  res.redirect(`/separations/${id}`);
}));

async function load(id) {
  return db.row(
    `SELECT s.*, e.full_name, e.emp_code, e.designation, e.date_of_joining, e.email, e.phone, e.status emp_status, e.reporting_to, e.mailbox_id, e.mailbox_locked_at, d.name dept
     FROM separations s JOIN employees e ON e.id = s.employee_id LEFT JOIN departments d ON d.id = e.department_id WHERE s.id = ?`, [id]
  );
}

router.get('/separations/:id', ah(async (req, res) => {
  const sp = await load(req.params.id);
  if (!sp) return res.redirect('/separations');
  const check = parseCheck(sp.checklist);
  const svc = require('../services');
  const leaveBal = await svc.leaveBalances(sp.employee_id, new Date().getFullYear()).catch(() => []);
  // open loans / advances to recover in the full & final settlement
  const loans = [];
  for (const it of await db.q("SELECT * FROM pay_items WHERE employee_id = ? AND status = 'active' AND kind IN ('loan','advance')", [sp.employee_id])) {
    loans.push({ ...it, left: U.round2(Number(it.amount) - (await svc.payItemDone(it.id))) });
  }
  res.render('separations/view', { title: sp.full_name + ' – Separation', sp, check, leaveBal, loans, assets: await require('./assets').assetsOf(sp.employee_id), TYPES, REASONS, STATUS, CHECK, today: U.ymd() });
}));

router.post('/separations/:id/checklist', ah(async (req, res) => {
  const sp = await db.row('SELECT * FROM separations WHERE id = ?', [req.params.id]);
  if (!sp) return res.redirect('/separations');
  const prev = parseCheck(sp.checklist);
  const next = {};
  CHECK.forEach(([k]) => { if (req.body[k]) next[k] = prev[k] || `${U.nowSql()}|${req.session.user.name}`; });
  await db.q('UPDATE separations SET checklist = ? WHERE id = ?', [JSON.stringify(next), sp.id]);
  flash(req, 'success', 'Exit checklist saved.');
  res.redirect(`/separations/${sp.id}`);
}));

router.post('/separations/:id/update', ah(async (req, res) => {
  const sp = await db.row("SELECT * FROM separations WHERE id = ? AND status = 'in_notice'", [req.params.id]);
  if (!sp) return res.redirect('/separations');
  const last = U.dateOrNull(req.body.last_day) || sp.last_day;
  const reason = REASONS.includes(req.body.reason) ? req.body.reason : U.str(req.body.reason, 100) || sp.reason;
  const type = TYPES[req.body.sep_type] ? req.body.sep_type : sp.sep_type;
  await db.update('separations', { last_day: last, reason, sep_type: type, remarks: U.str(req.body.remarks, 2000) || null, rehire: req.body.rehire ? 1 : 0 }, sp.id);
  await db.update('employees', { exit_date: last, exit_reason: [TYPES[type], reason].filter(Boolean).join(' – '), updated_at: U.nowSql() }, sp.employee_id);
  flash(req, 'success', 'Separation updated.');
  res.redirect(`/separations/${sp.id}`);
}));

router.post('/separations/:id/complete', ah(async (req, res) => {
  const sp = await db.row("SELECT * FROM separations WHERE id = ? AND status = 'in_notice'", [req.params.id]);
  if (!sp) return res.redirect('/separations');
  await db.update('separations', { status: 'completed', completed_at: U.nowSql() }, sp.id);
  await db.update('employees', { status: 'exited', exit_date: sp.last_day, updated_at: U.nowSql() }, sp.employee_id);
  if (req.body.disable_login !== '0') await db.q('UPDATE users SET active = 0 WHERE employee_id = ?', [sp.employee_id]);
  let mailNote = '';
  if (req.body.lock_mail === '1') {
    const emp = await db.row('SELECT * FROM employees WHERE id = ?', [sp.employee_id]);
    if (emp && emp.mailbox_id && !emp.mailbox_locked_at) {
      try { await require('../mailboxes').lockFor(emp); mailNote = ` Official email ${emp.email} locked.`; } catch (e) { flash(req, 'error', `Could not lock the official email: ${e.message}`); }
    }
  }
  flash(req, 'success', 'Employee marked as exited' + (req.body.disable_login !== '0' ? ' and their login disabled.' : '.') + mailNote);
  res.redirect(`/separations/${sp.id}`);
}));

router.post('/separations/:id/cancel', ah(async (req, res) => {
  const sp = await db.row("SELECT * FROM separations WHERE id = ? AND status = 'in_notice'", [req.params.id]);
  if (!sp) return res.redirect('/separations');
  await db.update('separations', { status: 'cancelled', completed_at: U.nowSql() }, sp.id);
  await db.update('employees', { exit_date: null, exit_reason: null, updated_at: U.nowSql() }, sp.employee_id);
  flash(req, 'success', 'Resignation withdrawn – the employee stays active.');
  res.redirect(`/separations/${sp.id}`);
}));

module.exports = router;
module.exports.TYPES = TYPES;
