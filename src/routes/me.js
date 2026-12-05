'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const svc = require('../services');
const settings = require('../settings');
const mailer = require('../mailer');
const { ah, flash, requireEmployee } = require('../middleware');

router.use('/me', requireEmployee);
router.use('/api/me', (req, res, next) => {
  if (!req.session.user || !req.session.user.employee_id) return res.status(403).json({ ok: false, message: 'Your login is not linked to an employee profile.' });
  next();
});

/* ---------- Mobile attendance app (installable on iOS / Android) ---------- */

router.get('/app', ah(async (req, res) => {
  if (!req.session.user.employee_id) {
    return res.render('error', { title: 'Attendance app', message: 'The attendance app is for employees. Link this login to an employee profile (Employees → Login tab) to use it.' });
  }
  res.render('app', { title: 'Attendance' });
}));

async function todayPayload(empId) {
  const emp = await db.row('SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [empId]);
  const rules = await svc.punchRules(emp);
  const today = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [empId, U.ymd()]);
  const recent = await db.q('SELECT att_date, status, check_in, check_out, in_location, out_location FROM attendance WHERE employee_id = ? ORDER BY att_date DESC LIMIT 7', [empId]);
  return {
    ok: true,
    employee: { name: emp.full_name, code: emp.emp_code, designation: emp.designation, dept: emp.dept },
    today,
    enforced: rules.enforced,
    anywhere: !!Number(emp.att_anywhere),
    tolerance: rules.tolerance,
    locations: rules.locations.map((l) => ({ name: l.name, lat: Number(l.latitude), lng: Number(l.longitude), radius: l.radius_m })),
    recent,
    serverTime: U.nowSql(),
  };
}

router.get('/api/me/today', ah(async (req, res) => {
  res.json(await todayPayload(req.session.user.employee_id));
}));

router.post('/api/me/punch', ah(async (req, res) => {
  const type = req.body.type === 'out' ? 'out' : 'in';
  const r = await svc.punch(req.session.user.employee_id, {
    type, lat: U.numOrNull(req.body.lat), lng: U.numOrNull(req.body.lng), accuracy: U.numOrNull(req.body.accuracy), source: req.body.source === 'web' ? 'web' : 'app',
  });
  res.status(r.ok ? 200 : 422).json({ ...r, state: await todayPayload(req.session.user.employee_id) });
}));

router.get('/me/attendance', ah(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const dim = U.daysInMonth(month);
  const emp = await db.row('SELECT id, date_of_joining, exit_date FROM employees WHERE id = ?', [req.session.user.employee_id]);
  const rows = await db.q('SELECT * FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ? ORDER BY att_date DESC', [
    emp.id, `${month}-01`, `${month}-${String(dim).padStart(2, '0')}`,
  ]);
  const m = (await svc.monthSummary(month, [emp]))[emp.id];
  res.render('me/attendance', { title: 'My Attendance', month, rows, m, dim, CODE: svc.ATT_CODE, rules: await svc.attRules() });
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
    "SELECT id FROM leave_requests WHERE employee_id = ? AND status IN ('pending','pending_manager','approved') AND from_date <= ? AND to_date >= ?", [empId, to, from]
  );
  if (overlap) {
    flash(req, 'error', 'You already have a leave request overlapping these dates.');
    return res.redirect('/me/leaves');
  }
  if (type.is_paid) {
    const bal = (await svc.leaveBalances(empId, Number(from.slice(0, 4)))).find((b) => b.id === type.id);
    if (bal && days > bal.available) {
      flash(req, 'error', `Insufficient ${type.name} balance (available ${bal.available}). Apply as Leave Without Pay instead.`);
      return res.redirect('/me/leaves');
    }
  }
  // approval: reporting manager first (if they have a login), then HR
  const emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
  const mgr = (await settings.get('leave_approval', 'manager_hr')) === 'manager_hr' ? await svc.managerOf(emp) : null;
  const id = await db.insert('leave_requests', {
    employee_id: empId, leave_type_id: type.id, from_date: from, to_date: to, days, half_day: half && from === to ? 1 : 0, reason: U.str(req.body.reason, 1000),
    status: mgr ? 'pending_manager' : 'pending', manager_emp_id: mgr ? mgr.id : null, manager_user_id: mgr ? mgr.user_id : null,
  });
  await svc.notifyLeaveApprover(id, req);
  flash(req, 'success', `Leave request for ${days} day(s) submitted${mgr ? ` to ${mgr.full_name} (reporting manager)` : ' to HR'}.`);
  res.redirect('/me/leaves');
}));

