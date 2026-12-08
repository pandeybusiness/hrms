'use strict';
// Dashboards (employee / attendance), employee calendar with editing, organisation chart, probation.
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const svc = require('../services');
const settings = require('../settings');
const { ah, flash } = require('../middleware');

const ATT = { present: 'Present', absent: 'Absent', half_day: 'Half day', wfh: 'WFH', leave: 'Paid leave', lwp: 'LWP', holiday: 'Holiday', week_off: 'Week off' };
const ymOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthEnd = (ym) => `${ym}-${String(U.daysInMonth(ym)).padStart(2, '0')}`;
const lastMonths = (n) => { const out = []; const d = new Date(); d.setDate(1); for (let i = n - 1; i >= 0; i--) out.push(ymOf(new Date(d.getFullYear(), d.getMonth() - i, 1))); return out; };
const addMonths = (ymd, n) => { const d = U.parseDate(ymd); const t = new Date(d.getFullYear(), d.getMonth() + n, d.getDate()); return U.ymd(t); };

/* ---------------- Employee dashboard ---------------- */
router.get('/employees/dashboard', ah(async (req, res) => {
  const dept = U.intOrNull(req.query.dept);
  const dw = dept ? ' AND e.department_id = ' + Number(dept) : '';
  const today = U.ymd();
  const probM = Math.max(0, Number(await settings.get('probation_months', '6')) || 0);
  const emps = await db.q(`SELECT e.id, e.emp_code, e.full_name, e.designation, e.gender, e.status, e.date_of_joining, e.exit_date, e.dob, e.confirmation_date, e.department_id, d.name dept
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE 1 = 1 ${dw}`);
  const active = emps.filter((e) => e.status === 'active');
  const prevEnd = monthEnd(ymOf(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)));
  const wasActive = (e, d) => e.status !== 'onboarding' && e.date_of_joining && String(e.date_of_joining) <= d && (!e.exit_date || String(e.exit_date) > d);
  const prevActive = emps.filter((e) => wasActive(e, prevEnd)).length;
  const change = prevActive ? Math.round(((active.length - prevActive) / prevActive) * 1000) / 10 : null;
  const probDue = [], probSoon = [];
  if (probM) active.forEach((e) => {
    if (!e.date_of_joining || e.confirmation_date) return;
    const due = addMonths(String(e.date_of_joining), probM);
    const row = { ...e, due };
    if (due <= today) probDue.push(row); else if (due <= U.addDays(today, 30)) probSoon.push(row);
  });
  const notice = active.filter((e) => e.exit_date && String(e.exit_date) >= today);
  const byStatus = { active: 0, onboarding: 0, exited: 0, other: 0 };
  emps.forEach((e) => { byStatus[byStatus[e.status] !== undefined ? e.status : 'other']++; });
  const g = { Male: 0, Female: 0, Other: 0, 'Not set': 0 };
  active.forEach((e) => { const k = /^m/i.test(e.gender || '') ? 'Male' : /^f/i.test(e.gender || '') ? 'Female' : e.gender ? 'Other' : 'Not set'; g[k]++; });
  const deptMap = {};
  active.forEach((e) => { const k = e.dept || 'No department'; deptMap[k] = deptMap[k] || { label: k, value: 0, href: e.department_id ? `/employees?dept=${e.department_id}` : null }; deptMap[k].value++; });
  const months = lastMonths(6);
  const trend = months.map((m) => ({
    m, label: U.monthLabel(m).slice(0, 3),
    total: emps.filter((e) => wasActive(e, monthEnd(m))).length,
    joined: emps.filter((e) => e.status !== 'onboarding' && e.date_of_joining && String(e.date_of_joining).slice(0, 7) === m).length,
    left: emps.filter((e) => e.exit_date && String(e.exit_date).slice(0, 7) === m).length,
  }));
  const md = today.slice(5, 7);
  const birthdays = active.filter((e) => e.dob && String(e.dob).slice(5, 7) === md).sort((a, b) => String(a.dob).slice(8).localeCompare(String(b.dob).slice(8)));
  const anniv = active.filter((e) => e.date_of_joining && String(e.date_of_joining).slice(5, 7) === md && String(e.date_of_joining).slice(0, 4) < today.slice(0, 4));
  const departments = await db.q('SELECT id, name FROM departments ORDER BY name');
  res.render('insights/employees', {
    title: 'Employee Dashboard', dept, departments, active: active.length, change, probDue, probSoon, probM, notice, byStatus, total: emps.length, gender: g,
    deptRows: Object.values(deptMap).sort((a, b) => b.value - a.value), trend, birthdays, anniv,
    upcomingJoin: emps.filter((e) => e.status === 'onboarding' && e.date_of_joining && String(e.date_of_joining) >= today).length,
  });
}));

