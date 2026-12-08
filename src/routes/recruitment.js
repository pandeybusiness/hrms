'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const mailer = require('../mailer');
const svc = require('../services');
const { ah, flash, upload, fileOf, saveFile } = require('../middleware');

/* ================= JOBS ================= */

router.get('/jobs', ah(async (req, res) => {
  const status = ['open', 'closed', 'draft'].includes(req.query.status) ? req.query.status : null;
  const jobs = await db.q(
    `SELECT j.*, d.name dept,
       (SELECT COUNT(*) FROM candidates c WHERE c.job_id = j.id) total,
       (SELECT COUNT(*) FROM candidates c WHERE c.job_id = j.id AND c.status = 'applied') new_count,
       (SELECT COUNT(*) FROM candidates c WHERE c.job_id = j.id AND c.status = 'hired') hired
     FROM jobs j LEFT JOIN departments d ON d.id = j.department_id
     ${status ? 'WHERE j.status = ?' : ''} ORDER BY j.status = 'open' DESC, j.created_at DESC`,
    status ? [status] : []
  );
  res.render('jobs/list', { title: 'Job Openings', jobs, status });
}));

async function jobForm(req, res, job) {
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  res.render('jobs/form', { title: job.id ? 'Edit Job' : 'New Job Opening', job, departments });
}
router.get('/jobs/new', ah(async (req, res) => jobForm(req, res, { status: 'open', openings: 1, employment_type: 'Full-time' })));
router.get('/jobs/:id/edit', ah(async (req, res) => {
  const job = await db.row('SELECT * FROM jobs WHERE id = ?', [req.params.id]);
  if (!job) return res.redirect('/jobs');
  jobForm(req, res, job);
}));

router.post('/jobs/save', ah(async (req, res) => {
  const b = req.body;
  const data = {
    title: U.str(b.title, 190), department_id: U.intOrNull(b.department_id), location: U.str(b.location, 150), employment_type: U.str(b.employment_type, 40),
    openings: Math.max(1, U.intOrNull(b.openings) || 1), experience: U.str(b.experience, 80), salary_range: U.str(b.salary_range, 80),
    description: U.str(b.description, 20000), status: ['open', 'closed', 'draft'].includes(b.status) ? b.status : 'open',
  };
  const id = U.intOrNull(b.id);
  if (!data.title) {
    flash(req, 'error', 'Job title is required.');
    return res.redirect(id ? `/jobs/${id}/edit` : '/jobs/new');
  }
  if (id) await db.update('jobs', { ...data, updated_at: U.nowSql() }, id);
  else await db.insert('jobs', { ...data, created_by: req.session.user.id });
  flash(req, 'success', 'Job saved.');
  res.redirect('/jobs');
}));

router.post('/jobs/:id/status', ah(async (req, res) => {
  const st = ['open', 'closed', 'draft'].includes(req.body.status) ? req.body.status : 'closed';
  await db.update('jobs', { status: st, updated_at: U.nowSql() }, Number(req.params.id));
  flash(req, 'success', `Job marked ${st}.`);
  res.redirect('/jobs');
}));

router.post('/jobs/:id/delete', ah(async (req, res) => {
  const n = await db.val('SELECT COUNT(*) FROM candidates WHERE job_id = ?', [req.params.id]);
  if (n > 0) flash(req, 'error', 'This job has candidates. Close it instead of deleting.');
  else {
    await db.q('DELETE FROM jobs WHERE id = ?', [req.params.id]);
    flash(req, 'success', 'Job deleted.');
  }
  res.redirect('/jobs');
}));

/* ================= CANDIDATES ================= */

router.get('/candidates', ah(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.job) { where.push('c.job_id = ?'); params.push(req.query.job); }
  if (req.query.status && U.CANDIDATE_STATUSES[req.query.status]) { where.push('c.status = ?'); params.push(req.query.status); }
  if (req.query.q) {
    where.push('(c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)');
    const like = `%${String(req.query.q).slice(0, 100)}%`;
    params.push(like, like, like);
  }
  const candidates = await db.q(
    `SELECT c.*, j.title job_title FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY c.created_at DESC LIMIT 500`, params
  );
  const countRows = await db.q(`SELECT status, COUNT(*) c FROM candidates ${req.query.job ? 'WHERE job_id = ?' : ''} GROUP BY status`, req.query.job ? [req.query.job] : []);
  const counts = {};
  countRows.forEach((r) => { counts[r.status] = Number(r.c); });
  const jobs = await db.q("SELECT id, title, status FROM jobs ORDER BY status = 'open' DESC, title");
  res.render('candidates/list', { title: 'Candidates', candidates, counts, jobs });
}));

