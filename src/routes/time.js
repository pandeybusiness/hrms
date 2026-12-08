'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const mailer = require('../mailer');
const svc = require('../services');
const { ah, flash } = require('../middleware');

const ATT_STATUSES = { present: 'Present', absent: 'Absent', half_day: 'Half Day', wfh: 'Work From Home', leave: 'Paid Leave', lwp: 'Leave Without Pay', holiday: 'Holiday', week_off: 'Week Off' };

/* ================= ATTENDANCE ================= */

router.get('/attendance', ah(async (req, res) => {
  const date = U.dateOrNull(req.query.date) || U.ymd();
  const q = U.str(req.query.q, 100);
  const filter = ['present', 'absent', 'late', 'leave', 'unmarked'].includes(req.query.f) ? req.query.f : '';
  const all = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, d.name dept, a.status, a.check_in, a.check_out, a.note, a.source, a.late_min, a.work_min,
            a.in_lat, a.in_lng, a.in_location, a.in_distance, a.out_lat, a.out_lng, a.out_location, a.out_distance
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN attendance a ON a.employee_id = e.id AND a.att_date = ?
     WHERE e.status = 'active' AND (e.date_of_joining IS NULL OR e.date_of_joining <= ?) ORDER BY e.emp_code`, [date, date]
  );
  const holiday = await db.row('SELECT * FROM holidays WHERE hdate = ?', [date]);
  const isOff = (await svc.weeklyOffs()).includes(U.parseDate(date).getDay());
  const k = { total: all.length, present: 0, absent: 0, late: 0, leave: 0, unmarked: 0 };
  all.forEach((e) => {
    if (['present', 'wfh', 'half_day'].includes(e.status)) k.present++;
    if (['absent', 'lwp'].includes(e.status)) k.absent++;
    if (e.status === 'leave') k.leave++;
    if (!e.status) k.unmarked++;
    if (Number(e.late_min) > 0) k.late++;
  });
  const ql = q.toLowerCase();
  const employees = all.filter((e) => {
    if (ql && !(`${e.emp_code} ${e.full_name} ${e.dept || ''}`.toLowerCase().includes(ql))) return false;
    if (filter === 'present') return ['present', 'wfh', 'half_day'].includes(e.status);
    if (filter === 'absent') return ['absent', 'lwp'].includes(e.status);
    if (filter === 'late') return Number(e.late_min) > 0;
    if (filter === 'leave') return e.status === 'leave';
    if (filter === 'unmarked') return !e.status;
    return true;
  });
  res.render('attendance/daily', { title: 'Attendance', date, employees, ATT_STATUSES, holiday, isOff, k, q, filter, rules: await svc.attRules() });
}));

router.post('/attendance', ah(async (req, res) => {
  const date = U.dateOrNull(req.body.date);
  if (!date) return res.redirect('/attendance');
  const st = req.body.st || {};
  const rules = await svc.attRules();
  let n = 0;
  // form keys are "e<employeeId>" (non-numeric so qs keeps them as object keys)
  for (const [empId, status] of Object.entries(st)) {
    const id = parseInt(String(empId).slice(1), 10);
    if (!id) continue;
    if (!status) {
      await db.q('DELETE FROM attendance WHERE employee_id = ? AND att_date = ?', [id, date]);
      continue;
    }
    if (!ATT_STATUSES[status]) continue;
    const cin = /^\d{2}:\d{2}/.test(req.body.in?.[empId] || '') ? req.body.in[empId].slice(0, 5) : null;
    const cout = /^\d{2}:\d{2}/.test(req.body.out?.[empId] || '') ? req.body.out[empId].slice(0, 5) : null;
    const ev = svc.evalPunch(rules, cin, cout);
    await db.q(
      `INSERT INTO attendance (employee_id, att_date, status, check_in, check_out, note, late_min, work_min) VALUES (?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE status = VALUES(status), check_in = VALUES(check_in), check_out = VALUES(check_out), note = VALUES(note),
         late_min = VALUES(late_min), work_min = VALUES(work_min)`,
      [id, date, status, cin, cout, U.str(req.body.note?.[empId], 255) || null, ev.late_min, ev.work_min]
    );
    n++;
  }
  flash(req, 'success', `Attendance saved for ${n} employee(s) on ${U.fdate(date)}.`);
  res.redirect(`/attendance?date=${date}`);
}));

/** Everyone without a record on a working day → Absent (run at day end). */
router.post('/attendance/mark-absent', ah(async (req, res) => {
  const date = U.dateOrNull(req.body.date);
  if (!date || date > U.ymd()) { flash(req, 'error', 'Pick today or a past date.'); return res.redirect('/attendance'); }
  const r = await db.q(
    `INSERT IGNORE INTO attendance (employee_id, att_date, status, note)
     SELECT e.id, ?, 'absent', 'No check-in' FROM employees e
     WHERE e.status = 'active' AND (e.date_of_joining IS NULL OR e.date_of_joining <= ?)
       AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.att_date = ?)`, [date, date, date]
  );
  flash(req, 'success', `${r.affectedRows || 0} employee(s) without check-in marked Absent for ${U.fdate(date)}.`);
  res.redirect(`/attendance?date=${date}`);
}));

const csvCell = (v) => {
  const x = String(v ?? '');
  const safe = /^[=+\-@]/.test(x) ? "'" + x : x;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const hrs = (m) => (m ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : '');

/* ---------- Attendance regularization (HR) ---------- */

const REG_TABS = { pending: 'Waiting for HR', pending_manager: 'With manager', approved: 'Approved', rejected: 'Rejected', all: 'All' };

router.get('/attendance/regularizations', ah(async (req, res) => {
  const status = REG_TABS[req.query.status] ? req.query.status : 'pending';
  const where = status === 'all' ? "g.status <> 'cancelled'" : 'g.status = ?';
  const regs = await db.q(
    `SELECT g.*, e.full_name, e.emp_code, m.full_name manager_name, u.name reviewer FROM att_regularizations g JOIN employees e ON e.id = g.employee_id
     LEFT JOIN employees m ON m.id = g.manager_emp_id LEFT JOIN users u ON u.id = g.reviewed_by
     WHERE ${where} ORDER BY g.created_at DESC LIMIT 300`, status === 'all' ? [] : [status]
  );
  const counts = {};
  (await db.q('SELECT status, COUNT(*) n FROM att_regularizations GROUP BY status')).forEach((r) => { counts[r.status] = Number(r.n); });
  res.render('attendance/regularizations', { title: 'Attendance Regularization', regs, status, counts, REG_TABS, REG_STATUS: svc.REG_STATUS });
}));

router.post('/attendance/regularizations/:id/review', ah(async (req, res) => {
  const r = await db.row("SELECT * FROM att_regularizations WHERE id = ? AND status IN ('pending','pending_manager')", [req.params.id]);
  const back = `/attendance/regularizations?status=${encodeURIComponent(req.body.back || 'pending')}`;
  if (!r) return res.redirect(back);
  const note = U.str(req.body.note, 255) || null;
  const run = await db.row('SELECT status FROM payroll_runs WHERE month = ?', [r.att_date.slice(0, 7)]);
  if (req.body.action === 'approve') {
    if (run && run.status === 'finalized') {
      flash(req, 'error', `Payroll for ${U.monthLabel(r.att_date.slice(0, 7))} is finalized – re-open it first, or adjust LOP in next month's payroll.`);
      return res.redirect(back);
    }
    await svc.applyReg(r);
    await db.update('att_regularizations', { status: 'approved', reviewed_by: req.session.user.id, reviewed_at: U.nowSql(), review_note: note }, r.id);
    await svc.regDecisionMail(r, 'approved', note);
    flash(req, 'success', `Approved – attendance for ${U.fdate(r.att_date)} updated.${run ? ' Click "Refresh from attendance" on the draft payroll to pick it up.' : ''}`);
  } else {
    await db.update('att_regularizations', { status: 'rejected', reviewed_by: req.session.user.id, reviewed_at: U.nowSql(), review_note: note }, r.id);
    await svc.regDecisionMail(r, 'rejected', note);
    flash(req, 'success', 'Regularization rejected.');
  }
  res.redirect(back);
}));