router.post('/employees/:id/confirm', ah(async (req, res) => {
  const e = await db.row('SELECT id, full_name FROM employees WHERE id = ?', [req.params.id]);
  if (e) {
    await db.q('UPDATE employees SET confirmation_date = ? WHERE id = ?', [U.dateOrNull(req.body.date) || U.ymd(), e.id]);
    flash(req, 'success', `${e.full_name} confirmed (probation complete).`);
  }
  res.redirect(req.get('referer') && /\/employees/.test(req.get('referer')) ? req.get('referer') : '/employees/dashboard');
}));

/* ---------------- Attendance dashboard ---------------- */
router.get('/attendance/dashboard', ah(async (req, res) => {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const date = U.dateOrNull(req.query.date) || U.ymd();
  const dept = U.intOrNull(req.query.dept);
  const emps = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, e.date_of_joining, e.exit_date, e.shift_id, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.status = 'active' ${dept ? 'AND e.department_id = ' + Number(dept) : ''} ORDER BY e.full_name`
  );
  const ids = emps.map((e) => e.id);
  const ms = ids.length ? await svc.monthSummary(month, emps) : {};
  const stat = { present: 0, absent: 0, half_day: 0, wfh: 0, leave: 0, holiday: 0, week_off: 0, unmarked: 0 };
  const avg = { '< 5 h': 0, '5 – 6 h': 0, '6 – 7 h': 0, '7 – 8 h': 0, '8 – 9 h': 0, '> 9 h': 0 };
  emps.forEach((e) => {
    const m = ms[e.id]; if (!m) return;
    stat.present += m.present; stat.absent += m.absent + m.lwp; stat.half_day += m.half_day; stat.wfh += m.wfh; stat.leave += m.leave;
    stat.holiday += m.holiday; stat.week_off += m.week_off; stat.unmarked += m.unmarked;
    const days = Object.values(m.days).filter((x) => x.work > 0);
    if (!days.length) return;
    const h = days.reduce((a, x) => a + x.work, 0) / days.length / 60;
    avg[h < 5 ? '< 5 h' : h < 6 ? '5 – 6 h' : h < 7 ? '6 – 7 h' : h < 8 ? '7 – 8 h' : h < 9 ? '8 – 9 h' : '> 9 h']++;
  });
  const day = ids.length ? await db.q('SELECT a.*, e.full_name, e.emp_code FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.att_date = ? AND a.employee_id IN (?)', [date, ids]) : [];
  const arr = { 'Before 9:00': 0, '9:00 – 9:30': 0, '9:30 – 10:00': 0, '10:00 – 10:30': 0, '10:30 – 11:00': 0, 'After 11:00': 0 };
  day.forEach((r) => {
    if (!r.check_in) return;
    const m = Number(r.check_in.slice(0, 2)) * 60 + Number(r.check_in.slice(3, 5));
    arr[m < 540 ? 'Before 9:00' : m < 570 ? '9:00 – 9:30' : m < 600 ? '9:30 – 10:00' : m < 630 ? '10:00 – 10:30' : m < 660 ? '10:30 – 11:00' : 'After 11:00']++;
  });
  const todayK = {
    total: emps.length, in: day.filter((r) => r.check_in).length, late: day.filter((r) => Number(r.late_min) > 0).length,
    leave: day.filter((r) => ['leave', 'lwp'].includes(r.status)).length, out: day.filter((r) => r.check_out).length,
  };
  todayK.notIn = Math.max(0, todayK.total - todayK.in - todayK.leave);
  // incomplete hours this week (Mon..yesterday)
  const t = U.parseDate(U.ymd());
  const mon = U.addDays(U.ymd(), -((t.getDay() + 6) % 7));
  const inc = ids.length ? await db.q(
    `SELECT a.employee_id, a.att_date, a.check_in, a.check_out, a.work_min FROM attendance a WHERE a.att_date >= ? AND a.att_date < ? AND a.employee_id IN (?) AND a.check_in IS NOT NULL`,
    [mon, U.ymd(), ids]
  ) : [];
  const incBy = {};
  for (const r of inc) {
    const rules = await svc.attRules(r.employee_id);
    if (!r.check_out || (rules.fullMin && Number(r.work_min || 0) < rules.fullMin)) incBy[r.employee_id] = (incBy[r.employee_id] || 0) + 1;
  }
  const incomplete = emps.filter((e) => incBy[e.id]).map((e) => ({ ...e, n: incBy[e.id] })).sort((a, b) => b.n - a.n);
  const late = day.filter((r) => Number(r.late_min) > 0).sort((a, b) => b.late_min - a.late_min);
  const departments = await db.q('SELECT id, name FROM departments ORDER BY name');
  res.render('insights/attendance', { title: 'Attendance Dashboard', month, date, dept, departments, stat, avg, arr, todayK, incomplete, late, isToday: date === U.ymd() });
}));

/* ---------------- Employee calendar ---------------- */
router.get('/attendance/calendar', ah(async (req, res) => {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month || '') ? req.query.month : U.ymd().slice(0, 7);
  const dept = U.intOrNull(req.query.dept);
  const shift = U.intOrNull(req.query.shift);
  const q = U.str(req.query.q, 80);
  const where = ["e.status IN ('active','exited')", '(e.date_of_joining IS NULL OR e.date_of_joining <= ?)', '(e.exit_date IS NULL OR e.exit_date >= ?)'];
  const p = [monthEnd(month), `${month}-01`];
  if (dept) { where.push('e.department_id = ?'); p.push(dept); }
  if (shift) { where.push('e.shift_id = ?'); p.push(shift); }
  if (q) { where.push('(e.full_name LIKE ? OR e.emp_code LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
  const emps = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, e.date_of_joining, e.exit_date, e.shift_id, d.name dept FROM employees e
     LEFT JOIN departments d ON d.id = e.department_id WHERE ${where.join(' AND ')} ORDER BY e.full_name`, p
  );
  const ms = emps.length ? await svc.monthSummary(month, emps) : {};
  const run = await db.row('SELECT status FROM payroll_runs WHERE month = ?', [month]);
  res.render('insights/calendar', {
    title: 'Employee Calendar', month, dept, shift, q, emps, ms, dim: U.daysInMonth(month), today: U.ymd(), ATT, locked: !!(run && run.status === 'finalized'),
    departments: await db.q('SELECT id, name FROM departments ORDER BY name'), shifts: await db.q('SELECT id, name FROM shifts WHERE active = 1 ORDER BY name'),
  });
}));

