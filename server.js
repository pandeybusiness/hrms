'use strict';
const config = require('./src/config');
const path = require('path');
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const db = require('./src/db');
const { migrate } = require('./src/schema');
const settings = require('./src/settings');
const mw = require('./src/middleware');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));
app.locals.assetV = require('crypto').createHash('md5').update(require('fs').readFileSync(path.join(__dirname, 'public', 'style.css'))).digest('hex').slice(0, 8);
const md5f = (f) => require('crypto').createHash('md5').update(require('fs').readFileSync(path.join(__dirname, 'public', f))).digest('hex').slice(0, 8);
app.locals.appCssV = md5f('app.css');
app.locals.punchV = md5f('punch.js');
app.locals.chart = require('./src/charts');
app.locals.leavesV = md5f('app-leaves.js');
app.locals.mailV = md5f('app-mail.js');
app.locals.jsV = require('crypto').createHash('md5').update(require('fs').readFileSync(path.join(__dirname, 'public', 'app.js'))).digest('hex').slice(0, 8);
// build version: a hash of the code, so open apps/pages can tell when a new version is deployed
app.locals.appVer = (() => {
  const fs = require('fs'), h = require('crypto').createHash('md5');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(js|ejs|css|json)$/.test(e.name)) h.update(e.name).update(fs.readFileSync(p));
  });
  ['src', 'views', 'public'].forEach((d) => { try { walk(path.join(__dirname, d)); } catch (e) { /* ignore */ } });
  return h.digest('hex').slice(0, 10);
})();
app.get('/version', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ v: app.locals.appVer }); });
app.get('/healthz', (req, res) => res.json({ ok: true, db: dbReady, error: dbError }));

/* ---------- Database readiness (keeps the app up and shows a clear error if MySQL is unreachable) ---------- */
let dbReady = false;
let dbError = null;
/** If ADMIN_EMAIL + ADMIN_PASSWORD are set, make sure that admin exists (never overwrites an existing password). */
async function ensureEnvAdmin() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pass = String(process.env.ADMIN_PASSWORD || '');
  if (!email || pass.length < 8) return;
  const existing = await db.row('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return;
  const bcrypt = require('bcryptjs');
  await db.insert('users', { name: process.env.ADMIN_NAME || 'Admin', email, password_hash: bcrypt.hashSync(pass, 10), role: 'admin', active: 1 });
  if (!(await settings.get('hr_email'))) await settings.set('hr_email', email);
  console.log(`Admin user ${email} created from environment`);
}

async function initDb() {
  try {
    await migrate();
    await settings.load();
    await ensureEnvAdmin();
    dbReady = true;
    dbError = null;
    console.log('Database ready');
  } catch (e) {
    dbError = e.message;
    console.error('Database init failed:', e.message);
  }
}
app.use(async (req, res, next) => {
  if (!dbReady) await initDb();
  if (!dbReady) {
    return res.status(503).send(`<div style="font-family:sans-serif;max-width:640px;margin:60px auto"><h2>Database connection failed</h2>
<p>Check DB_HOST, DB_NAME, DB_USER and DB_PASSWORD in the environment variables of the Node.js app.</p>
<pre style="background:#f3f4f6;padding:12px;white-space:pre-wrap">${String(dbError).replace(/</g, '&lt;')}</pre></div>`);
  }
  next();
});

// Public website API (own CORS + API key auth; no session / CSRF)
app.use('/api/v1', require('./src/routes/api'));

app.use(
  session({
    name: 'hrms.sid',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    // Uses the app's own pool; the sessions table is created by migrate(), so the store
    // never gets stuck if MySQL was unreachable when the app started.
    store: new MySQLStore({ createDatabaseTable: false, clearExpired: true, expiration: 30 * 24 * 3600 * 1000, endConnectionOnClose: false }, db.pool),
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.env === 'production' ? 'auto' : false, maxAge: 8 * 3600 * 1000 },
  })
);
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use((req, res, next) => {
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  next();
});
app.use(mw.locals);
app.use(require('./src/audit').middleware);
app.use(mw.csrfGlobal);

/* ---------- First run: create the admin account ---------- */
app.use(
  mw.ah(async (req, res, next) => {
    if (req.path === '/setup' || req.path.startsWith('/careers')) return next();
    const users = await db.val('SELECT COUNT(*) FROM users');
    if (users === 0) return res.redirect('/setup');
    next();
  })
);

app.use(require('./src/routes/auth'));
app.use(require('./src/routes/public'));
app.use(mw.requireLogin);
// the Android app (WebView) opens the mobile screens, not the desktop dashboard
app.get('/', (req, res, next) => (/IndiHRApp/.test(req.get('user-agent') || '') && req.session.user.employee_id && !req.session.user.must_change_password ? res.redirect('/app') : next()));
app.use(require('./src/routes/dashboard'));
app.use(require('./src/routes/me'));
app.use(require('./src/routes/mymail'));
app.use(require('./src/routes/files'));
app.use(require('./src/routes/payslip'));
app.use(require('./src/routes/policies').me);
app.use(require('./src/routes/helpdesk').me);
app.use(mw.staffOnly);
app.use(mw.moduleAccess);
app.use(require('./src/routes/recruitment'));
app.use(require('./src/routes/offers'));
app.use(require('./src/routes/bulk'));
app.use(require('./src/routes/insights'));
app.use(require('./src/routes/people'));
app.use(require('./src/routes/time'));
app.use(require('./src/routes/payroll'));
app.use(require('./src/routes/reports'));
app.use(require('./src/routes/shifts'));
app.use(require('./src/routes/separations'));
app.use(require('./src/routes/policies').staff);
app.use(require('./src/routes/helpdesk').staff);
app.use(require('./src/routes/assets'));
app.use(require('./src/routes/mail'));
app.use(require('./src/routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'The page you are looking for does not exist.' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  const message = config.env === 'production' ? 'An unexpected error occurred. Please try again.' : err.message;
  if (!res.locals.s) {
    // locals middleware did not run (e.g. session/DB failure): plain fallback page
    return res.status(500).send(`<div style="font-family:sans-serif;max-width:600px;margin:60px auto"><h2>Something went wrong</h2><p>${String(message).replace(/</g, '&lt;')}</p><p><a href="/">Try again</a></p></div>`);
  }
  res.status(500).render('error', { title: 'Something went wrong', message });
});

initDb().finally(() => {
  app.listen(config.port, () => console.log(`HRMS running on port ${config.port}`));
  if (process.env.NO_JOBS !== '1') require('./src/jobs').start();
});
