'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const U = require('../util');
const settings = require('../settings');
const mailer = require('../mailer');
const svc = require('../services');
const { ah, flash, adminOnly, upload, fileOf, saveFile } = require('../middleware');
const { PLACEHOLDERS } = require('../offerTemplates');

/** Email providers: picking one pre-fills SMTP host/port/security. */
const MAIL_PROVIDERS = {
  hostinger: { label: 'Hostinger Email', host: 'smtp.hostinger.com', port: '465', secure: 'ssl', help: 'Use your full Hostinger mailbox address (e.g. hr@custin.in) and its mailbox password. Create the mailbox in hPanel → Emails.' },
  gmail: { label: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: '465', secure: 'ssl', help: 'Turn on 2-Step Verification on the Google account, then create an App Password (myaccount.google.com → Security → App passwords) and paste the 16-character app password here. The "From email" must be the same Gmail address or a verified alias.' },
  outlook: { label: 'Microsoft 365 / Outlook', host: 'smtp.office365.com', port: '587', secure: 'tls', help: 'Use the full mailbox address and password. SMTP AUTH must be enabled for the mailbox in Microsoft 365 admin.' },
  custom: { label: 'Custom SMTP', host: '', port: '587', secure: 'tls', help: 'Enter the SMTP details from your email provider.' },
};

const TABS = {
  general: ['company_name', 'company_address', 'company_phone', 'company_website', 'company_logo_url', 'hr_name', 'hr_email', 'weekly_off', 'offer_validity_days'],
  employee_id: ['emp_prefix', 'emp_padding', 'emp_next_seq'],
  email: ['smtp_provider', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'mail_from_email', 'mail_from_name', 'noreply_email', 'noreply_name'],
  offer: ['company_tagline', 'signatory_name', 'signatory_designation', 'default_work_location', 'employment_type_text', 'working_days_text', 'working_hours_text', 'offer_validity_days'],
  api: ['website_api_origin', 'careers_page_enabled'],
  attendance: ['late_per_halfday', 'unmarked_absent', 'leave_approval', 'regularize_days', 'geofence_enabled', 'sandwich_rule', 'probation_months', 'missed_out_alert', 'missed_out_alert_time'],
  hostinger: ['hostinger_mail_order_id', 'hr_mailbox_id', 'mailbox_local_pattern', 'mailbox_pass_pattern', 'webmail_url', 'mailbox_auto_create', 'mailbox_lock_on_exit'],
  payroll: ['salary_basic_pct', 'salary_hra_pct', 'salary_conveyance', 'salary_medical', 'gratuity_pct', 'ctc_include_pf', 'pf_rate', 'pf_wage_cap', 'esi_emp_rate', 'esi_er_rate', 'esi_limit', 'pt_amount', 'pt_threshold', 'company_bank_account', 'company_bank_ifsc'],
};

router.get('/settings', adminOnly, ah(async (req, res) => {
  const tab = ['general', 'employee_id', 'email', 'hostinger', 'attendance', 'payroll', 'offer', 'templates', 'api'].includes(req.query.tab) ? req.query.tab : 'general';
  if (tab === 'api' && !(await settings.get('website_api_key'))) await settings.set('website_api_key', U.token(20));
  const templates = {};
  for (const k of Object.keys(mailer.TEMPLATES)) templates[k] = { ...(await mailer.getTemplate(k)), label: mailer.TEMPLATES[k].label };
  const offerTpls = tab === 'offer' ? await db.q('SELECT * FROM offer_templates ORDER BY is_default DESC, active DESC, name') : [];
  const jobs = tab === 'api' ? await db.q("SELECT id, title FROM jobs WHERE status = 'open' ORDER BY title") : [];
  let hg = null;
  if (tab === 'hostinger') {
    const H = require('../hostinger');
    const s = await settings.all();
    hg = { orders: [], ordersError: null, boxes: [], boxesError: null, LOCAL_PATTERNS: H.LOCAL_PATTERNS, hasApi: !!s.hostinger_api_token, hasMail: !!s.hostinger_mail_token };
    const sample = { full_name: 'Karan Rajput', phone: '7042443914', date_of_joining: U.ymd() };
    hg.samplePass = H.passwordFor(sample, s.mailbox_pass_pattern);
    hg.sampleLocal = H.localPartFor(sample.full_name, s.mailbox_local_pattern);
    hg.passProblems = H.passwordProblems(hg.samplePass);
    if (hg.hasApi) { try { hg.orders = await H.listOrders(); } catch (e) { hg.ordersError = e.message; } }
    if (hg.hasMail) { try { hg.boxes = ((await H.me(true)) || {}).mailboxes || []; } catch (e) { hg.boxesError = e.message; } }
  }
  res.render('settings', { title: 'Settings', tab, MAIL_PROVIDERS, templates, offerTpls, jobs, hg, apiBase: svc.baseUrl(req), previewCode: await svc.previewEmpCode() });
}));

