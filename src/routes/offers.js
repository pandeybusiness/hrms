'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const settings = require('../settings');
const mailer = require('../mailer');
const svc = require('../services');
const { ah, flash } = require('../middleware');

router.get('/offers', ah(async (req, res) => {
  const st = ['draft', 'sent', 'accepted', 'declined', 'withdrawn'].includes(req.query.status) ? req.query.status : null;
  const offers = await db.q(
    `SELECT o.*, c.name cand_name, c.email cand_email, d.name dept FROM offers o JOIN candidates c ON c.id = o.candidate_id
     LEFT JOIN departments d ON d.id = o.department_id ${st ? 'WHERE o.status = ?' : ''} ORDER BY o.created_at DESC LIMIT 300`, st ? [st] : []
  );
  res.render('offers/list', { title: 'Offer Letters', offers, st });
}));

async function form(res, offer, cand) {
  const departments = await db.q('SELECT * FROM departments ORDER BY name');
  const templates = await svc.offerTemplates();
  const designations = await svc.designationList();
  const autoTpl = svc.matchTemplate(templates, offer.designation, designations);
  res.render('offers/form', { title: offer.id ? 'Edit Offer' : 'Create Offer Letter', offer, cand, departments, templates, autoTpl, designations, managers: await svc.managerList() });
}

function offerData(b, cand) {
  return {
    candidate_id: cand.id, designation: U.str(b.designation, 150), department_id: U.intOrNull(b.department_id), work_location: U.str(b.work_location, 150),
    reporting_to: U.str(b.reporting_to, 150), joining_date: U.dateOrNull(b.joining_date), ctc_annual: U.numOrNull(b.ctc_annual) || 0, incentive_annual: Math.max(0, U.numOrNull(b.incentive_annual) || 0), expiry_date: U.dateOrNull(b.expiry_date),
    template_id: U.intOrNull(b.template_id), candidate_address: U.str(b.candidate_address, 500) || null,
  };
}

/** Opens in a new tab: exactly what the candidate will receive by email (+ the letter). */
router.post('/offers/preview-email', ah(async (req, res) => {
  const b = req.body;
  const cand = await db.row('SELECT * FROM candidates WHERE id = ?', [b.candidate_id]);
  if (!cand) return res.status(404).send('Candidate not found');
  const data = offerData(b, cand);
  const letter = String(b.body || '').trim() && b.action !== 'regen' ? String(b.body) : await svc.buildOfferBody(data, cand);
  const mail = await mailer.renderTemplate('offer_letter', svc.offerEmailVars({ ...data, cand_name: cand.name }, `${svc.baseUrl(req)}/offer/PREVIEW`));
  res.send(await mailer.previewPage({ to: cand.email, subject: mail.subject, html: mail.html, extra: `<h3 style="font-family:Arial">Offer letter (opens when the candidate clicks the button)</h3><div style="background:#fff;max-width:820px;margin:0 auto;padding:36px 44px;box-shadow:0 1px 4px #0002;font-family:Arial,sans-serif;font-size:14px;line-height:1.55">${letter}</div>` }));
}));

