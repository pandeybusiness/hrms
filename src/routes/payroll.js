'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const mailer = require('../mailer');
const svc = require('../services');
const { payslipPdf } = require('../pdf');
const payslipRoute = require('./payslip');
const { ah, flash } = require('../middleware');
const settings = require('../settings');
const xlsx = require('../xlsx');

router.get('/payroll', ah(async (req, res) => {
  const runs = await db.q(
    `SELECT r.*, COUNT(p.id) emps, COALESCE(SUM(p.gross),0) gross, COALESCE(SUM(p.net_pay),0) net, COALESCE(SUM(p.total_deductions),0) ded
     FROM payroll_runs r LEFT JOIN payslips p ON p.run_id = r.id GROUP BY r.id ORDER BY r.month DESC`
  );
  const noStructure = await db.q(
    "SELECT e.id, e.emp_code, e.full_name FROM employees e LEFT JOIN salary_structures s ON s.employee_id = e.id WHERE e.status = 'active' AND s.employee_id IS NULL"
  );
  const d = new Date();
  d.setMonth(d.getMonth() - (d.getDate() < 20 ? 1 : 0));
  res.render('payroll/list', { title: 'Payroll', runs, noStructure, defaultMonth: U.ymd(d).slice(0, 7) });
}));

router.post('/payroll', ah(async (req, res) => {
  const month = String(req.body.month || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) { flash(req, 'error', 'Select a valid month.'); return res.redirect('/payroll'); }
  const ex = await db.row('SELECT id FROM payroll_runs WHERE month = ?', [month]);
  if (ex) { flash(req, 'error', `Payroll for ${U.monthLabel(month)} already exists.`); return res.redirect(`/payroll/${ex.id}`); }
  const id = await db.insert('payroll_runs', { month, status: 'draft', created_by: req.session.user.id });
  const n = await svc.generateRun({ id, month });
  flash(req, 'success', `Payroll draft created for ${U.monthLabel(month)} with ${n} employee(s). LOP was taken from attendance — review and adjust before finalizing.`);
  res.redirect(`/payroll/${id}`);
}));

