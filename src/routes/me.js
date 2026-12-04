'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const svc = require('../services');
const { ah, flash, requireEmployee } = require('../middleware');

router.use('/me', requireEmployee);

router.post('/me/checkin', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const today = U.ymd();
  const row = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [empId, today]);
  const wfh = req.body.mode === 'wfh';
  if (!row) {
    await db.insert('attendance', { employee_id: empId, att_date: today, status: wfh ? 'wfh' : 'present', check_in: U.hms() });
    flash(req, 'success', `Checked in at ${U.hms().slice(0, 5)}.`);
  } else if (!row.check_out && row.check_in) {
    await db.update('attendance', { check_out: U.hms() }, row.id);
    flash(req, 'success', `Checked out at ${U.hms().slice(0, 5)}.`);
  } else {
    flash(req, 'info', 'Attendance for today is already complete.');
  }
  res.redirect('/');
}));

router.get('/me/attendance', ah(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const dim = U.daysInMonth(month);
  const rows = await db.q('SELECT * FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ? ORDER BY att_date', [
    req.session.user.employee_id, `${month}-01`, `${month}-${dim}`,
  ]);
  const summary = {};
  rows.forEach((r) => { summary[r.status] = (summary[r.status] || 0) + 1; });
  res.render('me/attendance', { title: 'My Attendance', month, rows, summary });
}));

router.get('/me/leaves', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const balances = await svc.leaveBalances(empId, new Date().getFullYear());
  const requests = await db.q(
    `SELECT r.*, t.name type_name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.employee_id = ? ORDER BY r.created_at DESC LIMIT 100`, [empId]
  );
  res.render('me/leaves', { title: 'My Leaves', balances, requests });
}));

router.post('/me/leaves', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const typeId = U.intOrNull(req.body.leave_type_id);
  const from = U.dateOrNull(req.body.from_date);
  const to = U.dateOrNull(req.body.to_date) || from;
  const half = req.body.half_day ? 1 : 0;
  const type = typeId ? await db.row('SELECT * FROM leave_types WHERE id = ? AND active = 1', [typeId]) : null;
  if (!type || !from || !to || to < from) {
    flash(req, 'error', 'Select a leave type and a valid date range.');
    return res.redirect('/me/leaves');
  }
  const days = await svc.leaveDays(from, to, half && from === to);
  if (days <= 0) {
    flash(req, 'error', 'The selected dates are holidays / weekly offs.');
    return res.redirect('/me/leaves');
  }
  const overlap = await db.row(
    "SELECT id FROM leave_requests WHERE employee_id = ? AND status IN ('pending','approved') AND from_date <= ? AND to_date >= ?", [empId, to, from]
  );
  if (overlap) {
    flash(req, 'error', 'You already have a leave request overlapping these dates.');
    return res.redirect('/me/leaves');
  }
  if (type.is_paid) {
    const bal = (await svc.leaveBalances(empId, Number(from.slice(0, 4)))).find((b) => b.id === type.id);
    if (bal && days > bal.balance - bal.pending) {
      flash(req, 'error', `Insufficient ${type.name} balance (available ${bal.balance - bal.pending}). Apply as Leave Without Pay instead.`);
      return res.redirect('/me/leaves');
    }
  }
  await db.insert('leave_requests', { employee_id: empId, leave_type_id: type.id, from_date: from, to_date: to, days, half_day: half && from === to ? 1 : 0, reason: U.str(req.body.reason, 1000) });
  flash(req, 'success', `Leave request for ${days} day(s) submitted.`);
  res.redirect('/me/leaves');
}));

router.post('/me/leaves/:id/cancel', ah(async (req, res) => {
  await db.q("UPDATE leave_requests SET status = 'cancelled' WHERE id = ? AND employee_id = ? AND status = 'pending'", [req.params.id, req.session.user.employee_id]);
  flash(req, 'success', 'Leave request cancelled.');
  res.redirect('/me/leaves');
}));

router.get('/me/payslips', ah(async (req, res) => {
  const slips = await db.q(
    `SELECT p.*, r.month FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status = 'finalized' ORDER BY r.month DESC`,
    [req.session.user.employee_id]
  );
  res.render('me/payslips', { title: 'My Payslips', slips });
}));

module.exports = router;
