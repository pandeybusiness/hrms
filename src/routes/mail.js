'use strict';
// HR mailbox inside HRMS (Hostinger Mail API): read the HR inbox, reply / forward / compose with attachments.
const router = require('express').Router();
const multer = require('multer');
const db = require('../db');
const U = require('../util');
const settings = require('../settings');
const hg = require('../hostinger');
const { ah, flash, csrfCheck } = require('../middleware');

const FOLDER_ORDER = ['\\Inbox', '\\Sent', '\\Drafts', '\\Junk', '\\Trash', '\\Archive'];
const FOLDER_ICON = { '\\Sent': 'sent', '\\Drafts': 'draft', '\\Junk': 'spam', '\\Trash': 'trash', '\\Archive': 'archive' };
const folderKind = (f) => (String(f.path).toUpperCase() === 'INBOX' ? '\\Inbox' : f.specialUse || '');
const folderLabel = (f) => (String(f.path).toUpperCase() === 'INBOX' ? 'Inbox' : f.name || f.path);

function sortFolders(list) {
  return list.slice().sort((a, b) => {
    const ia = FOLDER_ORDER.indexOf(folderKind(a)), ib = FOLDER_ORDER.indexOf(folderKind(b));
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || String(a.path).localeCompare(String(b.path));
  });
}

const cleanFolder = (f) => String(f || 'INBOX').slice(0, 100);
const addrs = (l) => (Array.isArray(l) ? l : l ? [l] : []).filter(Boolean);
const fmtAddr = (a) => (a ? (a.name ? `${a.name} <${a.address}>` : a.address) : '');

/** Not configured / API errors render a helpful page instead of a crash. */
function setupPage(res, error) {
  return res.render('mail/index', { title: 'HR Mail', setup: true, error, folders: [], list: [], pagination: null, msg: null, folder: 'INBOX', q: '', box: null, kindOf: folderKind, labelOf: folderLabel, FOLDER_ICON, fmtAddr });
}

router.get('/mail', ah(async (req, res) => {
  if (!(await settings.get('hostinger_mail_token'))) return setupPage(res, null);
  let box;
  try { box = await hg.hrBox(); } catch (e) { return setupPage(res, e.message); }
  const folder = cleanFolder(req.query.folder);
  const q = U.str(req.query.q, 200);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  let folders = [], list = [], pagination = null, msg = null, error = null;
  try {
    folders = sortFolders(await hg.folders(box));
    ({ list, pagination } = q ? await hg.search(box, folder, q, page, 30) : await hg.messages(box, folder, page, 30));
    const uid = U.intOrNull(req.query.uid);
    if (uid) {
      msg = await hg.message(box, folder, uid);
      if (msg) {
        const body = await hg.messageText(box, folder, uid);
        msg.html = body.html || '';
        msg.text = body.text || '';
        if (msg.unseen || !(msg.flags || []).includes('\\Seen')) {
          await hg.setFlags(box, folder, uid, ['\\Seen']).catch(() => {});
          hg.touchUnread();
          const row = list.find((m) => m.uid === uid);
          if (row) row.unseen = false;
        }
        // is the sender one of our employees / candidates?
        const from = msg.from && String(msg.from.address || '').toLowerCase();
        if (from) {
          msg.emp = await db.row('SELECT id, full_name, emp_code FROM employees WHERE LOWER(email) = ? OR LOWER(personal_email) = ? LIMIT 1', [from, from]);
          if (!msg.emp) msg.cand = await db.row('SELECT id, name FROM candidates WHERE LOWER(email) = ? ORDER BY id DESC LIMIT 1', [from]).catch(() => null);
        }
      }
    }
  } catch (e) {
    error = e.message;
  }
  res.render('mail/index', { title: 'HR Mail', setup: false, error, box, folders, list, pagination, msg, folder, q, kindOf: folderKind, labelOf: folderLabel, FOLDER_ICON, fmtAddr });
}));

/* Attachment download (streamed from Hostinger, never stored). */
/** HR mailbox, or (admins only) another mailbox the token can reach – used by the employee profile Mail tab. */
async function boxOf(req) {
  if (req.query.box && req.session.user.role === 'admin') {
    const m = await hg.me();
    const b = ((m && m.mailboxes) || []).find((x) => x.resourceId === req.query.box);
    if (b) return b;
  }
  return hg.hrBox();
}