async function setDay(empId, date, status, cin, cout, note, by) {
  if (!status) { await db.q('DELETE FROM attendance WHERE employee_id = ? AND att_date = ?', [empId, date]); return; }
  const ev = svc.evalPunch(await svc.attRules(empId), cin, cout);
  await db.q(
    `INSERT INTO attendance (employee_id, att_date, status, check_in, check_out, note, late_min, work_min, source) VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), check_in = COALESCE(VALUES(check_in), check_in), check_out = COALESCE(VALUES(check_out), check_out),
       note = VALUES(note), late_min = IF(VALUES(check_in) IS NULL, late_min, VALUES(late_min)), work_min = IF(VALUES(check_in) IS NULL, work_min, VALUES(work_min)), source = VALUES(source)`,
    [empId, date, status, cin, cout, note || `Updated by ${by}`, ev.late_min, ev.work_min, 'admin']
  );
}
const tm = (v) => (/^\d{2}:\d{2}/.test(v || '') ? String(v).slice(0, 5) : null);
async function lockedMonth(date) { const r = await db.row('SELECT status FROM payroll_runs WHERE month = ?', [date.slice(0, 7)]); return !!(r && r.status === 'finalized'); }

router.post('/attendance/calendar/set', ah(async (req, res) => {
  const empId = U.intOrNull(req.body.employee_id), date = U.dateOrNull(req.body.date);
  const status = ATT[req.body.status] ? req.body.status : '';
  const back = `/attendance/calendar?month=${(date || U.ymd()).slice(0, 7)}${req.body.qs ? '&' + String(req.body.qs).replace(/^[?&]/, '') : ''}`;
  if (!empId || !date) return res.redirect(back);
  if (await lockedMonth(date)) { flash(req, 'error', 'Payroll for this month is finalized – attendance is locked.'); return res.redirect(back); }
  await setDay(empId, date, status, tm(req.body.check_in), tm(req.body.check_out), U.str(req.body.note, 255), req.session.user.name);
  flash(req, 'success', `Attendance updated for ${U.fdate(date)}.`);
  res.redirect(back);
}));

