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
