'use strict';
const router = require('express').Router();
const db = require('../db');
const { ah, STAFF } = require('../middleware');

/** Printable payslip. Staff: any. Employee: own payslip from a finalized run. */
router.get('/payslips/:id', ah(async (req, res) => {
  const p = await db.row(
    `SELECT p.*, r.month, r.status run_status, e.full_name, e.emp_code, e.designation, e.date_of_joining, e.pan, e.uan, e.esi_no,
            e.bank_name, e.bank_account, d.name dept
     FROM payslips p JOIN payroll_runs r ON r.id = p.run_id JOIN employees e ON e.id = p.employee_id
     LEFT JOIN departments d ON d.id = e.department_id WHERE p.id = ?`, [req.params.id]
  );
  const u = req.session.user;
  if (!p || (!STAFF.includes(u.role) && (p.employee_id !== u.employee_id || p.run_status !== 'finalized'))) {
    return res.status(404).render('error', { title: 'Not found', message: 'Payslip not found.' });
  }
  res.render('payroll/payslip', { title: `Payslip ${p.month}`, p });
}));

module.exports = router;
