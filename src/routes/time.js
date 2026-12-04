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
  const employees = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, d.name dept, a.status, a.check_in, a.check_out, a.note, a.source,
            a.in_lat, a.in_lng, a.in_location, a.in_distance, a.out_lat, a.out_lng, a.out_location, a.out_distance
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN attendance a ON a.employee_id = e.id AND a.att_date = ?
     WHERE e.status = 'active' AND (e.date_of_joining IS NULL OR e.date_of_joining <= ?) ORDER BY e.emp_code`, [date, date]
  );
  const holiday = await db.row('SELECT * FROM holidays WHERE hdate = ?', [date]);
  const isOff = (await svc.weeklyOffs()).includes(U.parseDate(date).getDay());
  res.render('attendance/daily', { title: 'Attendance', date, employees, ATT_STATUSES, holiday, isOff });
}));

router.post('/attendance', ah(async (req, res) => {
  const date = U.dateOrNull(req.body.date);
  if (!date) return res.redirect('/attendance');
  const st = req.body.st || {};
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
    await db.q(
      `INSERT INTO attendance (employee_id, att_date, status, check_in, check_out, note) VALUES (?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE status = VALUES(status), check_in = VALUES(check_in), check_out = VALUES(check_out), note = VALUES(note)`,
      [id, date, status, cin, cout, U.str(req.body.note?.[empId], 255) || null]
    );
    n++;
  }
  flash(req, 'success', `Attendance saved for ${n} employee(s) on ${U.fdate(date)}.`);
  res.redirect(`/attendance?date=${date}`);
}));

router.get('/attendance/monthly', ah(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const dim = U.daysInMonth(month);
  const employees = await db.q(`SELECT id, emp_code, full_name FROM employees WHERE status IN ('active','exited') AND (exit_date IS NULL OR exit_date >= ?) ORDER BY emp_code`, [`${month}-01`]);
  const rows = await db.q('SELECT employee_id, att_date, status FROM attendance WHERE att_date BETWEEN ? AND ?', [`${month}-01`, `${month}-${dim}`]);
  const grid = {};
  rows.forEach((r) => {
    grid[r.employee_id] = grid[r.employee_id] || {};
    grid[r.employee_id][Number(r.att_date.slice(8, 10))] = r.status;
  });
  res.render('attendance/monthly', { title: 'Monthly Attendance', month, dim, employees, grid });
}));

/* ================= LEAVES ================= */

router.get('/leaves', ah(async (req, res) => {
  const status = ['pending', 'approved', 'rejected', 'cancelled', 'all'].includes(req.query.status) ? req.query.status : 'pending';
  const requests = await db.q(
    `SELECT r.*, t.name type_name, t.is_paid, e.full_name, e.emp_code FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
     JOIN employees e ON e.id = r.employee_id ${status === 'all' ? '' : 'WHERE r.status = ?'} ORDER BY r.created_at DESC LIMIT 300`,
    status === 'all' ? [] : [status]
  );
  const types = await db.q('SELECT * FROM leave_types ORDER BY id');
  const employees = await db.q("SELECT id, emp_code, full_name FROM employees WHERE status = 'active' ORDER BY emp_code");
  res.render('leaves/list', { title: 'Leave Management', requests, types, status, employees });
}));

router.post('/leaves/:id/review', ah(async (req, res) => {
  const lr = await db.row(
    'SELECT r.*, t.name type_name, e.full_name, e.email, e.personal_email FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id JOIN employees e ON e.id = r.employee_id WHERE r.id = ?',
    [req.params.id]
  );
  if (!lr || lr.status !== 'pending') return res.redirect('/leaves');
  const status = req.body.action === 'approve' ? 'approved' : 'rejected';
  const note = U.str(req.body.note, 255);
  await db.update('leave_requests', { status, reviewed_by: req.session.user.id, review_note: note || null, reviewed_at: U.nowSql() }, lr.id);
  if (status === 'approved') await svc.markLeaveAttendance(lr);
  mailer.queueTemplate('leave_status', [lr.email || lr.personal_email], {
    employee_name: lr.full_name, leave_type: lr.type_name, from_date: U.fdate(lr.from_date), to_date: U.fdate(lr.to_date), days: lr.days, status, note: note ? `Note: ${note}` : '',
  });
  flash(req, 'success', `Leave ${status}.`);
  res.redirect('/leaves');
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
  const data = { name: U.str(b.name, 80), code: U.str(b.code, 10).toUpperCase(), annual_quota: U.numOrNull(b.annual_quota) || 0, is_paid: b.is_paid ? 1 : 0, active: b.active ? 1 : 0 };
  if (!data.name || !data.code) { flash(req, 'error', 'Name and code are required.'); return res.redirect('/leaves'); }
  if (id) await db.update('leave_types', data, id);
  else await db.insert('leave_types', { ...data, active: 1 });
  flash(req, 'success', 'Leave type saved.');
  res.redirect('/leaves#types');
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
