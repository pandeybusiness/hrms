# Custin HRMS & Payroll

A complete HRMS for **hrms.custin.in**, built with Node.js (Express + EJS) and MySQL.

## Hiring → Onboarding flow

1. **Hiring.** Create job openings. They are published on the public **Careers page** (`/careers`), where candidates apply online with their resume. HR can also add candidates manually.
2. **Screening and shortlist.** Shortlist or reject candidates, or put them on hold. The candidate gets an automatic email.
3. **Interviews.** Schedule rounds (HR / Technical / Managerial …). The candidate and the interviewer both get emails. Record feedback, a rating and a pass/fail result.
4. **Selection.** Mark the candidate as selected, which sends an email.
5. **Offer letter.** The letter is generated from an editable template, with a CTC break-up worked out automatically. It is emailed with a secure link where the candidate can **Accept (digital signature) or Decline** online. The letter can be printed or saved as PDF.
6. **Offer accepted.** The **Employee ID is generated automatically** (for example `CUS0001`; the format is configurable) and the onboarding form link is emailed. HR is notified.
7. **Onboarding form.** The joiner fills in personal, address, emergency, PAN/Aadhaar/UAN and bank details, and uploads documents (photo, PAN, Aadhaar, certificates, relieving letter, cheque).
8. **HR verification.** HR uses a joining checklist and can send the form back for correction. **Activate** creates the HRMS login and emails a welcome message with credentials.

## Other modules

- **Employees:** profile, documents, salary structure, login/roles, leave history, exit.
- **Attendance:** daily marking by HR, employee check-in/out (office or WFH), monthly register.
- **Leave:** leave types and quotas, apply/approve/reject with email, balances, holidays, weekly offs.
- **Payroll:**
  - Monthly run, with LOP taken from attendance and pro-rata for joining or exit dates.
  - Statutory deductions: PF (12%, with the ₹15k wage cap), ESI (0.75% / 3.25%), professional tax and TDS.
  - Finalize the run, email the payslips, and export a payroll CSV and a bank-transfer CSV.
- **Employee self-service:** dashboard, attendance, leaves, payslips, password change.
- **Email:**
  - Works with **Hostinger Email**, **Gmail / Google Workspace** (App Password), Microsoft 365 or any SMTP server.
  - Every email template can be edited.
  - The **Email Log** shows the status of each email sent.
- **Roles:** Admin, HR, Employee.

Uploaded files are stored **in MySQL**, so redeploying never deletes resumes or documents.

---

## Deploy on Hostinger (auto-deploy from GitHub)

### 1. Node.js app

In hPanel go to **Websites → Add website → Node.js app** and choose **Import Git repository**:

- Connect GitHub and pick `pandeybusiness/hrms`, branch `main`.
- Domain: `hrms.custin.in`
- Node version: 20 or 22
- Entry file: `server.js`. The start command is `npm start`.

Once connected to GitHub, **every `git push` to `main` redeploys automatically**.

### 2. Environment variables

Set these in the Node.js app settings (see `.env.example`):

| Variable | Value |
|---|---|
| `APP_URL` | `https://hrms.custin.in` |
| `DB_HOST` | `srv1741.hstgr.io` (allow access under **Databases → Remote MySQL** → *Any Host*; if it still fails, try `localhost`) |
| `DB_PORT` | `3306` |
| `DB_NAME` | `u732474363_hrms` |
| `DB_USER` | `u732474363_hrms` |
| `DB_PASSWORD` | *your DB password* |
| `SESSION_SECRET` | a long random string |
| `NODE_ENV` | `production` |

### 3. First run

1. Open `https://hrms.custin.in`. Tables are created automatically, and you are taken to **/setup** to create the Admin account.
2. Go to **Settings → Email** and choose the provider:
   - **Hostinger:** `smtp.hostinger.com`, port 465, SSL. Use the full mailbox (for example `hr@custin.in`) and its password.
   - **Gmail:** `smtp.gmail.com`, port 465, SSL. Use your Gmail address and a 16-character **App Password**. Create it at myaccount.google.com → Security → App passwords; 2-Step Verification must be on.
3. Click **Send test email** to check the email settings.
4. Set the **Company** details, the **Employee ID** prefix, the **Payroll** percentages and the **Offer letter** template.

Health check: `https://hrms.custin.in/healthz` shows whether the database is connected.

## Local development

```bash
npm install
cp .env.example .env   # fill in DB details
npm run dev            # http://localhost:3000
npm run check          # compile all views and modules
node scripts/render-test.js
```
