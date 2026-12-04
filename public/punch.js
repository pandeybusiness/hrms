// Mobile attendance: GPS check-in / check-out with office geofence.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var csrf = document.querySelector('meta[name=csrf]').content;
  var state = null;
  var pos = null;
  var busy = false;

  /* ---------- helpers ---------- */
  function dist(lat1, lng1, lat2, lng2) {
    var R = 6371000, r = Math.PI / 180;
    var a = Math.pow(Math.sin((lat2 - lat1) * r / 2), 2) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.pow(Math.sin((lng2 - lng1) * r / 2), 2);
    return Math.round(2 * R * Math.asin(Math.sqrt(a)));
  }
  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m'; }
  function hm(t) { if (!t) return ''; var p = t.split(':'); var h = +p[0]; return (h % 12 || 12) + ':' + p[1] + (h >= 12 ? ' PM' : ' AM'); }
  function dur(a, b) {
    if (!a || !b) return '';
    var s = a.split(':'), e = b.split(':');
    var m = (+e[0] * 60 + +e[1]) - (+s[0] * 60 + +s[1]);
    return m > 0 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : '';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function toast(msg, ok) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast ' + (ok ? 'ok' : 'err');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = 'toast hidden'; }, 5000);
  }

  /* ---------- clock ---------- */
  function tick() {
    var d = new Date();
    $('clock').textContent = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    $('date').textContent = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  setInterval(tick, 1000);
  tick();

  /* ---------- location ---------- */
  function nearest() {
    if (!pos || !state || !state.locations.length) return null;
    var best = null;
    state.locations.forEach(function (l) {
      var d = dist(pos.latitude, pos.longitude, l.lat, l.lng);
      if (!best || d < best.d) best = { l: l, d: d };
    });
    return best;
  }
  function inside() {
    var n = nearest();
    return !!(n && n.d <= n.l.radius + (state.tolerance || 0));
  }
  function renderLoc() {
    var box = $('locBox');
    if (!state) return;
    if (!pos) return;
    var acc = Math.round(pos.accuracy || 0);
    var n = nearest();
    if (!n) {
      box.className = 'card loc ok';
      $('locMain').textContent = 'Location found';
      $('locSub').textContent = 'Accuracy ±' + acc + ' m';
    } else if (inside()) {
      box.className = 'card loc ok';
      $('locMain').textContent = 'You are at ' + n.l.name;
      $('locSub').textContent = fmtDist(n.d) + ' from office · accuracy ±' + acc + ' m';
    } else {
      box.className = 'card loc ' + (state.enforced ? 'bad' : 'warn');
      $('locMain').textContent = fmtDist(n.d) + ' away from ' + n.l.name;
      $('locSub').textContent = state.enforced
        ? 'Check-in allowed within ' + n.l.radius + ' m of the office · accuracy ±' + acc + ' m'
        : 'You can mark attendance from anywhere · accuracy ±' + acc + ' m';
    }
    renderBtn();
  }
  function locError(err) {
    var box = $('locBox');
    box.className = 'card loc bad';
    var msg = 'Could not get location.';
    if (err && err.code === 1) msg = 'Location permission denied. Allow location for this app in your phone settings.';
    if (err && err.code === 3) msg = 'Location timed out. Move near a window / turn on GPS and tap ↻.';
    $('locMain').textContent = msg;
    $('locSub').textContent = '';
    renderBtn();
  }
  function startWatch() {
    if (!navigator.geolocation) { locError(); return; }
    $('locMain').textContent = 'Getting your location…';
    if (startWatch.id) navigator.geolocation.clearWatch(startWatch.id);
    startWatch.id = navigator.geolocation.watchPosition(function (p) { pos = p.coords; renderLoc(); }, locError, { enableHighAccuracy: true, maximumAge: 10000, timeout: 25000 });
  }
  $('locRetry').addEventListener('click', startWatch);

  /* ---------- state ---------- */
  function renderBtn() {
    var btn = $('punchBtn');
    if (!state) return;
    var t = state.today;
    btn.className = 'punch';
    if (t && t.check_in && t.check_out) {
      btn.className = 'punch done';
      $('punchLabel').textContent = 'Done ✓';
      $('punchSub').textContent = 'See you tomorrow';
      btn.disabled = true;
      return;
    }
    var isOut = !!(t && t.check_in);
    if (isOut) btn.className = 'punch out';
    $('punchLabel').textContent = isOut ? 'CHECK OUT' : 'CHECK IN';
    var blocked = state.enforced && (!pos || !inside());
    $('punchSub').textContent = blocked ? (pos ? 'Go to the office to ' + (isOut ? 'check out' : 'check in') : 'Waiting for location…') : 'Tap to ' + (isOut ? 'check out' : 'check in');
    btn.disabled = busy || blocked;
  }
  function render() {
    var e = state.employee;
    $('empName').textContent = e.name;
    $('empMeta').textContent = [e.code, e.designation].filter(Boolean).join(' · ');
    var t = state.today;
    var st = 'Not checked in yet';
    if (t && t.check_in && t.check_out) st = '✅ ' + hm(t.check_in) + ' – ' + hm(t.check_out) + ' (' + dur(t.check_in, t.check_out) + ')';
    else if (t && t.check_in) st = '🟢 Checked in at ' + hm(t.check_in) + (t.in_location ? ' · ' + t.in_location : '');
    else if (t && t.status) st = 'Today: ' + t.status.replace('_', ' ');
    $('status').textContent = st;
    if (!state.locations.length) {
      $('locSub').textContent = 'No office location set by admin yet';
    }
    $('recent').innerHTML = state.recent.length ? state.recent.map(function (r) {
      var d = new Date(r.att_date + 'T00:00:00');
      return '<li><span><b>' + d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) + '</b><br><span class="sub">' +
        (r.check_in ? hm(r.check_in) : '–') + ' → ' + (r.check_out ? hm(r.check_out) : '–') + (r.check_in && r.check_out ? ' · ' + dur(r.check_in, r.check_out) : '') +
        '</span></span><span class="pill ' + esc(r.status) + '">' + esc(r.status.replace('_', ' ')) + '</span></li>';
    }).join('') : '<li class="sub">No attendance yet</li>';
    renderLoc();
    renderBtn();
  }
  function load() {
    fetch('/api/me/today', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        if ((r.headers.get('content-type') || '').indexOf('json') < 0) { location.href = '/login'; throw new Error('login'); }
        return r.json();
      })
      .then(function (j) {
        if (!j.ok) { toast(j.message || 'Error', false); return; }
        state = j;
        render();
      })
      .catch(function (e) { if (e.message !== 'login') toast('Network error. Check your internet.', false); });
  }

  /* ---------- punch ---------- */
  function send(coords) {
    var t = state.today;
    var type = t && t.check_in ? 'out' : 'in';
    var body = new URLSearchParams();
    body.append('_csrf', csrf);
    body.append('type', type);
    if (coords) {
      body.append('lat', coords.latitude);
      body.append('lng', coords.longitude);
      body.append('accuracy', Math.round(coords.accuracy || 0));
    }
    return fetch('/api/me/punch', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body })
      .then(function (r) {
        if ((r.headers.get('content-type') || '').indexOf('json') < 0) { location.reload(); throw new Error('session'); }
        return r.json();
      })
      .then(function (j) {
        toast(j.message, j.ok);
        if (j.ok && navigator.vibrate) navigator.vibrate(80);
        if (j.state) { state = j.state; render(); }
      });
  }
  $('punchBtn').addEventListener('click', function () {
    if (busy || !state) return;
    busy = true;
    renderBtn();
    $('punchSub').textContent = 'Verifying location…';
    var done = function () { busy = false; renderBtn(); };
    var fallback = function () { return send(pos).catch(function (e) { if (e.message !== 'session') toast('Network error. Try again.', false); }).then(done); };
    if (!navigator.geolocation) { fallback(); return; }
    navigator.geolocation.getCurrentPosition(function (p) {
      pos = p.coords;
      send(p.coords).catch(function (e) { if (e.message !== 'session') toast('Network error. Try again.', false); }).then(done);
    }, function () { fallback(); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  });

  /* ---------- install prompt ---------- */
  var deferred = null;
  var dismissed = localStorage.getItem('installDismissed') === '1';
  var standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    if (!dismissed && !standalone) $('installBar').classList.remove('hidden');
  });
  $('installBtn').addEventListener('click', function () {
    if (deferred) { deferred.prompt(); deferred = null; $('installBar').classList.add('hidden'); }
  });
  $('installClose').addEventListener('click', function () { localStorage.setItem('installDismissed', '1'); $('installBar').classList.add('hidden'); });
  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isIOS && !standalone && !dismissed) {
    $('installText').textContent = 'Install: tap Share ⬆ then "Add to Home Screen"';
    $('installBtn').classList.add('hidden');
    $('installBar').classList.remove('hidden');
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});

  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
  load();
  startWatch();
})();
