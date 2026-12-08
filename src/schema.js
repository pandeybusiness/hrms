'use strict';
const db = require('./db');

const SCHEMA_VERSION = 4;
const T = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

const TABLES = [
  // Session store table (express-mysql-session format)
  `CREATE TABLE IF NOT EXISTS sessions (
    session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
    expires INT(11) UNSIGNED NOT NULL,
    data MEDIUMTEXT COLLATE utf8mb4_bin,
    PRIMARY KEY (session_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS settings (
    k VARCHAR(100) NOT NULL PRIMARY KEY,
    v MEDIUMTEXT NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS departments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    email VARCHAR(190) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'employee',
    employee_id INT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    must_change_password TINYINT(1) NOT NULL DEFAULT 0,
    last_login DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(employee_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS files (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_type VARCHAR(20) NOT NULL,
    owner_id INT NOT NULL,
    doc_type VARCHAR(80) NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    mime VARCHAR(100) NOT NULL,
    size INT NOT NULL,
    data LONGBLOB NOT NULL,
    uploaded_by VARCHAR(20) NOT NULL DEFAULT 'hr',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(owner_type, owner_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(190) NOT NULL,
    department_id INT NULL,
    location VARCHAR(150) NULL,
    employment_type VARCHAR(40) NULL,
    openings INT NOT NULL DEFAULT 1,
    experience VARCHAR(80) NULL,
    salary_range VARCHAR(80) NULL,
    description TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open',
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS candidates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    job_id INT NULL,
    name VARCHAR(150) NOT NULL,
    email VARCHAR(190) NOT NULL,
    phone VARCHAR(30) NULL,
    location VARCHAR(120) NULL,
    experience_years DECIMAL(4,1) NULL,
    current_ctc DECIMAL(12,2) NULL,
    expected_ctc DECIMAL(12,2) NULL,
    notice_period VARCHAR(50) NULL,
    linkedin VARCHAR(255) NULL,
    resume_file_id INT NULL,
    source VARCHAR(50) NOT NULL DEFAULT 'careers',
    status VARCHAR(30) NOT NULL DEFAULT 'applied',
    notes TEXT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL,
    INDEX(job_id), INDEX(status), INDEX(email)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS candidate_activity (
    id INT AUTO_INCREMENT PRIMARY KEY,
    candidate_id INT NOT NULL,
    user_id INT NULL,
    action VARCHAR(500) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(candidate_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS interviews (
    id INT AUTO_INCREMENT PRIMARY KEY,
    candidate_id INT NOT NULL,
    round_name VARCHAR(100) NOT NULL,
    interviewer VARCHAR(150) NULL,
    interviewer_email VARCHAR(190) NULL,
    scheduled_at DATETIME NOT NULL,
    duration_min INT NOT NULL DEFAULT 30,
    mode VARCHAR(30) NOT NULL DEFAULT 'In-person',
    location VARCHAR(255) NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'scheduled',
    rating TINYINT NULL,
    result VARCHAR(20) NOT NULL DEFAULT 'pending',
    feedback TEXT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(candidate_id), INDEX(scheduled_at)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS offers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    candidate_id INT NOT NULL,
    designation VARCHAR(150) NOT NULL,
    department_id INT NULL,
    work_location VARCHAR(150) NULL,
    reporting_to VARCHAR(150) NULL,
    joining_date DATE NULL,
    ctc_annual DECIMAL(12,2) NOT NULL DEFAULT 0,
    expiry_date DATE NULL,
    body MEDIUMTEXT NULL,
    token VARCHAR(64) NULL UNIQUE,
    status VARCHAR(20) NOT NULL DEFAULT 'draft',
    sent_at DATETIME NULL,
    responded_at DATETIME NULL,
    signature_name VARCHAR(150) NULL,
    response_remarks TEXT NULL,
    response_ip VARCHAR(45) NULL,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(candidate_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS employees (
    id INT AUTO_INCREMENT PRIMARY KEY,
    emp_code VARCHAR(30) NOT NULL UNIQUE,
    candidate_id INT NULL,
    offer_id INT NULL,
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(190) NULL,
    personal_email VARCHAR(190) NULL,
    phone VARCHAR(30) NULL,
    dob DATE NULL,
    gender VARCHAR(20) NULL,
    marital_status VARCHAR(20) NULL,
    father_name VARCHAR(150) NULL,
    blood_group VARCHAR(5) NULL,
    nationality VARCHAR(60) NULL,
    current_address TEXT NULL,
    permanent_address TEXT NULL,
    emergency_name VARCHAR(150) NULL,
    emergency_relation VARCHAR(60) NULL,
    emergency_phone VARCHAR(30) NULL,
    pan VARCHAR(20) NULL,
    aadhaar VARCHAR(20) NULL,
    uan VARCHAR(30) NULL,
    esi_no VARCHAR(30) NULL,
    bank_name VARCHAR(120) NULL,
    account_holder VARCHAR(150) NULL,
    bank_account VARCHAR(40) NULL,
    bank_ifsc VARCHAR(20) NULL,
    qualification TEXT NULL,
    prev_employment TEXT NULL,
    department_id INT NULL,
    designation VARCHAR(150) NULL,
    reporting_to VARCHAR(150) NULL,
    employment_type VARCHAR(40) NOT NULL DEFAULT 'Full-time',
    work_location VARCHAR(150) NULL,
    date_of_joining DATE NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'onboarding',
    exit_date DATE NULL,
    exit_reason TEXT NULL,
    onboarding_token VARCHAR(64) NULL UNIQUE,
    onboarding_status VARCHAR(20) NOT NULL DEFAULT 'pending',
    onboarding_submitted_at DATETIME NULL,
    onboarding_checklist TEXT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL,
    INDEX(status), INDEX(department_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS salary_structures (
    employee_id INT NOT NULL PRIMARY KEY,
    ctc_annual DECIMAL(12,2) NOT NULL DEFAULT 0,
    basic DECIMAL(12,2) NOT NULL DEFAULT 0,
    hra DECIMAL(12,2) NOT NULL DEFAULT 0,
    conveyance DECIMAL(12,2) NOT NULL DEFAULT 0,
    medical DECIMAL(12,2) NOT NULL DEFAULT 0,
    special DECIMAL(12,2) NOT NULL DEFAULT 0,
    pf_applicable TINYINT(1) NOT NULL DEFAULT 1,
    esi_applicable TINYINT(1) NOT NULL DEFAULT 1,
    pt_applicable TINYINT(1) NOT NULL DEFAULT 1,
    tds_monthly DECIMAL(12,2) NOT NULL DEFAULT 0,
    effective_from DATE NULL,
    updated_at DATETIME NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS attendance (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    att_date DATE NOT NULL,
    status VARCHAR(20) NOT NULL,
    check_in TIME NULL,
    check_out TIME NULL,
    note VARCHAR(255) NULL,
    UNIQUE KEY uq_emp_date (employee_id, att_date)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS leave_types (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(80) NOT NULL,
    code VARCHAR(10) NOT NULL,
    annual_quota DECIMAL(5,1) NOT NULL DEFAULT 0,
    is_paid TINYINT(1) NOT NULL DEFAULT 1,
    active TINYINT(1) NOT NULL DEFAULT 1
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS leave_requests (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    leave_type_id INT NOT NULL,
    from_date DATE NOT NULL,
    to_date DATE NOT NULL,
    days DECIMAL(5,1) NOT NULL,
    half_day TINYINT(1) NOT NULL DEFAULT 0,
    reason TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    reviewed_by INT NULL,
    review_note VARCHAR(255) NULL,
    reviewed_at DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(employee_id), INDEX(status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS shifts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    shift_type VARCHAR(10) NOT NULL DEFAULT 'fixed',
    start_time TIME NOT NULL,
    end_time TIME NOT NULL,
    grace_minutes INT NOT NULL DEFAULT 0,
    full_day_hours DECIMAL(4,2) NOT NULL DEFAULT 8,
    half_day_hours DECIMAL(4,2) NOT NULL DEFAULT 4,
    weekly_off VARCHAR(20) NOT NULL DEFAULT '0',
    early_in_minutes INT NOT NULL DEFAULT 120,
    missed_out VARCHAR(10) NOT NULL DEFAULT 'half_day',
    color VARCHAR(10) NOT NULL DEFAULT '#0b74de',
    is_default TINYINT(1) NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS att_regularizations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    att_date DATE NOT NULL,
    req_in TIME NULL,
    req_out TIME NULL,
    req_status VARCHAR(20) NOT NULL DEFAULT 'present',
    reason VARCHAR(500) NULL,
    prev_status VARCHAR(20) NULL,
    prev_in TIME NULL,
    prev_out TIME NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    manager_emp_id INT NULL,
    manager_user_id INT NULL,
    manager_note VARCHAR(255) NULL,
    manager_at DATETIME NULL,
    reviewed_by INT NULL,
    review_note VARCHAR(255) NULL,
    reviewed_at DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(employee_id), INDEX(status), INDEX(manager_emp_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS holidays (
    id INT AUTO_INCREMENT PRIMARY KEY,
    hdate DATE NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS payroll_runs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    month CHAR(7) NOT NULL UNIQUE,
    status VARCHAR(20) NOT NULL DEFAULT 'draft',
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finalized_at DATETIME NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS payslips (
    id INT AUTO_INCREMENT PRIMARY KEY,
    run_id INT NOT NULL,
    employee_id INT NOT NULL,
    days_in_month INT NOT NULL,
    lop_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    paid_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    basic DECIMAL(12,2) NOT NULL DEFAULT 0,
    hra DECIMAL(12,2) NOT NULL DEFAULT 0,
    conveyance DECIMAL(12,2) NOT NULL DEFAULT 0,
    medical DECIMAL(12,2) NOT NULL DEFAULT 0,
    special DECIMAL(12,2) NOT NULL DEFAULT 0,
    other_earnings DECIMAL(12,2) NOT NULL DEFAULT 0,
    gross DECIMAL(12,2) NOT NULL DEFAULT 0,
    pf_employee DECIMAL(12,2) NOT NULL DEFAULT 0,
    esi_employee DECIMAL(12,2) NOT NULL DEFAULT 0,
    professional_tax DECIMAL(12,2) NOT NULL DEFAULT 0,
    tds DECIMAL(12,2) NOT NULL DEFAULT 0,
    other_deductions DECIMAL(12,2) NOT NULL DEFAULT 0,
    total_deductions DECIMAL(12,2) NOT NULL DEFAULT 0,
    net_pay DECIMAL(12,2) NOT NULL DEFAULT 0,
    pf_employer DECIMAL(12,2) NOT NULL DEFAULT 0,
    esi_employer DECIMAL(12,2) NOT NULL DEFAULT 0,
    remarks VARCHAR(255) NULL,
    emailed_at DATETIME NULL,
    UNIQUE KEY uq_run_emp (run_id, employee_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS work_locations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    address VARCHAR(255) NULL,
    latitude DECIMAL(10,7) NOT NULL,
    longitude DECIMAL(10,7) NOT NULL,
    radius_m INT NOT NULL DEFAULT 150,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS offer_templates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    match_keywords VARCHAR(255) NULL,
    body MEDIUMTEXT NOT NULL,
    is_default TINYINT(1) NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS designations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL UNIQUE,
    department_id INT NULL,
    template_id INT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS email_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    to_email VARCHAR(255) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    template VARCHAR(50) NULL,
    status VARCHAR(10) NOT NULL,
    error TEXT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS separations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    sep_type VARCHAR(20) NOT NULL DEFAULT 'resignation',
    reason VARCHAR(100) NULL,
    remarks TEXT NULL,
    resign_date DATE NULL,
    notice_days INT NOT NULL DEFAULT 30,
    last_day DATE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'in_notice',
    checklist TEXT NULL,
    rehire TINYINT(1) NOT NULL DEFAULT 1,
    created_by VARCHAR(100) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME NULL,
    INDEX(employee_id), INDEX(status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS policies (
    id INT AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(150) NOT NULL,
    category VARCHAR(60) NOT NULL DEFAULT 'General',
    summary TEXT NULL,
    file_id INT NULL,
    ack_required TINYINT(1) NOT NULL DEFAULT 1,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_by VARCHAR(100) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS assets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    asset_code VARCHAR(40) NULL,
    name VARCHAR(150) NOT NULL,
    category VARCHAR(40) NOT NULL DEFAULT 'Laptop',
    serial_no VARCHAR(100) NULL,
    purchase_date DATE NULL,
    value DECIMAL(12,2) NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'available',
    employee_id INT NULL,
    assigned_on DATE NULL,
    notes VARCHAR(500) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(employee_id), INDEX(status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS asset_history (
    id INT AUTO_INCREMENT PRIMARY KEY,
    asset_id INT NOT NULL,
    employee_id INT NULL,
    action VARCHAR(20) NOT NULL,
    on_date DATE NOT NULL,
    note VARCHAR(255) NULL,
    by_name VARCHAR(100) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(asset_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS tickets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    category VARCHAR(40) NOT NULL DEFAULT 'HR',
    subject VARCHAR(200) NOT NULL,
    status VARCHAR(15) NOT NULL DEFAULT 'open',
    priority VARCHAR(10) NOT NULL DEFAULT 'normal',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME NULL,
    INDEX(employee_id), INDEX(status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS ticket_msgs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NOT NULL,
    user_id INT NULL,
    user_name VARCHAR(150) NULL,
    is_staff TINYINT(1) NOT NULL DEFAULT 0,
    body TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(ticket_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    user_name VARCHAR(150) NULL,
    role VARCHAR(20) NULL,
    action VARCHAR(160) NOT NULL,
    path VARCHAR(255) NOT NULL,
    ip VARCHAR(45) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(created_at), INDEX(user_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS pay_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    kind VARCHAR(20) NOT NULL,
    label VARCHAR(120) NULL,
    amount DECIMAL(12,2) NOT NULL,
    emi DECIMAL(12,2) NULL,
    start_month CHAR(7) NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'active',
    note VARCHAR(255) NULL,
    created_by VARCHAR(100) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(employee_id), INDEX(status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS pay_item_lines (
    id INT AUTO_INCREMENT PRIMARY KEY,
    item_id INT NOT NULL,
    run_id INT NOT NULL,
    employee_id INT NOT NULL,
    month CHAR(7) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    UNIQUE KEY uq_item_run (item_id, run_id),
    INDEX(run_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS policy_acks (
    policy_id INT NOT NULL,
    employee_id INT NOT NULL,
    acked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (policy_id, employee_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS password_resets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    token_hash CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    ip VARCHAR(45) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_token (token_hash), INDEX(user_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS credential_shares (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    label VARCHAR(100) NOT NULL,
    system_url VARCHAR(255) NULL,
    username VARCHAR(190) NULL,
    sent_to VARCHAR(255) NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'sent',
    sent_by VARCHAR(120) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX(employee_id)
  ) ${T}`,
];

