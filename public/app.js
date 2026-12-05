// Confirm dangerous actions: <form data-confirm="Are you sure?">
document.addEventListener('submit', function (e) {
  var f = e.target;
  var btn = e.submitter;
  var msg = (btn && btn.getAttribute('data-confirm')) || f.getAttribute('data-confirm');
  if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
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
