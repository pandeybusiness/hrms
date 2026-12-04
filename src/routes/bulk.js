'use strict';
// Bulk add: paste rows from Excel / Google Sheets (or a CSV) → preview → create offer letters or employees in one go.
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const settings = require('../settings');
const svc = require('../services');
const { ah, flash } = require('../middleware');

const FIELDS = {
  name: ['employee name', 'candidate name', 'full name', 'name'],
  designation: ['designation', 'role', 'position', 'job title', 'post'],
  email: ['email', 'e-mail', 'mail'],
  phone: ['phone', 'mobile', 'contact', 'number'],
  salary: ['salary', 'ctc', 'package', 'pay'],
  doj: ['date of joining', 'joining', 'doj', 'date'],
  address: ['address', 'city', 'location'],
  department: ['department', 'dept', 'team'],
};
// Column order used when the pasted data has no header row
const DEFAULT_ORDER = ['name', 'designation', 'email', 'salary', 'doj', 'phone', 'address', 'department'];

function headerMap(row) {
  const map = {};
  const cells = row.map((c) => c.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim());
  for (const [field, words] of Object.entries(FIELDS)) {
    const idx = cells.findIndex((c, i) => !Object.values(map).includes(i) && words.some((w) => c.includes(w)));
    if (idx >= 0) map[field] = idx;
  }
  return map;
}

/** Parse + validate pasted text. Returns { rows, hasHeader }. */
async function analyse(text, opts) {
  const table = U.parseTable(text);
  if (!table.length) return { rows: [], hasHeader: false };
  let map = headerMap(table[0]);
  const hasHeader = map.name !== undefined && Object.keys(map).length >= 2 && !U.isEmail(table[0][map.email]);
  if (!hasHeader) {
    map = {};
    DEFAULT_ORDER.forEach((f, i) => { map[f] = i; });
  }
  const data = hasHeader ? table.slice(1) : table;
  const templates = await svc.offerTemplates();
  const departments = await db.q('SELECT id, name FROM departments');
  const desigs = await svc.designationList();
  const seen = new Set();
  const rows = [];
  for (const cells of data) {
    const get = (f) => (map[f] !== undefined ? String(cells[map[f]] ?? '').trim() : '');
    const r = {
      name: get('name'), designation: get('designation'), email: get('email').toLowerCase(), phone: get('phone'),
      salaryRaw: get('salary'), dojRaw: get('doj'), address: get('address'), deptRaw: get('department'), errors: [], warnings: [],
    };
    if (!r.name && !r.email && !r.designation) continue;
    const amt = U.parseAmount(r.salaryRaw);
    r.ctc_annual = amt ? U.round2(opts.salary_type === 'annual' ? amt : amt * 12) : 0;
    r.doj = U.parseAnyDate(r.dojRaw);
    const dept = r.deptRaw ? departments.find((d) => d.name.toLowerCase() === r.deptRaw.toLowerCase()) : null;
    const g = desigs.find((x) => svc.normName(x.name) === svc.normName(r.designation));
    if (g) r.designation = g.name; // use the exact name from the Designations list
    r.department_id = dept ? dept.id : (g && g.department_id) || opts.department_id || null;
    r.template = templates.length ? svc.matchTemplate(templates, r.designation, desigs) : null;
    if (!g && r.designation) r.warnings.push('Designation not in Designations list');

    if (!r.name) r.errors.push('Name missing');
    if (!r.designation) r.errors.push('Designation missing');
    if (!r.ctc_annual) r.errors.push('Salary missing / invalid');
    if (!r.doj) r.errors.push(r.dojRaw ? `Unreadable date "${r.dojRaw}"` : 'Date of joining missing');
    if (r.email && !U.isEmail(r.email)) r.errors.push('Invalid email');
    if (!r.email) {
      if (opts.mode === 'offer') r.errors.push('Email required to send an offer letter');
      else r.warnings.push('No email – onboarding link cannot be sent');
    }
    if (r.email) {
      if (seen.has(r.email)) r.errors.push('Duplicate email in this list');
      seen.add(r.email);
      const emp = await db.row("SELECT emp_code FROM employees WHERE (personal_email = ? OR email = ?) AND status <> 'exited'", [r.email, r.email]);
      if (emp) r.errors.push(`Already an employee (${emp.emp_code})`);
      else if (opts.mode === 'offer') {
        const off = await db.row("SELECT o.id FROM offers o JOIN candidates c ON c.id = o.candidate_id WHERE c.email = ? AND o.status IN ('draft','sent')", [r.email]);
        if (off) r.errors.push('Already has an open offer');
      }
    }
    rows.push(r);
  }
  return { rows, hasHeader };
}

