'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const U = require('../util');
const mailer = require('../mailer');
const svc = require('../services');
const { ah, flash, upload, fileOf, saveFile } = require('../middleware');
const xlsx = require('../xlsx');
const { FIELDS, PRESETS } = require('../empFields');

const CHECKLIST = [
  'Offer letter accepted',
  'Onboarding form & documents verified',
  'Background / reference check',
  'Official email ID created',
  'Laptop / assets issued',
  'ID card & access card issued',
  'Bank & PF/ESI details updated',
  'Salary structure set in payroll',
  'Induction / orientation completed',
];

/* ================= ONBOARDING ================= */

router.get('/onboarding', ah(async (req, res) => {
  const rows = await db.q(
    `SELECT e.*, d.name dept, (SELECT COUNT(*) FROM files f WHERE f.owner_type = 'employee' AND f.owner_id = e.id) docs
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.status = 'onboarding' ORDER BY e.onboarding_status = 'submitted' DESC, e.date_of_joining`
  );
  const recent = await db.q(`SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.status = 'active' AND e.onboarding_status = 'verified' ORDER BY e.updated_at DESC LIMIT 10`);
  res.render('onboarding/list', { title: 'Onboarding', rows, recent });
}));

/* ================= EMPLOYEES ================= */

router.get('/employees', ah(async (req, res) => {
  const where = [];
  const params = [];
  const status = req.query.status || 'active';
  if (status !== 'all') { where.push('e.status = ?'); params.push(status); }
  if (req.query.dept) { where.push('e.department_id = ?'); params.push(req.query.dept); }
  if (req.query.q) {
    const like = `%${String(req.query.q).slice(0, 100)}%`;
    where.push('(e.full_name LIKE ? OR e.emp_code LIKE ? OR e.email LIKE ? OR e.phone LIKE ? OR e.designation LIKE ?)');
    params.push(like, like, like, like, like);
  }
  const employees = await db.q(
    `SELECT e.*, d.name dept, s.ctc_annual FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN salary_structures s ON s.employee_id = e.id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.emp_code LIMIT 1000`, params
  );
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  res.render('employees/list', { title: 'Employees', employees, departments, status, FIELDS: FIELDS.map(({ key, label, group }) => ({ key, label, group })), PRESETS });
}));

/* ---------- Export: pick the columns (Excel / CSV) + photos ZIP for ID cards ---------- */

