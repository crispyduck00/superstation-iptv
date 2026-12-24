/* App shell: navigation, router, cards, rows and grids, item menus and sharing. */
'use strict';

// ---------------------------------------------------------------- router
V.routes = {};
V.route = function (name, fn) { V.routes[name] = fn; };
V.router = {
  stack: [],
  scroll: {},
  place: {}, // (address -> what had the focus there, and how far its rows were scrolled sideways: see placeOf)
  current: '',
  fwd: 0, // (when a link was followed or a page asked for: a change of address without one is Back or Forward)
  go: function (hash, replace) { V.router.fwd = Date.now(); if (replace) location.replace(hash); else if (location.hash === hash) V.router.render(); else location.hash = hash; },
  back: function (fallback) { V.router.fwd = 0; if (V.router.stack.length > 1) history.back(); else V.router.go(fallback || '#/home'); },
  parse: function () {
    var h = location.hash.replace(/^#\/?/, '') || 'home';
    var qi = h.indexOf('?');
    var path = qi >= 0 ? h.slice(0, qi) : h;
    var q = new URLSearchParams(qi >= 0 ? h.slice(qi + 1) : '');
    var parts = path.split('/').map(function (x) { try { return decodeURIComponent(x); } catch (e) { return x; } });
    return { name: parts[0], args: parts.slice(1), q: q, hash: '#/' + h };
  },
  refresh: function () { V.router.render(true); },
  render: function (keepScroll, back) {
    if (!S.profile) return;
    var r = V.router.parse();
    var view = V.$('#view');
    // (Read before anything is drawn: a refreshed page starts short, and the browser pulls the scroll up with it.)
    var y0 = window.scrollY, place = placeOf(view);
    if (V.router.current && !keepScroll) { V.router.scroll[V.router.current] = y0; V.router.place[V.router.current] = place; }
    // (A page of an area the admin switched off: Home instead.)
    if (V.pageOff(r.name)) { V.router.go('#/home', true); return; }
    // (Own entries only: #/constructor or #/__proto__ found Object's built-ins.)
    var own = Object.prototype.hasOwnProperty.call(V.routes, r.name) && typeof V.routes[r.name] === 'function';
    var fn = own ? V.routes[r.name] : V.routes.home;
    var prevHash = V.router.current;
    V.router.current = r.hash;
    if (V.router.stack[V.router.stack.length - 2] === r.hash) V.router.stack.pop(); else if (prevHash !== r.hash) V.router.stack.push(r.hash);
    if (V.router.stack.length > 50) V.router.stack.shift();
    V.closeMenus();
    // (Playing on top of its page — a phone held upright — and still on it: it stays there.)
    if (V.watch && V.watch.it && !V.watch.mini && !keepScroll && !(V.watch.dock && V.onDockPage(r))) V.setMini(true);
    V.$$('[data-nav]').forEach(function (a) { var on = a.dataset.nav === r.name || (a.dataset.nav === 'home' && !own) || (!!a.dataset.also && a.dataset.also.split(',').indexOf(r.name) >= 0); a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    document.body.dataset.page = r.name;
    if (V.pageCleanup) { try { V.pageCleanup(); } catch (e) {} V.pageCleanup = null; }
    // A fresh container for every page: listeners a page attached (and late async renders) can't leak into the next.
    var mark = keepScroll && V.tvMode ? V.focusMark(view) : null;
    var fresh = view.cloneNode(false);
    view.parentNode.replaceChild(fresh, view);
    view = fresh;
    view.className = 'view view-' + r.name + (keepScroll ? '' : ' enter');
    // (The tab's name back to the server's: a person's page named it after them, and every page after kept that name.
    // Not while something plays — the player names it after what's on.)
    if (!(V.watch && V.watch.it) && S.settings) document.title = (S.settings.brand && S.settings.brand.name) || document.title.split(' · ').pop();
    try { fn(view, r); } catch (e) { console.error(e); view.innerHTML = '<div class="empty"><h2>' + V.t('Something went wrong') + '</h2><p>' + V.esc(V.tm(e.message)) + '</p></div>'; }
    V.emit('route', r); // (easy.js: the section links on Settings)
    var y = keepScroll ? y0 : V.router.scroll[r.hash] || 0;
    // Back to a page, or the same page drawn again: as it was left. A long list (All movies, Live TV) starts with its
    // first few rows only, so Back from a film far down it — or a new catalogue arriving while someone was looking
    // through it — used to land near the top, and each row of Home was back at its first card.
    if (!keepScroll) place = back ? V.router.place[r.hash] : null;
    if (keepScroll || back) { y = drawTo(view, y, place); placeRows(view, place); }
    window.scrollTo(0, y);
    if (keepScroll && (!document.activeElement || document.activeElement === document.body) && !placeFocus(view, place) && mark) { V.focusBack(view, mark); V.focusNear(); } // (not out of a dialog or a box being typed in)
    // A row of tabs wider than the screen (Admin on a phone): bring the current one into view.
    var tab = V.$('.tabs .tab.on', view);
    if (tab && tab.parentNode.scrollWidth > tab.parentNode.clientWidth) tab.parentNode.scrollLeft = Math.max(0, tab.offsetLeft - tab.parentNode.offsetLeft - (tab.parentNode.clientWidth - tab.offsetWidth) / 2);
    if (!keepScroll) {
      var h1 = V.$('h1', view);
      V.announce(V.t('{name} page', { name: h1 ? h1.textContent : r.name }));
      var had = document.activeElement;
      if (!V.tvMode) view.focus({ preventScroll: true });
      // (Back on a TV: the remote carries on from the card it left, not from the first one on the page.)
      else if (back && placeFocus(view, place)) { /* it has it */ }
      // (Unless the page has already put focus somewhere itself, like the guide on what's on now.)
      // (Nor from Home in the top bar when V.focusHomeTab has just put it there, nor from what the remote has moved to in
      // the bar since. 3.0.10: this went by the clock, a second; a slow TV takes longer than that to draw Home, and the
      // focus went from the bar to whichever card was drawn first.)
      else setTimeout(function () { var a = document.activeElement, vw = V.$('#view'); if (a && a !== document.body && vw && vw.contains(a)) return; if (a && a.closest && a.closest('#topbar') && (V._homeTabAt && r.name === 'home' || a !== had)) return; var pick = ['#view .hero-acts .btn', '#view .tp-acts .btn', '#view .grp.on', '#view .card', '#view button', '#view a']; var f = null; for (var i = 0; i < pick.length && !f; i++) f = V.$$(pick[i]).filter(function (x) { return x.offsetParent !== null; })[0]; /* (one that shows: Movies and Series have the chosen category in a list that's hidden, and after a sort, a filter or a category nothing had the focus. 3.0.10) */ if (f) f.focus({ preventScroll: true }); }, 60); // (in that order: Play on a title page, not the first genre chip)
    }
  },
};
/**
 * A TV: what has the focus on a page about to be drawn again, and the same thing in the new drawing — for what isn't a
 * title or a channel (Play in Home's banner, a tab; those: placeFocus below). Without it nothing on screen was marked — a second or two after opening the app, too —
 * until an arrow was pressed, and that press only brought the mark back.
 */
V.focusMark = function (view) {
  var el = document.activeElement;
  if (!el || el === view || !view.contains(el)) return null;
  var row = el.closest('[data-row]');
  return { sig: V.focusSig(el), row: row && row.getAttribute('data-row') };
};
V.focusSig = function (el) { return [el.tagName, el.getAttribute('data-k'), el.getAttribute('href'), el.getAttribute('data-a'), el.getAttribute('aria-label') || (el.textContent || '').slice(0, 60)].join('|'); };
V.focusBack = function (view, mark) {
  var a = document.activeElement;
  if (a && a !== document.body) return; // (the page has seen to it, or it's elsewhere)
  var all = V.$$('a[href], button, [tabindex="0"], input, select', view).filter(function (x) { return V.focusSig(x) === mark.sig; });
  var same = mark.row && all.filter(function (x) { var r = x.closest('[data-row]'); return r && r.getAttribute('data-row') === mark.row; });
  var el = (same && same[0]) || all[0];
  if (el) el.focus({ preventScroll: true });
};
/** Would drawing the page again get in the way? Someone's typing or has a choice, a menu or a dialog open, has typed or
 *  ticked something on it that isn't saved, or is watching full screen. */
V.pageBusy = function () {
  var ae = document.activeElement;
  // (Nor a page that shows nothing of the catalogue but would lose something: what an admin page has open, and
  // multiview, whose channels all started over every time a list was refreshed.)
  if (/^(admin|settings|messages|multiview|remote|setup)$/.test(document.body.dataset.page || '')) return true;
  if ((ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) || V.$('dialog[open]') || V.$('.popmenu') || (V.watch && V.watch.it && !V.watch.mini)) return true;
  return V.$$('#view input, #view textarea, #view select').some(function (x) {
    // (A drop-down: another choice than the page was drawn with — a series' season went back to the first one.)
    if (x.tagName === 'SELECT') { var o = x.options[x.selectedIndex]; return !!o && !o.defaultSelected && (x.selectedIndex > 0 || Array.prototype.some.call(x.options, function (y) { return y.defaultSelected; })); }
    return x.type === 'checkbox' || x.type === 'radio' ? x.checked !== x.defaultChecked : x.value !== x.defaultValue;
  });
};
/**
 * The page drawn again because something it shows has come (the guide, picks, a new catalogue): once for things that
 * come together — starting up drew Home five times over — and only when it's in nobody's way. A new catalogue, every
 * few minutes while titles are being looked up, emptied the channel filter being typed in and closed the open menu.
 */
var redrawT = null;
V.redraw = function () {
  var view = V.$('#view');
  var go = function () {
    redrawT = null;
    if (V.$('#view') !== view) return; // (another page, or this one drawn since: it has what came)
    if (V.pageBusy()) { redrawT = setTimeout(go, 3000); return; }
    V.router.refresh();
  };
  clearTimeout(redrawT);
  redrawT = setTimeout(go, 80);
};

/** What a page has to be put back to besides its scroll: the card with the focus, and how far each row was moved along. */
function rowKeys(view, fn) {
  var n = {};
  V.$$('section.row', view).forEach(function (sec) { var id = sec.dataset.row || '', c = (n[id] = (n[id] || 0) + 1); fn(id + '#' + c, sec); });
}
function placeOf(view) {
  var p = { k: '', row: '', rows: {} }, ae = document.activeElement;
  var card = ae && ae !== view && view.contains(ae) ? ae.closest('[data-k]') : null, sec = card && card.closest('section.row');
  if (card) { p.k = card.getAttribute('data-k'); p.cls = String(card.className).split(' ')[0]; }
  rowKeys(view, function (key, el) { var sc = V.$('.row-scroll', el); if (el === sec) p.row = key; if (sc && sc.scrollLeft > 0) p.rows[key] = sc.scrollLeft; });
  // (Far down a long list: what's at the top of the screen, and where exactly.)
  if (window.scrollY > 0) V.$$('[data-list]', view).some(function (g, l) {
    var f = g._first && g._items && g._first(), x = f && g._items[f.i];
    if (x && f.y < window.innerHeight) p.at = { l: l, i: f.i, y: f.y, k: x.k };
    return !!p.at;
  });
  return p;
}
function placeRows(view, p) {
  if (!p || !Object.keys(p.rows).length) return;
  rowKeys(view, function (key, el) {
    var sc = V.$('.row-scroll', el), x = p.rows[key];
    if (!sc || !x) return;
    if (el._fill) el._fill(x);
    sc.scrollLeft = x;
  });
}
function placeFocus(view, p) {
  if (!p || !p.k) return false;
  var box = view, el = null;
  if (p.row) rowKeys(view, function (key, sec) { if (key === p.row) box = sec; });
  V.$$('[data-k]', box).some(function (x) { if (x.getAttribute('data-k') === p.k && (!p.cls || x.classList.contains(p.cls))) el = x; return !!el; });
  if (!el || !el.focus) return false;
  el.focus({ preventScroll: true });
  return document.activeElement === el;
}
/** Draws the page's long lists (V.grid, the channel list) down as far as y, plus a screen: about as much as it takes, at once. */
function drawTo(view, y, place) {
  var de = document.documentElement, want = y + window.innerHeight, at = place && place.at;
  if (!y) return y;
  var lists = V.$$('[data-list]', view), lg = at && lists[at.l];
  if (lg && lg._around && lg._items && lg._items.length) {
    // (By what it is, not only by its number: a new catalogue may have put others before it.)
    var its = lg._items, i0 = Math.min(at.i, its.length - 1);
    if (its[i0].k !== at.k) for (var j = 0; j < its.length; j++) if (its[j].k === at.k) { i0 = j; break; }
    lg._around(i0);
    var el = lg._at(i0);
    if (el) return Math.max(0, el.getBoundingClientRect().top + window.scrollY - at.y);
  }
  lists.forEach(function (g) {
    for (var i = 0; g._upTo && i < 30 && de.scrollHeight < want; i++) {
      var n = g.children.length, h = g.offsetHeight;
      if (!n || !h) return;
      g._upTo(Math.max(n, Math.ceil(n * (h + want - de.scrollHeight) / h)));
      if (g.children.length === n) return; // (all of it is drawn)
    }
  });
  return y;
}
// (The page is put back by the app, above: the browser's own go at it, before the page is drawn, could only be wrong —
// and it moved the page being left first, whose place was then remembered as that.)
try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (e) {}
document.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a[href^="#"]'); if (a) V.router.fwd = Date.now(); }, true);
window.addEventListener('hashchange', function () {
  Array.prototype.forEach.call(document.querySelectorAll('dialog.dlg'), function (d) { if (d._routeClose) d._routeClose(); });
  // (Not while the app is still loading or on the profile picker: the catalogue isn't there yet — Live TV threw on
  // S.live and reported it — and whatever shows the app next draws the page for the address it's at then.)
  var shell = V.$('#shell');
  if (shell && shell.hidden) return;
  var back = Date.now() - V.router.fwd > 1500;
  V.router.fwd = 0;
  V.router.render(false, back);
});

// ---------------------------------------------------------------- shell
V.renderShell = function () {
  var b = S.settings.brand || {};
  var logo = b.logo ? (/^data:|^https?:|^\//.test(b.logo) ? '<img src="' + V.esc(b.logo) + '" alt="">' : '<span class="brand-emoji">' + V.esc(b.logo) + '</span>') : '';
  V.$('#brand').innerHTML = logo + '<span class="brand-name">' + V.esc(b.name || '') + '</span>';
  V.$('#brand').setAttribute('aria-label', V.t('{name} — home', { name: b.name || V.t('Home') }));
  V.$('#me-btn').innerHTML = V.avatar(S.profile.avatar, 'sm') + '<span class="sr-only">' + V.esc(V.t('{name} — profile menu', { name: S.profile.name })) + '</span>';
  // (Admin — or, for a profile the admin made a manager, the few sections that role has.)
  V.$$('[data-admin-only]').forEach(function (x) { x.hidden = !V.canManage(); var nm = S.profile.admin ? V.t('Admin') : V.t('Manage'); x.setAttribute('aria-label', nm); x.title = nm; });
  V.applyAreas();
  // (Which kinds there are, from the lists already sorted by kind: not a pass over half a million items.)
  var types = new Set();
  if (S.live && S.live.length) types.add('live');
  if (S.radio && S.radio.length) types.add('radio');
  if (S.movies && S.movies.length) types.add('movie');
  if (S.shows && S.shows.length) types.add('show');
  if (S.episodes && S.episodes.length) types.add('episode');
  if (!S.live && S.items) S.items.forEach(function (i) { types.add(i.t); });
  V.$$('[data-need]').forEach(function (x) { x.hidden = !x.dataset.need.split(',').some(function (t) { return types.has(t); }); });
  // Phones: the one Live TV tab opens radio when there are radio stations and no TV channels.
  var lt = V.$('#tabbar [data-nav=live]');
  if (lt) { var radioOnly = !types.has('live') && types.has('radio'); lt.setAttribute('href', radioOnly ? '#/radio' : '#/live'); V.$('span', lt).textContent = radioOnly ? V.t('Radio') : V.t('Live TV'); V.$('use', lt).setAttribute('href', radioOnly ? '#i-radio' : '#i-tv'); }
  V.updateUnread();
  V.headerSearch();
  // (Not while something plays: the player names the tab after what's on.)
  if (!(V.watch && V.watch.it)) document.title = b.name || '';
};

/** A search box in the top bar on wide screens and TVs, with voice and on-screen keyboard buttons. The first letter typed
 *  goes to the Search page — the results there follow what's typed, in its own box — and Enter does too. */
V.headerSearch = function () {
  if (V.$('#hdr-search')) return;
  var link = V.$('#topbar [data-nav=search]');
  if (!link) return;
  var f = document.createElement('form');
  f.id = 'hdr-search';
  f.className = 'hdr-search';
  f.setAttribute('role', 'search');
  // (Voice and the on-screen keyboard from here too: each opens the Search page with that one going — the keyboard on a
  // screen with no touch, as there; voice where the browser can listen.)
  var voice = window.SpeechRecognition || window.webkitSpeechRecognition, osk = V.tvMode || !(V.device && V.device.touch);
  f.innerHTML = '<span class="hs-i">' + V.icon('search') + '</span><input type="search" class="hs-in" placeholder="' + V.t('Search') + '" aria-label="' + V.t('Search films, series, channels and people') + '" enterkeyhint="search" spellcheck="false">' +
    (voice || osk ? '<span class="hs-acts">' +
      (voice ? '<button type="button" class="icon-btn hs-b" data-hs="voice" aria-label="' + V.t('Search by voice') + '" title="' + V.t('Search by voice') + '">' + V.icon('mic') + '</button>' : '') +
      (osk ? '<button type="button" class="icon-btn hs-b" data-hs="osk" aria-label="' + V.t('Search with the on-screen keyboard') + '" title="' + V.t('On-screen keyboard') + '">' + V.icon('keyboard') + '</button>' : '') +
      '</span>' : '');
  f.classList.toggle('has-acts', !!(voice || osk));
  f.style.setProperty('--hs-acts', String((voice ? 1 : 0) + (osk ? 1 : 0)));
  link.parentNode.insertBefore(f, link);
  var inp = V.$('input', f);
  V.$$('[data-hs]', f).forEach(function (b) {
    b.onclick = function () { var q = inp.value.trim(); V.searchStart = b.getAttribute('data-hs'); go(q); };
  });
  var go = function (q) { inp.value = ''; inp.blur(); V.router.go('#/search' + (q ? '?q=' + encodeURIComponent(q) : '')); };
  // (Keys pressed while the page changes are kept, and the Search page's box takes them: nothing typed is lost.)
  inp.addEventListener('input', function () {
    var buf = inp.value;
    if (!buf.trim() || /^#\/search/.test(location.hash)) return;
    inp.value = '';
    var grab = function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key && e.key.length === 1) { buf += e.key; e.preventDefault(); } else if (e.key === 'Backspace') { buf = buf.slice(0, -1); e.preventDefault(); }
    };
    document.addEventListener('keydown', grab, true);
    var ta = V.searchTypeAhead = { take: function () { document.removeEventListener('keydown', grab, true); if (V.searchTypeAhead === ta) V.searchTypeAhead = null; return buf; } };
    setTimeout(function () { if (V.searchTypeAhead === ta) ta.take(); }, 4000);
    V.router.go('#/search?q=' + encodeURIComponent(buf.trim()));
  });
  f.onsubmit = function (e) { e.preventDefault(); go(inp.value.trim()); };
  // Escape with nothing to close: out of the box.
  inp.addEventListener('keydown', function (e) { if ((e.key === 'Escape' || e.key === 'Esc') && !e.defaultPrevented) { inp.value = ''; inp.blur(); } });
};
V.updateUnread = function () {
  var n = (V.areaOff('messages') ? 0 : S.unread || 0) + (S.alertsUnread || 0); // (messages, and alerts in New for you)
  V.$$('.unread-badge').forEach(function (x) { x.textContent = n > 99 ? '99+' : n || ''; x.hidden = !n; });
};

V.profileMenu = function (btn) {
  var items = [
    { header: S.profile.name },
    { label: V.t('Settings'), icon: 'gear', fn: function () { V.router.go('#/settings'); } },
    { label: V.t('My List & history'), icon: 'bookmark', fn: function () { V.router.go('#/mine'); } },
    V.palette ? { label: V.t('Quick launcher'), icon: 'search', hint: V.device.touch || V.tvMode ? '' : 'Ctrl+K', fn: function () { V.palette.open(); } } : null,
    { label: V.t('Wishlist'), icon: 'star', area: 'wishlist', fn: function () { V.router.go('#/wishlist'); } },
    { label: V.t('Your viewing'), icon: 'chart', area: 'viewing', fn: function () { V.router.go('#/viewing'); } },
    { label: V.t('Downloads'), icon: 'download', fn: function () { V.router.go('#/downloads'); } },
    V.dvr && V.dvr.visible() ? { label: V.t('Recordings'), icon: 'rec', fn: function () { V.router.go('#/recordings'); } } : null,
    V.canManage() ? { label: S.profile.admin ? V.t('Admin') : V.t('Manage'), icon: 'shield', fn: function () { V.router.go('#/admin'); } } : null,
    { sep: true },
    { label: V.t('Switch profile'), icon: 'users', fn: function () { V.leaveProfile(); } },
    S.profile.hasPin ? { label: V.t('Lock profile'), icon: 'lock', hint: V.t('Ask for the PIN next time'), fn: function () { V.leaveProfile(true); } } : null,
    { label: V.t('Sign out of this device'), icon: 'logout', fn: function () { V.confirm(V.t('Sign out of this device? You’ll need the site password to come back.'), { ok: V.t('Sign out') }).then(function (ok) { if (ok) V.api('/api/logout', { method: 'POST' }).then(function () { location.replace('/'); }).catch(V.fail); }); } },
  ];
  V.menu(btn, items);
};

// ---------------------------------------------------------------- cards
/** Card for any item. o: { size: 'poster'|'wide'|'channel', sub, progress, rank } */
V.card = function (it, o) {
  o = o || {};
  var t = it.t;
  var shape = o.shape || (t === 'live' || t === 'radio' ? 'channel' : t === 'episode' ? 'wide' : 'poster');
  var pct = o.progress !== undefined ? o.progress : (t === 'movie' || t === 'episode' ? V.pctOf(it.k) : 0);
  var img = it.i || (t === 'episode' ? (V.showOf(it) || {}).i : '');
  var alt = it.i2 || (t === 'episode' && it.i ? (V.showOf(it) || {}).i : '') || '';
  var badges = '';
  var ne = t === 'show' && V.newEpsOf ? V.newEpsOf(it.k) : null;
  if (o.next) badges += '<span class="badge">' + V.t('Next') + '</span>';
  else if (ne) badges += '<span class="badge new">' + (ne.n > 1 ? V.t('{n} new', { n: ne.n }) : V.t('New episode')) + '</span>';
  else if (V.isNew(it) && t !== 'live' && t !== 'radio') badges += '<span class="badge new">' + V.t('New') + '</span>';
  if (it.es === 'live' && (!V.liveEvent || V.liveEvent(it))) badges += '<span class="badge live">' + V.t('Live') + '</span>';
  if (it.cu) badges += '<span class="badge" title="' + V.t('Catch-up') + '">' + V.icon('archive') + '</span>';
  if (it.cam) badges += '<span class="badge warn" title="' + V.t('Recorded in a cinema: poor picture and sound') + '">CAM</span>';
  if (it.lo) badges += '<span class="badge" title="' + V.t('On the server') + '">' + V.icon('server') + '</span>';
  if (it.lk && V.parental && !V.parental.open(it)) badges += '<span class="badge" title="' + V.t('Locked: needs the parental PIN') + '">' + V.icon('lock') + '</span>';
  var sub = o.sub, onNow = '';
  if (sub === undefined) {
    if (t === 'live' || t === 'radio') { var n0 = V.epg.nowNext(it).now; onNow = ' data-nn="' + (n0 ? n0.s : 0) + '"'; } // (its line under the name moves on: V.cardsMoveOn)
    if (t === 'live' || t === 'radio') { var nn = V.epg.nowNext(it); sub = nn.now ? nn.now.t : it.ev ? (it.es === 'ended' ? V.t('Ended ·') + ' ' : '') + it.ev : it.es === 'none' ? V.t('No event right now') : V.catLabel ? V.catLabel(it) : it.g; }
    else if (t === 'episode') sub = V.epLabel(it) + (it.et ? ' · ' + it.et : '');
    else sub = [it.y, t === 'show' ? (it.ne ? V.plural(it.ne, 'episode') : V.t('Series')) : it.d ? V.fmtLen(it.d) : ''].filter(Boolean).join(' · ');
  }
  var title = t === 'episode' && o.showName ? (V.showOf(it) || {}).n || it.n : it.n;
  var bar = '';
  if (pct > 0 && pct < 1) bar = '<div class="bar"><i style="width:' + pct * 100 + '%"></i></div>';
  if (t === 'live' && !o.noLive) { var n2 = V.epg.nowNext(it); if (n2.now) bar = '<div class="bar live"><i style="width:' + V.clamp((Date.now() - n2.now.s) / (n2.now.e - n2.now.s), 0, 1) * 100 + '%"></i></div>'; }
  var watched = pct >= 1 ? '<span class="watched" title="' + V.t('Watched') + '">' + V.icon('check') + '</span>' : '';
  var label = title + (sub ? ', ' + sub : '') + (pct > 0 && pct < 1 ? ', ' + V.t('{n}% watched', { n: Math.round(pct * 100) }) : '');
  return '<a class="card ' + shape + '" href="' + V.hrefOf(it) + '" data-k="' + V.esc(it.k) + '"' + onNow + ' aria-label="' + V.esc(label) + '" draggable="false">' +
    '<div class="card-art" style="--tint:' + V.tint(it.n) + '">' + (o.rank ? '<span class="rank">' + o.rank + '</span>' : '') +
    (img ? '<img src="' + V.esc(img) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fallback="' + V.esc(V.initials(title)) + '"' + (alt && alt !== img ? ' data-alt="' + V.esc(alt) + '"' : '') + (shape === 'poster' ? ' data-title="' + V.esc(title) + '"' : '') + '>' : shape === 'poster' ? '<span class="card-tt big">' + V.esc(title) + '</span>' : '<span class="ini">' + V.esc(V.initials(title)) + '</span>') + // (3.0.10: one with no poster looks like one whose poster didn't load — core.js: two sorts of empty tile stood side by side)
    '<span class="badges">' + badges + '</span>' + watched + (t === 'live' || t === 'radio' ? (it.no ? '<span class="chno num">' + it.no + '</span>' : '') : '') + bar + '</div>' +
    '<div class="card-meta"><div class="card-t truncate">' + V.esc(title) + '</div>' + (sub ? '<div class="card-s truncate">' + V.esc(sub) + '</div>' : '') + '</div></a>';
};
/**
 * Each minute, on a page left open: channels' cards say what's on now, and how far it is, as the Live TV page does; rows
 * with times in them (events, on later: sec._tick) move on too. (3.0.10: a TV left on Home at eight still said at ten
 * what was on at eight, and a game that had ended was still Live.)
 */
V.cardsMoveOn = function () {
  if (document.hidden) return;
  V.$$('#view a.card[data-nn]').forEach(function (el) {
    var it = V.entry(el.getAttribute('data-k'));
    if (!it) return;
    var now = V.epg.nowNext(it).now, bar = V.$('.bar.live i', el);
    if (String(now ? now.s : 0) === el.getAttribute('data-nn')) { if (bar && now) bar.style.width = V.clamp((Date.now() - now.s) / (now.e - now.s), 0, 1) * 100 + '%'; return; }
    var tmp = document.createElement('div');
    tmp.innerHTML = V.card(it);
    var fresh = tmp.firstElementChild;
    ['.card-meta', '.badges'].forEach(function (q) { var a = V.$(q, el), b = V.$(q, fresh); if (a && b) a.innerHTML = b.innerHTML; });
    var was = V.$('.bar.live', el), is = V.$('.bar.live', fresh);
    if (was) was.parentNode.removeChild(was);
    if (is) V.$('.card-art', el).appendChild(is);
    el.setAttribute('data-nn', fresh.getAttribute('data-nn'));
    el.setAttribute('aria-label', fresh.getAttribute('aria-label'));
  });
  V.$$('#view section.row').forEach(function (sec) { if (sec._tick) sec._tick(); });
};
V.hrefOf = function (it) {
  if (it.t === 'movie' || it.t === 'show') {
    var source = V.librarySource && V.librarySource(it);
    return '#/title/' + encodeURIComponent(it.k) + (source ? '?source=' + encodeURIComponent(source) : '');
  }
  if (it.t === 'episode') return '#/title/' + encodeURIComponent(it.sk || it.k);
  return '#/channel/' + encodeURIComponent(it.k);
};

/** Clicking a card: channels play straight away; titles — those in Continue watching too — open their page, which offers
    Resume (a series: "Resume S1:E3", or the next episode). */
V.cardClick = function (e) {
  var a = e.target.closest('a.card');
  if (!a) return;
  var it = V.entry(a.dataset.k);
  if (!it) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
  if (it.t === 'live' || it.t === 'radio' || a.dataset.play === '1') {
    e.preventDefault();
    var row = a.closest('[data-list]');
    V.play(it, { list: row && row._items && (it.t === 'live' || it.t === 'radio') ? row._items.filter(function (x) { return x.t === it.t; }) : undefined });
  }
};
document.addEventListener('click', function (e) { if (e.target.closest('#view, .dlg')) V.cardClick(e); });
document.addEventListener('contextmenu', function (e) {
  var a = e.target.closest('a.card');
  if (!a) return;
  var it = V.entry(a.dataset.k);
  if (!it) return;
  e.preventDefault();
  V.itemMenu(a, it);
});
// Long press on touch screens opens the same menu.
(function () {
  var t = null, start = null;
  document.addEventListener('touchstart', function (e) {
    var a = e.target.closest('a.card');
    if (!a) return;
    a._long = false; // (a new touch: a long press before it may have had no click after it to clear this — the next tap was swallowed)
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    t = setTimeout(function () { var it = V.entry(a.dataset.k); if (it) { a._long = true; V.itemMenu(a, it); if (navigator.vibrate) navigator.vibrate(15); } }, 550);
  }, { passive: true });
  document.addEventListener('touchmove', function (e) { if (t && start && (Math.abs(e.touches[0].clientX - start.x) > 10 || Math.abs(e.touches[0].clientY - start.y) > 10)) { clearTimeout(t); t = null; } }, { passive: true });
  document.addEventListener('touchend', function () { clearTimeout(t); t = null; }, { passive: true });
  document.addEventListener('click', function (e) { var a = e.target.closest('a.card'); if (a && a._long) { a._long = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
})();

/** A title's or channel's options. opts.onPage: the title's own page, whose buttons already do Play, My List,
 *  Download and Shuffle — the menu then has only what the page doesn't (queue, send, watch together…). */
V.itemMenu = function (anchor, it, opts) {
  opts = opts || {};
  var u = V.unit(it);
  var isCh = it.t === 'live' || it.t === 'radio';
  var items = [
    { header: it.n },
    { label: isCh ? V.t('Watch') : V.progressOf(it.k) && !V.progressOf(it.k).w ? V.t('Resume') : V.t('Play'), icon: 'play', fn: function () { V.play(it); } },
    !isCh ? { label: V.t('Details'), icon: 'info', fn: function () { V.router.go(V.hrefOf(it)); } } : { label: V.t('Programme guide'), icon: 'clock', fn: function () { V.router.go('#/channel/' + encodeURIComponent(it.k)); } },
    isCh ? { label: V.inList('favs', it.k) ? V.t('Remove from favourites') : V.t('Add to favourites'), icon: V.inList('favs', it.k) ? 'heartf' : 'heart', fn: function () { var was = V.inList('favs', it.k); V.toggle('favs', it.k).then(function (on) { if (on === was) return; V.toast(on ? V.t('Added to favourites') : V.t('Removed from favourites')); }); } }
      : { label: V.inList('list', u.k) ? V.t('Remove from My List') : V.t('Add to My List'), icon: V.inList('list', u.k) ? 'check' : 'plus', fn: function () { var was = V.inList('list', u.k); V.toggle('list', u.k).then(function (on) { if (on === was) return; V.toast(on ? V.t('Added to My List') : V.t('Removed from My List')); }); } },
    { label: V.t('Send to someone…'), icon: 'send', area: 'messages', fn: function () { V.shareDialog(it); } },
    S.settings.allowParties ? { label: V.t('Watch together…'), icon: 'party', fn: function () { V.party.startDialog(it); } } : null,
    it.t === 'live' && V.multiview && S.live.length > 1 ? { label: V.t('Add to multiview'), icon: 'grid', area: 'multiview', fn: function () { V.multiview.open(it); } } : null,
    !isCh && S.settings.allowDownloads && it.t !== 'show' ? { label: V.t('Download'), icon: 'download', fn: function () { V.downloads.start(it); } } : null,
    V.sharedLists && V.sharedLists().length ? { label: V.t('Add to a shared list…'), icon: 'stack', fn: function () { V.addToSharedList(u); } } : null,
    { sep: true },
    (V.progressOf(it.k) || (it.sk && Object.keys(S.data.progress).some(function (x) { return S.data.progress[x].sk === it.sk; }))) ? { label: V.t('Remove from Continue Watching'), icon: 'x', fn: function () {
      // For a series: every episode's place, so an earlier episode doesn't take its spot. History is kept.
      var key = it.sk || it.k;
      V.del('/api/history?progress=1&k=' + encodeURIComponent(key)).then(function () {
        Object.keys(S.data.progress).forEach(function (x) { if (x === it.k || x === key || S.data.progress[x].sk === key) delete S.data.progress[x]; });
        V.router.refresh();
      }).catch(V.fail);
    } } : null,
    { label: V.inList('hidden', u.k) ? V.t('Show it again') : V.t('Not interested'), icon: 'eyeoff', fn: function () { var was = V.inList('hidden', u.k); V.toggle('hidden', u.k).then(function (on) { if (on === was) return; V.toast(on ? V.t('Hidden. You won’t be recommended this.') : V.t('It’ll show up again.')); V.router.refresh(); }); } },
  ];
  if (V.itemMenuExtras) V.itemMenuExtras(items, it, isCh);
  if (opts.onPage) {
    var onPage = { play: 1, info: 1, plus: 1, check: 1, download: 1, shuffle: 1 };
    items = items.filter(function (x) { return !x || x.sep || x.header || !onPage[x.icon]; });
    // (No separator first or last, nor two in a row.)
    items = items.filter(function (x) { return x && !(x.area && V.areaOff(x.area)); }).filter(function (x, i, a) { return !(x.sep && (i === 1 || i === a.length - 1 || (a[i - 1] && a[i - 1].sep))); });
    if (items.length <= 1 && !(opts.first && opts.first.filter(Boolean).length)) { V.toast(V.t('Everything for this is on the page')); return; }
  }
  // (A page's own choices that live in its More menu — a title's "Not for me", Download — come first.)
  if (opts.first && opts.first.filter(Boolean).length) Array.prototype.splice.apply(items, [1, 0].concat(opts.first.filter(Boolean), items.length > 1 ? [{ sep: true }] : []));
  V.menu(anchor, items, { align: 'left' });
};

// ---------------------------------------------------------------- rows (horizontal) & grids
/** Dragging a row sideways with the mouse (a finger and a trackpad scroll it by themselves). A press that didn't move
    is still a click on the card. */
V.rowDrag = function (sc) {
  var x0 = 0, left0 = 0, down = false, moved = false;
  var move = function (e) {
    if (!down) return;
    var dx = e.clientX - x0;
    if (!moved && Math.abs(dx) < 6) return;
    if (!moved) { moved = true; sc.classList.add('dragging'); }
    sc.scrollLeft = left0 - dx;
    e.preventDefault();
  };
  var up = function () {
    if (!down) return;
    down = false;
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    if (moved) setTimeout(function () { moved = false; sc.classList.remove('dragging'); }, 0); // (after the click that ends the drag — if there is one: let go outside the row and there isn't)
  };
  sc.addEventListener('mousedown', function (e) {
    if (e.button !== 0 || V.tvMode || sc.scrollWidth <= sc.clientWidth) return;
    down = true; moved = false; x0 = e.clientX; left0 = sc.scrollLeft;
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  // (The click a drag ends with isn't a click on the card under the pointer.)
  sc.addEventListener('click', function (e) { if (moved) { moved = false; e.preventDefault(); e.stopPropagation(); } }, true);
  sc.addEventListener('dragstart', function (e) { e.preventDefault(); });
};
/** A row works out its pages once it's on the page and in view (and again when the window changes size). */
V.rowSeen = (function () {
  var io = null;
  try { if (window.IntersectionObserver) io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting && e.target._where) e.target._where(); }); }, { rootMargin: '200px 0px' }); } catch (e) { io = null; }
  window.addEventListener('resize', V.throttle(function () { V.$$('.row').forEach(function (r) { if (r._where) r._where(); }); }, 200));
  return function (sec) {
    if (io) io.observe(sec);
    else { setTimeout(function () { sec._where(); }, 0); sec.addEventListener('mouseenter', function () { sec._where(); }); }
  };
})();

/** A titled horizontal row. o: { id, title, items, more (href), cardOpts, play, numbered } */
V.row = function (o) {
  if (!o.items || !o.items.length) return null;
  var sec = document.createElement('section');
  sec.className = 'row' + (o.cls ? ' ' + o.cls : '');
  sec.dataset.row = o.id || '';
  sec.setAttribute('aria-label', o.title);
  // (The page buttons: always there on a device with a mouse — see .row-pg in p27.css — with which page of how many.)
  var pager = '<div class="row-pg"><button class="row-pg-b prev" type="button" aria-label="' + V.t('Previous titles in {title}', { title: V.esc(o.title) }) + '" tabindex="-1" disabled>' + V.icon('back') + '</button><span class="row-pg-n" aria-hidden="true"></span><button class="row-pg-b next" type="button" aria-label="' + V.t('More titles in {title}', { title: V.esc(o.title) }) + '" tabindex="-1">' + V.icon('next') + '</button></div>';
  sec.innerHTML = '<div class="row-h"><h2>' + (o.more ? '<a href="' + o.more + '">' + V.esc(o.title) + ' ' + V.icon('next') + '</a>' : V.esc(o.title)) + '</h2>' + (o.extra || '') + pager + '</div>' +
    '<div class="row-wrap"><button class="row-btn prev" aria-label="' + V.t('Scroll left') + '" tabindex="-1">' + V.icon('back') + '</button><div class="row-scroll" data-list></div><button class="row-btn next" aria-label="' + V.t('Scroll right') + '" tabindex="-1">' + V.icon('next') + '</button></div>';
  var sc = V.$('.row-scroll', sec);
  sc._items = o.items;
  var n = 0;
  var batch = function (first) {
    var html = '';
    var end = Math.min(o.items.length, n + (first > 0 ? first : 24));
    for (; n < end; n++) {
      var x = o.items[n];
      var it = x.it || x;
      var co = Object.assign({}, o.cardOpts || {}, x.opts || {});
      if (o.numbered) co.rank = n + 1;
      if (x.next) co.next = true;
      html += V.card(it, co).replace('<a ', '<a ' + (o.play || x.play ? 'data-play="1" ' : ''));
    }
    sc.insertAdjacentHTML('beforeend', html);
  };
  // (Only what a row shows, and two more: Home drew 24 in each of its rows, three in four of them out of sight. The rest
  // come as the row is moved along, or its page button pressed. The width is a poster's, the narrowest: p.css .row-scroll.)
  var rem = parseFloat(document.documentElement.style.fontSize) || 16, ww = window.innerWidth || 1280;
  batch(Math.ceil(ww / Math.min(Math.max(8.2 * rem, 0.13 * ww), 11.5 * rem)) + 2);
  // Where the row is: the first and last page switch their button off, and the header says "2 / 5".
  var pgN = V.$('.row-pg-n', sec), pgPrev = V.$('.row-pg-b.prev', sec), pgNext = V.$('.row-pg-b.next', sec);
  var where = function () {
    var w = sc.clientWidth;
    if (!w) return; // (not on the page yet)
    while (n < o.items.length && sc.scrollWidth < w * 1.2) batch(); // (narrower cards than thought)
    var first = sc.firstElementChild, pad = parseFloat(getComputedStyle(sc).paddingLeft) || 0;
    var gap = first && first.nextElementSibling ? first.nextElementSibling.offsetLeft - first.offsetLeft - first.offsetWidth : 0;
    var step = first ? first.offsetWidth + gap : w, inner = Math.max(step, w - pad * 2);
    var per = Math.max(1, Math.floor((inner + gap) / step)), pages = Math.max(1, Math.ceil(o.items.length / per));
    var atStart = sc.scrollLeft < 8, atEnd = n >= o.items.length && sc.scrollLeft + w > sc.scrollWidth - 8;
    var cur = atStart ? 1 : atEnd ? pages : Math.min(pages, Math.max(1, Math.round(sc.scrollLeft / (per * step)) + 1));
    if (!atEnd && cur === pages && pages > 1) cur = pages - 1;
    if (!atStart && cur === 1 && pages > 1) cur = 2;
    sec.classList.toggle('at-start', atStart);
    sec.classList.toggle('at-end', atEnd);
    sec.classList.toggle('can-page', pages > 1);
    pgN.textContent = cur + ' / ' + pages;
    pgPrev.disabled = atStart; pgNext.disabled = atEnd;
  };
  sec._where = where;
  sec._fill = function (x) { while (n < o.items.length && sc.scrollWidth < x + sc.clientWidth) batch(); }; // (V.router: a row put back where it was)
  sc.addEventListener('scroll', V.throttle(function () {
    if (n < o.items.length && sc.scrollLeft + sc.clientWidth * 2 > sc.scrollWidth) batch();
    where();
  }, 120), { passive: true });
  sec.classList.add('at-start');
  // A page at a time, and always whole cards: forward puts the first card that isn't fully in view at the left edge;
  // back puts the card before the first one in view at the right.
  var page = function (dir) {
    if (dir > 0 && n < o.items.length) batch();
    var kids = sc.children, pad = parseFloat(getComputedStyle(sc).paddingLeft) || 0, box = sc.getBoundingClientRect();
    var from = box.left + pad, to = box.right - pad, target = null, i, r;
    if (dir > 0) {
      for (i = 0; i < kids.length; i++) { r = kids[i].getBoundingClientRect(); if (r.right > to + 2) { target = sc.scrollLeft + r.left - from; break; } }
      if (target === null) target = sc.scrollWidth;
    } else {
      var firstIn = -1;
      for (i = 0; i < kids.length; i++) { r = kids[i].getBoundingClientRect(); if (r.left >= from - 2) { firstIn = i; break; } }
      if (firstIn <= 0) target = 0;
      else {
        var edge = kids[firstIn].getBoundingClientRect().left - (to - from); // (a page's width before the first card in view)
        target = 0;
        for (i = 0; i < firstIn; i++) { r = kids[i].getBoundingClientRect(); if (r.left >= edge - 2) { target = sc.scrollLeft + r.left - from; break; } }
      }
    }
    sc.scrollTo({ left: Math.max(0, target), behavior: V.reduceMotion && V.reduceMotion() ? 'auto' : 'smooth' });
  };
  V.$('.row-btn.prev', sec).onclick = pgPrev.onclick = function () { page(-1); };
  V.$('.row-btn.next', sec).onclick = pgNext.onclick = function () { page(1); };
  V.rowDrag(sc);
  V.rowSeen(sec);
  sc.addEventListener('focusin', function (e) { var a = e.target.closest('.card'); if (a && n < o.items.length && Array.prototype.indexOf.call(sc.children, a) > n - 6) batch(); });
  if (o.track) V.trackImpressions(sc);
  return sec;
};

/** A wrapping grid that renders more as you scroll. */
V.grid = function (host, items, o) {
  o = o || {};
  host.innerHTML = '';
  var g = document.createElement('div');
  g.className = 'grid ' + (o.shape || 'poster');
  g.dataset.list = '';
  g._items = items;
  host.appendChild(g);
  var st = { from: 0, n: 0 };
  var html = function (a, b) { var h = ''; for (; a < b; a++) h += V.card(items[a], typeof o.cardOpts === 'function' ? o.cardOpts(items[a]) : o.cardOpts); return h; };
  var more = function () {
    var end = Math.min(items.length, st.n + (o.batch || 60));
    g.insertAdjacentHTML('beforeend', html(st.n, end));
    st.n = end;
    // (Watched afresh: still near after this, it's told again.)
    io.unobserve(sentinel);
    if (st.n < items.length) io.observe(sentinel);
  };
  // (Drawn as far as card i.)
  g._upTo = function (i) { while (st.n <= i && st.n < items.length) more(); };
  V.farList(g, st, { len: items.length, html: html, more: more });
  var sentinel = document.createElement('div');
  sentinel.className = 'sentinel';
  host.appendChild(sentinel);
  var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) more(); }, { rootMargin: '1200px' });
  more();
  if (!items.length && o.empty) host.innerHTML = '<div class="empty">' + o.empty + '</div>';
  g.addEventListener('focusin', function (e) { var a = e.target.closest('.card'); if (!a) return; if (st.n < items.length && Array.prototype.indexOf.call(g.children, a) > g.children.length - 12) more(); g._near(a); });
  return g;
};
/**
 * A long list drawn around a place far down it, not everything from the top: an empty block as tall as what's before
 * the part drawn stands in for it, and is filled in as it's come near again. (Back to the 5,000th channel, or W pressed
 * on 50,000 films from A to Z, drew all of what's before it at once: seconds on a TV.)
 * st: { from, n } — which are drawn; o: { len, html(a, b), more() }. Gives the list _around(i), _at(i), _first(), _near(el).
 */
