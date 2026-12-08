'use strict';
const nodemailer = require('nodemailer');
const db = require('./db');
const settings = require('./settings');
const { esc, renderTpl, isEmail } = require('./util');

const NAVY = '#1f3b63';
const BTN = (href, text) =>
  `<table cellpadding="0" cellspacing="0" style="margin:14px 0 16px"><tr><td style="background:${NAVY};border-radius:4px"><a href="${href}" style="display:inline-block;padding:8px 16px;color:#ffffff;font-size:13px;font-weight:600;text-decoration:none;font-family:Arial,Helvetica,sans-serif">${text}</a></td></tr></table>`;
/** Simple label / value lines, like a hand-written email. rows = [[label, value], ...] */
const INFO = (rows) =>
  `<table cellpadding="0" cellspacing="0" style="margin:6px 0 12px;font-size:13px;line-height:1.5">${rows
    .map(([l, v]) => `<tr><td style="padding:2px 14px 2px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${l}</td><td style="padding:2px 0;color:#222222"><b>${v}</b></td></tr>`)
    .join('')}</table>`;
const SIGN = '<p style="margin:18px 0 0">Regards,<br>{{hr_name}}<br>{{company_name}}</p>';
const SMALL = (t) => `<p style="font-size:11.5px;color:#8a8a8a;margin-top:18px">${t}</p>`;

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
  leave_approval_request: {
    label: 'Manager / HR: leave request to approve',
    subject: 'Leave request: {{employee_name}} ({{days}} day(s))',
    body: `<p>Dear {{approver_name}},</p><p>{{employee_name}} has applied for leave and it is waiting for your approval.</p>
${INFO([['Leave type', '{{leave_type}}'], ['From', '{{from_date}}'], ['To', '{{to_date}}'], ['Days', '{{days}}'], ['Reason', '{{reason}}'], ['Status', '{{stage}}']])}
${BTN('{{link}}', 'Review Request')}${SIGN}`,
  },
  regularization_request: {
    label: 'Manager / HR: attendance regularization to approve',
    subject: 'Attendance regularization: {{employee_name}} ({{att_date}})',
    body: `<p>Dear {{approver_name}},</p><p>{{employee_name}} has requested a correction to their attendance and it is waiting for your approval.</p>
${INFO([['Date', '{{att_date}}'], ['Recorded', '{{recorded}}'], ['Requested', '{{requested}}'], ['Reason', '{{reason}}'], ['Status', '{{stage}}']])}
${BTN('{{link}}', 'Review Request')}${SIGN}`,
  },
  regularization_status: {
    label: 'Employee: regularization approved / rejected',
    subject: 'Your attendance regularization for {{att_date}} has been {{status}}',
    body: `<p>Dear {{employee_name}},</p><p>Your attendance regularization request for <strong>{{att_date}}</strong> has been <strong>{{status}}</strong>.</p><p>{{note}}</p>${SIGN}`,
  },
  missed_clock_out: {
    label: 'Employee: forgot to clock out',
    subject: 'You did not clock out on {{att_date}}',
    body: `<p>Dear {{employee_name}},</p><p>You clocked in on <strong>{{att_date}}</strong> at <strong>{{check_in}}</strong> but did not clock out. Until it is corrected, the day counts as <strong>{{counts_as}}</strong>.</p><p>Please raise an attendance regularization with your actual clock-out time.</p>${BTN('{{link}}', 'Regularize Attendance')}${SIGN}`,
  },
  hr_missed_clock_out: {
    label: 'HR: missed clock-out summary',
    subject: '{{count}} employee(s) did not clock out on {{att_date}}',
    body: `<p>These employees clocked in on <strong>{{att_date}}</strong> but did not clock out:</p><p>{{list}}</p>${BTN('{{link}}', 'Open Employee Calendar')}`,
  },
  helpdesk_ticket: {
    label: 'HR: new helpdesk ticket',
    subject: 'Helpdesk: {{subject}} – {{employee_name}}',
    body: `<p><strong>{{employee_name}}</strong> raised a helpdesk ticket.</p>${INFO([['Category', '{{category}}'], ['Subject', '{{subject}}'], ['Details', '{{reason}}']])}${BTN('{{link}}', 'Open Ticket')}`,
  },
  helpdesk_reply: {
    label: 'Employee: reply on helpdesk ticket',
    subject: 'Re: {{subject}} ({{status}})',
    body: `<p>Dear {{employee_name}},</p><p>HR replied to your ticket <strong>{{subject}}</strong>:</p><p style="white-space:pre-line">{{note}}</p><p>Status: <strong>{{status}}</strong></p>${BTN('{{link}}', 'View Ticket')}${SIGN}`,
  },
  payslip: {
    label: 'Employee: payslip published',
    subject: 'Payslip for {{month}} – {{company_name}}',
    body: `<p>Dear {{employee_name}},</p><p>Your payslip for <strong>{{month}}</strong> is now available. Net pay: <strong>{{net_pay}}</strong>. The payslip PDF is attached to this email.</p>${BTN('{{payslip_link}}', 'View Payslip')}${SIGN}`,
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
  mailbox_created: {
    label: 'Employee: official email ID created',
    subject: 'Your official email ID at {{company_name}}: {{mailbox_address}}',
    body: `<p>Dear {{employee_name}},</p><p>Your official {{company_name}} email account is ready. Please use it for all work communication.</p>
