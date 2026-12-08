// Confirm dangerous actions: <form data-confirm="Are you sure?">
document.addEventListener('submit', function (e) {
  var f = e.target;
  var btn = e.submitter;
  var msg = (btn && btn.getAttribute('data-confirm')) || f.getAttribute('data-confirm');
  if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
  // <form data-prompt="Reason?"> asks for a short text and puts it in the form's "note" field
  var ask = f.getAttribute('data-prompt');
  if (ask) {
    var v = window.prompt(ask, '');
    if (v === null) { e.preventDefault(); return; }
    if (f.elements.note) f.elements.note.value = v;
  }
  if (btn && !btn.hasAttribute('data-keep')) setTimeout(function () { btn.disabled = true; }, 0);
});

// Email provider presets on Settings → Email
(function () {
  var sel = document.getElementById('smtp_provider');
  if (!sel || !window.MAIL_PROVIDERS) return;
  sel.addEventListener('change', function () {
    var p = window.MAIL_PROVIDERS[sel.value];
    if (!p) return;
    if (p.host) document.getElementById('smtp_host').value = p.host;
    document.getElementById('smtp_port').value = p.port;
    document.getElementById('smtp_secure').value = p.secure;
    document.getElementById('provider_help').textContent = p.help;
  });
})();

// "Same as current address"
(function () {
  var cb = document.getElementById('same_addr');
  if (!cb) return;
  cb.addEventListener('change', function () {
    if (cb.checked) document.querySelector('[name=permanent_address]').value = document.querySelector('[name=current_address]').value;
  });
})();

// Attendance: set all rows
function setAll(v) {
  document.querySelectorAll('select.att-st').forEach(function (s) { s.value = v; });
}

// Sidebar groups: remember which ones are open
(function () {
  var KEY = 'navOpen';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  document.querySelectorAll('.nav-g').forEach(function (d) {
    var k = d.getAttribute('data-key');
    if (!d.hasAttribute('data-active') && saved[k]) d.open = true;
    d.addEventListener('toggle', function () { saved[k] = d.open; try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) {} });
  });
})();

// Bulk select inside any form.bulk-form: .sel checkboxes, .sel-all, .bulkbar shows with the count
document.querySelectorAll('form.bulk-form').forEach(function (f) {
  var bar = f.querySelector('.bulkbar'), n = f.querySelector('.sel-n'), all = f.querySelector('.sel-all');
  function upd() { var k = f.querySelectorAll('.sel:checked').length; if (n) n.textContent = k; if (bar) bar.classList.toggle('on', k > 0); }
  f.querySelectorAll('.sel').forEach(function (c) { c.addEventListener('change', upd); });
  if (all) all.addEventListener('change', function () { f.querySelectorAll('.sel').forEach(function (c) { c.checked = all.checked; }); upd(); });
});

// Top bar: close pop-up menus on outside click
document.addEventListener('click', function (e) {
  [].forEach.call(document.querySelectorAll('details.xpop[open], details.dd[open]'), function (m) { if (!m.contains(e.target)) m.open = false; });
});

// Command palette (Ctrl+K): jump to any page or open an employee
(function () {
  var box = document.getElementById('cmdk'), q = document.getElementById('cmdQ'), list = document.getElementById('cmdL'), data = document.getElementById('navData');
  if (!box || !data) return;
  var pages = JSON.parse(data.textContent || '[]'), sel = 0, items = [], timer = null, emps = [];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function draw() {
    var t = q.value.trim().toLowerCase();
    var pg = pages.filter(function (p) { return !t || (p.l + ' ' + p.g).toLowerCase().indexOf(t) >= 0; }).slice(0, t ? 8 : 12);
    items = pg.map(function (p) { return { h: p.h, a: p.l, b: p.g, k: 'Page' }; }).concat(emps.map(function (e) { return { h: '/employees/' + e.id, a: e.full_name, b: [e.emp_code, e.designation].filter(Boolean).join(' · '), k: 'Employee' }; }));
    if (sel >= items.length) sel = 0;
    list.innerHTML = items.length ? items.map(function (x, i) { return '<a href="' + esc(x.h) + '" class="' + (i === sel ? 'on' : '') + '"><span><b>' + esc(x.a) + '</b><small>' + esc(x.b) + '</small></span><em>' + x.k + '</em></a>'; }).join('') : '<div class="cmdk-empty">Nothing found</div>';
  }
  function open() { box.classList.remove('hidden'); q.value = ''; emps = []; sel = 0; draw(); setTimeout(function () { q.focus(); }, 10); }
  function close() { box.classList.add('hidden'); }
  var btn = document.getElementById('cmdOpen'); if (btn) btn.addEventListener('click', open);
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); return; }
    if (box.classList.contains('hidden')) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter' && items[sel]) { e.preventDefault(); location.href = items[sel].h; }
  });
  box.addEventListener('click', function (e) { if (e.target === box) close(); });
  q.addEventListener('input', function () {
    sel = 0; draw();
    clearTimeout(timer);
    var t = q.value.trim();
    if (t.length < 2 || !document.querySelector('.xpop#bellMenu')) { emps = []; draw(); return; }
    timer = setTimeout(function () {
      fetch('/api/staff/search?q=' + encodeURIComponent(t), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); }).then(function (j) { if (q.value.trim() === t) { emps = j.employees || []; draw(); } }).catch(function () {});
    }, 200);
  });
})();

// Chart tooltips: any element with data-tip
(function () {
  var tip = null;
  document.addEventListener('mousemove', function (e) {
    var t = e.target.closest && e.target.closest('[data-tip]');
    if (!t) { if (tip) tip.style.display = 'none'; return; }
    if (!tip) { tip = document.createElement('div'); tip.className = 'ch-tip'; document.body.appendChild(tip); }
    tip.textContent = t.getAttribute('data-tip'); tip.style.display = 'block';
    var x = e.clientX + 14, y = e.clientY + 14;
    if (x + tip.offsetWidth > innerWidth - 8) x = e.clientX - tip.offsetWidth - 10;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  });
})();