router.post('/settings', adminOnly, ah(async (req, res) => {
  const tab = req.body.tab;
  const b = req.body;
  if (TABS[tab]) {
    for (const k of TABS[tab]) {
      let v = k === 'weekly_off' ? [].concat(b.weekly_off || []).join(',') : U.str(b[k], 2000);
      // Duplicates are skipped automatically when generating, so any start number is safe
      if (k === 'emp_next_seq') v = String(Math.max(1, parseInt(v, 10) || 1));
      if (k === 'emp_padding') v = String(Math.min(8, Math.max(1, parseInt(v, 10) || 4)));
      if (['careers_page_enabled', 'unmarked_absent', 'geofence_enabled', 'ctc_include_pf', 'sandwich_rule', 'missed_out_alert', 'mailbox_auto_create', 'mailbox_lock_on_exit'].includes(k)) v = b[k] ? '1' : '0';
      if (k === 'mailbox_pass_pattern') {
        const H = require('../hostinger');
        const bad = H.passwordProblems(H.passwordFor({ full_name: 'Karan Rajput', phone: '7042443914' }, v));
        if (!v || bad.length) { flash(req, 'error', `Password pattern not saved: Hostinger needs ${bad.join(', ')}. Example: {Name4}@{MOB4}`); continue; }
      }
      if (k === 'mailbox_local_pattern' && !require('../hostinger').LOCAL_PATTERNS[v]) v = 'first.last';
      if (k === 'webmail_url' && !/^https?:\/\//.test(v)) v = 'https://mail.hostinger.com';
      if (['shift_start', 'shift_end', 'missed_out_alert_time'].includes(k) && !/^\d{2}:\d{2}$/.test(v)) continue;
      if (k === 'probation_months') v = String(Math.min(24, Math.max(0, parseInt(v, 10) || 0)));
      if (['grace_minutes', 'full_day_hours', 'half_day_hours', 'late_per_halfday'].includes(k)) v = String(Math.max(0, Number(v) || 0));
      if (k === 'leave_approval') v = v === 'hr' ? 'hr' : 'manager_hr';
      if (k === 'website_api_origin') v = v.replace(/\/+$/, '');
      await settings.set(k, v);
    }
    if (tab === 'hostinger') {
      const H = require('../hostinger');
      for (const k of ['hostinger_api_token', 'hostinger_mail_token']) {
        if (b[`clear_${k}`]) await settings.set(k, '');
        else if (b[k] && String(b[k]).trim()) await settings.set(k, String(b[k]).trim().slice(0, 500));
      }
      H.resetCache();
      // remember the domain of the chosen email order (used to show / check addresses)
      let domain = '';
      if (b.hostinger_mail_order_id) {
        try { const o = (await H.listOrders()).find((x) => String(x.id) === String(b.hostinger_mail_order_id)); domain = (o && o.domain && o.domain.name) || ''; } catch (e) { /* token not saved yet */ }
      }
      await settings.set('hostinger_mail_domain', domain);
    }
    if (tab === 'email') {
      if (b.smtp_pass) await settings.set('smtp_pass', b.smtp_pass.replace(/\s+/g, b.smtp_provider === 'gmail' ? '' : ' ').trim());
      if (b.clear_noreply) await settings.set('noreply_pass', '');
      else if (b.noreply_pass) await settings.set('noreply_pass', String(b.noreply_pass).trim().slice(0, 200));
      await settings.set('mail_enabled', b.mail_enabled ? '1' : '0');
    }
  } else if (tab === 'templates') {
    const key = b.key;
    if (mailer.TEMPLATES[key]) {
      if (b.reset) {
        await db.q('DELETE FROM settings WHERE k IN (?, ?)', [`tpl_${key}_subject`, `tpl_${key}_body`]);
        settings.reset();
      } else {
        await settings.set(`tpl_${key}_subject`, U.str(b.subject, 255));
        await settings.set(`tpl_${key}_body`, String(b.body || ''));
      }
    }
  }
  flash(req, 'success', 'Settings saved.');
  res.redirect(`/settings?tab=${encodeURIComponent(tab || 'general')}${b.key ? '#' + encodeURIComponent(b.key) : ''}`);
}));

router.post('/settings/test-email', adminOnly, ah(async (req, res) => {
  const to = U.str(req.body.to, 190) || req.session.user.email;
  const r = await mailer.sendMail({
    to, subject: 'HRMS test email ✔', template: 'test',
    html: `<p>Hello,</p><p>This is a test email from your HRMS. If you received this, your email settings are working correctly.</p><p>Sent at ${U.fdatetime(U.nowSql())}.</p>`,
  });
  flash(req, r.ok ? 'success' : 'error', r.ok ? `Test email sent to ${to}.` : `Email failed: ${r.error}`);
  res.redirect('/settings?tab=email');
}));

/* ================= EMAIL TEMPLATE PREVIEW ================= */

router.get('/settings/templates/:key/preview', adminOnly, ah(async (req, res) => {
  if (!mailer.TEMPLATES[req.params.key]) return res.status(404).send('Unknown template');
  const m = await mailer.renderTemplate(req.params.key, mailer.SAMPLE_VARS);
  res.send(await mailer.previewPage({ to: mailer.SAMPLE_VARS.candidate_email, subject: m.subject, html: m.html, note: mailer.TEMPLATES[req.params.key].label + ' · sample data' }));
}));

/** Preview unsaved edits (form posts here with formtarget=_blank). */
router.post('/settings/templates/preview', adminOnly, ah(async (req, res) => {
  const key = req.body.key;
  if (!mailer.TEMPLATES[key]) return res.status(404).send('Unknown template');
  const m = await mailer.renderTemplate(key, mailer.SAMPLE_VARS, { subject: String(req.body.subject || ''), body: String(req.body.body || '') });
  res.send(await mailer.previewPage({ to: mailer.SAMPLE_VARS.candidate_email, subject: m.subject, html: m.html, note: 'unsaved changes · sample data' }));
}));

/* ================= OFFER LETTER TEMPLATES ================= */

const SAMPLE_OFFER = { designation: 'Academic Counsellor', department_id: null, joining_date: U.addDays(U.ymd(), 7), ctc_annual: 384000, expiry_date: U.addDays(U.ymd(), 5), candidate_address: 'Sector 62, Noida, Uttar Pradesh' };
const SAMPLE_CAND = { name: 'Ravi Kumar', email: 'ravi@example.com', location: 'Noida' };

router.get('/offer-templates/new', adminOnly, (req, res) => res.render('offer_template', { title: 'New Offer Template', t: { active: 1 }, PLACEHOLDERS }));

router.get('/offer-templates/:id', adminOnly, ah(async (req, res) => {
  const t = await db.row('SELECT * FROM offer_templates WHERE id = ?', [req.params.id]);
  if (!t) return res.redirect('/settings?tab=offer');
  res.render('offer_template', { title: `Offer Template – ${t.name}`, t, PLACEHOLDERS });
}));

router.post('/offer-templates/preview', adminOnly, ah(async (req, res) => {
  const sampleDept = await db.row("SELECT id FROM departments WHERE name LIKE '%Sales%' ORDER BY id LIMIT 1");
  const body = await svc.buildOfferBody({ ...SAMPLE_OFFER, designation: U.str(req.body.sample_designation, 150) || SAMPLE_OFFER.designation, department_id: sampleDept ? sampleDept.id : null }, SAMPLE_CAND, { body: String(req.body.body || '') });
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Offer letter preview</title><link rel="stylesheet" href="/style.css"></head><body style="background:#e5e7eb;padding:20px"><div class="paper" style="max-width:820px;margin:0 auto">${body}</div></body></html>`);
}));

router.post('/offer-templates/save', adminOnly, ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  if (b.action === 'delete' && id) {
    const t = await db.row('SELECT * FROM offer_templates WHERE id = ?', [id]);
    if (t && t.is_default) { flash(req, 'error', 'Make another template the default before deleting this one.'); return res.redirect(`/offer-templates/${id}`); }
    await db.q('DELETE FROM offer_templates WHERE id = ?', [id]);
    flash(req, 'success', 'Template deleted.');
    return res.redirect('/settings?tab=offer');
  }
  if (b.action === 'default' && id) {
    await db.q('UPDATE offer_templates SET is_default = (id = ?)', [id]);
    flash(req, 'success', 'Default template updated.');
    return res.redirect('/settings?tab=offer');
  }
  const data = { name: U.str(b.name, 150), match_keywords: U.str(b.match_keywords, 255), body: String(b.body || ''), active: b.active ? 1 : 0, updated_at: U.nowSql() };
  if (!data.name || !data.body.trim()) { flash(req, 'error', 'Name and letter content are required.'); return res.redirect(id ? `/offer-templates/${id}` : '/offer-templates/new'); }
  let newId = id;
  if (id) await db.update('offer_templates', data, id);
  else newId = await db.insert('offer_templates', data);
  flash(req, 'success', 'Template saved.');
  res.redirect(`/offer-templates/${newId}`);
}));

/* ================= LOGO ================= */

router.post('/settings/logo', adminOnly, upload, ah(async (req, res) => {
  if (req.body.remove) {
    await db.q("DELETE FROM files WHERE owner_type = 'company' AND doc_type = 'logo'");
    await settings.set('company_logo_url', '');
    flash(req, 'success', 'Logo removed.');
    return res.redirect('/settings?tab=general');
  }
  const f = fileOf(req, 'logo');
  if (req.uploadError) flash(req, 'error', req.uploadError);
  else if (!f || !/\.(png|jpe?g|webp)$/i.test(f.originalname)) flash(req, 'error', 'Upload a PNG, JPG or WEBP image.');
  else if (f.size > 1024 * 1024) flash(req, 'error', 'Logo must be under 1 MB.');
  else {
    // Crop empty borders so the logo looks big and sharp in the app, letters and emails
    try {
      const t = await require('../image').trimLogo(f.buffer);
      f.buffer = t.buffer; f.size = t.buffer.length; f.mimetype = 'image/png'; f.originalname = f.originalname.replace(/.[a-z]+$/i, '') + '.png';
    } catch (e) { console.error('logo trim failed', e.message); }
    await db.q("DELETE FROM files WHERE owner_type = 'company' AND doc_type = 'logo'");
    const id = await saveFile(f, 'company', 0, 'logo', 'admin');
    await settings.set('company_logo_url', `/logo?v=${id}`);
    flash(req, 'success', 'Logo updated. It now appears in the app, letters, payslips and emails.');
  }
  res.redirect('/settings?tab=general');
}));

/* ================= ATTENDANCE LOCATIONS (geofence) ================= */

router.get('/locations', adminOnly, ah(async (req, res) => {
  const locations = await db.q(
    `SELECT l.*, (SELECT COUNT(*) FROM employees e WHERE e.att_location_id = l.id AND e.status = 'active') emps FROM work_locations l ORDER BY l.active DESC, l.name`
  );
  const edit = req.query.edit ? locations.find((l) => String(l.id) === String(req.query.edit)) : null;
  const anywhere = await db.q("SELECT id, emp_code, full_name FROM employees WHERE att_anywhere = 1 AND status = 'active' ORDER BY emp_code");
  res.render('locations', { title: 'Attendance Locations', locations, edit, anywhere });
}));

router.post('/locations', adminOnly, ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  if (b.action === 'delete' && id) {
    await db.q('UPDATE employees SET att_location_id = NULL WHERE att_location_id = ?', [id]);
    await db.q('DELETE FROM work_locations WHERE id = ?', [id]);
    flash(req, 'success', 'Location deleted.');
    return res.redirect('/locations');
  }
  if (b.action === 'toggle' && id) {
    await db.q('UPDATE work_locations SET active = 1 - active WHERE id = ?', [id]);
    return res.redirect('/locations');
  }
  const lat = U.numOrNull(b.latitude);
  const lng = U.numOrNull(b.longitude);
  const data = { name: U.str(b.name, 150), address: U.str(b.address, 255) || null, latitude: lat, longitude: lng, radius_m: Math.min(5000, Math.max(20, U.intOrNull(b.radius_m) || 150)) };
  if (!data.name || lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    flash(req, 'error', 'Name and valid latitude / longitude are required.');
    return res.redirect('/locations' + (id ? `?edit=${id}` : ''));
  }
  if (id) await db.update('work_locations', data, id);
  else await db.insert('work_locations', { ...data, active: 1 });
  flash(req, 'success', 'Location saved.');
  res.redirect('/locations');
}));

router.post('/locations/settings', adminOnly, ah(async (req, res) => {
  await settings.set('geofence_enabled', req.body.geofence_enabled ? '1' : '0');
  await settings.set('geofence_tolerance', String(Math.max(0, U.intOrNull(req.body.geofence_tolerance) ?? 25)));
  await settings.set('geofence_max_accuracy', String(Math.max(20, U.intOrNull(req.body.geofence_max_accuracy) || 200)));
  flash(req, 'success', 'Geofence settings saved.');
  res.redirect('/locations');
}));

/* ================= USERS ================= */

router.get('/users', adminOnly, ah(async (req, res) => {
  const users = await db.q("SELECT u.*, e.emp_code, e.full_name emp_name, e.designation FROM users u LEFT JOIN employees e ON e.id = u.employee_id ORDER BY FIELD(u.role,'admin','hr','employee'), u.name");
  const freeEmps = await db.q(
    `SELECT e.id, e.emp_code, e.full_name, e.email, e.personal_email, e.designation FROM employees e LEFT JOIN users u ON u.employee_id = e.id
     WHERE u.id IS NULL AND e.status IN ('active','onboarding') ORDER BY e.full_name`
  );
  res.render('users', { title: 'Users & Roles', users, freeEmps, openNew: req.query.new === '1', MODULES: require('../modules').MODULES });
}));

router.post('/users', adminOnly, ah(async (req, res) => {
  const b = req.body;
  const id = U.intOrNull(b.id);
  const role = ['admin', 'hr', 'employee'].includes(b.role) ? b.role : 'hr';
  if (b.action === 'create') {
    const email = U.str(b.email, 190).toLowerCase();
    const name = U.str(b.name, 150);
    const empId = U.intOrNull(b.employee_id);
    if (!name || !U.isEmail(email)) { flash(req, 'error', 'Name and valid email are required.'); return res.redirect('/users?new=1'); }
    if (await db.row('SELECT id FROM users WHERE email = ?', [email])) { flash(req, 'error', 'A user with this email already exists.'); return res.redirect('/users?new=1'); }
    if (role === 'employee' && !empId) { flash(req, 'error', 'Select the employee this login belongs to.'); return res.redirect('/users?new=1'); }
    if (empId) {
      if (!(await db.row('SELECT id FROM employees WHERE id = ?', [empId]))) { flash(req, 'error', 'Employee not found.'); return res.redirect('/users?new=1'); }
      if (await db.row('SELECT id FROM users WHERE employee_id = ?', [empId])) { flash(req, 'error', 'This employee already has a login.'); return res.redirect('/users?new=1'); }
    }
    const given = String(b.password || '');
    if (given && given.length < 8) { flash(req, 'error', 'Password must be at least 8 characters.'); return res.redirect('/users?new=1'); }
    const pass = given || U.tempPassword();
    await db.insert('users', {
      name, email, role, employee_id: empId || null, password_hash: bcrypt.hashSync(pass, 10), active: 1, must_change_password: given && !b.force_change ? 0 : 1,
    });
    const sendMail = !given || !!b.send_email;
    if (sendMail) {
      const emp = empId ? await db.row('SELECT emp_code FROM employees WHERE id = ?', [empId]) : null;
      mailer.queueTemplate('welcome', email, { candidate_name: name, emp_code: (emp && emp.emp_code) || '-', login_email: email, temp_password: pass, login_url: `${svc.baseUrl(req)}/login` });
    }
    flash(req, 'success', `User ${name} created as ${role.toUpperCase()}.${given ? '' : ` Temporary password: ${pass}.`}${sendMail ? ' Login details emailed.' : ''}`);
  } else if (id) {
    if (id === req.session.user.id && b.action !== 'reset') { flash(req, 'error', 'You cannot change your own role or status.'); return res.redirect('/users'); }
    if (b.action === 'role') await db.update('users', { role }, id);
    if (b.action === 'modules') {
      const M = require('../modules');
      const pick = [].concat(b.modules || []).filter((k) => M.MODULES[k]);
      if (!pick.length) { flash(req, 'error', 'Allow at least one module (or change the role to Employee).'); return res.redirect('/users'); }
      await db.update('users', { modules: pick.length === M.KEYS.length ? null : M.KEYS.filter((k) => pick.includes(k)).join(',') }, id);
    }
    if (b.action === 'toggle') await db.q('UPDATE users SET active = 1 - active WHERE id = ?', [id]);
    if (b.action === 'reset') {
      const pass = U.tempPassword();
      await db.update('users', { password_hash: bcrypt.hashSync(pass, 10), must_change_password: 1 }, id);
      flash(req, 'success', `New temporary password: ${pass}`);
      return res.redirect('/users');
    }
    if (b.action === 'delete') {
      const admins = await db.val("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1 AND id <> ?", [id]);
      if (!admins) { flash(req, 'error', 'At least one active admin is required.'); return res.redirect('/users'); }
      await db.q('DELETE FROM users WHERE id = ?', [id]);
    }
    flash(req, 'success', 'User updated.');
  }
  res.redirect('/users');
}));

/* ================= EMAIL LOG ================= */

router.post('/settings/api-key', adminOnly, ah(async (req, res) => {
  await settings.set('website_api_key', U.token(20));
  flash(req, 'success', 'New API key generated. Update it on your website.');
  res.redirect('/settings?tab=api');
}));

/* Audit log: who did what (candidate / hiring activity) + every email sent */
router.get('/audit-log', adminOnly, ah(async (req, res) => {
  const view = ['emails', 'system'].includes(req.query.view) ? req.query.view : 'activity';
  const q = U.str(req.query.q, 100);
  const like = `%${q}%`;
  let rows;
  if (view === 'system') {
    rows = await db.q(`SELECT * FROM audit_log ${q ? 'WHERE user_name LIKE ? OR action LIKE ? OR path LIKE ? OR ip LIKE ?' : ''} ORDER BY id DESC LIMIT 500`, q ? [like, like, like, like] : []);
  } else if (view === 'emails') {
    rows = await db.q(`SELECT id, to_email, subject, template, status, error, created_at, body IS NOT NULL has_body FROM email_log
      ${q ? 'WHERE to_email LIKE ? OR subject LIKE ?' : ''} ORDER BY id DESC LIMIT 300`, q ? [like, like] : []);
  } else {
    rows = await db.q(`SELECT a.*, c.name cand_name, u.name user_name FROM candidate_activity a LEFT JOIN candidates c ON c.id = a.candidate_id LEFT JOIN users u ON u.id = a.user_id
      ${q ? 'WHERE a.action LIKE ? OR c.name LIKE ? OR u.name LIKE ?' : ''} ORDER BY a.id DESC LIMIT 300`, q ? [like, like, like] : []);
  }
  res.render('audit_log', { title: 'Settings', tab: 'audit', view, rows, q });
}));

router.get('/email-log', ah(async (req, res) => {
  const logs = await db.q('SELECT id, to_email, subject, template, status, error, created_at, body IS NOT NULL has_body FROM email_log ORDER BY id DESC LIMIT 300');
  res.render('email_log', { title: 'Email Log', logs });
}));

router.get('/email-log/:id', ah(async (req, res) => {
  const l = await db.row('SELECT * FROM email_log WHERE id = ?', [req.params.id]);
  if (!l) return res.redirect('/email-log');
  if (!l.body) return res.send('<p style="font-family:Arial;padding:20px">The content of this email was not stored (sent before email previews were added).</p>');
  res.send(await mailer.previewPage({ to: l.to_email, subject: l.subject, html: l.body, note: `${l.status} · ${U.fdatetime(l.created_at)}` }));
}));

module.exports = router;
