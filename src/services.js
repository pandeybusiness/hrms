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

/**
 * CTC → monthly components (Indian CTC structure, as in standard offer letters):
 *   Gross (A) = Basic + HRA + Conveyance + Medical + Special allowance
 *   Retirals (B) = Employer PF + Gratuity          (Settings → Payroll)
 *   Incentive (C) = annual variable pay, if any (part of CTC, not paid monthly)
 *   CTC = A + B + C
 */
async function salarySplit(ctcAnnual, { incentive = 0 } = {}) {
  const s = await settings.all();
  const ctc = Math.max(0, Number(ctcAnnual || 0));
  const inc = Math.min(ctc, Math.max(0, Number(incentive || 0)));
  const fixedAnnual = ctc - inc;
  const fixedMonthly = Math.round(fixedAnnual / 12);
  const basic = Math.round((fixedMonthly * Number(s.salary_basic_pct || 50)) / 100);
  const inclPf = s.ctc_include_pf !== '0';
  const pfEr = inclPf ? Math.round((Math.min(basic, Number(s.pf_wage_cap || 15000)) * Number(s.pf_rate || 12)) / 100) : 0;
  const gratuity = Math.round((basic * Number(s.gratuity_pct || 0)) / 100);
  const gross = fixedMonthly - pfEr - gratuity;
  let hra = Math.round((basic * Number(s.salary_hra_pct || 40)) / 100);
  let conveyance = Math.round(Number(s.salary_conveyance || 0));
  let medical = Math.round(Number(s.salary_medical || 0));
  let special = gross - basic - hra - conveyance - medical;
  if (special < 0) {
    conveyance = 0;
    medical = 0;
    special = gross - basic - hra;
  }
  if (special < 0) {
    hra = Math.max(0, gross - basic);
    special = 0;
  }
  return {
    monthly: gross, gross, basic, hra, conveyance, medical, special,
    pf_er: pfEr, gratuity, retirals: pfEr + gratuity, fixed_monthly: fixedMonthly, fixed_annual: fixedAnnual, incentive: inc, ctc,
  };
}

const n0 = (v) => U.inr(Math.round(Number(v || 0)), 0);

/** CTC break-up table (Annexure). Annual figures add up exactly to the CTC. */
function salaryTableHtml(sp, info = {}) {
  const B = 'border:1px solid #9aa9bd;padding:5px 9px';
  const R = `${B};text-align:right`;
  const HEAD = 'background:#12295c;color:#ffffff;font-weight:bold';
  const earn = [['Basic', sp.basic], ['HRA', sp.hra], ['Conveyance Allowance', sp.conveyance], ['Medical Allowance', sp.medical], ['Special Allowance', sp.special]].filter((r) => r[1] > 0);
  const retAnnual = (sp.pf_er + sp.gratuity) * 12;
  const grossAnnual = sp.fixed_annual - retAnnual;
  // the last earning component absorbs the yearly rounding difference
  const annual = earn.map((r) => r[1] * 12);
  if (annual.length) annual[annual.length - 1] += grossAnnual - annual.reduce((x, y) => x + y, 0);
  const row = (l, m, a, bold) => `<tr><td style="${B}">${bold ? `<b>${l}</b>` : l}</td><td style="${R}">${bold ? `<b>${m}</b>` : m}</td><td style="${R}">${bold ? `<b>${a}</b>` : a}</td></tr>`;
  const infoRows = [['Name', info.name], ['Designation', info.designation], ['Department', info.department]].filter((r) => r[1] && r[1] !== '-')
    .map((r) => `<tr><td style="${B}"><b>${r[0]}</b></td><td colspan="2" style="${B}">${U.esc(r[1])}</td></tr>`).join('');
  return `<table style="border-collapse:collapse;width:100%;font-size:12.5px;margin:6px 0 12px">
<tr><td colspan="3" style="${B};text-align:center"><b>Annexure - I</b></td></tr>
${infoRows}
<tr><td colspan="3" style="${B};text-align:center"><b>CTC Details</b></td></tr>
<tr><td style="${B};${HEAD}">Earning Components</td><td style="${R};${HEAD}">Monthly (₹)</td><td style="${R};${HEAD}">Annual (₹)</td></tr>
${earn.map((r, i) => row(r[0], n0(r[1]), n0(annual[i]))).join('\n')}
${row('Gross: Sub Total (A)', n0(sp.gross), n0(grossAnnual), true)}
${sp.pf_er ? row('Employer PF Contribution', n0(sp.pf_er), n0(sp.pf_er * 12)) : ''}
${sp.gratuity ? row('Gratuity', n0(sp.gratuity), n0(sp.gratuity * 12)) : ''}
${sp.retirals ? row('Retiral Benefits: Sub Total (B)', n0(sp.retirals), n0(retAnnual), true) : ''}
${sp.incentive ? row(`Incentive / Variable Pay (${sp.retirals ? 'C' : 'B'})`, '-', n0(sp.incentive), true) : ''}
${row(`CTC (A${sp.retirals ? ' + B' : ''}${sp.incentive ? (sp.retirals ? ' + C' : ' + B') : ''})`, n0(sp.fixed_monthly), n0(sp.ctc), true)}
</table>`;
}