V.farList = function (box, st, o) {
  var gap = null, io = null, rh = 0;
  var at = box._at = function (i) { return i < st.from ? null : box.children[i - st.from + (gap ? 1 : 0)] || null; };
  var cols = function () { var a = at(st.from), c = 1, b; if (!a) return 1; while ((b = at(st.from + c)) && b.offsetTop === a.offsetTop) c++; return c; };
  // (How tall a row is, with the space after it: from all the rows drawn.)
  var rowH = function (c) { var r = Math.floor((st.n - 1 - st.from) / c), a = at(st.from), b = r > 0 && at(st.from + r * c); return b ? (b.offsetTop - a.offsetTop) / r : 0; };
  var size = function (c, h) { gap.style.height = Math.max(0, st.from / c * h - (h - at(st.from).offsetHeight)) + 'px'; };
  var earlier = function () {
    if (!gap) return;
    var c = cols(), h = rowH(c) || rh, first = at(st.from), k = Math.min(st.from, Math.ceil(60 / c) * c), y = first.getBoundingClientRect().top;
    gap.insertAdjacentHTML('afterend', o.html(st.from - k, st.from));
    st.from -= k;
    if (!st.from) { io.disconnect(); io = null; box.removeChild(gap); gap = null; } else size(c, h);
    var d = first.getBoundingClientRect().top - y;
    if (Math.abs(d) >= 1) window.scrollBy(0, d); // (what's on screen stays where it is)
  };
  var watch = function () {
    if (io) io.disconnect();
    io = new IntersectionObserver(function (es) {
      if (!es[es.length - 1].isIntersecting || !gap) return;
      // (Gone straight to somewhere in the empty part — the Home key, the scroll bar dragged: drawn around there.)
      var t = gap.getBoundingClientRect(), c = cols();
      if (t.bottom > window.innerHeight * 3 && rh) box._around(Math.max(0, Math.floor(-t.top / rh)) * c); else earlier();
      if (gap && io) { io.unobserve(gap); io.observe(gap); }
    }, { rootMargin: '1200px' });
    io.observe(gap);
  };
  /** Draws what's around entry i. */
  box._around = function (i) {
    var c = cols(), h = rowH(c);
    if (!h) { box._upTo(i + 20); return; }
    var screen = Math.ceil(window.innerHeight / h) * c, start = Math.max(0, Math.floor(i / c) * c - screen);
    if (i >= st.from && start <= st.n) { box._upTo(Math.min(o.len - 1, i + screen)); return; }
    rh = h;
    var tall = at(st.from).offsetHeight;
    box.innerHTML = ''; gap = null;
    st.from = st.n = start;
    if (start) {
      gap = document.createElement('div');
      gap.className = 'list-gap';
      gap.setAttribute('aria-hidden', 'true');
      gap.style.gridColumn = '1 / -1'; gap.style.flex = 'none'; gap.style.width = '100%'; // (a grid; a column; and where there's no grid, lines of cards)
      gap.style.height = Math.max(0, start / c * h - (h - tall)) + 'px';
      box.style.overflowAnchor = 'none'; // (kept in place above, not by the browser as well)
      box.appendChild(gap);
    }
    o.more();
    box._upTo(Math.min(o.len - 1, i + screen));
    if (gap) watch(); else if (io) { io.disconnect(); io = null; }
  };
  /** The first entry in view: { i, y } — y, where its top is on the screen. */
  box._first = function () {
    var a = st.from, b = st.n - 1;
    if (b < a) return null;
    while (a < b) { var m = (a + b) >> 1; if (at(m).getBoundingClientRect().bottom > 0) b = m; else a = m + 1; }
    return { i: a, y: at(a).getBoundingClientRect().top };
  };
  // (The remote going up quicker than the space is filled in.)
  box._near = function (el) { if (gap && Array.prototype.indexOf.call(box.children, el) <= cols() * 2) earlier(); };
};

