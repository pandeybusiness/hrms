'use strict';
const nodemailer = require('nodemailer');
const db = require('./db');
const settings = require('./settings');
const { esc, renderTpl, isEmail } = require('./util');

const NAVY = '#1f3b63';
const BTN = (href, text) =>
  `<table cellpadding="0" cellspacing="0" style="margin:18px 0"><tr><td style="background:${NAVY};border-radius:5px"><a href="${href}" style="display:inline-block;padding:10px 20px;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none">${text}</a></td></tr></table>`;
/** Compact two-column details box. rows = [[label, value], ...] */
const INFO = (rows) =>
  `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:12px 0 14px;font-size:13.5px;border:1px solid #e3e8ef;border-radius:6px">${rows
    .map(([l, v], i) => `<tr><td style="padding:8px 12px;color:#6b7280;width:38%;${i ? 'border-top:1px solid #eef1f5;' : ''}">${l}</td><td style="padding:8px 12px;color:#111827;font-weight:600;${i ? 'border-top:1px solid #eef1f5;' : ''}">${v}</td></tr>`)
    .join('')}</table>`;
const SIGN = '<p style="margin-top:20px">Warm regards,<br><strong>{{hr_name}}</strong><br><span style="color:#6b7280">{{company_name}}</span></p>';
const SMALL = (t) => `<p style="font-size:12.5px;color:#6b7280">${t}</p>`;