${INFO([['Email ID', '{{mailbox_address}}'], ['Password', '{{mailbox_password}}'], ['Webmail', '<a href="{{webmail_url}}" style="color:#1f3b63">{{webmail_url}}</a>']])}
<p>Please change the password after your first login (Webmail → Settings → Password) and do not share it with anyone.</p>
<p style="font-size:12px;color:#6b7280">Phone / Outlook setup: IMAP imap.hostinger.com (993, SSL) · SMTP smtp.hostinger.com (465, SSL) · username = your full email ID.</p>
${BTN('{{webmail_url}}', 'Open Webmail')}${SIGN}`,
  },
  password_reset: {
    label: 'Account: reset password link',
    subject: 'Reset your {{company_name}} HRMS password',
    body: `<p>Dear {{employee_name}},</p><p>We received a request to reset the password of your HRMS account <strong>{{login_email}}</strong>. Click the button below to set a new password. The link works for 30 minutes and can be used once.</p>
${BTN('{{reset_link}}', 'Set New Password')}
<p>If you did not ask for this, ignore this email – your password stays the same.</p>${SIGN}
${SMALL('Link: <a href="{{reset_link}}" style="color:#1f3b63;word-break:break-all">{{reset_link}}</a>')}`,
  },
  credentials_share: {
    label: 'Employee: login details (CRM / tools)',
    subject: 'Your {{system_name}} login details',
    body: `<p>Dear {{employee_name}},</p><p>Your <strong>{{system_name}}</strong> account has been set up. Your login details are below.</p>
