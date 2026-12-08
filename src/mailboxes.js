'use strict';
// Employee official email IDs (Hostinger mailboxes) and sending login details (email ID, CRM, any tool) to employees.
// Passwords are never stored in the database: they go out in the email only and are masked in the Email Log.
const db = require('./db');
const U = require('./util');
const settings = require('./settings');
const mailer = require('./mailer');
const hg = require('./hostinger');

async function configured() {
  const s = await settings.all();
  return !!(s.hostinger_api_token && s.hostinger_mail_order_id);
}

/** Suggested address part and default password for an employee (from the patterns in Settings). */
async function suggestion(emp) {
  const s = await settings.all();
  const base = hg.localPartFor(emp.full_name, s.mailbox_local_pattern || 'first.last');
  const password = hg.passwordFor(emp, s.mailbox_pass_pattern || '{Name4}@{MOB4}');
  return { localPart: base, password, domain: s.hostinger_mail_domain || '', problems: hg.passwordProblems(password) };
}

const recipientsFor = (emp, which, extra) => {
  const out = [];
  if (which === 'personal' || which === 'both') out.push(emp.personal_email);
  if (which === 'official' || which === 'both') out.push(emp.email);
  if (extra) out.push(extra);
  return [...new Set(out.filter(U.isEmail).map((x) => x.toLowerCase()))];
};

async function logShare(emp, label, url, username, to, ok, by) {
  await db.insert('credential_shares', {
    employee_id: emp.id, label: String(label).slice(0, 100), system_url: url ? String(url).slice(0, 255) : null, username: username ? String(username).slice(0, 190) : null,
    sent_to: to.join(', ').slice(0, 255) || '—', status: ok ? 'sent' : 'failed', sent_by: by || null,
  });
}

async function sendMailboxDetails(emp, password, to, by) {
  if (!to.length) return { ok: false, error: 'No email address to send to (add the personal email first).' };
  const webmail = (await settings.get('webmail_url')) || 'https://mail.hostinger.com';
  const r = await mailer.sendTemplate('mailbox_created', to, {
    employee_name: emp.full_name, mailbox_address: emp.email, mailbox_password: password, webmail_url: webmail,
  }, { sender: 'noreply', redact: [password] });
  await logShare(emp, 'Official email ID', webmail, emp.email, to, r.ok, by);
  return r;
}

/**
 * Create the employee's official mailbox on Hostinger and save it as their official email.
 * opts: {localPart, password, notify: 'personal'|'both'|'none', by}
 */
async function createFor(emp, opts = {}) {
  if (emp.mailbox_id) throw new Error(`${emp.full_name} already has an official mailbox (${emp.email}).`);
  if (!(await configured())) throw new Error('Connect Hostinger first: Settings → Hostinger Mail (API token + email order).');
  const sug = await suggestion(emp);
  const localPart = String(opts.localPart || sug.localPart).trim().toLowerCase();
  const password = String(opts.password || sug.password);
  if (!hg.validLocal(localPart)) throw new Error('Email ID can only have small letters, numbers, dots, _ and - (and must start and end with a letter or number).');
  const bad = hg.passwordProblems(password);
  if (bad.length) throw new Error(`Hostinger needs the password to have ${bad.join(', ')}. Edit the password or the pattern in Settings → Hostinger Mail.`);
  const domain = await settings.get('hostinger_mail_domain');
  if (domain) {
    const clash = await db.row('SELECT id, full_name FROM employees WHERE LOWER(email) = ? AND id <> ?', [`${localPart}@${domain}`.toLowerCase(), emp.id]);
    if (clash) throw new Error(`${localPart}@${domain} is already the official email of ${clash.full_name}. Choose another ID.`);
  }
  let box;
  try {
    box = await hg.createMailbox(localPart, password);
  } catch (e) {
    if (e.status === 409) throw new Error(`${localPart}@${domain || 'your domain'} already exists on Hostinger. Choose another ID (e.g. add a number).`);
    if (e.status === 422 && /seat|limit|quota/i.test(e.message)) throw new Error(`No free mailbox seat in the email plan – buy more seats in hPanel. (${e.message})`);
    throw e;
  }
  const address = String((box && box.address) || `${localPart}@${domain}`).toLowerCase();
  await db.update('employees', { email: address, mailbox_id: (box && box.id) || null, mailbox_created_at: U.nowSql(), updated_at: U.nowSql() }, emp.id);
  const fresh = { ...emp, email: address, mailbox_id: box && box.id };
  let mail = null;
  if (opts.notify !== 'none') mail = await sendMailboxDetails(fresh, password, recipientsFor(fresh, opts.notify === 'both' ? 'both' : 'personal'), opts.by);
  return { address, password, mail };
}