/** Counts how often recommended titles are shown without being opened (so they can make way for others). */
V.trackImpressions = function (el) {
  if (!window.IntersectionObserver) return;
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting && e.target.dataset.k && !e.target._seen) { e.target._seen = true; V.impression(e.target.dataset.k); } });
  }, { threshold: 0.8 });
  var watch = function () { V.$$('.card', el).forEach(function (c) { if (!c._obs) { c._obs = true; io.observe(c); } }); };
  watch();
  new MutationObserver(watch).observe(el, { childList: true });
};

// ---------------------------------------------------------------- page helpers
/**
 * What a page (or its main part) says when it couldn't be loaded, with a way to try again. (3.0.10: only the reason was
 * there, in red, on a page with nothing else: one had to know to go away and come back. main.js's loadFailed still finds
 * it, and draws the page again by itself when the server is back.)
 */
V.failed = function (e) { return '<p class="err">' + V.esc(V.tm(e.message)) + ' <button type="button" class="btn sm" data-page-again>' + V.t('Try again') + '</button></p>'; };
document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('[data-page-again]')) V.router.refresh(); });
V.pageHead = function (title, extra) { return '<header class="page-h"><h1>' + V.esc(title) + '</h1>' + (extra || '') + '</header>'; };
V.chips = function (list, current, attr) {
  return '<div class="chips" role="toolbar">' + list.map(function (c) { return '<button class="chip' + (c.v === current ? ' on' : '') + '" data-' + attr + '="' + V.esc(c.v) + '" aria-pressed="' + (c.v === current) + '">' + V.esc(c.l) + (c.n !== undefined ? ' <small>' + c.n + '</small>' : '') + '</button>'; }).join('') + '</div>';
};
// (icon, 3.0.10: what the page is about. A television stood over "No downloads" and "No bookmarks yet" too.)
V.empty = function (title, text, action, icon) {
  return '<div class="empty">' + V.icon(icon || 'tv', 'empty-i') + '<h2>' + V.esc(title) + '</h2>' + (text ? '<p>' + text + '</p>' : '') + (action || '') + '</div>';
};