/** Full Annexure page: break-up table + notes. Starts on a new page in the PDF. */
function annexureHtml(sp, info) {
  const li = (t) => `<li>${t}</li>`;
  const inc = sp.incentive
    ? `<p style="margin:10px 0 4px"><b>Incentive / Variable Pay:</b></p><ul style="margin:0 0 0 18px;padding:0">
${li('Over and above the fixed compensation, you will be eligible for the incentive plan of the company, in line with the company\'s objectives.')}
${li('The actual payout may vary depending on individual and company performance (achievement of monthly / annual targets) and management discretion.')}
${li('The incentive plan is reviewed periodically and the company reserves the right to modify or discontinue it.')}
${li('All incentives are payable after statutory deductions and tax deducted at source, as applicable.')}</ul>`
    : '';
  return `<div class="pdf-pagebreak-before letter-annexure">
${salaryTableHtml(sp, info)}
${inc}
<p style="margin:10px 0 4px"><b>Please note:</b></p>
<ul style="margin:0 0 0 18px;padding:0">
${li('PF &amp; ESIC are applicable as per the statutory acts and norms.')}
${li('Remuneration and other payouts are payable after all statutory deductions and tax deducted at source (TDS), as applicable from time to time.')}
${sp.gratuity ? li('Gratuity will be paid in accordance with the Payment of Gratuity Act, 1972.') : ''}
${li('You are expected to keep your salary package strictly confidential.')}
</ul>
</div>`;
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
  const head = s.company_logo_url
    ? `<img src="${U.esc(s.company_logo_url)}" alt="${U.esc(s.company_name)}" style="max-height:64px;max-width:260px">`
    : `<div style="font-size:24px;font-weight:800;color:#12295c;letter-spacing:.5px">${U.esc(String(s.company_name || '').toUpperCase())}</div>`;
  // <!--lh--> markers: the PDF repeats this logo at the top of every page instead
  return `<!--lh--><div class="letter-head" style="text-align:right;margin-bottom:18px">${head}</div><!--/lh-->`;
}

/** Build the offer letter HTML from a template (offer.template_id, or auto-picked by designation). */
async function buildOfferBody(offer, candidate, tplOverride) {
  const s = await settings.all();
  const tpl = tplOverride || (await resolveTemplate(offer.template_id, offer.designation));
  const dept = offer.department_id ? await db.val('SELECT name FROM departments WHERE id = ?', [offer.department_id]) : '';
  const sp = await salarySplit(offer.ctc_annual, { incentive: offer.incentive_annual });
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
    ctc_annual_num: n0(offer.ctc_annual),
    gross_monthly: U.money(sp.gross),
    incentive_annual: sp.incentive ? U.money(sp.incentive) : '',
    ojt_team_target: offer.ojt_team_target || 'Team target as assigned by the management',
    expiry_date: U.fdate(offer.expiry_date) || 'the date communicated by HR',
    company_name: s.company_name,
    company_name_upper: String(s.company_name || '').toUpperCase(),
    company_tagline: s.company_tagline,
    company_address: s.company_address,
    hr_name: s.hr_name,
    signatory_name: s.signatory_name || s.hr_name,
    signatory_designation: s.signatory_designation || 'HR',
    salary_table: salaryTableHtml(sp, { name: candidate.name, designation: offer.designation, department: dept }),
    annexure: annexureHtml(sp, { name: candidate.name, designation: offer.designation, department: dept }),
  };
  return U.renderTpl(tpl ? tpl.body : s.offer_template, vars, ['salary_table', 'letterhead', 'annexure'])
    // no department chosen → drop "in the - department"
    .replace(/ in the (<b>|<strong>)-(<\/b>|<\/strong>) department/g, '')
    // no address → no empty line in the address block
    .replace(/<br>\s*<br>(e-mail:)/g, '<br>$1');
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
    const sp = await salarySplit(offer.ctc_annual, { incentive: offer.incentive_annual });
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
  let emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
  if (!emp) throw new Error('Employee not found');
  // Auto-create the official Hostinger email ID on hiring (Settings → Hostinger Mail). A failure never blocks activation.
  let mailbox = null, mailboxError = null;
  if (!emp.email && !emp.mailbox_id && (await settings.get('mailbox_auto_create')) === '1') {
    const mb = require('./mailboxes');
    if (await mb.configured()) {
      try {
        mailbox = await mb.createFor(emp, { notify: 'personal', by: req?.session?.user?.name });
        emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
      } catch (e) {
        mailboxError = e.message;
      }
    }
  }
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
    }, { sender: 'noreply', redact: [tempPass] });
  }
  return { loginEmail, tempPass, mailbox, mailboxError };
}

/* ---------------- Leave & attendance ---------------- */

const parseOffs = (v) => String(v == null ? '' : v).split(',').map((x) => parseInt(x, 10)).filter((x) => !isNaN(x));
/** Weekly off days (0 = Sun). With an employee (row or id) the days come from that employee's shift. */
async function weeklyOffs(emp) {
  if (emp) {
    const sh = await shiftFor(emp);
    if (sh && !sh.synthetic) return parseOffs(sh.weekly_off);
  }
  return parseOffs(await settings.get('weekly_off', '0'));
}

