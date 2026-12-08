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
  res.render('app', { title: 'Attendance', ...(await appHead(req.session.user.employee_id)) });
}));

/** Name, role and photo for the app header. */
async function appHead(empId) {
  const emp = await db.row('SELECT e.full_name, e.emp_code, e.designation, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [empId]);
  return { emp: emp || {}, photoId: await svc.empPhotoId(empId) };
}

/** The employee's shift in a simple shape for the app / views. */
async function shiftInfo(empId) {
  const sh = await svc.shiftFor(empId);
  const t = (x) => String(x || '').slice(0, 5);
  return {
    id: sh.id, name: sh.name, type: sh.shift_type, start: t(sh.start_time), end: t(sh.end_time), grace: Number(sh.grace_minutes || 0),
    full_h: Number(sh.full_day_hours || 0), half_h: Number(sh.half_day_hours || 0), minutes: svc.shiftMinutes(sh), offs: svc.parseOffs(sh.weekly_off),
    early: Number(sh.early_in_minutes ?? 120), missedOut: sh.missed_out || 'present', color: sh.color || '#0b74de',
  };
}

async function todayPayload(empId) {
  const emp = await db.row('SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [empId]);
  const rules = await svc.punchRules(emp);
  let today = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [empId, U.ymd()]);
  const shift = await shiftInfo(empId);
  // night shift still running from yesterday
  if (!(today && today.check_in) && shift.end <= shift.start) {
    const y = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ? AND check_in IS NOT NULL AND check_out IS NULL', [empId, U.addDays(U.ymd(), -1)]);
    if (y) today = y;
  }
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
    shift,
    // an earlier day with check-in but no check-out (warning so the employee can regularize it)
    missedOut: await db.row(
      `SELECT a.att_date, a.check_in FROM attendance a WHERE a.employee_id = ? AND a.att_date < ? AND a.att_date >= ? AND a.check_in IS NOT NULL AND a.check_out IS NULL AND a.id <> ?
         AND NOT EXISTS (SELECT 1 FROM att_regularizations g WHERE g.employee_id = a.employee_id AND g.att_date = a.att_date AND g.status IN ('pending','pending_manager','approved'))
       ORDER BY a.att_date DESC LIMIT 1`,
      [empId, U.ymd(), U.addDays(U.ymd(), -7), today ? today.id : 0]),
    serverTime: U.nowSql(),
  };
}

router.get('/api/me/today', ah(async (req, res) => {
  res.json(await todayPayload(req.session.user.employee_id));
}));

const lastPunch = new Map(); // employee id -> time of last punch request (blocks double taps / scripted spam)
router.post('/api/me/punch', ah(async (req, res) => {
  const eid = req.session.user.employee_id;
  if (Date.now() - (lastPunch.get(eid) || 0) < 4000) return res.status(429).json({ ok: false, message: 'Please wait a few seconds and try again.' });
  lastPunch.set(eid, Date.now());
  const type = req.body.type === 'out' ? 'out' : 'in';
  const r = await svc.punch(req.session.user.employee_id, {
    type, lat: U.numOrNull(req.body.lat), lng: U.numOrNull(req.body.lng), accuracy: U.numOrNull(req.body.accuracy), source: req.body.source === 'web' ? 'web' : 'app',
    ip: req.ip, device: req.get('user-agent'),
  });
  res.status(r.ok ? 200 : 422).json({ ...r, state: await todayPayload(req.session.user.employee_id) });
}));

/* ---------- App: month calendar + regularization ---------- */

