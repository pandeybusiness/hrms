'use strict';
// System audit trail: every successful POST by a signed-in user (who, what, when, from where). Request bodies
// are never stored, so passwords and personal data do not end up in the log.
const db = require('./db');

const RULES = [
  [/^\/login$/, 'Signed in'], [/^\/logout$/, 'Signed out'], [/^\/(api\/)?me\/punch$|^\/api\/me\/punch$/, 'Clock in / out'],
  [/^\/settings/, 'Changed settings'], [/^\/users/, 'Users & roles'], [/^\/employees\/\d+\/exit/, 'Employee exit'],
  [/^\/employees\/\d+\/reactivate/, 'Employee re-activated'], [/^\/employees\/\d+\/confirm/, 'Probation confirmed'],
  [/^\/employees\/\d+\/salary/, 'Salary changed'], [/^\/employees/, 'Employee record'], [/^\/payroll\/adjustments/, 'Loans & adjustments'],
  [/^\/payroll\/\d+\/finalize/, 'Payroll finalized'], [/^\/payroll\/\d+\/reopen/, 'Payroll re-opened'], [/^\/payroll\/\d+\/hold/, 'Salary hold / release'],
  [/^\/payroll\/\d+\/email/, 'Payslips emailed'], [/^\/payroll/, 'Payroll'], [/^\/attendance\/calendar/, 'Attendance edited'],
  [/^\/attendance\/regularizations|^\/me\/regularize|^\/me\/team/, 'Regularization'], [/^\/attendance/, 'Attendance'], [/^\/shifts/, 'Shifts'],
  [/^\/leaves|^\/me\/leaves|^\/api\/me\/leave/, 'Leave'], [/^\/separations/, 'Separation'], [/^\/policies|^\/me\/policies/, 'Policies'],
  [/^\/offers/, 'Offer letters'], [/^\/candidates|^\/pipeline|^\/bulk/, 'Candidates'], [/^\/jobs/, 'Job openings'], [/^\/interviews/, 'Interviews'],
  [/^\/holidays/, 'Holidays'], [/^\/locations/, 'Office locations'], [/^\/departments|^\/designations/, 'Org structure'],
  [/^\/profile|^\/password/, 'Profile / password'], [/^\/assets/, 'Assets'], [/^\/helpdesk|^\/me\/helpdesk/, 'Helpdesk'],
];
const label = (p) => { for (const [re, l] of RULES) if (re.test(p)) return l; return 'Saved'; };

function middleware(req, res, next) {
  if (req.method !== 'POST') return next();
  res.on('finish', () => {
    const u = req.session && req.session.user;
    if (!u || res.statusCode >= 400 || req.csrfFailed) return;
    const path = String(req.originalUrl || req.url).split('?')[0].slice(0, 255);
    db.q('INSERT INTO audit_log (user_id, user_name, role, action, path, ip) VALUES (?,?,?,?,?,?)',
      [u.id || null, String(u.name || '').slice(0, 150), u.role || null, label(path), path, String(req.ip || '').slice(0, 45)]).catch(() => {});
  });
  next();
}

module.exports = { middleware, label };