router.post('/attendance/calendar/bulk', ah(async (req, res) => {
  const ids = [].concat(req.body.emp || []).map((x) => parseInt(x, 10)).filter(Boolean);
  const from = U.dateOrNull(req.body.from), to = U.dateOrNull(req.body.to) || from;
  const status = ATT[req.body.status] ? req.body.status : req.body.status === 'clear' ? '' : null;
  const back = `/attendance/calendar?month=${(from || U.ymd()).slice(0, 7)}`;
  if (!ids.length || !from || !to || to < from || status === null) { flash(req, 'error', 'Select employees, a date range and a status.'); return res.redirect(back); }
  if (U.parseDate(to) - U.parseDate(from) > 62 * 864e5) { flash(req, 'error', 'Choose at most 2 months at a time.'); return res.redirect(back); }
  const skipOff = req.body.skip_off === '1';
  let n = 0;
  for (const id of ids) {
    const offs = skipOff ? await svc.weeklyOffs(id) : [];
    const hols = skipOff ? new Set((await db.q('SELECT hdate FROM holidays WHERE hdate BETWEEN ? AND ?', [from, to])).map((r) => r.hdate)) : new Set();
    for (let d = from; d <= to; d = U.addDays(d, 1)) {
      if (await lockedMonth(d)) continue;
      if (skipOff && (offs.includes(U.parseDate(d).getDay()) || hols.has(d))) continue;
      await setDay(id, d, status, tm(req.body.check_in), tm(req.body.check_out), U.str(req.body.note, 255), req.session.user.name);
      n++;
    }
  }
  flash(req, 'success', `${n} day(s) updated for ${ids.length} employee(s).`);
  res.redirect(back);
}));

/* ---------------- Organisation chart ---------------- */
router.get('/org-chart', ah(async (req, res) => {
  const dept = U.intOrNull(req.query.dept);
  const emps = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, e.reporting_to, e.department_id, d.name dept,
       (SELECT f.id FROM files f WHERE f.owner_type = 'employee' AND f.owner_id = e.id AND f.doc_type IN ('Passport size photo','Photo') AND f.mime LIKE 'image/%' ORDER BY f.created_at DESC LIMIT 1) photo
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.status = 'active' ORDER BY e.full_name`
  );
  const byName = {};
  emps.forEach((e) => { byName[String(e.full_name).trim().toLowerCase()] = e; e.kids = []; });
  const roots = [];
  emps.forEach((e) => {
    const m = e.reporting_to && byName[String(e.reporting_to).trim().toLowerCase()];
    if (m && m !== e) m.kids.push(e); else roots.push(e);
  });
  // break cycles: anything unreachable from a root becomes a root
  const seen = new Set();
  const walk = (n) => { if (seen.has(n.id)) return; seen.add(n.id); n.kids.forEach(walk); };
  roots.forEach(walk);
  emps.forEach((e) => { if (!seen.has(e.id)) { roots.push(e); walk(e); } });
  const count = (n, vis = new Set()) => { if (vis.has(n.id)) return 0; vis.add(n.id); n.total = n.kids.reduce((a, k) => a + 1 + count(k, vis), 0); return n.total; };
  roots.forEach((r) => count(r));
  let shown = roots.sort((a, b) => (b.total - a.total) || a.full_name.localeCompare(b.full_name));
  if (dept) {
    const keep = (n) => n.department_id === dept || n.kids.some(keep);
    const prune = (n) => ({ ...n, kids: n.kids.filter(keep).map(prune) });
    shown = shown.filter(keep).map(prune);
  }
  res.render('insights/orgchart', { title: 'Organization Chart', roots: shown, dept, departments: await db.q('SELECT id, name FROM departments ORDER BY name'), total: emps.length });
}));

module.exports = router;
