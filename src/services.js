'use strict';
const bcrypt = require('bcryptjs');
const db = require('./db');
const settings = require('./settings');
const mailer = require('./mailer');
const config = require('./config');
const U = require('./util');

function baseUrl(req) {
  if (config.appUrl) return config.appUrl;
  const proto = (req && (req.headers['x-forwarded-proto'] || req.protocol)) || 'http';
  return `${String(proto).split(',')[0]}://${req ? req.get('host') : 'localhost'}`;
}

async function logActivity(candidateId, userId, action) {
  await db.q('INSERT INTO candidate_activity (candidate_id, user_id, action) VALUES (?,?,?)', [candidateId, userId || null, String(action).slice(0, 500)]);
}

/* ---------------- Employee ID ---------------- */

function formatEmpCode(prefix, padding, seq) {
  const now = new Date();
  const p = String(prefix || '')
    .replace(/\{YYYY\}/g, String(now.getFullYear()))
    .replace(/\{YY\}/g, String(now.getFullYear()).slice(-2))
    .replace(/\{MM\}/g, String(now.getMonth() + 1).padStart(2, '0'));
  return p + String(seq).padStart(Math.max(1, parseInt(padding, 10) || 4), '0');
}

/** Next employee code, generated atomically inside a transaction (c = tx connection). */
async function nextEmpCode(c) {
  const r = await c.row("SELECT v FROM settings WHERE k = 'emp_next_seq' FOR UPDATE");
  const prefix = (await c.row("SELECT v FROM settings WHERE k = 'emp_prefix'"))?.v ?? 'CUS';
  const padding = (await c.row("SELECT v FROM settings WHERE k = 'emp_padding'"))?.v ?? '4';
  let seq = Math.max(1, parseInt(r?.v || '1', 10) || 1);
  let code;
  for (;;) {
    code = formatEmpCode(prefix, padding, seq);
    const exists = await c.row('SELECT id FROM employees WHERE emp_code = ?', [code]);
    if (!exists) break;
    seq++;
  }
  await c.q("INSERT INTO settings (k, v) VALUES ('emp_next_seq', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [String(seq + 1)]);
  return code;
}

async function previewEmpCode() {
  const s = await settings.all();
  return formatEmpCode(s.emp_prefix, s.emp_padding, s.emp_next_seq || 1);
}

/** Create an employee with an auto-generated emp_code. Returns {id, emp_code}. */
async function createEmployee(data) {
  const out = await db.tx(async (c) => {
    const emp_code = await nextEmpCode(c);
    const row = { ...data, emp_code };
    const cols = Object.keys(row);
    const res = await c.q(
      `INSERT INTO employees (${cols.map((k) => '`' + k + '`').join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
      cols.map((k) => row[k])
    );
    return { id: res.insertId, emp_code };
  });
  settings.reset();
  return out;
}

/* ---------------- Salary ---------------- */

async function salarySplit(ctcAnnual) {
  const s = await settings.all();
  const monthly = U.round2(Number(ctcAnnual || 0) / 12);
  const basic = Math.round((monthly * Number(s.salary_basic_pct || 50)) / 100);
  let hra = Math.round((basic * Number(s.salary_hra_pct || 40)) / 100);
  let conveyance = Number(s.salary_conveyance || 0);
  let medical = Number(s.salary_medical || 0);
  let special = U.round2(monthly - basic - hra - conveyance - medical);
  if (special < 0) {
    conveyance = 0;
    medical = 0;
    special = U.round2(monthly - basic - hra);
  }
  if (special < 0) {
    hra = U.round2(monthly - basic);
    special = 0;
  }
  return { monthly, basic, hra, conveyance, medical, special };
}

function salaryTableHtml(sp) {
  const rows = [
    ['Basic Salary', sp.basic],
    ['House Rent Allowance (HRA)', sp.hra],
    ['Conveyance Allowance', sp.conveyance],
    ['Medical Allowance', sp.medical],
    ['Special Allowance', sp.special],
  ].filter((r) => r[1] > 0);
  const td = 'style="border:1px solid #d1d5db;padding:6px 10px"';
  const tdr = 'style="border:1px solid #d1d5db;padding:6px 10px;text-align:right"';
  return `<table style="border-collapse:collapse;width:100%;max-width:520px;margin:8px 0 14px">
<tr><th ${td}>Component</th><th ${tdr}>Monthly (₹)</th><th ${tdr}>Annual (₹)</th></tr>
${rows.map((r) => `<tr><td ${td}>${r[0]}</td><td ${tdr}>${U.inr(r[1])}</td><td ${tdr}>${U.inr(r[1] * 12)}</td></tr>`).join('\n')}
<tr><th ${td}>Total (Gross)</th><th ${tdr}>${U.inr(sp.monthly)}</th><th ${tdr}>${U.inr(sp.monthly * 12)}</th></tr></table>`;
}

/* ---------------- Offers ---------------- */

/** Active offer templates, default first. */
async function offerTemplates() {
  return db.q('SELECT * FROM offer_templates WHERE active = 1 ORDER BY is_default DESC, name');
}

const normName = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Designation master list (Settings → Designations). */
async function designationList(activeOnly = true) {
  return db.q(`SELECT g.*, d.name dept, t.name tpl FROM designations g LEFT JOIN departments d ON d.id = g.department_id
    LEFT JOIN offer_templates t ON t.id = g.template_id ${activeOnly ? 'WHERE g.active = 1' : ''} ORDER BY g.name`);
}

/** Template for a designation: the one linked in Designations, else keyword match (longest wins), else the default. */
function matchTemplate(templates, designation, desigs = []) {
  const g = desigs.find((x) => normName(x.name) === normName(designation));
  if (g && g.template_id) {
    const t = templates.find((x) => x.id === g.template_id);
    if (t) return t;
  }
  const d = ` ${String(designation || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  let best = null;
  let bestLen = 0;
  for (const t of templates) {
    for (const kw of String(t.match_keywords || '').split(',')) {
      const k = kw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (k && d.includes(` ${k} `) && k.length > bestLen) { best = t; bestLen = k.length; }
    }
  }
  return best || templates.find((t) => t.is_default) || templates[0] || null;
}

async function resolveTemplate(templateId, designation) {
  const list = await offerTemplates();
  if (templateId) {
    const t = list.find((x) => String(x.id) === String(templateId)) || (await db.row('SELECT * FROM offer_templates WHERE id = ?', [templateId]));
    if (t) return t;
  }
  return matchTemplate(list, designation, await designationList());
}

const dmy = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');

function letterheadHtml(s) {
  const tagline = s.company_tagline ? `<div style="font-style:italic;color:#6b7280;font-size:13px">${U.esc(s.company_tagline)}</div>` : '';
  // A logo usually contains the company name already, so show it large instead of repeating the name
  const head = s.company_logo_url
    ? `<img src="${U.esc(s.company_logo_url)}" alt="${U.esc(s.company_name)}" style="max-height:80px;max-width:360px">`
    : `<div style="font-size:26px;font-weight:800;color:#1f3b63;letter-spacing:.5px">${U.esc(String(s.company_name || '').toUpperCase())}</div>`;
  return `<div style="text-align:center;border-bottom:2px solid #2b6cb0;padding-bottom:8px;margin-bottom:16px">${head}${s.company_logo_url ? '' : tagline}</div>`;
}

/** Build the offer letter HTML from a template (offer.template_id, or auto-picked by designation). */
async function buildOfferBody(offer, candidate, tplOverride) {
  const s = await settings.all();
  const tpl = tplOverride || (await resolveTemplate(offer.template_id, offer.designation));
  const dept = offer.department_id ? await db.val('SELECT name FROM departments WHERE id = ?', [offer.department_id]) : '';
  const sp = await salarySplit(offer.ctc_annual);
  const vars = {
    letterhead: letterheadHtml(s),
    date: dmy(U.ymd()),
    candidate_name: candidate.name,
    candidate_first_name: String(candidate.name).split(' ')[0],
    candidate_email: candidate.email,
    candidate_address: offer.candidate_address || candidate.location || '',
    designation: offer.designation,
    department: dept || '-',
    joining_date: dmy(offer.joining_date),
    work_location: offer.work_location || s.default_work_location || s.company_address || '-',
    employment_type: s.employment_type_text || 'Full-Time',
    working_days: s.working_days_text || 'Monday to Saturday',
    working_hours: s.working_hours_text || 'As per company policy',
    reporting_to: offer.reporting_to || 'your reporting manager',
    ctc_annual: U.money(offer.ctc_annual),
    ctc_monthly: U.money(U.round2(Number(offer.ctc_annual || 0) / 12)),
    ctc_words: U.amountInWords(offer.ctc_annual),
    ojt_team_target: offer.ojt_team_target || 'Team target as assigned by the management',
    expiry_date: U.fdate(offer.expiry_date) || 'the date communicated by HR',
    company_name: s.company_name,
    company_name_upper: String(s.company_name || '').toUpperCase(),
    company_tagline: s.company_tagline,
    company_address: s.company_address,
    hr_name: s.hr_name,
    signatory_name: s.signatory_name || s.hr_name,
    signatory_designation: s.signatory_designation || 'HR',
    salary_table: salaryTableHtml(sp),
  };
  return U.renderTpl(tpl ? tpl.body : s.offer_template, vars, ['salary_table', 'letterhead']);
}

/** Mark a draft offer as sent and email the candidate. Returns the mail result. */
async function sendOffer(offerId, req) {
  const o = await db.row('SELECT o.*, c.name cand_name, c.email cand_email FROM offers o JOIN candidates c ON c.id = o.candidate_id WHERE o.id = ?', [offerId]);
  const tok = o.token || U.token(24);
  await db.update('offers', { status: 'sent', token: tok, sent_at: U.nowSql() }, o.id);
  await db.update('candidates', { status: 'offered', updated_at: U.nowSql() }, o.candidate_id);
  const r = await mailer.sendTemplate('offer_letter', o.cand_email, offerEmailVars(o, `${baseUrl(req)}/offer/${tok}`), { attachments: await offerAttachment(o) });
  await logActivity(o.candidate_id, req?.session?.user?.id, `Offer letter sent to ${o.cand_email}${r.ok ? '' : ' (email failed: ' + r.error + ')'}`);
  return r;
}

/** Offer letter PDF as a nodemailer attachment (empty list if PDF generation fails, so the email still goes). */
/** Active employees for "Reporting to" dropdowns. */
async function managerList() {
  return db.q("SELECT id, full_name, emp_code, designation FROM employees WHERE status IN ('active','onboarding') ORDER BY full_name");
}

/** Letter HTML; once accepted, the candidate's e-signature, date/time and IP are stamped on it. */
function signedOfferBody(o) {
  let body = String(o.body || '');
  if (o.status !== 'accepted' || !o.signature_name) return body;
  const name = U.esc(o.signature_name);
  const t = String(o.responded_at || '');
  const hh = parseInt(t.slice(11, 13), 10) || 0;
  const dmyWhen = `${dmy(t.slice(0, 10))}, ${String(hh % 12 || 12).padStart(2, '0')}:${t.slice(14, 16)} ${hh < 12 ? 'AM' : 'PM'}`;
  const i = body.search(/Candidate Signature/i);
  if (i >= 0) {
    const tail = body.slice(i)
      .replace(/(Candidate Signature:?\s*(?:<\/strong>|<\/b>)?\s*)_{4,}/i, `$1&nbsp;<strong>${name}</strong> (e-signed)`)
      .replace(/(Date:?\s*(?:<\/strong>|<\/b>)?\s*)_{4,}/i, `$1${dmyWhen} IST`);
    body = body.slice(0, i) + tail;
  }
  const row = (l, v) => `<tr><td style="border:1px solid #b7dfc4;padding:5px 9px;width:32%;color:#166534">${l}</td><td style="border:1px solid #b7dfc4;padding:5px 9px"><strong>${v}</strong></td></tr>`;
  return `${body}<h3 style="color:#166534;font-size:14px;margin:16px 0 6px">Digital Acceptance Record</h3>
<table style="border-collapse:collapse;width:100%;font-size:12px;background:#f0fdf4">
${row('Status', 'ACCEPTED ONLINE')}${row('Accepted by (e-signature)', name)}${row('Date &amp; time', `${dmyWhen} (IST)`)}${row('IP address', U.esc(o.response_ip || '-'))}${row('Offer reference', `OFR-${String(o.id).padStart(5, '0')}`)}
</table>
<p style="font-size:11px;color:#6b7280">This letter was accepted electronically by the candidate by typing their full name as signature on the secure offer link.</p>`;
}

/** {filename, buffer} – signed copy once the offer is accepted. */
async function offerPdf(o) {
  const { letterPdf, pdfFileName } = require('./pdf');
  const signed = o.status === 'accepted' && o.signature_name;
  const buffer = await letterPdf(signedOfferBody(o), { title: `${signed ? 'Signed ' : ''}Offer Letter – ${o.cand_name}` });
  return { filename: pdfFileName(o.cand_name, signed ? 'Signed_Offer_Letter' : 'Offer_Letter'), buffer };
}

async function offerAttachment(o) {
  try {
    const p = await offerPdf(o);
    return [{ filename: p.filename, content: p.buffer, contentType: 'application/pdf' }];
  } catch (e) {
    console.error('Offer PDF failed:', e.message);
    return [];
  }
}

function offerEmailVars(o, link) {
  return {
    candidate_name: o.cand_name, designation: o.designation, ctc_annual: U.money(o.ctc_annual), joining_date: U.fdate(o.joining_date),
    expiry_date: U.fdate(o.expiry_date) || 'the date mentioned in the letter', offer_link: link,
  };
}

/** Create / replace an employee's salary structure from annual CTC. */
async function saveSalaryFromCtc(empId, ctcAnnual, effectiveFrom) {
  const sp = await salarySplit(ctcAnnual);
  await db.q(
    `INSERT INTO salary_structures (employee_id, ctc_annual, basic, hra, conveyance, medical, special, effective_from, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE ctc_annual = VALUES(ctc_annual), basic = VALUES(basic), hra = VALUES(hra),
     conveyance = VALUES(conveyance), medical = VALUES(medical), special = VALUES(special), effective_from = VALUES(effective_from), updated_at = VALUES(updated_at)`,
    [empId, ctcAnnual, sp.basic, sp.hra, sp.conveyance, sp.medical, sp.special, effectiveFrom || null, U.nowSql()]
  );
}

/** Candidate accepted the offer → create employee (auto ID), start onboarding, send emails. */
async function acceptOffer(offer, { signature, remarks, ip }, req) {
  const cand = await db.row('SELECT * FROM candidates WHERE id = ?', [offer.candidate_id]);
  await db.update('offers', { status: 'accepted', responded_at: U.nowSql(), signature_name: signature, response_remarks: remarks || null, response_ip: ip || null }, offer.id);
  await db.update('candidates', { status: 'offer_accepted', updated_at: U.nowSql() }, cand.id);
  await logActivity(cand.id, null, `Offer accepted online (signed as "${signature}")`);

  let emp = await db.row('SELECT * FROM employees WHERE candidate_id = ?', [cand.id]);
  if (!emp) {
    const { id } = await createEmployee({
      candidate_id: cand.id,
      offer_id: offer.id,
      full_name: cand.name,
      personal_email: cand.email,
      phone: cand.phone,
      department_id: offer.department_id,
      designation: offer.designation,
      reporting_to: offer.reporting_to,
      work_location: offer.work_location,
      date_of_joining: offer.joining_date,
      status: 'onboarding',
      onboarding_status: 'pending',
      onboarding_token: U.token(24),
    });
    emp = await db.row('SELECT * FROM employees WHERE id = ?', [id]);
    const sp = await salarySplit(offer.ctc_annual);
    await db.q(
      `INSERT INTO salary_structures (employee_id, ctc_annual, basic, hra, conveyance, medical, special, effective_from, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE ctc_annual = VALUES(ctc_annual)`,
      [emp.id, offer.ctc_annual, sp.basic, sp.hra, sp.conveyance, sp.medical, sp.special, offer.joining_date, U.nowSql()]
    );
    await logActivity(cand.id, null, `Employee created with ID ${emp.emp_code}; onboarding started`);
  }

  const base = baseUrl(req);
  const signed = await db.row('SELECT o.*, c.name cand_name FROM offers o JOIN candidates c ON c.id = o.candidate_id WHERE o.id = ?', [offer.id]);
  const attachments = await offerAttachment(signed);
  mailer.queueTemplate('offer_accepted_candidate', cand.email, {
    candidate_name: cand.name,
    emp_code: emp.emp_code,
    joining_date: U.fdate(emp.date_of_joining),
    onboarding_link: `${base}/onboard/${emp.onboarding_token}`,
  }, { attachments });
  mailer.queueTemplate('hr_offer_response', await mailer.hrRecipients(), {
    candidate_name: cand.name,
    designation: offer.designation,
    status: 'accepted',
    remarks: remarks || '-',
    extra: `Employee ID ${emp.emp_code} has been generated and the onboarding form was sent to the candidate.`,
    link: `${base}/employees/${emp.id}`,
  }, { attachments });
  return emp;
}

async function sendOnboardingLink(emp, req) {
  let tok = emp.onboarding_token;
  if (!tok) {
    tok = U.token(24);
    await db.update('employees', { onboarding_token: tok }, emp.id);
  }
  return mailer.sendTemplate('onboarding_link', [emp.personal_email || emp.email], {
    candidate_name: emp.full_name,
    emp_code: emp.emp_code,
    onboarding_link: `${baseUrl(req)}/onboard/${tok}`,
  });
}

/** HR verified onboarding → employee active, login created, welcome email sent. */
async function activateEmployee(empId, req) {
  const emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
  if (!emp) throw new Error('Employee not found');
  const loginEmail = (emp.email || emp.personal_email || '').toLowerCase();
  if (!U.isEmail(loginEmail)) throw new Error('Set an official or personal email for the employee before activation.');

  let user = await db.row('SELECT * FROM users WHERE employee_id = ?', [emp.id]);
  let tempPass = null;
  if (!user) {
    const clash = await db.row('SELECT id FROM users WHERE email = ?', [loginEmail]);
    if (clash) throw new Error(`A login with ${loginEmail} already exists. Change the employee's email or link manually in Users.`);
    tempPass = U.tempPassword();
    await db.insert('users', {
      name: emp.full_name, email: loginEmail, password_hash: bcrypt.hashSync(tempPass, 10), role: 'employee', employee_id: emp.id, active: 1, must_change_password: 1,
    });
  }
  await db.update('employees', { status: 'active', onboarding_status: 'verified', updated_at: U.nowSql() }, emp.id);
  if (emp.candidate_id) {
    await db.update('candidates', { status: 'hired', updated_at: U.nowSql() }, emp.candidate_id);
    await logActivity(emp.candidate_id, req?.session?.user?.id, `Onboarding verified – employee ${emp.emp_code} activated (Hired)`);
  }
  if (tempPass) {
    const to = [...new Set([emp.email, emp.personal_email].filter(U.isEmail))];
    mailer.queueTemplate('welcome', to, {
      candidate_name: emp.full_name, emp_code: emp.emp_code, login_email: loginEmail, temp_password: tempPass, login_url: `${baseUrl(req)}/login`,
    });
  }
  return { loginEmail, tempPass };
}

/* ---------------- Leave & attendance ---------------- */

async function weeklyOffs() {
  return String(await settings.get('weekly_off', '0'))
    .split(',')
    .map((x) => parseInt(x, 10))
    .filter((x) => !isNaN(x));
}

/** Working days between two dates (excludes weekly offs and holidays). */
async function leaveDays(from, to, halfDay) {
  if (!from || !to || to < from) return 0;
  if (halfDay && from === to) return 0.5;
  const offs = await weeklyOffs();
  const hols = new Set((await db.q('SELECT hdate FROM holidays WHERE hdate BETWEEN ? AND ?', [from, to])).map((r) => r.hdate));
  let n = 0;
  for (let d = from; d <= to; d = U.addDays(d, 1)) {
    if (!offs.includes(U.parseDate(d).getDay()) && !hols.has(d)) n++;
  }
  return n;
}

async function leaveBalances(empId, year) {
  const types = await db.q('SELECT * FROM leave_types WHERE active = 1 ORDER BY id');
  const used = await db.q(
    `SELECT leave_type_id, status, SUM(days) d FROM leave_requests WHERE employee_id = ? AND YEAR(from_date) = ? AND status IN ('approved','pending') GROUP BY leave_type_id, status`,
    [empId, year]
  );
  return types.map((t) => {
    const ap = used.find((u) => u.leave_type_id === t.id && u.status === 'approved');
    const pe = used.find((u) => u.leave_type_id === t.id && u.status === 'pending');
    const usedDays = Number(ap?.d || 0);
    return { ...t, used: usedDays, pending: Number(pe?.d || 0), balance: Number(t.annual_quota) - usedDays };
  });
}

/** On approval: write leave / lwp attendance marks for working days in range. */
async function markLeaveAttendance(lr) {
  const lt = await db.row('SELECT * FROM leave_types WHERE id = ?', [lr.leave_type_id]);
  const status = lt && lt.is_paid ? (lr.half_day ? 'half_day' : 'leave') : 'lwp';
  const offs = await weeklyOffs();
  const hols = new Set((await db.q('SELECT hdate FROM holidays WHERE hdate BETWEEN ? AND ?', [lr.from_date, lr.to_date])).map((r) => r.hdate));
  for (let d = lr.from_date; d <= lr.to_date; d = U.addDays(d, 1)) {
    if (offs.includes(U.parseDate(d).getDay()) || hols.has(d)) continue;
    await db.q(
      `INSERT INTO attendance (employee_id, att_date, status, note) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE status = VALUES(status), note = VALUES(note)`,
      [lr.employee_id, d, status, `${lt ? lt.code : 'Leave'} (approved)`]
    );
  }
}

/* ---------------- Geo-fenced check-in / check-out ---------------- */

/**
 * Locations the employee may punch from, and whether the geofence applies to them.
 */
async function punchRules(emp) {
  const s = await settings.all();
  const locations = emp.att_location_id
    ? await db.q('SELECT * FROM work_locations WHERE id = ? AND active = 1', [emp.att_location_id])
    : await db.q('SELECT * FROM work_locations WHERE active = 1 ORDER BY name');
  const enforced = s.geofence_enabled === '1' && !Number(emp.att_anywhere) && locations.length > 0;
  return { locations, enforced, tolerance: Number(s.geofence_tolerance || 25), maxAccuracy: Number(s.geofence_max_accuracy || 200) };
}

/** Nearest location to a point, with distance in metres. */
function nearest(locations, lat, lng) {
  let best = null;
  for (const l of locations) {
    const d = U.distanceM(lat, lng, l.latitude, l.longitude);
    if (!best || d < best.distance) best = { loc: l, distance: d };
  }
  return best;
}

/**
 * Check in or out. type = 'in' | 'out'. lat/lng/accuracy from the device GPS.
 * Returns { ok, message, record }.
 */
async function punch(empId, { type, lat, lng, accuracy, source = 'app' }) {
  const emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
  if (!emp || emp.status !== 'active') return { ok: false, message: 'Your employee profile is not active.' };
  const rules = await punchRules(emp);
  const hasGps = lat !== null && lng !== null && !isNaN(lat) && !isNaN(lng);

  let place = null;
  let distance = null;
  if (hasGps && rules.locations.length) {
    const n = nearest(rules.locations, lat, lng);
    distance = n.distance;
    place = n.distance <= n.loc.radius_m + rules.tolerance ? n.loc.name : 'Outside office';
  } else if (hasGps) {
    place = 'GPS recorded';
  }

  if (rules.enforced) {
    if (!hasGps) return { ok: false, message: 'Location is required. Please allow location access and try again.' };
    if (accuracy && accuracy > rules.maxAccuracy) {
      return { ok: false, message: `GPS accuracy is too low (±${Math.round(accuracy)} m). Turn on precise location / go near a window and try again.` };
    }
    const n = nearest(rules.locations, lat, lng);
    if (n.distance > n.loc.radius_m + rules.tolerance) {
      return { ok: false, message: `You are ${n.distance >= 1000 ? (n.distance / 1000).toFixed(1) + ' km' : n.distance + ' m'} away from ${n.loc.name}. Check-${type} is allowed only within ${n.loc.radius_m} m of the office.` };
    }
  }

  const today = U.ymd();
  const now = U.hms();
  const row = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, today]);
  const geo = (p) => ({
    [`${p}_lat`]: hasGps ? lat : null, [`${p}_lng`]: hasGps ? lng : null, [`${p}_accuracy`]: accuracy ? Math.round(accuracy) : null,
    [`${p}_distance`]: distance, [`${p}_location`]: place,
  });

  if (type === 'in') {
    if (row && row.check_in) return { ok: false, message: `Already checked in today at ${row.check_in.slice(0, 5)}.`, record: row };
    // Punching in on a day marked leave/holiday records the employee as present
    const status = 'present';
    if (row) await db.update('attendance', { status, check_in: now, source, ...geo('in') }, row.id);
    else await db.insert('attendance', { employee_id: emp.id, att_date: today, status, check_in: now, source, ...geo('in') });
    return { ok: true, message: `Checked in at ${now.slice(0, 5)}${place ? ' · ' + place : ''}.`, record: await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, today]) };
  }
  if (type === 'out') {
    if (!row || !row.check_in) return { ok: false, message: 'You have not checked in today.' };
    if (row.check_out) return { ok: false, message: `Already checked out at ${row.check_out.slice(0, 5)}.`, record: row };
    await db.update('attendance', { check_out: now, ...geo('out') }, row.id);
    return { ok: true, message: `Checked out at ${now.slice(0, 5)}${place ? ' · ' + place : ''}.`, record: await db.row('SELECT * FROM attendance WHERE id = ?', [row.id]) };
  }
  return { ok: false, message: 'Invalid request.' };
}

/* ---------------- Payroll ---------------- */

/** Loss-of-pay days from attendance + days before joining / after exit. */
async function autoLop(emp, ym) {
  const dim = U.daysInMonth(ym);
  const start = `${ym}-01`;
  const end = `${ym}-${String(dim).padStart(2, '0')}`;
  const rows = await db.q('SELECT status, COUNT(*) c FROM attendance WHERE employee_id = ? AND att_date BETWEEN ? AND ? GROUP BY status', [emp.id, start, end]);
  let lop = 0;
  for (const r of rows) {
    if (r.status === 'absent' || r.status === 'lwp') lop += Number(r.c);
    if (r.status === 'half_day') lop += 0.5 * Number(r.c);
  }
  if (emp.date_of_joining && emp.date_of_joining > start && emp.date_of_joining <= end) {
    lop += U.parseDate(emp.date_of_joining).getDate() - 1;
  }
  if (emp.exit_date && emp.exit_date >= start && emp.exit_date < end) {
    lop += dim - U.parseDate(emp.exit_date).getDate();
  }
  return Math.min(dim, lop);
}

async function computeSlip(struct, ym, { lop = 0, otherEarnings = 0, otherDeductions = 0, tds = null } = {}) {
  const s = await settings.all();
  const dim = U.daysInMonth(ym);
  const paid = Math.max(0, dim - Number(lop));
  const f = paid / dim;
  const e = {};
  for (const k of ['basic', 'hra', 'conveyance', 'medical', 'special']) e[k] = U.round2(Number(struct[k] || 0) * f);
  const gross = U.round2(e.basic + e.hra + e.conveyance + e.medical + e.special + Number(otherEarnings || 0));
  const fullGross = ['basic', 'hra', 'conveyance', 'medical', 'special'].reduce((a, k) => a + Number(struct[k] || 0), 0);

  let pfEmp = 0, pfEr = 0, esiEmp = 0, esiEr = 0, pt = 0;
  if (Number(struct.pf_applicable)) {
    const wage = Math.min(e.basic, Number(s.pf_wage_cap || 15000));
    pfEmp = Math.round((wage * Number(s.pf_rate || 12)) / 100);
    pfEr = pfEmp;
  }
  if (Number(struct.esi_applicable) && fullGross <= Number(s.esi_limit || 21000)) {
    esiEmp = Math.ceil((gross * Number(s.esi_emp_rate || 0.75)) / 100);
    esiEr = Math.ceil((gross * Number(s.esi_er_rate || 3.25)) / 100);
  }
  if (Number(struct.pt_applicable) && gross >= Number(s.pt_threshold || 0)) pt = Number(s.pt_amount || 0);
  const tdsAmt = tds === null ? Number(struct.tds_monthly || 0) : Number(tds);
  const total = U.round2(pfEmp + esiEmp + pt + tdsAmt + Number(otherDeductions || 0));
  return {
    days_in_month: dim, lop_days: Number(lop), paid_days: paid, ...e, other_earnings: Number(otherEarnings || 0), gross,
    pf_employee: pfEmp, esi_employee: esiEmp, professional_tax: pt, tds: tdsAmt, other_deductions: Number(otherDeductions || 0),
    total_deductions: total, net_pay: U.round2(gross - total), pf_employer: pfEr, esi_employer: esiEr,
  };
}

/** Generate / refresh payslips for a draft run. Keeps manual adjustments unless refreshLop. */
async function generateRun(run, { refreshLop = true } = {}) {
  const ym = run.month;
  const dim = U.daysInMonth(ym);
  const start = `${ym}-01`;
  const end = `${ym}-${String(dim).padStart(2, '0')}`;
  const emps = await db.q(
    `SELECT e.*, s.ctc_annual, s.basic, s.hra, s.conveyance, s.medical, s.special, s.pf_applicable, s.esi_applicable, s.pt_applicable, s.tds_monthly
     FROM employees e JOIN salary_structures s ON s.employee_id = e.id
     WHERE (e.date_of_joining IS NULL OR e.date_of_joining <= ?)
       AND (e.status = 'active' OR (e.status = 'exited' AND e.exit_date >= ?))`,
    [end, start]
  );
  let count = 0;
  for (const emp of emps) {
    const existing = await db.row('SELECT * FROM payslips WHERE run_id = ? AND employee_id = ?', [run.id, emp.id]);
    const lop = refreshLop || !existing ? await autoLop(emp, ym) : Number(existing.lop_days);
    const slip = await computeSlip(emp, ym, {
      lop,
      otherEarnings: existing ? existing.other_earnings : 0,
      otherDeductions: existing ? existing.other_deductions : 0,
      tds: existing ? existing.tds : null,
    });
    if (existing) await db.update('payslips', slip, existing.id);
    else await db.insert('payslips', { run_id: run.id, employee_id: emp.id, ...slip });
    count++;
  }
  return count;
}

module.exports = {
  baseUrl, logActivity, nextEmpCode, previewEmpCode, createEmployee, salarySplit, salaryTableHtml, buildOfferBody, acceptOffer, offerTemplates, matchTemplate, designationList, normName, resolveTemplate, sendOffer, offerEmailVars, offerAttachment, saveSalaryFromCtc, managerList, offerPdf, signedOfferBody,
  sendOnboardingLink, activateEmployee, leaveDays, leaveBalances, markLeaveAttendance, autoLop, computeSlip, generateRun, weeklyOffs,
  punch, punchRules, nearest,
};
