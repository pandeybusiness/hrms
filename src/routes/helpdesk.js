'use strict';
// Helpdesk: employees raise a ticket (HR / payroll / IT / attendance…), HR replies in a thread and resolves it.
const db = require('../db');
const U = require('../util');
const { ah, flash, STAFF } = require('../middleware');
const mailer = require('../mailer');

const CATS = ['HR', 'Payroll / salary', 'Attendance / leave', 'IT / laptop / email', 'Documents / letters', 'Other'];
const STATUS = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };

async function thread(id) {
  const t = await db.row(
    `SELECT t.*, e.full_name, e.emp_code, e.designation, e.email, e.personal_email, d.name dept FROM tickets t JOIN employees e ON e.id = t.employee_id
     LEFT JOIN departments d ON d.id = e.department_id WHERE t.id = ?`, [id]
  );
  if (t) t.msgs = await db.q('SELECT * FROM ticket_msgs WHERE ticket_id = ? ORDER BY id', [t.id]);
  return t;
}

/* ---------- employee ---------- */
const me = require('express').Router();

me.get('/me/helpdesk', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const tickets = await db.q(
    `SELECT t.*, (SELECT COUNT(*) FROM ticket_msgs m WHERE m.ticket_id = t.id) n,
       (SELECT m.is_staff FROM ticket_msgs m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) last_staff
     FROM tickets t WHERE t.employee_id = ? ORDER BY t.status IN ('resolved','closed'), t.updated_at DESC`, [empId]
  );
  const open = U.intOrNull(req.query.t);
  const t = open ? await thread(open) : null;
  res.render('helpdesk/list', { title: 'Helpdesk', tickets, t: t && t.employee_id === empId ? t : null, CATS, STATUS, staffView: false, isNew: req.query.new === '1', status: 'all', q: '' });
}));

me.post('/me/helpdesk', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const subject = U.str(req.body.subject, 200), body = U.str(req.body.body, 5000);
  if (!subject || !body) { flash(req, 'error', 'Write a subject and describe the issue.'); return res.redirect('/me/helpdesk?new=1'); }
  const id = await db.insert('tickets', { employee_id: empId, category: CATS.includes(req.body.category) ? req.body.category : 'Other', subject, priority: req.body.priority === 'high' ? 'high' : 'normal' });
  await db.insert('ticket_msgs', { ticket_id: id, user_id: req.session.user.id, user_name: req.session.user.name, is_staff: 0, body });
  const hr = await mailer.hrRecipients();
  if (hr.length) mailer.queueTemplate('helpdesk_ticket', hr, { employee_name: req.session.user.name, subject, category: req.body.category || 'Other', reason: body.slice(0, 500), link: `${require('../services').baseUrl(req)}/helpdesk/${id}` });
  flash(req, 'success', `Ticket #${id} raised. HR will reply here.`);
  res.redirect(`/me/helpdesk?t=${id}`);
}));

me.post('/me/helpdesk/:id/reply', ah(async (req, res) => {
  const t = await db.row('SELECT * FROM tickets WHERE id = ? AND employee_id = ?', [req.params.id, req.session.user.employee_id]);
  const body = U.str(req.body.body, 5000);
  if (t && body) {
    await db.insert('ticket_msgs', { ticket_id: t.id, user_id: req.session.user.id, user_name: req.session.user.name, is_staff: 0, body });
    // a reply from the employee re-opens a resolved ticket
    await db.update('tickets', { status: ['resolved', 'closed'].includes(t.status) ? 'open' : t.status, updated_at: U.nowSql(), resolved_at: null }, t.id);
  }
  res.redirect(`/me/helpdesk?t=${req.params.id}`);
}));

/* ---------- HR ---------- */
const staff = require('express').Router();

staff.get('/helpdesk', ah(async (req, res) => {
  const status = ['open', 'in_progress', 'resolved', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const q = U.str(req.query.q, 80);
  const where = [], p = [];
  if (status === 'active') where.push("t.status IN ('open','in_progress')");
  else if (status !== 'all') { where.push('t.status = ?'); p.push(status); }
  if (q) { where.push('(t.subject LIKE ? OR e.full_name LIKE ? OR e.emp_code LIKE ?)'); p.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const tickets = await db.q(
    `SELECT t.*, e.full_name, e.emp_code, (SELECT COUNT(*) FROM ticket_msgs m WHERE m.ticket_id = t.id) n,
       (SELECT m.is_staff FROM ticket_msgs m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) last_staff
     FROM tickets t JOIN employees e ON e.id = t.employee_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY t.status IN ('resolved','closed'), t.priority = 'high' DESC, t.updated_at DESC LIMIT 300`, p
  );
  res.render('helpdesk/list', { title: 'Helpdesk', tickets, t: null, CATS, STATUS, staffView: true, isNew: false, status, q });
}));

staff.get('/helpdesk/:id', ah(async (req, res) => {
  const t = await thread(req.params.id);
  if (!t) return res.redirect('/helpdesk');
  const tickets = await db.q(
    `SELECT t.*, e.full_name, e.emp_code, (SELECT COUNT(*) FROM ticket_msgs m WHERE m.ticket_id = t.id) n,
       (SELECT m.is_staff FROM ticket_msgs m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) last_staff
     FROM tickets t JOIN employees e ON e.id = t.employee_id WHERE t.status IN ('open','in_progress') OR t.id = ? ORDER BY t.updated_at DESC LIMIT 100`, [t.id]
  );
  res.render('helpdesk/list', { title: 'Helpdesk', tickets, t, CATS, STATUS, staffView: true, isNew: false, status: 'active', q: '' });
}));

staff.post('/helpdesk/:id/reply', ah(async (req, res) => {
  const t = await thread(req.params.id);
  if (!t) return res.redirect('/helpdesk');
  const body = U.str(req.body.body, 5000);
  const st = STATUS[req.body.status] ? req.body.status : t.status === 'open' && body ? 'in_progress' : t.status;
  if (body) await db.insert('ticket_msgs', { ticket_id: t.id, user_id: req.session.user.id, user_name: req.session.user.name, is_staff: 1, body });
  await db.update('tickets', { status: st, updated_at: U.nowSql(), resolved_at: ['resolved', 'closed'].includes(st) ? (t.resolved_at || U.nowSql()) : null }, t.id);
  const to = t.email || t.personal_email;
  if (body && U.isEmail(to)) {
    mailer.queueTemplate('helpdesk_reply', [to], { employee_name: t.full_name, subject: t.subject, status: STATUS[st], note: body.slice(0, 1000), link: `${require('../services').baseUrl(req)}/me/helpdesk?t=${t.id}` });
  }
  flash(req, 'success', body ? 'Reply sent.' : `Ticket marked ${STATUS[st].toLowerCase()}.`);
  res.redirect(`/helpdesk/${t.id}`);
}));

async function openCount() {
  return Number(await db.val("SELECT COUNT(*) FROM tickets WHERE status = 'open'"));
}

module.exports = { me, staff, openCount, STAFF };
