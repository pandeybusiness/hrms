// Employee app – Mail tab: the employee's own official mailbox (inbox / sent), read, reply, forward, compose.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var csrf = document.querySelector('meta[name=csrf]').content;
  var ME = window.ME || {};
  var f = 'in', q = '', page = 1, pages = 1, items = [], cur = null, busy = false;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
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
    if (!(body instanceof FormData)) { var p = new URLSearchParams(); Object.keys(body).forEach(function (k) { p.append(k, body[k]); }); body = p; }
    body.append('_csrf', csrf);
    return fetch(u, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body }).then(function (r) {
      if ((r.headers.get('content-type') || '').indexOf('json') < 0) throw new Error('Your session expired. Please reload the app.');
      return r.json();
    });
  }
  function who(a) { return a ? (a.name || a.address) : ''; }
  function when(d) {
    if (!d) return '';
    var x = new Date(d), now = new Date();
    if (x.toDateString() === now.toDateString()) return x.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    return x.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: x.getFullYear() === now.getFullYear() ? undefined : '2-digit' });
  }
  function size(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  var COLORS = ['#0b74de', '#7c3aed', '#16a34a', '#d97706', '#db2777', '#0891b2', '#475569'];
  function color(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 997; return COLORS[h % COLORS.length]; }

  /* ---------- list ---------- */
  function render() {
    if (!items.length) { $('list').innerHTML = '<div class="empty" style="margin-top:12px">' + (q ? 'No mail matches “' + esc(q) + '”.' : f === 'sent' ? 'No sent mail yet.' : 'Your inbox is empty.') + '</div>'; return; }
    $('list').innerHTML = items.map(function (m, i) {
      var p = f === 'sent' ? (m.to.length ? 'To: ' + m.to.map(who).join(', ') : '(no recipient)') : who(m.from) || '(unknown sender)';
      var initial = (p.replace(/^To:\s*/, '')[0] || '?').toUpperCase();
      return '<button type="button" class="ml' + (m.unseen && f === 'in' ? ' un' : '') + '" data-i="' + i + '">' +
        '<span class="ml-av" style="background:' + color(p) + '">' + esc(initial) + '</span>' +
        '<span class="ml-bd"><span class="ml-r"><b>' + esc(p) + '</b><small>' + esc(when(m.date)) + '</small></span>' +
        '<span class="ml-s">' + (m.att ? '📎 ' : '') + esc(m.subject || '(no subject)') + '</span></span></button>';
    }).join('');
  }
  function load(reset) {
    if (busy) return; busy = true;
    if (reset) { page = 1; items = []; $('list').innerHTML = '<div class="empty" style="margin-top:12px">Loading…</div>'; }
    getJSON('/api/me/mail?f=' + f + '&page=' + page + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (j) {
      busy = false;
      if (!j.ok) {
        $('list').innerHTML = '<div class="empty" style="margin-top:12px">' + esc(j.message) + '</div>';
        $('more').classList.add('hidden'); $('newMail').style.visibility = 'hidden';
        return;
      }
      if (j.address) $('addr').textContent = j.address;
      items = items.concat(j.list);
      pages = (j.pagination && j.pagination.totalPages) || 1;
      $('more').classList.toggle('hidden', page >= pages);
      $('ub').textContent = j.unread; $('ub').classList.toggle('hidden', !j.unread);
      render();
    }).catch(function () { busy = false; $('list').innerHTML = '<div class="empty" style="margin-top:12px">Could not load mail. Check your internet and try again.</div>'; });
  }
  $('seg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-f]'); if (!b) return;
    f = b.getAttribute('data-f');
    [].forEach.call($('seg').children, function (x) { x.classList.toggle('on', x === b); });
    load(true);
  });
  $('sf').addEventListener('submit', function (e) { e.preventDefault(); q = $('q').value.trim(); load(true); });
  $('q').addEventListener('search', function () { if (!$('q').value && q) { q = ''; load(true); } });
  $('moreBtn').addEventListener('click', function () { page++; load(false); });

  /* ---------- reader ---------- */
  function openReader(m) {
    cur = { uid: m.uid, f: f };
    $('rdBody').innerHTML = '<div class="empty" style="box-shadow:none">Opening…</div>';
    $('reader').classList.remove('hidden'); document.body.style.overflow = 'hidden';
    history.pushState({ reader: 1 }, '');
    if (m.unseen) { m.unseen = false; render(); var n = +$('ub').textContent - 1; $('ub').textContent = n; $('ub').classList.toggle('hidden', n <= 0); }
    getJSON('/api/me/mail/msg?f=' + f + '&uid=' + m.uid).then(function (j) {
      if (!j.ok) { $('rdBody').innerHTML = '<div class="empty" style="box-shadow:none">' + esc(j.message) + '</div>'; return; }
      var x = j.msg; cur.msg = x;
      var list = function (l) { return l.map(function (a) { return esc(a.name ? a.name + ' <' + a.address + '>' : a.address); }).join(', '); };
      var h = '<h2 class="rd-s">' + esc(x.subject || '(no subject)') + '</h2>' +
        '<div class="rd-from"><span class="ml-av" style="background:' + color(who(x.from)) + '">' + esc((who(x.from)[0] || '?').toUpperCase()) + '</span><div>' +
        '<b>' + esc(who(x.from)) + '</b><small>' + esc(x.from ? x.from.address : '') + '</small>' +
        '<small>To: ' + list(x.to) + (x.cc.length ? '<br>Cc: ' + list(x.cc) : '') + '</small>' +
        '<small>' + esc(x.date ? new Date(x.date).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '') + '</small></div></div>';
      if (x.attachments.length) {
        h += '<div class="rd-att">' + x.attachments.map(function (a) {
          return '<a href="/app/mail/att?f=' + cur.f + '&uid=' + x.uid + '&aid=' + encodeURIComponent(a.id) + '" target="_blank" rel="noopener">📎 <span>' + esc(a.filename) + '</span><small>' + (a.size ? size(a.size) : '') + '</small></a>';
        }).join('') + '</div>';
      }
      h += x.html ? '<iframe class="rd-frame" id="rdFrame" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"></iframe>'
        : '<div class="rd-text">' + esc(x.text || '(empty mail)') + '</div>';
      $('rdBody').innerHTML = h;
      if (x.html) {
        var fr = $('rdFrame');
        fr.onload = function () {
          try {
            var d = fr.contentDocument;
            fr.style.height = Math.max(120, d.documentElement.scrollHeight + 8) + 'px';
            [].forEach.call(d.images, function (im) { im.addEventListener('load', function () { fr.style.height = Math.max(120, d.documentElement.scrollHeight + 8) + 'px'; }); });
          } catch (e) { fr.style.height = '70vh'; }
        };
        // scripts never run (no allow-scripts); links open in a new tab
        fr.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<style>body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;word-wrap:break-word;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%!important}pre{white-space:pre-wrap}</style></head><body>' + x.html + '</body></html>';
      }
    }).catch(function () { $('rdBody').innerHTML = '<div class="empty" style="box-shadow:none">Could not open this mail.</div>'; });
  }
  function closeReader(fromPop) {
    if ($('reader').classList.contains('hidden')) return;
    $('reader').classList.add('hidden'); document.body.style.overflow = ''; cur = null;
    if (!fromPop && history.state && history.state.reader) history.back();
  }
  window.addEventListener('popstate', function () { closeReader(true); closeSheet(); });
  $('list').addEventListener('click', function (e) { var b = e.target.closest('[data-i]'); if (b) openReader(items[+b.getAttribute('data-i')]); });
  $('rdBack').addEventListener('click', function () { closeReader(false); });
  $('rdDel').addEventListener('click', function () {
    if (!cur || !confirm('Move this mail to Trash?')) return;
    var c = cur;
    post('/api/me/mail/delete', { uid: c.uid, f: c.f }).then(function (j) {
      toast(j.message, j.ok);
      if (j.ok) { items = items.filter(function (m) { return m.uid !== c.uid; }); render(); closeReader(false); }
    }).catch(function (e) { toast(e.message || 'Could not delete', false); });
  });
  $('rdAct').addEventListener('click', function (e) { var b = e.target.closest('[data-m]'); if (b && cur && cur.msg) compose(b.getAttribute('data-m'), cur.msg); });

  /* ---------- compose (bottom sheet) ---------- */
  function openSheet(h) { $('sheetBody').innerHTML = h; $('sheet').classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
  function closeSheet() { if ($('sheet').classList.contains('hidden')) return; $('sheet').classList.add('hidden'); document.body.style.overflow = $('reader').classList.contains('hidden') ? '' : 'hidden'; }
  $('sheetBg').addEventListener('click', function () { if (confirm('Discard this mail?')) closeSheet(); });

  function plain(m) {
    if (m.text) return m.text;
    var d = document.createElement('div'); d.innerHTML = String(m.html || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n');
    return (d.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function compose(mode, m) {
    var mine = String($('addr').textContent || '').toLowerCase();
    var to = '', cc = '', subj = '', quote = '';
    if (m) {
      var s = m.subject || '';
      if (mode === 'forward') { subj = (/^fwd?:/i.test(s) ? '' : 'Fwd: ') + s; }
      else {
        subj = (/^re:/i.test(s) ? '' : 'Re: ') + s;
        to = cur && cur.f === 'sent' ? m.to.map(function (a) { return a.address; }).join(', ') : (m.from ? m.from.address : '');
        if (mode === 'replyall') {
          cc = m.to.concat(m.cc).map(function (a) { return a.address; }).filter(function (a) { return a && a.toLowerCase() !== mine && to.toLowerCase().indexOf(a.toLowerCase()) < 0; }).join(', ');
        }
      }
      var body = plain(m); if (body.length > 4000) body = body.slice(0, 4000) + '\n…';
      quote = '\n\n' + (mode === 'forward' ? '---------- Forwarded message ----------\nFrom: ' + who(m.from) + ' <' + (m.from ? m.from.address : '') + '>\nSubject: ' + s + '\n\n' + body
        : 'On ' + new Date(m.date).toLocaleString('en-IN') + ', ' + who(m.from) + ' wrote:\n' + body.split('\n').map(function (l) { return '> ' + l; }).join('\n'));
    }
    var sig = '\n\nRegards,\n' + (ME.name || '') + (ME.designation ? '\n' + ME.designation : '') + (ME.company ? '\n' + ME.company : '');
    var title = { reply: 'Reply', replyall: 'Reply all', forward: 'Forward' }[mode] || 'New mail';
    openSheet('<div class="sh-hd"><h3>' + title + '</h3><button type="button" class="x" data-close aria-label="Close">✕</button></div>' +
      '<form id="cf"><div class="fl">' +
      '<div class="fr"><label>To<input type="text" name="to" inputmode="email" autocomplete="email" value="' + esc(to) + '" placeholder="name@example.com" required></label></div>' +
      '<div class="fr"><label>Cc <span class="sub">(optional)</span><input type="text" name="cc" inputmode="email" value="' + esc(cc) + '"></label></div>' +
      '<div class="fr"><label>Subject<input type="text" name="subject" value="' + esc(subj) + '" maxlength="250"></label></div>' +
      '<div class="fr"><label>Message<textarea name="body" rows="9">' + esc(sig + quote) + '</textarea></label></div>' +
      '<div class="fr"><label>Attach files <span class="sub">(max 10 MB each)</span><input type="file" name="files" multiple style="font-size:13px;font-weight:500"></label></div>' +
      '</div><input type="hidden" name="mode" value="' + esc(mode) + '"><input type="hidden" name="uid" value="' + (m ? m.uid : '') + '"><input type="hidden" name="f" value="' + (cur ? cur.f : 'in') + '">' +
      '<button class="btn" id="sendBtn">Send</button></form>');
    var ta = document.querySelector('#cf textarea'); ta.focus(); ta.setSelectionRange(0, 0);
    if (!to) document.querySelector('#cf [name=to]').focus();
    $('cf').addEventListener('submit', function (e) {
      e.preventDefault();
      var b = $('sendBtn'); b.disabled = true; b.textContent = 'Sending…';
      post('/api/me/mail/send', new FormData($('cf'))).then(function (j) {
        b.disabled = false; b.textContent = 'Send';
        toast(j.message, j.ok);
        if (j.ok) { closeSheet(); if (f === 'sent') load(true); }
      }).catch(function (err) { b.disabled = false; b.textContent = 'Send'; toast(err.message || 'Could not send. Check your internet.', false); });
    });
  }
  $('sheetBody').addEventListener('click', function (e) { if (e.target.closest('[data-close]')) closeSheet(); });
  $('newMail').addEventListener('click', function () { compose('new', null); });

  load(true);
})();
