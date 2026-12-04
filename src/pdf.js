'use strict';
// Offer letter → PDF (pure JS: html-to-pdfmake + pdfmake, so it runs on shared hosting without a browser).
const PdfPrinter = require('pdfmake');
const htmlToPdfmake = require('html-to-pdfmake');
const { JSDOM } = require('jsdom');
const db = require('./db');
const settings = require('./settings');

let printer = null;
function getPrinter() {
  if (!printer) {
    const vfsMod = require('pdfmake/build/vfs_fonts.js');
    const v = vfsMod.pdfMake ? vfsMod.pdfMake.vfs : vfsMod;
    const f = (n) => Buffer.from(v[n], 'base64');
    printer = new PdfPrinter({
      Roboto: { normal: f('Roboto-Regular.ttf'), bold: f('Roboto-Medium.ttf'), italics: f('Roboto-Italic.ttf'), bolditalics: f('Roboto-MediumItalic.ttf') },
    });
  }
  return printer;
}

let win = null;
const getWindow = () => win || (win = new JSDOM('').window);

/** Replace /logo?v=ID images with an embedded data URL sized for the page. */
async function embedLogo(html) {
  const m = html.match(/<img[^>]*src="\/logo\?v=(\d+)[^"]*"[^>]*>/);
  if (!m) return html;
  const f = (await db.row("SELECT mime, data FROM files WHERE owner_type = 'company' AND doc_type = 'logo' ORDER BY id DESC LIMIT 1")) || (await db.row('SELECT mime, data FROM files WHERE id = ?', [m[1]]));
  if (!f) return html.replace(m[0], '');
  let w = 0;
  let h = 0;
  if (f.mime === 'image/png' && f.data.length > 24) { w = f.data.readUInt32BE(16); h = f.data.readUInt32BE(20); }
  const maxH = 95;
  const maxW = 300;
  let ph = maxH;
  let pw = w && h ? (w / h) * maxH : maxH;
  if (pw > maxW) { ph = (ph * maxW) / pw; pw = maxW; }
  const img = `<img src="data:${f.mime};base64,${f.data.toString('base64')}" width="${Math.round(pw)}" height="${Math.round(ph)}">`;
  return html.replace(m[0], img);
}

function prepare(html) {
  let h = String(html || '')
    .replace(/background:\s*#/g, 'background-color:#')
    .replace(/<br>\s*(?=<\/div>)/g, '')
    .replace(/>\s+</g, '><');
  // letterhead underline (CSS borders on divs are not drawn in PDF)
  const lh = h.indexOf('border-bottom:2px solid #2b6cb0');
  if (lh >= 0) {
    const p = h.indexOf('<p', lh);
    if (p > 0) h = h.slice(0, p) + '<hr>' + h.slice(p);
  }
  return h;
}

/** Render letter HTML to a PDF Buffer. */
async function letterPdf(html, { title = 'Offer Letter' } = {}) {
  const s = await settings.all();
  const body = await embedLogo(prepare(html));
  const content = htmlToPdfmake(body, {
    window: getWindow(),
    tableAutoSize: true,
    defaultStyles: {
      p: { margin: [0, 0, 0, 5] },
      h3: { fontSize: 11.5, bold: true, margin: [0, 7, 0, 3] },
      hr: { margin: [0, 4, 0, 10] },
      div: { margin: [0, 0, 0, 0] },
      ul: { margin: [10, 0, 0, 6] },
      li: { margin: [0, 1, 0, 1] },
      td: { margin: [4, 3, 4, 3] },
      th: { margin: [4, 3, 4, 3], bold: true },
    },
  });
  const pageW = 595.28 - 96;
  (function fix(nodes) {
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      if (n.table) n.dontBreakRows = true;
      if (n.canvas) n.canvas.forEach((c) => { if (c.type === 'line') { c.x2 = pageW; c.lineColor = '#2b6cb0'; c.lineWidth = 1.5; } });
      if (Array.isArray(n.stack)) fix(n.stack);
      if (Array.isArray(n.text)) fix(n.text);
    }
  })(content);
  // keep the signature / acceptance block together on one page
  const txt = (n) => (typeof n === 'string' ? n : n && n.text ? (Array.isArray(n.text) ? n.text.map(txt).join('') : txt(n.text)) : '');
  const sig = content.findIndex((n) => /^For\s/.test(txt(n).trim()));
  if (sig > 0) content.push({ stack: content.splice(sig), unbreakable: true });
  const footerText = `${String(s.company_name || '').toUpperCase()}  |  HR DOCUMENT`;
  const doc = getPrinter().createPdfKitDocument({
    info: { title, author: s.company_name || 'HR' },
    pageSize: 'A4',
    pageMargins: [48, 40, 48, 50],
    content,
    defaultStyle: { font: 'Roboto', fontSize: 10, lineHeight: 1.25, color: '#1f2937' },
    footer: (page, pages) => ({
      margin: [48, 14, 48, 0],
      columns: [
        { text: footerText, fontSize: 8, color: '#6b7280' },
        { text: `Page ${page} of ${pages}`, alignment: 'right', fontSize: 8, color: '#6b7280' },
      ],
    }),
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

const pdfFileName = (name, prefix = 'Offer_Letter') => `${prefix}_${String(name || 'Candidate').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}.pdf`;

module.exports = { letterPdf, pdfFileName };