router.get('/attendance/monthly', ah(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const dim = U.daysInMonth(month);
  const employees = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.date_of_joining, e.exit_date, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.status IN ('active','exited') AND (e.exit_date IS NULL OR e.exit_date >= ?) AND (e.date_of_joining IS NULL OR e.date_of_joining <= ?) ORDER BY e.emp_code`,
    [`${month}-01`, `${month}-${String(dim).padStart(2, '0')}`]
  );
  const sum = await svc.monthSummary(month, employees);
  if (req.query.format === 'csv') {
    const C = svc.ATT_CODE;
    const head = ['Emp Code', 'Name', 'Department'];
    for (let d = 1; d <= dim; d++) head.push(String(d));
    head.push('Present', 'WFH', 'Half Day', 'Paid Leave', 'Absent', 'LWP', 'Not Marked', 'Late', 'Holidays', 'Week Off', 'Hours Worked', 'LOP Days', 'Paid Days');
    const lines = [head.map(csvCell).join(',')];
    for (const e of employees) {
      const m = sum[e.id];
      const row = [e.emp_code, e.full_name, e.dept || ''];
      for (let d = 1; d <= dim; d++) { const x = m.days[d]; row.push(x.st && x.st !== 'na' ? (C[x.st] || x.st) + (x.late ? '*' : '') : ''); }
      row.push(m.present, m.wfh, m.half_day, m.leave, m.absent, m.lwp, m.unmarked, m.late, m.holiday, m.week_off, hrs(m.work_min), m.lop, m.paidDays);
      lines.push(row.map(csvCell).join(','));
    }
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="attendance-${month}.csv"`);
    return res.send('﻿' + lines.join('\r\n'));
  }
  res.render('attendance/monthly', { title: 'Monthly Attendance', month, dim, employees, sum, CODE: svc.ATT_CODE, rules: await svc.attRules() });
}));

