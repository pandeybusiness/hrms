// Shows "A new update is available" when a new version of HRMS has been deployed while this page/app is open.
(function () {
  'use strict';
  var meta = document.querySelector('meta[name="app-ver"]');
  if (!meta || !window.fetch) return;
  var mine = meta.content, shown = false, last = 0;

  function show() {
    if (shown) return; shown = true;
    var d = document.createElement('div');
    d.setAttribute('role', 'dialog');
    d.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:20px;font-family:Inter,-apple-system,Segoe UI,Roboto,Arial,sans-serif';
    d.innerHTML = '<div style="background:#fff;border-radius:20px;max-width:360px;width:100%;padding:24px 22px 18px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.3)">' +
      '<div style="width:58px;height:58px;border-radius:50%;margin:0 auto 12px;background:linear-gradient(135deg,#0b74de,#1d3f8f);color:#fff;display:flex;align-items:center;justify-content:center;font-size:28px">⟳</div>' +
      '<h3 style="margin:0 0 6px;font-size:18px;color:#0f172a">New update available</h3>' +
      '<p style="margin:0 0 18px;font-size:14px;color:#6b7280;line-height:1.45">A new version of the HR app is ready. Update now to get the latest features and fixes.</p>' +
      '<button type="button" id="updNow" style="display:block;width:100%;border:0;border-radius:12px;padding:13px;font-size:15px;font-weight:700;color:#fff;background:linear-gradient(135deg,#0b74de,#1d3f8f);cursor:pointer">Update now</button>' +
      '<button type="button" id="updLater" style="display:block;width:100%;border:0;background:none;padding:11px;margin-top:4px;font-size:13.5px;color:#6b7280;cursor:pointer">Later</button></div>';
    document.body.appendChild(d);
    document.getElementById('updNow').onclick = function () {
      this.disabled = true; this.textContent = 'Updating…';
      var go = function () { location.reload(); };
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.update(); })); }).then(go, go);
      } else go();
    };
    // "Later": hide for now, ask again in 30 minutes
    document.getElementById('updLater').onclick = function () { d.remove(); setTimeout(function () { shown = false; check(true); }, 30 * 60e3); };
  }

  function check(force) {
    if (shown || (!force && Date.now() - last < 60e3)) return;
    last = Date.now();
    fetch('/version', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && j.v && j.v !== mine) show();
    }).catch(function () {});
  }
  setInterval(check, 5 * 60e3);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  window.addEventListener('focus', function () { check(); });
  setTimeout(check, 4000);
})();