/* ---------- Loans, advances, arrears & one-time pay items ---------- */
router.get('/payroll/adjustments', ah(async (req, res) => {
  const status = ['active', 'closed', 'cancelled', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const kind = svc.PAY_KINDS[req.query.kind] ? req.query.kind : '';
  const where = [];
  const p = [];
  if (status !== 'all') { where.push('i.status = ?'); p.push(status); }
  if (kind) { where.push('i.kind = ?'); p.push(kind); }
  const items = await db.q(
    `SELECT i.*, e.full_name, e.emp_code,
       (SELECT COALESCE(SUM(l.amount), 0) FROM pay_item_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.item_id = i.id AND r.status = 'finalized') done,
       (SELECT COALESCE(SUM(l.amount), 0) FROM pay_item_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.item_id = i.id AND r.status = 'draft') draft
     FROM pay_items i JOIN employees e ON e.id = i.employee_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.status = 'active' DESC, i.created_at DESC`, p
  );
  const loanOut = Number(await db.val(
    `SELECT COALESCE(SUM(i.amount - (SELECT COALESCE(SUM(l.amount), 0) FROM pay_item_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.item_id = i.id AND r.status = 'finalized')), 0)
     FROM pay_items i WHERE i.status = 'active' AND i.kind IN ('loan','advance')`
  ));
  const employees = await db.q("SELECT id, emp_code, full_name FROM employees WHERE status IN ('active','onboarding') ORDER BY full_name");
  const d = new Date();
  res.render('payroll/adjustments', {
    title: 'Loans & Adjustments', items, status, kind, KINDS: svc.PAY_KINDS, employees, loanOut,
    month: U.ymd(d).slice(0, 7), openNew: req.query.new === '1', preEmp: U.intOrNull(req.query.emp),
  });
}));

router.post('/payroll/adjustments', ah(async (req, res) => {
  const b = req.body;
  const k = svc.PAY_KINDS[b.kind];
  const emp = await db.row('SELECT id, full_name FROM employees WHERE id = ?', [U.intOrNull(b.employee_id)]);
  const amount = U.round2(Math.abs(Number(b.amount) || 0));
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(b.start_month || '') ? b.start_month : null;
  if (!k || !emp || !amount || !month) { flash(req, 'error', 'Choose the employee, type, amount and month.'); return res.redirect('/payroll/adjustments?new=1'); }
  let emi = null;
  if (k.emi) {
    emi = U.round2(Math.abs(Number(b.emi) || 0));
    const n = parseInt(b.months, 10);
    if (!emi && n > 0) emi = U.round2(Math.ceil((amount / n) * 100) / 100);
    if (!emi || emi > amount) emi = amount;
  }
  await db.insert('pay_items', {
    employee_id: emp.id, kind: b.kind, label: U.str(b.label, 120) || null, amount, emi, start_month: month,
    note: U.str(b.note, 255) || null, created_by: req.session.user.name,
  });
  const draft = await db.row("SELECT id FROM payroll_runs WHERE month = ? AND status = 'draft'", [month]);
  flash(req, 'success', `${k.label} of ${U.money(amount)} added for ${emp.full_name}${k.emi ? ` – ${U.money(emi)} a month from ${U.monthLabel(month)}` : ` in ${U.monthLabel(month)} payroll`}.`
    + (draft ? ' Click "Refresh from attendance" on that draft payroll to apply it.' : ''));
  res.redirect('/payroll/adjustments');
}));

router.post('/payroll/adjustments/:id/cancel', ah(async (req, res) => {
  const it = await db.row("SELECT * FROM pay_items WHERE id = ? AND status = 'active'", [req.params.id]);
  if (it) {
    await db.q("UPDATE pay_items SET status = 'cancelled' WHERE id = ?", [it.id]);
    flash(req, 'success', 'Stopped. Already finalized EMIs stay as they are; refresh any draft payroll to remove it there.');
  }
  res.redirect('/payroll/adjustments');
}));

router.post('/payroll/adjustments/:id/delete', ah(async (req, res) => {
  const it = await db.row('SELECT * FROM pay_items WHERE id = ?', [req.params.id]);
  if (it) {
    const used = Number(await db.val("SELECT COUNT(*) FROM pay_item_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.item_id = ? AND r.status = 'finalized'", [it.id]));
    if (used) { flash(req, 'error', 'This item is already part of a finalized payroll – stop it instead of deleting.'); return res.redirect('/payroll/adjustments'); }
    await db.q('DELETE FROM pay_item_lines WHERE item_id = ?', [it.id]);
    await db.q('DELETE FROM pay_items WHERE id = ?', [it.id]);
    flash(req, 'success', 'Deleted. Refresh any draft payroll to update it.');
  }
  res.redirect('/payroll/adjustments');
}));

async function loadRun(id) {
  return db.row('SELECT * FROM payroll_runs WHERE id = ?', [id]);
}
async function slipsOf(runId) {
  return db.q(
    `SELECT p.*, e.emp_code, e.full_name, e.designation, e.bank_name, e.bank_account, e.bank_ifsc, e.account_holder, e.email, e.personal_email, d.name dept
     FROM payslips p JOIN employees e ON e.id = p.employee_id LEFT JOIN departments d ON d.id = e.department_id WHERE p.run_id = ? ORDER BY e.emp_code`, [runId]
  );
}

router.get('/payroll/:id', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (!run) return res.redirect('/payroll');
  const slips = await slipsOf(run.id);
  const totals = {};
  for (const k of ['gross', 'pf_employee', 'esi_employee', 'professional_tax', 'tds', 'other_deductions', 'total_deductions', 'net_pay', 'pf_employer', 'esi_employer']) {
    totals[k] = slips.reduce((a, s) => a + Number(s[k]), 0);
  }
  res.render('payroll/run', { title: `Payroll – ${U.monthLabel(run.month)}`, run, slips, totals });
}));

router.post('/payroll/:id/save', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (!run || run.status !== 'draft') return res.redirect(`/payroll/${req.params.id}`);
  const slips = await db.q(
    `SELECT p.id, p.employee_id, s.* FROM payslips p JOIN salary_structures s ON s.employee_id = p.employee_id WHERE p.run_id = ?`, [run.id]
  );
  const b = req.body;
  for (const sl of slips) {
    const pid = 'p' + sl.id; // non-numeric form keys so qs keeps them as object keys
    const dim = U.daysInMonth(run.month);
    const lop = Math.min(dim, Math.max(0, Number(b.lop?.[pid] ?? 0) || 0));
    const slip = await svc.computeSlip(sl, run.month, {
      lop, otherEarnings: Number(b.oe?.[pid] || 0), otherDeductions: Number(b.od?.[pid] || 0), tds: Number(b.tds?.[pid] || 0),
    });
    await db.update('payslips', { ...slip, remarks: U.str(b.rm?.[pid], 255) || null }, sl.id);
  }
  flash(req, 'success', 'Payroll recalculated.');
  res.redirect(`/payroll/${run.id}`);
}));