router.get('/mail/att/:uid/:aid', ah(async (req, res) => {
  const box = await boxOf(req);
  const folder = cleanFolder(req.query.folder);
  const msg = await hg.message(box, folder, req.params.uid);
  const att = msg && (msg.attachments || []).find((a) => a.id === req.params.aid);
  if (!att) return res.status(404).send('Attachment not found');
  const r = await hg.attachment(box, folder, req.params.uid, req.params.aid);
  const buf = Buffer.from(await r.arrayBuffer());
  const name = String(att.filename || 'attachment').replace(/["\r\n]/g, '');
  const inline = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/i.test(att.contentType || '') && req.query.view === '1';
  res.set('Content-Type', inline ? att.contentType : 'application/octet-stream');
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(buf);
}));

/* Compose / reply / reply-all / forward */
router.get('/mail/compose', ah(async (req, res) => {
  const box = await hg.hrBox().catch(() => null);
  if (!box) return res.redirect('/mail');
  const mode = ['reply', 'replyall', 'forward'].includes(req.query.mode) ? req.query.mode : 'new';
  const folder = cleanFolder(req.query.folder);
  const s = await settings.all();
  const sig = `\n\nRegards,\n${s.hr_name || 'HR Team'}\n${s.company_name || ''}`;
  const c = { mode, folder, uid: null, to: U.str(req.query.to, 500), cc: '', subject: U.str(req.query.subject, 250), body: sig, quote: '', attachments: [] };
  if (mode !== 'new') {
    const uid = U.intOrNull(req.query.uid);
    const m = uid && (await hg.message(box, folder, uid));
    if (m) {
      const t = await hg.messageText(box, folder, uid);
      const text = t.text || String(t.html || '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      c.uid = uid;
      const subj = String(m.subject || '');
      const me = String(box.address).toLowerCase();
      if (mode === 'forward') {
        c.subject = /^fwd?:/i.test(subj) ? subj : `Fwd: ${subj}`;
        c.attachments = (m.attachments || []).filter((a) => !a.inline);
        c.quote = `---------- Forwarded message ----------\nFrom: ${fmtAddr(m.from)}\nDate: ${U.fdatetime(m.date)}\nSubject: ${subj}\nTo: ${addrs(m.to).map(fmtAddr).join(', ')}\n\n${text.trim()}`;
      } else {
        c.subject = /^re:/i.test(subj) ? subj : `Re: ${subj}`;
        c.to = m.from ? m.from.address : '';
        if (mode === 'replyall') {
          const others = [...addrs(m.to), ...addrs(m.cc)].map((a) => a.address).filter((a) => a && a.toLowerCase() !== me && a.toLowerCase() !== String(c.to).toLowerCase());
          c.cc = [...new Set(others)].join(', ');
        }
        c.quote = `On ${U.fdatetime(m.date)}, ${fmtAddr(m.from)} wrote:\n${text.trim().split('\n').map((l) => '> ' + l).join('\n')}`;
      }
    }
  }
  const people = await db.q("SELECT full_name, email, personal_email FROM employees WHERE status IN ('active','onboarding') AND (email IS NOT NULL OR personal_email IS NOT NULL) ORDER BY full_name");
  res.render('mail/compose', { title: mode === 'new' ? 'New mail' : mode === 'forward' ? 'Forward' : 'Reply', c, box, people });
}));

/* Attachments for outgoing mail: common office files only, 10 MB each, 20 MB total. */
const BLOCKED = /\.(exe|bat|cmd|com|scr|js|jse|vbs|vbe|ps1|msi|jar|sh|apk|dll|lnk|hta|reg)$/i;
const mailUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 10 }, fileFilter: (req, f, cb) => cb(BLOCKED.test(f.originalname) ? new Error(`${f.originalname}: this file type cannot be sent`) : null, !BLOCKED.test(f.originalname)) });
function upload(req, res, next) {
  mailUpload.array('files', 10)(req, res, (err) => {
    if (err) { req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'An attachment is larger than 10 MB.' : err.message; req.files = []; }
    csrfCheck(req, res, next);
  });
}

const splitAddrs = (v) => String(v || '').split(/[,;\s]+/).map((x) => x.trim().replace(/^.*<([^>]+)>$/, '$1')).filter(Boolean);

