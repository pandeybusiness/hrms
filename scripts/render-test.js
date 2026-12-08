'use strict';
// Renders every main view with sample data to catch template runtime errors (no DB needed).
const path = require('path');
const ejs = require('ejs');
const U = require('../src/util');
const { DEFAULT_SETTINGS } = require('../src/schema');
const mailer = require('../src/mailer');

const V = (f) => path.join(__dirname, '..', 'views', f);
const admin = { id: 1, name: 'Admin', email: 'a@x.com', role: 'admin', employee_id: 5 };
const base = (extra = {}) => ({
  s: { ...DEFAULT_SETTINGS }, u: U, user: admin, isStaff: true, path: '/', query: {}, csrf: 'x', csrfField: '', flash: [{ type: 'success', msg: 'ok' }],
  navCounts: { leaves: 2, onboarding: 1, applied: 3 }, title: 'T', baseUrl: 'https://hrms.custin.in', ...extra,
});
const cand = { id: 1, name: 'Ravi Kumar', email: 'r@x.com', phone: '9', status: 'interview', job_title: 'Dev', job_id: 1, experience_years: 3, expected_ctc: 600000, current_ctc: 400000, source: 'careers', created_at: '2026-12-01 10:00:00', resume_file_id: 3 };
const emp = { id: 5, emp_code: 'CUS0001', full_name: 'Ravi Kumar', status: 'onboarding', onboarding_status: 'submitted', designation: 'Dev', dept: 'Engineering', date_of_joining: '2026-12-15', onboarding_token: 'ab', email: 'r@custin.in', bank_account: '123456789', onboarding_submitted_at: '2026-12-03 10:00:00', check_in: null };
const slip = { id: 1, employee_id: 5, emp_code: 'CUS0001', full_name: 'Ravi', designation: 'Dev', days_in_month: 30, lop_days: 1, paid_days: 29, basic: 1, hra: 1, conveyance: 1, medical: 1, special: 1, other_earnings: 0, gross: 5, pf_employee: 1, esi_employee: 0, professional_tax: 200, tds: 0, other_deductions: 0, total_deductions: 201, net_pay: 100, pf_employer: 1, esi_employer: 0, month: '2026-11', run_status: 'finalized', emailed_at: null };
const types = [{ id: 1, name: 'Casual', code: 'CL', annual_quota: 12, is_paid: 1, active: 1, used: 1, pending: 0, balance: 11 }];
const REG_STATUS = { present: 'Present', on_duty: 'On duty', wfh: 'WFH', half_day: 'Half day' };
const REGS = [{ id: 1, employee_id: 1, full_name: 'R', emp_code: 'C1', manager_name: 'M', att_date: '2026-12-03', req_in: '10:00:00', req_out: '19:00:00', req_status: 'present', reason: 'Forgot', prev_status: 'absent', prev_in: null, prev_out: null, status: 'pending_manager', created_at: '2026-12-04 10:00:00' }, { id: 2, employee_id: 1, full_name: 'R', emp_code: 'C1', att_date: '2026-12-02', req_status: 'wfh', reason: 'x', status: 'approved', manager_note: 'ok', review_note: 'fine', reviewer: 'HR', manager_at: '2026-12-03', created_at: '2026-12-03' }];
const RULES = { shiftStart: 600, grace: 15, latePerHalf: 3, unmarkedAbsent: true, fullMin: 480, halfMin: 240 };
const MSUM = (() => { const days = {}; for (let d = 1; d <= 31; d++) days[d] = { st: d % 7 === 0 ? 'week_off' : d === 3 ? 'unmarked' : 'present', late: d === 2 ? 12 : 0, in: '10:12', out: '19:00' }; return { days, present: 20, absent: 1, half_day: 1, wfh: 0, leave: 1, lwp: 0, holiday: 0, week_off: 4, unmarked: 1, late: 1, outside: 0, work_min: 9000, latePenalty: 0, unmarkedLop: 1, lop: 2.5, note: 'Absent 1', paidDays: 28.5 }; })();
const LT = { pending: 'Waiting for HR', pending_manager: 'With manager', balances: 'Balances', all: 'All' };
const providers = { hostinger: { label: 'H', host: 'h', port: '465', secure: 'ssl', help: 'x' }, custom: { label: 'C', host: '', port: '587', secure: 'tls', help: 'y' } };
const templates = {};
Object.keys(mailer.TEMPLATES).forEach((k) => { templates[k] = { ...mailer.TEMPLATES[k] }; });

