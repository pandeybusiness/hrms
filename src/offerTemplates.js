'use strict';
// Built-in offer letter templates (IndiEducation format). Seeded into `offer_templates` on first start;
// HR can edit them in Settings → Offer Letters. {{letterhead}} and {{salary_table}} are HTML, other values are escaped.

const NAVY = '#1f3b63';
const H = (t) => `<h3 style="color:${NAVY};font-size:15px;margin:18px 0 6px">${t}</h3>`;
const LBL = `style="background:#eaf1fb;color:${NAVY};font-weight:600;border:1px solid #d6dfeb;padding:7px 10px;width:20%"`;
const VAL = `style="border:1px solid #d6dfeb;padding:7px 10px;width:30%"`;

const detailsTable = `<table style="border-collapse:collapse;width:100%;font-size:13px;margin:6px 0 4px">
<tr><td ${LBL}>Designation</td><td ${VAL}>{{designation}}</td><td ${LBL}>Department</td><td ${VAL}>{{department}}</td></tr>
<tr><td ${LBL}>Date of Joining</td><td ${VAL}>{{joining_date}}</td><td ${LBL}>Work Location</td><td ${VAL}>{{work_location}}</td></tr>
<tr><td ${LBL}>Employment Type</td><td ${VAL}>{{employment_type}}</td><td ${LBL}>Working Days</td><td ${VAL}>{{working_days}}</td></tr>
<tr><td ${LBL}>Working Hours</td><td ${VAL}>{{working_hours}}</td><td ${LBL}>Annual CTC</td><td ${VAL}>{{ctc_annual}}</td></tr>
</table>`;

const opening = (intro) => `{{letterhead}}
<p><strong>Date:</strong> {{date}}</p>
<p><strong>To,</strong><br>{{candidate_name}}<br>{{candidate_address}}</p>
<p><strong>Subject: Offer of Employment – {{designation}}</strong></p>
<p>Dear {{candidate_name}},</p>
${intro}
${H('1. Employment Details')}
${detailsTable}
${H('2. Compensation Details')}
<p>Your annual Cost to Company (CTC) will be <strong>{{ctc_annual}}</strong>, payable as per the company's payroll policy. A detailed salary breakup will be shared separately. Any applicable statutory deductions, including PF and TDS, will be made as per applicable laws.</p>
${H('3. Probation Period')}
<p>You will be on probation for an initial period of <strong>3 months</strong> from your date of joining. Your performance, conduct and suitability will be evaluated during this period. Confirmation of employment will be communicated in writing by the management.</p>`;