router.get('/candidates/new', ah(async (req, res) => {
  const jobs = await db.q("SELECT id, title FROM jobs WHERE status = 'open' ORDER BY title");
  res.render('candidates/form', { title: 'Add Candidate', c: { job_id: U.intOrNull(req.query.job), source: 'referral' }, jobs });
}));

function candidateData(b) {
  return {
    job_id: U.intOrNull(b.job_id), name: U.str(b.name, 150), email: U.str(b.email, 190).toLowerCase(), phone: U.str(b.phone, 30), location: U.str(b.location, 120),
    experience_years: U.numOrNull(b.experience_years), current_ctc: U.numOrNull(b.current_ctc), expected_ctc: U.numOrNull(b.expected_ctc),
    notice_period: U.str(b.notice_period, 50), linkedin: U.str(b.linkedin, 255), source: U.str(b.source, 50) || 'direct',
  };
}

router.post('/candidates/new', upload, ah(async (req, res) => {
  const data = candidateData(req.body);
  if (req.uploadError) { flash(req, 'error', req.uploadError); return res.redirect('/candidates/new'); }
  if (!data.name || !U.isEmail(data.email)) { flash(req, 'error', 'Name and a valid email are required.'); return res.redirect('/candidates/new'); }
  const id = await db.insert('candidates', { ...data, status: 'applied', notes: U.str(req.body.notes, 5000) || null });
  const resume = fileOf(req, 'resume');
  if (resume) await db.update('candidates', { resume_file_id: await saveFile(resume, 'candidate', id, 'Resume') }, id);
  await svc.logActivity(id, req.session.user.id, `Candidate added by ${req.session.user.name} (source: ${data.source})`);
  flash(req, 'success', 'Candidate added.');
  res.redirect(`/candidates/${id}`);
}));

async function loadCandidate(id) {
  return db.row(`SELECT c.*, j.title job_title, j.department_id job_dept, j.location job_location FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id WHERE c.id = ?`, [id]);
}

router.get('/candidates/:id', ah(async (req, res) => {
  const c = await loadCandidate(req.params.id);
  if (!c) return res.redirect('/candidates');
  const interviews = await db.q('SELECT * FROM interviews WHERE candidate_id = ? ORDER BY scheduled_at DESC', [c.id]);
  const offers = await db.q('SELECT * FROM offers WHERE candidate_id = ? ORDER BY created_at DESC', [c.id]);
  const activity = await db.q('SELECT a.*, u.name user_name FROM candidate_activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.candidate_id = ? ORDER BY a.created_at DESC, a.id DESC', [c.id]);
  const employee = await db.row('SELECT id, emp_code, status, onboarding_status FROM employees WHERE candidate_id = ?', [c.id]);
  const jobs = await db.q('SELECT id, title FROM jobs ORDER BY title');
  const staff = await db.q("SELECT name, email FROM users WHERE role IN ('admin','hr') AND active = 1 ORDER BY name");
  res.render('candidates/view', { title: c.name, c, interviews, offers, activity, employee, jobs, staff });
}));

router.post('/candidates/:id/edit', upload, ah(async (req, res) => {
  const c = await loadCandidate(req.params.id);
  if (!c) return res.redirect('/candidates');
  if (req.uploadError) { flash(req, 'error', req.uploadError); return res.redirect(`/candidates/${c.id}`); }
  const data = candidateData(req.body);
  if (!data.name || !U.isEmail(data.email)) { flash(req, 'error', 'Name and a valid email are required.'); return res.redirect(`/candidates/${c.id}`); }
  const resume = fileOf(req, 'resume');
  if (resume) data.resume_file_id = await saveFile(resume, 'candidate', c.id, 'Resume');
  await db.update('candidates', { ...data, updated_at: U.nowSql() }, c.id);
  await svc.logActivity(c.id, req.session.user.id, 'Candidate details updated');
  flash(req, 'success', 'Candidate updated.');
  res.redirect(`/candidates/${c.id}`);
}));

const STATUS_EMAIL = { shortlisted: 'shortlisted', rejected: 'rejected', selected: 'selected' };