/** Delete one or more offers. Accepted offers that already created an employee are kept. */
router.post('/offers/delete', ah(async (req, res) => {
  const ids = [].concat(req.body.ids || []).map((x) => parseInt(x, 10)).filter(Boolean);
  const back = /^\/(offers|candidates\/\d+)(\?[\w=&-]*)?$/.test(String(req.body.back || '')) ? req.body.back : '/offers';
  if (!ids.length) { flash(req, 'error', 'Select at least one offer.'); return res.redirect(back); }
  const offers = await db.q('SELECT o.*, (SELECT COUNT(*) FROM employees e WHERE e.offer_id = o.id) emp FROM offers o WHERE o.id IN (?)', [ids]);
  let deleted = 0;
  let kept = 0;
  const cands = new Set();
  for (const o of offers) {
    if (o.status === 'accepted' && Number(o.emp) > 0) { kept++; continue; }
    await db.q('DELETE FROM offers WHERE id = ?', [o.id]);
    await svc.logActivity(o.candidate_id, req.session.user.id, `Offer letter deleted (${o.designation}, ${o.status})`);
    cands.add(o.candidate_id);
    deleted++;
  }
  // candidate status follows the offers that are left
  for (const cid of cands) {
    const c = await db.row('SELECT id, status FROM candidates WHERE id = ?', [cid]);
    if (!c || !['offered', 'offer_accepted', 'offer_declined'].includes(c.status)) continue;
    const left = await db.q('SELECT status FROM offers WHERE candidate_id = ?', [cid]);
    const next = left.some((x) => x.status === 'accepted') ? 'offer_accepted' : left.some((x) => x.status === 'sent') ? 'offered' : 'selected';
    if (next !== c.status) await db.update('candidates', { status: next }, cid);
  }
  flash(req, kept ? 'warning' : 'success', `${deleted} offer(s) deleted.${kept ? ` ${kept} accepted offer(s) kept because the employee record was already created from them.` : ''}`);
  res.redirect(back);
}));

router.get('/offers/new', ah(async (req, res) => {
  const cand = await db.row('SELECT c.*, j.title job_title, j.department_id job_dept, j.location job_location FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id WHERE c.id = ?', [req.query.candidate]);
  if (!cand) { flash(req, 'error', 'Select a candidate first.'); return res.redirect('/candidates'); }
  const validity = await settings.num('offer_validity_days', 7);
  form(res, {
    candidate_id: cand.id, designation: cand.job_title || '', department_id: cand.job_dept, work_location: cand.job_location || (await settings.get('default_work_location', '')) || '', candidate_address: cand.location || '',
    joining_date: U.addDays(U.ymd(), 15), ctc_annual: cand.expected_ctc || '', expiry_date: U.addDays(U.ymd(), validity), body: '',
  }, cand);
}));

router.get('/offers/:id/edit', ah(async (req, res) => {
  const offer = await db.row('SELECT * FROM offers WHERE id = ?', [req.params.id]);
  if (!offer) return res.redirect('/offers');
  if (offer.status !== 'draft') return res.redirect(`/offers/${offer.id}`);
  form(res, offer, await db.row('SELECT * FROM candidates WHERE id = ?', [offer.candidate_id]));
}));

router.post('/offers/save', ah(async (req, res) => {
  const b = req.body;
  const cand = await db.row('SELECT c.*, j.title job_title FROM candidates c LEFT JOIN jobs j ON j.id = c.job_id WHERE c.id = ?', [b.candidate_id]);
  if (!cand) return res.redirect('/offers');
  let id = U.intOrNull(b.id);
  let ex = null;
  if (id) {
    ex = await db.row('SELECT * FROM offers WHERE id = ?', [id]);
    if (!ex || ex.status !== 'draft') { flash(req, 'error', 'Only draft offers can be edited.'); return res.redirect('/offers'); }
  }
  const data = offerData(b, cand);
  if (!data.designation || !data.joining_date || !data.ctc_annual) {
    flash(req, 'error', 'Designation, joining date and CTC are required.');
    return res.redirect(id ? `/offers/${id}/edit` : `/offers/new?candidate=${cand.id}`);
  }
  let body = String(b.body || '').trim();
  const tplChanged = ex && String(ex.template_id || '') !== String(data.template_id || '');
  if (!body || b.action === 'regen' || tplChanged) body = await svc.buildOfferBody(data, cand);
  data.body = body;

  if (id) await db.update('offers', data, id);
  else {
    id = await db.insert('offers', { ...data, status: 'draft', created_by: req.session.user.id });
    await svc.logActivity(cand.id, req.session.user.id, `Offer letter drafted (${data.designation}, CTC ${U.money(data.ctc_annual)})`);
  }

  if (b.action === 'send') {
    const r = await svc.sendOffer(id, req);
    flash(req, r.ok ? 'success' : 'warning', r.ok ? 'Offer letter emailed to the candidate.' : `Offer marked as sent but email failed: ${r.error}. Share the link manually.`);
    return res.redirect(`/offers/${id}`);
  }
  flash(req, 'success', b.action === 'regen' ? 'Letter regenerated from template.' : 'Draft saved.');
  res.redirect(`/offers/${id}/edit`);
}));