function readOpts(b) {
  return {
    mode: b.mode === 'employee' ? 'employee' : 'offer',
    salary_type: b.salary_type === 'annual' ? 'annual' : 'monthly',
    department_id: U.intOrNull(b.department_id),
    work_location: U.str(b.work_location, 150),
    expiry_days: Math.max(1, parseInt(b.expiry_days, 10) || 7),
    ojt_team_target: U.str(b.ojt_team_target, 255),
    send: !!b.send,
  };
}

router.get('/bulk', ah(async (req, res) => {
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  const s = await settings.all();
  const salesDept = departments.find((d) => /sales|admission/i.test(d.name));
  res.render('bulk/form', {
    title: 'Bulk Add', departments, text: '',
    opts: { mode: 'offer', salary_type: 'monthly', department_id: salesDept ? salesDept.id : null, work_location: s.default_work_location || '', expiry_days: s.offer_validity_days || 7, send: false, ojt_team_target: '' },
  });
}));

router.post('/bulk/preview', ah(async (req, res) => {
  const opts = readOpts(req.body);
  const text = String(req.body.text || '');
  const { rows, hasHeader } = await analyse(text, opts);
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  if (!rows.length) {
    flash(req, 'error', 'No rows found. Paste the rows copied from Excel / Google Sheets (with or without the header row).');
    return res.render('bulk/form', { title: 'Bulk Add', departments, text, opts });
  }
  res.render('bulk/form', { title: 'Bulk Add – Preview', rows, hasHeader, opts, text, departments, nextCode: await svc.previewEmpCode() });
}));

router.post('/bulk/import', ah(async (req, res) => {
  const opts = readOpts(req.body);
  const { rows } = await analyse(String(req.body.text || ''), opts);
  const today = U.ymd();
  const results = [];
  for (const r of rows) {
    if (r.errors.length) { results.push({ ...r, status: 'skipped', message: r.errors.join('; ') }); continue; }
    try {
      if (opts.mode === 'offer') {
        let cand = await db.row('SELECT * FROM candidates WHERE email = ? ORDER BY id DESC LIMIT 1', [r.email]);
        if (!cand) {
          const id = await db.insert('candidates', { name: r.name, email: r.email, phone: r.phone || null, location: r.address || null, expected_ctc: r.ctc_annual, source: 'bulk', status: 'selected' });
          cand = await db.row('SELECT * FROM candidates WHERE id = ?', [id]);
          await svc.logActivity(id, req.session.user.id, 'Added via bulk import');
        }
        const data = {
          candidate_id: cand.id, designation: r.designation, department_id: r.department_id, work_location: opts.work_location || null, reporting_to: null,
          joining_date: r.doj, ctc_annual: r.ctc_annual, expiry_date: U.addDays(today, opts.expiry_days), template_id: r.template ? r.template.id : null,
          candidate_address: r.address || null, ojt_team_target: opts.ojt_team_target || null,
        };
        data.body = await svc.buildOfferBody(data, cand);
        const offerId = await db.insert('offers', { ...data, status: 'draft', created_by: req.session.user.id });
        await svc.logActivity(cand.id, req.session.user.id, `Offer letter drafted via bulk import (${r.designation}, CTC ${U.money(r.ctc_annual)})`);
        let message = 'Draft offer created';
        let status = 'ok';
        if (opts.send) {
          const m = await svc.sendOffer(offerId, req);
          message = m.ok ? 'Offer letter emailed' : `Offer marked sent, email failed: ${m.error}`;
          if (!m.ok) status = 'warn';
        }
        results.push({ ...r, status, message, link: `/offers/${offerId}` });
      } else {
        const { id, emp_code } = await svc.createEmployee({
          full_name: r.name, personal_email: r.email || null, phone: r.phone || null, current_address: r.address || null, department_id: r.department_id,
          designation: r.designation, work_location: opts.work_location || null, date_of_joining: r.doj, status: 'onboarding', onboarding_status: 'pending', onboarding_token: U.token(24),
        });
        await svc.saveSalaryFromCtc(id, r.ctc_annual, r.doj);
        let message = `Employee ${emp_code} created`;
        let status = 'ok';
        if (opts.send && r.email) {
          const m = await svc.sendOnboardingLink(await db.row('SELECT * FROM employees WHERE id = ?', [id]), req);
          message += m.ok ? ', onboarding link emailed' : `, email failed: ${m.error}`;
          if (!m.ok) status = 'warn';
        }
        results.push({ ...r, status, message, link: `/employees/${id}`, emp_code });
      }
    } catch (e) {
      results.push({ ...r, status: 'error', message: e.message });
    }
  }
  const done = results.filter((x) => x.status !== 'skipped' && x.status !== 'error').length;
  res.render('bulk/result', { title: 'Bulk Add – Result', results, opts, done });
}));

module.exports = router;
