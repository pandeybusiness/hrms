'use strict';
// Company policies & documents: HR publishes, employees read and acknowledge.
const db = require('../db');
const U = require('../util');
const { ah, flash, upload, fileOf, saveFile, STAFF } = require('../middleware');

const CATS = ['General', 'HR Policy', 'Leave & Attendance', 'Code of Conduct', 'IT & Security', 'Travel & Expense', 'Forms & Templates', 'Handbook'];

/* ---------- staff ---------- */
const staff = require('express').Router();

staff.get('/policies', ah(async (req, res) => {
  const policies = await db.q(
    `SELECT p.*, f.original_name, f.size,
       (SELECT COUNT(*) FROM policy_acks a JOIN employees e ON e.id = a.employee_id WHERE a.policy_id = p.id AND e.status = 'active') acks
     FROM policies p LEFT JOIN files f ON f.id = p.file_id ORDER BY p.active DESC, p.category, p.title`
  );
  const active = Number(await db.val("SELECT COUNT(*) FROM employees WHERE status = 'active'"));
  const view = U.intOrNull(req.query.acks);
  let ackRows = null;
  if (view) {
    ackRows = await db.q(
      `SELECT e.id, e.emp_code, e.full_name, d.name dept, a.acked_at FROM employees e LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN policy_acks a ON a.employee_id = e.id AND a.policy_id = ? WHERE e.status = 'active' ORDER BY a.acked_at IS NULL DESC, e.full_name`, [view]
    );
  }
  res.render('policies/list', {
    title: 'Policies & Documents', policies, active, CATS, edit: U.intOrNull(req.query.edit), isNew: req.query.new === '1', view, ackRows,
  });
}));

staff.post('/policies', upload, ah(async (req, res) => {
  if (req.uploadError) { flash(req, 'error', req.uploadError); return res.redirect('/policies'); }
  const b = req.body;
  const id = U.intOrNull(b.id);
  const title = U.str(b.title, 150);
  if (!title) { flash(req, 'error', 'Give the policy a title.'); return res.redirect(id ? `/policies?edit=${id}` : '/policies?new=1'); }
  const data = {
    title, category: CATS.includes(b.category) ? b.category : 'General', summary: U.str(b.summary, 5000) || null,
    ack_required: b.ack_required ? 1 : 0, active: b.active === '0' ? 0 : 1, updated_at: U.nowSql(),
  };
  const f = fileOf(req, 'file');
  let pid = id;
  if (id) {
    const cur = await db.row('SELECT * FROM policies WHERE id = ?', [id]);
    if (!cur) return res.redirect('/policies');
    if (f) {
      data.file_id = await saveFile(f, 'policy', id, 'policy', 'hr');
      if (cur.file_id) await db.q("DELETE FROM files WHERE id = ? AND owner_type = 'policy'", [cur.file_id]);
      // a new version must be acknowledged again
      if (b.reack) await db.q('DELETE FROM policy_acks WHERE policy_id = ?', [id]);
    }
    await db.update('policies', data, id);
  } else {
    if (!f && !data.summary) { flash(req, 'error', 'Attach the policy document (PDF / DOC) or write its text.'); return res.redirect('/policies?new=1'); }
    pid = await db.insert('policies', { ...data, created_by: req.session.user.name });
    if (f) await db.update('policies', { file_id: await saveFile(f, 'policy', pid, 'policy', 'hr') }, pid);
  }
  flash(req, 'success', `"${title}" saved${data.active ? ' and visible to employees' : ''}.`);
  res.redirect('/policies');
}));

staff.post('/policies/:id/delete', ah(async (req, res) => {
  const p = await db.row('SELECT * FROM policies WHERE id = ?', [req.params.id]);
  if (p) {
    await db.q('DELETE FROM policy_acks WHERE policy_id = ?', [p.id]);
    if (p.file_id) await db.q("DELETE FROM files WHERE id = ? AND owner_type = 'policy'", [p.file_id]);
    await db.q('DELETE FROM policies WHERE id = ?', [p.id]);
    flash(req, 'success', `"${p.title}" deleted.`);
  }
  res.redirect('/policies');
}));

/* ---------- employee (any logged-in user with an employee profile) ---------- */
const me = require('express').Router();

async function myPolicies(empId) {
  return db.q(
    `SELECT p.id, p.title, p.category, p.summary, p.file_id, p.ack_required, p.updated_at, p.created_at, f.original_name, a.acked_at
     FROM policies p LEFT JOIN files f ON f.id = p.file_id LEFT JOIN policy_acks a ON a.policy_id = p.id AND a.employee_id = ?
     WHERE p.active = 1 ORDER BY (p.ack_required = 1 AND a.acked_at IS NULL) DESC, p.category, p.title`, [empId || 0]
  );
}

me.get('/me/policies', ah(async (req, res) => {
  res.render('policies/mine', { title: 'Company Policies', policies: await myPolicies(req.session.user.employee_id) });
}));

me.get('/api/me/policies', ah(async (req, res) => {
  res.json({ ok: true, policies: await myPolicies(req.session.user.employee_id) });
}));

me.post('/me/policies/:id/ack', ah(async (req, res) => {
  const empId = req.session.user.employee_id;
  const p = await db.row('SELECT id, title FROM policies WHERE id = ? AND active = 1', [req.params.id]);
  if (p && empId) await db.q('INSERT IGNORE INTO policy_acks (policy_id, employee_id) VALUES (?, ?)', [p.id, empId]);
  if (req.get('accept') && req.get('accept').includes('application/json')) return res.json({ ok: !!p });
  if (p) flash(req, 'success', `Thanks – you acknowledged "${p.title}".`);
  res.redirect(String(req.get('referer') || '').includes('/app') ? '/app#policies' : '/me/policies');
}));

/** Number of policies the employee still has to acknowledge (for badges). */
async function pendingCount(empId) {
  if (!empId) return 0;
  return Number(await db.val(
    'SELECT COUNT(*) FROM policies p WHERE p.active = 1 AND p.ack_required = 1 AND NOT EXISTS (SELECT 1 FROM policy_acks a WHERE a.policy_id = p.id AND a.employee_id = ?)', [empId]
  ));
}

module.exports = { staff, me, pendingCount, CATS, STAFF };