const PHOTO_SQL = `(SELECT f.id FROM files f WHERE f.owner_type = 'employee' AND f.owner_id = e.id AND f.doc_type IN ('Passport size photo','Photo') AND f.mime LIKE 'image/%' ORDER BY f.created_at DESC LIMIT 1)`;
function exportFilter(q) {
  const where = [], params = [];
  const status = ['active', 'onboarding', 'exited'].includes(q.status) ? q.status : q.status === 'all' ? null : 'active';
  if (status) { where.push('e.status = ?'); params.push(status); }
  if (U.intOrNull(q.dept)) { where.push('e.department_id = ?'); params.push(U.intOrNull(q.dept)); }
  const ids = String(q.ids || '').split(',').map(Number).filter((n) => n > 0);
  if (ids.length) { where.push('e.id IN (?)'); params.push(ids); }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params, status: status || 'all' };
}
const extOf = (mime) => ({ 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[mime] || 'jpg');

/** Quick search for the Ctrl+K palette. */
router.get('/api/staff/search', ah(async (req, res) => {
  const q = U.str(req.query.q, 80);
  if (q.length < 2) return res.json({ employees: [] });
  const like = `%${q}%`;
  const employees = await db.q(
    `SELECT id, emp_code, full_name, designation FROM employees WHERE full_name LIKE ? OR emp_code LIKE ? OR email LIKE ? OR phone LIKE ?
     ORDER BY status = 'active' DESC, full_name LIMIT 8`, [like, like, like, like]
  );
  res.json({ employees });
}));

router.get('/employees/export', ah(async (req, res) => {
  const want = String(req.query.fields || '').split(',').filter(Boolean);
  const cols = FIELDS.filter((f) => want.includes(f.key));
  if (!cols.length) { flash(req, 'error', 'Select at least one field to export.'); return res.redirect('/employees'); }
  const f = exportFilter(req.query);
  const rows = await db.q(
    `SELECT e.*, d.name dept, s.ctc_annual, s.basic, s.hra, s.conveyance, s.medical, s.special, s.pf_applicable, s.esi_applicable,
       (SELECT u.id FROM users u WHERE u.employee_id = e.id LIMIT 1) user_id, ${PHOTO_SQL} photo_id
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN salary_structures s ON s.employee_id = e.id
     ${f.sql} ORDER BY e.emp_code`, f.params
  );
  if (cols.some((c) => c.key === 'photo_file')) {
    const ids = rows.map((r) => r.photo_id).filter(Boolean);
    const mimes = {};
    if (ids.length) (await db.q('SELECT id, mime FROM files WHERE id IN (?)', [ids])).forEach((x) => { mimes[x.id] = x.mime; });
    rows.forEach((r) => { r.photo_ext = extOf(mimes[r.photo_id]); });
  }
  const head = cols.map((c) => c.label);
  const data = rows.map((r) => cols.map((c) => c.get(r)));
  const name = `employees-${f.status}-${U.ymd()}`;
  if (req.query.format === 'csv') {
    const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}.csv"`);
    return res.send('\ufeff' + [head, ...data].map((r) => r.map(cell).join(',')).join('\r\n'));
  }
  const widths = cols.map((c) => Math.min(40, Math.max(10, c.label.length + 2, ...data.map((r) => String(r[cols.indexOf(c)] ?? '').length + 2))));
  xlsx.send(res, `${name}.xlsx`, [{ name: 'Employees', rows: [head, ...data], widths }]);
}));

router.get('/employees/photos.zip', ah(async (req, res) => {
  const f = exportFilter(req.query);
  const rows = await db.q(`SELECT e.emp_code, ${PHOTO_SQL} photo_id FROM employees e ${f.sql} ORDER BY e.emp_code`, f.params);
  const ids = rows.map((r) => r.photo_id).filter(Boolean);
  if (!ids.length) { flash(req, 'error', 'No employee photos uploaded for this selection (document type "Passport size photo").'); return res.redirect('/employees'); }
  const files = {};
  (await db.q('SELECT id, mime, data FROM files WHERE id IN (?)', [ids])).forEach((x) => { files[x.id] = x; });
  const entries = rows.filter((r) => files[r.photo_id]).map((r) => ({ name: `${r.emp_code}.${extOf(files[r.photo_id].mime)}`, data: files[r.photo_id].data }));
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', `attachment; filename="employee-photos-${U.ymd()}.zip"`);
  res.send(xlsx.zip(entries));
}));

router.get('/employees/new', ah(async (req, res) => {
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  res.render('employees/new', { title: 'Add Employee', departments, designations: await svc.designationList(), managers: await svc.managerList(), nextCode: await svc.previewEmpCode() });
}));

router.post('/employees/new', ah(async (req, res) => {
  const b = req.body;
  const data = {
    full_name: U.str(b.full_name, 150), email: U.str(b.email, 190).toLowerCase() || null, personal_email: U.str(b.personal_email, 190).toLowerCase() || null,
    phone: U.str(b.phone, 30), department_id: U.intOrNull(b.department_id), designation: U.str(b.designation, 150), reporting_to: U.str(b.reporting_to, 150),
    employment_type: U.str(b.employment_type, 40) || 'Full-time', work_location: U.str(b.work_location, 150), date_of_joining: U.dateOrNull(b.date_of_joining),
  };
  if (!data.full_name || (!U.isEmail(data.email) && !U.isEmail(data.personal_email))) {
    flash(req, 'error', 'Name and at least one valid email are required.');
    return res.redirect('/employees/new');
  }
  const onboarding = b.mode === 'onboarding';
  const { id, emp_code } = await svc.createEmployee({
    ...data, status: onboarding ? 'onboarding' : 'active', onboarding_status: onboarding ? 'pending' : 'verified', onboarding_token: onboarding ? U.token(24) : null,
  });
  const ctc = U.numOrNull(b.ctc_annual);
  if (ctc) {
    const sp = await svc.salarySplit(ctc);
    await db.insert('salary_structures', { employee_id: id, ctc_annual: ctc, basic: sp.basic, hra: sp.hra, conveyance: sp.conveyance, medical: sp.medical, special: sp.special, effective_from: data.date_of_joining, updated_at: U.nowSql() });
  }
  let msg = `Employee created with ID ${emp_code}.`;
  if (onboarding) {
    const r = await svc.sendOnboardingLink(await db.row('SELECT * FROM employees WHERE id = ?', [id]), req);
    msg += r.ok ? ' Onboarding form link emailed.' : ` Onboarding email failed (${r.error}).`;
  }
  flash(req, 'success', msg);
  res.redirect(`/employees/${id}`);
}));