const cases = [
  ['login.ejs', {}], ['setup.ejs', {}], ['error.ejs', { message: 'm' }], ['error.ejs', { message: 'm', user: null }],
  ['profile.ejs', { emp }], ['profile.ejs', { emp: null }],
  ['dashboard.ejs', { stats: { openJobs: 1, pipeline: 2, interviewsToday: 0, offersPending: 1, onboarding: 1, employees: 4, leavesPending: 0, presentToday: 3 }, funnel: [{ key: 'applied', label: 'Applied', count: 2 }], upcoming: [{ candidate_id: 1, cand_name: 'R', scheduled_at: '2026-12-05 11:00:00', round_name: 'HR', mode: 'Phone' }], recent: [cand], onboarding: [emp], todo: [{ n: 3, t: 'New application(s)', d: 'Review', href: '/pipeline', btn: 'Review', icon: 'users' }, { n: 0, t: 'x', d: 'y', href: '/', btn: 'b', icon: 'file' }] }],
  ['dashboard_emp.ejs', { emp, today: { status: 'present', check_in: '09:30:00', check_out: null }, balances: types, slips: [slip], holidays: [{ hdate: '2026-12-25', name: 'Xmas' }] }],
  ['jobs/list.ejs', { jobs: [{ id: 1, title: 'Dev', status: 'open', total: 2, new_count: 1, hired: 0, openings: 1, created_at: '2026-12-01' }], status: null }],
  ['jobs/form.ejs', { job: { status: 'open' }, departments: [{ id: 1, name: 'Eng' }] }],
  ['candidates/list.ejs', { candidates: [cand], counts: { applied: 1 }, jobs: [{ id: 1, title: 'Dev', status: 'open' }] }],
  ['candidates/form.ejs', { c: {}, jobs: [] }],
  ['candidates/view.ejs', { c: cand, interviews: [{ id: 1, round_name: 'HR', scheduled_at: '2026-12-05 11:00:00', duration_min: 30, mode: 'Phone', status: 'completed', result: 'pass', rating: 4, feedback: 'good' }, { id: 2, round_name: 'Tech', scheduled_at: '2026-12-06 11:00:00', duration_min: 30, mode: 'Phone', status: 'scheduled', result: 'pending' }], offers: [{ id: 1, designation: 'Dev', ctc_annual: 600000, joining_date: '2026-12-15', status: 'sent' }], activity: [{ action: 'x', created_at: '2026-12-01 10:00:00', user_name: 'A' }], employee: { id: 5, emp_code: 'CUS0001', status: 'onboarding' }, jobs: [], staff: [{ name: 'A', email: 'a@x' }] }],
  ['interviews/list.ejs', { interviews: [{ id: 1, candidate_id: 1, cand_name: 'R', scheduled_at: '2026-12-05 11:00:00', round_name: 'HR', mode: 'Phone', status: 'scheduled', result: 'pending' }], when: 'upcoming' }],
  ['offers/list.ejs', { offers: [{ id: 1, candidate_id: 1, cand_name: 'R', designation: 'Dev', ctc_annual: 1, joining_date: '2026-12-15', status: 'sent' }], st: null }],
  ['offers/form.ejs', { offer: { body: '<p>hi</p>', candidate_id: 1, template_id: 2 }, cand, departments: [], templates: [{ id: 2, name: 'ATL' }], autoTpl: { id: 2, name: 'ATL' }, designations: [{ name: 'TL (Team Leader)', department_id: 1 }] }],
  ['offers/form.ejs', { offer: { candidate_id: 1 }, cand, departments: [], templates: [], autoTpl: null }],
  ['offer_template.ejs', { t: { active: 1 }, PLACEHOLDERS: ['a'] }],
  ['offer_template.ejs', { t: { id: 1, name: 'ATL', match_keywords: 'atl, team lead', body: '<p>x</p>', active: 1, is_default: 0 }, PLACEHOLDERS: ['a'] }],
  ['bulk/form.ejs', { jobs: [{ id: 1, title: 'Dev' }], text: '', opts: { job_id: null, status: 'applied', source: 'bulk' } }],
  ['bulk/form.ejs', { jobs: [], text: 'a', hasHeader: true, opts: { job_id: 1, status: 'applied', source: 'bulk' }, rows: [{ name: 'R', email: 'r@x.com', phone: '1', job: { id: 1, title: 'Dev' }, experience: 2, expected_ctc: 300000, errors: [], warnings: ['w'] }, { name: 'S', errors: ['Name missing'], warnings: [] }] }],
  ['offers/view.ejs', { offer: { id: 1, cand_name: 'R', designation: 'D', ctc_annual: 1, status: 'accepted', body: '<p>x</p>', signature_name: 'R', responded_at: '2026-12-02 10:00:00' }, emp: { id: 5, emp_code: 'C' }, link: 'http://x' }],
  ['public/careers.ejs', { user: null, jobs: [{ id: 1, title: 'Dev', dept: 'Eng', location: 'Noida' }] }],
  ['public/job.ejs', { user: null, job: { id: 1, title: 'Dev', openings: 1, description: 'desc' }, old: {} }],
  ['public/message.ejs', { user: null, heading: 'h', text: 't' }],
  ['public/offer.ejs', { user: null, offer: { status: 'sent', token: 'ab', body: '<p>x</p>', cand_name: 'R', expiry_date: '2026-12-10' }, expired: false }],
  ['public/offer.ejs', { user: null, offer: { status: 'accepted', token: 'ab', body: '<div style="border-bottom:2px solid #2b6cb0">h</div><p>x</p>', cand_name: 'R', signature_name: 'R', responded_at: '2026-12-02 10:00:00' }, expired: false }],
  ['public/onboard.ejs', { user: null, emp, docs: [{ doc_type: 'PAN card', original_name: 'pan.pdf' }], DOCS: require('../src/routes/public').ONBOARD_DOCS, old: {} }],
  ['onboarding/list.ejs', { rows: [{ ...emp, docs: 3 }], recent: [emp] }],
  ['employees/list.ejs', { employees: [{ ...emp, ctc_annual: null }], departments: [], status: 'active' }],
  ['employees/new.ejs', { departments: [], nextCode: 'CUS0002' }],
  ['designations.ejs', { designations: [{ id: 1, name: 'TL (Team Leader)', department_id: 1, template_id: 2, active: 1, emps: 0 }, { id: 2, name: 'X', active: 0, emps: 1 }], departments: [{ id: 1, name: 'Sales' }], templates: [{ id: 2, name: 'ATL' }] }],
  ['pipeline.ejs', { PIPE: ['applied', 'shortlisted', 'interview', 'selected', 'offered', 'offer_accepted', 'hired'], rows: [{ id: 1, name: 'R', email: 'r@x.com', status: 'applied', job_title: 'Dev', moved_at: '2026-12-01 10:00:00' }, { id: 2, name: 'S', status: 'interview', next_interview: '2026-12-06 11:00:00', moved_at: '2026-12-04 10:00:00' }, { id: 3, name: 'T', status: 'selected', offer_id: 5, offer_status: 'draft', moved_at: '2026-12-04 10:00:00' }, { id: 4, name: 'U', status: 'offer_accepted', emp_id: 2, emp_code: 'I1', onboarding_status: 'submitted', moved_at: '2026-12-04 10:00:00' }, { id: 5, name: 'V', status: 'offered', offer_id: 6, offer_expiry: '2026-12-10', moved_at: '2026-12-04 10:00:00' }], counts: { applied: 1, interview: 1 }, total: 5, found: 120, page: 1, pages: 3, stage: 'all', q: '', closed: { rejected: 1, offer_declined: 0, on_hold: 0 }, jobs: [{ id: 1, title: 'Dev' }], jobId: null }],
  ['public/install.ejs', { link: 'https://x/install', qr: 'data:image/png;base64,AA' }],
  ['departments.ejs', { departments: [{ id: 1, name: 'Eng', emps: 1, jobs: 0 }] }],
  ['attendance/daily.ejs', { date: '2026-12-04', employees: [{ ...emp, status: 'present', check_in: '09:00:00' }], ATT_STATUSES: { present: 'Present' }, holiday: null, isOff: false, k: { total: 1, present: 1, absent: 0, late: 1, leave: 0, unmarked: 0 }, q: '', filter: '', rules: RULES }],
  ['attendance/monthly.ejs', { month: '2026-12', dim: 31, employees: [emp], sum: { [emp.id]: MSUM }, CODE: { present: 'P', unmarked: '–', half_day: 'HD' }, rules: RULES }],
  ['me/team.ejs', { team: [{ id: 1, emp_code: 'C1', full_name: 'R', status: 'present', check_in: '10:20:00', late_min: 20 }], requests: [{ id: 1, full_name: 'R', emp_code: 'C1', type_name: 'CL', from_date: '2026-12-01', to_date: '2026-12-02', days: 2, status: 'pending_manager', created_at: '2026-12-01' }, { id: 2, full_name: 'R', type_name: 'CL', from_date: '2026-12-01', to_date: '2026-12-01', days: 1, status: 'pending' }], regs: REGS, REG_STATUS }],
  ['leaves/list.ejs', { requests: [{ id: 1, employee_id: 5, emp_code: 'C', full_name: 'R', type_name: 'CL', is_paid: 1, from_date: '2026-12-01', to_date: '2026-12-02', days: 2, status: 'pending', created_at: '2026-12-01' }], types, status: 'pending', employees: [emp], counts: { pending: 1 }, balances: [], year: 2026, LEAVE_TABS: LT }],
  ['leaves/list.ejs', { requests: [], types, status: 'balances', employees: [emp], counts: {}, balances: [{ e: emp, b: types.map((t) => ({ ...t, entitled: 12, carried: 0, total: 12, used: 1, pending: 0, available: 11 })) }], year: 2026, LEAVE_TABS: LT }],
  ['holidays.ejs', { holidays: [{ id: 1, hdate: '2026-12-25', name: 'X' }], year: 2026 }],
  ['payroll/list.ejs', { runs: [{ id: 1, month: '2026-11', emps: 1, gross: 1, ded: 1, net: 1, status: 'draft' }], noStructure: [emp], defaultMonth: '2026-11' }],
  ['payroll/run.ejs', { run: { id: 1, month: '2026-11', status: 'draft' }, slips: [slip], totals: { gross: 1, pf_employee: 1, esi_employee: 1, professional_tax: 1, tds: 1, other_deductions: 1, total_deductions: 1, net_pay: 1, pf_employer: 1, esi_employer: 1 } }],
  ['payroll/run.ejs', { run: { id: 1, month: '2026-11', status: 'finalized', finalized_at: '2026-12-01 10:00:00' }, slips: [slip], totals: { gross: 1, pf_employee: 1, esi_employee: 1, professional_tax: 1, tds: 1, other_deductions: 1, total_deductions: 1, net_pay: 1, pf_employer: 1, esi_employer: 1 } }],
  ['payroll/payslip.ejs', { p: slip }],
  ['me/attendance.ejs', { month: '2026-12', rows: [{ att_date: '2026-12-01', status: 'present', check_in: '09:00:00', late_min: 5, work_min: 500 }], m: MSUM, dim: 31, CODE: { present: 'P' }, rules: RULES, regs: REGS, REG_STATUS, regDays: 30, prefill: '2026-12-03', emp: { full_name: 'Ravi Kumar', designation: 'Counsellor', emp_code: 'IE1' }, photoId: null, today: { check_in: '10:32:00', check_out: null, status: 'present' }, regBy: { '2026-12-03': REGS[0] }, locked: false, s2: { shift_start: '10:00', shift_end: '19:00', grace_minutes: '15' } }],
  ['app.ejs', { csrf: 'x', s: { company_name: 'Indi' }, user: { name: 'R' }, emp: { full_name: 'Ravi K' }, photoId: 3, title: 'Attendance' }],
  ['app_leaves.ejs', { csrf: 'x', s: { company_name: 'Indi' }, user: { name: 'R' }, emp: {}, photoId: null, title: 'Leaves' }],
  ['attendance/regularizations.ejs', { regs: REGS, status: 'pending', counts: { pending: 1 }, REG_TABS: { pending: 'Waiting', all: 'All' }, REG_STATUS }],
  ['me/leaves.ejs', { balances: types.map((t) => ({ ...t, entitled: 12, carried: 1, total: 13, used: 1, pending: 1, available: 11 })), requests: [{ id: 1, type_name: 'CL', from_date: '2026-12-01', to_date: '2026-12-01', days: 1, status: 'pending' }] }],
  ['me/payslips.ejs', { slips: [slip] }],
  ['users.ejs', { users: [{ id: 1, name: 'A', email: 'a', role: 'admin', active: 1 }, { id: 2, name: 'B', email: 'b', role: 'hr', active: 0 }] }],
  ['app.ejs', {}],
  ['locations.ejs', { locations: [{ id: 1, name: 'HQ', address: 'Noida', latitude: 28.6, longitude: 77.3, radius_m: 150, emps: 2, active: 1 }], edit: null, anywhere: [emp] }],
  ['locations.ejs', { locations: [], edit: { id: 1, name: 'HQ', latitude: 28.6, longitude: 77.3, radius_m: 150, active: 1 }, anywhere: [] }],
  ['attendance/daily.ejs', { date: '2026-12-04', employees: [{ ...emp, status: 'present', check_in: '09:00:00', check_out: '18:00:00', in_lat: 28.6, in_lng: 77.3, in_location: 'HQ', in_distance: 12, out_lat: 28.6, out_lng: 77.3 }], ATT_STATUSES: { present: 'Present' }, holiday: null, isOff: false, k: { total: 1, present: 1, absent: 0, late: 1, leave: 0, unmarked: 0 }, q: '', filter: '', rules: RULES }],
  ['email_log.ejs', { logs: [{ created_at: '2026-12-01 10:00:00', to_email: 'a', subject: 's', status: 'failed', error: 'e', id: 3, has_body: 1 }] }],
];
['profile', 'documents', 'salary', 'onboarding', 'account', 'leaves', 'exit'].forEach((tab) => {
  cases.push(['employees/view.ejs', { emp, tab, departments: [], docs: [{ id: 1, doc_type: 'Passport size photo', original_name: 'p.jpg', size: 2048, uploaded_by: 'employee', created_at: '2026-12-01', mime: 'image/jpeg' }], salary: { ctc_annual: 600000, basic: 1, pf_applicable: 1 }, account: tab === 'account' ? { email: 'x', role: 'employee', active: 1 } : null, balances: types, leaves: [], checklist: {}, CHECKLIST: ['a', 'b'], photo: { id: 1, mime: 'image/jpeg' }, slipPreview: slip, onboardingLink: 'http://x', locations: [{ id: 1, name: 'HQ', active: 1 }] }]);
});
['general', 'employee_id', 'email', 'payroll', 'offer', 'templates'].forEach((tab) => {
  cases.push(['settings.ejs', { tab, MAIL_PROVIDERS: providers, templates, previewCode: 'CUS0001', offerTpls: [{ id: 1, name: 'ATL', match_keywords: 'atl', is_default: 1, active: 1 }, { id: 2, name: 'SM', is_default: 0, active: 0 }] }]);
});

(async () => {
  let failed = 0;
  for (const [file, data] of cases) {
    try {
      await ejs.renderFile(V(file), base(data));
    } catch (e) {
      failed++;
      console.error(`FAIL ${file} ${data.tab || ''}:`, e.message.split('\n').slice(-2).join(' '));
    }
  }
  console.log(failed ? `${failed} view(s) failed` : `All ${cases.length} view renders OK`);
  process.exit(failed ? 1 : 0);
})();