${INFO([['Login at', '{{system_url}}'], ['User ID', '{{username}}'], ['Password', '{{password}}']])}
<p>{{note}}</p>
<p>Please keep these details confidential. Change the password after your first login if the system allows it.</p>${SIGN}`,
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
  const logo = logoUrl ? `<img src="${esc(logoUrl)}" alt="${esc(s.company_name)}" style="max-height:40px;max-width:170px;border:0;display:block">` : '';
  const addr = [s.company_address, s.company_website].filter(Boolean).map(esc).join(' | ');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="max-width:600px;padding:16px 18px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:13.5px;line-height:1.55;color:#222222">
${inner}
<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e5e5e5;font-size:11.5px;line-height:1.5;color:#8a8a8a">
${logo ? `<div style="margin-bottom:6px">${logo}</div>` : `<b style="color:#555">${esc(s.company_name)}</b><br>`}${addr ? addr + '<br>' : ''}${appBase ? `HR app for attendance, leave &amp; payslips: <a href="${esc(appBase)}/install" style="color:${NAVY}">${esc(appBase.replace(/^https?:\/\//, ''))}/install</a>` : ''}
</div>
</div></body></html>`;
}

const transports = {};
/** SMTP transport for the main sender, or the no-reply sender (same SMTP server, its own mailbox login). */
async function getTransport(noreply = false) {
  const s = await settings.all();
  const user = noreply ? s.noreply_email : s.smtp_user;
  const pass = noreply ? s.noreply_pass : s.smtp_pass;
  const key = [s.smtp_host, s.smtp_port, s.smtp_secure, user, pass].join('|');
  const slot = noreply ? 'noreply' : 'main';
  if (!transports[slot] || transports[slot].key !== key) {
    const port = parseInt(s.smtp_port || '465', 10);
    transports[slot] = { key, t: nodemailer.createTransport({
      host: s.smtp_host,
      port,
      secure: s.smtp_secure === 'ssl',
      requireTLS: s.smtp_secure === 'tls',
      auth: user ? { user, pass } : undefined,
      connectionTimeout: 20000,
      greetingTimeout: 15000,
    }) };
  }
  return transports[slot].t;
}

/** Is the no-reply sender set up? */
const hasNoreply = (s) => !!(s.noreply_email && s.noreply_pass && isEmail(s.noreply_email));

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
async function sendMail({ to, cc, subject, html, template, attachments, redact, sender }) {
  // secrets (passwords) are masked in the Email Log copy; the recipient still gets them
  const logHtml = (redact || []).filter((x) => x && String(x).length >= 3).reduce((h, x) => h.split(esc(String(x))).join('••••••').split(String(x)).join('••••••'), html);
  const recipients = (Array.isArray(to) ? to : [to]).filter(isEmail);
  if (!recipients.length) return { ok: false, error: 'No valid recipient' };
  const s = await settings.all();
  if (s.mail_enabled !== '1' || !s.smtp_host || !s.smtp_user) {
    await log(recipients.join(', '), subject, template, 'skipped', 'Email is disabled or SMTP not configured (Settings → Email)', logHtml);
    return { ok: false, error: 'Email not configured' };
  }
  try {
    const nr = sender === 'noreply' && hasNoreply(s);
    const msg = {
      from: nr ? { name: s.noreply_name || s.mail_from_name || s.company_name, address: s.noreply_email } : { name: s.mail_from_name || s.company_name, address: s.mail_from_email || s.smtp_user },
      replyTo: nr ? undefined : s.hr_email || undefined,
      headers: nr ? { 'Auto-Submitted': 'auto-generated' } : undefined,
      to: recipients,
      cc: (cc || []).filter(isEmail),
      subject,
      html: await layout(html),
      attachments: attachments || undefined,
      text: html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'),
    };
    try {
      await (await getTransport(nr)).sendMail(msg);
    } catch (e1) {
      // SMTP servers sometimes drop the connection (several mails in a row, brief network hiccup): retry once on a fresh connection
      if (!/connection closed|ECONNRESET|ETIMEDOUT|ESOCKET|ECONNECTION|socket|timeout|421/i.test(`${e1.code || ''} ${e1.message || ''}`)) throw e1;
      delete transports[nr ? 'noreply' : 'main'];
      await new Promise((r) => setTimeout(r, 3000));
      await (await getTransport(nr)).sendMail(msg);
    }
    await log(recipients.join(', '), subject, template, 'sent', null, logHtml);
    return { ok: true };
  } catch (e) {
    console.error('Mail error:', e.message);
    await log(recipients.join(', '), subject, template, 'failed', e.message, logHtml);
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
  return sendMail({ to, cc: opts.cc, subject, html, template: key, attachments: opts.attachments, redact: opts.redact, sender: opts.sender });
}

/** Sample values used to preview templates in Settings. */
const SAMPLE_VARS = {
  approver_name: 'Amit Verma', reason: 'Family function', stage: 'Waiting for manager approval',
  att_date: '05 Dec 2026', recorded: 'Absent · In – · Out –', requested: 'Present (missed / wrong punch) · In 10:02 · Out 19:05',
  candidate_name: 'Ravi Kumar', candidate_email: 'ravi@example.com', candidate_phone: '98765 43210', job_title: 'Academic Counsellor',
  round_name: 'HR Round', interview_datetime: '08 Dec 2026, 11:00 AM', duration: '30', mode: 'In-person', location: 'Noida office', interviewer: 'Priya Sharma',
  designation: 'Academic Counsellor', ctc_annual: '₹3,84,000.00', joining_date: '15 Dec 2026', expiry_date: '12 Dec 2026', offer_link: 'https://hrms.custin.in/offer/sample',
  emp_code: 'IE0001', onboarding_link: 'https://hrms.custin.in/onboard/sample', login_email: 'ravi@example.com', temp_password: 'Temp@1234', login_url: 'https://hrms.custin.in/login',
  employee_name: 'Ravi Kumar', leave_type: 'Casual Leave', from_date: '10 Dec 2026', to_date: '11 Dec 2026', days: '2', status: 'approved', note: 'Enjoy your time off.',
  mailbox_address: 'ravi.kumar@custin.in', mailbox_password: 'Ravi@3210', webmail_url: 'https://mail.hostinger.com',
  reset_link: 'https://hrms.custin.in/reset/sample', system_name: 'CRM', system_url: 'https://crm.example.com', username: 'ravi.kumar', password: 'Crm@12345',
  subject: 'Salary slip not visible', category: 'Payroll / salary',
  check_in: '10:02', counts_as: 'Half day', count: '2', list: 'Ravi Kumar (in 10:02) · Priya Sharma (in 09:55)',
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