async function loadEmp(id) {
  return db.row('SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [id]);
}

router.get('/employees/:id', ah(async (req, res) => {
  const emp = await loadEmp(req.params.id);
  if (!emp) return res.redirect('/employees');
  const isAdmin = req.session.user.role === 'admin';
  let tab = ['profile', 'documents', 'salary', 'onboarding', 'account', 'assets', 'mail', 'leaves', 'exit'].includes(req.query.tab) ? req.query.tab : 'profile';
  if (tab === 'mail' && !isAdmin) tab = 'profile';
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  const docs = await db.q("SELECT id, doc_type, original_name, size, uploaded_by, created_at, mime FROM files WHERE owner_type = 'employee' AND owner_id = ? ORDER BY created_at DESC", [emp.id]);
  const salary = await db.row('SELECT * FROM salary_structures WHERE employee_id = ?', [emp.id]);
  const account = await db.row('SELECT id, email, role, active, last_login FROM users WHERE employee_id = ?', [emp.id]);
  const balances = await svc.leaveBalances(emp.id, new Date().getFullYear());
  const leaves = await db.q('SELECT r.*, t.name type_name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE r.employee_id = ? ORDER BY r.from_date DESC LIMIT 50', [emp.id]);
  let checklist = {};
  try { checklist = JSON.parse(emp.onboarding_checklist || '{}'); } catch (e) { checklist = {}; }
  const photo = docs.find((d) => d.doc_type === 'Passport size photo' || d.doc_type === 'Photo');
  const slipPreview = salary ? await svc.computeSlip(salary, U.ymd().slice(0, 7)) : null;
  const locations = await db.q('SELECT id, name, radius_m FROM work_locations WHERE active = 1 ORDER BY name');
  // Logins & email tab: Hostinger mailbox + shared logins; Assets tab: assigned + in stock
  const mb = require('../mailboxes');
  const access = tab === 'account' ? {
    configured: await mb.configured(), suggestion: await mb.suggestion(emp), webmail: await require('../settings').get('webmail_url'),
    shares: await db.q('SELECT * FROM credential_shares WHERE employee_id = ? ORDER BY id DESC LIMIT 30', [emp.id]),
  } : null;
  const empAssets = tab === 'assets' ? {
    mine: await db.q("SELECT * FROM assets WHERE employee_id = ? AND status = 'assigned' ORDER BY category, name", [emp.id]),
    stock: await db.q("SELECT id, name, category, asset_code, serial_no, mobile_no FROM assets WHERE status = 'available' ORDER BY category, name"),
    history: await db.q('SELECT h.*, a.name, a.category FROM asset_history h JOIN assets a ON a.id = h.asset_id WHERE h.employee_id = ? ORDER BY h.id DESC LIMIT 30', [emp.id]),
  } : null;
  // Overview strip: this month's attendance, documents, assets, mailbox
  const month = U.ymd().slice(0, 7);
  const attRows = await db.q('SELECT status, COUNT(*) n, SUM(late_min > 0) late, AVG(work_min) avg_min FROM attendance WHERE employee_id = ? AND att_date >= ? AND att_date <= ? GROUP BY status', [emp.id, month + '-01', U.ymd()]);
  const att = { present: 0, absent: 0, half_day: 0, wfh: 0, leave: 0, lwp: 0, late: 0, mins: 0, worked: 0 };
  attRows.forEach((r) => { att[r.status] = Number(r.n); att.late += Number(r.late) || 0; if (r.avg_min && ['present', 'wfh', 'half_day'].includes(r.status)) { att.mins += Number(r.avg_min) * Number(r.n); att.worked += Number(r.n); } });
  att.avgHours = att.worked ? Math.round((att.mins / att.worked / 60) * 10) / 10 : 0;
  att.today = await db.row('SELECT status, check_in, check_out FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, U.ymd()]);
  const assetCount = Number(await db.val("SELECT COUNT(*) FROM assets WHERE employee_id = ? AND status = 'assigned'", [emp.id]));
  const H = require('../hostinger');
  let mailInfo = null;
  if (isAdmin && emp.email) {
    try {
      const box = await H.boxFor(emp.email);
      if (box) mailInfo = { box, stats: await H.boxStats(box) };
    } catch (e) { mailInfo = { error: e.message }; }
  }
  // Mail tab (admin only): the employee's Inbox / Sent, read-only
  let mailView = null;
  if (tab === 'mail') {
    mailView = { error: mailInfo && mailInfo.error, list: [], pagination: null, msg: null, which: req.query.f === 'sent' ? 'sent' : 'in', q: U.str(req.query.q, 200) };
    if (mailInfo && mailInfo.box) {
      const folder = mailView.which === 'sent' ? mailInfo.stats.sentPath || 'INBOX.Sent' : 'INBOX';
      mailView.folder = folder;
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      try {
        ({ list: mailView.list, pagination: mailView.pagination } = mailView.q ? await H.search(mailInfo.box, folder, mailView.q, page, 25) : await H.messages(mailInfo.box, folder, page, 25));
        const uid = U.intOrNull(req.query.uid);
        if (uid) {
          mailView.msg = await H.message(mailInfo.box, folder, uid);
          if (mailView.msg) {
            const t = await H.messageText(mailInfo.box, folder, uid);
            mailView.msg.html = t.html || '';
            mailView.msg.text = t.text || '';
            // reading here must not change what the employee sees: keep it unread if it was unread
            if (mailView.msg.unseen) await H.setFlags(mailInfo.box, folder, uid, [], ['\\Seen']).catch(() => {});
          }
        }
      } catch (e) { mailView.error = e.message; }
    }
  }
  res.render('employees/view', {
    access, empAssets, today: U.ymd(), att, assetCount, mailInfo, mailView, isAdmin,
    title: `${emp.full_name} (${emp.emp_code})`, emp, tab, departments, designations: await svc.designationList(), managers: (await svc.managerList()).filter((m) => m.id !== emp.id), docs, salary, account, balances, leaves, checklist, CHECKLIST, photo, slipPreview, locations, shifts: await db.q('SELECT id, name, start_time, end_time, is_default FROM shifts WHERE active = 1 ORDER BY is_default DESC, name'),
    onboardingLink: emp.onboarding_token ? `${svc.baseUrl(req)}/onboard/${emp.onboarding_token}` : null,
  });
}));

router.post('/employees/:id/details', ah(async (req, res) => {
  const emp = await loadEmp(req.params.id);
  if (!emp) return res.redirect('/employees');
  const b = req.body;
  const fields = ['full_name', 'phone', 'gender', 'marital_status', 'father_name', 'blood_group', 'nationality', 'current_address', 'permanent_address', 'emergency_name',
    'emergency_relation', 'emergency_phone', 'pan', 'aadhaar', 'uan', 'esi_no', 'bank_name', 'account_holder', 'bank_account', 'bank_ifsc', 'qualification', 'prev_employment',
    'designation', 'reporting_to', 'employment_type', 'work_location'];
  const data = {};
  for (const f of fields) data[f] = U.str(b[f], 2000) || null;
  data.full_name = data.full_name || emp.full_name;
  data.email = U.str(b.email, 190).toLowerCase() || null;
  data.personal_email = U.str(b.personal_email, 190).toLowerCase() || null;
  data.dob = U.dateOrNull(b.dob);
  data.date_of_joining = U.dateOrNull(b.date_of_joining);
  data.department_id = U.intOrNull(b.department_id);
  data.att_location_id = U.intOrNull(b.att_location_id);
  if (b.shift_id !== undefined) data.shift_id = U.intOrNull(b.shift_id);
  data.att_anywhere = b.att_anywhere ? 1 : 0;
  if (data.pan) data.pan = data.pan.toUpperCase();
  if (data.bank_ifsc) data.bank_ifsc = data.bank_ifsc.toUpperCase();
  data.updated_at = U.nowSql();
  await db.update('employees', data, emp.id);
  const acct = await db.row('SELECT id FROM users WHERE employee_id = ?', [emp.id]);
  if (acct) await db.update('users', { name: data.full_name }, acct.id);
  flash(req, 'success', 'Employee details saved.');
  res.redirect(`/employees/${emp.id}`);
}));

router.post('/employees/:id/documents', upload, ah(async (req, res) => {
  const id = Number(req.params.id);
  const f = fileOf(req, 'file');
  if (req.uploadError) flash(req, 'error', req.uploadError);
  else if (!f) flash(req, 'error', 'Choose a file to upload.');
  else {
    await saveFile(f, 'employee', id, U.str(req.body.doc_type, 80) || 'Other', 'hr');
    flash(req, 'success', 'Document uploaded.');
  }
  res.redirect(`/employees/${id}?tab=documents`);
}));

router.post('/employees/:id/documents/:fid/delete', ah(async (req, res) => {
  await db.q("DELETE FROM files WHERE id = ? AND owner_type = 'employee' AND owner_id = ?", [req.params.fid, req.params.id]);
  flash(req, 'success', 'Document deleted.');
  res.redirect(`/employees/${req.params.id}?tab=documents`);
}));

router.post('/employees/:id/salary', ah(async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body;
  const ctc = U.numOrNull(b.ctc_annual) || 0;
  let comp;
  if (b.action === 'split') comp = await svc.salarySplit(ctc);
  else comp = { basic: U.numOrNull(b.basic) || 0, hra: U.numOrNull(b.hra) || 0, conveyance: U.numOrNull(b.conveyance) || 0, medical: U.numOrNull(b.medical) || 0, special: U.numOrNull(b.special) || 0 };
  const row = {
    ctc_annual: ctc, basic: comp.basic, hra: comp.hra, conveyance: comp.conveyance, medical: comp.medical, special: comp.special,
    pf_applicable: b.pf_applicable ? 1 : 0, esi_applicable: b.esi_applicable ? 1 : 0, pt_applicable: b.pt_applicable ? 1 : 0,
    tds_monthly: U.numOrNull(b.tds_monthly) || 0, effective_from: U.dateOrNull(b.effective_from), updated_at: U.nowSql(),
  };
  await db.q(
    `INSERT INTO salary_structures (employee_id, ${Object.keys(row).join(',')}) VALUES (?, ${Object.keys(row).map(() => '?').join(',')})
     ON DUPLICATE KEY UPDATE ${Object.keys(row).map((k) => `${k} = VALUES(${k})`).join(', ')}`,
    [id, ...Object.values(row)]
  );
  const monthlySum = comp.basic + comp.hra + comp.conveyance + comp.medical + comp.special;
  const diff = U.round2(ctc / 12 - monthlySum);
  flash(req, Math.abs(diff) > 1 ? 'warning' : 'success', Math.abs(diff) > 1 ? `Salary saved. Note: monthly components differ from CTC/12 by ${U.money(diff)}.` : 'Salary structure saved.');
  res.redirect(`/employees/${id}?tab=salary`);
}));

router.post('/employees/:id/checklist', ah(async (req, res) => {
  const items = {};
  CHECKLIST.forEach((c, i) => { if (req.body[`c${i}`]) items[c] = true; });
  await db.update('employees', { onboarding_checklist: JSON.stringify(items) }, Number(req.params.id));
  flash(req, 'success', 'Checklist updated.');
  res.redirect(`/employees/${req.params.id}?tab=onboarding`);
}));

router.post('/employees/:id/activate', ah(async (req, res) => {
  try {
    const r = await svc.activateEmployee(Number(req.params.id), req);
    flash(req, 'success', (r.tempPass ? `Employee activated. Login ${r.loginEmail} created and welcome email sent (temporary password: ${r.tempPass}).` : 'Employee activated.') + (r.mailbox ? ` Official email ${r.mailbox.address} created${r.mailbox.mail && r.mailbox.mail.ok ? ' and emailed to the personal email' : ''}.` : ''));
    if (r.mailboxError) flash(req, 'error', `Official email ID was not created: ${r.mailboxError}`);
  } catch (e) {
    flash(req, 'error', e.message);
  }
  res.redirect(`/employees/${req.params.id}?tab=onboarding`);
}));

router.post('/employees/:id/reopen', ah(async (req, res) => {
  await db.q("UPDATE employees SET onboarding_status = 'pending' WHERE id = ? AND status = 'onboarding'", [req.params.id]);
  if (req.body.resend) {
    const r = await svc.sendOnboardingLink(await loadEmp(req.params.id), req);
    flash(req, r.ok ? 'success' : 'error', r.ok ? 'Form re-opened and link emailed to the joiner.' : `Form re-opened; email failed: ${r.error}`);
  } else flash(req, 'success', 'Onboarding form re-opened for the joiner to edit.');
  res.redirect(`/employees/${req.params.id}?tab=onboarding`);
}));

router.post('/employees/:id/send-onboarding', ah(async (req, res) => {
  const emp = await loadEmp(req.params.id);
  if (emp && emp.status !== 'onboarding') await db.update('employees', { status: 'onboarding', onboarding_status: 'pending' }, emp.id);
  const r = await svc.sendOnboardingLink(await loadEmp(req.params.id), req);
  flash(req, r.ok ? 'success' : 'error', r.ok ? 'Onboarding form link emailed.' : `Email failed: ${r.error}`);
  res.redirect(`/employees/${req.params.id}?tab=onboarding`);
}));

/* ---------- official email ID (Hostinger) + sending logins ---------- */
router.post('/employees/:id/mailbox', ah(async (req, res) => {
  const emp = await loadEmp(req.params.id);
  if (!emp) return res.redirect('/employees');
  const mb = require('../mailboxes');
  const b = req.body;
  const by = req.session.user.name;
  try {
    if (b.action === 'create') {
      const r = await mb.createFor(emp, { localPart: U.str(b.local_part, 50), password: String(b.password || '').slice(0, 50), notify: ['personal', 'both', 'none'].includes(b.notify) ? b.notify : 'personal', by });
      flash(req, 'success', `Official email ${r.address} created.` + (r.mail ? (r.mail.ok ? ' Login details emailed to the employee.' : ` Email to employee failed: ${r.mail.error}`) : ''));
    } else if (b.action === 'resend') {
      const r = await mb.resendFor(emp, { password: String(b.password || '').slice(0, 50), reset: !!b.reset, to: ['personal', 'official', 'both'].includes(b.to) ? b.to : 'personal', extra: U.str(b.extra, 190), by });
      flash(req, r.ok ? 'success' : 'error', r.ok ? `Email ID details sent${b.reset ? ' (mailbox password changed)' : ''}.` : `Could not send: ${r.error}`);
    } else if (b.action === 'lock') {
      await mb.lockFor(emp);
      flash(req, 'success', `Mailbox ${emp.email} locked – the employee can no longer log in. Mail is kept. Send the email ID details with a new password to unlock.`);
    } else if (b.action === 'delete' && req.session.user.role === 'admin') {
      if (String(b.confirm || '').trim().toLowerCase() !== String(emp.email || '').toLowerCase()) throw new Error('Type the email ID exactly to confirm deleting the mailbox.');
      await mb.deleteFor(emp);
      flash(req, 'success', `Mailbox ${emp.email} deleted on Hostinger.`);
    }
  } catch (e) {
    flash(req, 'error', e.message);
  }
  res.redirect(`/employees/${emp.id}?tab=account`);
}));

router.post('/employees/:id/credentials', ah(async (req, res) => {
  const emp = await loadEmp(req.params.id);
  if (!emp) return res.redirect('/employees');
  try {
    const r = await require('../mailboxes').shareCredentials(emp, req.body, req.session.user.name);
    flash(req, r.ok ? 'success' : 'error', r.ok ? `${U.str(req.body.system_name, 100)} login sent to ${r.to.join(', ')}.` : `Could not send: ${r.error}`);
  } catch (e) {
    flash(req, 'error', e.message);
  }
  res.redirect(`/employees/${emp.id}?tab=account`);
}));

router.post('/employees/:id/account', ah(async (req, res) => {
  const emp = await loadEmp(req.params.id);
  if (!emp) return res.redirect('/employees');
  const acct = await db.row('SELECT * FROM users WHERE employee_id = ?', [emp.id]);
  const action = req.body.action;
  const role = ['employee', 'hr', 'admin'].includes(req.body.role) ? req.body.role : 'employee';
  if (role === 'admin' && req.session.user.role !== 'admin') { flash(req, 'error', 'Only admin can grant admin role.'); return res.redirect(`/employees/${emp.id}?tab=account`); }
  if (action === 'create' && !acct) {
    const email = (U.str(req.body.email, 190) || emp.email || emp.personal_email || '').toLowerCase();
    if (!U.isEmail(email)) { flash(req, 'error', 'A valid email is required.'); return res.redirect(`/employees/${emp.id}?tab=account`); }
    if (await db.row('SELECT id FROM users WHERE email = ?', [email])) { flash(req, 'error', 'This email already has a login.'); return res.redirect(`/employees/${emp.id}?tab=account`); }
    const pass = U.tempPassword();
    await db.insert('users', { name: emp.full_name, email, password_hash: bcrypt.hashSync(pass, 10), role, employee_id: emp.id, active: 1, must_change_password: 1 });
    mailer.queueTemplate('welcome', [...new Set([email, emp.personal_email].filter(U.isEmail))], {
      candidate_name: emp.full_name, emp_code: emp.emp_code, login_email: email, temp_password: pass, login_url: `${svc.baseUrl(req)}/login`,
    }, { sender: 'noreply', redact: [pass] });
    flash(req, 'success', `Login created for ${email}. Temporary password: ${pass} (also emailed).`);
  } else if (acct && action === 'reset') {
    const pass = U.tempPassword();
    await db.update('users', { password_hash: bcrypt.hashSync(pass, 10), must_change_password: 1 }, acct.id);
    mailer.queueTemplate('welcome', [...new Set([acct.email, emp.personal_email].filter(U.isEmail))], {
      candidate_name: emp.full_name, emp_code: emp.emp_code, login_email: acct.email, temp_password: pass, login_url: `${svc.baseUrl(req)}/login`,
    }, { sender: 'noreply', redact: [pass] });
    flash(req, 'success', `Password reset. Temporary password: ${pass} (also emailed).`);
  } else if (acct && action === 'toggle') {
    await db.update('users', { active: acct.active ? 0 : 1 }, acct.id);
    flash(req, 'success', acct.active ? 'Login disabled.' : 'Login enabled.');
  } else if (acct && action === 'role') {
    await db.update('users', { role }, acct.id);
    flash(req, 'success', `Role changed to ${role}.`);
  }
  res.redirect(`/employees/${emp.id}?tab=account`);
}));

router.post('/employees/:id/exit', ah(async (req, res) => {
  const d = U.dateOrNull(req.body.exit_date);
  if (!d) { flash(req, 'error', 'Exit date is required.'); return res.redirect(`/employees/${req.params.id}?tab=exit`); }
  await db.update('employees', { status: 'exited', exit_date: d, exit_reason: U.str(req.body.exit_reason, 2000), updated_at: U.nowSql() }, Number(req.params.id));
  if (req.body.disable_login) await db.q('UPDATE users SET active = 0 WHERE employee_id = ?', [req.params.id]);
  flash(req, 'success', 'Employee marked as exited.');
  res.redirect(`/employees/${req.params.id}?tab=exit`);
}));

router.post('/employees/:id/reactivate', ah(async (req, res) => {
  await db.update('employees', { status: 'active', exit_date: null, exit_reason: null, updated_at: U.nowSql() }, Number(req.params.id));
  await db.q('UPDATE users SET active = 1 WHERE employee_id = ?', [req.params.id]);
  flash(req, 'success', 'Employee re-activated.');
  res.redirect(`/employees/${req.params.id}`);
}));

/* ================= DEPARTMENTS ================= */

/* ================= DESIGNATIONS ================= */

router.get('/designations', ah(async (req, res) => {
  const designations = await db.q(`SELECT g.*, d.name dept, t.name tpl,
      (SELECT COUNT(*) FROM employees e WHERE e.designation = g.name AND e.status <> 'exited') emps
    FROM designations g LEFT JOIN departments d ON d.id = g.department_id LEFT JOIN offer_templates t ON t.id = g.template_id
    ORDER BY g.active DESC, g.name`);
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  const templates = await db.q('SELECT id, name, is_default FROM offer_templates WHERE active = 1 ORDER BY is_default DESC, name');
  res.render('designations', { title: 'Designations', designations, departments, templates });
}));

router.post('/designations', ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  if (b.action === 'delete' && id) {
    await db.q('DELETE FROM designations WHERE id = ?', [id]);
    flash(req, 'success', 'Designation deleted.');
  } else if (b.action === 'toggle' && id) {
    await db.q('UPDATE designations SET active = 1 - active WHERE id = ?', [id]);
    flash(req, 'success', 'Designation updated.');
  } else {
    const data = { name: U.str(b.name, 150), department_id: U.intOrNull(b.department_id), template_id: U.intOrNull(b.template_id) };
    if (!data.name) flash(req, 'error', 'Designation name is required.');
    else {
      const clash = await db.row('SELECT id FROM designations WHERE name = ? AND id <> ?', [data.name, id || 0]);
      if (clash) flash(req, 'error', 'This designation already exists.');
      else {
        if (id) await db.update('designations', data, id);
        else await db.insert('designations', data);
        flash(req, 'success', id ? 'Designation saved.' : `Designation "${data.name}" added.`);
      }
    }
  }
  res.redirect('/designations');
}));