/** Working days between two dates (excludes weekly offs and holidays). */
async function leaveDays(from, to, halfDay, empId) {
  if (!from || !to || to < from) return 0;
  if (halfDay && from === to) return 0.5;
  const offs = await weeklyOffs(empId);
  const hols = new Set((await db.q('SELECT hdate FROM holidays WHERE hdate BETWEEN ? AND ?', [from, to])).map((r) => r.hdate));
  const work = [];
  for (let d = from; d <= to; d = U.addDays(d, 1)) if (!offs.includes(U.parseDate(d).getDay()) && !hols.has(d)) work.push(d);
  // sandwich rule: week offs / holidays that fall between two leave days are counted as leave too
  if (work.length >= 2 && (await settings.get('sandwich_rule', '0')) === '1') {
    return Math.round((U.parseDate(work[work.length - 1]) - U.parseDate(work[0])) / 864e5) + 1;
  }
  return work.length;
}

/**
 * Leave balance per type for a year.
 *  - yearly accrual: full quota (pro-rated from the joining month in the joining year)
 *  - monthly accrual: quota / 12 credited for every month started (from joining) up to the current month
 *  - carry forward: unused balance of last year, capped at the type's carry_forward
 */
async function leaveBalances(empId, year, depth = 0) {
  const emp = await db.row('SELECT date_of_joining FROM employees WHERE id = ?', [empId]);
  const types = await db.q('SELECT * FROM leave_types WHERE active = 1 ORDER BY id');
  const used = await db.q(
    `SELECT leave_type_id, status, SUM(days) d FROM leave_requests WHERE employee_id = ? AND YEAR(from_date) = ? AND status IN ('approved','pending','pending_manager') GROUP BY leave_type_id, status`,
    [empId, year]
  );
  const join = emp && emp.date_of_joining ? String(emp.date_of_joining) : null;
  const joinY = join ? Number(join.slice(0, 4)) : null;
  const now = new Date();
  const needPrev = joinY && year - 1 >= joinY && depth < 4 && types.some((t) => Number(t.carry_forward) > 0);
  const prev = needPrev ? await leaveBalances(empId, year - 1, depth + 1) : [];
  const half = (n) => Math.round(n * 2) / 2;
  return types.map((t) => {
    const q = Number(t.annual_quota || 0);
    const firstM = joinY === year ? Number(join.slice(5, 7)) - 1 : 0;
    let entitled = 0;
    if (!joinY || year >= joinY) {
      if (t.accrual === 'monthly') {
        const lastM = year < now.getFullYear() ? 11 : year === now.getFullYear() ? now.getMonth() : -1;
        entitled = half((q / 12) * Math.max(0, lastM - firstM + 1));
      } else entitled = half((q * (12 - firstM)) / 12);
    }
    const pb = prev.find((x) => x.id === t.id);
    const carried = pb && Number(t.carry_forward) > 0 ? Math.min(Number(t.carry_forward), Math.max(0, pb.balance)) : 0;
    const usedDays = used.filter((u) => u.leave_type_id === t.id && u.status === 'approved').reduce((x, u) => x + Number(u.d), 0);
    const pending = used.filter((u) => u.leave_type_id === t.id && u.status !== 'approved').reduce((x, u) => x + Number(u.d), 0);
    const total = entitled + carried;
    return { ...t, entitled, carried, total, used: usedDays, pending, balance: total - usedDays, available: total - usedDays - pending };
  });
}

/** Reporting manager (by the "Reporting to" name) who has an active login – approves leave first. */
async function managerOf(emp) {
  if (!emp || !emp.reporting_to) return null;
  return db.row(
    `SELECT e.id, e.full_name, u.id user_id, u.email FROM employees e JOIN users u ON u.employee_id = e.id AND u.active = 1
     WHERE e.full_name = ? AND e.id <> ? AND e.status = 'active' ORDER BY e.id LIMIT 1`,
    [emp.reporting_to, emp.id]
  );
}

/** Email the next approver of a leave request (manager, or HR once the manager has approved). */
async function notifyLeaveApprover(lrId, req) {
  const lr = await db.row(
    'SELECT r.*, t.name type_name, e.full_name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id JOIN employees e ON e.id = r.employee_id WHERE r.id = ?', [lrId]
  );
  if (!lr) return;
  const vars = {
    employee_name: lr.full_name, leave_type: lr.type_name, from_date: U.fdate(lr.from_date), to_date: U.fdate(lr.to_date), days: String(lr.days), reason: lr.reason || '-',
  };
  if (lr.status === 'pending_manager' && lr.manager_user_id) {
    const m = await db.row('SELECT name, email FROM users WHERE id = ?', [lr.manager_user_id]);
    if (m) mailer.queueTemplate('leave_approval_request', [m.email], { ...vars, approver_name: m.name, stage: 'Waiting for your approval (reporting manager)', link: `${baseUrl(req)}/me/team` });
  } else if (lr.status === 'pending') {
    mailer.queueTemplate('leave_approval_request', await mailer.hrRecipients(), {
      ...vars, approver_name: 'HR Team', stage: lr.manager_at ? 'Approved by reporting manager – waiting for HR' : 'Waiting for HR approval', link: `${baseUrl(req)}/leaves`,
    });
  }
}