async function monthPayload(empId, monthQ) {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(monthQ || '') ? monthQ : U.ymd().slice(0, 7);
  const emp = await db.row('SELECT id, date_of_joining, exit_date FROM employees WHERE id = ?', [empId]);
  const dim = U.daysInMonth(month);
  const m = (await svc.monthSummary(month, [emp]))[emp.id];
  const st = await settings.all();
  const regDays = Math.max(1, Number(st.regularize_days || 30) || 30);
  const today = U.ymd();
  const minDate = U.addDays(today, -regDays);
  const run = await db.row('SELECT status FROM payroll_runs WHERE month = ?', [month]);
  const locked = !!(run && run.status === 'finalized');
  const regs = await db.q(
    `SELECT id, att_date, req_in, req_out, req_status, reason, status, manager_note, review_note, created_at FROM att_regularizations
     WHERE employee_id = ? ORDER BY created_at DESC LIMIT 60`, [emp.id]
  );
  const regBy = {};
  regs.forEach((r) => { if (r.att_date.slice(0, 7) === month && !regBy[r.att_date]) regBy[r.att_date] = r; });
  const notes = {};
  (await db.q('SELECT att_date, note, source FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ?', [emp.id, `${month}-01`, `${month}-${String(dim).padStart(2, '0')}`]))
    .forEach((r) => { notes[r.att_date] = r.note || ''; });
  const doj = emp.date_of_joining ? String(emp.date_of_joining) : '';
  const days = [];
  for (let d = 1; d <= dim; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const x = m.days[d];
    const rg = regBy[date];
    days.push({
      d, date, st: x.st, in: x.in, out: x.out, work: x.work, late: x.late, note: notes[date] || '',
      reg: rg ? { status: rg.status, req_status: rg.req_status } : null,
      can: !locked && date <= today && date >= minDate && (!doj || date >= doj) && !(rg && ['pending', 'pending_manager'].includes(rg.status)),
    });
  }
  return {
    ok: true, month, label: U.monthLabel(month), dim, first: U.parseDate(`${month}-01`).getDay(), today, locked, regDays,
    sum: {
      present: m.present + m.wfh, half_day: m.half_day, leave: m.leave, absent: m.absent + m.lwp + m.unmarkedLop, late: m.late,
      work_min: m.work_min, lop: m.lop, paid: m.paidDays, holiday: m.holiday, week_off: m.week_off, latePenalty: m.latePenalty, note: m.note,
    },
    rules: await (async () => { const si = await shiftInfo(empId); return { shift: si.name, shift_start: si.start, shift_end: si.end, grace: si.grace, late_per_half: Number(st.late_per_halfday || 0), full_h: si.full_h }; })(),
    statuses: svc.REG_STATUS,
    regs: regs.slice(0, 15),
  };
}

router.get('/api/me/month', ah(async (req, res) => {
  res.json(await monthPayload(req.session.user.employee_id, req.query.month));
}));

router.post('/api/me/regularize', ah(async (req, res) => {
  const r = await svc.createReg(req.session.user.employee_id, req.body, req);
  res.status(r.ok ? 200 : 422).json(r);
}));

router.post('/api/me/regularize/:id/cancel', ah(async (req, res) => {
  const n = await db.q("UPDATE att_regularizations SET status = 'cancelled' WHERE id = ? AND employee_id = ? AND status IN ('pending','pending_manager')", [req.params.id, req.session.user.employee_id]);
  res.json({ ok: n.affectedRows > 0, message: n.affectedRows ? 'Request cancelled.' : 'This request can no longer be cancelled.' });
}));

router.post('/me/regularize', ah(async (req, res) => {
  const r = await svc.createReg(req.session.user.employee_id, req.body, req);
  flash(req, r.ok ? 'success' : 'error', r.message);
  res.redirect(`/me/attendance?month=${String(req.body.att_date || '').slice(0, 7)}`);
}));

router.post('/me/regularize/:id/cancel', ah(async (req, res) => {
  await db.q("UPDATE att_regularizations SET status = 'cancelled' WHERE id = ? AND employee_id = ? AND status IN ('pending','pending_manager')", [req.params.id, req.session.user.employee_id]);
  flash(req, 'success', 'Regularization request cancelled.');
  res.redirect('/me/attendance');
}));

