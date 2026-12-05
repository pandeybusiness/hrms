'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const { payslipPdf } = require('../pdf');
const { ah, STAFF } = require('../middleware');

async function loadSlip(id) {
  return db.row(
    `SELECT p.*, r.month, r.status run_status, e.full_name, e.emp_code, e.designation, e.date_of_joining, e.pan, e.uan, e.esi_no,
            e.bank_name, e.bank_account, d.name dept
     FROM payslips p JOIN payroll_runs r ON r.id = p.run_id JOIN employees e ON e.id = p.employee_id
     LEFT JOIN departments d ON d.id = e.department_id WHERE p.id = ?`, [id]
  );
}
const canSee = (p, u) => p && (STAFF.includes(u.role) || (p.employee_id === u.employee_id && p.run_status === 'finalized'));
const fileName = (p) => `Payslip_${p.month}_${String(p.full_name).replace(/[^A-Za-z0-9]+/g, '_')}.pdf`;

/** Payslip PDF download. Staff: any. Employee: own payslip from a finalized run. */
router.get('/payslips/:id.pdf', ah(async (req, res) => {
  const p = await loadSlip(req.params.id);
  if (!canSee(p, req.session.user)) return res.status(404).render('error', { title: 'Not found', message: 'Payslip not found.' });
  const buf = await payslipPdf(p, U);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `${req.query.dl ? 'attachment' : 'inline'}; filename="${fileName(p)}"`);
  res.send(buf);
}));

/** Printable payslip page. */
router.get('/payslips/:id', ah(async (req, res) => {
  const p = await loadSlip(req.params.id);
  if (!canSee(p, req.session.user)) return res.status(404).render('error', { title: 'Not found', message: 'Payslip not found.' });
  res.render('payroll/payslip', { title: `Payslip ${p.month}`, p });
}));

module.exports = router;
module.exports.loadSlip = loadSlip;
module.exports.fileName = fileName;