/** Default email templates. Subject/body can be overridden in Settings → Email Templates. */
const TEMPLATES = {
  application_received: {
    label: 'Candidate: application received',
    subject: 'We received your application – {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Thank you for applying for the <strong>{{job_title}}</strong> role at {{company_name}}. We have received your application and our team will review your profile shortly. If your experience matches what we are looking for, we will get in touch with the next steps.</p>${SIGN}`,
  },
  shortlisted: {
    label: 'Candidate: shortlisted',
    subject: 'You have been shortlisted – {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Good news – your profile has been <strong>shortlisted</strong> for the <strong>{{job_title}}</strong> role at {{company_name}}. We will share your interview schedule with you shortly.</p>${SIGN}`,
  },
  interview_scheduled: {
    label: 'Candidate: interview scheduled',
    subject: 'Interview scheduled – {{round_name}} ({{job_title}})',
    body: `<p>Dear {{candidate_name}},</p><p>Your interview for the <strong>{{job_title}}</strong> role has been scheduled. Please find the details below:</p>
${INFO([['Round', '{{round_name}}'], ['Date &amp; time', '{{interview_datetime}}'], ['Duration', '{{duration}} minutes'], ['Mode', '{{mode}}'], ['Location / link', '{{location}}'], ['Interviewer', '{{interviewer}}']])}
<p>Please be available on time. If you need to reschedule, simply reply to this email.</p>${SIGN}`,
  },
  interviewer_invite: {
    label: 'Interviewer: interview assigned',
    subject: 'Interview assigned: {{candidate_name}} – {{round_name}}',
    body: `<p>Hi {{interviewer}},</p><p>You have been assigned the following interview:</p>
${INFO([['Candidate', '{{candidate_name}}'], ['Contact', '{{candidate_email}} · {{candidate_phone}}'], ['Position', '{{job_title}}'], ['Round', '{{round_name}}'], ['When', '{{interview_datetime}} ({{duration}} min)'], ['Mode', '{{mode}} – {{location}}']])}
<p>Please share your feedback with HR after the interview.</p>${SIGN}`,
  },
  rejected: {
    label: 'Candidate: not selected',
    subject: 'Your application for {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Thank you for your interest in the <strong>{{job_title}}</strong> role and for the time you gave to our selection process. After careful consideration, we have decided not to move forward with your application at this time.</p><p>We will keep your profile on file and reach out if a suitable opportunity comes up. We wish you the very best.</p>${SIGN}`,
  },
  selected: {
    label: 'Candidate: selected',
    subject: 'Congratulations! You have been selected – {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Congratulations! We are happy to let you know that you have been <strong>selected</strong> for the <strong>{{job_title}}</strong> role at {{company_name}}. Your offer letter will reach you shortly.</p>${SIGN}`,
  },
  offer_letter: {
    label: 'Candidate: offer letter',
    subject: 'Offer Letter – {{designation}} | {{company_name}}',
    body: `<p>Dear {{candidate_name}},</p>
<p>Congratulations! On behalf of {{company_name}}, we are pleased to offer you the position of <strong>{{designation}}</strong>. Your offer letter is attached to this email as a PDF.</p>
${INFO([['Designation', '{{designation}}'], ['Date of joining', '{{joining_date}}'], ['Annual CTC', '{{ctc_annual}}'], ['Please respond by', '{{expiry_date}}']])}
<p style="margin-bottom:6px"><strong>To accept your offer:</strong></p>
<ol style="margin:0 0 4px;padding-left:20px">
<li>Click <strong>View &amp; Accept Offer</strong> below.</li>
<li>Read the offer letter completely.</li>
<li>Scroll to the end of the page, type your full name and click <strong>Accept Offer</strong>.</li>
</ol>
${BTN('{{offer_link}}', 'View &amp; Accept Offer')}
<p>If you have any questions, just reply to this email – we will be happy to help. We look forward to welcoming you to the team.</p>
${SIGN}
${SMALL('If the button does not work, copy this link into your browser:<br><a href="{{offer_link}}" style="color:#1f3b63;word-break:break-all">{{offer_link}}</a>')}`,
  },
  offer_accepted_candidate: {
    label: 'Candidate: offer accepted → onboarding form',
    subject: 'Welcome to {{company_name}}! Complete your onboarding (Employee ID {{emp_code}})',
    body: `<p>Dear {{candidate_name}},</p><p>Thank you for accepting our offer – we are excited to have you on board!</p>
${INFO([['Employee ID', '{{emp_code}}'], ['Date of joining', '{{joining_date}}']])}
<p>As the next step, please fill in your onboarding form and upload your documents (photo, PAN, Aadhaar, educational certificates, previous employment documents and bank details).</p>
${BTN('{{onboarding_link}}', 'Complete Onboarding Form')}${SIGN}
${SMALL('Link: <a href="{{onboarding_link}}" style="color:#1f3b63;word-break:break-all">{{onboarding_link}}</a>')}`,
  },
  onboarding_link: {
    label: 'Employee: onboarding form link',
    subject: 'Complete your onboarding at {{company_name}} (Employee ID {{emp_code}})',
    body: `<p>Dear {{candidate_name}},</p><p>Your <strong>Employee ID is {{emp_code}}</strong>. Please complete your onboarding form and upload the required documents using the button below.</p>
${BTN('{{onboarding_link}}', 'Complete Onboarding Form')}${SIGN}
${SMALL('Link: <a href="{{onboarding_link}}" style="color:#1f3b63;word-break:break-all">{{onboarding_link}}</a>')}`,
  },
  welcome: {
    label: 'Employee: welcome + login details',
    subject: 'Welcome aboard, {{candidate_name}}! Your {{company_name}} HRMS login',
    body: `<p>Dear {{candidate_name}},</p><p>Your onboarding is complete and your employee profile is now active. Welcome to {{company_name}}!</p>
${INFO([['Employee ID', '{{emp_code}}'], ['Login email', '{{login_email}}'], ['Temporary password', '{{temp_password}}']])}
<p>Use the HRMS portal to mark attendance, apply for leave and download payslips. You will be asked to set a new password when you log in for the first time.</p>
${BTN('{{login_url}}', 'Open HRMS Portal')}${SIGN}`,
  },
  leave_status: {
    label: 'Employee: leave approved / rejected',
    subject: 'Your leave request has been {{status}}',
    body: `<p>Dear {{employee_name}},</p><p>Your leave request has been <strong>{{status}}</strong>.</p>
${INFO([['Leave type', '{{leave_type}}'], ['From', '{{from_date}}'], ['To', '{{to_date}}'], ['Days', '{{days}}']])}
<p>{{note}}</p>${SIGN}`,
  },
  payslip: {
    label: 'Employee: payslip published',
    subject: 'Payslip for {{month}} – {{company_name}}',
    body: `<p>Dear {{employee_name}},</p><p>Your payslip for <strong>{{month}}</strong> is now available. Net pay: <strong>{{net_pay}}</strong>.</p>${BTN('{{payslip_link}}', 'View Payslip')}${SIGN}`,
  },
  hr_new_application: {
    label: 'HR: new application',
    subject: 'New application: {{candidate_name}} for {{job_title}}',
    body: `<p>A new application has been received.</p>${INFO([['Candidate', '{{candidate_name}}'], ['Contact', '{{candidate_email}} · {{candidate_phone}}'], ['Position', '{{job_title}}']])}${BTN('{{link}}', 'Open Candidate')}`,
  },
  hr_offer_response: {
    label: 'HR: offer accepted / declined',
    subject: 'Offer {{status}}: {{candidate_name}} ({{designation}})',
    body: `<p><strong>{{candidate_name}}</strong> has <strong>{{status}}</strong> the offer for <strong>{{designation}}</strong>.</p><p>Remarks: {{remarks}}</p><p>{{extra}}</p>${BTN('{{link}}', 'Open in HRMS')}`,
  },
  hr_onboarding_submitted: {
    label: 'HR: onboarding form submitted',
    subject: 'Onboarding form submitted: {{candidate_name}} ({{emp_code}})',
    body: `<p><strong>{{candidate_name}}</strong> ({{emp_code}}) has submitted the onboarding form and documents. Please verify and activate the employee.</p>${BTN('{{link}}', 'Review Onboarding')}`,
  },
};

