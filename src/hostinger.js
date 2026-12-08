'use strict';
// Hostinger email integration.
//  - Hostinger API (developers.hostinger.com, hPanel → API token): create / delete mailboxes, change mailbox password.
//  - Mail API (api.mail.hostinger.com, Agentic Mail → API access token): read and send mail of the HR mailbox.
// The two services use different tokens; both are stored in Settings (admin only) and never sent to the browser.
const settings = require('./settings');

const HAPI = 'https://developers.hostinger.com';
const MAPI = 'https://api.mail.hostinger.com';

class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

async function call(base, token, method, path, body, { raw = false, timeout = 25000 } = {}) {
  if (!token) throw new ApiError('Hostinger API token is not set (Settings → Hostinger Mail).', 0, 'NO_TOKEN');
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: raw ? '*/*' : 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new ApiError(e.name === 'TimeoutError' ? 'Hostinger did not respond in time. Try again.' : `Could not reach Hostinger: ${e.message}`, 0, 'NETWORK');
  }
  if (res.status === 204) return null;
  if (!res.ok) {
    let j = null;
    try { j = await res.json(); } catch (e) { /* not json */ }
    let msg = (j && (j.error || j.message)) || `Hostinger returned HTTP ${res.status}`;
    const errs = j && (j.errors || (j.params && j.params.errors));
    if (errs && typeof errs === 'object') {
      const first = Object.values(errs).flat().filter((x) => typeof x === 'string');
      if (first.length) msg += ` – ${first.join(' ')}`;
    }
    if (res.status === 401) msg = 'Hostinger rejected the API token (401). Check the token in Settings → Hostinger Mail.';
    if (res.status === 429) msg = 'Too many requests to Hostinger right now. Wait a minute and try again.';
    throw new ApiError(msg, res.status, j && j.code);
  }
  if (raw) return res;
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}

const hapi = async (method, path, body, opts) => call(HAPI, await settings.get('hostinger_api_token'), method, path, body, opts);
const mapi = async (method, path, body, opts) => call(MAPI, await settings.get('hostinger_mail_token'), method, path, body, opts);
const unwrap = (r) => (r && r.data !== undefined ? r.data : r);

/* ------------------------------------------------------------------ */
/* Mailbox accounts (Hostinger API)                                    */
/* ------------------------------------------------------------------ */

async function listOrders() {
  return unwrap(await hapi('GET', '/api/mail/v1/orders?per_page=100')) || [];
}

async function orderId() {
  const id = await settings.get('hostinger_mail_order_id');
  if (!id) throw new ApiError('Choose the email order (domain) in Settings → Hostinger Mail.', 0, 'NO_ORDER');
  return id;
}

async function listMailboxes(search) {
  const q = search ? `&search=${encodeURIComponent(search)}` : '';
  return unwrap(await hapi('GET', `/api/mail/v1/orders/${encodeURIComponent(await orderId())}/mailboxes?per_page=100${q}`)) || [];
}

async function findMailbox(address) {
  const a = String(address || '').toLowerCase();
  return (await listMailboxes(a.split('@')[0])).find((m) => String(m.address).toLowerCase() === a) || null;
}

/** Create a mailbox. Returns {id, address, status}. */
async function createMailbox(localPart, password) {
  return unwrap(await hapi('POST', `/api/mail/v1/orders/${encodeURIComponent(await orderId())}/mailboxes`, { local_part: localPart, password }));
}

async function changeMailboxPassword(mailboxId, password) {
  return hapi('PATCH', `/api/mail/v1/mailboxes/${encodeURIComponent(mailboxId)}/password`, { password });
}

async function deleteMailbox(mailboxId) {
  return hapi('DELETE', `/api/mail/v1/mailboxes/${encodeURIComponent(mailboxId)}`);
}

/* ---------- address + default password from the employee ---------- */

const letters = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);

const LOCAL_PATTERNS = {
  'first.last': 'firstname.lastname',
  firstlast: 'firstnamelastname',
  'first.l': 'firstname.l',
  first: 'firstname',
  'f.last': 'f.lastname',
};

