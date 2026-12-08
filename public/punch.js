// Employee app – Attendance tab: GPS check-in / check-out, today's timeline, month calendar, regularization.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var csrf = document.querySelector('meta[name=csrf]').content;
  var state = null, pos = null, busy = false;

  /* ---------- helpers ---------- */
  function dist(lat1, lng1, lat2, lng2) {
    var R = 6371000, r = Math.PI / 180;
    var a = Math.pow(Math.sin((lat2 - lat1) * r / 2), 2) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.pow(Math.sin((lng2 - lng1) * r / 2), 2);
    return Math.round(2 * R * Math.asin(Math.sqrt(a)));
  }
  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m'; }
  function toMin(t) { if (!t) return null; var p = String(t).split(':'); return +p[0] * 60 + +p[1]; }
  function hm(t) { if (!t) return '--:--'; var p = String(t).split(':'); var h = +p[0]; return (h % 12 || 12) + ':' + p[1] + ' ' + (h >= 12 ? 'PM' : 'AM'); }
  function hmin(m) { m = Math.max(0, Math.round(+m || 0)); return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm'; }
  function nowMin() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function toast(msg, ok) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast ' + (ok ? 'ok' : 'err');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = 'toast hidden'; }, 5000);
  }
  function getJSON(url) {
    return fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) {
      if ((r.headers.get('content-type') || '').indexOf('json') < 0) { location.href = '/login'; throw new Error('login'); }
      return r.json();
    });
  }
  function postJSON(url, body) {
    body.append('_csrf', csrf);
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body }).then(function (r) {
      if ((r.headers.get('content-type') || '').indexOf('json') < 0) { location.reload(); throw new Error('session'); }
      return r.json();
    });
  }

  /* ---------- clock / timer ---------- */
  var skew = 0; // server time - device time (ms), so a wrong phone clock cannot change the timer
  function now() { return new Date(Date.now() + skew); }
  function tick() {
    var d = now();
    $('date').textContent = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    renderTimer();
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
  function inside() { var n = nearest(); return !!(n && n.d <= n.l.radius + (state.tolerance || 0)); }
  function renderLoc() {
    if (!state) return;
    var box = $('locBox');
    if (!pos) { if (!state.locations.length) $('locSub').textContent = 'No office location set by admin yet'; return; }
    var acc = Math.round(pos.accuracy || 0), n = nearest();
    if (!n) { box.className = 'loc ok'; $('locMain').textContent = 'Location found'; $('locSub').textContent = 'Accuracy ±' + acc + ' m'; }
    else if (inside()) { box.className = 'loc ok'; $('locMain').textContent = 'You are at ' + n.l.name; $('locSub').textContent = fmtDist(n.d) + ' from office · ±' + acc + ' m'; }
    else {
      box.className = 'loc ' + (state.enforced ? 'bad' : 'warn');
      $('locMain').textContent = fmtDist(n.d) + ' away from ' + n.l.name;
      $('locSub').textContent = state.enforced ? 'Check-in allowed within ' + n.l.radius + ' m of the office' : 'You can mark attendance from anywhere';
    }
    renderBtn();
  }
  function locError(err) {
    $('locBox').className = 'loc bad';
    var msg = 'Could not get location.';
    if (err && err.code === 1) msg = 'Location permission denied – allow it in phone settings.';
    if (err && err.code === 3) msg = 'Location timed out – turn on GPS and tap ↻.';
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

  /* ---------- today ---------- */
  var RING = 2 * Math.PI * 52;
  function t12(d) { return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase(); }
  function hhmmss(sec) { sec = Math.max(0, Math.floor(sec)); return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(function (x) { return String(x).padStart(2, '0'); }).join(':'); }
  function atDate(ds, t) { return t ? new Date(ds + 'T' + String(t).slice(0, 8)) : null; }
  function shiftEnd(t, sh) { // Date the shift ends for the record's day
    var d = atDate(t.att_date, sh.end + ':00'); if (toMin(sh.end) <= toMin(sh.start)) d = new Date(d.getTime() + 864e5); return d;
  }
  function phase() { var t = state && state.today; return !t || !t.check_in ? 'in' : !t.check_out ? 'out' : 'done'; }
  function renderTimer() {
    if (!state) return;
    var t = state.today || {}, sh = state.shift, p = phase(), d = now(), fg = $('rgFg');
    var shiftSec = Math.max(1, (sh.full_h ? sh.full_h * 60 : sh.minutes) * 60), pct = 0, left = '';
    fg.setAttribute('class', 'rg-fg ' + p);
    if (p === 'in') {
      $('rgTop').textContent = 'Current time';
      $('clock').textContent = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).toUpperCase();
      var st = toMin(sh.start), nm = d.getHours() * 60 + d.getMinutes();
      $('rgSub').textContent = sh.type === 'flexible' ? 'Flexible shift · ' + hmin(shiftSec / 60) : nm < st ? 'Shift starts in ' + hmin(st - nm) : 'Shift started ' + hm(sh.start);
    } else {
      var cin = atDate(t.att_date, t.check_in), cout = p === 'done' ? atDate(t.att_date, t.check_out) : d;
      if (p === 'done' && cout < cin) cout = new Date(cout.getTime() + 864e5);
      var sec = (cout - cin) / 1000;
      pct = Math.min(1, sec / shiftSec);
      $('rgTop').textContent = p === 'done' ? 'Worked today' : 'Working time';
      $('clock').textContent = hhmmss(sec);
      $('rgSub').textContent = 'of ' + hmin(shiftSec / 60) + ' shift';
      if (p === 'out') {
        var rem = shiftSec - sec;
        left = rem > 0 ? '<b>' + hmin(rem / 60) + '</b> left · shift ends ' + t12(sh.type === 'flexible' ? new Date(cin.getTime() + shiftSec * 1000) : shiftEnd(t, sh))
          : '<span class="okc">✓ Shift hours complete</span> · <b>+' + hmin(-rem / 60) + '</b> extra';
      } else left = sec >= shiftSec ? '<span class="okc">✓ Full shift completed</span>' : 'Short by <b>' + hmin((shiftSec - sec) / 60) + '</b>';
    }
    fg.style.strokeDasharray = RING; fg.style.strokeDashoffset = RING * (1 - pct);
    $('ciLeft').innerHTML = left;
    $('tWork').textContent = p === 'in' ? '0h 00m' : $('clock').textContent.slice(0, 5).replace(':', 'h ') + 'm';
  }
  function renderBtn() {
    if (!state) return;
    var btn = $('punchBtn'), p = phase();
    if (p === 'done') { btn.className = 'punch-btn done'; $('punchLabel').textContent = 'Day complete'; $('punchSub').textContent = 'See you tomorrow 👋'; btn.disabled = true; return; }
    btn.className = 'punch-btn ' + p;
    $('punchLabel').textContent = busy ? 'Please wait…' : p === 'out' ? 'Clock Out' : 'Clock In';
    var blocked = state.enforced && (!pos || !inside());
    $('punchSub').textContent = busy ? 'Verifying your location…' : blocked ? (pos ? 'Go to the office to clock ' + p : 'Waiting for location…')
      : pos ? 'Location ready · ±' + Math.round(pos.accuracy || 0) + ' m' : 'Location will be recorded';
    btn.disabled = busy || blocked;
  }
  function renderToday() {
    var t = state.today || {}, sh = state.shift;
    var cin = toMin(t.check_in), cout = toMin(t.check_out);
    var late = cin !== null && sh.type !== 'flexible' && cin > toMin(sh.start) + (sh.grace || 0) ? cin - toMin(sh.start) : 0;
    $('shName').textContent = sh.name || 'My shift';
    $('shDot').style.background = sh.color || '#0b74de';
    $('shiftTxt').textContent = sh.type === 'flexible' ? 'Flexible · ' + hmin((sh.full_h || 0) * 60) + ' a day' : hm(sh.start) + ' – ' + hm(sh.end);
    var chip = $('status');
    if (cin !== null && cout !== null) { chip.className = 'chip done'; chip.innerHTML = '<i></i>Clocked out'; }
    else if (cin !== null) { chip.className = 'chip ' + (late ? 'late' : 'in'); chip.innerHTML = '<i></i>' + (late ? 'Late ' + hmin(late) : 'On time'); }
    else if (t.status) { chip.className = 'chip'; chip.innerHTML = '<i></i>' + esc(String(t.status).replace('_', ' ')); }
    else { chip.className = 'chip'; chip.innerHTML = '<i></i>Not clocked in'; }
    $('tIn').textContent = cin !== null ? hm(t.check_in) : '--:--';
    $('tOut').textContent = cout !== null ? hm(t.check_out) : '--:--';
    $('tInLoc').textContent = t.in_location || '';
    $('tOutLoc').textContent = t.out_location || '';
    // missed clock-out on an earlier day
    var mb = $('missedBar'), mo = state.missedOut;
    if (mo) {
      mb.classList.remove('hidden');
      mb.innerHTML = '<span class="mi">!</span><div><b>You did not clock out on ' + esc(fdate(mo.att_date)) + '</b><small>Clocked in ' + hm(mo.check_in) + ' – hours are not counted until you fix it.</small></div><button type="button" data-fix="' + esc(mo.att_date) + '">Fix</button>';
    } else mb.classList.add('hidden');
    // timeline: 2h before shift to 3h after
    var a = Math.max(0, toMin(sh.start) - 120), b = Math.min(1440, toMin(sh.end) > toMin(sh.start) ? toMin(sh.end) + 180 : 1440), span = Math.max(60, b - a);
    var pctf = function (m) { return Math.max(0, Math.min(100, ((m - a) / span) * 100)); };
    var put = function (el, from, to) { el.style.left = pctf(from) + '%'; el.style.width = Math.max(0, pctf(to) - pctf(from)) + '%'; };
    put($('tlShift'), toMin(sh.start), toMin(sh.end) > toMin(sh.start) ? toMin(sh.end) : 1440);
    if (cin !== null) { put($('tlWork'), cin, cout !== null ? cout : nowMin()); } else { $('tlWork').style.width = '0'; }
    if (late) put($('tlLate'), toMin(sh.start), cin); else $('tlLate').style.width = '0';
    var n = nowMin();
    $('tlNow').style.display = n >= a && n <= b && cout === null ? '' : 'none';
    $('tlNow').style.left = pctf(n) + '%';
    var ticks = '', step = Math.max(1, Math.ceil(span / 5 / 60)) * 60;
    for (var m = a; m <= b; m += step) ticks += '<span>' + String(Math.floor(m / 60) % 24).padStart(2, '0') + ':00</span>';
    $('tlTicks').innerHTML = ticks;
  }
  function render() { renderToday(); renderTimer(); renderLoc(); renderBtn(); }
  setInterval(function () { if (state) renderToday(); }, 30000);
  function load() {
    getJSON('/api/me/today').then(function (j) {
      if (!j.ok) { toast(j.message || 'Error', false); return; }
      if (j.serverTime) { var st = new Date(String(j.serverTime).replace(' ', 'T')); if (!isNaN(st)) skew = st - Date.now(); }
      state = j; render();
    }).catch(function (e) { if (e.message !== 'login') toast('Network error. Check your internet.', false); });
  }

  /* ---------- punch ---------- */
  function send(coords, type) {
    var body = new URLSearchParams();
    body.append('type', type);
    if (coords) { body.append('lat', coords.latitude); body.append('lng', coords.longitude); body.append('accuracy', Math.round(coords.accuracy || 0)); }
    return postJSON('/api/me/punch', body).then(function (j) {
      toast(j.message, j.ok);
      if (j.ok && navigator.vibrate) navigator.vibrate([60, 40, 60]);
      if (j.state) { state = j.state; render(); }
      if (j.ok) loadMonth(curMonth);
    });
  }
  function doPunch(type) {
    busy = true; renderBtn();
    var done = function () { busy = false; renderBtn(); };
    var fail = function (e) { if (e.message !== 'session') toast('Network error. Try again.', false); };
    if (!navigator.geolocation) { send(pos, type).catch(fail).then(done); return; }
    navigator.geolocation.getCurrentPosition(function (p) { pos = p.coords; send(p.coords, type).catch(fail).then(done); },
      function () { send(pos, type).catch(fail).then(done); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  }
  $('punchBtn').addEventListener('click', function () {
    if (busy || !state) return;
    var p = phase();
    if (p === 'done') return;
    if (p === 'out') {
      var t = state.today, sh = state.shift, cin = atDate(t.att_date, t.check_in);
      var need = (sh.full_h ? sh.full_h * 60 : sh.minutes) * 60, sec = (now() - cin) / 1000;
      if (sec < need) {
        openSheet('<div class="cf"><div class="cf-ic">⏳</div><h3>Clock out early?</h3><p>Your shift is not complete yet – <b>' + hmin((need - sec) / 60) + '</b> left.' +
          (sh.half_h && sec / 60 < sh.half_h * 60 ? ' Leaving now may count this day as <b>absent</b>.' : ' Leaving now may count this day as a <b>half day</b>.') + '</p>' +
          '<div class="two"><button type="button" class="btn ghost" data-cf="no">Keep working</button><button type="button" class="btn danger" data-cf="out">Clock out</button></div></div>');
        return;
      }
    }
    doPunch(p);
  });
  document.addEventListener('click', function (e) {
    var c = e.target.closest('[data-cf]');
    if (c) { closeSheet(); if (c.getAttribute('data-cf') === 'out') doPunch('out'); return; }
    var fx = e.target.closest('[data-fix]');
    if (fx) {
      var ds = fx.getAttribute('data-fix');
      var go = function () {
        var x = month && month.days.filter(function (d) { return d.date === ds; })[0];
        if (x) { selD = x.d; renderMonth(); dayDetail(x); }
      };
      if (month && month.month === ds.slice(0, 7)) go(); else getJSON('/api/me/month?month=' + ds.slice(0, 7)).then(function (j) { if (j.ok) { month = j; curMonth = j.month; renderMonth(); go(); } });
    }
  });

  /* ---------- month calendar ---------- */
  var curMonth = null, month = null, selD = null;
  var LABEL = { present: 'Present', absent: 'Absent', half_day: 'Half day', wfh: 'Work from home', leave: 'Paid leave', lwp: 'Leave without pay', holiday: 'Holiday', week_off: 'Weekly off', unmarked: 'Not marked', na: 'Not in service' };
  var REGST = { pending_manager: 'With manager', pending: 'With HR', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' };
  function shiftMonth(ym, n) { var d = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  function fdate(ds, opt) { return new Date(ds + 'T00:00:00').toLocaleDateString('en-IN', opt || { weekday: 'short', day: 'numeric', month: 'short' }); }

  function renderMonth() {
    var j = month, s = j.sum;
    $('calLabel').textContent = fdate(j.month + '-01', { month: 'short', year: 'numeric' });
    $('calNext').disabled = j.month >= j.today.slice(0, 7);
    var tiles = [['present', 'Present', s.present], ['late', 'Late', s.late], ['absent', 'Absent', s.absent], ['leave', 'Leave', s.leave]];
    if (s.half_day) tiles.splice(1, 0, ['wfh', 'Half day', s.half_day]);
    tiles.push(['holiday', 'Holiday', s.holiday], ['week_off', 'Week-off', s.week_off], ['hours', 'Hours', Math.floor(s.work_min / 60)], ['lop', 'LOP days', s.lop]);
    $('tiles').innerHTML = tiles.map(function (t) { return '<div class="tile t-' + t[0] + '"><i></i><span>' + t[1] + '</span><b>' + esc(String(t[2]).padStart(2, '0')) + '</b></div>'; }).join('');
    // Monday-first grid
    var h = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(function (d) { return '<b class="wd">' + d + '</b>'; }).join('');
    for (var i = 0; i < (j.first + 6) % 7; i++) h += '<span></span>';
    j.days.forEach(function (x) {
      var fut = x.date > j.today;
      var pend = x.reg && (x.reg.status === 'pending' || x.reg.status === 'pending_manager');
      var cls = 'dc' + (x.date === j.today ? ' today' : '') + (fut ? ' future' : '') + (x.d === selD ? ' sel' : '') + (pend ? ' pend' : '') +
        (x.st === 'week_off' ? ' wo' : '') + (['absent', 'lwp'].indexOf(x.st) >= 0 ? ' absent' : '') + (x.st === 'unmarked' ? ' unmarked' : '') +
        (x.st === 'holiday' ? ' holiday' : '') + (x.st === 'leave' ? ' leave' : '');
      h += '<button type="button" class="' + cls + '" data-d="' + x.d + '"' + (fut ? ' disabled' : '') + '>' + (x.late ? '<i class="lt"></i>' : '') +
        '<span class="n">' + x.d + '</span><span class="dot ' + (x.st && x.st !== 'na' && !fut ? 'd-' + x.st : '') + '"></span><span class="t">' + (x.in ? esc(x.in) : '') + '</span></button>';
    });
    $('mcal').innerHTML = h;
    var note = $('calNote');
    if (j.locked) { note.className = 'note'; note.textContent = 'Payroll for this month is finalized – corrections are closed.'; }
    else if (s.lop > 0) { note.className = 'note'; note.innerHTML = '<span><b>' + s.lop + ' day(s) salary cut</b> – ' + esc(s.note) + '. Missed a punch? Tap the date to fix it.</span>'; }
    else { note.className = 'note info'; note.textContent = 'Tap any date to see check-in, check-out and hours – or to fix a missed punch.'; }
    $('regList').innerHTML = j.regs.length ? j.regs.map(function (r) {
      var c = { present: 'c3', on_duty: 'c1', wfh: 'c1', half_day: 'c2' }[r.req_status] || 'c0';
      return '<button type="button" class="rq" data-rg="' + r.id + '"><span class="ic ' + c + '">' + esc(fdate(r.att_date, { day: 'numeric', month: 'short' })) + '</span><span class="bd">' +
        '<span class="k">' + esc(j.statuses[r.req_status] || r.req_status) + '</span><span class="d" style="display:block">' + esc(fdate(r.att_date)) + '</span>' +
        '<span class="sub">' + (r.req_in ? hm(r.req_in) : '–') + ' → ' + (r.req_out ? hm(r.req_out) : '–') + '</span></span>' +
        '<span class="pill s-' + esc(r.status) + '">' + esc(REGST[r.status] || r.status) + '</span></button>';
    }).join('') : '<div class="empty">No requests yet. Missed a punch? Tap that date in the calendar.</div>';
  }
  function loadMonth(ym) {
    getJSON('/api/me/month' + (ym ? '?month=' + ym : '')).then(function (j) { if (!j.ok) return; month = j; curMonth = j.month; renderMonth(); }).catch(function () {});
  }
  $('calPrev').addEventListener('click', function () { if (curMonth) { selD = null; loadMonth(shiftMonth(curMonth, -1)); } });
  $('calNext').addEventListener('click', function () { if (curMonth) { selD = null; loadMonth(shiftMonth(curMonth, 1)); } });

  /* ---------- bottom sheet ---------- */
  function openSheet(html) { $('sheetBody').innerHTML = html; $('sheet').classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
  function closeSheet() { $('sheet').classList.add('hidden'); document.body.style.overflow = ''; }
  $('sheetBg').addEventListener('click', closeSheet);
  var X = '<button type="button" class="x" data-close aria-label="Close">✕</button>';

  function dayDetail(x) {
    var r = month.rules;
    var h = '<div class="sh-hd"><h3>' + esc(fdate(x.date, { weekday: 'long', day: 'numeric', month: 'long' })) + '</h3>' + X + '</div>' +
      '<div style="margin:-4px 0 12px"><span class="pill ' + esc(x.st || '') + '">' + esc(LABEL[x.st] || (x.date === month.today ? 'Today' : '—')) + '</span>' +
      (x.late ? ' <span class="pill s-pending">Late ' + x.late + ' min</span>' : '') + '</div>' +
      '<div class="kv"><div><span>Check in</span><b>' + (x.in ? hm(x.in) : '--:--') + '</b></div><div><span>Check out</span><b>' + (x.out ? hm(x.out) : '--:--') + '</b></div>' +
      '<div><span>Worked</span><b>' + (x.work ? hmin(x.work) : '–') + '</b></div><div><span>Shift</span><b>' + esc(r.shift_start) + ' – ' + esc(r.shift_end) + '</b></div>' +
      (x.note ? '<div class="wide"><span>Note</span><b style="font-size:13.5px;font-weight:600">' + esc(x.note) + '</b></div>' : '') +
      (x.reg ? '<div class="wide"><span>Regularization</span><b><span class="pill s-' + esc(x.reg.status) + '">' + esc(REGST[x.reg.status] || x.reg.status) + '</span></b></div>' : '') + '</div>' +
      '<p class="sub" style="margin:0 0 14px">' + (r.grace ? r.grace + ' min grace after shift start' : '') + (r.late_per_half ? ' · every ' + r.late_per_half + ' late marks = ½ day salary cut' : '') + '</p>';
    if (x.can) h += '<button type="button" class="btn" data-reg="' + x.d + '">Request regularization</button>';
    else if (x.reg && (x.reg.status === 'pending' || x.reg.status === 'pending_manager')) h += '<div class="note info">A correction for this date is waiting for approval.</div>';
    else if (month.locked) h += '<div class="note">Payroll for this month is finalized. Contact HR for changes.</div>';
    else if (x.date < month.today) h += '<div class="note info">Corrections are allowed only for the last ' + month.regDays + ' days.</div>';
    openSheet(h);
  }
  var IC = {
    type: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
    in: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
    out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
    note: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z',
  };
  function fi(k) { return '<span class="fi"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + IC[k] + '"/></svg></span>'; }
  function regForm(x) {
    var opts = Object.keys(month.statuses).map(function (k) { return '<option value="' + k + '">' + esc(month.statuses[k]) + '</option>'; }).join('');
    openSheet('<div class="sh-hd"><h3>Regularize ' + esc(fdate(x.date)) + '</h3>' + X + '</div>' +
      '<form id="regForm"><input type="hidden" name="att_date" value="' + x.date + '"><div class="fl">' +
      '<div class="fr">' + fi('type') + '<label>Mark as<select name="req_status">' + opts + '</select></label></div>' +
      '<div class="fr">' + fi('in') + '<label>Check in<input type="time" name="req_in" value="' + esc(x.in || month.rules.shift_start || '') + '"></label></div>' +
      '<div class="fr">' + fi('out') + '<label>Check out<input type="time" name="req_out" value="' + esc(x.out || '') + '"></label></div>' +
      '<div class="fr">' + fi('note') + '<label>Reason<textarea name="reason" rows="2" required placeholder="e.g. Forgot to check out, left at 7:05 PM"></textarea></label></div>' +
      '</div><button class="btn" type="submit">Send for approval</button>' +
      '<p class="sub" style="text-align:center">Reporting manager approves first, then HR. Approved days count in your salary.</p></form>');
  }
  function regDetail(r) {
    var can = r.status === 'pending' || r.status === 'pending_manager';
    openSheet('<div class="sh-hd"><h3>' + esc(fdate(r.att_date, { weekday: 'long', day: 'numeric', month: 'long' })) + '</h3>' + X + '</div>' +
      '<div class="kv"><div class="wide"><span>Requested</span><b>' + esc(month.statuses[r.req_status] || r.req_status) + '</b></div>' +
      '<div><span>Check in</span><b>' + (r.req_in ? hm(r.req_in) : '–') + '</b></div><div><span>Check out</span><b>' + (r.req_out ? hm(r.req_out) : '–') + '</b></div>' +
      '<div class="wide"><span>Reason</span><b style="font-size:14px;font-weight:600">' + esc(r.reason || '–') + '</b></div>' +
      '<div class="wide"><span>Status</span><b><span class="pill s-' + esc(r.status) + '">' + esc(REGST[r.status] || r.status) + '</span></b></div>' +
      (r.manager_note ? '<div class="wide"><span>Manager</span><b style="font-size:14px">' + esc(r.manager_note) + '</b></div>' : '') +
      (r.review_note && r.review_note !== r.manager_note ? '<div class="wide"><span>HR</span><b style="font-size:14px">' + esc(r.review_note) + '</b></div>' : '') + '</div>' +
      (can ? '<button type="button" class="btn danger" data-cancel="' + r.id + '">Cancel request</button>' : ''));
  }
  $('mcal').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-d]');
    if (!b || !month) return;
    selD = +b.getAttribute('data-d');
    renderMonth();
    dayDetail(month.days[selD - 1]);
  });
  $('regList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-rg]');
    if (!b || !month) return;
    var id = +b.getAttribute('data-rg');
    regDetail(month.regs.filter(function (r) { return r.id === id; })[0]);
  });
  $('sheetBody').addEventListener('click', function (e) {
    if (e.target.closest('[data-close]')) { closeSheet(); return; }
    var r = e.target.closest('[data-reg]');
    if (r) { regForm(month.days[+r.getAttribute('data-reg') - 1]); return; }
    var c = e.target.closest('[data-cancel]');
    if (c && confirm('Cancel this request?')) {
      postJSON('/api/me/regularize/' + c.getAttribute('data-cancel') + '/cancel', new URLSearchParams()).then(function (j) { toast(j.message, j.ok); closeSheet(); loadMonth(curMonth); });
    }
  });
  $('sheetBody').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Sending…';
    postJSON('/api/me/regularize', new URLSearchParams(new FormData(f))).then(function (j) {
      toast(j.message, j.ok);
      if (j.ok) { closeSheet(); loadMonth(curMonth); } else { btn.disabled = false; btn.textContent = 'Send for approval'; }
    }).catch(function () { toast('Network error. Try again.', false); btn.disabled = false; btn.textContent = 'Send for approval'; });
  });

  /* ---------- install prompt ---------- */
  var deferred = null;
  var dismissed = localStorage.getItem('installDismissed') === '1';
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; if (!dismissed && !standalone) $('installBar').classList.remove('hidden'); });
  $('installBtn').addEventListener('click', function () { if (deferred) { deferred.prompt(); deferred = null; $('installBar').classList.add('hidden'); } });
  $('installClose').addEventListener('click', function () { localStorage.setItem('installDismissed', '1'); $('installBar').classList.add('hidden'); });
  if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone && !dismissed) {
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