router.get('/me/attendance', ah(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const dim = U.daysInMonth(month);
  const emp = await db.row('SELECT id, date_of_joining, exit_date FROM employees WHERE id = ?', [req.session.user.employee_id]);
  const rows = await db.q('SELECT * FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ? ORDER BY att_date DESC', [
    emp.id, `${month}-01`, `${month}-${String(dim).padStart(2, '0')}`,
  ]);
  const m = (await svc.monthSummary(month, [emp]))[emp.id];
  const regs = await db.q('SELECT * FROM att_regularizations WHERE employee_id = ? ORDER BY created_at DESC LIMIT 30', [emp.id]);
  const regBy = {};
  regs.forEach((r) => { if (!regBy[r.att_date]) regBy[r.att_date] = r; });
  const today = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, U.ymd()]);
  const run = await db.row('SELECT status FROM payroll_runs WHERE month = ?', [month]);
  res.render('me/attendance', {
    ...(await appHead(emp.id)), today, regBy, locked: !!(run && run.status === 'finalized'),
    s2: await (async () => { const si = await shiftInfo(emp.id); return { ...(await settings.all()), shift_start: si.start, shift_end: si.end, grace_minutes: si.grace, full_day_hours: si.full_h, shift_name: si.name }; })(),
    title: 'My Attendance', month, rows, m, dim, CODE: svc.ATT_CODE, rules: await svc.attRules(emp.id), regs, REG_STATUS: svc.REG_STATUS,
    regDays: Number(await settings.get('regularize_days', '30')) || 30, prefill: U.dateOrNull(req.query.date),
  });
}));

router.get('/me/leaves', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const balances = await svc.leaveBalances(empId, new Date().getFullYear());
  const requests = await db.q(
    `SELECT r.*, t.name type_name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.employee_id = ? ORDER BY r.created_at DESC LIMIT 100`, [empId]
  );
  res.render('me/leaves', { title: 'My Leaves', balances, requests });
}));

/** Validate and create a leave request. Returns { ok, message }. */
async function applyLeave(empId, body, req) {
  const typeId = U.intOrNull(body.leave_type_id);
  const from = U.dateOrNull(body.from_date);
  const to = U.dateOrNull(body.to_date) || from;
  const half = body.half_day && body.half_day !== '0' ? 1 : 0;
  const type = typeId ? await db.row('SELECT * FROM leave_types WHERE id = ? AND active = 1', [typeId]) : null;
  if (!type || !from || !to || to < from) return { ok: false, message: 'Select a leave type and a valid date range.' };
  const days = await svc.leaveDays(from, to, half && from === to, empId);
  if (days <= 0) return { ok: false, message: 'The selected dates are holidays / weekly offs.' };
  const overlap = await db.row(
    "SELECT id FROM leave_requests WHERE employee_id = ? AND status IN ('pending','pending_manager','approved') AND from_date <= ? AND to_date >= ?", [empId, to, from]
  );
  if (overlap) return { ok: false, message: 'You already have a leave request overlapping these dates.' };
  if (type.is_paid) {
    const bal = (await svc.leaveBalances(empId, Number(from.slice(0, 4)))).find((x) => x.id === type.id);
    if (bal && days > bal.available) return { ok: false, message: `Insufficient ${type.name} balance (available ${bal.available}). Apply as Leave Without Pay instead.` };
  }
  // approval: reporting manager first (if they have a login), then HR
  const emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
  const mgr = (await settings.get('leave_approval', 'manager_hr')) === 'manager_hr' ? await svc.managerOf(emp) : null;
  const id = await db.insert('leave_requests', {
    employee_id: empId, leave_type_id: type.id, from_date: from, to_date: to, days, half_day: half && from === to ? 1 : 0, reason: U.str(body.reason, 1000),
    status: mgr ? 'pending_manager' : 'pending', manager_emp_id: mgr ? mgr.id : null, manager_user_id: mgr ? mgr.user_id : null,
  });
  await svc.notifyLeaveApprover(id, req);
  return { ok: true, message: `Leave request for ${days} day(s) submitted${mgr ? ` to ${mgr.full_name} (reporting manager)` : ' to HR'}.` };
}

router.post('/me/leaves', ah(async (req, res) => {
  const r = await applyLeave(req.session.user.employee_id, req.body, req);
  flash(req, r.ok ? 'success' : 'error', r.message);
  res.redirect('/me/leaves');
}));

/* app: leaves */
router.get('/app/leaves', ah(async (req, res) => {
  if (!req.session.user.employee_id) return res.redirect('/app');
  res.render('app_leaves', { title: 'Leaves', ...(await appHead(req.session.user.employee_id)) });
}));

router.get('/api/me/leaves', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const balances = await svc.leaveBalances(empId, new Date().getFullYear());
  const requests = await db.q(
    `SELECT r.id, r.from_date, r.to_date, r.days, r.half_day, r.reason, r.status, r.manager_note, r.review_note, r.created_at, t.name type_name, t.code type_code, t.is_paid
     FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.employee_id = ? ORDER BY r.from_date DESC, r.id DESC LIMIT 100`, [empId]
  );
  res.json({
    ok: true, today: U.ymd(),
    balances: balances.map((x) => ({ id: x.id, name: x.name, code: x.code, is_paid: !!x.is_paid, total: x.total, used: x.used, pending: x.pending, available: x.available })),
    requests,
  });
}));

