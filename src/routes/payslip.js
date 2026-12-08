'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const { payslipPdf } = require('../pdf');
const { ah, STAFF } = require('../middleware');

const KIND_LABEL = { loan: 'Loan EMI', advance: 'Advance recovery', arrear: 'Arrear', bonus: 'Bonus', incentive: 'Incentive', reimbursement: 'Reimbursement', deduction: 'Deduction' };
const DED_KINDS = ['loan', 'advance', 'deduction'];

async function loadSlip(id) {
  const p = await db.row(
    `SELECT p.*, r.month, r.status run_status, e.full_name, e.emp_code, e.designation, e.date_of_joining, e.pan, e.uan, e.esi_no,
            e.bank_name, e.bank_account, d.name dept
     FROM payslips p JOIN payroll_runs r ON r.id = p.run_id JOIN employees e ON e.id = p.employee_id
     LEFT JOIN departments d ON d.id = e.department_id WHERE p.id = ?`, [id]
  );
  if (!p) return p;
  // loans / arrears / bonus etc. shown as their own payslip lines; "Other" keeps only the manual part
  const lines = await db.q('SELECT l.amount, i.kind, i.label FROM pay_item_lines l JOIN pay_items i ON i.id = l.item_id WHERE l.run_id = ? AND l.employee_id = ? ORDER BY l.id', [p.run_id, p.employee_id]);
  p.earnItems = lines.filter((l) => !DED_KINDS.includes(l.kind)).map((l) => [l.label || KIND_LABEL[l.kind] || 'Other', Number(l.amount)]);
  p.dedItems = lines.filter((l) => DED_KINDS.includes(l.kind)).map((l) => [l.label ? `${KIND_LABEL[l.kind]} – ${l.label}` : KIND_LABEL[l.kind], Number(l.amount)]);
  const ae = p.earnItems.reduce((a, x) => a + x[1], 0), ad = p.dedItems.reduce((a, x) => a + x[1], 0);
  p.otherEarnManual = Math.round((Number(p.other_earnings) - ae) * 100) / 100;
  p.otherDedManual = Math.round((Number(p.other_deductions) - ad) * 100) / 100;
  return p;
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