router.post('/mail/send', upload, ah(async (req, res) => {
  const b = req.body;
  const back = () => res.redirect(`/mail/compose?${new URLSearchParams({ mode: b.mode || 'new', uid: b.uid || '', folder: b.folder || 'INBOX', to: b.to || '', subject: b.subject || '' })}`);
  if (req.uploadError) { flash(req, 'error', req.uploadError); return back(); }
  const to = splitAddrs(b.to), cc = splitAddrs(b.cc), bcc = splitAddrs(b.bcc);
  const bad = [...to, ...cc, ...bcc].filter((x) => !U.isEmail(x));
  if (!to.length) { flash(req, 'error', 'Add at least one recipient.'); return back(); }
  if (bad.length) { flash(req, 'error', `Not a valid email address: ${bad.join(', ')}`); return back(); }
  if ([...to, ...cc, ...bcc].length > 50) { flash(req, 'error', 'Send to at most 50 addresses at a time.'); return back(); }
  const total = (req.files || []).reduce((t, f) => t + f.size, 0);
  if (total > 20 * 1024 * 1024) { flash(req, 'error', 'Attachments are larger than 20 MB in total.'); return back(); }
  const box = await hg.hrBox();
  const text = String(b.body || '').slice(0, 100000);
  const quote = String(b.quote || '').slice(0, 200000);
  const esc = (t) => U.esc(t).replace(/\n/g, '<br>');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${esc(text)}</div>` +
    (quote ? `<br><div style="border-left:3px solid #d0d7e2;padding-left:10px;color:#555;font-size:13px">${esc(quote)}</div>` : '');
  const payload = {
    to, subject: U.str(b.subject, 250) || '(no subject)', text: quote ? `${text}\n\n${quote}` : text, html,
    attachments: (req.files || []).map((f) => ({ filename: f.originalname.slice(0, 200), content: f.buffer.toString('base64'), contentType: f.mimetype || 'application/octet-stream' })),
  };
  if (cc.length) payload.cc = cc;
  if (bcc.length) payload.bcc = bcc;
  const uid = U.intOrNull(b.uid);
  if (uid && ['reply', 'replyall'].includes(b.mode)) payload.inReplyTo = { uid, folder: cleanFolder(b.folder) };
  if (uid && b.mode === 'forward') payload.forwardOf = { uid, folder: cleanFolder(b.folder) };
  // forwarding keeps the original attachments the user left ticked
  if (uid && b.mode === 'forward' && b.keep) {
    const keep = [].concat(b.keep);
    const m = await hg.message(box, cleanFolder(b.folder), uid);
    for (const a of (m && m.attachments) || []) {
      if (!keep.includes(a.id)) continue;
      const r = await hg.attachment(box, cleanFolder(b.folder), uid, a.id);
      payload.attachments.push({ filename: a.filename || 'attachment', content: Buffer.from(await r.arrayBuffer()).toString('base64'), contentType: a.contentType || 'application/octet-stream' });
    }
  }
  if (!payload.attachments.length) delete payload.attachments;
  try {
    await hg.send(box, payload);
  } catch (e) {
    flash(req, 'error', `Mail not sent: ${e.message}`);
    return back();
  }
  flash(req, 'success', `Mail sent to ${to.join(', ')}.`);
  res.redirect(uid ? `/mail?folder=${encodeURIComponent(cleanFolder(b.folder))}&uid=${uid}` : '/mail');
}));

/* Mark unread / move to trash / delete forever */
router.post('/mail/:uid/action', ah(async (req, res) => {
  const box = await hg.hrBox();
  const folder = cleanFolder(req.body.folder);
  const uid = U.intOrNull(req.params.uid);
  try {
    if (req.body.action === 'unread') {
      await hg.setFlags(box, folder, uid, [],['\\Seen']);
      hg.touchUnread();
      return res.redirect(`/mail?folder=${encodeURIComponent(folder)}`);
    }
    if (req.body.action === 'flag') {
      await hg.setFlags(box, folder, uid, req.body.on === '1' ? ['\\Flagged'] : [], req.body.on === '1' ? [] : ['\\Flagged']);
      return res.redirect(`/mail?folder=${encodeURIComponent(folder)}&uid=${uid}`);
    }
    if (req.body.action === 'delete') {
      const trash = (await hg.folders(box)).find((f) => f.specialUse === '\\Trash');
      if (trash && trash.path !== folder) { await hg.move(box, folder, uid, trash.path); flash(req, 'success', 'Moved to Trash.'); }
      else { await hg.remove(box, folder, uid); flash(req, 'success', 'Deleted permanently.'); }
      hg.touchUnread();
    }
    if (req.body.action === 'move' && req.body.to) {
      await hg.move(box, folder, uid, cleanFolder(req.body.to));
      flash(req, 'success', `Moved to ${cleanFolder(req.body.to)}.`);
      hg.touchUnread();
    }
  } catch (e) {
    flash(req, 'error', e.message);
  }
  res.redirect(`/mail?folder=${encodeURIComponent(folder)}`);
}));

module.exports = router;