router.get('/api/me/leave-days', ah(async (req, res) => {
  const from = U.dateOrNull(req.query.from);
  const to = U.dateOrNull(req.query.to) || from;
  if (!from || to < from) return res.json({ ok: false, days: 0 });
  res.json({ ok: true, days: await svc.leaveDays(from, to, req.query.half === '1' && from === to, req.session.user.employee_id) });
}));

router.post('/api/me/leaves', ah(async (req, res) => {
  const r = await applyLeave(req.session.user.employee_id, req.body, req);
  res.status(r.ok ? 200 : 422).json(r);
}));

router.post('/api/me/leaves/:id/cancel', ah(async (req, res) => {
  const n = await db.q("UPDATE leave_requests SET status = 'cancelled' WHERE id = ? AND employee_id = ? AND status IN ('pending','pending_manager')", [req.params.id, req.session.user.employee_id]);
  res.json({ ok: n.affectedRows > 0, message: n.affectedRows ? 'Leave request cancelled.' : 'This request can no longer be cancelled.' });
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
  const regs = await db.q(
    `SELECT g.*, e.full_name, e.emp_code FROM att_regularizations g JOIN employees e ON e.id = g.employee_id
     WHERE g.manager_emp_id = ? AND g.status <> 'cancelled' ORDER BY g.status = 'pending_manager' DESC, g.created_at DESC LIMIT 60`, [me ? me.id : 0]
  );
  res.render('me/team', { title: 'My Team', team, requests, regs, REG_STATUS: svc.REG_STATUS });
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

router.post('/me/team/reg/:id', ah(async (req, res) => {
  const r = await db.row("SELECT * FROM att_regularizations WHERE id = ? AND manager_emp_id = ? AND status = 'pending_manager'", [req.params.id, req.session.user.employee_id]);
  if (!r) return res.redirect('/me/team');
  const note = U.str(req.body.note, 255) || null;
  if (req.body.action === 'approve') {
    await db.update('att_regularizations', { status: 'pending', manager_note: note, manager_at: U.nowSql() }, r.id);
    await svc.notifyRegApprover(r.id, req);
    flash(req, 'success', 'Regularization approved – sent to HR for final approval.');
  } else {
    await db.update('att_regularizations', { status: 'rejected', manager_note: note, manager_at: U.nowSql(), reviewed_by: req.session.user.id, reviewed_at: U.nowSql(), review_note: note }, r.id);
    await svc.regDecisionMail(r, 'rejected', note);
    flash(req, 'success', 'Regularization rejected.');
  }
  res.redirect('/me/team');
}));

/* app: payslips + profile (mobile layout, same data as /me/payslips and /profile) */
router.get('/app/payslips', ah(async (req, res) => {
  if (!req.session.user.employee_id) return res.redirect('/me/payslips');
  const slips = await db.q(
    `SELECT p.id, p.paid_days, p.gross, p.total_deductions, p.net_pay, r.month FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
     WHERE p.employee_id = ? AND r.status = 'finalized' ORDER BY r.month DESC`, [req.session.user.employee_id]
  );
  res.render('app_payslips', { title: 'Payslips', slips, ...(await appHead(req.session.user.employee_id)) });
}));

router.get('/app/profile', ah(async (req, res) => {
  if (!req.session.user.employee_id) return res.redirect('/profile');
  const emp = await db.row('SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [req.session.user.employee_id]);
  const shift = await shiftInfo(req.session.user.employee_id).catch(() => null);
  res.render('app_profile', { title: 'Profile', full: emp || {}, shift, ...(await appHead(req.session.user.employee_id)) });
}));

router.get('/me/payslips', ah(async (req, res) => {
  const slips = await db.q(
    `SELECT p.*, r.month FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status = 'finalized' ORDER BY r.month DESC`,
    [req.session.user.employee_id]
  );
  res.render('me/payslips', { title: 'My Payslips', slips });
}));

module.exports = router;
