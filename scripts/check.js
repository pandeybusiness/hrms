'use strict';
// Sanity check: load every module and compile every EJS view (no DB needed).
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');

const root = path.join(__dirname, '..');
let failed = 0;

function walk(dir, ext, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

for (const file of walk(path.join(root, 'views'), '.ejs')) {
  try {
    ejs.compile(fs.readFileSync(file, 'utf8'), { filename: file });
  } catch (e) {
    failed++;
    console.error('EJS error in', path.relative(root, file), '\n ', e.message.split('\n').slice(-3).join('\n  '));
  }
}
for (const file of walk(path.join(root, 'src'), '.js')) {
  try {
    require(file);
  } catch (e) {
    failed++;
    console.error('JS error in', path.relative(root, file), e.message);
  }
}
console.log(failed ? `${failed} problem(s) found` : 'All views and modules OK');
process.exit(failed ? 1 : 0);
