'use strict';
// Built-in offer letter templates (formal Indian offer-letter format: numbered terms + Annexure-I CTC break-up).
// Seeded into `offer_templates`; HR can edit them in Settings → Offer Letters.
// {{letterhead}}, {{salary_table}} and {{annexure}} are HTML, other values are escaped.

const NAVY = '#12295c';
const P = 'style="margin:0 0 9px;text-align:justify"';
const LI = 'style="margin:0 0 9px;text-align:justify"';
const term = (title, html) => `<li ${LI}><b>${title}:</b> ${html}</li>`;
const bullets = (items) => `<ul style="margin:4px 0 0 16px;padding:0">${items.map((i) => `<li style="margin:0 0 2px">${i}</li>`).join('')}</ul>`;

const OJT_ROW = (a, b) => `<tr><td style="border:1px solid #9aa9bd;padding:5px 9px;width:30%">${a}</td><td style="border:1px solid #9aa9bd;padding:5px 9px">${b}</td></tr>`;
const OJT_TH = `style="background:#eef3fa;color:${NAVY};text-align:left;border:1px solid #9aa9bd;padding:5px 9px"`;

/** Common letter: role-specific terms are inserted after "Probation". */
const letter = (intro, roleTerms) => `{{letterhead}}
<p style="margin:0 0 14px">Dated: {{date}}</p>
<p style="margin:0 0 14px"><b>{{candidate_name}}</b><br>{{candidate_address}}<br>e-mail: {{candidate_email}}</p>
<p style="margin:0 0 10px"><b>Dear {{candidate_first_name}},</b></p>
<p ${P}>${intro}</p>
<ol style="margin:6px 0 0 18px;padding:0">
${term('Compensation', 'Your annual compensation (Cost to Company) will be <b>{{ctc_annual_num}} (In words: {{ctc_words}})</b>. Refer <b>Annexure-I</b> for the detailed salary break-up.')}
${term('Place of Posting', 'Your initial place of posting will be at our office located at <b>{{work_location}}</b>. The management may, at its discretion, transfer you to any of its offices or locations in India, existing or future, depending on business requirements. On such transfer, the rules and regulations applicable to that position or location will apply to you.')}
${term('Date of Joining', 'We request you to join your duties no later than <b>{{joining_date}}</b>. Please note that failure to join by this date may result in the cancellation of this offer.')}
${term('Probation Period &amp; Confirmation', 'You will be on probation for an initial period of <b>3 (three) months</b> from your date of joining. Your employment will be confirmed in writing subject to satisfactory performance and conduct. The probation period may be extended at the discretion of the management.')}
${roleTerms}
${term('Working Hours, Leave &amp; Holidays', 'Your working days will be <b>{{working_days}}</b> and working hours <b>{{working_hours}}</b>. Leave entitlement and holidays will be as per the company\'s leave policy. You will report to <b>{{reporting_to}}</b>.')}
${term('Background Verification', 'This offer is contingent upon the successful completion of background checks, reference checks and verification of the documents submitted by you. Any discrepancy found may lead to withdrawal of this offer or termination of employment.')}
${term('Confidentiality', 'You must maintain strict confidentiality of all company information, student and client data, business strategies and internal records, during and after your employment. Your position is a whole-time employment and you shall not take up any other work for remuneration without written permission from the company.')}
${term('Notice Period &amp; Termination', 'During probation, either party may terminate the employment by giving <b>15 (fifteen) days\' written notice</b> or salary in lieu thereof. After confirmation, the notice period will be <b>1 (one) month</b> or salary in lieu thereof, subject to company policy and applicable law.')}
${term('Appointment Letter', 'A detailed appointment letter will be issued to you after joining, which will formalise the terms of your employment with {{company_name}}.')}
${term('Acceptance', 'Please accept this offer on or before <b>{{expiry_date}}</b> as a token of your acceptance of the above terms.')}
</ol>
<p ${P}>We are excited to have you on board and look forward to a successful journey together. Once again, congratulations!</p>
<p style="margin:18px 0 0">Sincerely,<br><b>{{signatory_name}}</b><br><b>{{signatory_designation}}</b><br><b>{{company_name}}</b></p>
<p style="margin:22px 0 4px"><b>Candidate Acceptance</b></p>
<p style="margin:0 0 6px">I, {{candidate_name}}, accept the offer of employment on the terms and conditions mentioned above.</p>
<p style="margin:0"><b>Candidate Signature:</b> ____________________________<br><b>Date:</b> ____________________________</p>
{{annexure}}`;

