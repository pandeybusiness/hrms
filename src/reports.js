'use strict';
// HR reports: each report declares its filters and returns { cols, rows, totals?, kpis?, note? }.
// cols: [{ label, num?, w? }]; rows: arrays of plain values (numbers stay numbers for Excel).
const db = require('./db');
const U = require('./util');
const svc = require('./services');
const settings = require('./settings');

const hrs = (m) => U.round2((Number(m) || 0) / 60);
const t5 = (t) => (t ? String(t).slice(0, 5) : '');
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ST = { present: 'Present', absent: 'Absent', half_day: 'Half day', wfh: 'WFH', leave: 'Leave', lwp: 'LWP', holiday: 'Holiday', week_off: 'Week off', unmarked: 'Not marked' };
const label = (s) => ST[s] || (s ? String(s).replace(/_/g, ' ') : '');
const sum = (rows, i) => U.round2(rows.reduce((a, r) => a + (Number(r[i]) || 0), 0));

/* ---------- filter parsing ---------- */
function parse(q) {
  const today = U.ymd();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q.month || '') ? q.month : today.slice(0, 7);
  let from = U.dateOrNull(q.from) || `${today.slice(0, 7)}-01`;
  let to = U.dateOrNull(q.to) || today;
  if (to < from) [from, to] = [to, from];
  if (U.parseDate(to) - U.parseDate(from) > 370 * 864e5) from = U.addDays(to, -370);
  const year = Number(q.year) >= 2000 && Number(q.year) <= 2100 ? Number(q.year) : new Date().getFullYear();
  return {
    month, from, to, year, emp: U.intOrNull(q.emp), dept: U.intOrNull(q.dept),
    estatus: ['working', 'active', 'all'].includes(q.estatus) ? q.estatus : 'working',
    lstatus: ['approved', 'pending', 'rejected', 'cancelled', 'all'].includes(q.lstatus) ? q.lstatus : 'all',
  };
}