const DEFAULT_OFFER_TEMPLATE = `<p style="text-align:right">Date: {{date}}</p>
<p><strong>{{candidate_name}}</strong><br>{{candidate_email}}</p>
<p><strong>Subject: Offer of Employment – {{designation}}</strong></p>
<p>Dear {{candidate_first_name}},</p>
<p>We are pleased to offer you the position of <strong>{{designation}}</strong> in the <strong>{{department}}</strong> department at <strong>{{company_name}}</strong>. We were impressed with your skills and experience and believe you will be a valuable addition to our team.</p>
<p><strong>1. Date of Joining:</strong> Your expected date of joining is <strong>{{joining_date}}</strong>.</p>
<p><strong>2. Place of Work:</strong> {{work_location}}. You will report to {{reporting_to}}.</p>
<p><strong>3. Compensation:</strong> Your annual Cost to Company (CTC) will be <strong>{{ctc_annual}}</strong> ({{ctc_words}}). The indicative monthly break-up is given below:</p>
{{salary_table}}
<p><strong>4. Probation:</strong> You will be on probation for six (6) months from your date of joining, which may be extended at the discretion of the management.</p>
<p><strong>5. Notice Period:</strong> During probation either party may end the employment with 15 days' notice. After confirmation the notice period is 30 days.</p>
<p><strong>6. Documents:</strong> This offer is subject to verification of your documents, credentials and background. Please keep your PAN, Aadhaar, educational certificates, previous employment letters and bank details ready for onboarding.</p>
<p><strong>7. Confidentiality:</strong> You are required to keep all company information confidential during and after your employment.</p>
<p>Please accept this offer on or before <strong>{{expiry_date}}</strong>, after which it lapses automatically.</p>
<p>We look forward to welcoming you to {{company_name}}.</p>
<p>Warm regards,<br><strong>{{hr_name}}</strong><br>{{company_name}}<br>{{company_address}}</p>`;

