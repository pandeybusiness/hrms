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

/** Render letter HTML to a PDF Buffer: logo on top of every page, company details in the footer. */
async function letterPdf(html, { title = 'Offer Letter' } = {}) {
  const s = await settings.all();
  let src = String(html || '');
  // the letterhead logo moves into the page header (repeated on every page)
  const hasLh = /<!--lh-->[\s\S]*?<!--\/lh-->/.test(src);
  src = src.replace(/<!--lh-->[\s\S]*?<!--\/lh-->/, '');
  const body = await embedLogo(prepare(src));
  const content = htmlToPdfmake(body, {
    window: getWindow(),
    tableAutoSize: true,
    defaultStyles: {
      p: { margin: [0, 0, 0, 6] },
      h3: { fontSize: 11.5, bold: true, margin: [0, 7, 0, 3] },
      hr: { margin: [0, 4, 0, 10] },
      div: { margin: [0, 0, 0, 0] },
      ul: { margin: [10, 0, 0, 6] },
      ol: { margin: [12, 2, 0, 6] },
      li: { margin: [0, 1, 0, 1] },
      td: { margin: [4, 3, 4, 3] },
      th: { margin: [4, 3, 4, 3], bold: true },
    },
  });
  const pageW = 595.28 - 110;
  (function fix(nodes) {
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      if (n.table) n.dontBreakRows = true;
      if (n.canvas) n.canvas.forEach((c) => { if (c.type === 'line') { c.x2 = pageW; c.lineColor = '#12295c'; c.lineWidth = 1.2; } });
      if (Array.isArray(n.stack)) fix(n.stack);
      if (Array.isArray(n.text)) fix(n.text);
      if (Array.isArray(n.ul)) fix(n.ul);
      if (Array.isArray(n.ol)) fix(n.ol);
    }
  })(content);
  // keep the signature / acceptance block together on one page
  const txt = (n) => (typeof n === 'string' ? n : n && n.text ? (Array.isArray(n.text) ? n.text.map(txt).join('') : txt(n.text)) : '');
  const sig = content.findIndex((n) => /^(For\s|Sincerely|Yours)/.test(txt(n).trim()));
  const isBreak = (n) => !!n && typeof n === 'object' && ((Array.isArray(n.style) && n.style.some((x) => /pdf-pagebreak-before/.test(x))) || (Array.isArray(n.stack) && isBreak(n.stack[0])));
  const annex = content.findIndex(isBreak);
  if (annex > 0) content[annex].pageBreak = 'before'; // Annexure starts on a new page
  if (sig > 0) {
    const end = annex > sig ? annex : content.length;
    const block = content.splice(sig, end - sig);
    content.splice(sig, 0, { stack: block, unbreakable: true });
  }

  let logo = null;
  if (hasLh) {
    const li = await logoImage();
    if (li) {
      const maxH = 44;
      const maxW = 190;
      let w = li.w && li.h ? (li.w / li.h) * maxH : maxW;
      let h = maxH;
      if (w > maxW) { h = (h * maxW) / w; w = maxW; }
      logo = { columns: [{ text: '', width: '*' }, { image: li.src, width: w, height: h }], margin: [55, 26, 55, 0] };
    } else {
      logo = { text: String(s.company_name || '').toUpperCase(), alignment: 'right', bold: true, fontSize: 16, color: '#12295c', margin: [55, 30, 55, 0] };
    }
  }
  const contact = [s.company_phone, s.hr_email, String(s.company_website || '').replace(/^https?:\/\//, '')].filter(Boolean).join('    |    ');
  const doc = getPrinter().createPdfKitDocument({
    info: { title, author: s.company_name || 'HR' },
    pageSize: 'A4',
    pageMargins: [55, hasLh ? 92 : 45, 55, 70],
    content,
    header: logo ? () => logo : undefined,
    defaultStyle: { font: 'Roboto', fontSize: 10, lineHeight: 1.22, color: '#1f2937' },
    footer: (page, pages) => ({
      margin: [55, 8, 55, 0],
      stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: pageW, y2: 0, lineWidth: 0.6, lineColor: '#cbd5e1' }] },
        {
          columns: [
            {
              stack: [
                { text: String(s.company_name || '').toUpperCase(), fontSize: 8.5, bold: true, color: '#f59e0b', margin: [0, 5, 0, 1] },
                s.company_address ? { text: s.company_address, fontSize: 7.5, color: '#475569' } : '',
                contact ? { text: contact, fontSize: 7.5, color: '#475569' } : '',
              ],
            },
            { text: `Page ${page} of ${pages}`, alignment: 'right', fontSize: 7.5, color: '#94a3b8', width: 70, margin: [0, 6, 0, 0] },
          ],
        },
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

/** Company logo as a data URL with its pixel size (PNG / JPEG only – what pdfmake can draw). */
async function logoImage() {
  const s = await settings.all();
  const id = (/\/logo\?v=(\d+)/.exec(s.company_logo_url || '') || [])[1];
  let f = (await db.row("SELECT mime, data FROM files WHERE owner_type = 'company' AND doc_type = 'logo' ORDER BY id DESC LIMIT 1")) || (id ? await db.row('SELECT mime, data FROM files WHERE id = ?', [id]) : null);
  if (!f) {
    try { f = { mime: 'image/png', data: require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'brand', 'logo-wide.png')) }; } catch (e) { return null; }
  }
  if (!['image/png', 'image/jpeg'].includes(f.mime)) return null;
  let w = 0;
  let h = 0;
  if (f.mime === 'image/png' && f.data.length > 24) { w = f.data.readUInt32BE(16); h = f.data.readUInt32BE(20); }
  return { src: `data:${f.mime};base64,${f.data.toString('base64')}`, w, h };
}

/** Payslip PDF. p = payslip row joined with employee / run fields (same as the payslip page). */
async function payslipPdf(p, U) {
  const s = await settings.all();
  const logo = await logoImage();
  const NAVY = '#12295c';
  const inr = (n) => U.inr(n);
  const earn = [['Basic', p.basic], ['House Rent Allowance', p.hra], ['Conveyance', p.conveyance], ['Medical', p.medical], ['Special Allowance', p.special]].concat(p.earnItems || []).concat([['Other Earnings', p.earnItems ? p.otherEarnManual : p.other_earnings]]).filter((x) => Number(x[1]) > 0);
  const ded = [['Provident Fund', p.pf_employee], ['ESI', p.esi_employee], ['Professional Tax', p.professional_tax], ['Income Tax (TDS)', p.tds]].concat(p.dedItems || []).concat([['Other Deductions', p.dedItems ? p.otherDedManual : p.other_deductions]]).filter((x) => Number(x[1]) > 0);
  const n = Math.max(earn.length, ded.length, 1);
  const body = [[
    { text: 'EARNINGS', style: 'th' }, { text: 'AMOUNT (₹)', style: 'th', alignment: 'right' }, { text: 'DEDUCTIONS', style: 'th' }, { text: 'AMOUNT (₹)', style: 'th', alignment: 'right' },
  ]];
  for (let i = 0; i < n; i++) {
    body.push([earn[i] ? earn[i][0] : '', { text: earn[i] ? inr(earn[i][1]) : '', alignment: 'right' }, ded[i] ? ded[i][0] : '', { text: ded[i] ? inr(ded[i][1]) : '', alignment: 'right' }]);
  }
  body.push([
    { text: 'Gross Earnings', bold: true }, { text: inr(p.gross), bold: true, alignment: 'right' }, { text: 'Total Deductions', bold: true }, { text: inr(p.total_deductions), bold: true, alignment: 'right' },
  ]);
  const info = [
    ['Employee name', p.full_name, 'Employee ID', p.emp_code],
    ['Designation', p.designation || '-', 'Department', p.dept || '-'],
    ['Date of joining', U.fdate(p.date_of_joining) || '-', 'PAN', p.pan || '-'],
    ['UAN', p.uan || '-', 'ESI No.', p.esi_no || '-'],
    ['Bank', p.bank_name || '-', 'Account No.', p.bank_account ? 'XXXX' + String(p.bank_account).slice(-4) : '-'],
    ['Days in month', String(p.days_in_month), 'Paid days / LOP', `${p.paid_days} / ${p.lop_days}`],
  ].map((r) => [{ text: r[0], color: '#64748b' }, { text: r[1], bold: true }, { text: r[2], color: '#64748b' }, { text: r[3], bold: true }]);
  let logoNode = { text: s.company_name || '', fontSize: 16, bold: true, color: NAVY };
  if (logo) {
    const maxH = 46;
    const maxW = 190;
    let w = logo.w && logo.h ? (logo.w / logo.h) * maxH : maxW;
    let h = maxH;
    if (w > maxW) { h = (h * maxW) / w; w = maxW; }
    logoNode = { image: logo.src, width: w, height: h };
  }
  const lines = { hLineWidth: () => 0.6, vLineWidth: () => 0.6, hLineColor: () => '#dbe3ee', vLineColor: () => '#dbe3ee', paddingTop: () => 5, paddingBottom: () => 5, paddingLeft: () => 7, paddingRight: () => 7 };
  const content = [
    {
      columns: [
        { stack: [logoNode, { text: s.company_address || '', fontSize: 8.5, color: '#64748b', margin: [0, 4, 0, 0] }], width: '*' },
        { stack: [{ text: 'PAYSLIP', fontSize: 18, bold: true, color: NAVY, alignment: 'right' }, { text: U.monthLabel(p.month), alignment: 'right', color: '#475569' },
          p.run_status !== 'finalized' ? { text: 'DRAFT', color: '#b45309', bold: true, alignment: 'right' } : ''], width: 170 },
      ],
    },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 499, y2: 0, lineWidth: 1.5, lineColor: NAVY }], margin: [0, 10, 0, 12] },
    { table: { widths: ['20%', '30%', '20%', '30%'], body: info }, layout: lines, fontSize: 9 },
    { text: '', margin: [0, 8] },
    { table: { headerRows: 1, widths: ['32%', '18%', '32%', '18%'], body }, layout: { ...lines, fillColor: (i) => (i === 0 ? '#eef3fa' : null) }, fontSize: 9.5 },
    {
      table: { widths: ['*'], body: [[{ stack: [{ text: `Net Pay: ₹ ${inr(p.net_pay)}`, fontSize: 14, bold: true, color: NAVY }, { text: U.amountInWords(p.net_pay), fontSize: 9, color: '#475569', margin: [0, 2, 0, 0] }], fillColor: '#eaf3fd', margin: [6, 6, 6, 6] }]] },
      layout: 'noBorders', margin: [0, 12, 0, 0],
    },
    p.remarks ? { text: `Remarks: ${p.remarks}`, fontSize: 9, margin: [0, 8, 0, 0] } : '',
    { text: 'This is a computer-generated payslip and does not require a signature.', fontSize: 8.5, color: '#64748b', margin: [0, 18, 0, 0] },
  ];
  const doc = getPrinter().createPdfKitDocument({
    info: { title: `Payslip ${p.month} - ${p.full_name}`, author: s.company_name || 'HR' },
    pageSize: 'A4',
    pageMargins: [48, 40, 48, 40],
    content,
    styles: { th: { bold: true, fontSize: 8.5, color: NAVY } },
    defaultStyle: { font: 'Roboto', fontSize: 10, color: '#1f2937' },
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

module.exports = { letterPdf, pdfFileName, payslipPdf };