/** On approval: write leave / lwp attendance marks for working days in range. */
async function markLeaveAttendance(lr) {
  const lt = await db.row('SELECT * FROM leave_types WHERE id = ?', [lr.leave_type_id]);
  // paid half-day leave is still fully paid; unpaid half day = half-day LOP
  const status = lt && lt.is_paid ? 'leave' : lr.half_day ? 'half_day' : 'lwp';
  const offs = await weeklyOffs(lr.employee_id);
  const hols = new Set((await db.q('SELECT hdate FROM holidays WHERE hdate BETWEEN ? AND ?', [lr.from_date, lr.to_date])).map((r) => r.hdate));
  for (let d = lr.from_date; d <= lr.to_date; d = U.addDays(d, 1)) {
    if (offs.includes(U.parseDate(d).getDay()) || hols.has(d)) continue;
    await db.q(
      `INSERT INTO attendance (employee_id, att_date, status, note) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE status = VALUES(status), note = VALUES(note)`,
      [lr.employee_id, d, status, `${lt ? lt.code : 'Leave'}${lr.half_day ? ' ½ day' : ''} (approved)`]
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
async function punch(empId, { type, lat, lng, accuracy, source = 'app', ip = null, device = null }) {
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
  const ar = await attRules(emp);
  let row = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, today]);
  // Night shift: the check-out after midnight belongs to yesterday's open record
  if (type === 'out' && ar.overnight && !(row && row.check_in)) {
    const y = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ? AND check_in IS NOT NULL AND check_out IS NULL', [emp.id, U.addDays(today, -1)]);
    if (y) row = y;
  }
  const geo = (p) => ({
    [`${p}_lat`]: hasGps ? lat : null, [`${p}_lng`]: hasGps ? lng : null, [`${p}_accuracy`]: accuracy ? Math.round(accuracy) : null,
    [`${p}_distance`]: distance, [`${p}_location`]: place, [`${p}_ip`]: ip ? String(ip).slice(0, 45) : null, [`${p}_device`]: device ? String(device).slice(0, 160) : null,
  });

  if (type === 'in') {
    if (row && row.check_in) return { ok: false, message: `Already checked in today at ${row.check_in.slice(0, 5)}.`, record: row };
    if (!ar.flexible && ar.earlyIn > 0) {
      const opens = ar.shiftStart - ar.earlyIn;
      const nowM = toMin(now);
      if (opens >= 0 && nowM < opens) {
        const hh = `${String(Math.floor(opens / 60)).padStart(2, '0')}:${String(opens % 60).padStart(2, '0')}`;
        return { ok: false, message: `Check-in opens at ${hh} (${ar.earlyIn} min before your ${ar.shiftName} starts).` };
      }
    }
    // Punching in on a day marked leave/holiday records the employee as present
    const status = row && row.status === 'wfh' ? 'wfh' : 'present';
    const { late_min } = evalPunch(ar, now, null);
    const vals = { status, check_in: now, late_min, source, ...geo('in') };
    if (row) {
      const keys = Object.keys(vals);
      const r = await db.q(`UPDATE attendance SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ? AND check_in IS NULL`, [...keys.map((k) => vals[k]), row.id]);
      if (!r.affectedRows) return { ok: false, message: 'Already checked in.' };
    } else {
      try { await db.insert('attendance', { employee_id: emp.id, att_date: today, ...vals }); } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return { ok: false, message: 'Already checked in.' };
        throw e;
      }
    }
    const lateTxt = late_min ? ` · Late by ${late_min} min` : '';
    return { ok: true, message: `Checked in at ${now.slice(0, 5)}${place ? ' · ' + place : ''}${lateTxt}.`, record: await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, today]) };
  }
  if (type === 'out') {
    if (!row || !row.check_in) return { ok: false, message: 'You have not checked in today.' };
    if (row.check_out) return { ok: false, message: `Already checked out at ${row.check_out.slice(0, 5)}.`, record: row };
    const ev = evalPunch(ar, row.check_in, now);
    const upd = { check_out: now, work_min: ev.work_min, ...geo('out') };
    if (row.status === 'present' && ev.status) upd.status = ev.status;
    const keys = Object.keys(upd);
    const r = await db.q(`UPDATE attendance SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ? AND check_out IS NULL`, [...keys.map((k) => upd[k]), row.id]);
    if (!r.affectedRows) return { ok: false, message: 'Already checked out.' };
    const h = ev.work_min !== null ? ` · ${Math.floor(ev.work_min / 60)}h ${ev.work_min % 60}m worked` : '';
    const hd = upd.status && upd.status !== 'present' ? ` (marked ${upd.status === 'half_day' ? 'Half day' : 'Absent'} – less than required hours)` : '';
    return { ok: true, message: `Checked out at ${now.slice(0, 5)}${place ? ' · ' + place : ''}${h}${hd}.`, record: await db.row('SELECT * FROM attendance WHERE id = ?', [row.id]) };
  }
  return { ok: false, message: 'Invalid request.' };
}

/* ---------------- Payroll ---------------- */

/* ---------------- Attendance rules & monthly summary ---------------- */

const toMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/* ---------- Shifts ---------- */
let shiftCache = null;
let shiftCacheAt = 0;
function invalidateShifts() { shiftCache = null; }
async function allShifts() {
  if (!shiftCache || Date.now() - shiftCacheAt > 30000) {
    shiftCache = await db.q('SELECT * FROM shifts ORDER BY is_default DESC, name');
    shiftCacheAt = Date.now();
  }
  return shiftCache;
}
/** The shift that applies to an employee (row or id): their own active shift, else the default shift. */
async function shiftFor(emp) {
  const list = await allShifts();
  let sid = null;
  if (emp && typeof emp === 'object') sid = emp.shift_id !== undefined ? emp.shift_id : await db.val('SELECT shift_id FROM employees WHERE id = ?', [emp.id]);
  else if (emp) sid = await db.val('SELECT shift_id FROM employees WHERE id = ?', [emp]);
  const own = sid ? list.find((x) => x.id === Number(sid) && x.active) : null;
  const def = list.find((x) => x.is_default && x.active) || list.find((x) => x.active);
  if (own || def) return own || def;
  const s = await settings.all();
  return { synthetic: true, id: null, name: 'Company timing', shift_type: 'fixed', start_time: s.shift_start || '10:00', end_time: s.shift_end || '19:00', grace_minutes: Number(s.grace_minutes || 0),
    full_day_hours: Number(s.full_day_hours || 0), half_day_hours: Number(s.half_day_hours || 0), weekly_off: s.weekly_off || '0', early_in_minutes: 120, missed_out: 'present' };
}
/** Shift length in minutes (handles night shifts that end after midnight). */
function shiftMinutes(sh) {
  const a = toMin(sh.start_time), b = toMin(sh.end_time);
  if (a === null || b === null) return 0;
  return b > a ? b - a : b + 1440 - a;
}
function rulesFromShift(s, sh) {
  return {
    shiftId: sh.id || null,
    shiftName: sh.name,
    flexible: sh.shift_type === 'flexible',
    shiftStart: toMin(sh.start_time) ?? 600,
    shiftEnd: toMin(sh.end_time) ?? 1140,
    overnight: (toMin(sh.end_time) ?? 0) <= (toMin(sh.start_time) ?? 0),
    shiftMin: shiftMinutes(sh),
    grace: Number(sh.grace_minutes || 0),
    fullMin: Number(sh.full_day_hours || 0) * 60,
    halfMin: Number(sh.half_day_hours || 0) * 60,
    offs: parseOffs(sh.weekly_off),
    earlyIn: Number(sh.early_in_minutes ?? 120),
    missedOut: ['present', 'half_day', 'absent'].includes(sh.missed_out) ? sh.missed_out : 'present',
    latePerHalf: Number(s.late_per_halfday || 0),
    unmarkedAbsent: s.unmarked_absent === '1',
  };
}
/** Attendance rules. With an employee (row or id) the timings come from that employee's shift. */
async function attRules(emp) {
  return rulesFromShift(await settings.all(), await shiftFor(emp));
}

/** Late minutes (only when past shift start + grace), worked minutes and the status the hours imply. */
function evalPunch(rules, checkIn, checkOut) {
  const i = toMin(checkIn);
  let o = toMin(checkOut);
  if (i !== null && o !== null && o <= i && rules.overnight) o += 1440; // night shift: out after midnight
  const late = !rules.flexible && i !== null && i > rules.shiftStart + rules.grace ? i - rules.shiftStart : 0;
  const work = i !== null && o !== null && o > i ? o - i : null;
  let status = null;
  if (work !== null && rules.fullMin > 0) {
    if (work >= rules.fullMin) status = 'present';
    else if (rules.halfMin > 0 && work < rules.halfMin) status = 'absent';
    else status = 'half_day';
  }
  return { late_min: i !== null ? late : null, work_min: work, status };
}

const ATT_CODE = { present: 'P', absent: 'A', half_day: 'HD', wfh: 'WFH', leave: 'L', lwp: 'LWP', holiday: 'H', week_off: 'WO', unmarked: '–' };

/**
 * Month summary for each employee: day-wise status (holidays / weekly offs filled in, past working days
 * with nothing recorded = "unmarked"), counts, late marks and LOP for payroll.
 * emps: [{ id, date_of_joining, exit_date }]
 */