// Bulk status change from the Candidates list (shortlist / reject / hold many at once)
router.post('/candidates/bulk-status', ah(async (req, res) => {
  const ids = [].concat(req.body.ids || []).map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 500);
  const status = req.body.status;
  if (!ids.length || !['shortlisted', 'interview', 'selected', 'on_hold', 'rejected', 'applied'].includes(status)) {
    flash(req, 'error', 'Select candidates and an action.');
    return res.redirect(req.get('referer') || '/candidates');
  }
  const rows = await db.q(`SELECT c.id, c.name, c.email, j.title job_title FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id WHERE c.id IN (${ids.map(() => '?').join(',')})`, ids);
  for (const c of rows) {
    await db.update('candidates', { status, updated_at: U.nowSql() }, c.id);
    let msg = `Status changed to ${U.CANDIDATE_STATUSES[status]} (bulk)`;
    if (req.body.notify && STATUS_EMAIL[status] && U.isEmail(c.email)) {
      mailer.queueTemplate(STATUS_EMAIL[status], c.email, { candidate_name: c.name, job_title: c.job_title || 'the position' });
      msg += ' (email sent)';
    }
    await svc.logActivity(c.id, req.session.user.id, msg);
  }
  flash(req, 'success', `${rows.length} candidate(s) moved to ${U.CANDIDATE_STATUSES[status]}${req.body.notify ? ' – emails sent' : ''}.`);
  res.redirect(req.get('referer') || '/candidates');
}));

router.post('/candidates/:id/status', ah(async (req, res) => {
  const c = await loadCandidate(req.params.id);
  const status = req.body.status;
  if (!c || !U.CANDIDATE_STATUSES[status]) return res.redirect('/candidates');
  await db.update('candidates', { status, updated_at: U.nowSql() }, c.id);
  const note = U.str(req.body.note, 400);
  let msg = `Status changed to ${U.CANDIDATE_STATUSES[status]}${note ? ' – ' + note : ''}`;
  if (req.body.notify && STATUS_EMAIL[status]) {
    mailer.queueTemplate(STATUS_EMAIL[status], c.email, { candidate_name: c.name, job_title: c.job_title || 'the position' });
    msg += ' (email sent)';
  }
  await svc.logActivity(c.id, req.session.user.id, msg);
  flash(req, 'success', msg);
  res.redirect(`/candidates/${c.id}`);
}));

router.post('/candidates/:id/note', ah(async (req, res) => {
  const note = U.str(req.body.note, 490);
  if (note) await svc.logActivity(Number(req.params.id), req.session.user.id, `Note: ${note}`);
  res.redirect(`/candidates/${req.params.id}`);
}));

/**
 * Delete a candidate with interviews, offers, activity and files.
 * A candidate already turned into an employee can be deleted only while that employee is still in onboarding
 * (never activated: no attendance, payslips, leave, assets, official mailbox) – the onboarding record goes too.
 */
async function deleteCandidate(id) {
  const c = await db.row('SELECT id, name FROM candidates WHERE id = ?', [id]);
  if (!c) return { ok: false, message: 'Candidate not found.' };
  const emp = await db.row('SELECT id, emp_code, status, mailbox_id FROM employees WHERE candidate_id = ?', [c.id]);
  if (emp) {
    if (emp.status !== 'onboarding') return { ok: false, message: `${c.name} is already an employee (${emp.emp_code}) and cannot be deleted.` };
    if (emp.mailbox_id) return { ok: false, message: `${c.name} has an official email ID. Delete it first from the employee profile (Logins & Email).` };
    for (const [t, col, label] of [['attendance', 'employee_id', 'attendance'], ['payslips', 'employee_id', 'payslips'], ['pay_items', 'employee_id', 'payroll items'], ['leave_requests', 'employee_id', 'leave requests'], ['separations', 'employee_id', 'a separation'], ['assets', 'employee_id', 'assets assigned']]) {
      if (Number(await db.val(`SELECT COUNT(*) FROM ${t} WHERE ${col} = ?`, [emp.id]))) return { ok: false, message: `${c.name} cannot be deleted: the onboarding record already has ${label}.` };
    }
    await db.q("DELETE FROM files WHERE owner_type = 'employee' AND owner_id = ?", [emp.id]);
    for (const t of ['salary_structures', 'credential_shares', 'policy_acks', 'tickets', 'att_regularizations', 'asset_history']) await db.q(`DELETE FROM ${t} WHERE employee_id = ?`, [emp.id]);
    await db.q("DELETE FROM users WHERE employee_id = ? AND role = 'employee'", [emp.id]);
    await db.q('UPDATE users SET employee_id = NULL WHERE employee_id = ?', [emp.id]);
    await db.q('DELETE FROM employees WHERE id = ?', [emp.id]);
  }
  for (const t of ['interviews', 'offers', 'candidate_activity']) await db.q(`DELETE FROM ${t} WHERE candidate_id = ?`, [c.id]);
  await db.q("DELETE FROM files WHERE owner_type = 'candidate' AND owner_id = ?", [c.id]);
  await db.q('DELETE FROM candidates WHERE id = ?', [c.id]);
  return { ok: true, message: `${c.name} deleted${emp ? ` (with onboarding record ${emp.emp_code})` : ''}.`, name: c.name };
}