async function layout(inner) {
  const s = await settings.all();
  let logoUrl = s.company_logo_url || '';
  const appBase = require('./config').appUrl || settings.runtimeBaseUrl || '';
  if (logoUrl.startsWith('/')) logoUrl = appBase ? appBase + logoUrl : '';
  const logo = logoUrl
    ? `<img src="${esc(logoUrl)}" alt="${esc(s.company_name)}" style="max-height:54px;max-width:220px;border:0">`
    : `<span style="font-size:17px;font-weight:700;color:${NAVY}">${esc(s.company_name)}</span>`;
  const addr = [s.company_address, s.company_website].filter(Boolean).map(esc).join(' &middot; ');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f6f9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#374151;-webkit-text-size-adjust:100%">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f9;padding:24px 10px"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e5e9f0;border-top:3px solid ${NAVY};border-radius:6px">
<tr><td style="padding:18px 28px 14px;border-bottom:1px solid #eef1f5">${logo}</td></tr>
<tr><td style="padding:22px 28px 10px;font-size:14px;line-height:1.6;color:#374151">${inner}</td></tr>
</table>
<table width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px"><tr><td style="padding:14px 28px;font-size:11.5px;line-height:1.6;color:#8a94a3;text-align:center">
<strong style="color:#6b7280">${esc(s.company_name)}</strong>${addr ? '<br>' + addr : ''}${appBase ? `<br>Mark attendance, apply for leave &amp; view payslips on your phone &ndash; <a href="${esc(appBase)}/install" style="color:${NAVY};text-decoration:underline">get the ${esc(s.company_name)} app</a>` : ''}
</td></tr></table>
</td></tr></table></body></html>`;
}

let transport = null;
let transportKey = '';
async function getTransport() {
  const s = await settings.all();
  const key = [s.smtp_host, s.smtp_port, s.smtp_secure, s.smtp_user, s.smtp_pass].join('|');
  if (!transport || key !== transportKey) {
    const port = parseInt(s.smtp_port || '465', 10);
    transport = nodemailer.createTransport({
      host: s.smtp_host,
      port,
      secure: s.smtp_secure === 'ssl',
      requireTLS: s.smtp_secure === 'tls',
      auth: s.smtp_user ? { user: s.smtp_user, pass: s.smtp_pass } : undefined,
      connectionTimeout: 20000,
      greetingTimeout: 15000,
    });
    transportKey = key;
  }
  return transport;
}

async function log(to, subject, template, status, error, body) {
  try {
    await db.q('INSERT INTO email_log (to_email, subject, template, status, error, body) VALUES (?,?,?,?,?,?)', [
      String(to).slice(0, 255), String(subject).slice(0, 255), template || null, status, error ? String(error).slice(0, 2000) : null, body || null,
    ]);
  } catch (e) {
    console.error('email_log failed', e.message);
  }
}

/** Send a raw HTML email. Returns {ok, error}. Never throws. */
async function sendMail({ to, cc, subject, html, template, attachments }) {
  const recipients = (Array.isArray(to) ? to : [to]).filter(isEmail);
  if (!recipients.length) return { ok: false, error: 'No valid recipient' };
  const s = await settings.all();
  if (s.mail_enabled !== '1' || !s.smtp_host || !s.smtp_user) {
    await log(recipients.join(', '), subject, template, 'skipped', 'Email is disabled or SMTP not configured (Settings → Email)', html);
    return { ok: false, error: 'Email not configured' };
  }
  try {
    const t = await getTransport();
    await t.sendMail({
      from: { name: s.mail_from_name || s.company_name, address: s.mail_from_email || s.smtp_user },
      replyTo: s.hr_email || undefined,
      to: recipients,
      cc: (cc || []).filter(isEmail),
      subject,
      html: await layout(html),
      attachments: attachments || undefined,
      text: html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'),
    });
    await log(recipients.join(', '), subject, template, 'sent', null, html);
    return { ok: true };
  } catch (e) {
    console.error('Mail error:', e.message);
    await log(recipients.join(', '), subject, template, 'failed', e.message, html);
    return { ok: false, error: e.message };
  }
}

async function getTemplate(key) {
  const s = await settings.all();
  const def = TEMPLATES[key];
  return {
    subject: s[`tpl_${key}_subject`] || def.subject,
    body: s[`tpl_${key}_body`] || def.body,
  };
}

/** Render a named template (vars are HTML-escaped). override = {subject, body} for unsaved edits. Returns {subject, html}. */
async function renderTemplate(key, vars = {}, override) {
  const s = await settings.all();
  const all = { company_name: s.company_name, hr_name: s.hr_name || 'HR Team', company_website: s.company_website, ...vars };
  const t = override || (await getTemplate(key));
  const subject = renderTpl(t.subject, all).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  return { subject, html: renderTpl(t.body, all) };
}

/** Send a named template. vars are HTML-escaped. */
async function sendTemplate(key, to, vars = {}, opts = {}) {
  const { subject, html } = await renderTemplate(key, vars);
  return sendMail({ to, cc: opts.cc, subject, html, template: key, attachments: opts.attachments });
}

/** Sample values used to preview templates in Settings. */
const SAMPLE_VARS = {
  candidate_name: 'Ravi Kumar', candidate_email: 'ravi@example.com', candidate_phone: '98765 43210', job_title: 'Academic Counsellor',
  round_name: 'HR Round', interview_datetime: '08 Dec 2026, 11:00 AM', duration: '30', mode: 'In-person', location: 'Noida office', interviewer: 'Priya Sharma',
  designation: 'Academic Counsellor', ctc_annual: '₹3,84,000.00', joining_date: '15 Dec 2026', expiry_date: '12 Dec 2026', offer_link: 'https://hrms.custin.in/offer/sample',
  emp_code: 'IE0001', onboarding_link: 'https://hrms.custin.in/onboard/sample', login_email: 'ravi@example.com', temp_password: 'Temp@1234', login_url: 'https://hrms.custin.in/login',
  employee_name: 'Ravi Kumar', leave_type: 'Casual Leave', from_date: '10 Dec 2026', to_date: '11 Dec 2026', days: '2', status: 'approved', note: 'Enjoy your time off.',
  month: 'November 2026', net_pay: '₹29,450.00', payslip_link: 'https://hrms.custin.in/payslip/1', link: 'https://hrms.custin.in/', remarks: 'Looking forward to joining', extra: 'Employee ID IE0001 has been generated.',
};

/** Full HTML page showing an email exactly as it is sent (subject + branded layout). */
async function previewPage({ to, subject, html, extra = '', note = '' }) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Email preview – ${esc(subject)}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#e5e7eb;font-family:Segoe UI,Arial,sans-serif">
<div style="max-width:640px;margin:20px auto 0;background:#fff;border-radius:10px;padding:14px 18px;font-size:14px;box-shadow:0 1px 3px #0002">
<div style="color:#6b7280;font-size:12px;text-transform:uppercase;letter-spacing:.5px">Email preview${note ? ' · ' + esc(note) : ''}</div>
${to ? `<div><b>To:</b> ${esc(to)}</div>` : ''}<div><b>Subject:</b> ${esc(subject)}</div></div>
${await layout(html)}${extra ? `<div style="padding:10px 16px 40px">${extra}</div>` : ''}</body></html>`;
}

/** Fire-and-forget variant used inside request handlers (result is in the Email Log). */
function queueTemplate(key, to, vars, opts) {
  sendTemplate(key, to, vars, opts).catch((e) => console.error('queueTemplate', e));
}

async function hrRecipients() {
  const s = await settings.all();
  if (isEmail(s.hr_email)) return [s.hr_email];
  const rows = await db.q("SELECT email FROM users WHERE role IN ('admin','hr') AND active = 1");
  return rows.map((r) => r.email);
}

module.exports = { TEMPLATES, SAMPLE_VARS, sendMail, sendTemplate, renderTemplate, previewPage, layout, queueTemplate, hrRecipients, getTemplate };