const introStd = 'With reference to your application and the subsequent discussions and interviews you had with us, we are pleased to offer you the position of <b>{{designation}}</b> in the <b>{{department}}</b> department with <b>{{company_name}}</b>, as per the details mentioned below:';

const STANDARD = letter(introStd, `${term('On-the-Job Training (OJT)', 'You will undergo an initial <b>20-day OJT period</b> from your date of joining. During this period you are expected to achieve a target of <b>either 2 admissions or ₹2,00,000 in revenue</b>. Your performance during OJT will be reviewed by the management.')}
${term('Roles &amp; Responsibilities', `You will be responsible for:${bullets([
  'Handling prospective student enquiries and admissions.',
  'Counselling students regarding online UG and PG programmes.',
  'Achieving the assigned monthly admission and revenue targets.',
  'Maintaining accurate lead records and follow-ups in the CRM.',
  'Ensuring professional communication with students and following the reporting structure.',
])}`)}`);

const ATL = letter(introStd, `${term('On-the-Job Training (OJT)', `You will undergo an initial <b>20-day OJT period</b> from your date of joining, with the following targets:
<table style="border-collapse:collapse;width:100%;font-size:12.5px;margin:6px 0 2px">
<tr><th ${OJT_TH}>OJT Target</th><th ${OJT_TH}>Required Performance</th></tr>
${OJT_ROW('Individual Target', '2 admissions OR ₹2,00,000 individual revenue within the OJT period.')}
${OJT_ROW('Team Target', '10 admissions OR ₹10,00,000 total team revenue within the OJT period.')}
</table>`)}
${term('Roles &amp; Responsibilities', `You will be responsible for:${bullets([
  'Guiding, supporting and monitoring the performance of the assigned counsellors.',
  "Achieving your individual admission / revenue target and the team's collective target.",
  'Monitoring daily calls, follow-ups, lead management and CRM hygiene.',
  'Conducting team huddles, coaching counsellors and supporting them in closing admissions.',
  'Sharing daily / weekly performance reports and escalating operational issues.',
])}`)}`);

const SALES_MANAGER = letter(introStd, `${term('Roles &amp; Responsibilities', `You will be responsible for:${bullets([
  'Leading and managing the assigned admissions / sales team and driving business performance.',
  'Planning and achieving monthly admission and revenue targets in line with business objectives.',
  'Monitoring team leader and counsellor productivity, conversions and pipeline health.',
  'Establishing sales processes, reviewing CRM and dialer performance and ensuring timely reporting.',
  'Ensuring ethical counselling, a good student experience and compliance with company policies.',
])}`)}`);

/** [name, match keywords, body, is_default] */
const BUILTIN_TEMPLATES = [
  ['Sales Manager', 'sales manager, manager', SALES_MANAGER, 0],
  ['Assistant Team Leader (ATL)', 'atl, assistant team lead, team leader, team lead', ATL, 0],
  ['Academic Counsellor / Standard (with OJT)', 'counsellor, counselor, academic, executive', STANDARD, 1],
];

const PLACEHOLDERS = [
  'letterhead', 'date', 'candidate_name', 'candidate_first_name', 'candidate_email', 'candidate_address', 'designation', 'department',
  'joining_date', 'work_location', 'employment_type', 'working_days', 'working_hours', 'reporting_to', 'ctc_annual', 'ctc_monthly',
  'ctc_words', 'ctc_annual_num', 'gross_monthly', 'incentive_annual', 'salary_table', 'annexure', 'expiry_date', 'company_name', 'company_name_upper', 'company_tagline',
  'company_address', 'hr_name', 'signatory_name', 'signatory_designation',
];

module.exports = { BUILTIN_TEMPLATES, PLACEHOLDERS };
