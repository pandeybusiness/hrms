'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const settings = require('../settings');
const U = require('../util');
const { ah, flash, requireLogin } = require('../middleware');

function startSession(req, user, remember = false) {
  return new Promise((resolve, reject) => {
    const returnTo = req.session.returnTo;
    req.session.regenerate((err) => {
      if (err) return reject(err);
      if (remember) req.session.cookie.maxAge = 30 * 24 * 3600 * 1000; // stay signed in on phones
      req.session.user = {
        id: user.id, name: user.name, email: user.email, role: user.role, employee_id: user.employee_id, must_change_password: !!user.must_change_password,
      };
      resolve(returnTo);
    });
  });
}

router.get('/setup', ah(async (req, res) => {
  if ((await db.val('SELECT COUNT(*) FROM users')) > 0) return res.redirect('/login');
  res.render('setup', { title: 'First-time setup' });
}));

router.post('/setup', ah(async (req, res) => {
  if ((await db.val('SELECT COUNT(*) FROM users')) > 0) return res.redirect('/login');
  const name = U.str(req.body.name, 150);
  const email = U.str(req.body.email, 190).toLowerCase();
  const pass = String(req.body.password || '');
  const company = U.str(req.body.company_name, 150);
  if (!name || !U.isEmail(email) || pass.length < 8) {
    flash(req, 'error', 'Enter name, a valid email and a password of at least 8 characters.');
    return res.redirect('/setup');
  }
  if (company) await settings.set('company_name', company);
  await settings.set('hr_email', email);
  if (!(await settings.get('mail_from_email'))) await settings.set('mail_from_email', email);
  const id = await db.insert('users', { name, email, password_hash: bcrypt.hashSync(pass, 10), role: 'admin', active: 1 });
  await startSession(req, await db.row('SELECT * FROM users WHERE id = ?', [id]));
  flash(req, 'success', 'Admin account created. Next: configure Settings → Email (SMTP) so the system can send emails.');
  res.redirect('/settings');
}));

router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/');
  res.render('login', { title: 'Sign in' });
});

