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
        if (j.ok) loadMonth(curMonth);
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

  /* ---------- month calendar + regularization ---------- */
  var curMonth = null, month = null;
  var LABEL = { present: 'Present', absent: 'Absent', half_day: 'Half day', wfh: 'Work from home', leave: 'Paid leave', lwp: 'Leave without pay', holiday: 'Holiday', week_off: 'Weekly off', unmarked: 'Not marked', na: 'Not in service' };
  var SHORT = { present: 'P', absent: 'A', half_day: 'HD', wfh: 'WFH', leave: 'L', lwp: 'LWP', holiday: 'H', week_off: 'WO', unmarked: '–', na: '' };
  var REGST = { pending_manager: 'With manager', pending: 'With HR', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' };
  function hmin(m) { m = +m || 0; return m ? Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm' : '–'; }
  function shiftMonth(ym, n) { var y = +ym.slice(0, 4), mo = +ym.slice(5, 7) - 1 + n; var d = new Date(y, mo, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  function fdate(ds) { return new Date(ds + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); }

  function renderMonth() {
    var j = month;
    $('calLabel').textContent = j.label;
    var nowYm = j.today.slice(0, 7);
    $('calNext').disabled = j.month >= nowYm;
    var s = j.sum;
    $('msum').innerHTML = [
      [s.half_day ? 'Present · ' + s.half_day + ' HD' : 'Present', s.present, 'g'], ['Late', s.late, s.late ? 'a' : ''], ['Absent', s.absent, s.absent ? 'r' : ''],
      ['Leave', s.leave, ''], ['Worked', Math.floor(s.work_min / 60) + 'h', ''], ['LOP days', s.lop, s.lop ? 'r' : ''],
    ].map(function (c) { return '<div class="ms ' + c[2] + '"><b>' + esc(c[1]) + '</b><span>' + c[0] + '</span></div>'; }).join('');
    var h = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(function (d) { return '<b class="wd">' + d + '</b>'; }).join('');
    for (var i = 0; i < j.first; i++) h += '<span></span>';
    j.days.forEach(function (x) {
      var cls = 'dc d-' + (x.st || 'none') + (x.date === j.today ? ' today' : '') + (x.date > j.today ? ' future' : '');
      var sub = x.in ? x.in : (SHORT[x.st] || '');
      var mark = x.reg && (x.reg.status === 'pending' || x.reg.status === 'pending_manager') ? '<i class="rg" title="Regularization pending">⏳</i>' : '';
      h += '<button type="button" class="' + cls + '" data-d="' + x.d + '"' + (x.date > j.today ? ' disabled' : '') + '>' +
        (x.late ? '<i class="lt"></i>' : '') + mark + '<span class="n">' + x.d + '</span><span class="s">' + esc(sub) + '</span></button>';
    });
    $('mcal').innerHTML = h;
    $('calHint').textContent = j.locked ? 'Payroll for this month is finalized – corrections are closed.' : (s.note ? 'Salary cut this month: ' + s.note : 'Tap a date to see check-in / check-out or to request a correction.');
    $('regList').innerHTML = j.regs.length ? j.regs.map(function (r) {
      var can = r.status === 'pending' || r.status === 'pending_manager';
      return '<li><span><b>' + esc(fdate(r.att_date)) + '</b><br><span class="sub">' + esc(j.statuses[r.req_status] || r.req_status) + ' · ' + (r.req_in ? hm(r.req_in) : '–') + ' → ' + (r.req_out ? hm(r.req_out) : '–') +
        (r.manager_note ? '<br>Manager: ' + esc(r.manager_note) : '') + (r.review_note && r.review_note !== r.manager_note ? '<br>HR: ' + esc(r.review_note) : '') + '</span></span>' +
        '<span style="text-align:right"><span class="pill rs-' + esc(r.status) + '">' + esc(REGST[r.status] || r.status) + '</span>' +
        (can ? '<br><button type="button" class="linkbtn" data-cancel="' + r.id + '">Cancel</button>' : '') + '</span></li>';
    }).join('') : '<li class="sub">No requests. Missed a punch? Tap the date in the calendar.</li>';
  }
  function loadMonth(ym) {
    fetch('/api/me/month' + (ym ? '?month=' + ym : ''), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j.ok) return; month = j; curMonth = j.month; renderMonth(); })
      .catch(function () {});
  }
  $('calPrev').addEventListener('click', function () { if (curMonth) loadMonth(shiftMonth(curMonth, -1)); });
  $('calNext').addEventListener('click', function () { if (curMonth) loadMonth(shiftMonth(curMonth, 1)); });

  function openSheet(html) { $('sheetBody').innerHTML = html; $('sheet').classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
  function closeSheet() { $('sheet').classList.add('hidden'); document.body.style.overflow = ''; }
  $('sheetBg').addEventListener('click', closeSheet);

  function dayDetail(x) {
    var rows = [
      ['Status', '<span class="pill ' + esc(x.st || '') + '">' + esc(LABEL[x.st] || (x.date === month.today ? 'Today' : '—')) + '</span>'],
      ['Check in', x.in ? hm(x.in) + (x.late ? ' <span class="late">Late ' + x.late + ' min</span>' : '') : '–'],
      ['Check out', x.out ? hm(x.out) : '–'],
      ['Worked', hmin(x.work)],
    ];
    if (x.note) rows.push(['Note', esc(x.note)]);
    if (x.reg) rows.push(['Regularization', '<span class="pill rs-' + esc(x.reg.status) + '">' + esc(REGST[x.reg.status] || x.reg.status) + '</span>']);
    var h = '<div class="sh-hd"><h3>' + esc(fdate(x.date)) + '</h3><button type="button" class="x" data-close>✕</button></div>' +
      '<table class="kv">' + rows.map(function (r) { return '<tr><th>' + r[0] + '</th><td>' + r[1] + '</td></tr>'; }).join('') + '</table>' +
      '<p class="sub">Shift ' + esc(month.rules.shift_start) + ' – ' + esc(month.rules.shift_end) + (month.rules.grace ? ' · ' + month.rules.grace + ' min grace' : '') +
      (month.rules.late_per_half ? ' · ' + month.rules.late_per_half + ' late marks = ½ day cut' : '') + '</p>';
    if (x.can) h += '<button type="button" class="mini wide" data-reg="' + x.d + '">Request regularization</button>';
    else if (x.reg && (x.reg.status === 'pending' || x.reg.status === 'pending_manager')) h += '<p class="sub">A correction for this date is waiting for approval.</p>';
    else if (month.locked) h += '<p class="sub">Payroll for this month is finalized. Contact HR for changes.</p>';
    else if (x.date < month.today) h += '<p class="sub">Corrections are allowed only for the last ' + month.regDays + ' days.</p>';
    openSheet(h);
  }
  function regForm(x) {
    var opts = Object.keys(month.statuses).map(function (k) { return '<option value="' + k + '">' + esc(month.statuses[k]) + '</option>'; }).join('');
    openSheet('<div class="sh-hd"><h3>Regularize ' + esc(fdate(x.date)) + '</h3><button type="button" class="x" data-close>✕</button></div>' +
      '<form id="regForm" class="frm"><input type="hidden" name="att_date" value="' + x.date + '">' +
      '<label>Mark as<select name="req_status">' + opts + '</select></label>' +
      '<div class="two"><label>Check in<input type="time" name="req_in" value="' + esc(x.in || month.rules.shift_start || '') + '"></label>' +
      '<label>Check out<input type="time" name="req_out" value="' + esc(x.out || '') + '"></label></div>' +
      '<label>Reason<textarea name="reason" rows="3" required placeholder="e.g. Forgot to check out, left at 7:05 PM"></textarea></label>' +
      '<button class="mini wide" type="submit">Send for approval</button>' +
      '<p class="sub">Your reporting manager approves first, then HR. Once approved, this day counts in your salary.</p></form>');
  }
  $('mcal').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-d]');
    if (!b || !month) return;
    dayDetail(month.days[+b.getAttribute('data-d') - 1]);
  });
  $('sheetBody').addEventListener('click', function (e) {
    if (e.target.closest('[data-close]')) { closeSheet(); return; }
    var r = e.target.closest('[data-reg]');
    if (r) regForm(month.days[+r.getAttribute('data-reg') - 1]);
  });
  $('sheetBody').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, body = new URLSearchParams(new FormData(f));
    body.append('_csrf', csrf);
    var btn = f.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Sending…';
    fetch('/api/me/regularize', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        toast(j.message, j.ok);
        if (j.ok) { closeSheet(); loadMonth(curMonth); } else { btn.disabled = false; btn.textContent = 'Send for approval'; }
      })
      .catch(function () { toast('Network error. Try again.', false); btn.disabled = false; btn.textContent = 'Send for approval'; });
  });
  $('regList').addEventListener('click', function (e) {
    var c = e.target.closest('[data-cancel]');
    if (!c || !confirm('Cancel this request?')) return;
    var body = new URLSearchParams(); body.append('_csrf', csrf);
    fetch('/api/me/regularize/' + c.getAttribute('data-cancel') + '/cancel', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body })
      .then(function (r) { return r.json(); })
      .then(function (j) { toast(j.message, j.ok); loadMonth(curMonth); });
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

  document.addEventListener('visibilitychange', function () { if (!document.hidden) { load(); loadMonth(curMonth); } });
  load();
  loadMonth();
  startWatch();
})();
