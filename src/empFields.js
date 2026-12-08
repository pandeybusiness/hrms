'use strict';
// Employee export: every column HR can pick, grouped for the field picker.
const U = require('./util');

const d = (v) => (v ? U.fdate(v) : '');
const age = (dob) => {
  if (!dob) return '';
  const b = U.parseDate(String(dob)), n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n.getMonth() < b.getMonth() || (n.getMonth() === b.getMonth() && n.getDate() < b.getDate())) a--;
  return a;
};
const num = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));
const yn = (v) => (Number(v) ? 'Yes' : 'No');

const FIELDS = [
  // Basic
  ['emp_code', 'Employee ID', 'Basic', (e) => e.emp_code],
  ['full_name', 'Full name', 'Basic', (e) => e.full_name],
  ['first_name', 'First name', 'Basic', (e) => String(e.full_name || '').split(' ')[0]],
  ['status', 'Status', 'Basic', (e) => e.status],
  // Job
  ['designation', 'Designation', 'Job', (e) => e.designation || ''],
  ['dept', 'Department', 'Job', (e) => e.dept || ''],
  ['reporting_to', 'Reporting to', 'Job', (e) => e.reporting_to || ''],
  ['employment_type', 'Employment type', 'Job', (e) => e.employment_type || ''],
  ['work_location', 'Work location', 'Job', (e) => e.work_location || ''],
  ['date_of_joining', 'Date of joining', 'Job', (e) => d(e.date_of_joining)],
  ['exit_date', 'Exit date', 'Job', (e) => d(e.exit_date)],
  ['login', 'Has login', 'Job', (e) => (e.user_id ? 'Yes' : 'No')],
  // Contact
  ['email', 'Official email', 'Contact', (e) => e.email || ''],
  ['personal_email', 'Personal email', 'Contact', (e) => e.personal_email || ''],
  ['phone', 'Mobile', 'Contact', (e) => e.phone || ''],
  ['current_address', 'Current address', 'Contact', (e) => e.current_address || ''],
  ['permanent_address', 'Permanent address', 'Contact', (e) => e.permanent_address || ''],
  ['emergency_name', 'Emergency contact name', 'Contact', (e) => e.emergency_name || ''],
  ['emergency_relation', 'Emergency contact relation', 'Contact', (e) => e.emergency_relation || ''],
  ['emergency_phone', 'Emergency contact phone', 'Contact', (e) => e.emergency_phone || ''],
  // Personal
  ['dob', 'Date of birth', 'Personal', (e) => d(e.dob)],
  ['age', 'Age', 'Personal', (e) => age(e.dob)],
  ['gender', 'Gender', 'Personal', (e) => e.gender || ''],
  ['blood_group', 'Blood group', 'Personal', (e) => e.blood_group || ''],
  ['marital_status', 'Marital status', 'Personal', (e) => e.marital_status || ''],
  ['father_name', "Father's name", 'Personal', (e) => e.father_name || ''],
  ['nationality', 'Nationality', 'Personal', (e) => e.nationality || ''],
  ['qualification', 'Qualification', 'Personal', (e) => e.qualification || ''],
  ['photo_file', 'Photo file name', 'Personal', (e) => (e.photo_id ? `${e.emp_code}.${e.photo_ext}` : '')],
  ['has_photo', 'Photo uploaded', 'Personal', (e) => (e.photo_id ? 'Yes' : 'No')],
  // Statutory
  ['pan', 'PAN', 'Statutory & bank', (e) => e.pan || ''],
  ['aadhaar', 'Aadhaar', 'Statutory & bank', (e) => e.aadhaar || ''],
  ['uan', 'UAN', 'Statutory & bank', (e) => e.uan || ''],
  ['esi_no', 'ESI number', 'Statutory & bank', (e) => e.esi_no || ''],
  ['bank_name', 'Bank name', 'Statutory & bank', (e) => e.bank_name || ''],
  ['account_holder', 'Account holder', 'Statutory & bank', (e) => e.account_holder || ''],
  ['bank_account', 'Account number', 'Statutory & bank', (e) => (e.bank_account ? String(e.bank_account) : '')],
  ['bank_ifsc', 'IFSC', 'Statutory & bank', (e) => String(e.bank_ifsc || '').toUpperCase()],
  // Salary
  ['ctc_annual', 'Annual CTC', 'Salary', (e) => num(e.ctc_annual)],
  ['ctc_monthly', 'Monthly CTC', 'Salary', (e) => (e.ctc_annual ? U.round2(e.ctc_annual / 12) : '')],
  ['basic', 'Basic (monthly)', 'Salary', (e) => num(e.basic)],
  ['hra', 'HRA (monthly)', 'Salary', (e) => num(e.hra)],
  ['gross', 'Gross (monthly)', 'Salary', (e) => (e.basic === null || e.basic === undefined ? '' : U.round2(['basic', 'hra', 'conveyance', 'medical', 'special'].reduce((a, k) => a + Number(e[k] || 0), 0)))],
  ['pf_applicable', 'PF applicable', 'Salary', (e) => (e.basic === null || e.basic === undefined ? '' : yn(e.pf_applicable))],
  ['esi_applicable', 'ESI applicable', 'Salary', (e) => (e.basic === null || e.basic === undefined ? '' : yn(e.esi_applicable))],
].map(([key, label, group, get]) => ({ key, label, group, get }));

const PRESETS = {
  idcard: ['emp_code', 'full_name', 'designation', 'dept', 'phone', 'blood_group', 'date_of_joining', 'emergency_phone', 'photo_file'],
  basic: ['emp_code', 'full_name', 'designation', 'dept', 'email', 'phone', 'date_of_joining', 'status'],
  bank: ['emp_code', 'full_name', 'pan', 'uan', 'bank_name', 'account_holder', 'bank_account', 'bank_ifsc', 'ctc_annual'],
};

module.exports = { FIELDS, PRESETS };