router.post('/payroll/:id/refresh', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (run && run.status === 'draft') {
    const n = await svc.generateRun(run, { refreshLop: true });
    flash(req, 'success', `Refreshed ${n} payslip(s) from latest attendance and salary structures.`);
  }
  res.redirect(`/payroll/${req.params.id}`);
}));

router.post('/payroll/:id/remove/:pid', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (run && run.status === 'draft') {
    const sl = await db.row('SELECT employee_id FROM payslips WHERE id = ? AND run_id = ?', [req.params.pid, run.id]);
    if (sl) await db.q('DELETE FROM pay_item_lines WHERE run_id = ? AND employee_id = ?', [run.id, sl.employee_id]);
    await db.q('DELETE FROM payslips WHERE id = ? AND run_id = ?', [req.params.pid, run.id]);
  }
  res.redirect(`/payroll/${req.params.id}`);
}));

/** Salary hold: the payslip stays in the run, but is left out of the bank transfer sheet and the payslip emails. */
router.post('/payroll/:id/hold/:pid', ah(async (req, res) => {
  const sl = await db.row('SELECT p.id, p.on_hold, e.full_name FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE p.id = ? AND p.run_id = ?', [req.params.pid, req.params.id]);
  if (sl) {
    const hold = sl.on_hold ? 0 : 1;
    await db.update('payslips', { on_hold: hold, hold_note: hold ? U.str(req.body.note, 255) || null : null }, sl.id);
    flash(req, 'success', hold ? `Salary of ${sl.full_name} is on hold – not in the bank sheet or payslip emails.` : `Salary of ${sl.full_name} released.`);
  }
  res.redirect(`/payroll/${req.params.id}`);
}));

router.post('/payroll/:id/finalize', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (run && run.status === 'draft') {
    await db.update('payroll_runs', { status: 'finalized', finalized_at: U.nowSql() }, run.id);
    await svc.settlePayItems(run.id);
    flash(req, 'success', 'Payroll finalized. Payslips are now visible to employees; loan EMIs and one-time items are marked as recovered / paid.');
  }
  res.redirect(`/payroll/${req.params.id}`);
}));

router.post('/payroll/:id/reopen', ah(async (req, res) => {
  if (req.session.user.role !== 'admin') { flash(req, 'error', 'Only admin can re-open a finalized payroll.'); return res.redirect(`/payroll/${req.params.id}`); }
  await db.q("UPDATE payroll_runs SET status = 'draft', finalized_at = NULL WHERE id = ?", [req.params.id]);
  await svc.unsettlePayItems(req.params.id);
  flash(req, 'success', 'Payroll re-opened as draft.');
  res.redirect(`/payroll/${req.params.id}`);
}));

router.post('/payroll/:id/delete', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (run && run.status === 'draft') {
    await db.q('DELETE FROM payslips WHERE run_id = ?', [run.id]);
    await db.q('DELETE FROM pay_item_lines WHERE run_id = ?', [run.id]);
    await db.q('DELETE FROM payroll_runs WHERE id = ?', [run.id]);
    flash(req, 'success', 'Draft payroll deleted.');
  }
  res.redirect('/payroll');
}));

router.post('/payroll/:id/email', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (!run || run.status !== 'finalized') { flash(req, 'error', 'Finalize payroll before emailing payslips.'); return res.redirect(`/payroll/${req.params.id}`); }
  const slips = await slipsOf(run.id);
  let ok = 0, fail = 0;
  let held = 0;
  for (const s of slips) {
    if (s.on_hold) { held++; continue; }
    const to = s.email || s.personal_email;
    if (!U.isEmail(to)) { fail++; continue; }
    let attachments;
    try {
      const full = await payslipRoute.loadSlip(s.id);
      attachments = [{ filename: payslipRoute.fileName(full), content: await payslipPdf(full, U), contentType: 'application/pdf' }];
    } catch (e) { console.error('payslip pdf', e.message); }
    const r = await mailer.sendTemplate('payslip', to, {
      employee_name: s.full_name, month: U.monthLabel(run.month), net_pay: U.money(s.net_pay), payslip_link: `${svc.baseUrl(req)}/payslips/${s.id}`,
    }, { attachments });
    if (r.ok) { ok++; await db.update('payslips', { emailed_at: U.nowSql() }, s.id); } else fail++;
  }
  flash(req, fail ? 'warning' : 'success', `Payslip emails: ${ok} sent, ${fail} failed${held ? `, ${held} on hold (not sent)` : ''}. See Email Log for details.`);
  res.redirect(`/payroll/${run.id}`);
}));