router.get('/departments', ah(async (req, res) => {
  const departments = await db.q(
    `SELECT d.*, (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.status = 'active') emps,
       (SELECT COUNT(*) FROM jobs j WHERE j.department_id = d.id AND j.status = 'open') jobs
     FROM departments d ORDER BY d.name`
  );
  res.render('departments', { title: 'Departments', departments });
}));

router.post('/departments', ah(async (req, res) => {
  const name = U.str(req.body.name, 120);
  const id = U.intOrNull(req.body.id);
  if (req.body.action === 'delete' && id) {
    const used = (await db.val('SELECT COUNT(*) FROM employees WHERE department_id = ?', [id])) + (await db.val('SELECT COUNT(*) FROM jobs WHERE department_id = ?', [id]));
    if (used) flash(req, 'error', 'Department is in use by employees or jobs.');
    else { await db.q('DELETE FROM departments WHERE id = ?', [id]); flash(req, 'success', 'Department deleted.'); }
  } else if (name) {
    try {
      if (id) await db.update('departments', { name }, id);
      else await db.insert('departments', { name });
      flash(req, 'success', 'Department saved.');
    } catch (e) {
      flash(req, 'error', 'A department with this name already exists.');
    }
  }
  res.redirect('/departments');
}));

module.exports = router;
