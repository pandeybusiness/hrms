'use strict';
// Module access for HR users: an admin can limit an HR login to some modules (Users & Roles).
const MODULES = {
  hiring: { label: 'Hiring', desc: 'Jobs, candidates, interviews, offers, onboarding', prefixes: ['/pipeline', '/candidates', '/jobs', '/interviews', '/offers', '/onboarding', '/bulk'] },
  core: { label: 'Core HR', desc: 'Employees, attendance, leave, shifts, separations, policies, assets, helpdesk', prefixes: ['/employees', '/org-chart', '/separations', '/attendance', '/shifts', '/leaves', '/holidays', '/locations', '/departments', '/designations', '/policies', '/assets', '/helpdesk', '/install'] },
  payroll: { label: 'Payroll', desc: 'Payroll runs, loans & adjustments, bank sheets', prefixes: ['/payroll'] },
  mail: { label: 'HR Mail', desc: 'Read and send mail from the HR mailbox', prefixes: ['/mail'] },
  reports: { label: 'Reports', desc: 'All reports & exports', prefixes: ['/reports'] },
};
const KEYS = Object.keys(MODULES);

/** Which module a staff URL belongs to (null = not module-restricted). */
function moduleOf(path) {
  for (const k of KEYS) if (MODULES[k].prefixes.some((p) => path === p || path.startsWith(p + '/'))) return k;
  return null;
}

/** Stored value -> list of allowed keys (null/empty = everything). */
function parse(v) {
  if (!v) return null;
  const l = String(v).split(',').filter((k) => MODULES[k]);
  return l.length ? l : null;
}

module.exports = { MODULES, KEYS, moduleOf, parse };
