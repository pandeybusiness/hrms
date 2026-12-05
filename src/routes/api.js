'use strict';
// Public website API: list open jobs and receive job applications from the company website's own careers page.
// Auth: API key (Settings → Website API) sent as ?key=, form field "key" or header X-API-Key.
const router = require('express').Router();
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const U = require('../util');
const settings = require('../settings');
const svc = require('../services');
const mailer = require('../mailer');
const config = require('../config');

const RESUME_TYPES = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Math.min(config.maxUploadMb || 5, 5) * 1024 * 1024, files: 1, fields: 40 },
  fileFilter: (req, file, cb) => {
    const ext = String(file.originalname.split('.').pop() || '').toLowerCase();
    if (!RESUME_TYPES[ext]) return cb(new Error('Resume must be a PDF, DOC or DOCX file'));
    cb(null, true);
  },
});

// CORS (fetch from the company website)
router.use(async (req, res, next) => {
  const allowed = (await settings.get('website_api_origin')) || '';
  const origin = req.get('origin');
  res.set('Access-Control-Allow-Origin', allowed ? (origin === allowed ? origin : allowed) : '*');
  res.set('Vary', 'Origin');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, X-API-Key');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

function keyOk(req, real) {
  real = String(real || '');
  const sent = String(req.get('x-api-key') || (req.body && req.body.key) || req.query.key || '');
  return real && sent.length === real.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(real));
}
async function requireKey(req, res, next) {
  if (!keyOk(req, await settings.get('website_api_key'))) return res.status(401).json({ ok: false, error: 'Invalid or missing API key' });
  next();
}

// simple per-IP rate limit: 30 applications per hour
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 30;
}

router.get('/jobs', requireKey, async (req, res) => {
  try {
    const jobs = await db.q(
      `SELECT j.id, j.title, d.name department, j.location, j.employment_type, j.openings, j.experience, j.salary_range, j.description, j.created_at
       FROM jobs j LEFT JOIN departments d ON d.id = j.department_id WHERE j.status = 'open' ORDER BY j.created_at DESC`
    );
    res.json({ ok: true, jobs });
  } catch (e) {
    console.error('api jobs', e.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

router.post('/apply', (req, res, next) => {
  upload.single('resume')(req, res, (err) => { req.uploadError = err ? (err.code === 'LIMIT_FILE_SIZE' ? 'Resume is too large (max 5 MB)' : err.message) : null; next(); });
}, require('express').json({ limit: '200kb' }), require('express').urlencoded({ extended: false, limit: '200kb' }), requireKey, async (req, res) => {
  const b = req.body || {};
  const redirect = /^https?:\/\//i.test(String(b.redirect || '')) ? String(b.redirect) : '';
  const reply = (status, body) => {
    if (redirect) {
      const url = new URL(redirect);
      url.searchParams.set(body.ok ? 'applied' : 'error', body.ok ? '1' : body.error);
      return res.redirect(303, url.toString());
    }
    return res.status(status).json(body);
  };
  try {
    if (b.website) return reply(200, { ok: true }); // spam trap filled → pretend success
    if (limited(req.ip)) return reply(429, { ok: false, error: 'Too many applications. Please try again later.' });
    if (req.uploadError) return reply(400, { ok: false, error: req.uploadError });
    const data = {
      name: U.str(b.name, 150), email: U.str(b.email, 190).toLowerCase(), phone: U.str(b.phone, 30), location: U.str(b.location, 120),
      experience_years: U.numOrNull(b.experience_years), current_ctc: U.numOrNull(b.current_ctc), expected_ctc: U.numOrNull(b.expected_ctc),
      notice_period: U.str(b.notice_period, 50), linkedin: U.str(b.linkedin, 255),
    };
    if (!data.name || !U.isEmail(data.email) || !data.phone) return reply(400, { ok: false, error: 'Name, a valid email and phone are required.' });
    const jobId = U.intOrNull(b.job_id);
    const job = jobId ? await db.row("SELECT id, title FROM jobs WHERE id = ? AND status = 'open'", [jobId]) : null;
    if (jobId && !job) return reply(400, { ok: false, error: 'This position is no longer open.' });
    const position = job ? job.title : U.str(b.position, 150);
    const dup = await db.row('SELECT id FROM candidates WHERE email = ? AND (job_id <=> ?) AND created_at > NOW() - INTERVAL 90 DAY', [data.email, job ? job.id : null]);
    if (dup) return reply(200, { ok: true, candidate_id: dup.id, duplicate: true });

    const notes = [position && !job ? `Position applied for: ${position}` : '', U.str(b.message, 2000)].filter(Boolean).join('\n\n') || null;
    const id = await db.insert('candidates', { ...data, job_id: job ? job.id : null, source: 'website', status: 'applied', notes });
    if (req.file) {
      const ext = String(req.file.originalname.split('.').pop() || '').toLowerCase();
      const fid = await db.insert('files', {
        owner_type: 'candidate', owner_id: id, doc_type: 'Resume', original_name: req.file.originalname.slice(0, 250),
        mime: RESUME_TYPES[ext], size: req.file.size, data: req.file.buffer, uploaded_by: 'candidate',
      });
      await db.update('candidates', { resume_file_id: fid }, id);
    }
    await svc.logActivity(id, null, `Applied via company website${position ? ` (${position})` : ''}`);
    mailer.queueTemplate('application_received', data.email, { candidate_name: data.name, job_title: position || 'the open position' });
    mailer.queueTemplate('hr_new_application', await mailer.hrRecipients(), {
      candidate_name: data.name, candidate_email: data.email, candidate_phone: data.phone, job_title: position || 'General application',
      link: `${svc.baseUrl(req)}/candidates/${id}`,
    });
    return reply(201, { ok: true, candidate_id: id });
  } catch (e) {
    console.error('api apply', e.message);
    return reply(500, { ok: false, error: 'Server error, please try again.' });
  }
});

router.use((req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

module.exports = router;