async function monthSummary(ym, emps) {
  const out = {};
  if (!emps.length) return out;
  const sAll = await settings.all();
  const dim = U.daysInMonth(ym);
  const start = `${ym}-01`;
  const end = `${ym}-${String(dim).padStart(2, '0')}`;
  const shiftIds = {};
  (await db.q('SELECT id, shift_id FROM employees WHERE id IN (?)', [emps.map((e) => e.id)])).forEach((r) => { shiftIds[r.id] = r.shift_id; });
  const ruleCache = {};
  const rulesOf = async (e) => {
    const k = shiftIds[e.id] || 0;
    if (!ruleCache[k]) ruleCache[k] = rulesFromShift(sAll, await shiftFor({ id: e.id, shift_id: shiftIds[e.id] || null }));
    return ruleCache[k];
  };
  const hols = new Set((await db.q('SELECT hdate FROM holidays WHERE hdate BETWEEN ? AND ?', [start, end])).map((r) => r.hdate));
  const rows = await db.q('SELECT employee_id, att_date, status, late_min, work_min, check_in, check_out, note FROM attendance WHERE att_date BETWEEN ? AND ? AND employee_id IN (?)', [
    start, end, emps.map((e) => e.id),
  ]);
  const by = {};
  rows.forEach((r) => { (by[r.employee_id] = by[r.employee_id] || {})[r.att_date] = r; });
  const today = U.ymd();
  for (const e of emps) {
    const rules = await rulesOf(e);
    const offs = rules.offs;
    const c = { present: 0, absent: 0, half_day: 0, wfh: 0, leave: 0, lwp: 0, holiday: 0, week_off: 0, unmarked: 0, late: 0, outside: 0, work_min: 0, missed_out: 0 };
    const days = {};
    const doj = e.date_of_joining ? String(e.date_of_joining) : null;
    const dox = e.exit_date ? String(e.exit_date) : null;
    for (let d = 1; d <= dim; d++) {
      const date = `${ym}-${String(d).padStart(2, '0')}`;
      const r = by[e.id] && by[e.id][date];
      const inService = (!doj || date >= doj) && (!dox || date <= dox);
      let st = r ? r.status : null;
      // checked in but never checked out (past day): the shift's rule decides what the day counts as
      const missed = !!(r && r.check_in && !r.check_out && date < today && ['present', 'wfh'].includes(st));
      if (missed) { c.missed_out++; if (rules.missedOut !== 'present') st = rules.missedOut; }
      if (!inService && !r) { st = 'na'; c.outside++; }
      else if (!st) {
        if (hols.has(date)) st = 'holiday';
        else if (offs.includes(U.parseDate(date).getDay())) st = 'week_off';
        else if (date < today) st = 'unmarked';
      }
      const late = r && Number(r.late_min) > 0 && ['present', 'half_day', 'wfh'].includes(st) ? Number(r.late_min) : 0;
      if (late) c.late++;
      if (r && r.work_min) c.work_min += Number(r.work_min);
      if (st && c[st] !== undefined && st !== 'outside') c[st]++;
      days[d] = { st, late, missed, in: r && r.check_in ? String(r.check_in).slice(0, 5) : '', out: r && r.check_out ? String(r.check_out).slice(0, 5) : '', work: r && r.work_min ? Number(r.work_min) : 0 };
    }
    const latePenalty = rules.latePerHalf > 0 ? Math.floor(c.late / rules.latePerHalf) * 0.5 : 0;
    const unmarkedLop = rules.unmarkedAbsent ? c.unmarked : 0;
    const lop = Math.min(dim, c.absent + c.lwp + 0.5 * c.half_day + unmarkedLop + latePenalty + c.outside);
    const note = [
      c.absent && `Absent ${c.absent}`, c.lwp && `LWP ${c.lwp}`, c.half_day && `Half day ${c.half_day} (=${c.half_day / 2})`,
      unmarkedLop && `Not marked ${unmarkedLop}`, c.missed_out && rules.missedOut !== 'present' && `No check-out ${c.missed_out}`, latePenalty && `Late ${c.late}× (=${latePenalty})`, c.outside && `Not in service ${c.outside}`,
    ].filter(Boolean).join(' · ');
    const paidDays = dim - lop;
    out[e.id] = { days, ...c, latePenalty, unmarkedLop, lop, note, paidDays, shift: rules.shiftName };
  }
  return out;
}