/** Email the official email ID to the employee again, optionally setting a new mailbox password first. */
async function resendFor(emp, opts = {}) {
  if (!U.isEmail(emp.email)) throw new Error('This employee has no official email yet.');
  const password = String(opts.password || '');
  if (!password) throw new Error('Enter the password to send.');
  if (opts.reset) {
    if (!emp.mailbox_id) throw new Error('This email ID was not created from HRMS, so its password cannot be reset here. Reset it in hPanel, or send without resetting.');
    const bad = hg.passwordProblems(password);
    if (bad.length) throw new Error(`Hostinger needs the password to have ${bad.join(', ')}.`);
    await hg.changeMailboxPassword(emp.mailbox_id, password);
    if (emp.mailbox_locked_at) await db.update('employees', { mailbox_locked_at: null }, emp.id);
  }
  const to = recipientsFor(emp, opts.to || 'personal', opts.extra);
  return sendMailboxDetails(emp, password, to, opts.by);
}

/** Lock the mailbox on exit: Hostinger has no 'suspend', so the password is changed to a random one nobody knows.
 *  Mail stays on the server for records; HR can unlock by setting a new password, or delete it later. */
async function lockFor(emp) {
  if (!emp.mailbox_id) throw new Error('This email ID was not created from HRMS – change its password or delete it in hPanel.');
  const rnd = require('crypto').randomBytes(18).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
  await hg.changeMailboxPassword(emp.mailbox_id, `Lk#${rnd}a9Z`);
  await db.update('employees', { mailbox_locked_at: U.nowSql() }, emp.id);
}

/** Delete the employee's Hostinger mailbox (exit). Clears the link; keeps the address on the profile for records. */
async function deleteFor(emp) {
  if (!emp.mailbox_id) throw new Error('This email ID was not created from HRMS – delete it in hPanel.');
  await hg.deleteMailbox(emp.mailbox_id);
  await db.update('employees', { mailbox_id: null, updated_at: U.nowSql() }, emp.id);
}

/** Send any login (CRM, software, portal…) to the employee. Nothing secret is stored. */
async function shareCredentials(emp, f, by) {
  const system = U.str(f.system_name, 100);
  if (!system) throw new Error('Enter what the login is for (e.g. CRM).');
  if (!f.username && !f.password) throw new Error('Enter the user ID and / or password to send.');
  const to = recipientsFor(emp, f.to || 'both', U.isEmail(f.extra) ? f.extra : null);
  if (!to.length) throw new Error('This employee has no email address to send to.');
  const r = await mailer.sendTemplate('credentials_share', to, {
    employee_name: emp.full_name, system_name: system, system_url: U.str(f.system_url, 255) || '—', username: U.str(f.username, 190) || '—',
    password: String(f.password || '—').slice(0, 200), note: U.str(f.note, 1000),
  }, { sender: 'noreply', redact: [f.password] });
  await logShare(emp, system, U.str(f.system_url, 255), U.str(f.username, 190), to, r.ok, by);
  return { ...r, to };
}

module.exports = { configured, suggestion, createFor, resendFor, lockFor, deleteFor, shareCredentials, recipientsFor };
