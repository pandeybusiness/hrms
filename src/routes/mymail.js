'use strict';
// Employee's own official mailbox inside the mobile app (Hostinger Mail API): read inbox / sent, reply, compose.
// No separate webmail login: the HRMS session decides which mailbox (the employee's official email) is shown.
const router = require('express').Router();
const multer = require('multer');
const db = require('../db');
const U = require('../util');
const settings = require('../settings');
const hg = require('../hostinger');
const { ah, csrfCheck } = require('../middleware');

const BLOCKED = /\.(exe|bat|cmd|com|scr|js|jse|vbs|vbe|ps1|msi|jar|sh|apk|dll|lnk|hta|reg)$/i;
const mailUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 10 } });
function upload(req, res, next) {
  mailUpload.any()(req, res, (err) => {
    if (err) { req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'A file is larger than 10 MB.' : err.message; req.files = []; }
    csrfCheck(req, res, next);
  });
}

const fail = (res, message, code = 200) => res.status(code).json({ ok: false, message });

/** The logged-in employee and their mailbox, or a reason why there is none. */
async function myBox(req) {
  const empId = req.session.user && req.session.user.employee_id;
  if (!empId) return { error: 'Your login is not linked to an employee profile.' };
  const emp = await db.row('SELECT id, full_name, designation, email, status, mailbox_id, mailbox_locked_at FROM employees WHERE id = ?', [empId]);
  if (!emp || !emp.email) return { error: 'You do not have an official email ID yet. Please ask HR to create one.', noMailbox: true };
  if (emp.mailbox_locked_at || emp.status === 'exited') return { error: 'Your official email has been closed.', emp };
  if (!(await settings.get('hostinger_mail_token'))) return { error: 'Email is not set up in HRMS yet. Please ask HR.', emp };
  let box = null;
  try { box = await hg.boxFor(emp.email); } catch (e) { return { error: `Could not reach the mail server: ${e.message}`, emp }; }
  if (!box) return { error: `Your mailbox ${emp.email} is not connected to HRMS yet. Please ask HR to allow it in the Mail API token.`, emp };
  return { emp, box };
}

/** "in" → INBOX, "sent" → the Sent folder of this mailbox. */
async function folderOf(box, f) {
  if (f !== 'sent') return 'INBOX';
  const st = await hg.boxStats(box);
  return st.sentPath || 'INBOX.Sent';
}

const addrs = (l) => (Array.isArray(l) ? l : l ? [l] : []).filter(Boolean).map((a) => ({ name: a.name || '', address: a.address || '' }));
const splitAddrs = (s) => [...new Set(String(s || '').split(/[,;\s]+/).map((x) => x.trim().replace(/^<|>$/g, '')).filter(Boolean))];

