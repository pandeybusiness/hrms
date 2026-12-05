'use strict';
// Bulk add candidates: paste rows from Excel / Google Sheets (or a CSV) → preview → candidates created
// (status Applied or Shortlisted) so HR can shortlist / schedule interviews from the Candidates list.
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const svc = require('../services');
const { ah, flash } = require('../middleware');

const FIELDS = {
  name: ['candidate name', 'full name', 'name'],
  email: ['email', 'e-mail', 'mail'],
  phone: ['phone', 'mobile', 'contact', 'number'],
  position: ['position', 'designation', 'role', 'job', 'post', 'profile'],
  location: ['location', 'city', 'address'],
  experience: ['experience', 'exp'],
  current_ctc: ['current ctc', 'current salary', 'ctc'],
  expected_ctc: ['expected ctc', 'expected salary', 'expected'],
  notice: ['notice'],
  source: ['source'],
};
// Column order used when the pasted data has no header row
const DEFAULT_ORDER = ['name', 'email', 'phone', 'position', 'location', 'experience', 'expected_ctc', 'source'];

function headerMap(row) {
  const map = {};
  const cells = row.map((c) => String(c).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim());
  // more specific fields first so "expected ctc" is not taken by "ctc"
  for (const field of ['expected_ctc', 'current_ctc', 'name', 'email', 'phone', 'position', 'location', 'experience', 'notice', 'source']) {
    const idx = cells.findIndex((c, i) => !Object.values(map).includes(i) && FIELDS[field].some((w) => c.includes(w)));
    if (idx >= 0) map[field] = idx;
  }
  return map;
}

const lakh = (v) => {
  const n = U.parseAmount(v);
  if (!n) return null;
  return n < 100 ? n * 100000 : n; // "3.5" → 3.5 lakh
};

async function analyse(text, opts) {
  const table = U.parseTable(text);
  if (!table.length) return { rows: [], hasHeader: false };
  let map = headerMap(table[0]);
  const hasHeader = map.name !== undefined && Object.keys(map).length >= 2 && !U.isEmail(table[0][map.email]);
  if (!hasHeader) { map = {}; DEFAULT_ORDER.forEach((f, i) => { map[f] = i; }); }
  const data = hasHeader ? table.slice(1) : table;
  const jobs = await db.q("SELECT id, title FROM jobs ORDER BY status = 'open' DESC, id DESC");
  const seen = new Set();
  const rows = [];
  for (const cells of data) {
    const get = (f) => (map[f] !== undefined ? String(cells[map[f]] ?? '').trim() : '');
    const r = {
      name: get('name'), email: get('email').toLowerCase(), phone: get('phone'), position: get('position'), location: get('location'),
      experience: U.numOrNull(String(get('experience')).replace(/[^0-9.]/g, '')), current_ctc: lakh(get('current_ctc')), expected_ctc: lakh(get('expected_ctc')),
      notice: get('notice'), source: get('source') || opts.source, errors: [], warnings: [],
    };
    if (!r.name && !r.email && !r.phone) continue;
    let job = opts.job_id ? jobs.find((j) => j.id === opts.job_id) : null;
    if (!job && r.position) job = jobs.find((j) => svc.normName(j.title) === svc.normName(r.position));
    r.job = job || null;
    if (!r.job && r.position) r.warnings.push('Position not in Job Openings – saved as note');
    if (!r.name) r.errors.push('Name missing');
    if (!r.email && !r.phone) r.errors.push('Email or phone required');
    if (r.email && !U.isEmail(r.email)) r.errors.push('Invalid email');
    const k = r.email || r.phone;
    if (k) {
      if (seen.has(k)) r.errors.push('Duplicate in this list');
      seen.add(k);
      const dup = await db.row(
        "SELECT id, status FROM candidates WHERE ((email <> '' AND email = ?) OR (phone <> '' AND phone = ?)) AND (job_id <=> ?) ORDER BY id DESC LIMIT 1",
        [r.email || '-', r.phone || '-', r.job ? r.job.id : null]
      );
      if (dup) r.errors.push(`Already a candidate (${U.CANDIDATE_STATUSES[dup.status] || dup.status})`);
    }
    rows.push(r);
  }
  return { rows, hasHeader };
}

function readOpts(b) {
  return {
    job_id: U.intOrNull(b.job_id),
    status: b.status === 'shortlisted' ? 'shortlisted' : 'applied',
    source: U.str(b.source, 50) || 'bulk',
  };
}

const jobsList = () => db.q("SELECT id, title FROM jobs WHERE status = 'open' ORDER BY title");

router.get('/bulk', ah(async (req, res) => {
  res.render('bulk/form', { title: 'Bulk Add Candidates', jobs: await jobsList(), text: '', opts: { job_id: U.intOrNull(req.query.job), status: 'applied', source: 'bulk' } });
}));

router.post('/bulk/preview', ah(async (req, res) => {
  const opts = readOpts(req.body);
  const text = String(req.body.text || '');
  const { rows, hasHeader } = await analyse(text, opts);
  const jobs = await jobsList();
  if (!rows.length) {
    flash(req, 'error', 'No rows found. Paste the rows copied from Excel / Google Sheets (with or without the header row).');
    return res.render('bulk/form', { title: 'Bulk Add Candidates', jobs, text, opts });
  }
  res.render('bulk/form', { title: 'Bulk Add Candidates', rows, hasHeader, opts, text, jobs });
}));

router.post('/bulk/import', ah(async (req, res) => {
  const opts = readOpts(req.body);
  const { rows } = await analyse(String(req.body.text || ''), opts);
  let added = 0;
  let skipped = 0;
  for (const r of rows) {
    if (r.errors.length) { skipped++; continue; }
    const notes = [r.position && !r.job ? `Position: ${r.position}` : '', r.notice ? `Notice period: ${r.notice}` : ''].filter(Boolean).join('\n') || null;
    const id = await db.insert('candidates', {
      name: r.name, email: r.email || '', phone: r.phone || null, location: r.location || null, job_id: r.job ? r.job.id : null,
      experience_years: r.experience, current_ctc: r.current_ctc, expected_ctc: r.expected_ctc, notice_period: r.notice || null,
      source: String(r.source || 'bulk').slice(0, 50), status: opts.status, notes,
    });
    await svc.logActivity(id, req.session.user.id, `Added via bulk import (${U.CANDIDATE_STATUSES[opts.status]})`);
    added++;
  }
  flash(req, 'success', `${added} candidate(s) added${skipped ? `, ${skipped} row(s) skipped` : ''}. Select them below to shortlist, reject or move ahead.`);
  res.redirect(`/candidates?status=${opts.status}${opts.job_id ? `&job=${opts.job_id}` : ''}`);
}));

module.exports = router;