/** Suggested local part (before @) for a name, e.g. "Karan Rajput" → karan.rajput */
function localPartFor(name, pattern) {
  const w = letters(name);
  if (!w.length) return '';
  const first = w[0], last = w.length > 1 ? w[w.length - 1] : '';
  let lp;
  switch (pattern) {
    case 'firstlast': lp = first + last; break;
    case 'first.l': lp = last ? `${first}.${last[0]}` : first; break;
    case 'first': lp = first; break;
    case 'f.last': lp = last ? `${first[0]}.${last}` : first; break;
    default: lp = last ? `${first}.${last}` : first;
  }
  return lp.slice(0, 50);
}

const LOCAL_RE = /^(?=[a-z0-9])(?=.*[a-z0-9]$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const validLocal = (lp) => LOCAL_RE.test(lp) && lp.length <= 50;

/**
 * Default mailbox password from a pattern.
 * Tokens: {NAME4} = first 4 letters in CAPS, {Name4} = first letter capital + 3 small, {name4} = small,
 *         {MOB4} = last 4 digits of the mobile number, {YYYY} = joining / current year. Anything else is literal.
 * Hostinger needs 8+ chars with an uppercase, a lowercase, a digit and a special character.
 */
function passwordFor(emp, pattern) {
  const w = letters(emp.full_name).join('');
  const n4 = (w + 'xxxx').slice(0, 4);
  const digits = String(emp.phone || '').replace(/\D/g, '');
  const mob4 = digits.length >= 4 ? digits.slice(-4) : String(Math.floor(1000 + Math.random() * 9000));
  const year = String(emp.date_of_joining || '').slice(0, 4) || String(new Date().getFullYear());
  return String(pattern || '{Name4}@{MOB4}')
    .replace(/\{NAME4\}/g, n4.toUpperCase())
    .replace(/\{Name4\}/g, n4[0].toUpperCase() + n4.slice(1))
    .replace(/\{name4\}/g, n4)
    .replace(/\{MOB4\}/g, mob4)
    .replace(/\{YYYY\}/g, year);
}

/** Problems with a mailbox password per Hostinger's rules ([] = ok). */
function passwordProblems(p) {
  const out = [];
  p = String(p || '');
  if (p.length < 8 || p.length > 50) out.push('8–50 characters');
  if (!/[A-Z]/.test(p)) out.push('a CAPITAL letter');
  if (!/[a-z]/.test(p)) out.push('a small letter');
  if (!/\d/.test(p)) out.push('a number');
  if (!/[^A-Za-z0-9]/.test(p)) out.push('a special character like @ # $');
  return out;
}

/* ------------------------------------------------------------------ */
/* HR mailbox contents (Mail API)                                      */
/* ------------------------------------------------------------------ */

let meCache = null;
async function me(fresh) {
  if (!fresh && meCache && meCache.at > Date.now() - 10 * 60e3) return meCache.v;
  const v = unwrap(await mapi('GET', '/api/v1/me'));
  meCache = { at: Date.now(), v };
  return v;
}

/** {resourceId, address} of the HR mailbox chosen in Settings (or the token's only mailbox). */
async function hrBox() {
  const want = await settings.get('hr_mailbox_id');
  const m = await me();
  const boxes = (m && m.mailboxes) || [];
  const box = boxes.find((b) => b.resourceId === want) || (boxes.length === 1 ? boxes[0] : null);
  if (!box) throw new ApiError(boxes.length ? 'Choose the HR mailbox in Settings → Hostinger Mail.' : 'The Mail API token has no mailboxes.', 0, 'NO_MAILBOX');
  return box;
}

const B = (box) => `/api/v1/mailboxes/${encodeURIComponent(box.resourceId)}`;
const F = (folder) => `/folders/${encodeURIComponent(folder || 'INBOX')}`;

async function folders(box) {
  return unwrap(await mapi('GET', `${B(box)}/folders?perPage=100`)) || [];
}

async function messages(box, folder, page = 1, perPage = 30) {
  const r = await mapi('GET', `${B(box)}${F(folder)}/messages?page=${page}&perPage=${perPage}&sort=-date`);
  return { list: (r && r.data) || [], pagination: (r && r.pagination) || { page, perPage, total: 0, totalPages: 1 } };
}

async function search(box, folder, q, page = 1, perPage = 30) {
  const r = await mapi('POST', `${B(box)}${F(folder)}/messages/search?page=${page}&perPage=${perPage}&sort=-date`, { text: q });
  return { list: (r && r.data) || [], pagination: (r && r.pagination) || { page, perPage, total: 0, totalPages: 1 } };
}

async function message(box, folder, uid) {
  return unwrap(await mapi('GET', `${B(box)}${F(folder)}/messages/${encodeURIComponent(uid)}`));
}

async function messageText(box, folder, uid) {
  return unwrap(await mapi('GET', `${B(box)}${F(folder)}/messages/${encodeURIComponent(uid)}/text`)) || {};
}

async function attachment(box, folder, uid, attId) {
  return mapi('GET', `${B(box)}${F(folder)}/messages/${encodeURIComponent(uid)}/attachments/${encodeURIComponent(attId)}`, null, { raw: true, timeout: 60000 });
}

async function setFlags(box, folder, uid, add, remove) {
  const body = {};
  if (add && add.length) body.addFlags = add;
  if (remove && remove.length) body.removeFlags = remove;
  return mapi('PATCH', `${B(box)}${F(folder)}/messages/${encodeURIComponent(uid)}`, body);
}

async function move(box, folder, uid, to) {
  return mapi('POST', `${B(box)}${F(folder)}/messages/${encodeURIComponent(uid)}/move`, { targetFolder: to });
}

async function remove(box, folder, uid) {
  return mapi('DELETE', `${B(box)}${F(folder)}/messages/${encodeURIComponent(uid)}`);
}

/** payload: {to[], cc[], bcc[], subject, html, text, attachments[{filename, content(base64), contentType}], inReplyTo|forwardOf {uid, folder}} */
async function send(box, payload) {
  const displayName = (await settings.get('mail_from_name')) || (await settings.get('company_name'));
  return mapi('POST', `${B(box)}/send`, { displayName, ...payload }, { timeout: 60000 });
}

/** Mailbox of any address the Mail API token can reach (null if not reachable). */
async function boxFor(address) {
  if (!address || !(await settings.get('hostinger_mail_token'))) return null;
  const a = String(address).toLowerCase();
  const find = (m) => ((m && m.mailboxes) || []).find((b) => String(b.address).toLowerCase() === a) || null;
  const hit = find(await me());
  // a mailbox created a few minutes ago is not in the cached list yet: re-read it (at most once a minute)
  if (!hit && meCache && meCache.at < Date.now() - 60e3) return find(await me(true));
  return hit;
}

/** Inbox / sent totals for a mailbox (cached 5 min). */
const statsCache = new Map();
async function boxStats(box) {
  const c = statsCache.get(box.resourceId);
  if (c && c.at > Date.now() - 5 * 60e3) return c.v;
  const fs = await folders(box);
  const inbox = fs.find((f) => String(f.path).toUpperCase() === 'INBOX') || {};
  const sent = fs.find((f) => f.specialUse === '\\Sent') || {};
  const v = { inbox: Number(inbox.messageCount) || 0, unread: Number(inbox.unreadCount) || 0, sent: Number(sent.messageCount) || 0, sentPath: sent.path || null };
  statsCache.set(box.resourceId, { at: Date.now(), v });
  return v;
}

/* Unread count for the nav badge – cached, refreshed in the background, never blocks a page. */
let unread = { at: 0, n: 0, busy: false };
function unreadCount() {
  if (!unread.busy && unread.at < Date.now() - 2 * 60e3) {
    unread.busy = true;
    (async () => {
      try {
        if (!(await settings.get('hostinger_mail_token'))) { unread = { at: Date.now(), n: 0, busy: false }; return; }
        const box = await hrBox();
        const f = (await folders(box)).find((x) => String(x.path).toUpperCase() === 'INBOX');
        unread = { at: Date.now(), n: f ? Number(f.unreadCount) || 0 : 0, busy: false };
      } catch (e) {
        unread = { at: Date.now(), n: 0, busy: false };
      }
    })();
  }
  return unread.n;
}
function touchUnread() { unread.at = 0; }
function resetCache() { meCache = null; unread.at = 0; }

module.exports = {
  ApiError, listOrders, listMailboxes, findMailbox, createMailbox, changeMailboxPassword, deleteMailbox,
  LOCAL_PATTERNS, localPartFor, validLocal, passwordFor, passwordProblems,
  me, hrBox, boxFor, boxStats, folders, messages, search, message, messageText, attachment, setFlags, move, remove, send, unreadCount, touchUnread, resetCache,
};