/* ================= LEAVES ================= */

const LEAVE_TABS = { pending: 'Waiting for HR', pending_manager: 'With manager', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', all: 'All', balances: 'Balances' };

router.get('/leaves', ah(async (req, res) => {
  const status = LEAVE_TABS[req.query.status] ? req.query.status : 'pending';
  const types = await db.q('SELECT * FROM leave_types ORDER BY id');
  const employees = await db.q("SELECT id, emp_code, full_name, date_of_joining FROM employees WHERE status = 'active' ORDER BY emp_code");
  const counts = {};
  (await db.q("SELECT status, COUNT(*) c FROM leave_requests WHERE status IN ('pending','pending_manager') GROUP BY status")).forEach((r) => { counts[r.status] = r.c; });
  let requests = [];
  let balances = [];
  const year = parseInt(req.query.year, 10) || new Date().getFullYear();
  if (status === 'balances') {
    for (const e of employees) balances.push({ e, b: await svc.leaveBalances(e.id, year) });
  } else {
    requests = await db.q(
      `SELECT r.*, t.name type_name, t.is_paid, e.full_name, e.emp_code, e.reporting_to, m.full_name manager_name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
       JOIN employees e ON e.id = r.employee_id LEFT JOIN employees m ON m.id = r.manager_emp_id ${status === 'all' ? '' : 'WHERE r.status = ?'} ORDER BY r.created_at DESC LIMIT 300`,
      status === 'all' ? [] : [status]
    );
  }
  res.render('leaves/list', { title: 'Leave Management', requests, types, status, employees, counts, balances, year, LEAVE_TABS });
}));

router.post('/leaves/:id/review', ah(async (req, res) => {
  const lr = await db.row(
    'SELECT r.*, t.name type_name, e.full_name, e.email, e.personal_email FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id JOIN employees e ON e.id = r.employee_id WHERE r.id = ?',
    [req.params.id]
  );
  if (!lr || !['pending', 'pending_manager'].includes(lr.status)) return res.redirect('/leaves');
  const back = `/leaves?status=${lr.status}`;
  const status = req.body.action === 'approve' ? 'approved' : 'rejected';
  const note = U.str(req.body.note, 255);
  await db.update('leave_requests', { status, reviewed_by: req.session.user.id, review_note: note || null, reviewed_at: U.nowSql() }, lr.id);
  if (status === 'approved') await svc.markLeaveAttendance(lr);
  mailer.queueTemplate('leave_status', [lr.email || lr.personal_email], {
    employee_name: lr.full_name, leave_type: lr.type_name, from_date: U.fdate(lr.from_date), to_date: U.fdate(lr.to_date), days: lr.days, status, note: note ? `Note: ${note}` : '',
  });
  flash(req, 'success', `Leave ${status}.`);
  res.redirect(back);
}));

/** HR applies leave on behalf of an employee (auto-approved). */
router.post('/leaves/add', ah(async (req, res) => {
  const empId = U.intOrNull(req.body.employee_id);
  const type = await db.row('SELECT * FROM leave_types WHERE id = ?', [U.intOrNull(req.body.leave_type_id)]);
  const from = U.dateOrNull(req.body.from_date);
  const to = U.dateOrNull(req.body.to_date) || from;
  if (!empId || !type || !from || to < from) { flash(req, 'error', 'Fill employee, leave type and dates.'); return res.redirect('/leaves'); }
  const half = req.body.half_day && from === to ? 1 : 0;
  const days = await svc.leaveDays(from, to, half);
  const id = await db.insert('leave_requests', {
    employee_id: empId, leave_type_id: type.id, from_date: from, to_date: to, days, half_day: half, reason: U.str(req.body.reason, 1000), status: 'approved', reviewed_by: req.session.user.id, reviewed_at: U.nowSql(),
  });
  await svc.markLeaveAttendance(await db.row('SELECT * FROM leave_requests WHERE id = ?', [id]));
  flash(req, 'success', `Leave of ${days} day(s) recorded.`);
  res.redirect('/leaves?status=approved');
}));

router.post('/leave-types', ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  const data = {
    name: U.str(b.name, 80), code: U.str(b.code, 10).toUpperCase(), annual_quota: U.numOrNull(b.annual_quota) || 0, is_paid: b.is_paid ? 1 : 0, active: b.active ? 1 : 0,
    accrual: b.accrual === 'monthly' ? 'monthly' : 'yearly', carry_forward: Math.max(0, U.numOrNull(b.carry_forward) || 0),
  };
  if (!data.name || !data.code) { flash(req, 'error', 'Name and code are required.'); return res.redirect('/leaves?status=balances#types'); }
  if (id) await db.update('leave_types', data, id);
  else await db.insert('leave_types', { ...data, active: 1 });
  flash(req, 'success', 'Leave policy saved.');
  res.redirect('/leaves?status=balances#types');
}));

/* ================= HOLIDAYS ================= */

router.get('/holidays', ah(async (req, res) => {
  const year = parseInt(req.query.year, 10) || new Date().getFullYear();
  const holidays = await db.q('SELECT * FROM holidays WHERE YEAR(hdate) = ? ORDER BY hdate', [year]);
  res.render('holidays', { title: 'Holidays', holidays, year });
}));

router.post('/holidays', ah(async (req, res) => {
  if (req.body.action === 'delete') {
    await db.q('DELETE FROM holidays WHERE id = ?', [req.body.id]);
    flash(req, 'success', 'Holiday removed.');
  } else {
    const d = U.dateOrNull(req.body.hdate);
    const name = U.str(req.body.name, 150);
    if (d && name) {
      await db.q('INSERT INTO holidays (hdate, name) VALUES (?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)', [d, name]);
      flash(req, 'success', 'Holiday saved.');
    } else flash(req, 'error', 'Date and name are required.');
  }
  res.redirect(`/holidays?year=${String(req.body.hdate || '').slice(0, 4) || new Date().getFullYear()}`);
}));

module.exports = router;