router.get('/app/mail', ah(async (req, res) => {
  if (!req.session.user.employee_id) return res.redirect('/app');
  const emp = await db.row('SELECT e.full_name, e.emp_code, e.designation, e.email, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [req.session.user.employee_id]);
  const svc = require('../services');
  res.render('app_mail', { title: 'Mail', emp: emp || {}, photoId: await svc.empPhotoId(req.session.user.employee_id) });
}));

/* list */
router.get('/api/me/mail', ah(async (req, res) => {
  const m = await myBox(req);
  if (!m.box) return res.json({ ok: false, message: m.error, noMailbox: !!m.noMailbox, address: m.emp && m.emp.email });
  const which = req.query.f === 'sent' ? 'sent' : 'in';
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const q = U.str(req.query.q, 200);
  try {
    const folder = await folderOf(m.box, which);
    const r = q ? await hg.search(m.box, folder, q, page, 25) : await hg.messages(m.box, folder, page, 25);
    const fs = await hg.folders(m.box);
    const inbox = fs.find((x) => String(x.path).toUpperCase() === 'INBOX');
    res.json({
      ok: true, address: m.box.address, f: which, q, unread: inbox ? Number(inbox.unreadCount) || 0 : 0,
      pagination: r.pagination,
      list: r.list.map((x) => ({
        uid: x.uid, subject: x.subject || '', date: x.date, unseen: !!x.unseen, flagged: (x.flags || []).includes('\\Flagged'),
        from: addrs(x.from)[0] || null, to: addrs(x.to), att: (x.attachments || []).some((a) => !a.inline),
      })),
    });
  } catch (e) {
    fail(res, `Could not load mail: ${e.message}`);
  }
}));

/* one message (marks it read) */
router.get('/api/me/mail/msg', ah(async (req, res) => {
  const m = await myBox(req);
  if (!m.box) return fail(res, m.error);
  const uid = U.intOrNull(req.query.uid);
  if (!uid) return fail(res, 'Mail not found');
  try {
    const folder = await folderOf(m.box, req.query.f);
    const msg = await hg.message(m.box, folder, uid);
    if (!msg) return fail(res, 'Mail not found');
    const t = await hg.messageText(m.box, folder, uid);
    if (msg.unseen) { await hg.setFlags(m.box, folder, uid, ['\\Seen'], []).catch(() => {}); }
    res.json({
      ok: true,
      msg: {
        uid, subject: msg.subject || '', date: msg.date, from: addrs(msg.from)[0] || null, to: addrs(msg.to), cc: addrs(msg.cc),
        html: t.html || '', text: t.text || '',
        attachments: (msg.attachments || []).filter((a) => !a.inline).map((a) => ({ id: a.id, filename: a.filename || 'attachment', size: a.sizeBytes || 0, type: a.contentType || '' })),
      },
    });
  } catch (e) {
    fail(res, `Could not open this mail: ${e.message}`);
  }
}));

/* attachment download / view */
router.get('/app/mail/att', ah(async (req, res) => {
  const m = await myBox(req);
  if (!m.box) return res.status(403).send(m.error);
  const uid = U.intOrNull(req.query.uid);
  const folder = await folderOf(m.box, req.query.f);
  const msg = uid && (await hg.message(m.box, folder, uid));
  const att = msg && (msg.attachments || []).find((a) => a.id === req.query.aid);
  if (!att) return res.status(404).send('Attachment not found');
  const r = await hg.attachment(m.box, folder, uid, att.id);
  const buf = Buffer.from(await r.arrayBuffer());
  const name = String(att.filename || 'attachment').replace(/["\r\n]/g, '');
  const inline = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/i.test(att.contentType || '');
  res.set('Content-Type', inline ? att.contentType : 'application/octet-stream');
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'private, no-store');
  res.send(buf);
}));

/* send: new mail, reply, reply-all, forward */
router.post('/api/me/mail/send', upload, ah(async (req, res) => {
  if (req.csrfFailed) return;
  const m = await myBox(req);
  if (!m.box) return fail(res, m.error);
  if (req.uploadError) return fail(res, req.uploadError);
  const b = req.body;
  const files = req.files || [];
  const badFile = files.find((f) => BLOCKED.test(f.originalname));
  if (badFile) return fail(res, `${badFile.originalname}: this file type cannot be sent.`);
  if (files.reduce((t, f) => t + f.size, 0) > 20 * 1024 * 1024) return fail(res, 'Attachments are larger than 20 MB in total.');
  const to = splitAddrs(b.to), cc = splitAddrs(b.cc);
  if (!to.length) return fail(res, 'Add at least one recipient.');
  const bad = [...to, ...cc].filter((x) => !U.isEmail(x));
  if (bad.length) return fail(res, `Not a valid email address: ${bad.join(', ')}`);
  if (to.length + cc.length > 30) return fail(res, 'Send to at most 30 addresses at a time.');
  const text = String(b.body || '').slice(0, 100000);
  const esc = (t) => U.esc(t).replace(/\n/g, '<br>');
  const payload = {
    displayName: m.emp.full_name,
    to, subject: U.str(b.subject, 250) || '(no subject)', text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${esc(text)}</div>`,
  };
  if (cc.length) payload.cc = cc;
  if (files.length) payload.attachments = files.map((f) => ({ filename: f.originalname.slice(0, 200), content: f.buffer.toString('base64'), contentType: f.mimetype || 'application/octet-stream' }));
  const uid = U.intOrNull(b.uid);
  try {
    if (uid && ['reply', 'replyall', 'forward'].includes(b.mode)) {
      const folder = await folderOf(m.box, b.f);
      if (b.mode === 'forward') payload.forwardOf = { uid, folder };
      else payload.inReplyTo = { uid, folder };
    }
    await hg.send(m.box, payload);
  } catch (e) {
    return fail(res, `Mail not sent: ${e.message}`);
  }
  res.json({ ok: true, message: `Mail sent to ${to.join(', ')}.` });
}));

/* move to trash */
router.post('/api/me/mail/delete', ah(async (req, res) => {
  const m = await myBox(req);
  if (!m.box) return fail(res, m.error);
  const uid = U.intOrNull(req.body.uid);
  try {
    const folder = await folderOf(m.box, req.body.f);
    const trash = (await hg.folders(m.box)).find((f) => f.specialUse === '\\Trash');
    if (!trash) return fail(res, 'No Trash folder in this mailbox.');
    await hg.move(m.box, folder, uid, trash.path);
  } catch (e) {
    return fail(res, e.message);
  }
  res.json({ ok: true, message: 'Moved to Trash.' });
}));

module.exports = router;