const DEFAULT_SETTINGS = {
  company_name: 'Custin',
  company_address: '',
  company_phone: '',
  company_website: 'https://custin.in',
  company_logo_url: '',
  hr_name: 'HR Team',
  hr_email: '',
  emp_prefix: 'CUS',
  emp_padding: '4',
  emp_next_seq: '1',
  weekly_off: '0',
  smtp_provider: 'hostinger',
  smtp_host: 'smtp.hostinger.com',
  smtp_port: '465',
  smtp_secure: 'ssl',
  smtp_user: '',
  smtp_pass: '',
  mail_from_email: '',
  mail_from_name: 'Custin HR',
  mail_enabled: '1',
  salary_basic_pct: '50',
  salary_hra_pct: '40',
  salary_conveyance: '1600',
  salary_medical: '1250',
  pf_rate: '12',
  pf_wage_cap: '15000',
  esi_emp_rate: '0.75',
  esi_er_rate: '3.25',
  esi_limit: '21000',
  pt_amount: '200',
  pt_threshold: '15000',
  offer_validity_days: '7',
  offer_template: DEFAULT_OFFER_TEMPLATE,
  geofence_enabled: '1',
  geofence_tolerance: '25',
  geofence_max_accuracy: '200',
  company_tagline: '',
  signatory_name: '',
  signatory_designation: '',
  default_work_location: '',
  working_days_text: 'Monday to Saturday',
  working_hours_text: '10:00 AM to 7:00 PM',
  employment_type_text: 'Full-Time',
  // attendance rules
  shift_start: '10:00',
  shift_end: '19:00',
  probation_months: '6',
  grace_minutes: '15',
  full_day_hours: '8',
  half_day_hours: '4',
  late_per_halfday: '3',
  unmarked_absent: '1',
  // leave approval: 'manager_hr' (reporting manager, then HR) or 'hr'
  leave_approval: 'manager_hr',
  // CTC structure: optionally include employer PF + gratuity in CTC (Retirals in the offer annexure) – off by default
  ctc_include_pf: '0',
  company_bank_account: '',
  company_bank_ifsc: '',
  regularize_days: '30',
  // leave: count week offs / holidays sandwiched between leave days
  sandwich_rule: '0',
  // daily reminder to employees who did not clock out (and a summary to HR)
  missed_out_alert: '0',
  missed_out_alert_time: '10:00',
  gratuity_pct: '0',
  // Hostinger mailboxes for employees
  mailbox_local_pattern: 'first.last',
  mailbox_pass_pattern: '{Name4}@{MOB4}',
  mailbox_auto_create: '0',
  webmail_url: 'https://mail.hostinger.com',
  // lock the official mailbox (random password) the day after the last working day
  mailbox_lock_on_exit: '1',
  // separate no-reply sender for password resets and login details (Settings → Email)
  noreply_email: '',
  noreply_name: '',
};