router.post('/me/leaves/:id/cancel', ah(async (req, res) => {
  await db.q("UPDATE leave_requests SET status = 'cancelled' WHERE id = ? AND employee_id = ? AND status IN ('pending','pending_manager')", [req.params.id, req.session.user.employee_id]);
  flash(req, 'success', 'Leave request cancelled.');
  res.redirect('/me/leaves');
}));

/* ---------- Team (reporting manager): approve leave, see today's attendance ---------- */

async function myTeam(req) {
  const me = await db.row('SELECT id, full_name FROM employees WHERE id = ?', [req.session.user.employee_id]);
  if (!me) return { me: null, team: [] };
  const team = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, a.status, a.check_in, a.check_out, a.late_min FROM employees e
     LEFT JOIN attendance a ON a.employee_id = e.id AND a.att_date = ? WHERE e.reporting_to = ? AND e.id <> ? AND e.status = 'active' ORDER BY e.full_name`,
    [U.ymd(), me.full_name, me.id]
  );
  return { me, team };
}

router.get('/me/team', ah(async (req, res) => {
  const { me, team } = await myTeam(req);
  const requests = await db.q(
    `SELECT r.*, t.name type_name, e.full_name, e.emp_code FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id JOIN employees e ON e.id = r.employee_id
     WHERE r.manager_emp_id = ? ORDER BY r.status = 'pending_manager' DESC, r.created_at DESC LIMIT 100`, [me ? me.id : 0]
  );
  res.render('me/team', { title: 'My Team', team, requests });
}));

router.post('/me/team/leave/:id', ah(async (req, res) => {
  const lr = await db.row(
    `SELECT r.*, t.name type_name, e.full_name, e.email, e.personal_email FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
     JOIN employees e ON e.id = r.employee_id WHERE r.id = ? AND r.manager_emp_id = ? AND r.status = 'pending_manager'`, [req.params.id, req.session.user.employee_id]
  );
  if (!lr) return res.redirect('/me/team');
  const note = U.str(req.body.note, 255) || null;
  if (req.body.action === 'approve') {
    await db.update('leave_requests', { status: 'pending', manager_note: note, manager_at: U.nowSql() }, lr.id);
    await svc.notifyLeaveApprover(lr.id, req);
    flash(req, 'success', `Approved – sent to HR for final approval.`);
  } else {
    await db.update('leave_requests', { status: 'rejected', manager_note: note, manager_at: U.nowSql(), reviewed_by: req.session.user.id, reviewed_at: U.nowSql(), review_note: note }, lr.id);
    mailer.queueTemplate('leave_status', [lr.email || lr.personal_email], {
      employee_name: lr.full_name, leave_type: lr.type_name, from_date: U.fdate(lr.from_date), to_date: U.fdate(lr.to_date), days: lr.days, status: 'rejected', note: note ? `Note from your manager: ${note}` : '',
    });
    flash(req, 'success', 'Leave request rejected.');
  }
  res.redirect('/me/team');
}));

router.get('/me/payslips', ah(async (req, res) => {
  const slips = await db.q(
    `SELECT p.*, r.month FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status = 'finalized' ORDER BY r.month DESC`,
    [req.session.user.employee_id]
  );
  res.render('me/payslips', { title: 'My Payslips', slips });
}));

module.exports = router;
