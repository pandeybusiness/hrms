'use strict';
// Small in-process scheduler (no cron on shared hosting): runs every 10 minutes, each job at most once a day.
const db = require('./db');
const U = require('./util');
const settings = require('./settings');
const mailer = require('./mailer');
const svc = require('./services');
const config = require('./config');

const MISSED = { present: 'Present', half_day: 'Half day', absent: 'Absent' };

/** Email employees who clocked in yesterday but never clocked out, and send HR one summary. */
async function missedOutAlerts(force = false) {
  const s = await settings.all();
  if (s.missed_out_alert !== '1' && !force) return { skipped: 'off' };
  const today = U.ymd();
  const now = new Date();
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (!force && (hm < (s.missed_out_alert_time || '10:00') || s.missed_out_alert_last === today)) return { skipped: 'time' };
  await settings.set('missed_out_alert_last', today); // mark first so a crash or restart never double-sends
  const day = U.addDays(today, -1);
  const rows = await db.q(
    `SELECT a.employee_id, a.check_in, e.full_name, e.email, e.personal_email FROM attendance a JOIN employees e ON e.id = a.employee_id
     WHERE a.att_date = ? AND a.check_in IS NOT NULL AND a.check_out IS NULL AND a.status IN ('present','wfh') AND e.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM att_regularizations r WHERE r.employee_id = a.employee_id AND r.att_date = a.att_date AND r.status <> 'rejected')
     ORDER BY e.full_name`, [day]
  );
  if (!rows.length) return { sent: 0 };
  const base = config.appUrl || settings.runtimeBaseUrl || 'https://hrms.custin.in';
  for (const r of rows) {
    const to = r.email || r.personal_email;
    if (!to) continue;
    const rules = await svc.attRules(r.employee_id);
    await mailer.sendTemplate('missed_clock_out', [to], {
      employee_name: r.full_name, att_date: U.fdate(day), check_in: String(r.check_in).slice(0, 5),
      counts_as: MISSED[rules.missedOut] || 'Half day', link: `${base}/me/attendance?month=${day.slice(0, 7)}&date=${day}`,
    }).catch((e) => console.error('missed_clock_out', e.message));
  }
  const hr = await mailer.hrRecipients();
  if (hr.length) {
    await mailer.sendTemplate('hr_missed_clock_out', hr, {
      att_date: U.fdate(day), count: String(rows.length), list: rows.map((r) => `${r.full_name} (in ${String(r.check_in).slice(0, 5)})`).join(' · '),
      link: `${base}/attendance/calendar?month=${day.slice(0, 7)}`,
    }).catch((e) => console.error('hr_missed_clock_out', e.message));
  }
  return { sent: rows.length };
}

/** Lock official mailboxes of employees whose last working day is over (Settings → Hostinger Mail). */
async function lockExitedMailboxes() {
  if ((await settings.get('mailbox_lock_on_exit')) !== '1') return { skipped: 'off' };
  const mb = require('./mailboxes');
  if (!(await mb.configured())) return { skipped: 'not configured' };
  const rows = await db.q(
    `SELECT * FROM employees WHERE mailbox_id IS NOT NULL AND mailbox_locked_at IS NULL AND exit_date IS NOT NULL AND exit_date < ?
       AND (status = 'exited' OR EXISTS (SELECT 1 FROM separations s WHERE s.employee_id = employees.id AND s.status IN ('in_notice','completed')))`, [U.ymd()]
  );
  let n = 0;
  for (const e of rows) {
    try { await mb.lockFor(e); n++; console.log(`mailbox locked on exit: ${e.email}`); } catch (err) { console.error('lock mailbox', e.email, err.message); }
  }
  return { locked: n };
}

function start() {
  const tick = () => {
    missedOutAlerts().catch((e) => console.error('jobs', e.message));
    lockExitedMailboxes().catch((e) => console.error('jobs lock', e.message));
  };
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 10 * 60 * 1000).unref();
}

module.exports = { start, missedOutAlerts, lockExitedMailboxes };
