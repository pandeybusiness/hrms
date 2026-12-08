'use strict';
const crypto = require('crypto');
const multer = require('multer');
const db = require('./db');
const settings = require('./settings');
const config = require('./config');
const U = require('./util');

const STAFF = ['admin', 'hr'];

/** Wrap async route handlers so errors reach the error handler. */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function flash(req, type, msg) {
  req.session.flash = req.session.flash || [];
  req.session.flash.push({ type, msg });
}

function ensureCsrf(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  return req.session.csrf;
}

function csrfCheck(req, res, next) {
  if (req.method !== 'POST') return next();
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token');
  const ok = sent && req.session.csrf && sent.length === req.session.csrf.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf));
  if (!ok) {
    req.csrfFailed = true;
    flash(req, 'error', 'Your session expired. Please try again.');
    return res.redirect(req.get('referer') || '/');
  }
  next();
}

/** Global CSRF check for urlencoded POSTs; multipart routes call csrfCheck after multer. */
function csrfGlobal(req, res, next) {
  if (req.method === 'POST' && !req.is('multipart/form-data')) return csrfCheck(req, res, next);
  next();
}

const locals = ah(async (req, res, next) => {
  const s = await settings.all();
  res.locals.s = s;
  res.locals.u = U;
  res.locals.user = req.session.user || null;
  res.locals.isStaff = !!(req.session.user && STAFF.includes(req.session.user.role));
  res.locals.path = req.path;
  res.locals.baseUrl = config.appUrl || `${String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0]}://${req.get('host')}`;
  if (!config.appUrl) settings.runtimeBaseUrl = res.locals.baseUrl; // used for absolute links in emails
  res.locals.query = req.query;
  res.locals.csrf = ensureCsrf(req);
  res.locals.csrfField = `<input type="hidden" name="_csrf" value="${res.locals.csrf}">`;
  res.locals.flash = req.session.flash || [];
  req.session.flash = [];
  res.locals.title = '';
  if (res.locals.isStaff && req.session.user.role === 'hr') {
    res.locals.allowedModules = require('./modules').parse(await db.val('SELECT modules FROM users WHERE id = ?', [req.session.user.id]));
  }
  if (res.locals.isStaff) {
    res.locals.navCounts = {
      leaves: await db.val("SELECT COUNT(*) FROM leave_requests WHERE status = 'pending'"),
      regs: await db.val("SELECT COUNT(*) FROM att_regularizations WHERE status = 'pending'"),
      onboarding: await db.val("SELECT COUNT(*) FROM employees WHERE status = 'onboarding' AND onboarding_status = 'submitted'"),
      applied: await db.val("SELECT COUNT(*) FROM candidates WHERE status = 'applied'"),
      tickets: await db.val("SELECT COUNT(*) FROM tickets WHERE status = 'open'"),
      mail: require('./hostinger').unreadCount(),
    };
  }
  // reporting managers: team size + leave requests waiting for them
  const eid = req.session.user && req.session.user.employee_id;
  if (eid && req.method === 'GET') {
    const t = await db.row(
      `SELECT (SELECT COUNT(*) FROM employees e JOIN employees me ON me.id = ? WHERE e.reporting_to = me.full_name AND e.id <> me.id AND e.status = 'active') team,
              (SELECT COUNT(*) FROM leave_requests WHERE manager_emp_id = ? AND status = 'pending_manager')
            + (SELECT COUNT(*) FROM att_regularizations WHERE manager_emp_id = ? AND status = 'pending_manager') waiting,
              (SELECT COUNT(*) FROM policies p WHERE p.active = 1 AND p.ack_required = 1 AND NOT EXISTS (SELECT 1 FROM policy_acks a WHERE a.policy_id = p.id AND a.employee_id = ?)) pol`, [eid, eid, eid, eid]
    );
    res.locals.myTeam = { size: Number(t.team), waiting: Number(t.waiting) };
    res.locals.polPending = Number(t.pol) || 0;
  }
  next();
});

/** HR users limited to some modules (Users & Roles) get a 403 on the others. Admin is never limited. */
function moduleAccess(req, res, next) {
  const allowed = res.locals.allowedModules;
  if (!allowed) return next();
  const mod = require('./modules').moduleOf(req.path);
  if (mod && !allowed.includes(mod)) {
    return res.status(403).render('error', { title: 'No access', message: 'Your login does not have access to this module. Ask an admin to allow it in Admin → Users & Roles.' });
  }
  next();
}

function requireLogin(req, res, next) {
  if (!req.session.user) {
    // Remember only real page visits (not favicon/assets/API calls) so login lands on a proper page
    const isPage = req.method === 'GET' && !/\.[a-z0-9]{2,5}$/i.test(req.path) && !req.path.startsWith('/api/') && !/json/.test(req.get('accept') || '');
    if (isPage) req.session.returnTo = req.originalUrl;
    if (req.path.startsWith('/api/')) return res.status(401).json({ ok: false, message: 'Please log in again.' });
    return res.redirect('/login');
  }
  if (req.session.user.must_change_password && !['/profile', '/profile/password', '/logout'].includes(req.path)) {
    // the /profile page opens a "Set a new password" popup that cannot be skipped
    if (req.path.startsWith('/api/')) return res.status(403).json({ ok: false, message: 'Please set a new password first.', redirect: '/profile' });
    return res.redirect('/profile');
  }
  next();
}

const requireRole = (...roles) => (req, res, next) => {
  if (!req.session.user) return res.redirect('/login');
  if (!roles.includes(req.session.user.role)) return res.status(403).render('error', { title: 'Access denied', message: 'You do not have permission to view this page.' });
  next();
};
const staffOnly = requireRole(...STAFF);
const adminOnly = requireRole('admin');

function requireEmployee(req, res, next) {
  if (!req.session.user || !req.session.user.employee_id) {
    return res.status(403).render('error', { title: 'Not linked', message: 'Your login is not linked to an employee profile.' });
  }
  next();
}

/* ---------- uploads (stored in MySQL so they survive redeploys) ---------- */
const ALLOWED = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const multerInstance = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 15 },
  fileFilter: (req, file, cb) => {
    const ext = String(file.originalname.split('.').pop() || '').toLowerCase();
    if (!ALLOWED[ext]) return cb(new Error(`File type .${ext} is not allowed (PDF, DOC, DOCX, JPG, PNG only)`));
    cb(null, true);
  },
});

/** multer.any() + error capture + CSRF check. Files end up in req.files (array). */
function upload(req, res, next) {
  multerInstance.any()(req, res, (err) => {
    if (err) {
      req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `File too large (max ${config.maxUploadMb} MB)` : err.message;
      req.files = [];
    }
    csrfCheck(req, res, next);
  });
}

function fileOf(req, field) {
  return (req.files || []).find((f) => f.fieldname === field) || null;
}

async function saveFile(file, ownerType, ownerId, docType, by = 'hr') {
  const ext = String(file.originalname.split('.').pop() || '').toLowerCase();
  return db.insert('files', {
    owner_type: ownerType, owner_id: ownerId, doc_type: docType, original_name: file.originalname.slice(0, 250),
    mime: ALLOWED[ext] || 'application/octet-stream', size: file.size, data: file.buffer, uploaded_by: by,
  });
}

module.exports = { ah, flash, csrfCheck, csrfGlobal, locals, requireLogin, requireRole, staffOnly, adminOnly, moduleAccess, requireEmployee, upload, fileOf, saveFile, STAFF };