router.post('/candidates/:id/delete', ah(async (req, res) => {
  if (req.session.user.role !== 'admin') { flash(req, 'error', 'Only admin can delete candidates.'); return res.redirect(`/candidates/${req.params.id}`); }
  const r = await deleteCandidate(req.params.id);
  flash(req, r.ok ? 'success' : 'error', r.message);
  res.redirect(r.ok ? '/candidates' : `/candidates/${req.params.id}`);
}));

/* bulk delete from the candidate list (admin) */
router.post('/candidates/bulk-delete', ah(async (req, res) => {
  const back = req.get('referer') || '/candidates';
  if (req.session.user.role !== 'admin') { flash(req, 'error', 'Only admin can delete candidates.'); return res.redirect(back); }
  const ids = [].concat(req.body.ids || []).map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 200);
  if (!ids.length) { flash(req, 'error', 'Select candidates to delete.'); return res.redirect(back); }
  const done = [], failed = [];
  for (const id of ids) { const r = await deleteCandidate(id); (r.ok ? done : failed).push(r.ok ? r.name : r.message); }
  if (done.length) flash(req, 'success', `Deleted ${done.length} candidate(s): ${done.join(', ')}.`);
  failed.forEach((m) => flash(req, 'error', m));
  res.redirect(back);
}));

/* ================= INTERVIEWS ================= */

router.post('/candidates/:id/interviews', ah(async (req, res) => {
  const c = await loadCandidate(req.params.id);
  if (!c) return res.redirect('/candidates');
  const b = req.body;
  const when = String(b.scheduled_at || '').replace('T', ' ');
  if (!U.str(b.round_name) || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(when)) {
    flash(req, 'error', 'Round name and date/time are required.');
    return res.redirect(`/candidates/${c.id}`);
  }
  const iv = {
    candidate_id: c.id, round_name: U.str(b.round_name, 100), interviewer: U.str(b.interviewer, 150), interviewer_email: U.str(b.interviewer_email, 190),
    scheduled_at: when.length === 16 ? when + ':00' : when.slice(0, 19), duration_min: U.intOrNull(b.duration_min) || 30, mode: U.str(b.mode, 30) || 'In-person', location: U.str(b.location, 255),
  };
  await db.insert('interviews', iv);
  if (['applied', 'shortlisted', 'on_hold'].includes(c.status)) await db.update('candidates', { status: 'interview', updated_at: U.nowSql() }, c.id);
  const vars = {
    candidate_name: c.name, candidate_email: c.email, candidate_phone: c.phone || '-', job_title: c.job_title || 'the position', round_name: iv.round_name,
    interview_datetime: U.fdatetime(iv.scheduled_at), duration: iv.duration_min, mode: iv.mode, location: iv.location || '-', interviewer: iv.interviewer || 'Our team',
  };
  let msg = `Interview scheduled: ${iv.round_name} on ${U.fdatetime(iv.scheduled_at)}`;
  if (b.notify) { mailer.queueTemplate('interview_scheduled', c.email, vars); msg += ' (candidate emailed)'; }
  if (U.isEmail(iv.interviewer_email)) mailer.queueTemplate('interviewer_invite', iv.interviewer_email, vars);
  await svc.logActivity(c.id, req.session.user.id, msg);
  flash(req, 'success', msg);
  res.redirect(`/candidates/${c.id}`);
}));

router.post('/interviews/:id/feedback', ah(async (req, res) => {
  const iv = await db.row('SELECT * FROM interviews WHERE id = ?', [req.params.id]);
  if (!iv) return res.redirect('/interviews');
  const result = ['pass', 'fail', 'pending', 'on_hold'].includes(req.body.result) ? req.body.result : 'pending';
  const rating = Math.min(5, Math.max(1, U.intOrNull(req.body.rating) || 3));
  await db.update('interviews', { status: 'completed', result, rating, feedback: U.str(req.body.feedback, 5000) }, iv.id);
  await svc.logActivity(iv.candidate_id, req.session.user.id, `Feedback for "${iv.round_name}": ${result.toUpperCase()} (rating ${rating}/5)`);
  flash(req, 'success', 'Interview feedback saved.');
  res.redirect(req.body.back === 'interviews' ? '/interviews' : `/candidates/${iv.candidate_id}`);
}));

