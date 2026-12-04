'use strict';
const router = require('express').Router();
const db = require('../db');
const { ah, STAFF } = require('../middleware');

/** Download / view an uploaded file. Staff: any file. Employee: only their own documents. */
router.get('/files/:id', ah(async (req, res) => {
  const f = await db.row('SELECT * FROM files WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).render('error', { title: 'Not found', message: 'File not found.' });
  const u = req.session.user;
  const allowed = STAFF.includes(u.role) || (f.owner_type === 'employee' && f.owner_id === u.employee_id);
  if (!allowed) return res.status(403).render('error', { title: 'Access denied', message: 'You cannot open this file.' });
  const inline = /^(image\/|application\/pdf)/.test(f.mime) && req.query.download === undefined;
  res.set('Content-Type', f.mime);
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(f.original_name)}"`);
  res.set('Cache-Control', 'private, max-age=0');
  res.send(f.data);
}));

module.exports = router;