/** Columns added after v1 (added only if missing, so it's safe on every start). */
const COLUMNS = [
  ['employees', 'att_location_id', 'INT NULL'],
  ['employees', 'att_anywhere', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['attendance', 'source', "VARCHAR(20) NULL"],
  ['attendance', 'in_lat', 'DECIMAL(10,7) NULL'],
  ['attendance', 'in_lng', 'DECIMAL(10,7) NULL'],
  ['attendance', 'in_accuracy', 'INT NULL'],
  ['attendance', 'in_distance', 'INT NULL'],
  ['attendance', 'in_location', 'VARCHAR(150) NULL'],
  ['attendance', 'out_lat', 'DECIMAL(10,7) NULL'],
  ['attendance', 'out_lng', 'DECIMAL(10,7) NULL'],
  ['attendance', 'out_accuracy', 'INT NULL'],
  ['attendance', 'out_distance', 'INT NULL'],
  ['attendance', 'out_location', 'VARCHAR(150) NULL'],
  ['offers', 'template_id', 'INT NULL'],
  ['offers', 'candidate_address', 'VARCHAR(500) NULL'],
  ['offers', 'ojt_team_target', 'VARCHAR(255) NULL'],
  ['email_log', 'body', 'MEDIUMTEXT NULL'],
  ['attendance', 'late_min', 'INT NULL'],
  ['attendance', 'work_min', 'INT NULL'],
  ['leave_types', 'accrual', "VARCHAR(10) NOT NULL DEFAULT 'yearly'"],
  ['leave_types', 'carry_forward', 'DECIMAL(5,1) NOT NULL DEFAULT 0'],
  ['leave_requests', 'manager_emp_id', 'INT NULL'],
  ['leave_requests', 'manager_user_id', 'INT NULL'],
  ['leave_requests', 'manager_note', 'VARCHAR(255) NULL'],
  ['leave_requests', 'manager_at', 'DATETIME NULL'],
  ['payslips', 'lop_note', 'VARCHAR(255) NULL'],
  ['users', 'modules', 'VARCHAR(100) NULL'],
  ['payslips', 'auto_earn', 'DECIMAL(12,2) NOT NULL DEFAULT 0'],
  ['payslips', 'auto_ded', 'DECIMAL(12,2) NOT NULL DEFAULT 0'],
  ['payslips', 'auto_note', 'VARCHAR(255) NULL'],
  ['payslips', 'on_hold', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['payslips', 'hold_note', 'VARCHAR(255) NULL'],
  ['offers', 'incentive_annual', 'DECIMAL(12,2) NOT NULL DEFAULT 0'],
  ['employees', 'shift_id', 'INT NULL'],
  ['employees', 'confirmation_date', 'DATE NULL'],
  ['attendance', 'in_ip', 'VARCHAR(45) NULL'],
  ['attendance', 'in_device', 'VARCHAR(160) NULL'],
  ['attendance', 'out_ip', 'VARCHAR(45) NULL'],
  ['attendance', 'out_device', 'VARCHAR(160) NULL'],
  ['employees', 'mailbox_id', 'VARCHAR(40) NULL'],
  ['employees', 'mailbox_created_at', 'DATETIME NULL'],
  ['assets', 'mobile_no', 'VARCHAR(20) NULL'],
  ['employees', 'mailbox_locked_at', 'DATETIME NULL'],
];

async function addMissingColumns() {
  const existing = await db.q('SELECT TABLE_NAME t, COLUMN_NAME c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE()');
  const have = new Set(existing.map((r) => `${r.t}.${r.c}`));
  for (const [table, col, def] of COLUMNS) {
    if (!have.has(`${table}.${col}`)) await db.q(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${def}`);
  }
}

async function migrate() {
  for (const sql of TABLES) await db.q(sql);
  await addMissingColumns();
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await db.q('INSERT IGNORE INTO settings (k, v) VALUES (?, ?)', [k, v]);
  }
  if ((await db.val('SELECT COUNT(*) FROM departments')) === 0) {
    for (const d of ['Human Resources', 'Engineering', 'Sales', 'Marketing', 'Operations', 'Finance', 'Customer Support']) {
      await db.q('INSERT INTO departments (name) VALUES (?)', [d]);
    }
  }
  if ((await db.val('SELECT COUNT(*) FROM leave_types')) === 0) {
    for (const lt of [
      ['Casual Leave', 'CL', 12, 1],
      ['Sick Leave', 'SL', 6, 1],
      ['Earned Leave', 'EL', 15, 1],
      ['Leave Without Pay', 'LWP', 0, 0],
    ]) {
      await db.q('INSERT INTO leave_types (name, code, annual_quota, is_paid) VALUES (?,?,?,?)', lt);
    }
  }
  if ((await db.val('SELECT COUNT(*) FROM offer_templates')) === 0) {
    const { BUILTIN_TEMPLATES } = require('./offerTemplates');
    for (const [name, kw, body, def] of BUILTIN_TEMPLATES) {
      await db.q('INSERT INTO offer_templates (name, match_keywords, body, is_default) VALUES (?,?,?,?)', [name, kw, body, def]);
    }
  }
  // OJT team target is now written in the template itself (no separate field)
  await db.q("UPDATE offer_templates SET body = REPLACE(body, '{{ojt_team_target}}', '10 admissions OR ₹10,00,000 total team revenue') WHERE body LIKE '%{{ojt_team_target}}%'");
  // v3: no OJT point in offer letters; CTC break-up without PF / gratuity (Retirals) section
  if ((await db.val("SELECT v FROM settings WHERE k = 'offer_v3_done'")) !== '1') {
    await db.q("UPDATE offer_templates SET name = 'Academic Counsellor / Standard' WHERE name = 'Academic Counsellor / Standard (with OJT)'");
    await db.q("UPDATE settings SET v = '0' WHERE k IN ('ctc_include_pf', 'gratuity_pct')");
    await db.q("INSERT INTO settings (k, v) VALUES ('offer_v3_done', '1') ON DUPLICATE KEY UPDATE v = '1'");
  }
  for (const t of await db.q("SELECT id, body FROM offer_templates WHERE body LIKE '%On-the-Job Training (OJT)%' AND body LIKE '%{{annexure}}%'")) {
    const body = String(t.body).replace(/<li[^>]*><b>On-the-Job Training \(OJT\):<\/b>[\s\S]*?<\/li>\s*/g, '');
    if (body !== t.body) await db.q('UPDATE offer_templates SET body = ?, updated_at = NOW() WHERE id = ?', [body, t.id]);
  }
  // Offer letter format v2 (numbered terms + Annexure-I CTC break-up): upgrade the built-in templates once.
  // The previous text is kept as an inactive "(old format)" copy so nothing edited by HR is lost.
  {
    const { BUILTIN_TEMPLATES } = require('./offerTemplates');
    for (const [name, , body] of BUILTIN_TEMPLATES) {
      const t = await db.row('SELECT * FROM offer_templates WHERE name = ? ORDER BY id LIMIT 1', [name]);
      if (!t || String(t.body).includes('{{annexure}}')) continue;
      await db.q('INSERT INTO offer_templates (name, match_keywords, body, is_default, active) VALUES (?,?,?,0,0)', [`${name} (old format)`, '', t.body]);
      await db.q('UPDATE offer_templates SET body = ?, updated_at = NOW() WHERE id = ?', [body, t.id]);
    }
  }
  if ((await db.val('SELECT COUNT(*) FROM designations')) === 0) {
    const dept = await db.val("SELECT id FROM departments WHERE name LIKE '%Sales%' OR name LIKE '%Admission%' ORDER BY id LIMIT 1");
    const tpl = async (like) => db.val('SELECT id FROM offer_templates WHERE name LIKE ? ORDER BY id LIMIT 1', [like]);
    for (const [name, like] of [
      ['Academic Counsellor', 'Academic Counsellor%'],
      ['ATL (Assistant Team Lead)', 'Assistant Team Leader%'],
      ['TL (Team Leader)', 'Assistant Team Leader%'],
      ['Sales Manager', 'Sales Manager%'],
    ]) {
      await db.q('INSERT IGNORE INTO designations (name, department_id, template_id) VALUES (?,?,?)', [name, dept || null, (await tpl(like)) || null]);
    }
  }
  // Shifts: the old single company timing (Settings) becomes the default "General Shift".
  if ((await db.val('SELECT COUNT(*) FROM shifts')) === 0) {
    const st = {};
    (await db.q("SELECT k, v FROM settings WHERE k IN ('shift_start','shift_end','grace_minutes','full_day_hours','half_day_hours','weekly_off')")).forEach((r) => { st[r.k] = r.v; });
    await db.q('INSERT INTO shifts (name, shift_type, start_time, end_time, grace_minutes, full_day_hours, half_day_hours, weekly_off, is_default) VALUES (?,?,?,?,?,?,?,?,1)', [
      'General Shift', 'fixed', st.shift_start || '10:00', st.shift_end || '19:00', Number(st.grace_minutes || 0), Number(st.full_day_hours || 8), Number(st.half_day_hours || 4), st.weekly_off || '0',
    ]);
  }
  // One time: the company's shifts (admin can edit / deactivate them in Attendance -> Shifts)
  if ((await db.val("SELECT v FROM settings WHERE k = 'shifts_seeded'")) !== '1') {
    const SEED = [
      // name, type, start, end, full-day hours, colour
      ['Sales Team', 'flexible', '10:00', '19:00', 8, '#16a34a'],
      ['Online Team (Noida)', 'fixed', '09:45', '18:30', 8, '#0b74de'],
      ['Patna & Noida Office - Shift', 'fixed', '10:00', '18:00', 7.5, '#7c3aed'],
      ['Bihar (Except Patna) - Shift', 'fixed', '09:30', '17:30', 7.5, '#d97706'],
      ['Skills Function - Shift', 'fixed', '09:00', '17:00', 7.5, '#0891b2'],
      ['Patna Office', 'fixed', '10:05', '18:05', 7.5, '#db2777'],
      ['New Noida and Delhi Shift', 'fixed', '10:05', '18:05', 7.5, '#4f46e5'],
      ['Marwadi Team', 'fixed', '11:00', '20:00', 8, '#65a30d'],
    ];
    for (const [name, type, a, b, full, color] of SEED) {
      if (await db.val('SELECT id FROM shifts WHERE name = ?', [name])) continue;
      await db.q('INSERT INTO shifts (name, shift_type, start_time, end_time, grace_minutes, full_day_hours, half_day_hours, weekly_off, missed_out, color) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [name, type, a, b, type === 'flexible' ? 0 : 15, full, 4, '0', 'half_day', color]);
    }
    await db.q("INSERT INTO settings (k, v) VALUES ('shifts_seeded', '1') ON DUPLICATE KEY UPDATE v = '1'");
  }
  await db.q(
    "INSERT INTO settings (k, v) VALUES ('schema_version', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)",
    [String(SCHEMA_VERSION)]
  );
}

module.exports = { migrate, DEFAULT_OFFER_TEMPLATE, DEFAULT_SETTINGS };
