'use strict';
const router = require('express').Router();
const db = require('../db');
const U = require('../util');
const xlsx = require('../xlsx');
const { R, GROUPS, parse } = require('../reports');
const { ah } = require('../middleware');

router.get('/reports', ah(async (req, res) => {
  res.render('reports/index', { title: 'Reports', R, GROUPS });
}));

router.get('/reports/:key', ah(async (req, res) => {
  const rep = R[req.params.key];
  if (!rep) return res.redirect('/reports');
  const f = parse(req.query);
  const out = await rep.run(f);
  const period = rep.filters.includes('month') ? U.monthLabel(f.month) : rep.filters.includes('year') ? String(f.year) : `${U.fdate(f.from)} – ${U.fdate(f.to)}`;
  const fmt = req.query.format;
  if (fmt === 'xlsx' || fmt === 'csv') {
    const head = out.cols.map((c) => c.label);
    const rows = [head, ...out.rows];
    if (out.totals) rows.push(out.totals);
    const name = `${req.params.key}-${(rep.filters.includes('month') ? f.month : rep.filters.includes('year') ? f.year : `${f.from}_to_${f.to}`)}`;
    if (fmt === 'csv') {
      const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send('﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n'));
    }
    return xlsx.send(res, `${name}.xlsx`, [{ name: rep.title.slice(0, 31), rows, widths: out.cols.map((c) => c.w || (c.num ? 11 : 16)) }]);
  }
  const departments = await db.q('SELECT id, name FROM departments ORDER BY name');
  const employees = await db.q("SELECT id, emp_code, full_name FROM employees WHERE status <> 'onboarding' OR date_of_joining <= CURDATE() ORDER BY full_name");
  res.render('reports/view', { title: rep.title, rep, key: req.params.key, f, out, period, departments, employees, R, GROUPS });
}));

module.exports = router;
