'use strict';
const crypto = require('crypto');

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const token = (bytes = 24) => crypto.randomBytes(bytes).toString('hex');

function tempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  const b = crypto.randomBytes(10);
  for (let i = 0; i < 10; i++) s += chars[b[i] % chars.length];
  return s + '@1';
}

const pad = (n) => String(n).padStart(2, '0');
/** Local date as YYYY-MM-DD */
function ymd(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function nowSql(d = new Date()) {
  return `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function hms(d = new Date()) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
/** Parse 'YYYY-MM-DD' (or 'YYYY-MM-DD HH:MM:SS') as a local date */
function parseDate(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}
function addDays(dateStr, n) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + n);
  return ymd(d);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function fdate(s) {
  const d = parseDate(s);
  if (!d) return '';
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
function fdatetime(s) {
  const d = parseDate(s);
  if (!d) return '';
  let h = d.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${fdate(s)}, ${h}:${pad(d.getMinutes())} ${ap}`;
}
function monthLabel(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}
function daysInMonth(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/** Indian number grouping: 12,34,567.00 */
function inr(n, decimals = 2) {
  const num = Number(n || 0);
  const neg = num < 0;
  const [int, dec] = Math.abs(num).toFixed(decimals).split('.');
  let out = int;
  if (int.length > 3) {
    const last3 = int.slice(-3);
    const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    out = rest + ',' + last3;
  }
  return (neg ? '-' : '') + out + (decimals ? '.' + dec : '');
}
const money = (n) => '₹ ' + inr(n);

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function twoDigits(n) {
  return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
}
function threeDigits(n) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return (h ? ONES[h] + ' Hundred' + (r ? ' ' : '') : '') + (r ? twoDigits(r) : '');
}
/** Indian-system words: 1250000 -> "Twelve Lakh Fifty Thousand Rupees Only" */
function amountInWords(amount) {
  let n = Math.round(Number(amount || 0));
  if (n === 0) return 'Zero Rupees Only';
  const parts = [];
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(threeDigits(crore) + ' Crore');
  if (lakh) parts.push(twoDigits(lakh) + ' Lakh');
  if (thousand) parts.push(twoDigits(thousand) + ' Thousand');
  if (n) parts.push(threeDigits(n));
  return parts.join(' ') + ' Rupees Only';
}

/** Replace {{key}} placeholders. Values are HTML-escaped unless key is listed in raw. */
function renderTpl(tpl, vars, raw = []) {
  return String(tpl || '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (m, k) => {
    if (!(k in vars)) return m;
    return raw.includes(k) ? String(vars[k] ?? '') : esc(vars[k]);
  });
}

const CANDIDATE_STATUSES = {
  applied: 'Applied',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  selected: 'Selected',
  offered: 'Offer Sent',
  offer_accepted: 'Offer Accepted',
  offer_declined: 'Offer Declined',
  hired: 'Hired',
  on_hold: 'On Hold',
  rejected: 'Rejected',
};

const BADGE = {
  open: 'green', active: 'green', approved: 'green', accepted: 'green', hired: 'green', selected: 'green', pass: 'green', verified: 'green', finalized: 'green', sent: 'blue', present: 'green',
  applied: 'gray', draft: 'gray', pending: 'amber', pending_manager: 'amber', scheduled: 'blue', interview: 'blue', shortlisted: 'blue', offered: 'blue', offer_accepted: 'green', submitted: 'blue', onboarding: 'amber', on_hold: 'amber', half_day: 'amber', wfh: 'blue',
  closed: 'gray', inactive: 'gray', completed: 'gray', cancelled: 'gray', withdrawn: 'gray', expired: 'gray', exited: 'gray', holiday: 'gray', leave: 'amber',
  rejected: 'red', declined: 'red', offer_declined: 'red', fail: 'red', absent: 'red', failed: 'red', lwp: 'red',
};
function badge(status, label) {
  const s = String(status || '');
  const text = label || CANDIDATE_STATUSES[s] || (s === 'pending_manager' ? 'With manager' : s === 'pending' ? 'Pending' : null) || s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return `<span class="badge badge-${BADGE[s] || 'gray'}">${esc(text)}</span>`;
}

const isEmail = (s) => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(String(s || ''));
const str = (v, max = 5000) => String(v ?? '').trim().slice(0, max);
const numOrNull = (v) => (v === '' || v === undefined || v === null || isNaN(Number(v)) ? null : Number(v));
const intOrNull = (v) => (v === '' || v === undefined || v === null || isNaN(parseInt(v, 10)) ? null : parseInt(v, 10));
const dateOrNull = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Distance in metres between two lat/lng points (haversine). */
function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

module.exports = {
  esc, token, tempPassword, ymd, nowSql, hms, parseDate, addDays, fdate, fdatetime, monthLabel, daysInMonth,
  inr, money, amountInWords, renderTpl, CANDIDATE_STATUSES, badge, isEmail, str, numOrNull, intOrNull, dateOrNull, round2, MONTHS_LONG, distanceM,
};

/* ---- Bulk import parsing ---- */
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const mkDate = (y, m, d) => {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
/** Accepts 2026-12-07, 07/12/2026, 7-12-26, 07 December 2026, 7 Dec 2026, December 7, 2026, Excel serial 46363. */
function parseAnyDate(v) {
  const s = String(v ?? '').trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return mkDate(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) return mkDate(+m[3], +m[2], +m[1]);
  if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]+)[ -](\d{2,4})$/i)) && MON[m[2].slice(0, 4).toLowerCase()] !== undefined) return mkDate(+m[3], MON[m[2].slice(0, 4).toLowerCase()], +m[1]);
  if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]+)[ -](\d{2,4})$/i)) && MON[m[2].slice(0, 3).toLowerCase()]) return mkDate(+m[3], MON[m[2].slice(0, 3).toLowerCase()], +m[1]);
  if ((m = s.match(/^([a-z]+) (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/i)) && MON[m[1].slice(0, 3).toLowerCase()]) return mkDate(+m[3], MON[m[1].slice(0, 3).toLowerCase()], +m[2]);
  if (/^\d{5}$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}
/** "₹36,000" / "36000.50" / "Rs 3.6 L" → number (L/lakh and k supported). */
function parseAmount(v) {
  const s = String(v ?? '').toLowerCase().replace(/rs\.?|inr|₹|,|\s/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(k|l|lakh|lac|lpa)?/);
  if (!m) return null;
  let n = Number(m[1]);
  if (m[2] === 'k') n *= 1000;
  else if (m[2]) n *= 100000;
  return n;
}
/** Split pasted text (tab-separated from Excel/Sheets, or CSV) into rows of cells. */
function parseTable(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  const tab = lines.some((l) => l.includes('\t'));
  return lines.map((line) => {
    if (tab) return line.split('\t').map((c) => c.trim());
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  });
}
module.exports.parseAnyDate = parseAnyDate;
module.exports.parseAmount = parseAmount;
module.exports.parseTable = parseTable;