router.get('/offers/:id', ah(async (req, res) => {
  const offer = await db.row(
    `SELECT o.*, c.name cand_name, c.email cand_email, d.name dept FROM offers o JOIN candidates c ON c.id = o.candidate_id LEFT JOIN departments d ON d.id = o.department_id WHERE o.id = ?`,
    [req.params.id]
  );
  if (!offer) return res.redirect('/offers');
  const emp = await db.row('SELECT id, emp_code FROM employees WHERE candidate_id = ?', [offer.candidate_id]);
  offer.body = svc.signedOfferBody(offer);
  res.render('offers/view', { title: `Offer – ${offer.cand_name}`, offer, emp, link: offer.token ? `${svc.baseUrl(req)}/offer/${offer.token}` : null });
}));

router.get('/offers/:id/pdf', ah(async (req, res) => {
  const o = await db.row('SELECT o.*, c.name cand_name FROM offers o JOIN candidates c ON c.id = o.candidate_id WHERE o.id = ?', [req.params.id]);
  if (!o) return res.redirect('/offers');
  const p = await svc.offerPdf(o);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${p.filename}"`);
  res.send(p.buffer);
}));

router.post('/offers/:id/resend', ah(async (req, res) => {
  const o = await db.row('SELECT o.*, c.name cand_name, c.email cand_email FROM offers o JOIN candidates c ON c.id = o.candidate_id WHERE o.id = ?', [req.params.id]);
  if (o && o.status === 'sent') {
    const r = await mailer.sendTemplate('offer_letter', o.cand_email, svc.offerEmailVars(o, `${svc.baseUrl(req)}/offer/${o.token}`), { attachments: await svc.offerAttachment(o) });
    flash(req, r.ok ? 'success' : 'error', r.ok ? 'Offer email re-sent.' : `Email failed: ${r.error}`);
  }
  res.redirect(`/offers/${req.params.id}`);
}));

router.post('/offers/:id/extend', ah(async (req, res) => {
  const d = U.dateOrNull(req.body.expiry_date);
  if (d) await db.q("UPDATE offers SET expiry_date = ? WHERE id = ? AND status = 'sent'", [d, req.params.id]);
  flash(req, 'success', 'Offer expiry updated.');
  res.redirect(`/offers/${req.params.id}`);
}));

router.post('/offers/:id/withdraw', ah(async (req, res) => {
  const o = await db.row('SELECT * FROM offers WHERE id = ?', [req.params.id]);
  if (o && ['draft', 'sent'].includes(o.status)) {
    await db.update('offers', { status: 'withdrawn' }, o.id);
    await svc.logActivity(o.candidate_id, req.session.user.id, 'Offer withdrawn');
    flash(req, 'success', 'Offer withdrawn.');
  }
  res.redirect(`/offers/${req.params.id}`);
}));

/** HR records an offline acceptance (e.g. signed copy received by email). */
router.post('/offers/:id/mark-accepted', ah(async (req, res) => {
  const o = await db.row('SELECT * FROM offers WHERE id = ?', [req.params.id]);
  if (o && o.status === 'sent') {
    const emp = await svc.acceptOffer(o, { signature: `Recorded by ${req.session.user.name}`, remarks: 'Accepted offline', ip: null }, req);
    flash(req, 'success', `Offer accepted. Employee ID ${emp.emp_code} generated and onboarding form sent.`);
    return res.redirect(`/employees/${emp.id}?tab=onboarding`);
  }
  res.redirect(`/offers/${req.params.id}`);
}));

module.exports = router;
