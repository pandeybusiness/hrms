'use strict';
// Small server-side SVG charts (no library). Fixed categorical order, thin marks, one axis,
// legend for 2+ series, hover tooltips via data-tip (see public/app.js).
const C = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#ec4647', neutral: '#94a3b8' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });

function niceMax(v) {
  if (v <= 0) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
/** Rounded-top bar path anchored to the baseline. */
function bar(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function legend(series) {
  if (series.length < 2) return '';
  return `<div class="ch-leg">${series.map((s, i) => `<span><i style="background:${s.color || C[i]}"></i>${esc(s.name)}</span>`).join('')}</div>`;
}

/** Vertical grouped bars. labels: [..], series: [{name, values, color?}] */
function bars({ labels, series, height = 240, unit = '', showValues = true }) {
  const W = 640, H = height, pl = 36, pr = 8, pt = 22, pb = 34;
  const vals = series.flatMap((s) => s.values.map((v) => Number(v) || 0));
  let max = niceMax(Math.max(0, ...vals));
  if (vals.every(Number.isInteger)) max = Math.max(4, Math.ceil(max / 4) * 4); // whole-number ticks for counts
  const iw = W - pl - pr, ih = H - pt - pb;
  const gw = iw / Math.max(1, labels.length);
  const bw = Math.max(6, Math.min(40, (gw * 0.7) / series.length - 2));
  let g = '';
  for (let t = 0; t <= 4; t++) {
    const y = pt + ih - (ih * t) / 4;
    g += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" class="ch-grid"/><text x="${pl - 6}" y="${y + 4}" class="ch-ax" text-anchor="end">${fmt((max * t) / 4)}</text>`;
  }
  labels.forEach((lb, i) => {
    const gx = pl + gw * i + (gw - (bw + 2) * series.length + 2) / 2;
    series.forEach((s, k) => {
      const v = Number(s.values[i]) || 0, h = (v / max) * ih, x = gx + k * (bw + 2), y = pt + ih - h;
      const tip = `${lb} · ${s.name}: ${fmt(v)}${unit}`;
      g += `<g data-tip="${esc(tip)}"><rect x="${x - 2}" y="${pt}" width="${bw + 4}" height="${ih}" fill="transparent"/><path d="${bar(x, y, bw, h)}" fill="${s.color || C[k]}"/></g>`;
      if (showValues && v && (series.length === 1 || labels.length <= 6)) g += `<text x="${x + bw / 2}" y="${y - 5}" class="ch-val" text-anchor="middle">${fmt(v)}</text>`;
    });
    g += `<text x="${pl + gw * i + gw / 2}" y="${H - pb + 16}" class="ch-ax" text-anchor="middle">${esc(lb)}</text>`;
  });
  return `<div class="ch">${legend(series)}<svg viewBox="0 0 ${W} ${H}" class="ch-svg" role="img">${g}<line x1="${pl}" x2="${W - pr}" y1="${pt + ih}" y2="${pt + ih}" class="ch-base"/></svg></div>`;
}

/** Horizontal bars for many categories (e.g. headcount per department). items: [{label, value, href?}] */
function hbars({ items, color = C[0], unit = '' }) {
  if (!items.length) return '<div class="ch-empty">No data yet</div>';
  const max = Math.max(1, ...items.map((x) => Number(x.value) || 0));
  return `<div class="ch-h">${items.map((x) => {
    const pct = ((Number(x.value) || 0) / max) * 100;
    const lab = x.href ? `<a href="${esc(x.href)}">${esc(x.label)}</a>` : esc(x.label);
    return `<div class="ch-hr" data-tip="${esc(`${x.label}: ${fmt(x.value)}${unit}`)}"><span class="ch-hl">${lab}</span><span class="ch-ht"><i style="width:${pct.toFixed(1)}%;background:${x.color || color}"></i></span><b>${fmt(x.value)}</b></div>`;
  }).join('')}</div>`;
}

/** Donut with a centre figure. items: [{label, value, color?}] */
function donut({ items, center, sub, size = 180 }) {
  const tot = items.reduce((a, x) => a + (Number(x.value) || 0), 0);
  const R = 70, r = 48, cx = 90, cy = 90;
  let a0 = -Math.PI / 2, g = '';
  if (!tot) g = `<circle cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="#eef2f7" stroke-width="${R - r}"/>`;
  items.forEach((x, i) => {
    const v = Number(x.value) || 0;
    if (!v) return;
    const a1 = a0 + (v / tot) * Math.PI * 2 - (items.filter((y) => Number(y.value)).length > 1 ? 0.02 : 0);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (ang, rad) => `${(cx + rad * Math.cos(ang)).toFixed(2)},${(cy + rad * Math.sin(ang)).toFixed(2)}`;
    const d = v === tot ? `M${cx - R},${cy}A${R},${R} 0 1 1 ${cx + R},${cy}A${R},${R} 0 1 1 ${cx - R},${cy}M${cx - r},${cy}A${r},${r} 0 1 0 ${cx + r},${cy}A${r},${r} 0 1 0 ${cx - r},${cy}Z`
      : `M${p(a0, R)}A${R},${R} 0 ${large} 1 ${p(a1, R)}L${p(a1, r)}A${r},${r} 0 ${large} 0 ${p(a0, r)}Z`;
    g += `<path d="${d}" fill="${x.color || C[i]}" fill-rule="evenodd" data-tip="${esc(`${x.label}: ${fmt(v)} (${Math.round((v / tot) * 100)}%)`)}"/>`;
    a0 += (v / tot) * Math.PI * 2;
  });
  return `<div class="ch-donut"><svg viewBox="0 0 180 180" width="${size}" height="${size}" role="img">${g}<text x="90" y="90" text-anchor="middle" class="ch-dc">${esc(center ?? fmt(tot))}</text><text x="90" y="110" text-anchor="middle" class="ch-ds">${esc(sub || '')}</text></svg>
  <div class="ch-dl">${items.map((x, i) => `<div><i style="background:${x.color || C[i]}"></i><span>${esc(x.label)}</span><b>${fmt(x.value)}</b><em>${tot ? Math.round(((Number(x.value) || 0) / tot) * 100) : 0}%</em></div>`).join('')}</div></div>`;
}

module.exports = { bars, hbars, donut, C, STATUS };