const list = (items) => `<ul style="margin:4px 0 0 18px;padding:0">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

const closing = (n) => `${H(`${n}. Leave and Attendance`)}
<p>Leave entitlement, weekly offs and attendance will be governed by the company's HR policies and applicable labour laws.</p>
${H(`${n + 1}. Confidentiality`)}
<p>You must maintain the confidentiality of all company information, student data, business strategies, client information and internal records during and after your employment.</p>
${H(`${n + 2}. Notice Period`)}
<p>During probation, either party may terminate the employment by providing <strong>15 days' written notice</strong> or salary in lieu thereof. After confirmation, either party must provide <strong>30 days' written notice</strong> or salary in lieu thereof, subject to company policy and applicable law.</p>
${H(`${n + 3}. Company Policies`)}
<p>You are expected to comply with all company policies, professional standards, code of conduct and management instructions as communicated from time to time.</p>
${H(`${n + 4}. Acceptance of Offer`)}
<p>Please sign and return a copy of this offer letter as confirmation of your acceptance of the above terms and conditions. We welcome you to {{company_name}} and wish you a successful and rewarding professional journey with us.</p>
<p style="margin-top:22px"><strong>For {{company_name_upper}}</strong></p>
<p style="margin-top:34px">____________________________<br>Authorized Signatory<br>Name: {{signatory_name}}<br>Designation: {{signatory_designation}}<br>Company Seal</p>
<h3 style="color:${NAVY};font-size:15px;margin:18px 0 6px">Candidate Acceptance</h3>
<p>I, {{candidate_name}}, hereby accept the offer of employment and agree to the terms and conditions mentioned above.</p>
<p><strong>Candidate Signature:</strong> ____________________________<br><strong>Date:</strong> ____________________________</p>`;

const OJT_TABLE_ROW = (a, b) => `<tr><td style="border:1px solid #d6dfeb;padding:7px 10px;width:30%">${a}</td><td style="border:1px solid #d6dfeb;padding:7px 10px">${b}</td></tr>`;

const STANDARD = `${opening(`<p>We are pleased to offer you the position of <strong>{{designation}}</strong> at <strong>{{company_name}}</strong>, subject to the terms and conditions mentioned in this offer letter.</p>
<p>We were impressed with your qualifications, experience and suitability for this role, and look forward to having you as a valuable part of our growing team.</p>`)}
${H('4. On-the-Job Training (OJT)')}
<p>You will undergo an initial <strong>20-day OJT period commencing from your Date of Joining (DOJ)</strong>. During this period, you will be expected to achieve a target of <strong>either 2 admissions or ₹2,00,000 in revenue</strong>. Your performance during OJT will be reviewed by the management.</p>
${H('5. Roles and Responsibilities')}
<p>You will be responsible for:</p>
${list([
  'Handling prospective student enquiries and admissions.',
  'Counselling students regarding online UG and PG programmes.',
  'Achieving assigned monthly admission and revenue targets.',
  'Maintaining accurate lead records and follow-ups in the CRM.',
  'Ensuring professional communication with students.',
  'Following company policies and reporting structures.',
])}
${closing(6)}`;

const ATL = `${opening(`<p>We are pleased to offer you the position of <strong>{{designation}}</strong> in the <strong>{{department}}</strong> department at <strong>{{company_name}}</strong>, subject to the terms and conditions mentioned in this offer letter. We look forward to having you as a valuable part of our growing team.</p>`)}
${H('4. On-the-Job Training (OJT)')}
<p>You will undergo an initial <strong>20-day OJT period commencing from your Date of Joining (DOJ)</strong>. During this period, you will be expected to achieve the role-specific targets set out below. Your performance during OJT will be reviewed by the management.</p>
<table style="border-collapse:collapse;width:100%;font-size:13px;margin:6px 0 4px">
<tr><th style="background:#eaf1fb;color:${NAVY};text-align:left;border:1px solid #d6dfeb;padding:7px 10px">OJT Target</th><th style="background:#eaf1fb;color:${NAVY};text-align:left;border:1px solid #d6dfeb;padding:7px 10px">Required Performance</th></tr>
${OJT_TABLE_ROW('Individual Target', '2 admissions OR ₹2,00,000 individual revenue within the 20-day OJT period.')}
${OJT_TABLE_ROW('Team Target', '10 admissions OR ₹10,00,000 total team revenue within the 20-day OJT period.')}
</table>
${H('5. Roles and Responsibilities')}
${list([
  'Guide, support and monitor the performance of assigned counsellors.',
  "Work towards the assigned individual admission/revenue target and the team's collective target.",
  'Monitor daily calls, follow-ups, lead management and CRM hygiene.',
  'Conduct regular team huddles, provide coaching and support counsellors in closing admissions.',
  'Track team performance, share daily/weekly reports and escalate operational issues.',
  'Ensure professional student counselling and adherence to company policies.',
])}
${closing(6)}`;

const SALES_MANAGER = `${opening(`<p>We are pleased to offer you the position of <strong>{{designation}}</strong> in the <strong>{{department}}</strong> department at <strong>{{company_name}}</strong>, subject to the terms and conditions mentioned in this offer letter. We look forward to having you as a valuable part of our growing team.</p>`)}
${H('4. Roles and Responsibilities')}
${list([
  'Lead and manage the assigned admissions/sales team and drive overall business performance.',
  'Plan and execute monthly admission and revenue targets in line with business objectives.',
  'Monitor ATL and counsellor performance, productivity, conversions and pipeline health.',
  'Establish sales processes, review CRM and dialer performance, and ensure timely reporting.',
  'Coach team leaders, resolve operational challenges and coordinate with management and support teams.',
  'Ensure ethical counselling, student experience and compliance with company policies.',
])}
${closing(5)}`;

/** [name, match keywords, body, is_default] */
const BUILTIN_TEMPLATES = [
  ['Sales Manager', 'sales manager, manager', SALES_MANAGER, 0],
  ['Assistant Team Leader (ATL)', 'atl, assistant team lead, team leader, team lead', ATL, 0],
  ['Academic Counsellor / Standard (with OJT)', 'counsellor, counselor, academic, executive', STANDARD, 1],
];

const PLACEHOLDERS = [
  'letterhead', 'date', 'candidate_name', 'candidate_first_name', 'candidate_email', 'candidate_address', 'designation', 'department',
  'joining_date', 'work_location', 'employment_type', 'working_days', 'working_hours', 'reporting_to', 'ctc_annual', 'ctc_monthly',
  'ctc_words', 'salary_table', 'expiry_date', 'company_name', 'company_name_upper', 'company_tagline',
  'company_address', 'hr_name', 'signatory_name', 'signatory_designation',
];

module.exports = { BUILTIN_TEMPLATES, PLACEHOLDERS };