router.post('/login', ah(async (req, res) => {
  const email = U.str(req.body.email, 190).toLowerCase();
  const pass = String(req.body.password || '');
  const att = req.session.loginAttempts || { n: 0, t: Date.now() };
  if (Date.now() - att.t > 15 * 60 * 1000) { att.n = 0; att.t = Date.now(); }
  if (att.n >= 8) {
    flash(req, 'error', 'Too many attempts. Please wait 15 minutes and try again.');
    return res.redirect('/login');
  }
  const user = await db.row('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !user.active || !bcrypt.compareSync(pass, user.password_hash)) {
    att.n++;
    req.session.loginAttempts = att;
    flash(req, 'error', 'Invalid email or password.');
    return res.redirect('/login');
  }
  await db.update('users', { last_login: U.nowSql() }, user.id);
  const returnTo = await startSession(req, user, !!req.body.remember);
  res.redirect(returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') && !/\.[a-z0-9]{2,5}($|\?)/i.test(returnTo) ? returnTo : '/');
}));

router.all('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

/* ---------- Forgot password (link by email from the no-reply sender) ---------- */
const crypto = require('crypto');
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const forgotHits = new Map(); // ip -> [timestamps]
function tooMany(ip) {
  const now = Date.now();
  const l = (forgotHits.get(ip) || []).filter((t) => t > now - 60 * 60e3);
  l.push(now);
  forgotHits.set(ip, l);
  return l.length > 8;
}

router.get('/forgot', (req, res) => {
  if (req.session.user) return res.redirect('/profile');
  res.render('forgot', { title: 'Forgot password', mode: 'forgot' });
});

router.post('/forgot', ah(async (req, res) => {
  const email = U.str(req.body.email, 190).toLowerCase();
  if (tooMany(req.ip)) { flash(req, 'error', 'Too many requests. Please try again after some time.'); return res.redirect('/forgot'); }
  const user = U.isEmail(email) ? await db.row('SELECT * FROM users WHERE email = ? AND active = 1', [email]) : null;
  // same answer whether or not the account exists; at most one email per account every 2 minutes
  if (user && !(await db.val('SELECT COUNT(*) FROM password_resets WHERE user_id = ? AND created_at > NOW() - INTERVAL 2 MINUTE', [user.id]))) {
    const token = crypto.randomBytes(32).toString('base64url');
    await db.q('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [user.id]);
    await db.q('INSERT INTO password_resets (user_id, token_hash, expires_at, ip) VALUES (?, ?, NOW() + INTERVAL 30 MINUTE, ?)', [user.id, sha(token), String(req.ip || '').slice(0, 45)]);
    const emp = user.employee_id ? await db.row('SELECT personal_email FROM employees WHERE id = ?', [user.employee_id]) : null;
    const to = [...new Set([user.email, emp && emp.personal_email].filter(U.isEmail))];
    const link = `${require('../services').baseUrl(req)}/reset/${token}`;
    require('../mailer').sendTemplate('password_reset', to, { employee_name: user.name, login_email: user.email, reset_link: link }, { sender: 'noreply', redact: [token] })
      .catch((e) => console.error('password_reset mail', e.message));
  }
  res.render('forgot', { title: 'Check your email', mode: 'sent' });
}));

async function resetRow(token) {
  if (!/^[A-Za-z0-9_-]{30,60}$/.test(String(token || ''))) return null;
  return db.row(
    `SELECT r.*, u.email, u.name FROM password_resets r JOIN users u ON u.id = r.user_id
     WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > NOW() AND u.active = 1`, [sha(token)]
  );
}

router.get('/reset/:token', ah(async (req, res) => {
  const r = await resetRow(req.params.token);
  res.set('Referrer-Policy', 'no-referrer');
  res.render('forgot', { title: 'Set a new password', mode: r ? 'reset' : 'invalid', token: req.params.token, email: r && r.email });
}));

router.post('/reset/:token', ah(async (req, res) => {
  const r = await resetRow(req.params.token);
  if (!r) return res.render('forgot', { title: 'Set a new password', mode: 'invalid' });
  const { password, confirm } = req.body;
  if (String(password || '').length < 8) { flash(req, 'error', 'New password must be at least 8 characters.'); return res.redirect(`/reset/${req.params.token}`); }
  if (password !== confirm) { flash(req, 'error', 'Passwords do not match.'); return res.redirect(`/reset/${req.params.token}`); }
  await db.update('users', { password_hash: bcrypt.hashSync(password, 10), must_change_password: 0 }, r.user_id);
  await db.q('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [r.user_id]);
  flash(req, 'success', 'Password changed. Sign in with your new password.');
  res.redirect('/login');
}));

router.get('/profile', requireLogin, ah(async (req, res) => {
  const emp = req.session.user.employee_id
    ? await db.row('SELECT e.*, d.name dept FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?', [req.session.user.employee_id])
    : null;
  res.render('profile', { title: 'My Profile', emp });
}));

router.post('/profile/password', requireLogin, ah(async (req, res) => {
  const user = await db.row('SELECT * FROM users WHERE id = ?', [req.session.user.id]);
  const { current, password, confirm } = req.body;
  if (!user.must_change_password && !bcrypt.compareSync(String(current || ''), user.password_hash)) {
    flash(req, 'error', 'Current password is incorrect.');
  } else if (String(password || '').length < 8) {
    flash(req, 'error', 'New password must be at least 8 characters.');
  } else if (password !== confirm) {
    flash(req, 'error', 'Passwords do not match.');
  } else {
    await db.update('users', { password_hash: bcrypt.hashSync(password, 10), must_change_password: 0 }, user.id);
    req.session.user.must_change_password = false;
    flash(req, 'success', 'Password updated.');
    return res.redirect(req.body.back === '/app/profile' ? '/app/profile' : '/');
  }
  res.redirect(req.body.back === '/app/profile' ? '/app/profile' : '/profile');
}));

module.exports = router;