// ---------------------------------------------------------------- sharing
V.shareDialog = function (it, opts) {
  opts = opts || {};
  if (V.areaOff('messages')) { V.toast(V.t('Messages are switched off on this server.')); return Promise.resolve(); }
  // (3.0.10: opened at once, the people in it once they're known: with a busy server nothing at all happened for seconds,
  // and a second press opened a second one.)
  var pos = opts.pos || 0;
  return V.dialog({
    title: V.t('Send “{n}”', { n: it.n }),
    body: '<div class="pick-people" tabindex="-1" autofocus><div class="spinner" role="progressbar" aria-label="' + V.t('Loading') + '"></div></div>' +
      '<label class="field"><span>' + V.t('Message (optional)') + '</span><textarea class="input" rows="2" data-msg maxlength="2000" placeholder="' + V.t('You have to watch this!') + '"></textarea></label>' +
      (pos ? '<label class="check"><input type="checkbox" data-pos checked><span>' + V.t('Start at {pos}', { pos: V.fmtDur(pos) }) + '</span></label>' : ''),
    actions: [{ label: V.t('Cancel') }, { label: V.t('Send'), primary: true, fn: function (d) {
      var to = V.$$('.person input:checked', d).map(function (x) { return x.value; });
      if (!to.length) { V.toast(V.t('Pick who to send it to'), { error: true }); return false; }
      if (to.indexOf('all') >= 0) to = ['all'];
      var text = V.$('[data-msg]', d).value;
      var usePos = V.$('[data-pos]', d) && V.$('[data-pos]', d).checked;
      return Promise.all(to.map(function (id) { return V.api('/api/messages', { body: { to: id, text: text, item: { k: it.k, sk: it.sk || undefined, n: it.n, t: it.t, i: it.i || (V.showOf(it) || {}).i || '', pos: usePos ? pos : 0 } } }); })).then(function () { V.toast(V.t('Sent')); });
    } }],
    onOpen: function (d, finish) {
      var send = V.$('.dlg-f .primary', d);
      if (send) send.disabled = true;
      V.api('/api/social').then(function (soc) {
        var others = soc.profiles.filter(function (p) { return p.id !== S.profile.id; });
        if (!others.length) { finish(); V.toast(V.t('There’s nobody else to send it to yet. Add more profiles first.')); return; }
        V.$('.pick-people', d).innerHTML = [{ id: 'all', name: V.t('Everyone'), all: true }].concat(others).map(function (p) { return '<label class="person"><input type="checkbox" value="' + p.id + '">' + (p.all ? '<span class="avatar sm all">' + V.icon('users') + '</span>' : V.avatar(p.avatar, 'sm')) + '<span>' + V.esc(p.name) + '</span></label>'; }).join('');
        if (send) send.disabled = false;
        // (A remote goes on from the first name; a message begun meanwhile isn't interrupted.)
        if (!V.$('[data-msg]', d).value) V.$('.person input', d).focus({ preventScroll: true });
      }).catch(function (e) { finish(); V.fail(e); });
    },
  });
};

