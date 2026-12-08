// Employee app – Leaves tab: balances, requests (cards), apply in a bottom sheet.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var csrf = document.querySelector('meta[name=csrf]').content;
  var data = null, filter = 'all';
  var ST = { pending_manager: 'With manager', pending: 'Awaiting HR', approved: 'Approved', rejected: 'Declined', cancelled: 'Cancelled' };
  var COLORS = ['c0', 'c1', 'c2', 'c3', 'c4'];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fd(ds, o) { return new Date(ds + 'T00:00:00').toLocaleDateString('en-IN', o || { weekday: 'short', day: 'numeric', month: 'short' }); }
  function toast(msg, ok) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast ' + (ok ? 'ok' : 'err');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast hidden'; }, 5000);
  }
  function getJSON(u) {
    return fetch(u, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) {
      if ((r.headers.get('content-type') || '').indexOf('json') < 0) { location.href = '/login'; throw new Error('login'); }
      return r.json();
    });
  }
  function post(u, body) {
    body.append('_csrf', csrf);
    return fetch(u, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body }).then(function (r) { return r.json(); });
  }
  function colorOf(code) {
    var i = 0; (data.balances || []).forEach(function (b, k) { if (b.code === code) i = k; });
    return COLORS[i % COLORS.length];
  }
  function openSheet(h) { $('sheetBody').innerHTML = h; $('sheet').classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
  function closeSheet() { $('sheet').classList.add('hidden'); document.body.style.overflow = ''; }
  $('sheetBg').addEventListener('click', closeSheet);
  var X = '<button type="button" class="x" data-close aria-label="Close">✕</button>';

  function render() {
    var paid = data.balances.filter(function (b) { return b.is_paid; });
    $('bal').innerHTML = paid.length ? paid.map(function (b) {
      var pct = b.total ? Math.max(0, Math.min(100, b.available / b.total * 100)) : 0;
      return '<div class="bal"><span class="code ' + colorOf(b.code) + '">' + esc(b.code) + '</span><div class="nm">' + esc(b.name) + '</div>' +
        '<b>' + b.available + ' <small>/ ' + b.total + '</small></b><div class="bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="sub" style="margin-top:5px">Used ' + b.used + (b.pending ? ' · Pending ' + b.pending : '') + '</div></div>';
    }).join('') : '<div class="bal"><span class="sub">No paid leave types</span></div>';
    var rows = data.requests.filter(function (r) {
      if (filter === 'open') return r.status === 'pending' || r.status === 'pending_manager';
      if (filter === 'approved') return r.status === 'approved';
      if (filter === 'closed') return r.status === 'rejected' || r.status === 'cancelled';
      return true;
    });
    if (!rows.length) { $('list').innerHTML = '<div class="empty" style="margin-top:14px">No leave requests here.</div>'; return; }
    var h = '', last = '';
    rows.forEach(function (r) {
      var g = fd(r.from_date, { month: 'long', year: 'numeric' });
      if (g !== last) { h += '<div class="group-h">' + esc(g) + '</div>'; last = g; }
      var kind = r.half_day ? 'Half Day Application' : Number(r.days) > 1 ? r.days + ' Days Application' : 'Full Day Application';
      var dates = r.from_date === r.to_date ? fd(r.from_date) : fd(r.from_date, { day: 'numeric', month: 'short' }) + ' – ' + fd(r.to_date);
      var c = colorOf(r.type_code);
      h += '<button type="button" class="rq" data-id="' + r.id + '"><span class="ic ' + c + '">' + esc(r.type_code) + '</span><span class="bd">' +
        '<span class="k">' + esc(kind) + '</span><span class="d" style="display:block">' + esc(dates) + '</span>' +
        '<span class="ty ' + c + '" style="background:none">' + esc(r.type_name) + '</span></span>' +
        '<span class="pill s-' + esc(r.status) + '">' + esc(ST[r.status] || r.status) + '</span><span class="chev">›</span></button>';
    });
    $('list').innerHTML = h;
  }
  function load() {
    getJSON('/api/me/leaves').then(function (j) { if (j.ok) { data = j; render(); } }).catch(function () {});
  }
  $('seg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-f]'); if (!b) return;
    filter = b.getAttribute('data-f');
    [].forEach.call($('seg').children, function (x) { x.classList.toggle('on', x === b); });
    if (data) render();
  });
  $('list').addEventListener('click', function (e) {
    var b = e.target.closest('[data-id]'); if (!b) return;
    var id = +b.getAttribute('data-id');
    var r = data.requests.filter(function (x) { return x.id === id; })[0];
    var can = r.status === 'pending' || r.status === 'pending_manager';
    openSheet('<div class="sh-hd"><h3>' + esc(r.type_name) + '</h3>' + X + '</div>' +
      '<div class="kv"><div><span>From</span><b>' + esc(fd(r.from_date)) + '</b></div><div><span>To</span><b>' + esc(fd(r.to_date)) + '</b></div>' +
      '<div><span>Days</span><b>' + r.days + (r.half_day ? ' (half)' : '') + '</b></div><div><span>Status</span><b><span class="pill s-' + esc(r.status) + '">' + esc(ST[r.status] || r.status) + '</span></b></div>' +
      '<div class="wide"><span>Reason</span><b style="font-size:14px;font-weight:600">' + esc(r.reason || '–') + '</b></div>' +
      (r.manager_note ? '<div class="wide"><span>Manager</span><b style="font-size:14px">' + esc(r.manager_note) + '</b></div>' : '') +
      (r.review_note && r.review_note !== r.manager_note ? '<div class="wide"><span>HR</span><b style="font-size:14px">' + esc(r.review_note) + '</b></div>' : '') +
      '<div class="wide"><span>Applied on</span><b style="font-size:14px">' + esc(fd(String(r.created_at).slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })) + '</b></div></div>' +
      (can ? '<button type="button" class="btn danger" data-cancel="' + r.id + '">Cancel request</button>' : ''));
  });

  /* ---------- apply ---------- */
  var I = {
    from: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
    to: 'M5 12h14M12 5l7 7-7 7',
    note: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z',
  };
  function fi(k) { return '<span class="fi"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + I[k] + '"/></svg></span>'; }
  function applySheet() {
    if (!data) return;
    var types = data.balances;
    openSheet('<div class="sh-hd"><h3>New Leave</h3>' + X + '</div><form id="lvForm">' +
      '<input type="hidden" name="leave_type_id" value="' + (types[0] ? types[0].id : '') + '">' +
      '<div class="types" id="types">' + types.map(function (t, i) {
        return '<button type="button" data-t="' + t.id + '" class="' + (i ? '' : 'on') + '"><b>' + esc(t.name) + '</b><span>' + (t.is_paid ? t.available + ' available' : 'Unpaid') + '</span></button>';
      }).join('') + '</div>' +
      '<div class="fl"><div class="fr">' + fi('from') + '<label>From<input type="date" name="from_date" required value="' + data.today + '"></label></div>' +
      '<div class="fr">' + fi('to') + '<label>To<input type="date" name="to_date" value="' + data.today + '"></label></div>' +
      '<div class="fr" id="halfRow"><label class="switch" style="color:var(--ink);font-size:14px">Half day<input type="checkbox" name="half_day" value="1"></label></div>' +
      '<div class="fr">' + fi('note') + '<label>Reason<textarea name="reason" rows="2" placeholder="e.g. Family function"></textarea></label></div></div>' +
      '<button class="btn" type="submit" id="lvBtn">Apply</button>' +
      '<p class="sub" style="text-align:center">Weekly offs and holidays are not counted. Goes to your reporting manager, then HR.</p></form>');
    count();
  }
  var countSeq = 0;
  function count() {
    var f = $('lvForm'); if (!f) return;
    var from = f.from_date.value, to = f.to_date.value || from;
    if (to < from) { f.to_date.value = from; to = from; }
    $('halfRow').style.display = from === to ? '' : 'none';
    var half = from === to && f.half_day.checked ? '1' : '0';
    var seq = ++countSeq;
    getJSON('/api/me/leave-days?from=' + from + '&to=' + to + '&half=' + half).then(function (j) {
      if (seq !== countSeq || !$('lvBtn')) return;
      var d = j.days || 0;
      $('lvBtn').textContent = d > 0 ? 'Apply for ' + d + ' Day' + (d === 1 ? '' : 's') + ' Leave' : 'No working days selected';
      $('lvBtn').disabled = !(d > 0);
    });
  }
  $('newLeave').addEventListener('click', applySheet);
  $('newLeave2').addEventListener('click', applySheet);
  $('sheetBody').addEventListener('change', function (e) { if (e.target.form && e.target.form.id === 'lvForm') count(); });
  $('sheetBody').addEventListener('click', function (e) {
    if (e.target.closest('[data-close]')) { closeSheet(); return; }
    var t = e.target.closest('[data-t]');
    if (t) {
      $('lvForm').leave_type_id.value = t.getAttribute('data-t');
      [].forEach.call($('types').children, function (x) { x.classList.toggle('on', x === t); });
      return;
    }
    var c = e.target.closest('[data-cancel]');
    if (c && confirm('Cancel this leave request?')) {
      post('/api/me/leaves/' + c.getAttribute('data-cancel') + '/cancel', new URLSearchParams()).then(function (j) { toast(j.message, j.ok); closeSheet(); load(); });
    }
  });
  $('sheetBody').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, btn = $('lvBtn'), label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Sending…';
    post('/api/me/leaves', new URLSearchParams(new FormData(f))).then(function (j) {
      toast(j.message, j.ok);
      if (j.ok) { closeSheet(); load(); } else { btn.disabled = false; btn.textContent = label; }
    }).catch(function () { toast('Network error. Try again.', false); btn.disabled = false; btn.textContent = label; });
  });
  if (location.hash === '#new') setTimeout(applySheet, 400);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
  load();
})();