const csvCell = (v) => {
  const s = String(v ?? '');
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

router.get('/payroll/:id/export', ah(async (req, res) => {
  const run = await loadRun(req.params.id);
  if (!run) return res.redirect('/payroll');
  const slips = await slipsOf(run.id);
  const bank = req.query.type === 'bank';
  const asCsv = req.query.format === 'csv';
  const st = await settings.all();
  const mon = U.monthLabel(run.month);
  const narration = `Salary ${mon}`.slice(0, 30);
  let head, rows, widths;
  if (bank) {
    const coIfsc = String(st.company_bank_ifsc || '').slice(0, 4).toUpperCase();
    const pay = slips.filter((s) => Number(s.net_pay) > 0 && !s.on_hold); // held salaries are paid later
    head = ['Sr No', 'Emp Code', 'Beneficiary Name', 'Bank Name', 'Account Number', 'IFSC', 'Amount', 'Payment Mode', 'Narration', 'Debit Account', 'Email', 'Remarks'];
    rows = pay.map((s, i) => {
      const ifsc = String(s.bank_ifsc || '').trim().toUpperCase();
      const acct = String(s.bank_account || '').replace(/\s+/g, '');
      const miss = [!acct && 'account number missing', !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) && (ifsc ? 'IFSC looks wrong' : 'IFSC missing')].filter(Boolean).join(', ');
      const mode = coIfsc && ifsc.slice(0, 4) === coIfsc ? 'IFT' : Number(s.net_pay) >= 200000 ? 'RTGS' : 'NEFT';
      return [i + 1, s.emp_code, String(s.account_holder || s.full_name).toUpperCase(), s.bank_name || '', acct, ifsc, Number(s.net_pay), mode, narration,
        st.company_bank_account || '', s.email || s.personal_email || '', miss];
    });
    rows.push(['', '', '', '', '', 'TOTAL', U.round2(pay.reduce((a, s) => a + Number(s.net_pay), 0)), '', '', '', '', `${pay.length} payment(s)`]);
    widths = [7, 11, 30, 22, 20, 14, 12, 12, 18, 20, 28, 30];
  } else {
    head = ['Emp Code', 'Name', 'Department', 'Designation', 'Days', 'LOP', 'Paid Days', 'LOP details', 'Loans / items', 'On hold', 'Basic', 'HRA', 'Conveyance', 'Medical', 'Special', 'Other Earnings', 'Gross', 'PF', 'ESI', 'PT', 'TDS', 'Other Deductions', 'Total Deductions', 'Net Pay', 'PF (Employer)', 'ESI (Employer)', 'Bank', 'Account No', 'IFSC'];
    rows = slips.map((s) => [s.emp_code, s.full_name, s.dept || '', s.designation || '', ...[s.days_in_month, s.lop_days, s.paid_days].map(Number), s.lop_note || '', s.auto_note || '', s.on_hold ? 'Yes' + (s.hold_note ? ' – ' + s.hold_note : '') : '',
      ...[s.basic, s.hra, s.conveyance, s.medical, s.special, s.other_earnings, s.gross, s.pf_employee, s.esi_employee, s.professional_tax, s.tds, s.other_deductions, s.total_deductions, s.net_pay, s.pf_employer, s.esi_employer].map(Number),
      s.bank_name || '', String(s.bank_account || ''), String(s.bank_ifsc || '').toUpperCase()]);
    widths = [11, 26, 16, 20, 6, 6, 9, 30, 30, 12, ...Array(16).fill(11), 20, 20, 14];
  }
  const fname = `${bank ? 'bank-transfer' : 'payroll'}-${run.month}`;
  if (!asCsv) return xlsx.send(res, `${fname}.xlsx`, [{ name: bank ? `Salary ${run.month}` : `Payroll ${run.month}`, rows: [head, ...rows], widths }]);
  const lines = [head, ...rows].map((r) => r.map(csvCell).join(','));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${fname}.csv"`);
  res.send('﻿' + lines.join('\r\n'));
}));

module.exports = router;
