'use strict';
const nodemailer = require('nodemailer');
const db = require('./db');
const settings = require('./settings');
const { esc, renderTpl, isEmail } = require('./util');

const BTN = (href, text) =>
  `<p style="margin:24px 0"><a href="${href}" style="background:#4f46e5;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block">${text}</a></p>`;

/** Default email templates. Subject/body can be overridden in Settings → Email Templates. */
const TEMPLATES = {
  application_received: {
    label: 'Candidate: application received',
    subject: 'We received your application – {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Thank you for applying for the <strong>{{job_title}}</strong> position at {{company_name}}. Our team will review your profile and get back to you if your experience matches our requirements.</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  shortlisted: {
    label: 'Candidate: shortlisted',
    subject: 'You have been shortlisted – {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Good news! Your profile has been <strong>shortlisted</strong> for the <strong>{{job_title}}</strong> position at {{company_name}}. We will share the interview schedule with you shortly.</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  interview_scheduled: {
    label: 'Candidate: interview scheduled',
    subject: 'Interview scheduled – {{round_name}} ({{job_title}})',
    body: `<p>Dear {{candidate_name}},</p><p>Your interview for the <strong>{{job_title}}</strong> position has been scheduled:</p>
<table cellpadding="6" style="border-collapse:collapse;border:1px solid #e5e7eb">
<tr><td><strong>Round</strong></td><td>{{round_name}}</td></tr>
<tr><td><strong>Date &amp; time</strong></td><td>{{interview_datetime}}</td></tr>
<tr><td><strong>Duration</strong></td><td>{{duration}} minutes</td></tr>
<tr><td><strong>Mode</strong></td><td>{{mode}}</td></tr>
<tr><td><strong>Location / link</strong></td><td>{{location}}</td></tr>
<tr><td><strong>Interviewer</strong></td><td>{{interviewer}}</td></tr></table>
<p>Please be available on time. Reply to this email if you need to reschedule.</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  interviewer_invite: {
    label: 'Interviewer: interview assigned',
    subject: 'Interview assigned: {{candidate_name}} – {{round_name}}',
    body: `<p>Hi {{interviewer}},</p><p>You have been assigned an interview:</p><p><strong>Candidate:</strong> {{candidate_name}} ({{candidate_email}}, {{candidate_phone}})<br><strong>Position:</strong> {{job_title}}<br><strong>Round:</strong> {{round_name}}<br><strong>When:</strong> {{interview_datetime}} ({{duration}} min)<br><strong>Mode:</strong> {{mode}} – {{location}}</p><p>Please share your feedback with HR after the interview.</p>`,
  },
  rejected: {
    label: 'Candidate: not selected',
    subject: 'Your application for {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Thank you for your interest in the <strong>{{job_title}}</strong> position and for the time you invested in our process. After careful consideration, we have decided not to move forward with your application at this time.</p><p>We will keep your profile on file and reach out if a suitable opportunity comes up. We wish you all the best.</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  selected: {
    label: 'Candidate: selected',
    subject: 'Congratulations! You have been selected – {{job_title}}',
    body: `<p>Dear {{candidate_name}},</p><p>Congratulations! We are happy to inform you that you have been <strong>selected</strong> for the <strong>{{job_title}}</strong> position at {{company_name}}. You will receive your offer letter shortly.</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  offer_letter: {
    label: 'Candidate: offer letter',
    subject: 'Offer Letter – {{designation}} at {{company_name}}',
    body: `<p>Dear {{candidate_name}},</p><p>Congratulations! We are delighted to offer you the position of <strong>{{designation}}</strong> at {{company_name}} with an annual CTC of <strong>{{ctc_annual}}</strong>. Your date of joining is <strong>{{joining_date}}</strong>.</p>
<p>📎 <strong>Your offer letter is attached to this email as a PDF.</strong></p>
<div style="background:#eef2ff;border:1px solid #c7d2fe;border-radius:8px;padding:14px 18px;margin:16px 0">
<p style="margin:0 0 8px"><strong>How to accept your offer (takes 2 minutes):</strong></p>
<ol style="margin:0;padding-left:20px">
<li>Click the <strong>"Open Offer Letter"</strong> button below.</li>
<li><strong>Read the complete offer letter</strong> carefully.</li>
<li><strong>Scroll down to the end of the page</strong> – you will find the <strong>"Accept Offer"</strong> button.</li>
<li>Type your full name as your digital signature and click <strong>Accept Offer</strong>.</li>
</ol></div>
${BTN('{{offer_link}}', 'Open Offer Letter &amp; Accept')}
<p>Please accept the offer on or before <strong>{{expiry_date}}</strong>. If the button does not work, copy this link into your browser:<br>{{offer_link}}</p>
<p>For any questions, simply reply to this email.</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  offer_accepted_candidate: {
    label: 'Candidate: offer accepted → onboarding form',
    subject: 'Welcome to {{company_name}}! Complete your onboarding (Employee ID {{emp_code}})',
    body: `<p>Dear {{candidate_name}},</p><p>Thank you for accepting our offer. We are excited to have you on board!</p><p>Your <strong>Employee ID is {{emp_code}}</strong>. Your date of joining is <strong>{{joining_date}}</strong>.</p><p>Please complete your onboarding form and upload your documents (photo, PAN, Aadhaar, educational certificates, previous employment documents and bank details):</p>${BTN('{{onboarding_link}}', 'Complete Onboarding Form')}<p>Link: {{onboarding_link}}</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  onboarding_link: {
    label: 'Employee: onboarding form link',
    subject: 'Complete your onboarding at {{company_name}} (Employee ID {{emp_code}})',
    body: `<p>Dear {{candidate_name}},</p><p>Your <strong>Employee ID is {{emp_code}}</strong>. Please complete your onboarding form and upload the required documents:</p>${BTN('{{onboarding_link}}', 'Complete Onboarding Form')}<p>Link: {{onboarding_link}}</p><p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  welcome: {
    label: 'Employee: welcome + login details',
    subject: 'Welcome aboard, {{candidate_name}}! Your {{company_name}} HRMS login',
    body: `<p>Dear {{candidate_name}},</p><p>Your onboarding is complete and your employee profile is now active. Welcome to {{company_name}}!</p><table cellpadding="6" style="border-collapse:collapse;border:1px solid #e5e7eb"><tr><td><strong>Employee ID</strong></td><td>{{emp_code}}</td></tr><tr><td><strong>Login email</strong></td><td>{{login_email}}</td></tr><tr><td><strong>Temporary password</strong></td><td>{{temp_password}}</td></tr></table><p>Use the HRMS portal to mark attendance, apply for leave and download payslips. You will be asked to change your password on first login.</p>${BTN('{{login_url}}', 'Open HRMS Portal')}<p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  leave_status: {
    label: 'Employee: leave approved / rejected',
    subject: 'Your leave request has been {{status}}',
    body: `<p>Dear {{employee_name}},</p><p>Your <strong>{{leave_type}}</strong> request from <strong>{{from_date}}</strong> to <strong>{{to_date}}</strong> ({{days}} day/s) has been <strong>{{status}}</strong>.</p><p>{{note}}</p><p>Regards,<br>{{hr_name}}</p>`,
  },
  payslip: {
    label: 'Employee: payslip published',
    subject: 'Payslip for {{month}} – {{company_name}}',
    body: `<p>Dear {{employee_name}},</p><p>Your payslip for <strong>{{month}}</strong> is now available. Net pay: <strong>{{net_pay}}</strong>.</p>${BTN('{{payslip_link}}', 'View Payslip')}<p>Regards,<br>{{hr_name}}<br>{{company_name}}</p>`,
  },
  hr_new_application: {
    label: 'HR: new application',
    subject: 'New application: {{candidate_name}} for {{job_title}}',
    body: `<p>A new application has been received.</p><p><strong>{{candidate_name}}</strong> ({{candidate_email}}, {{candidate_phone}}) applied for <strong>{{job_title}}</strong>.</p>${BTN('{{link}}', 'Open Candidate')}`,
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
    ? `<img src="${esc(logoUrl)}" alt="${esc(s.company_name)}" style="max-height:44px">`
    : `<span style="font-size:20px;font-weight:700;color:#4f46e5">${esc(s.company_name)}</span>`;
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Segoe UI,Arial,sans-serif;color:#111827">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="padding:20px 28px;border-bottom:1px solid #e5e7eb">${logo}</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.6">${inner}</td></tr>
<tr><td style="padding:16px 28px;background:#f9fafb;color:#6b7280;font-size:12px">${appBase ? `<div style="margin-bottom:8px">📱 <strong style="color:#374151">Get the ${esc(s.company_name)} HR app</strong> – attendance, leaves &amp; payslips on your phone: <a href="${esc(appBase)}/install" style="color:#4f46e5;font-weight:600">Install the app</a></div>` : ''}${esc(s.company_name)}${s.company_address ? ' · ' + esc(s.company_address) : ''}${s.company_website ? ' · ' + esc(s.company_website) : ''}</td></tr>
</table></td></tr></table></body></html>`;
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
  const all = { company_name: s.company_name, hr_name: s.hr_name, company_website: s.company_website, ...vars };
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