/** Loss-of-pay days for one employee and month (attendance + late marks + days outside service). */
async function autoLop(emp, ym) {
  const m = await monthSummary(ym, [emp]);
  return m[emp.id] ? m[emp.id].lop : 0;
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

/* ---------- Loans, advances and one-time pay items ---------- */
const PAY_KINDS = {
  loan: { label: 'Loan', ded: true, emi: true }, advance: { label: 'Salary advance', ded: true, emi: true },
  arrear: { label: 'Arrear', ded: false }, bonus: { label: 'Bonus', ded: false }, incentive: { label: 'Incentive', ded: false },
  reimbursement: { label: 'Reimbursement', ded: false }, deduction: { label: 'Deduction', ded: true },
};

/** Amount of an item already recovered / paid in finalized payroll runs (optionally ignoring one run). */
async function payItemDone(itemId, exceptRun = 0) {
  return Number(await db.val(
    `SELECT COALESCE(SUM(l.amount), 0) FROM pay_item_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.item_id = ? AND r.status = 'finalized' AND l.run_id <> ?`, [itemId, exceptRun]
  ));
}

/** Work out this month's EMIs / one-time items for one employee in a run, record them, and return the totals. */
async function applyPayItems(runId, ym, empId) {
  await db.q('DELETE FROM pay_item_lines WHERE run_id = ? AND employee_id = ?', [runId, empId]);
  const items = await db.q("SELECT * FROM pay_items WHERE employee_id = ? AND status = 'active' AND start_month <= ? ORDER BY id", [empId, ym]);
  let earn = 0, ded = 0;
  const notes = [];
  for (const it of items) {
    const k = PAY_KINDS[it.kind];
    if (!k) continue;
    let amt;
    if (k.emi) {
      const left = U.round2(Number(it.amount) - (await payItemDone(it.id, runId)));
      if (left <= 0) continue;
      amt = Math.min(Number(it.emi) > 0 ? Number(it.emi) : left, left);
    } else {
      if (it.start_month !== ym) continue;
      amt = Number(it.amount);
    }
    amt = U.round2(amt);
    if (!amt) continue;
    await db.insert('pay_item_lines', { item_id: it.id, run_id: runId, employee_id: empId, month: ym, amount: amt });
    if (k.ded) ded += amt; else earn += amt;
    notes.push(`${it.label || k.label} ${k.ded ? '−' : '+'}${amt}`);
  }
  return { earn: U.round2(earn), ded: U.round2(ded), note: notes.join(' · ').slice(0, 255) || null };
}

/** After a run is finalized: close loans that are fully recovered and one-time items that were paid. */
async function settlePayItems(runId) {
  const ids = (await db.q('SELECT DISTINCT item_id FROM pay_item_lines WHERE run_id = ?', [runId])).map((r) => r.item_id);
  for (const id of ids) {
    const it = await db.row('SELECT * FROM pay_items WHERE id = ?', [id]);
    if (!it || it.status !== 'active') continue;
    const k = PAY_KINDS[it.kind] || {};
    if (!k.emi || (await payItemDone(id)) >= Number(it.amount) - 0.005) await db.q("UPDATE pay_items SET status = 'closed' WHERE id = ?", [id]);
  }
}

/** A finalized run was re-opened: its items become active again. */
async function unsettlePayItems(runId) {
  await db.q("UPDATE pay_items SET status = 'active' WHERE status = 'closed' AND id IN (SELECT item_id FROM pay_item_lines WHERE run_id = ?)", [runId]);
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
  const sums = await monthSummary(ym, emps);
  for (const emp of emps) {
    const existing = await db.row('SELECT * FROM payslips WHERE run_id = ? AND employee_id = ?', [run.id, emp.id]);
    const auto = refreshLop || !existing;
    const lop = auto ? sums[emp.id].lop : Number(existing.lop_days);
    // manual adjustments = what HR typed minus the items applied last time; items are re-applied fresh
    const items = await applyPayItems(run.id, ym, emp.id);
    const manE = existing ? Number(existing.other_earnings) - Number(existing.auto_earn || 0) : 0;
    const manD = existing ? Number(existing.other_deductions) - Number(existing.auto_ded || 0) : 0;
    const slip = await computeSlip(emp, ym, {
      lop,
      otherEarnings: U.round2(manE + items.earn),
      otherDeductions: U.round2(manD + items.ded),
      tds: existing ? existing.tds : null,
    });
    Object.assign(slip, { auto_earn: items.earn, auto_ded: items.ded, auto_note: items.note });
    if (auto) slip.lop_note = sums[emp.id].note.slice(0, 255) || null;
    if (existing) await db.update('payslips', slip, existing.id);
    else await db.insert('payslips', { run_id: run.id, employee_id: emp.id, ...slip });
    count++;
  }
  return count;
}

/** id of the employee's passport photo (documents), or null. */
async function empPhotoId(empId) {
  return db.val(
    "SELECT id FROM files WHERE owner_type = 'employee' AND owner_id = ? AND doc_type IN ('Passport size photo','Photo') AND mime LIKE 'image/%' ORDER BY created_at DESC LIMIT 1", [empId]
  );
}

/* ---------- Attendance regularization (missed punch / wrong time / WFH / on duty) ---------- */

const REG_STATUS = { present: 'Present (missed / wrong punch)', on_duty: 'On duty (outside office)', wfh: 'Work from home', half_day: 'Half day' };

/** Why this date cannot be regularized (or null when it can). */
async function regBlock(emp, date) {
  const today = U.ymd();
  const days = Math.max(1, Number(await settings.get('regularize_days', '30')) || 30);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return 'Pick a valid date.';
  if (date > today) return 'You cannot regularize a future date.';
  if (date < U.addDays(today, -days)) return `Regularization is allowed only for the last ${days} days.`;
  if (emp.date_of_joining && date < String(emp.date_of_joining)) return 'This date is before your joining date.';
  const run = await db.row("SELECT status FROM payroll_runs WHERE month = ?", [date.slice(0, 7)]);
  if (run && run.status === 'finalized') return `Payroll for ${U.monthLabel(date.slice(0, 7))} is already finalized. Contact HR.`;
  const open = await db.row("SELECT id FROM att_regularizations WHERE employee_id = ? AND att_date = ? AND status IN ('pending','pending_manager')", [emp.id, date]);
  if (open) return 'A regularization request for this date is already waiting for approval.';
  return null;
}

/** Employee submits a request. Returns { ok, message, id }. */
async function createReg(empId, b, req) {
  const emp = await db.row('SELECT * FROM employees WHERE id = ?', [empId]);
  const date = U.dateOrNull(b.att_date);
  const why = await regBlock(emp, date);
  if (why) return { ok: false, message: why };
  const reqIn = toMin(b.req_in) !== null ? String(b.req_in).slice(0, 5) : null;
  const reqOut = toMin(b.req_out) !== null ? String(b.req_out).slice(0, 5) : null;
  const st = REG_STATUS[b.req_status] ? b.req_status : 'present';
  const reason = U.str(b.reason, 500);
  if (!reason) return { ok: false, message: 'Please write a reason.' };
  if (st !== 'wfh' && st !== 'on_duty' && !reqIn && !reqOut) return { ok: false, message: 'Enter the correct check-in and/or check-out time.' };
  if (reqIn && reqOut && toMin(reqOut) <= toMin(reqIn)) return { ok: false, message: 'Check-out must be after check-in.' };
  const cur = await db.row('SELECT status, check_in, check_out FROM attendance WHERE employee_id = ? AND att_date = ?', [emp.id, date]);
  const mgr = (await settings.get('leave_approval', 'manager_hr')) === 'manager_hr' ? await managerOf(emp) : null;
  const id = await db.insert('att_regularizations', {
    employee_id: emp.id, att_date: date, req_in: reqIn, req_out: reqOut, req_status: st, reason,
    prev_status: cur ? cur.status : null, prev_in: cur ? cur.check_in : null, prev_out: cur ? cur.check_out : null,
    status: mgr ? 'pending_manager' : 'pending', manager_emp_id: mgr ? mgr.id : null, manager_user_id: mgr ? mgr.user_id : null,
  });
  await notifyRegApprover(id, req);
  return { ok: true, id, message: `Request sent to ${mgr ? mgr.full_name + ' (reporting manager)' : 'HR'} for approval.` };
}

async function notifyRegApprover(id, req) {
  const r = await db.row('SELECT g.*, e.full_name FROM att_regularizations g JOIN employees e ON e.id = g.employee_id WHERE g.id = ?', [id]);
  if (!r) return;
  const t = (x) => (x ? String(x).slice(0, 5) : '–');
  const vars = {
    employee_name: r.full_name, att_date: U.fdate(r.att_date), requested: `${REG_STATUS[r.req_status] || r.req_status} · In ${t(r.req_in)} · Out ${t(r.req_out)}`,
    recorded: r.prev_status ? `${r.prev_status.replace(/_/g, ' ')} · In ${t(r.prev_in)} · Out ${t(r.prev_out)}` : 'Nothing recorded', reason: r.reason || '-',
  };
  if (r.status === 'pending_manager' && r.manager_user_id) {
    const m = await db.row('SELECT name, email FROM users WHERE id = ?', [r.manager_user_id]);
    if (m) mailer.queueTemplate('regularization_request', [m.email], { ...vars, approver_name: m.name, stage: 'Waiting for your approval (reporting manager)', link: `${baseUrl(req)}/me/team` });
  } else if (r.status === 'pending') {
    mailer.queueTemplate('regularization_request', await mailer.hrRecipients(), {
      ...vars, approver_name: 'HR Team', stage: r.manager_at ? 'Approved by reporting manager – waiting for HR' : 'Waiting for HR approval', link: `${baseUrl(req)}/attendance/regularizations`,
    });
  }
}

/** Final approval: write the corrected punch into attendance so the month summary / payroll LOP use it. */
async function applyReg(r) {
  const rules = await attRules(r.employee_id);
  const cur = await db.row('SELECT * FROM attendance WHERE employee_id = ? AND att_date = ?', [r.employee_id, r.att_date]);
  const cin = r.req_in || (cur && cur.check_in) || null;
  const cout = r.req_out || (cur && cur.check_out) || null;
  const ev = evalPunch(rules, cin, cout);
  const status = r.req_status === 'on_duty' ? 'present' : r.req_status;
  const note = `Regularized${r.req_status === 'on_duty' ? ' (on duty)' : ''}: ${r.reason || ''}`.slice(0, 255);
  await db.q(
    `INSERT INTO attendance (employee_id, att_date, status, check_in, check_out, late_min, work_min, note, source) VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), check_in = VALUES(check_in), check_out = VALUES(check_out), late_min = VALUES(late_min),
       work_min = VALUES(work_min), note = VALUES(note), source = VALUES(source)`,
    [r.employee_id, r.att_date, status, cin, cout, ev.late_min, ev.work_min, note, 'regularized']
  );
}

/** Email the employee the outcome. */
async function regDecisionMail(r, status, note) {
  const e = await db.row('SELECT full_name, email, personal_email FROM employees WHERE id = ?', [r.employee_id]);
  if (!e) return;
  mailer.queueTemplate('regularization_status', [e.email || e.personal_email], {
    employee_name: e.full_name, att_date: U.fdate(r.att_date), status, note: note ? `Note: ${note}` : '',
  });
}

module.exports = {
  baseUrl, logActivity, nextEmpCode, previewEmpCode, createEmployee, salarySplit, salaryTableHtml, buildOfferBody, acceptOffer, offerTemplates, matchTemplate, designationList, normName, resolveTemplate, sendOffer, offerEmailVars, offerAttachment, saveSalaryFromCtc, managerList, offerPdf, signedOfferBody,
  sendOnboardingLink, activateEmployee, leaveDays, leaveBalances, markLeaveAttendance, autoLop, computeSlip, generateRun, weeklyOffs,
  attRules, evalPunch, monthSummary, ATT_CODE, allShifts, shiftFor, shiftMinutes, invalidateShifts, parseOffs, managerOf, notifyLeaveApprover,
  empPhotoId, REG_STATUS, regBlock, createReg, notifyRegApprover, applyReg, regDecisionMail,
  punch, punchRules, nearest, PAY_KINDS, payItemDone, applyPayItems, settlePayItems, unsettlePayItems,
};
