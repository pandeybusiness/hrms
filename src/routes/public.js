'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const mailer = require('../mailer');
const svc = require('../services');
const { ah, flash, upload, fileOf, saveFile } = require('../middleware');

/* ---------------- Branding & installable app (PWA) ---------------- */

router.get('/logo', ah(async (req, res) => {
  const f = await db.row("SELECT mime, data FROM files WHERE owner_type = 'company' AND doc_type = 'logo' ORDER BY id DESC LIMIT 1");
  if (!f) return res.status(404).end();
  res.set('Content-Type', f.mime);
  res.set('Cache-Control', 'public, max-age=604800');
  res.send(f.data);
}));

const ICON_SIZES = [180, 192, 512];
router.get('/install', ah(async (req, res) => {
  const link = `${require('../services').baseUrl(req)}/install`;
  const qr = await require('qrcode').toDataURL(link, { width: 380, margin: 1, color: { dark: '#12295c' } });
  res.render('public/install', { link, qr });
}));

router.get('/favicon.ico', (req, res) => {
  res.set('Cache-Control', 'public, max-age=604800');
  res.sendFile(require('path').join(__dirname, '../../public/brand/icon-192.png'));
});

router.get('/app-icon-:size.png', (req, res) => {
  const size = parseInt(req.params.size, 10);
  if (!ICON_SIZES.includes(size)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=604800');
  res.sendFile(require('path').join(__dirname, `../../public/brand/icon-${size}.png`));
});

router.get('/manifest.webmanifest', (req, res) => {
  const name = res.locals.s.company_name || 'HRMS';
  res.set('Content-Type', 'application/manifest+json');
  res.send(JSON.stringify({
    name: `${name} HRMS`,
    short_name: `${name} HR`.slice(0, 12),
    description: 'Attendance check-in / check-out, leaves and payslips',
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: '#12295c',
    icons: [
      { src: '/app-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/app-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  }));
});

/* ---------------- Careers (public job board + apply) ---------------- */

// Built-in careers page is off by default (applications come from the company website via the API)
router.use('/careers', (req, res, next) => {
  if (res.locals.s.careers_page_enabled === '1') return next();
  if (res.locals.s.company_website) return res.redirect(res.locals.s.company_website);
  res.status(404).render('public/message', { title: 'Careers', heading: 'Careers', text: 'Please visit our website to see open positions.' });
});

router.get('/careers', ah(async (req, res) => {
  const jobs = await db.q(
    `SELECT j.*, d.name dept FROM jobs j LEFT JOIN departments d ON d.id = j.department_id WHERE j.status = 'open' ORDER BY j.created_at DESC`
  );
  res.render('public/careers', { title: 'Careers', jobs });
}));

router.get('/careers/:id', ah(async (req, res) => {
  const job = await db.row(`SELECT j.*, d.name dept FROM jobs j LEFT JOIN departments d ON d.id = j.department_id WHERE j.id = ? AND j.status = 'open'`, [req.params.id]);
  if (!job) return res.status(404).render('public/message', { title: 'Position closed', heading: 'This position is no longer open', text: 'Please check our other openings.', link: '/careers' });
  res.render('public/job', { title: job.title, job, old: req.session.oldApply || {} });
  delete req.session.oldApply;
}));

router.post('/careers/:id', upload, ah(async (req, res) => {
  const job = await db.row(`SELECT * FROM jobs WHERE id = ? AND status = 'open'`, [req.params.id]);
  if (!job) return res.redirect('/careers');
  const b = req.body;
  if (b.website) return res.redirect('/careers'); // honeypot
  const data = {
    name: U.str(b.name, 150), email: U.str(b.email, 190).toLowerCase(), phone: U.str(b.phone, 30), location: U.str(b.location, 120),
    experience_years: U.numOrNull(b.experience_years), current_ctc: U.numOrNull(b.current_ctc), expected_ctc: U.numOrNull(b.expected_ctc),
    notice_period: U.str(b.notice_period, 50), linkedin: U.str(b.linkedin, 255),
  };
  const back = () => { req.session.oldApply = data; return res.redirect(`/careers/${job.id}`); };
  if (req.uploadError) { flash(req, 'error', req.uploadError); return back(); }
  if (!data.name || !U.isEmail(data.email) || !data.phone) { flash(req, 'error', 'Name, valid email and phone are required.'); return back(); }
  const resume = fileOf(req, 'resume');
  if (!resume) { flash(req, 'error', 'Please attach your resume.'); return back(); }
  const dup = await db.row('SELECT id FROM candidates WHERE job_id = ? AND email = ?', [job.id, data.email]);
  if (dup) {
    return res.render('public/message', { title: 'Already applied', heading: 'You have already applied', text: `We already have your application for ${job.title}. Our team will contact you.`, link: '/careers' });
  }
  const id = await db.insert('candidates', { ...data, job_id: job.id, source: 'careers', status: 'applied' });
  const fid = await saveFile(resume, 'candidate', id, 'Resume', 'candidate');
  await db.update('candidates', { resume_file_id: fid }, id);
  await svc.logActivity(id, null, 'Applied via careers page');

  mailer.queueTemplate('application_received', data.email, { candidate_name: data.name, job_title: job.title });
  mailer.queueTemplate('hr_new_application', await mailer.hrRecipients(), {
    candidate_name: data.name, candidate_email: data.email, candidate_phone: data.phone, job_title: job.title, link: `${svc.baseUrl(req)}/candidates/${id}`,
  });
  res.render('public/message', { title: 'Application received', heading: 'Thank you for applying!', text: `Your application for ${job.title} has been received. We have sent a confirmation to ${data.email}.`, link: '/careers' });
}));

/* ---------------- Offer letter: view / accept / decline ---------------- */

async function loadOffer(token) {
  if (!/^[a-f0-9]{32,64}$/.test(String(token))) return null;
  return db.row(
    `SELECT o.*, c.name cand_name, c.email cand_email FROM offers o JOIN candidates c ON c.id = o.candidate_id WHERE o.token = ? AND o.status <> 'draft'`,
    [token]
  );
}

router.get('/offer/:token', ah(async (req, res) => {
  const offer = await loadOffer(req.params.token);
  if (!offer) return res.status(404).render('public/message', { title: 'Offer not found', heading: 'Offer not found', text: 'This link is invalid or the offer was withdrawn. Please contact HR.' });
  const expired = offer.status === 'sent' && offer.expiry_date && offer.expiry_date < U.ymd();
  offer.body = svc.signedOfferBody(offer);
  res.render('public/offer', { title: 'Offer Letter', offer, expired });
}));

router.get('/offer/:token/pdf', ah(async (req, res) => {
  const offer = await loadOffer(req.params.token);
  if (!offer || offer.status === 'withdrawn') return res.status(404).send('Offer not found');
  const p = await svc.offerPdf(offer);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${p.filename}"`);
  res.send(p.buffer);
}));

router.post('/offer/:token', ah(async (req, res) => {
  const offer = await loadOffer(req.params.token);
  if (!offer || offer.status !== 'sent') return res.redirect(`/offer/${req.params.token}`);
  if (offer.expiry_date && offer.expiry_date < U.ymd()) {
    flash(req, 'error', 'This offer has expired. Please contact HR.');
    return res.redirect(`/offer/${offer.token}`);
  }
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 45);
  if (req.body.action === 'accept') {
    const signature = U.str(req.body.signature, 150);
    if (!signature || !req.body.agree) {
      flash(req, 'error', 'Type your full name as signature and tick the confirmation box to accept.');
      return res.redirect(`/offer/${offer.token}`);
    }
    const emp = await svc.acceptOffer(offer, { signature, remarks: U.str(req.body.remarks, 1000), ip }, req);
    return res.render('public/message', {
      title: 'Offer accepted', heading: `Welcome aboard, ${offer.cand_name}!`,
      text: `Thank you for accepting the offer. Your Employee ID is ${emp.emp_code}. We have emailed you the onboarding form link — you can also open it now.`,
      link: `/onboard/${emp.onboarding_token}`, linkText: 'Start onboarding form',
    });
  }
  if (req.body.action === 'decline') {
    const remarks = U.str(req.body.remarks, 1000);
    await db.update('offers', { status: 'declined', responded_at: U.nowSql(), response_remarks: remarks || null, response_ip: ip }, offer.id);
    await db.update('candidates', { status: 'offer_declined', updated_at: U.nowSql() }, offer.candidate_id);
    await svc.logActivity(offer.candidate_id, null, `Offer declined online${remarks ? ': ' + remarks : ''}`);
    mailer.queueTemplate('hr_offer_response', await mailer.hrRecipients(), {
      candidate_name: offer.cand_name, designation: offer.designation, status: 'declined', remarks: remarks || '-', extra: '', link: `${svc.baseUrl(req)}/candidates/${offer.candidate_id}`,
    });
    return res.render('public/message', { title: 'Offer declined', heading: 'Your response has been recorded', text: 'Thank you for letting us know. We wish you the very best.' });
  }
  res.redirect(`/offer/${offer.token}`);
}));

/* ---------------- Onboarding form (new joiner fills details + documents) ---------------- */

const ONBOARD_DOCS = [
  ['photo', 'Passport size photo', true],
  ['pan_card', 'PAN card', true],
  ['aadhaar_card', 'Aadhaar card', true],
  ['education', 'Highest education certificate', true],
  ['experience', 'Previous experience / relieving letter', false],
  ['payslips', 'Last 3 months payslips', false],
  ['cheque', 'Cancelled cheque / passbook', true],
];

async function loadOnboarding(token) {
  if (!/^[a-f0-9]{32,64}$/.test(String(token))) return null;
  return db.row(`SELECT * FROM employees WHERE onboarding_token = ? AND status = 'onboarding'`, [token]);
}

router.get('/onboard/:token', ah(async (req, res) => {
  const emp = await loadOnboarding(req.params.token);
  if (!emp) return res.status(404).render('public/message', { title: 'Link invalid', heading: 'Onboarding link invalid', text: 'This link is invalid or your onboarding is already complete. Please contact HR.' });
  if (emp.onboarding_status !== 'pending') {
    return res.render('public/message', { title: 'Submitted', heading: 'Onboarding form submitted', text: `Thank you ${emp.full_name}. HR is verifying your details (Employee ID ${emp.emp_code}). You will receive your login details by email once verified.` });
  }
  const docs = await db.q("SELECT id, doc_type, original_name FROM files WHERE owner_type = 'employee' AND owner_id = ?", [emp.id]);
  res.render('public/onboard', { title: 'Onboarding Form', emp, docs, DOCS: ONBOARD_DOCS, old: req.session.oldOnboard || {} });
  delete req.session.oldOnboard;
}));

router.post('/onboard/:token', upload, ah(async (req, res) => {
  const emp = await loadOnboarding(req.params.token);
  if (!emp || emp.onboarding_status !== 'pending') return res.redirect(`/onboard/${req.params.token}`);
  const b = req.body;
  const d = {
    full_name: U.str(b.full_name, 150) || emp.full_name,
    phone: U.str(b.phone, 30), dob: U.dateOrNull(b.dob), gender: U.str(b.gender, 20), marital_status: U.str(b.marital_status, 20),
    father_name: U.str(b.father_name, 150), blood_group: U.str(b.blood_group, 5), nationality: U.str(b.nationality, 60) || 'Indian',
    current_address: U.str(b.current_address, 1000), permanent_address: U.str(b.permanent_address, 1000) || U.str(b.current_address, 1000),
    emergency_name: U.str(b.emergency_name, 150), emergency_relation: U.str(b.emergency_relation, 60), emergency_phone: U.str(b.emergency_phone, 30),
    pan: U.str(b.pan, 20).toUpperCase(), aadhaar: U.str(b.aadhaar, 20).replace(/\s/g, ''), uan: U.str(b.uan, 30), esi_no: U.str(b.esi_no, 30),
    bank_name: U.str(b.bank_name, 120), account_holder: U.str(b.account_holder, 150), bank_account: U.str(b.bank_account, 40).replace(/\s/g, ''),
    bank_ifsc: U.str(b.bank_ifsc, 20).toUpperCase(), qualification: U.str(b.qualification, 2000), prev_employment: U.str(b.prev_employment, 2000),
  };
  const errors = [];
  if (req.uploadError) errors.push(req.uploadError);
  if (!d.phone || !d.dob || !d.current_address) errors.push('Phone, date of birth and current address are required.');
  if (!d.emergency_name || !d.emergency_phone) errors.push('Emergency contact is required.');
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(d.pan)) errors.push('PAN must be in the format ABCDE1234F.');
  if (!/^\d{12}$/.test(d.aadhaar)) errors.push('Aadhaar must be 12 digits.');
  if (!d.bank_name || !d.bank_account || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(d.bank_ifsc)) errors.push('Bank name, account number and a valid IFSC (e.g. HDFC0001234) are required.');
  if (b.bank_account_confirm !== undefined && U.str(b.bank_account_confirm, 40).replace(/\s/g, '') !== d.bank_account) errors.push('Bank account numbers do not match.');

  const existing = await db.q("SELECT doc_type FROM files WHERE owner_type = 'employee' AND owner_id = ?", [emp.id]);
  const have = new Set(existing.map((x) => x.doc_type));
  for (const [field, label, required] of ONBOARD_DOCS) {
    if (required && !have.has(label) && !fileOf(req, field)) errors.push(`Please upload: ${label}.`);
  }
  if (!b.declaration) errors.push('Please accept the declaration.');

  // Save uploaded files even if validation fails, so the joiner doesn't have to upload again
  if (!req.uploadError) {
    for (const [field, label] of ONBOARD_DOCS) {
      const f = fileOf(req, field);
      if (f) {
        await db.q("DELETE FROM files WHERE owner_type = 'employee' AND owner_id = ? AND doc_type = ?", [emp.id, label]);
        await saveFile(f, 'employee', emp.id, label, 'employee');
      }
    }
  }
  if (errors.length) {
    errors.forEach((e) => flash(req, 'error', e));
    req.session.oldOnboard = d;
    return res.redirect(`/onboard/${emp.onboarding_token}`);
  }
  await db.update('employees', { ...d, onboarding_status: 'submitted', onboarding_submitted_at: U.nowSql(), updated_at: U.nowSql() }, emp.id);
  if (emp.candidate_id) await svc.logActivity(emp.candidate_id, null, 'Onboarding form submitted');
  mailer.queueTemplate('hr_onboarding_submitted', await mailer.hrRecipients(), {
    candidate_name: d.full_name, emp_code: emp.emp_code, link: `${svc.baseUrl(req)}/employees/${emp.id}?tab=onboarding`,
  });
  res.render('public/message', { title: 'Submitted', heading: 'Thank you! Your onboarding form is submitted.', text: `HR will verify your documents. Your Employee ID is ${emp.emp_code}. Login details will be emailed to you after verification.` });
}));

module.exports = router;
module.exports.ONBOARD_DOCS = ONBOARD_DOCS;
