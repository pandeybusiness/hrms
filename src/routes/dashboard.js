'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const svc = require('../services');
const { ah, STAFF } = require('../middleware');

router.get('/', ah(async (req, res) => {
  const user = req.session.user;
  if (STAFF.includes(user.role)) {
    const today = U.ymd();
    const stats = {
      openJobs: await db.val("SELECT COUNT(*) FROM jobs WHERE status = 'open'"),
      pipeline: await db.val("SELECT COUNT(*) FROM candidates WHERE status IN ('applied','shortlisted','interview','selected','offered')"),
      interviewsToday: await db.val("SELECT COUNT(*) FROM interviews WHERE status = 'scheduled' AND DATE(scheduled_at) = ?", [today]),
      offersPending: await db.val("SELECT COUNT(*) FROM offers WHERE status = 'sent'"),
      onboarding: await db.val("SELECT COUNT(*) FROM employees WHERE status = 'onboarding'"),
      employees: await db.val("SELECT COUNT(*) FROM employees WHERE status = 'active'"),
      leavesPending: await db.val("SELECT COUNT(*) FROM leave_requests WHERE status = 'pending'"),
      presentToday: await db.val("SELECT COUNT(*) FROM attendance WHERE att_date = ? AND status IN ('present','wfh','half_day')", [today]),
    };
    const funnelRows = await db.q('SELECT status, COUNT(*) c FROM candidates GROUP BY status');
    const funnel = Object.keys(U.CANDIDATE_STATUSES).map((k) => ({ key: k, label: U.CANDIDATE_STATUSES[k], count: Number(funnelRows.find((r) => r.status === k)?.c || 0) }));
    const upcoming = await db.q(
      `SELECT i.*, c.name cand_name, j.title job_title FROM interviews i JOIN candidates c ON c.id = i.candidate_id LEFT JOIN jobs j ON j.id = c.job_id
       WHERE i.status = 'scheduled' AND i.scheduled_at >= ? ORDER BY i.scheduled_at LIMIT 8`, [today + ' 00:00:00']
    );
    const recent = await db.q(
      `SELECT c.*, j.title job_title FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id ORDER BY c.created_at DESC LIMIT 8`
    );
    const onboarding = await db.q(`SELECT * FROM employees WHERE status = 'onboarding' ORDER BY date_of_joining LIMIT 8`);
    const todo = [
      { n: await db.val("SELECT COUNT(*) FROM candidates WHERE status = 'applied'"), t: 'New application(s)', d: 'Review and shortlist', href: '/pipeline?stage=applied', btn: 'Review', icon: 'users' },
      { n: await db.val("SELECT COUNT(*) FROM offers WHERE status = 'draft'"), t: 'Offer letter(s) in draft', d: 'Check and send to candidates', href: '/offers?status=draft', btn: 'Send offers', icon: 'file' },
      { n: await db.val("SELECT COUNT(*) FROM employees WHERE status = 'onboarding' AND onboarding_status = 'submitted'"), t: 'Onboarding form(s) submitted', d: 'Verify documents & activate', href: '/onboarding', btn: 'Verify', icon: 'check' },
      { n: stats.leavesPending, t: 'Leave request(s)', d: 'Pending approval', href: '/leaves', btn: 'Approve', icon: 'leave' },
      { n: stats.interviewsToday, t: 'Interview(s) today', d: 'Scheduled for today', href: '/interviews', btn: 'View', icon: 'calendar' },
      { n: await db.val("SELECT COUNT(*) FROM att_regularizations WHERE status IN ('pending','pending_manager')"), t: 'Attendance regularization(s)', d: 'Missed punch requests', href: '/attendance/regularizations', btn: 'Review', icon: 'check' },
    ].map((x) => ({ ...x, n: Number(x.n) || 0 }));
    // workforce: 6-month trend, headcount by department, today's attendance, upcoming birthdays
    const emps = await db.q(`SELECT e.id, e.full_name, e.designation, e.status, e.date_of_joining, e.exit_date, e.dob, d.name dept, e.department_id FROM employees e LEFT JOIN departments d ON d.id = e.department_id`);
    const wasActive = (e, d) => e.status !== 'onboarding' && e.date_of_joining && String(e.date_of_joining) <= d && (!e.exit_date || String(e.exit_date) > d);
    const now = new Date();
    const trend = [];
    for (let i = 5; i >= 0; i--) {
      const m = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
      const end = `${ym}-${String(U.daysInMonth(ym)).padStart(2, '0')}`;
      trend.push({ label: U.monthLabel(ym).slice(0, 3), total: emps.filter((e) => wasActive(e, end)).length,
        joined: emps.filter((e) => e.status !== 'onboarding' && String(e.date_of_joining || '').slice(0, 7) === ym).length,
        left: emps.filter((e) => String(e.exit_date || '').slice(0, 7) === ym).length });
    }
    const dm = {};
    emps.filter((e) => e.status === 'active').forEach((e) => { const k = e.dept || 'No department'; dm[k] = dm[k] || { label: k, value: 0, href: e.department_id ? `/employees?dept=${e.department_id}` : null }; dm[k].value++; });
    const deptRows = Object.values(dm).sort((a, b) => b.value - a.value).slice(0, 8);
    const att = await db.q('SELECT status, check_in, late_min FROM attendance WHERE att_date = ?', [today]);
    const attToday = { in: att.filter((r) => r.check_in).length, late: att.filter((r) => Number(r.late_min) > 0).length, leave: att.filter((r) => ['leave', 'lwp'].includes(r.status)).length };
    const soon = [];
    for (let i = 0; i < 15; i++) soon.push(U.addDays(today, i).slice(5));
    const birthdays = emps.filter((e) => e.status === 'active' && e.dob && soon.includes(String(e.dob).slice(5, 10)))
      .map((e) => ({ ...e, when: soon.indexOf(String(e.dob).slice(5, 10)) })).sort((a, b) => a.when - b.when).slice(0, 6);
    return res.render('dashboard', { title: 'Dashboard', stats, funnel, upcoming, recent, onboarding, todo, trend, deptRows, attToday, birthdays });
  }

  if (!user.employee_id) return res.render('error', { title: 'Welcome', message: 'Your account is not linked to an employee profile yet.' });
  const emp = await db.row('SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [user.employee_id]);
  const today = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, U.ymd()]);
  const balances = await svc.leaveBalances(emp.id, new Date().getFullYear());
  const slips = await db.q(
    `SELECT p.id, p.net_pay, r.month FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status = 'finalized' ORDER BY r.month DESC LIMIT 3`, [emp.id]
  );
  const holidays = await db.q('SELECT * FROM holidays WHERE hdate >= ? ORDER BY hdate LIMIT 5', [U.ymd()]);
  res.render('dashboard_emp', { title: 'Dashboard', emp, today, balances, slips, holidays });
}));

module.exports = router;