router.post('/interviews/:id/cancel', ah(async (req, res) => {
  const iv = await db.row('SELECT * FROM interviews WHERE id = ?', [req.params.id]);
  if (iv) {
    await db.update('interviews', { status: 'cancelled' }, iv.id);
    await svc.logActivity(iv.candidate_id, req.session.user.id, `Interview "${iv.round_name}" cancelled`);
  }
  res.redirect(iv ? `/candidates/${iv.candidate_id}` : '/interviews');
}));

router.get('/interviews', ah(async (req, res) => {
  const when = ['upcoming', 'past', 'all'].includes(req.query.when) ? req.query.when : 'upcoming';
  const cond = when === 'upcoming' ? "i.status = 'scheduled'" : when === 'past' ? "i.status <> 'scheduled'" : '1=1';
  const interviews = await db.q(
    `SELECT i.*, c.name cand_name, c.email cand_email, j.title job_title FROM interviews i JOIN candidates c ON c.id = i.candidate_id
     LEFT JOIN jobs j ON j.id = c.job_id WHERE ${cond} ORDER BY i.scheduled_at ${when === 'upcoming' ? 'ASC' : 'DESC'} LIMIT 300`
  );
  res.render('interviews/list', { title: 'Interviews', interviews, when });
}));

/* ================= PIPELINE (kanban) ================= */

const PIPE = ['applied', 'shortlisted', 'interview', 'selected', 'offered', 'offer_accepted', 'hired'];

router.get('/pipeline', ah(async (req, res) => {
  const jobId = U.intOrNull(req.query.job);
  const stage = PIPE.includes(req.query.stage) ? req.query.stage : 'all';
  const q = U.str(req.query.q, 100);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const PER = 50;
  const hiredWindow = "(c.status <> 'hired' OR COALESCE(c.updated_at, c.created_at) >= NOW() - INTERVAL 60 DAY)";
  const jobSql = jobId ? ' AND c.job_id = ?' : '';
  const jobArg = jobId ? [jobId] : [];
  const countRows = await db.q(`SELECT c.status, COUNT(*) n FROM candidates c WHERE ${hiredWindow}${jobSql} GROUP BY c.status`, jobArg);
  const counts = {};
  countRows.forEach((r) => { counts[r.status] = Number(r.n); });
  const total = PIPE.reduce((a, k) => a + (counts[k] || 0), 0);
  const where = [hiredWindow, stage === 'all' ? `c.status IN (${PIPE.map(() => '?').join(',')})` : 'c.status = ?'];
  const args = stage === 'all' ? [...PIPE] : [stage];
  if (jobId) { where.push('c.job_id = ?'); args.push(jobId); }
  if (q) { where.push('(c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const found = Number(await db.val(`SELECT COUNT(*) FROM candidates c WHERE ${where.join(' AND ')}`, args));
  const rows = await db.q(
    `SELECT c.id, c.name, c.email, c.phone, c.status, c.source, COALESCE(c.updated_at, c.created_at) moved_at, j.title job_title,
       (SELECT o.designation FROM offers o WHERE o.candidate_id = c.id ORDER BY o.id DESC LIMIT 1) offer_desig,
       (SELECT o.status FROM offers o WHERE o.candidate_id = c.id ORDER BY o.id DESC LIMIT 1) offer_status,
       (SELECT o.id FROM offers o WHERE o.candidate_id = c.id ORDER BY o.id DESC LIMIT 1) offer_id,
       (SELECT o.expiry_date FROM offers o WHERE o.candidate_id = c.id ORDER BY o.id DESC LIMIT 1) offer_expiry,
       (SELECT MIN(i.scheduled_at) FROM interviews i WHERE i.candidate_id = c.id AND i.status = 'scheduled' AND i.scheduled_at >= NOW()) next_interview,
       e.id emp_id, e.emp_code, e.onboarding_status
     FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id LEFT JOIN employees e ON e.candidate_id = c.id
     WHERE ${where.join(' AND ')}
     ORDER BY FIELD(c.status, ${PIPE.map(() => '?').join(',')}), moved_at DESC LIMIT ${PER} OFFSET ${(page - 1) * PER}`,
    [...args, ...PIPE]
  );
  const closed = { rejected: counts.rejected || 0, offer_declined: counts.offer_declined || 0, on_hold: counts.on_hold || 0 };
  const jobs = await db.q("SELECT id, title FROM jobs ORDER BY status = 'open' DESC, title");
  res.render('pipeline', { title: 'Hiring Pipeline', rows, counts, total, found, page, pages: Math.max(1, Math.ceil(found / PER)), stage, q, PIPE, closed, jobs, jobId });
}));

module.exports = router;