// ---------------------------------------------------------------- shared watchlists
V.sharedLists = function () { return S.sharedLists || []; };
V.loadSharedLists = function () { return V.api('/api/social').then(function (s) { S.sharedLists = s.lists; S.socialCache = s; S.unread = s.unread; V.updateUnread(); return s; }); };
V.addToSharedList = function (it) {
  var lists = V.sharedLists();
  V.dialog({
    title: V.t('Add to a shared list'),
    body: '<div class="pick-list">' + lists.map(function (l) { var has = l.items.some(function (x) { return x.k === it.k; }); return '<button class="btn block" data-l="' + l.id + '"' + (has ? ' disabled' : '') + '>' + V.esc(l.name) + (has ? ' ' + V.t('· already there') : '') + '</button>'; }).join('') + '</div>' +
      '<button class="btn block ghost" data-new>' + V.icon('plus') + ' ' + V.t('New shared list') + '</button>',
    onOpen: function (d, finish) {
      d.addEventListener('click', function (e) {
        var b = e.target.closest('[data-l]');
        if (b) V.put('/api/lists/' + b.dataset.l, { add: { k: it.k } }).then(function () { V.toast(V.t('Added')); V.loadSharedLists(); finish(); }).catch(V.fail);
        if (e.target.closest('[data-new]')) V.prompt(V.t('Name the shared list'), { placeholder: V.t('Movie night'), max: 60 }).then(function (n) { if (!n) return; V.api('/api/lists', { body: { name: n } }).then(function (l) { return V.put('/api/lists/' + l.id, { add: { k: it.k } }); }).then(function () { V.toast(V.t('Added')); V.loadSharedLists(); finish(); }).catch(V.fail); });
      });
    },
  });
};