/** Employees in scope for a period (joined before it ends, not exited before it starts). */
async function scopeEmps(f, start, end) {
  const where = [], p = [];
  if (f.estatus === 'active') where.push("e.status = 'active'");
  else if (f.estatus === 'working') {
    where.push("e.status <> 'onboarding'");
    if (start && end) { where.push('(e.date_of_joining IS NULL OR e.date_of_joining <= ?)', '(e.exit_date IS NULL OR e.exit_date >= ?)'); p.push(end, start); }
  }
  if (f.emp) { where.push('e.id = ?'); p.push(f.emp); }
  if (f.dept) { where.push('e.department_id = ?'); p.push(f.dept); }
  return db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.designation, e.date_of_joining, e.exit_date, e.status, e.reporting_to, d.name dept
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.emp_code`, p
  );
}
const empCols = [{ label: 'Emp ID', w: 11 }, { label: 'Name', w: 24 }, { label: 'Department', w: 16 }];
const empVals = (e) => [e.emp_code, e.full_name, e.dept || ''];
function empWhere(f, alias = 'e') {
  const w = [], p = [];
  if (f.emp) { w.push(`${alias}.id = ?`); p.push(f.emp); }
  if (f.dept) { w.push(`${alias}.department_id = ?`); p.push(f.dept); }
  if (f.estatus === 'active') w.push(`${alias}.status = 'active'`);
  return { w, p };
}
function monthsIn(from, to) {
  const out = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7);) {
    out.push(m);
    const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1);
    m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  return out;
}
/** Day-wise status (incl. holidays / week offs / not marked) for a date range, via the month summaries. */
async function dayGrid(emps, from, to) {
  const out = {}; // empId -> [{date, st, in, out, work, late}]
  for (const ym of monthsIn(from, to)) {
    const ms = await svc.monthSummary(ym, emps);
    for (const e of emps) {
      const m = ms[e.id];
      if (!m) continue;
      Object.keys(m.days).forEach((d) => {
        const date = `${ym}-${String(d).padStart(2, '0')}`;
        if (date < from || date > to) return;
        (out[e.id] = out[e.id] || []).push({ date, ...m.days[d] });
      });
    }
  }
  return out;
}

/* ---------- report definitions ---------- */
const R = {};

R.att_summary = {
  group: 'Attendance', title: 'Monthly attendance summary', filters: ['month', 'dept', 'emp', 'estatus'],
  desc: 'Present, half days, leave, absent, late marks, hours and LOP / paid days for every employee.',
  async run(f) {
    const dim = U.daysInMonth(f.month);
    const emps = await scopeEmps(f, `${f.month}-01`, `${f.month}-${String(dim).padStart(2, '0')}`);
    const ms = await svc.monthSummary(f.month, emps);
    const cols = [...empCols, { label: 'Designation', w: 20 }, ...['Present', 'WFH', 'Half day', 'Paid leave', 'LWP', 'Absent', 'Not marked', 'Holidays', 'Week off', 'Late marks', 'Late cut (days)', 'Hours worked', 'Avg hrs/day', 'LOP days', 'Paid days'].map((l) => ({ label: l, num: true }))];
    const rows = emps.map((e) => {
      const m = ms[e.id];
      const worked = m.present + m.wfh + m.half_day;
      return [...empVals(e), e.designation || '', m.present, m.wfh, m.half_day, m.leave, m.lwp, m.absent, m.unmarked, m.holiday, m.week_off, m.late, m.latePenalty,
        hrs(m.work_min), worked ? U.round2(m.work_min / 60 / worked) : 0, m.lop, m.paidDays];
    });
    const totals = ['Total', '', '', ''].concat(cols.slice(4).map((c, i) => (i === 13 ? '' : sum(rows, i + 4))));
    const r = rows.length;
    return {
      cols, rows, totals,
      kpis: r ? [['Employees', r], ['Present days', sum(rows, 4) + sum(rows, 5)], ['Late marks', sum(rows, 13)], ['Absent + not marked', sum(rows, 9) + sum(rows, 10)], ['LOP days', sum(rows, 17)], ['Hours worked', sum(rows, 15)]] : [],
    };
  },
};

R.att_register = {
  group: 'Attendance', title: 'Attendance register (muster roll)', filters: ['month', 'dept', 'emp', 'estatus'],
  desc: 'Day-wise grid: P, A, HD, L, WO, H for every employee with totals – the classic muster roll.',
  async run(f) {
    const dim = U.daysInMonth(f.month);
    const emps = await scopeEmps(f, `${f.month}-01`, `${f.month}-${String(dim).padStart(2, '0')}`);
    const ms = await svc.monthSummary(f.month, emps);
    const days = [];
    for (let d = 1; d <= dim; d++) days.push({ label: `${d} ${DOW[U.parseDate(`${f.month}-${String(d).padStart(2, '0')}`).getDay()].slice(0, 2)}`, w: 5, center: true });
    const cols = [...empCols, ...days, ...['P', 'HD', 'L', 'A', 'Late', 'LOP', 'Paid'].map((l) => ({ label: l, num: true, w: 7 }))];
    const rows = emps.map((e) => {
      const m = ms[e.id];
      const cells = [];
      for (let d = 1; d <= dim; d++) { const x = m.days[d]; cells.push(x.st && x.st !== 'na' ? (svc.ATT_CODE[x.st] || '') + (x.late ? '*' : '') : ''); }
      return [...empVals(e), ...cells, m.present + m.wfh, m.half_day, m.leave, m.absent + m.lwp + m.unmarkedLop, m.late, m.lop, m.paidDays];
    });
    return { cols, rows, wide: true, note: 'P Present · WFH · HD Half day · L Paid leave · LWP · A Absent · H Holiday · WO Week off · – Not marked · * Late' };
  },
};

R.att_daily = {
  group: 'Attendance', title: 'Daily punch log', filters: ['range', 'dept', 'emp', 'estatus'],
  desc: 'Every check-in / check-out with worked hours, late minutes, location and source.',
  async run(f) {
    const { w, p } = empWhere(f);
    const rows = await db.q(
      `SELECT a.*, e.emp_code, e.full_name, d.name dept FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
       WHERE a.att_date BETWEEN ? AND ? ${w.length ? 'AND ' + w.join(' AND ') : ''} ORDER BY a.att_date DESC, e.emp_code LIMIT 20000`, [f.from, f.to, ...p]
    );
    const cols = [{ label: 'Date', w: 12 }, { label: 'Day', w: 6 }, ...empCols, { label: 'Status', w: 11 }, { label: 'Check in', w: 9 }, { label: 'Check out', w: 9 },
      { label: 'Hours', num: true, w: 8 }, { label: 'Late (min)', num: true, w: 9 }, { label: 'In location', w: 18 }, { label: 'Out location', w: 18 }, { label: 'Source', w: 10 }, { label: 'Note', w: 30 }];
    const out = rows.map((r) => [U.fdate(r.att_date), DOW[U.parseDate(r.att_date).getDay()], r.emp_code, r.full_name, r.dept || '', label(r.status), t5(r.check_in), t5(r.check_out),
      r.work_min ? hrs(r.work_min) : '', Number(r.late_min) || '', r.in_location || '', r.out_location || '', r.source || '', r.note || '']);
    return { cols, rows: out, kpis: [['Records', out.length], ['Late check-ins', rows.filter((r) => Number(r.late_min) > 0).length], ['Missing check-out', rows.filter((r) => r.check_in && !r.check_out && r.att_date < U.ymd()).length]] };
  },
};

R.att_late = {
  group: 'Attendance', title: 'Late coming report', filters: ['range', 'dept', 'emp', 'estatus'],
  desc: 'How often and how late each employee came, with the dates – and the salary cut it causes.',
  async run(f) {
    const { w, p } = empWhere(f);
    const rows = await db.q(
      `SELECT a.employee_id, a.att_date, a.check_in, a.late_min, e.emp_code, e.full_name, d.name dept FROM attendance a JOIN employees e ON e.id = a.employee_id
       LEFT JOIN departments d ON d.id = e.department_id WHERE a.att_date BETWEEN ? AND ? AND a.late_min > 0 AND a.status IN ('present','half_day','wfh')
       ${w.length ? 'AND ' + w.join(' AND ') : ''} ORDER BY e.emp_code, a.att_date`, [f.from, f.to, ...p]
    );
    const per = Number(await settings.get('late_per_halfday', '0')) || 0;
    const by = {};
    rows.forEach((r) => { (by[r.employee_id] = by[r.employee_id] || { e: r, list: [] }).list.push(r); });
    const cols = [...empCols, { label: 'Late days', num: true }, { label: 'Total late (min)', num: true }, { label: 'Avg late (min)', num: true }, { label: 'Max late (min)', num: true },
      { label: 'Salary cut (days)', num: true }, { label: 'Dates (check-in time)', w: 60 }];
    const out = Object.values(by).map(({ e, list }) => {
      const tot = list.reduce((a, r) => a + Number(r.late_min), 0);
      return [e.emp_code, e.full_name, e.dept || '', list.length, tot, Math.round(tot / list.length), Math.max(...list.map((r) => Number(r.late_min))),
        per ? Math.floor(list.length / per) * 0.5 : 0, list.map((r) => `${U.fdate(r.att_date).slice(0, 6)} (${t5(r.check_in)})`).join(', ')];
    }).sort((a, b) => b[3] - a[3]);
    return {
      cols, rows: out, totals: ['Total', '', '', sum(out, 3), sum(out, 4), '', '', sum(out, 7), ''],
      kpis: [['Employees late', out.length], ['Late check-ins', rows.length], ['Total late hours', hrs(sum(out, 4))]],
      note: per ? `Rule: every ${per} late marks in a month = ½ day salary cut (counted per month in payroll; shown here for the selected range).` : 'No late-mark salary cut is configured.',
    };
  },
};

R.att_absent = {
  group: 'Attendance', title: 'Absent & not-marked report', filters: ['range', 'dept', 'emp', 'estatus'],
  desc: 'Working days with absent, LWP, half day or no attendance at all – the days that cut salary.',
  async run(f) {
    const emps = await scopeEmps(f, f.from, f.to);
    const grid = await dayGrid(emps, f.from, f.to);
    const want = { absent: 1, lwp: 1, unmarked: 1, half_day: 1 };
    const cols = [{ label: 'Date', w: 12 }, { label: 'Day', w: 6 }, ...empCols, { label: 'Status', w: 12 }, { label: 'Check in', w: 9 }, { label: 'Check out', w: 9 }, { label: 'LOP', num: true }];
    const rows = [];
    emps.forEach((e) => (grid[e.id] || []).forEach((x) => {
      if (want[x.st]) rows.push([U.fdate(x.date), DOW[U.parseDate(x.date).getDay()], ...empVals(e), label(x.st), x.in, x.out, x.st === 'half_day' ? 0.5 : 1]);
    }));
    const c = (s) => rows.filter((r) => r[5] === label(s)).length;
    return { cols, rows, totals: ['Total', '', '', '', '', '', '', '', sum(rows, 8)], kpis: [['Absent', c('absent')], ['Not marked', c('unmarked')], ['LWP', c('lwp')], ['Half days', c('half_day')]],
      note: 'Not marked = a past working day with no check-in, leave or manual mark. These count as absent in payroll when that setting is on.' };
  },
};

R.att_hours = {
  group: 'Attendance', title: 'Working hours & overtime', filters: ['range', 'dept', 'emp', 'estatus'],
  desc: 'Total and average hours per employee, short-hour days and extra time beyond a full day.',
  async run(f) {
    const { w, p } = empWhere(f);
    const full = (Number(await settings.get('full_day_hours', '8')) || 8) * 60;
    const rows = await db.q(
      `SELECT a.employee_id, a.work_min, e.emp_code, e.full_name, d.name dept FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
       WHERE a.att_date BETWEEN ? AND ? AND a.work_min > 0 ${w.length ? 'AND ' + w.join(' AND ') : ''} ORDER BY e.emp_code`, [f.from, f.to, ...p]
    );
    const by = {};
    rows.forEach((r) => { (by[r.employee_id] = by[r.employee_id] || { e: r, m: [] }).m.push(Number(r.work_min)); });
    const cols = [...empCols, { label: 'Days with punches', num: true }, { label: 'Total hours', num: true }, { label: 'Avg hrs/day', num: true }, { label: `Short days (< ${full / 60}h)`, num: true },
      { label: 'Short hours', num: true }, { label: 'Extra hours (> full day)', num: true }, { label: 'Longest day (h)', num: true }];
    const out = Object.values(by).map(({ e, m }) => {
      const tot = m.reduce((a, x) => a + x, 0);
      return [e.emp_code, e.full_name, e.dept || '', m.length, hrs(tot), U.round2(tot / 60 / m.length), m.filter((x) => x < full).length,
        hrs(m.reduce((a, x) => a + Math.max(0, full - x), 0)), hrs(m.reduce((a, x) => a + Math.max(0, x - full), 0)), hrs(Math.max(...m))];
    });
    return { cols, rows: out, totals: ['Total', '', '', sum(out, 3), sum(out, 4), '', sum(out, 6), sum(out, 7), sum(out, 8), ''],
      kpis: [['Employees', out.length], ['Total hours', sum(out, 4)], ['Extra hours', sum(out, 8)], ['Short hours', sum(out, 7)]] };
  },
};

R.att_missed = {
  group: 'Attendance', title: 'Missed check-out', filters: ['range', 'dept', 'emp', 'estatus'],
  desc: 'Days where the employee checked in but never checked out (hours not counted).',
  async run(f) {
    const { w, p } = empWhere(f);
    const rows = await db.q(
      `SELECT a.att_date, a.check_in, a.status, a.in_location, e.emp_code, e.full_name, e.reporting_to mgr_name, d.name dept,
         (SELECT g.status FROM att_regularizations g WHERE g.employee_id = a.employee_id AND g.att_date = a.att_date ORDER BY g.id DESC LIMIT 1) reg
       FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
       WHERE a.att_date BETWEEN ? AND ? AND a.att_date < ? AND a.check_in IS NOT NULL AND a.check_out IS NULL ${w.length ? 'AND ' + w.join(' AND ') : ''} ORDER BY a.att_date DESC`,
      [f.from, f.to, U.ymd(), ...p]
    );
    const cols = [{ label: 'Date', w: 12 }, ...empCols, { label: 'Check in', w: 9 }, { label: 'Status', w: 10 }, { label: 'Location', w: 18 }, { label: 'Reporting to', w: 18 }, { label: 'Regularization', w: 14 }];
    return { cols, rows: rows.map((r) => [U.fdate(r.att_date), r.emp_code, r.full_name, r.dept || '', t5(r.check_in), label(r.status), r.in_location || '', r.mgr_name || '', r.reg ? r.reg.replace(/_/g, ' ') : 'Not requested']) };
  },
};

R.att_regularization = {
  group: 'Attendance', title: 'Regularization requests', filters: ['range', 'dept', 'emp', 'lstatus'],
  desc: 'All attendance corrections in the period with requested times, reason and approval trail.',
  async run(f) {
    const { w, p } = empWhere(f);
    if (f.lstatus !== 'all') { w.push(f.lstatus === 'pending' ? "g.status IN ('pending','pending_manager')" : 'g.status = ?'); if (f.lstatus !== 'pending') p.push(f.lstatus); }
    const rows = await db.q(
      `SELECT g.*, e.emp_code, e.full_name, d.name dept, m.full_name mgr, u.name reviewer FROM att_regularizations g JOIN employees e ON e.id = g.employee_id
       LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = g.manager_emp_id LEFT JOIN users u ON u.id = g.reviewed_by
       WHERE g.att_date BETWEEN ? AND ? ${w.length ? 'AND ' + w.join(' AND ') : ''} ORDER BY g.att_date DESC`, [f.from, f.to, ...p]
    );
    const cols = [{ label: 'Date', w: 12 }, ...empCols, { label: 'Was', w: 10 }, { label: 'Requested', w: 22 }, { label: 'In', w: 7 }, { label: 'Out', w: 7 }, { label: 'Reason', w: 34 },
      { label: 'Status', w: 12 }, { label: 'Manager', w: 18 }, { label: 'Manager note', w: 20 }, { label: 'HR', w: 14 }, { label: 'HR note', w: 20 }, { label: 'Requested on', w: 12 }];
    return { cols, rows: rows.map((r) => [U.fdate(r.att_date), r.emp_code, r.full_name, r.dept || '', label(r.prev_status) || 'Nothing', svc.REG_STATUS[r.req_status] || r.req_status, t5(r.req_in), t5(r.req_out),
      r.reason || '', r.status.replace(/_/g, ' '), r.mgr || '', r.manager_note || '', r.reviewer || '', r.review_note || '', U.fdate(r.created_at)]) };
  },
};

R.leave_requests = {
  group: 'Leave', title: 'Leave report', filters: ['range', 'dept', 'emp', 'lstatus'],
  desc: 'Leave taken / applied in the period by type and status (overlapping the dates).',
  async run(f) {
    const { w, p } = empWhere(f);
    if (f.lstatus !== 'all') { w.push(f.lstatus === 'pending' ? "r.status IN ('pending','pending_manager')" : 'r.status = ?'); if (f.lstatus !== 'pending') p.push(f.lstatus); }
    const rows = await db.q(
      `SELECT r.*, t.name type_name, t.code, t.is_paid, e.emp_code, e.full_name, d.name dept FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
       JOIN employees e ON e.id = r.employee_id LEFT JOIN departments d ON d.id = e.department_id
       WHERE r.from_date <= ? AND r.to_date >= ? ${w.length ? 'AND ' + w.join(' AND ') : ''} ORDER BY r.from_date DESC`, [f.to, f.from, ...p]
    );
    const cols = [...empCols, { label: 'Leave type', w: 18 }, { label: 'Paid', w: 6 }, { label: 'From', w: 12 }, { label: 'To', w: 12 }, { label: 'Days', num: true }, { label: 'Half day', w: 8 },
      { label: 'Reason', w: 30 }, { label: 'Status', w: 12 }, { label: 'Applied on', w: 12 }];
    const out = rows.map((r) => [r.emp_code, r.full_name, r.dept || '', r.type_name, r.is_paid ? 'Yes' : 'No', U.fdate(r.from_date), U.fdate(r.to_date), Number(r.days), r.half_day ? 'Yes' : '',
      r.reason || '', r.status.replace(/_/g, ' '), U.fdate(r.created_at)]);
    const appr = rows.filter((r) => r.status === 'approved');
    const byType = {};
    appr.forEach((r) => { byType[r.code] = (byType[r.code] || 0) + Number(r.days); });
    return { cols, rows: out, totals: ['Total', '', '', '', '', '', '', sum(out, 7), '', '', '', ''],
      kpis: [['Requests', rows.length], ['Approved days', U.round2(appr.reduce((a, r) => a + Number(r.days), 0))], ...Object.keys(byType).map((k) => [`${k} days`, byType[k]]),
        ['Pending', rows.filter((r) => ['pending', 'pending_manager'].includes(r.status)).length]] };
  },
};

R.leave_balance = {
  group: 'Leave', title: 'Leave balance', filters: ['year', 'dept', 'emp', 'estatus'],
  desc: 'Credited, carried forward, used, pending and available leave for each type.',
  async run(f) {
    const emps = await scopeEmps(f, `${f.year}-01-01`, `${f.year}-12-31`);
    const types = (await db.q('SELECT * FROM leave_types WHERE active = 1 AND is_paid = 1 ORDER BY id'));
    const cols = [...empCols];
    types.forEach((t) => cols.push({ label: `${t.code} credited`, num: true }, { label: `${t.code} used`, num: true }, { label: `${t.code} pending`, num: true }, { label: `${t.code} available`, num: true }));
    const rows = [];
    for (const e of emps) {
      const b = await svc.leaveBalances(e.id, f.year);
      const r = empVals(e);
      types.forEach((t) => { const x = b.find((y) => y.id === t.id) || {}; r.push(x.total || 0, x.used || 0, x.pending || 0, x.available || 0); });
      rows.push(r);
    }
    return { cols, rows, totals: ['Total', '', ''].concat(cols.slice(3).map((c, i) => sum(rows, i + 3))) };
  },
};

R.headcount = {
  group: 'Employees', title: 'Headcount by department', filters: ['range'],
  desc: 'Active employees per department with joiners and exits in the period and attrition %.',
  async run(f) {
    const rows = await db.q(
      `SELECT COALESCE(d.name, 'No department') dept,
         SUM(e.status = 'active') active, SUM(e.status = 'onboarding') onboarding,
         SUM(e.date_of_joining BETWEEN ? AND ?) joined, SUM(e.exit_date BETWEEN ? AND ?) exited,
         SUM((e.date_of_joining IS NULL OR e.date_of_joining < ?) AND (e.exit_date IS NULL OR e.exit_date >= ?) AND e.status <> 'onboarding') opening
       FROM employees e LEFT JOIN departments d ON d.id = e.department_id GROUP BY d.name ORDER BY dept`, [f.from, f.to, f.from, f.to, f.from, f.from]
    );
    const cols = [{ label: 'Department', w: 22 }, { label: 'Opening', num: true }, { label: 'Joined', num: true }, { label: 'Exited', num: true }, { label: 'Active now', num: true }, { label: 'Onboarding', num: true }, { label: 'Attrition %', num: true }];
    const out = rows.map((r) => {
      const avg = (Number(r.opening) + Number(r.active)) / 2;
      return [r.dept, Number(r.opening), Number(r.joined), Number(r.exited), Number(r.active), Number(r.onboarding), avg ? U.round2((Number(r.exited) / avg) * 100) : 0];
    });
    return { cols, rows: out, totals: ['Total', sum(out, 1), sum(out, 2), sum(out, 3), sum(out, 4), sum(out, 5), ''], kpis: [['Active', sum(out, 4)], ['Joined', sum(out, 2)], ['Exited', sum(out, 3)], ['Onboarding', sum(out, 5)]] };
  },
};

R.joiners = {
  group: 'Employees', title: 'New joiners', filters: ['range', 'dept'],
  desc: 'Employees who joined in the period with designation, manager and onboarding status.',
  async run(f) {
    const p = [f.from, f.to]; let w = '';
    if (f.dept) { w = 'AND e.department_id = ?'; p.push(f.dept); }
    const rows = await db.q(`SELECT e.*, d.name dept, s.ctc_annual FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN salary_structures s ON s.employee_id = e.id
      WHERE e.date_of_joining BETWEEN ? AND ? ${w} ORDER BY e.date_of_joining`, p);
    const cols = [...empCols, { label: 'Designation', w: 20 }, { label: 'Joining date', w: 12 }, { label: 'Reporting to', w: 18 }, { label: 'Mobile', w: 13 }, { label: 'Email', w: 26 }, { label: 'Annual CTC', num: true }, { label: 'Status', w: 11 }, { label: 'Onboarding', w: 11 }];
    return { cols, rows: rows.map((e) => [...empVals(e), e.designation || '', U.fdate(e.date_of_joining), e.reporting_to || '', e.phone || '', e.email || e.personal_email || '', e.ctc_annual ? Number(e.ctc_annual) : '', e.status, e.onboarding_status]) };
  },
};

R.exits = {
  group: 'Employees', title: 'Exits', filters: ['range', 'dept'],
  desc: 'Employees who left in the period, tenure and reason.',
  async run(f) {
    const p = [f.from, f.to]; let w = '';
    if (f.dept) { w = 'AND e.department_id = ?'; p.push(f.dept); }
    const rows = await db.q(`SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.exit_date BETWEEN ? AND ? ${w} ORDER BY e.exit_date`, p);
    const cols = [...empCols, { label: 'Designation', w: 20 }, { label: 'Joined', w: 12 }, { label: 'Exit date', w: 12 }, { label: 'Tenure (months)', num: true }, { label: 'Reason', w: 40 }];
    return { cols, rows: rows.map((e) => [...empVals(e), e.designation || '', U.fdate(e.date_of_joining), U.fdate(e.exit_date),
      e.date_of_joining ? U.round2((U.parseDate(e.exit_date) - U.parseDate(e.date_of_joining)) / (30.44 * 864e5)) : '', e.exit_reason || '']) };
  },
};

R.birthdays = {
  group: 'Employees', title: 'Birthdays & work anniversaries', filters: ['month', 'dept'],
  desc: 'Who has a birthday or completes a year with the company in the month.',
  async run(f) {
    const mo = Number(f.month.slice(5, 7)), y = Number(f.month.slice(0, 4));
    const p = [mo, mo]; let w = '';
    if (f.dept) { w = 'AND e.department_id = ?'; p.push(f.dept); }
    const rows = await db.q(`SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      WHERE e.status = 'active' AND (MONTH(e.dob) = ? OR MONTH(e.date_of_joining) = ?) ${w}`, p);
    const out = [];
    rows.forEach((e) => {
      if (e.dob && Number(String(e.dob).slice(5, 7)) === mo) out.push([Number(String(e.dob).slice(8, 10)), 'Birthday', ...empVals(e), e.designation || '', U.fdate(e.dob).slice(0, 6), `${y - Number(String(e.dob).slice(0, 4))} years`, e.phone || '']);
      if (e.date_of_joining && Number(String(e.date_of_joining).slice(5, 7)) === mo && Number(String(e.date_of_joining).slice(0, 4)) < y) {
        out.push([Number(String(e.date_of_joining).slice(8, 10)), 'Work anniversary', ...empVals(e), e.designation || '', U.fdate(e.date_of_joining).slice(0, 6), `${y - Number(String(e.date_of_joining).slice(0, 4))} year(s)`, e.phone || '']);
      }
    });
    out.sort((a, b) => a[0] - b[0]);
    return { cols: [{ label: 'Day', num: true }, { label: 'Occasion', w: 16 }, ...empCols, { label: 'Designation', w: 20 }, { label: 'Date', w: 9 }, { label: 'Completing', w: 12 }, { label: 'Mobile', w: 13 }], rows: out };
  },
};

R.payroll_summary = {
  group: 'Payroll', title: 'Payroll summary', filters: ['month', 'dept'],
  desc: 'Salary for the month: paid days, LOP (with reason), gross, deductions and net pay.',
  async run(f) {
    const run = await db.row('SELECT * FROM payroll_runs WHERE month = ?', [f.month]);
    if (!run) return { cols: [{ label: 'Info' }], rows: [], note: `No payroll run for ${U.monthLabel(f.month)} yet. Create it from Payroll → Payroll Runs.` };
    const p = [run.id]; let w = '';
    if (f.dept) { w = 'AND e.department_id = ?'; p.push(f.dept); }
    const rows = await db.q(`SELECT s.*, e.emp_code, e.full_name, d.name dept FROM payslips s JOIN employees e ON e.id = s.employee_id LEFT JOIN departments d ON d.id = e.department_id
      WHERE s.run_id = ? ${w} ORDER BY e.emp_code`, p);
    const cols = [...empCols, ...['Days', 'LOP', 'Paid days'].map((l) => ({ label: l, num: true })), { label: 'LOP reason', w: 30 },
      ...['Gross', 'PF', 'ESI', 'PT', 'TDS', 'Other ded.', 'Total ded.', 'Net pay', 'Employer PF', 'Employer ESI', 'Cost to company'].map((l) => ({ label: l, num: true }))];
    const out = rows.map((s) => [s.emp_code, s.full_name, s.dept || '', Number(s.days_in_month), Number(s.lop_days), Number(s.paid_days), s.lop_note || '',
      Number(s.gross), Number(s.pf_employee), Number(s.esi_employee), Number(s.professional_tax), Number(s.tds), Number(s.other_deductions), Number(s.total_deductions), Number(s.net_pay),
      Number(s.pf_employer), Number(s.esi_employer), U.round2(Number(s.gross) + Number(s.pf_employer) + Number(s.esi_employer))]);
    return {
      cols, rows: out, totals: ['Total', '', '', '', sum(out, 4), '', ''].concat([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map((i) => sum(out, i))),
      kpis: [['Employees', out.length], ['Gross', sum(out, 7)], ['Deductions', sum(out, 13)], ['Net pay', sum(out, 14)], ['LOP days', sum(out, 4)]],
      note: `Run status: ${run.status}.`,
    };
  },
};

const GROUPS = ['Attendance', 'Leave', 'Employees', 'Payroll'];
module.exports = { R, GROUPS, parse };
