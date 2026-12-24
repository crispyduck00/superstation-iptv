/* Browsing: Movies, Series, Live TV, Radio and a channel's own page. */
'use strict';

// (One collator for every comparison: localeCompare makes one each time, which takes seconds over 100,000 titles on a TV.)
var nameCmp = (function () { try { var c = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }); return function (x, y) { return c.compare(x, y); }; } catch (e) { return function (x, y) { return String(x).localeCompare(y); }; } })();
V.nameCmp = nameCmp;
// A–Z by a key worked out once per title (plain letters, numbers padded so "2" comes before "10"), the collator only
// for ties: comparing keys is many times quicker than the collator over 50,000 titles.
var NONASCII = /[^\x00-\x7f]/, DIGIT = /\d/;
var azKey = function (n) {
  n = String(n || '');
  var k = NONASCII.test(n) ? V.norm(n) : n.toLowerCase();
  return DIGIT.test(k) ? k.replace(/\d+/g, function (d) { return d.length >= 10 ? d : ('0000000000' + d).slice(-10); }) : k;
};
var azSort = function (items, desc) {
  var keys = new Array(items.length), ix = new Array(items.length);
  for (var i = 0; i < items.length; i++) { keys[i] = azKey(items[i].n); ix[i] = i; }
  ix.sort(function (p, q) { var a = keys[p], b = keys[q], c = a < b ? -1 : a > b ? 1 : nameCmp(items[p].n, items[q].n); return (desc ? -c : c) || p - q; });
  var out = new Array(items.length);
  for (var j = 0; j < ix.length; j++) out[j] = items[ix[j]];
  return out;
};
/**
 * Highest first by a whole number each title carries (when it was added, its year), ties as they were: the number and
 * the title's place packed into one, sorted as plain numbers. Comparing the titles themselves reads that number from
 * them a million and more times, and no two titles are made alike (some have a year, a rating, a picture…), which is
 * slow to read: opening All movies held a TV up for half a second. Null when a value doesn't fit: the usual way.
 */
var numSort = function (items, field) {
  var n = items.length, P = 2097152; // (2^21 places and 2^32 values: 53 bits, what a number holds exactly)
  if (n < 500 || n > P || typeof Float64Array === 'undefined' || !Float64Array.prototype.sort) return null;
  var ks = new Float64Array(n), out = new Array(n);
  for (var i = 0; i < n; i++) {
    var v = items[i][field] || 0;
    if (typeof v !== 'number' || v < 0 || v >= 4294967296 || v !== Math.floor(v)) return null;
    ks[i] = (4294967295 - v) * P + i;
  }
  ks.sort();
  for (var j = 0; j < n; j++) out[j] = items[ks[j] % P];
  return out;
};
V.sortItems = function (items, sort) {
  if (sort === 'az' || sort === 'za') return azSort(items, sort === 'za');
  var fast = sort === 'new' ? numSort(items, 'ad') : sort === 'year' ? numSort(items, 'y') : null;
  if (fast) return fast;
  var a = items.slice();
  if (sort === 'new') a.sort(function (x, y) { return (y.ad || 0) - (x.ad || 0); });
  else if (sort === 'year') a.sort(function (x, y) { return (y.y || 0) - (x.y || 0); });
  else if (sort === 'rating') a.sort(function (x, y) { return (y.r || 0) - (x.r || 0); });
  // (3.0.0, with an MDBList key: IMDb's rating, and Rotten Tomatoes' critics — titles without one last.)
  else if (sort === 'imdb') a.sort(function (x, y) { return (y.ri || 0) - (x.ri || 0) || (y.r || 0) - (x.r || 0); });
  else if (sort === 'rt') a.sort(function (x, y) { return (y.rtm >= 0 ? y.rtm : -1) - (x.rtm >= 0 ? x.rtm : -1) || (y.ri || 0) - (x.ri || 0); });
  // (How popular worldwide — TMDB's measure — then rating, then newest.)
  else if (sort === 'pop') a.sort(function (x, y) { return (y.pp || 0) - (x.pp || 0) || (y.r || 0) - (x.r || 0) || (y.ad || 0) - (x.ad || 0); });
  else if (sort === 'num') a.sort(function (x, y) { return (x.no || 0) - (y.no || 0); });
  else if (sort === 'genre') a.sort(function (x, y) { var gx = (x.gn && x.gn[0]) || '\uffff', gy = (y.gn && y.gn[0]) || '\uffff'; return nameCmp(gx, gy) || nameCmp(x.n, y.n); });
  return a;
};

// What a Movies / Series page works out from the whole catalogue, kept until the catalogue changes: going back to the
// page, or changing a filter, doesn't sort 50,000 titles again.
var browseMemo = { stamp: -1, m: {} };
V.browseMemo = function (key, fn) {
  if (browseMemo.stamp !== S.catalogStamp) browseMemo = { stamp: S.catalogStamp, m: {} };
  var m = browseMemo.m;
  if (!(key in m)) m[key] = fn();
  return m[key];
};

// Movies and Series: the categories in a list down the side (as on Live TV), the titles of the one chosen beside it,
// with the filters that are on shown as chips, a sort, and letters to jump to when it's A–Z. On a phone the list is
// a button at the top that opens it.

/** "For you": what's in progress, My List, recommendations and what hasn't been watched yet — this profile's own. */
var forYouGroups = function (type) {
  var only = function (list) {
    var seen = new Set(), out = [];
    list.forEach(function (x) { if (x && x.t === 'episode') x = V.showOf(x); if (x && x.t === type && !seen.has(x.k) && !V.inList('hidden', x.k)) { seen.add(x.k); out.push(x); } });
    return out;
  };
  return [
    { v: '__cw', l: V.t('Continue watching'), empty: V.t('Nothing started yet.'), items: function () { return only(V.continueWatching().map(function (c) { return c.it; })); } },
    { v: '__list', l: V.t('My List'), empty: V.t('Nothing in My List yet.'), items: function () { return only(V.myListOrdered ? V.myListOrdered() : (S.data.list || []).map(V.entry)); } },
    { v: '__recs', l: V.t('Recommended'), empty: V.t('Recommendations come once something has been watched.'), items: function () {
      var r = S.recs || {}, keys = (r.top || []).slice();
      (r.rows || []).forEach(function (row) { keys = keys.concat(row.keys || []); });
      return only(keys.map(V.entry));
    } },
    { v: '__unw', l: V.t('Not watched yet'), empty: V.t('You’ve started everything here.'), items: function () {
      var d = S.data || {}, prog = d.progress || {}, hist = d.history || [];
      return V.browseMemo('unw|' + type + '|' + Object.keys(prog).length + '|' + hist.length + '|' + (hist[0] ? hist[0].at : 0), function () {
        var seen = new Set(), k;
        for (k in prog) { seen.add(k); if (prog[k].sk) seen.add(prog[k].sk); }
        hist.forEach(function (h) { seen.add(h.k); if (h.sk) seen.add(h.sk); });
        return (type === 'movie' ? S.movies : S.shows).filter(function (x) { return !seen.has(x.k); });
      });
    } },
  ];
};
// (Kinds of category shown open; the rest are one line each until opened — there can be hundreds of studios.)
var LIB_OPEN = { top: 1, net: 1, genre: 1, prov: 1 };
var LIB_FIRST = { net: 6, genre: 8 }; // (open kinds with many: the biggest few, then "All 84")
var LETTERS = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

// A filtered grid carries its source to the title, never to an unrelated recommendation.
V.librarySource = function (it) {
  var hash = location.hash || '', i = hash.indexOf('?');
  if (i < 0) return '';
  var path = hash.slice(0, i);
  if (path !== '#/movies' && path !== '#/series' &&
      (!it || path !== '#/title/' + encodeURIComponent(it.sk || it.k))) return '';
  return new URLSearchParams(hash.slice(i + 1)).get('source') || '';
};

function sourceOptions(lists, source) {
  var options = [['', V.t('All sources')]];
  if (lists.some(function (l) { return l.local; })) options.push(['@local', V.t('Local media')]);
  lists.forEach(function (l) { options.push([l.id, l.name]); });
  if (source && !options.some(function (o) { return o[0] === source; })) options.push([source, V.t('Source unavailable')]);
  return options.map(function (o) {
    return '<option value="' + V.esc(o[0]) + '"' + (o[0] === source ? ' selected' : '') + '>' + V.esc(o[1]) + '</option>';
  }).join('');
}

function vodPage(view, r, type, title, library) {
  var source = r.q.get('source') || '';
  if (source && !library) {
    var hash = location.hash;
    view.innerHTML = '<div class="spinner"></div>';
    V.api('/api/library-sources?type=' + type + '&source=' + encodeURIComponent(source)).then(function (data) {
      if (hash === location.hash) vodPage(view, r, type, title, data);
    }, function (e) {
      if (hash === location.hash) view.innerHTML = V.empty(V.t('Source unavailable'), V.esc(V.tm(e.message)), '<a class="btn" href="#/' + r.name + '">' + V.t('Clear filters') + '</a>');
    });
    return;
  }
  var keys = library ? new Set(library.keys) : null;
  var matches = function (it) { return keys.has(it.k); };
  var all = type === 'movie' ? S.movies : S.shows;
  var noun = (type === 'movie' ? V.t('Movies') : V.t('Series')).toLowerCase(), noun1 = type === 'movie' ? 'movie' : 'series', nounN = type === 'movie' ? 'movies' : 'series'; // (noun: in the app's language — "All movies", "No series are…")
  var g = r.q.get('g') || '';
  var genre = r.q.get('genre') || '';
  // (With smarter categories a genre is one of their genre categories — "g:comedy" — so a filter, the Genres list and a
  // title's genre all mean the same titles. A plain name from an older link becomes its category.)
  if (genre && genre.indexOf('g:') !== 0 && V.smart && V.smart.genreIdOf && V.smart.genreIdOf(genre)) genre = V.smart.genreIdOf(genre);
  var sGenre = genre.indexOf('g:') === 0;
  var genreOk = function (x) { return !genre || (sGenre ? V.inGroup(x, genre) : (x.gn || []).indexOf(genre) >= 0); };
  var sort = r.q.get('sort') || (V.ls.get('sort.' + type) || 'default');
  if ((sort === 'imdb' || sort === 'rt') && !S.settings.mdblistLibrary) sort = 'default'; // (a saved IMDb / RT sort, once those aren't offered)
  var smart = V.smart && V.smart.on();
  var groups = V.groupList(type);
  if (keys) groups = groups.map(function (group) {
    return Object.assign({}, group, { items: group.items.filter(matches) });
  }).filter(function (group) { return group.items.length || group.name === g; });
  var mine = forYouGroups(type);
  var mineCur = mine.filter(function (x) { return x.v === g; })[0] || null;
  var chart = g.indexOf('tr:') === 0; // (TMDB's charts: in their own order)
  var curGroup = groups.filter(function (x) { return x.name === g; })[0] || null;
  var hidden = new Set(S.data.hidden);
  var dec = r.q.get('dec') || '', minR = +(r.q.get('rmin') || 0), maxLen = +(r.q.get('len') || 0);
  // 2.9: the page opens on rows (what you're in the middle of, My List, picks, the biggest categories), each with
  // "See all"; "All movies" (?all=1), a category, a filter or a sort is the grid of every title, as before.
  var landing = !source && !g && !genre && !dec && !minR && !maxLen && !r.q.get('sort') && !r.q.get('all');
  var decOk = function (x) {
    if (!dec) return true;
    if (!x.y) return false;
    if (dec === 'new') return x.y >= new Date().getFullYear() - 1;
    if (dec === 'old') return x.y < 1970;
    var d = +dec; return x.y >= d && x.y < d + 10;
  };
  var lenOk = function (x) { if (!maxLen || type !== 'movie') return true; if (!x.d) return false; return maxLen > 0 ? x.d <= maxLen * 60 : x.d >= -maxLen * 60; };
  // (Sorted once, then filtered: the same order as filtering first, as the sorts keep ties in catalogue order.)
  // (Suggested: a chart's own order, and For you's; with smarter categories, what's popular worldwide first; otherwise A–Z.)
  var sortBy = sort === 'default' ? (chart || mineCur ? 'rank' : g || genre ? (smart ? 'pop' : 'az') : 'new') : sort;
  var base = mineCur ? mineCur.items() : g ? V.groupItems(type, g) : genre ? (sGenre ? V.groupItems(type, genre) : (S.genres.get(genre) || []).filter(function (x) { return x.t === type; })) : all;
  // (The page of rows shows none of these in order: it's not sorted for that — a third of a second on a TV, for nothing.)
  var sorted = landing ? base : mineCur ? (sortBy === 'rank' ? base : V.sortItems(base, sortBy)) : V.browseMemo('sort|' + type + '|' + g + '|' + genre + '|' + sortBy + (chart ? '|' + V.smart.trendAt() : ''), function () { return sortBy === 'rank' ? base : V.sortItems(base, sortBy); });
  var inCat = sorted.filter(function (x) { return (!keys || matches(x)) && !hidden.has(x.k) && (!g || mineCur || V.inGroup(x, g)); });
  var items = !genre && !dec && !minR && !maxLen ? inCat : inCat.filter(function (x) { return genreOk(x) && decOk(x) && (!minR || (x.r || 0) >= minR) && lenOk(x); });
  if (chart && V.smart) V.smart.loadTrend();
  if (g === '__recs' && !S.recs && V.loadRecs) V.loadRecs().then(function () { if (S.recs && document.body.dataset.page === r.name && new URLSearchParams(location.hash.split('?')[1] || '').get('g') === '__recs') V.router.refresh(); });
  var setQ = function (k, v) { var q = new URLSearchParams(r.q); if (v) q.set(k, v); else q.delete(k); V.router.go('#/' + r.name + (q.toString() ? '?' + q : ''), true); };
  var hrefG = function (v) { var q = new URLSearchParams(); if (source) q.set('source', source); if (v) q.set('g', v); var s2 = r.q.get('sort'); if (s2) q.set('sort', s2); return '#/' + r.name + (q.toString() ? '?' + q : ''); };
  // Categories chosen lately (the phone's quick picks).
  var recentKey = 'libRecent.' + type, recent = V.ls.get(recentKey, []) || [];
  if (g && recent[0] !== g) { recent = [g].concat(recent.filter(function (x) { return x !== g; })).slice(0, 6); V.ls.set(recentKey, recent); }

  // ---- the list of categories
  var item = function (v, label, n) {
    var on = v === g;
    return '<a class="grp lib-i' + (on ? ' on' : '') + '" href="' + hrefG(v) + '"' + (on ? ' aria-current="page"' : '') + '><span class="truncate">' + V.esc(label) + '</span>' + (n !== undefined && n !== '' ? '<small>' + (typeof n === 'number' ? n.toLocaleString(V.locale) : n) + '</small>' : '') + '</a>';
  };
  var kinds = [], byKind = {};
  groups.forEach(function (x) { var k = x.kind || 'prov'; if (!byKind[k]) { byKind[k] = []; kinds.push(k); } byKind[k].push(x); });
  var kindName = function (k) { return smart ? V.smart.kindName(k) || V.t('More') : V.t('Categories'); };
  var open = V.ls.get('libOpen.' + type, {}) || {};
  var mineN = mine.map(function (x) { return x.v === '__recs' && !S.recs ? '' : keys ? x.items().filter(matches).length : x.items().length; });
  var kindHtml = function (k) {
      var list = byKind[k], has = curGroup && (curGroup.kind || 'prov') === k;
      var isOpen = open[k] !== undefined ? !!open[k] : !!(LIB_OPEN[k] || has);
      var first = LIB_FIRST[k], full = open[k + '+'] || has && first && list.slice().sort(function (a, b) { return b.items.length - a.items.length; }).slice(0, first).indexOf(curGroup) < 0;
      var shown = isOpen ? (first && !full && list.length > first + 2 ? list.slice().sort(function (a, b) { return b.items.length - a.items.length; }).slice(0, first) : list) : [];
      return '<div class="lib-kind" data-kind="' + V.esc(k) + '"><button type="button" class="grp-h lib-kh" aria-expanded="' + isOpen + '" data-kind-t="' + V.esc(k) + '"><span>' + V.esc(kindName(k)) + '</span><small>' + list.length + '</small>' + V.icon('next', 'lib-chev') + '</button>' +
        (isOpen ? shown.map(function (x) { return item(x.name, x.label, x.items.length); }).join('') + (shown.length < list.length ? '<button type="button" class="grp lib-all" data-all="' + V.esc(k) + '"><span>' + V.t('All {count}', { count: list.length }) + '</span></button>' : '') : '') + '</div>';
  };
  var rail = item('', V.t('All {noun}', { noun: noun }), keys ? all.filter(matches).length : all.length) +
    '<div class="grp-h">' + V.t('For you') + '</div>' + mine.map(function (x, i) { return item(x.v, x.l, mineN[i]); }).join('') +
    kinds.map(kindHtml).join('');

  // ---- what's chosen, and the filters on it
  var genreLabel = sGenre ? V.smart.label(genre, type) : genre;
  var label = mineCur ? mineCur.l : curGroup ? curGroup.label : g ? (V.smart && V.smart.isId(g) ? V.smart.label(g, type) : g) : genre ? genreLabel : V.t('All {noun}', { noun: noun });
  var crumb = mineCur ? V.t('For you') : curGroup ? kindName(curGroup.kind || 'prov') : genre ? V.t('Genre') : '';
  // The genres to filter by, with how many of this category's titles are in each: the smarter genre categories when
  // they're on, otherwise the genre names the titles carry.
  // (A For you category — My List, picks, in progress — changes without the catalogue changing, and can swap one title
  // for another at the same count: its genres are counted afresh each time, from its own titles, not remembered.)
  var genresOf = function () {
    var out = [];
    if (smart) {
      var n = {};
      for (var i = 0; i < inCat.length; i++) { var sc = inCat[i].sc || []; for (var j = 0; j < sc.length; j++) if (sc[j].indexOf('g:') === 0) n[sc[j]] = (n[sc[j]] || 0) + 1; }
      groups.forEach(function (x) { if (x.kind === 'genre' && n[x.name] && x.name !== g) out.push({ name: x.name, label: x.label, n: n[x.name] }); });
    } else if (mineCur || source) {
      var gc = {};
      for (var k = 0; k < inCat.length; k++) { var gn = inCat[k].gn || []; for (var m = 0; m < gn.length; m++) gc[gn[m]] = (gc[gn[m]] || 0) + 1; }
      Object.keys(gc).forEach(function (name) { out.push({ name: name, label: name, n: gc[name] }); });
    } else {
      S.genres.forEach(function (list, name) { var c = 0; for (var i = 0; i < list.length; i++) if (list[i].t === type && (!g || g.indexOf('__') === 0 || V.inGroup(list[i], g))) c++; if (c >= 1) out.push({ name: name, label: name, n: c }); });
    }
    return out.sort(function (a, b) { return a.label.localeCompare(b.label); });
  };
  var genres = mineCur || source ? genresOf() : V.browseMemo('genres|' + type + '|' + g + '|' + smart + '|' + inCat.length, genresOf);
  var DEC = [['', V.t('Any year')], ['new', V.t('Last 2 years')], ['2020', '2020s'], ['2010', '2010s'], ['2000', '2000s'], ['1990', '1990s'], ['1980', '1980s'], ['1970', '1970s'], ['old', V.t('Before 1970')]];
  var RAT = [['', V.t('Any rating')], ['6', '★ 6+'], ['7', '★ 7+'], ['8', '★ 8+']];
  var LEN = [['', V.t('Any length')], ['90', V.t('Under 1½ hours')], ['100', V.t('Under 1 h 40')], ['120', V.t('Under 2 hours')], ['-150', V.t('Long (2½ h+)')]];
  var nameOf = function (list, v) { var o = list.filter(function (x) { return x[0] === String(v || ''); })[0]; return o ? o[1] : v; };
  var chips = [];
  if (genre) chips.push(['genre', V.t('Genre: {genreLabel}', { genreLabel: genreLabel })]);
  if (dec) chips.push(['dec', nameOf(DEC, dec)]);
  if (minR) chips.push(['rmin', nameOf(RAT, minR)]);
  if (maxLen && type === 'movie') chips.push(['len', nameOf(LEN, maxLen)]);
  var filtered = genre || dec || minR || maxLen;
  var SORTS = [['default', chart ? V.t('Chart order') : mineCur ? V.t('Their own order') : V.t('Suggested')], ['pop', V.t('Popular worldwide')], ['new', V.t('Newest here')], ['az', 'A–Z'], ['za', 'Z–A'], ['year', V.t('Release year')], ['rating', V.t('Rating')], ['genre', V.t('Genre')]].concat(S.settings.mdblistLibrary ? [['imdb', V.t('IMDb rating')], ['rt', 'Rotten Tomatoes']] : []);
  var az = sortBy === 'az' || sortBy === 'za';
  var canPin = g && !mineCur;
  // The categories (2.9): one strip of chips under the title — Featured, All, your own (in progress, My List…), the
  // ones chosen lately — and "More categories", which opens the full list with its search (a sheet on a phone, a
  // panel elsewhere). No list down the side: the titles get the width.
  var labelOf = function (x) {
    var m = mine.filter(function (y) { return y.v === x; })[0], gg = groups.filter(function (y) { return y.name === x; })[0];
    return m ? m.l : gg ? gg.label : V.smart && V.smart.isId(x) ? V.smart.label(x, type) : x;
  };
  var chipLink = function (href, l, on, n) { return '<a class="chip lib-c' + (on ? ' on' : '') + '" href="' + href + '"' + (on ? ' aria-current="page"' : '') + '>' + V.esc(l) + (n ? ' <small>' + n.toLocaleString(V.locale) + '</small>' : '') + '</a>'; };
  var allHref = (function () { var q = new URLSearchParams(); if (source) q.set('source', source); q.set('all', '1'); var s2 = r.q.get('sort'); if (s2) q.set('sort', s2); return '#/' + r.name + '?' + q; })();
  var listed = {};
  var catChips = chipLink('#/' + r.name, V.t('Featured'), landing) + chipLink(allHref, V.t('All {noun}', { noun: noun }), !landing && !g && !genre, 0) +
    mine.map(function (x, i) { listed[x.v] = 1; return mineN[i] ? chipLink(hrefG(x.v), x.l, x.v === g) : ''; }).join('') +
    recent.filter(function (x) { return !listed[x]; }).slice(0, 3).map(function (x) { listed[x] = 1; return chipLink(hrefG(x), labelOf(x), x === g); }).join('') +
    (g && !listed[g] ? chipLink(hrefG(g), label, true) : '') +
    '<button type="button" class="chip lib-more" data-cats aria-haspopup="dialog">' + V.icon('stack') + ' ' + V.t('More categories') + '</button>';
  var catBtn = '<div class="lib-chips" role="group" aria-label="' + V.t('{title} categories', { title: V.esc(title) }) + '">' + catChips + '</div>';
  view.innerHTML = '<div class="lib" data-type="' + type + '">' +
    '<nav class="lib-side groups" aria-label="' + V.t('{title} categories', { title: V.esc(title) }) + '"><label class="lib-find">' + V.icon('search') + '<input type="search" class="input" data-cat-find placeholder="' + V.t('Find a category') + '" aria-label="' + V.t('Find a category') + '"></label><div class="lib-list">' + rail + '</div></nav>' +
    '<div class="lib-main">' +
    '<header class="lib-h"><h1>' + V.esc(landing ? title : label) + '</h1><span class="lib-count dim">' + (landing ? V.plural(all.length, noun1, nounN) : filtered ? V.t('{count} of {count2}', { count: items.length.toLocaleString(V.locale), count2: V.plural(inCat.length, noun1, nounN) }) : V.plural(items.length, noun1, nounN)) + '</span></header>' + catBtn +
    '<div class="lib-tools">' + chips.map(function (c) { return '<button type="button" class="chip on lib-chip" data-unf="' + c[0] + '" aria-label="' + V.t('Remove filter: {c}', { c: V.esc(c[1]) }) + '">' + V.esc(c[1]) + V.icon('x') + '</button>'; }).join('') +
    '<label class="lib-sort lib-source"' + (library ? '' : ' hidden') + '><span aria-hidden="true">' + V.t('Source') + '</span><select class="input" data-f="source" aria-label="' + V.t('Source') + '">' + (library ? sourceOptions(library.lists, source) : '') + '</select></label>' +
    '<button type="button" class="chip lib-addf" data-addf>' + V.icon('plus') + ' ' + V.t('Filter') + '</button>' + (filtered || source ? '<button type="button" class="linkish" data-clear-f>' + V.t('Clear filters') + '</button>' : '') + '<span class="sp"></span>' +
    '<label class="lib-sort"><span aria-hidden="true">' + V.t('Sort') + '</span><select class="input" data-f="sort" aria-label="' + V.t('Sort') + '">' + SORTS.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === sort ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
    (canPin ? '<button class="btn sm" data-pin-g>' + V.icon('pin') + ' ' + V.t('Pin to Home') + '</button>' : '') +
    '<a class="btn sm lib-trailers" href="#/trailers?t=' + (type === 'show' ? 'show' : 'movie') + '">' + V.icon('film') + ' ' + V.t('Trailers') + '</a></div>' +
    '<div class="lib-body"><div class="grid-host"></div>' + (az && items.length > 30 ? '<nav class="lib-az" aria-label="' + V.t('Jump to a letter') + '"></nav>' : '') + '</div></div></div>';

  // ---- the list: finding a category, opening a kind, "All 84"
  var side = V.$('.lib-side', view);
  var saveOpen = function (k, v) { open[k] = v; V.ls.set('libOpen.' + type, open); };
  // Opening or closing a kind, or "All 84": that kind drawn again where it is (the focus stays on it).
  var kindClick = function (e) {
    var kh = e.target.closest('[data-kind-t]'), al = e.target.closest('[data-all]');
    if (!kh && !al) return;
    var k = kh ? kh.dataset.kindT : al.dataset.all;
    if (kh) saveOpen(k, kh.getAttribute('aria-expanded') !== 'true'); else saveOpen(k + '+', true);
    var box = (kh || al).closest('.lib-kind'), tmp = document.createElement('div');
    tmp.innerHTML = kindHtml(k);
    box.parentNode.replaceChild(tmp.firstChild, box);
    var again = V.$('[data-kind="' + k + '"]', e.currentTarget);
    var f = again && (al ? V.$$('.lib-i', again)[LIB_FIRST[k] || 0] : V.$('[data-kind-t]', again));
    if (f) f.focus();
  };
  side.addEventListener('click', kindClick);
  var findIn = function (box, q) {
    q = V.norm ? V.norm(q) : q.toLowerCase();
    // (Every category of every kind is searched, opened or not.)
    var html = mine.map(function (x) { return { name: x.v, label: x.l }; }).concat(groups).filter(function (x) { return (V.norm ? V.norm(x.label) : x.label.toLowerCase()).indexOf(q) >= 0; }).slice(0, 80).map(function (x) { return item(x.name, x.label, x.items ? x.items.length : ''); }).join('');
    var res = V.$('.lib-found', box);
    if (!res) { res = document.createElement('div'); res.className = 'lib-found'; var ll = V.$('.lib-list', box); ll.parentNode.insertBefore(res, ll); }
    res.innerHTML = html || '<p class="dim small">' + V.t('No category by that name.') + '</p>';
  };
  var wireFind = function (box) {
    var inp = V.$('[data-cat-find]', box);
    if (!inp) return;
    inp.addEventListener('input', V.debounce(function () {
      var q = inp.value.trim(), list = V.$('.lib-list', box);
      list.hidden = !!q;
      var res = V.$('.lib-found', box);
      if (!q) { if (res) res.remove(); return; }
      findIn(box, q);
    }, 120));
  };
  wireFind(side);

  // ---- the phone's button: the same list in a sheet
  var cb = V.$('[data-cats]', view);
  cb.onclick = function () {
    V.dialog({ title: V.t('Categories'), cls: 'lib-sheet', body: '<label class="lib-find">' + V.icon('search') + '<input type="search" class="input" data-cat-find placeholder="' + V.t('Find a category') + '" aria-label="' + V.t('Find a category') + '"></label><div class="lib-list">' + rail.replace('aria-current="page"', 'aria-current="page" autofocus') + '</div>',
      onOpen: function (d) {
        wireFind(d);
        d.addEventListener('click', kindClick);
        // (The one chosen in view.)
        var on = V.$('.lib-i.on', d); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'center' });
      } });
  };

  // ---- filters
  var picker = V.$('[data-f="source"]', view);
  if (!library && picker && V.api) V.api('/api/library-sources').then(function (data) {
    if (!data.lists.length) return;
    picker.innerHTML = sourceOptions(data.lists, '');
    picker.parentNode.hidden = false;
  }).catch(function () {});
  V.$$('[data-f]', view).forEach(function (s) { s.onchange = function () { if (s.dataset.f === 'sort') V.ls.set('sort.' + type, s.value); setQ(s.dataset.f, s.value === 'default' ? '' : s.value); }; });
  V.$$('[data-unf]', view).forEach(function (b) { b.onclick = function () { setQ(b.dataset.unf, ''); }; });
  var cf = V.$('[data-clear-f]', view);
  if (cf) cf.onclick = function () { var q = new URLSearchParams(r.q); ['genre', 'dec', 'rmin', 'len', 'source'].forEach(function (k) { q.delete(k); }); V.router.go('#/' + r.name + (q.toString() ? '?' + q : ''), true); };
  V.$('[data-addf]', view).onclick = function () {
    var sel = function (k, lbl, opts, cur) { return '<label class="field"><span>' + lbl + '</span><select class="input" data-ff="' + k + '">' + opts.map(function (o) { return '<option value="' + V.esc(o[0]) + '"' + (String(o[0]) === String(cur || '') ? ' selected' : '') + '>' + V.esc(o[1]) + '</option>'; }).join('') + '</select></label>'; };
    V.dialog({ title: V.t('Filter'), body: '<div class="lib-ff">' +
      (genres.length ? sel('genre', V.t('Genre'), [['', V.t('Any genre')]].concat(genres.map(function (x) { return [x.name, x.label + ' (' + x.n.toLocaleString(V.locale) + ')']; })), genre) : '') +
      sel('dec', V.t('Years'), DEC, dec) + sel('rmin', V.t('Rating'), RAT, minR || '') + (type === 'movie' ? sel('len', V.t('Length'), LEN, maxLen || '') : '') + '</div>',
      actions: [{ label: V.t('Cancel') }, { label: V.t('Show them'), primary: true, fn: function (d) {
        var q = new URLSearchParams(r.q);
        V.$$('[data-ff]', d).forEach(function (s) { if (s.value) q.set(s.dataset.ff, s.value); else q.delete(s.dataset.ff); });
        setTimeout(function () { V.router.go('#/' + r.name + (q.toString() ? '?' + q : ''), true); }, 0);
      } }] });
  };
  var pin = V.$('[data-pin-g]', view);
  if (pin) pin.onclick = function () { var id = type + '|' + g; if (S.data.home.pinned.indexOf(id) < 0) { S.data.home.pinned.push(id); V.saveHome(); } V.toast(V.t('Pinned to your home page')); };
  if (!source && !all.length) { V.$('.grid-host', view).innerHTML = V.empty(V.t('No {title} yet', { title: title.toLowerCase() }), V.t('None of the lists have any, or your language settings hide them.'), '<div class="btn-row empty-acts"><a class="btn" href="#/settings">' + V.t('Language settings') + '</a></div>'); return; }
  if (landing) { landingRows(V.$('.grid-host', view), type, title, noun, mine, groups, hrefG, allHref, hidden); return; }
  var grid = V.grid(V.$('.grid-host', view), items, { empty: mineCur ? mineCur.empty : V.t('Nothing matches.') });

  // ---- letters to jump to (A–Z): the first title under each; letters with none can't be picked
  var azEl = V.$('.lib-az', view);
  if (azEl && grid) {
    var firstAt = {};
    // (A name that starts with a plain letter or digit — nearly all — is its own first letter: V.norm only for the rest.
    // Normalising 70,000 names took most of a second on a TV every time the page was drawn A–Z.)
    // (Only a name with non-ASCII letters, as in azKey: an ASCII one like '"Weird Al" Yankovic' is sorted by its raw
    // characters, so it's with the numbers and symbols at the top; normalised it counted as W, and W jumped to the top.)
    var ALNUM = /[A-Za-z0-9]/;
    items.forEach(function (x, i) { var c = String(x.n || '').charAt(0); if (!ALNUM.test(c) && V.norm && NONASCII.test(x.n || '')) c = V.norm(x.n).charAt(0); c = c.toUpperCase(); if (!/[A-Z]/.test(c)) c = '#'; if (firstAt[c] === undefined) firstAt[c] = i; });
    azEl.innerHTML = (sortBy === 'za' ? LETTERS.slice().reverse() : LETTERS).map(function (c) { return firstAt[c] === undefined ? '<span class="lib-az-x" aria-hidden="true">' + c + '</span>' : '<button type="button" data-az="' + c + '" aria-label="' + (c === '#' ? V.t('Numbers and symbols') : c) + '">' + c + '</button>'; }).join('');
    azEl.onclick = function (e) {
      var b = e.target.closest('[data-az]');
      if (!b) return;
      var i = firstAt[b.dataset.az];
      var there = grid._at(i);
      grid._around(i);
      var card = grid._at(i);
      // (Far away, it's gone to at once: a smooth scroll over tens of thousands of films drew them all on the way.)
      if (card) { card.scrollIntoView({ block: 'start', behavior: !there || V.reduceMotion && V.reduceMotion() ? 'auto' : 'smooth' }); card.focus({ preventScroll: true }); }
    };
  }
}
/**
 * Movies and Series open on rows (2.9): what you're in the middle of, My List, picks for you, then the biggest
 * categories — popular worldwide, the networks, the genres — a row each, each with "See all" (its full grid), then
 * every title, newest first. Rows with nothing in them aren't there.
 */
function landingRows(host, type, title, noun, mine, groups, hrefG, allHref, hidden) {
  var ok = function (x) { return x && !hidden.has(x.k); };
  var out = [];
  mine.forEach(function (x) { if (x.v === '__unw') return; var its = x.items().filter(ok); if (its.length) out.push({ title: x.l, items: its, more: hrefG(x.v) }); });
  // (The categories: a kind at a time in the order they're listed — popular first — its biggest two or three.)
  var byKind = [], seen = {};
  groups.forEach(function (x) { var k = x.kind || 'prov'; if (!seen[k]) { seen[k] = []; byKind.push(k); } seen[k].push(x); });
  var PER = { top: 3, net: 2, genre: 3 };
  byKind.forEach(function (k) {
    if (out.length >= 11) return;
    seen[k].filter(function (x) { return x.items.length >= 6; }).sort(function (a, b) { return b.items.length - a.items.length; }).slice(0, PER[k] || 2).forEach(function (x) {
      if (out.length < 11) out.push({ title: x.label, items: x.items.filter(ok).slice(0, 40), more: hrefG(x.name) });
    });
  });
  var newest = V.topN([type === 'movie' ? S.movies : S.shows], 40, function (x) { return x.ad && ok(x) ? x.ad : 0; });
  if (newest.length) out.push({ title: V.t('New here'), items: newest, more: allHref.replace('all=1', 'all=1&sort=new') });
  host.innerHTML = '<div class="rows lib-rows"></div><div class="lib-allbtn"><a class="btn" href="' + allHref + '">' + V.icon('stack') + ' ' + V.t('All {noun}', { noun: noun }) + '</a></div>';
  var rows = V.$('.rows', host);
  out.forEach(function (o, i) { var el = V.row({ id: 'lib' + i, title: o.title, items: o.items, more: o.more, extra: '<a class="row-more" href="' + o.more + '">' + V.t('See all') + ' ' + V.icon('next') + '</a>' }); if (el) rows.appendChild(el); });
  if (!rows.children.length) rows.innerHTML = V.empty(V.t('Nothing here yet'), V.t('No {noun} are in the lists yet.', { noun: noun }));
}
V.route('movies', function (view, r) { vodPage(view, r, 'movie', V.t('Movies')); });
V.route('series', function (view, r) { vodPage(view, r, 'show', V.t('Series')); });

// ---------------------------------------------------------------- Live TV & radio
function channelsPage(view, r, type) {
  var all = type === 'radio' ? S.radio : S.live;
  // (An empty ?g= is "All channels" picked here: with Live TV set to open on Favourites, say, the start group used to
  // win, and All channels couldn't be reached.)
  var g = r.q.has('g') ? r.q.get('g') || '' : (type === 'live' ? V.startGroup('live', V.ls.get('livegroup.' + type)) : V.ls.get('livegroup.' + type)) || '';
  var favs = V.favChannels(type);
  var recent = V.recentChannels().filter(function (c) { return c.t === type; });
  var list = g === '__fav' ? favs : g === '__recent' ? recent : g ? V.channelsFor(g, type) : all;
  // Pay-per-view channels with nothing on ("No event streaming now") or a finished event: hidden unless asked for.
  // (The admin can have them shown always: Admin → TV guides → Event channels.)
  var hideByAdmin = S.settings.hideEmptyEvents !== false;
  var showEmpty = !hideByAdmin || V.ls.get('showEmptyEvents', false);
  // (Only the ones the toggle would hide are counted: favourites are always shown, so on Favourites — or for a
  // favourite elsewhere — "Show N with nothing on" would offer channels that are already there.)
  var hideable = function (c) { return V.eventEmpty(c) && !V.inList('favs', c.k); };
  var emptyN = hideByAdmin && g !== '__fav' ? list.filter(hideable).length : 0;
  if (!showEmpty && g !== '__fav') list = list.filter(function (c) { return !hideable(c); });
  // (2.9: the guide is in the top bar on every device, so no button for it here; the rest — On later, recordings, your
  // lists, multiview, radio — are one "More" menu.)
  var moreItems = [];
  if (type === 'live') { moreItems.push({ label: V.t('On later'), icon: 'bell', href: '#/onlater' }); if (V.dvr && V.dvr.visible()) moreItems.push({ label: V.t('Recordings'), icon: 'rec', href: '#/recordings' }); }
  moreItems.push({ label: V.t('Your lists'), icon: 'list', href: '#/mychannels' });
  if (type === 'live' && V.multiview && all.length > 1) moreItems.push({ label: V.t('Multiview'), icon: 'grid', href: '#/multiview' });
  if (type === 'live' && S.radio.length) moreItems.push({ label: V.t('Radio'), icon: 'radio', href: '#/radio' });
  if (type === 'radio' && S.live.length) { moreItems.push({ label: V.t('Live TV'), icon: 'tv', href: '#/live' }); moreItems.push({ label: V.t('TV guide'), icon: 'clock', href: '#/guide' }); }
  var grpHtml = V.channelGroups(type)
    .map(function (x) { if (x.head) return '<div class="grp-h">' + V.esc(x.head) + '</div>'; return '<button class="grp' + (x.v === g ? ' on' : '') + '" data-g="' + V.esc(x.v) + '"' + (x.v === g ? ' aria-current="true"' : '') + '><span class="truncate">' + V.esc(x.l) + '</span><small>' + x.n + '</small></button>'; }).join('');
  view.innerHTML = V.pageHead(type === 'radio' ? V.t('Radio') : V.t('Live TV'), '<div class="page-tools"><input class="input" type="search" data-filter placeholder="' + V.t('Find a channel or number') + '" aria-label="' + V.t('Find a channel') + '"><span class="pt-links">' +
    '<button class="btn" data-live-more aria-haspopup="menu">' + V.icon('dots') + ' ' + V.t('More') + '</button></span></div>') +
    '<div class="live-layout"><nav class="groups" aria-label="' + V.t('Channel groups') + '">' + grpHtml +
    // (A phone: the first few as chips, then every group in a list of its own.)
    '<button class="grp live-catbtn" data-live-cats aria-haspopup="dialog">' + V.icon('stack') + '<span>' + V.t('All groups') + '</span></button>' +
    '</nav><div class="ch-col">' + (emptyN ? '<label class="check small ev-toggle"><input type="checkbox" data-empty-ev' + (showEmpty ? ' checked' : '') + '><span>' + V.t('Show {count} with nothing on', { count: V.plural(emptyN, 'event channel') }) + '</span></label>' : '') + '<div class="ch-list" data-list></div></div>' +
    '<aside class="ch-info" aria-live="polite" hidden></aside></div>';
  V.$('[data-live-more]', view).onclick = function (e) { V.menu(e.currentTarget, moreItems.map(function (m) { return { label: m.label, icon: m.icon, fn: function () { V.router.go(m.href); } }; })); };
  var box = V.$('.ch-list', view);
  var et = V.$('[data-empty-ev]', view);
  if (et) et.onchange = function () { V.ls.set('showEmptyEvents', et.checked); V.router.refresh(); };
  var curIo = null;
  var render = function (items) {
    box._items = items;
    var st = { from: 0, n: 0 };
    box.innerHTML = '';
    var html = function (a, b) { var h = ''; for (; a < b; a++) h += V.channelRow(items[a]); return h; };
    var more = function () {
      var end = Math.min(items.length, st.n + (st.n ? 80 : 40));
      box.insertAdjacentHTML('beforeend', html(st.n, end));
      st.n = end;
    };
    more();
    if (!items.length) box.innerHTML = V.empty(g === '__fav' ? V.t('No favourites yet') : V.t('No channels here'), g === '__fav' ? V.t('Use the heart on a channel to add it.') : g.indexOf('__my:') === 0 ? V.t('Add channels to this list in “Your lists”.') : '', '', g === '__fav' ? 'heart' : '');
    box.onscroll = null;
    var io = new IntersectionObserver(function (es) { if (es[es.length - 1].isIntersecting && st.n < items.length) { more(); io.disconnect(); var last = box.lastElementChild; if (last) io.observe(last); } }, { rootMargin: '800px' });
    if (box.lastElementChild && st.n < items.length) io.observe(box.lastElementChild);
    if (curIo) curIo.disconnect();
    curIo = io;
    // (Drawn down to channel i: Back to the list, or the list drawn again, where it was — V.router.)
    box._upTo = function (i) {
      while (st.n <= i && st.n < items.length) more();
      io.disconnect();
      if (st.n < items.length && box.lastElementChild) io.observe(box.lastElementChild);
    };
    V.farList(box, st, { len: items.length, html: html, more: more });
  };
  render(list);
  var pickG = function (v) { V.ls.set('livegroup.' + type, v); V.router.go('#/' + r.name + '?g=' + encodeURIComponent(v), true); };
  V.$$('[data-g]', view).forEach(function (b) { b.onclick = function () { pickG(b.dataset.g); }; });
  V.$('[data-live-cats]', view).onclick = function () {
    V.dialog({ title: V.t('Channel groups'), cls: 'lib-sheet live-sheet', body: '<label class="lib-find">' + V.icon('search') + '<input type="search" class="input" data-gfind placeholder="' + V.t('Find a group') + '" aria-label="' + V.t('Find a group') + '"></label><div class="lib-list">' + grpHtml + '</div>',
      onOpen: function (d) {
        d.addEventListener('click', function (e) { var b = e.target.closest('[data-g]'); if (b) { d.close(); pickG(b.dataset.g); } });
        var inp = V.$('[data-gfind]', d);
        inp.addEventListener('input', function () { var q = inp.value.trim().toLowerCase(); V.$$('.grp', d).forEach(function (b) { b.hidden = !!q && b.textContent.toLowerCase().indexOf(q) < 0; }); V.$$('.grp-h', d).forEach(function (h) { h.hidden = !!q; }); });
        var on = V.$('.grp.on', d); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'center' });
      } });
  };
  V.$('[data-filter]', view).addEventListener('input', V.debounce(function (e) {
    var q = e.target.value.trim();
    // (Every group is searched, but event channels with nothing on stay hidden here too, as in the list.)
    render(q ? V.search.find(q, { types: [type], limit: 500 }).filter(function (c) { return showEmpty || !hideable(c); }) : list);
  }, 150));
  box.addEventListener('click', function (e) {
    var fav = e.target.closest('[data-fav]');
    if (fav) { e.preventDefault(); e.stopPropagation(); V.toggle('favs', fav.dataset.fav).then(function (on) { fav.innerHTML = V.icon(on ? 'heartf' : 'heart'); fav.setAttribute('aria-pressed', on); }); return; }
    var row = e.target.closest('[data-k]');
    if (row) { e.preventDefault(); V.play(V.entry(row.dataset.k), { list: box._items }); }
  });
  // Every half minute: the progress bars move on, and a channel whose programme has changed shows the new one.
  var tick = setInterval(function () {
    V.$$('.chr', box).forEach(function (el) {
      var it = V.entry(el.dataset.k); var nn = V.epg.nowNext(it);
      var ns = nn.now ? nn.now.s : 0;
      if (el._ns !== undefined && el._ns !== ns && it && document.activeElement !== el && !el.contains(document.activeElement)) { var tmp = document.createElement('div'); tmp.innerHTML = V.channelRow(it); var fresh = tmp.firstElementChild; if (fresh) { fresh._ns = ns; var wasLast = el === box.lastElementChild; el.parentNode.replaceChild(fresh, el); if (wasLast && curIo) { curIo.unobserve(el); curIo.observe(fresh); } } return; } // (the last row is the one watched to load more: watch its replacement, or the list stops growing)
      el._ns = ns;
      var b = V.$('.bar i', el); if (b && nn.now) b.style.width = V.clamp((Date.now() - nn.now.s) / (nn.now.e - nn.now.s), 0, 1) * 100 + '%';
      var lf = V.$('.chr-left', el); if (lf && nn.now) lf.textContent = V.fmtLeft((nn.now.e - Date.now()) / 1000);
    });
  }, 30000);
  // On a wide screen (1400 px and up), the channel under the pointer or the remote is told about on the right: what's
  // on, how long is left, what's next, and its buttons. (A moment after it's reached, so moving down a list is calm.)
  var info = V.$('.ch-info', view), infoK = '', infoT = null;
  var showInfo = function (k) {
    if (!info || k === infoK || !window.matchMedia || !matchMedia('(min-width: 1400px)').matches) return;
    infoK = k;
    clearTimeout(infoT);
    infoT = setTimeout(function () { var c = V.entry(k); if (c && info.isConnected) { info.innerHTML = V.channelInfo(c); info.setAttribute('data-k', c.k); info.hidden = false; } }, 180);
  };
  box.addEventListener('focusin', function (e) { var row = e.target.closest('.chr'); if (row) { showInfo(row.dataset.k); box._near(row); } });
  box.addEventListener('mouseover', function (e) { var row = e.target.closest('.chr'); if (row) showInfo(row.dataset.k); });
  if (info) {
    info.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ci]'); if (!b) return;
      var c = V.entry(infoK); if (!c) return;
      if (b.dataset.ci === 'play') V.play(c, { list: box._items });
      else if (b.dataset.ci === 'fav') V.toggle('favs', c.k).then(function (on) { var had = info.contains(document.activeElement); info.innerHTML = V.channelInfo(c); var hb = had && V.$('[data-ci=fav]', info); if (hb) hb.focus({ preventScroll: true }); /* (3.0.10: drawn again, it lost the remote) */ var row = V.$('.chr[data-k="' + c.k.replace(/"/g, '\\"') + '"] [data-fav]', box); if (row) { row.innerHTML = V.icon(on ? 'heartf' : 'heart'); row.setAttribute('aria-pressed', on); } });
    });
    var firstRow = V.$('.chr', box); if (firstRow) showInfo(firstRow.dataset.k);
  }
  V.pageCleanup = function () { clearInterval(tick); clearTimeout(infoT); if (curIo) curIo.disconnect(); };
}
/** The Live TV page's panel about one channel (wide screens): now, time left, next, and Watch / Favourite / its page. */
V.channelInfo = function (c) {
  var nn = V.epg.nowNext(c), now = nn.now && !nn.now.ph ? nn.now : null, next = nn.next && !nn.next.ph ? nn.next : null;
  var pct = now ? V.clamp((Date.now() - now.s) / (now.e - now.s), 0, 1) : 0, fav = V.inList('favs', c.k);
  return '<div class="ci-head">' + V.art(c.i, c.n, 'art ci-logo') + '<div class="ci-ch"><b>' + V.esc(c.n) + '</b><small class="dim">' + V.esc([c.no ? V.t('Channel {no}', { no: c.no }) : '', c.g].filter(Boolean).join(' · ')) + '</small></div></div>' +
    (now ? '<div class="ci-kick">' + V.t('On now') + '</div><h3 class="ci-t">' + V.esc(now.t) + '</h3><div class="ci-time dim num">' + V.fmtClock(now.s) + '–' + V.fmtClock(now.e) + ' · ' + V.esc(V.fmtLeft((now.e - Date.now()) / 1000)) + '</div><div class="bar ci-bar"><i style="width:' + pct * 100 + '%"></i></div>' + (now.d ? '<p class="ci-d clamp3">' + V.esc(now.d) + '</p>' : '')
      : '<div class="ci-kick">' + V.t('On now') + '</div><p class="dim">' + V.t('No information about what’s on.') + '</p>') +
    (next ? '<div class="ci-next"><span class="chr-nl">' + V.t('Next') + '</span> <span class="num">' + V.fmtClock(next.s) + '</span> ' + V.esc(next.t) + '</div>' : '') +
    '<div class="ci-acts"><button class="btn primary" data-ci="play">' + V.icon('play') + ' ' + (c.t === 'radio' ? V.t('Listen') : V.t('Watch')) + '</button><button class="btn" data-ci="fav" aria-pressed="' + fav + '">' + V.icon(fav ? 'heartf' : 'heart') + (fav ? ' ' + V.t('Favourite') : ' ' + V.t('Add to favourites')) + '</button><a class="btn" href="#/channel/' + encodeURIComponent(c.k) + '">' + V.icon('clock') + ' ' + V.t('Its programmes') + '</a></div>';
};
/** An event channel with nothing on: its name says so, or its event (from its name) is over and nothing follows. */
V.eventEmpty = function (c) {
  if (c.es === 'none' || c.es === 'ended') return true;
  if (!c.evc || !c.E) return false;
  var nn = V.epg.nowNext(c);
  return !nn.now && !nn.next && V.epg.earlier(c).length > 0;
};
V.channelRow = function (c) {
  var nn = V.epg.nowNext(c);
  var pct = nn.now ? V.clamp((Date.now() - nn.now.s) / (nn.now.e - nn.now.s), 0, 1) : 0;
  var playing = V.watch && V.watch.it && (V.watch.it.k === c.k || V.watch.it.catchupOf === c.k);
  var fav = V.inList('favs', c.k);
  return '<a class="chr' + (playing ? ' on' : '') + '" href="#/channel/' + encodeURIComponent(c.k) + '" data-k="' + V.esc(c.k) + '" aria-label="' + V.esc((c.no ? V.t('Channel {no},', { no: c.no }) + ' ' : '') + c.n + (V.isDown && V.isDown(c.k) ? ' ' + V.t('(may be down)') : '') + (nn.now ? V.t(', now: {t}', { t: nn.now.t }) : '')) + '">' +
    '<span class="chr-no num">' + (c.no || '') + '</span>' + V.art(c.i, c.n, 'art chr-logo') +
    '<span class="chr-main"><span class="dn-row"><span class="chr-name truncate">' + V.esc(c.n) + (c.cu ? ' ' + V.icon('archive', 'tiny') : '') + '</span>' + (V.downMark ? V.downMark(c) : '') + '</span>' +
    (c.lk && !V.parental.open(c) ? '<span class="chr-now dim truncate">' + V.icon('lock', 'tiny') + ' ' + V.t('Locked') + '</span>' : nn.now && nn.now.ph ? '<span class="chr-now dim truncate">' + V.t('No information') + '</span>' : nn.now ? '<span class="chr-now truncate">' + V.esc(nn.now.t) + '</span><span class="chr-prog"><span class="bar"><i style="width:' + pct * 100 + '%"></i></span><span class="chr-left dim num">' + V.esc(V.fmtLeft((nn.now.e - Date.now()) / 1000)) + '</span></span>' : c.ev ? '<span class="chr-now truncate">' + V.eventLabel(c) + '</span>' : '<span class="chr-now dim truncate">' + V.esc(c.es === 'none' ? V.t('No event right now') : c.g) + '</span>') + '</span>' +
    '<span class="chr-next dim truncate">' + (nn.next && !nn.next.ph ? '<span class="chr-nl">' + V.t('Next') + '</span> ' + V.fmtClock(nn.next.s) + ' ' + V.esc(nn.next.t) : '') + '</span>' +
    '<button class="icon-btn" data-fav="' + V.esc(c.k) + '" aria-pressed="' + fav + '" aria-label="' + V.t('Favourite') + '">' + V.icon(fav ? 'heartf' : 'heart') + '</button></a>';
};
/** A pay-per-view channel's event: "LIVE · Chelsea vs. Man Utd", "Ended · …". */
V.eventLabel = function (c) {
  var tag = c.es === 'live' && (!V.liveEvent || V.liveEvent(c)) ? '<b class="ev-live">' + V.t('Live</b> ·') + ' ' : c.es === 'ended' ? '<span class="dim">' + V.t('Ended ·') + '</span> ' : c.es === 'next' ? '<span class="dim">' + V.t('Next ·') + '</span> ' : '';
  return tag + V.esc(c.ev || '');
};
V.route('live', function (view, r) { channelsPage(view, r, 'live'); });
V.route('radio', function (view, r) { channelsPage(view, r, 'radio'); });

// ---------------------------------------------------------------- one channel
V.route('channel', function (view, r) {
  var c = V.entry(r.args[0]);
  if (!c) { view.innerHTML = V.empty(V.t('Channel not found'), V.t('It may have been removed from the lists.'), '<div class="btn-row empty-acts"><a class="btn" href="#/live">' + V.t('All channels') + '</a></div>'); return; }
  var fav = V.inList('favs', c.k);
  var nn = V.epg.nowNext(c);
  var canCU = V.catchup.available(c);
  view.innerHTML = '<div class="ch-page"><header class="ch-head">' + V.art(c.i, c.n, 'art ch-big') + '<div><div class="dim">' + V.esc(V.catLabel ? V.catLabel(c) : c.g) + (c.no ? ' ' + V.t('· Channel {no}', { no: c.no }) : '') + (canCU ? ' ' + V.t('· {icon} Catch-up {x} days', { icon: V.icon('archive', 'tiny'), x: ((c.cu && c.cu.days) || 7) }) : '') + '</div><h1>' + V.esc(c.n) + '</h1>' + (V.isDown && V.isDown(c.k) ? '<p class="dn-note"><span class="dn-badge">' + V.icon('pulse', 'tiny') + ' ' + V.t('May be down') + '</span> ' + V.t('It hasn’t played the last few times anyone tried.') + '</p>' : '') +
    (nn.now ? '<p><b>' + V.t('Now:') + '</b> ' + V.esc(nn.now.t) + ' <span class="dim">' + V.fmtClock(nn.now.s) + '–' + V.fmtClock(nn.now.e) + '</span></p>' : '') +
    '<div class="acts"><button class="btn primary lg" data-a="play">' + V.icon('play') + ' ' + V.t('Watch') + '</button>' + (canCU && nn.now ? '<button class="btn lg" data-a="start">' + V.icon('restart') + ' ' + V.t('Start over') + '</button>' : '') +
    '<button class="icon-btn lg" data-a="fav" aria-pressed="' + fav + '" aria-label="' + V.t('Favourite') + '">' + V.icon(fav ? 'heartf' : 'heart') + '</button><button class="icon-btn lg" data-a="mylist" aria-label="' + V.t('Add to one of your lists') + '">' + V.icon('list') + '</button><button class="icon-btn lg" data-a="share" aria-label="' + V.t('Send to someone') + '">' + V.icon('send') + '</button>' + (S.settings.allowParties ? '<button class="icon-btn lg" data-a="party" aria-label="' + V.t('Watch together') + '">' + V.icon('party') + '</button>' : '') + '</div></div></header>' +
    '<div class="sched"><div class="spinner"></div></div></div>';
  var acts = function (e) {
    var b = e.target.closest('[data-a]');
    if (!b) return;
    var a = b.dataset.a;
    if (a === 'play') V.play(c);
    else if (a === 'start') V.playCatchup(c, nn.now, 0);
    else if (a === 'fav') V.toggle('favs', c.k).then(function (on) { b.innerHTML = V.icon(on ? 'heartf' : 'heart'); b.setAttribute('aria-pressed', on); });
    else if (a === 'share') V.shareDialog(c);
    else if (a === 'mylist') V.addToChannelList(c, b);
    else if (a === 'party') V.party.startDialog(c);
  };
  view.addEventListener('click', acts);
  var sched = V.$('.sched', view);
  sched.addEventListener('click', function (e) { if (e.target.closest('[data-why]') && V.guideWhy) V.guideWhy(c); });
  if (!c.E) { sched.innerHTML = '<p class="dim">' + (c.es === 'none' ? V.t('No event right now.') : c.ev ? V.eventLabel(c) + ' ' + V.t('· the channel’s name doesn’t say when it starts.') : V.t('No guide information for this channel.') + ' <button class="link" data-why>' + V.t('Why?') + '</button>') + '</p>'; return; }
  var now = Date.now();
  var from = now - (canCU ? Math.min(7, (c.cu && c.cu.days) || 7) : 0.25) * 86400e3;
  var schedule = function () { V.epg.range([c.k], from, now + 3 * 86400e3).then(function (res) {
    var list = res[c.k] || [];
    // (Couldn't be had just now: say that, and try again — not "No guide information for this channel".)
    if (res.failed && !list.length) {
      sched.innerHTML = '<p class="dim">' + V.t('Can’t reach the server.') + ' <button class="btn sm" data-again>' + V.t('Try again') + '</button></p>';
      V.$('[data-again]', sched).onclick = function () { sched.innerHTML = '<div class="spinner"></div>'; schedule(); };
      return;
    }
    var days = {};
    list.forEach(function (p) { var d = V.fmtDay(p.s); (days[d] = days[d] || []).push(p); });
    sched.innerHTML = Object.keys(days).map(function (d) {
      return '<h3>' + V.esc(d) + '</h3><ul class="progs">' + days[d].map(function (p) {
        var live = p.s <= now && p.e > now, past = p.e <= now;
        var cu = past && V.catchup.canPlay(c, p);
        var rem = V.hasReminder(c, p);
        return '<li class="prog' + (live ? ' now' : '') + (past ? ' past' : '') + '"><span class="pt num">' + V.fmtClock(p.s) + '</span><span class="pb"><b>' + V.esc(p.t) + '</b>' + (p.st ? ' <span class="dim">· ' + V.esc(p.st) + '</span>' : '') + (p.ep ? ' <span class="dim">' + V.esc(p.ep) + '</span>' : '') + (p.d ? '<small class="dim clamp2">' + V.esc(p.d) + '</small>' : '') + '</span>' +
          (live ? '<button class="btn sm primary" data-p="live">' + V.icon('play') + ' ' + V.t('Watch') + '</button>' : cu ? '<button class="btn sm" data-p="cu" data-s="' + p.s + '">' + V.icon('play') + ' ' + V.t('Play') + '</button>' : !past ? '<button class="icon-btn" data-p="rem" data-s="' + p.s + '" aria-pressed="' + rem + '" aria-label="' + V.t('Remind me') + '">' + V.icon(rem ? 'bellf' : 'bell') + '</button>' : '') + (V.dvr ? V.dvr.progButton(c, p) : '') + '</li>';
      }).join('') + '</ul>';
    }).join('') || '<p class="dim">' + V.t('No guide information for this channel.') + ' <button class="link" data-why>' + V.t('Why?') + '</button></p>';
    var cur = V.$('.prog.now', sched);
    if (cur) setTimeout(function () {
      cur.scrollIntoView({ block: 'center' });
      // (A TV: the remote goes along, from Watch at the top to the same Watch beside what's on. It stayed on the one
      // above, off the screen, and the first press jumped into the top bar. 3.0.10)
      var a = document.activeElement, w = V.tvMode && V.$('[data-p=live]', cur);
      if (w && (!a || a === document.body || a.closest('.ch-head'))) w.focus({ preventScroll: true });
    }, 50);
    sched.onclick = function (e) {
      var b = e.target.closest('[data-p]');
      if (!b) return;
      var p = list.filter(function (x) { return String(x.s) === b.dataset.s; })[0];
      if (b.dataset.p === 'live') V.play(c);
      else if (b.dataset.p === 'cu') V.playCatchup(c, p, 0);
      else if (b.dataset.p === 'rem') { var on = V.toggleReminder(c, p); b.innerHTML = V.icon(on ? 'bellf' : 'bell'); b.setAttribute('aria-pressed', on); }
      else if (b.dataset.p === 'dvr') V.dvr.progClick(c, p, b);
    };
  }); };
  schedule();
});

// ---------------------------------------------------------------- reminders
V.hasReminder = function (c, p) { return S.data.reminders.some(function (r) { return r.k === c.k && r.s === p.s; }); };
/** The bell on this programme's tile in the guide: shown, or not. */
function remBells(c, p, show) {
  V.$$('.gp[data-s="' + p.s + '"]').forEach(function (el) {
    if (el.dataset.k !== c.k) return;
    var b = V.$('b', el), bell = b && V.$('.tiny', b);
    if (!show && bell) bell.parentNode.removeChild(bell);
    else if (show && b && !bell) b.insertAdjacentHTML('afterbegin', V.icon('bellf', 'tiny'));
  });
}
V.toggleReminder = function (c, p) {
  var on = V.hasReminder(c, p);
  if (on) S.data.reminders = S.data.reminders.filter(function (r) { return !(r.k === c.k && r.s === p.s); });
  else {
    S.data.reminders.push({ k: c.k, s: p.s, e: p.e || p.s + 3600e3, t: p.t }); // (no end: as lib/userdata.js keeps it — else dropped below at once)
    if (window.Notification && Notification.permission === 'default') { try { var np = Notification.requestPermission(function () {}); if (np && np.catch) np.catch(function () {}); } catch (e0) {} } // (older browsers: a callback, no promise)
    V.toast(V.t('I’ll remind you when “{t}” starts', { t: p.t }));
  }
  V.api('/api/reminders', { body: on ? { remove: { k: c.k, s: p.s } } : { add: { k: c.k, s: p.s, e: p.e, t: p.t } } }).catch(function (e) {
    // (Not saved: as it was — it said "I’ll remind you" and showed the bell, and was gone at the next reload.)
    V.fail(e);
    if (!S.data) return;
    var is = V.hasReminder(c, p);
    if (on && !is) S.data.reminders.push({ k: c.k, s: p.s, e: p.e || p.s + 3600e3, t: p.t });
    else if (!on && is) S.data.reminders = S.data.reminders.filter(function (r) { return !(r.k === c.k && r.s === p.s); });
    else return;
    remBells(c, p, on);
    V.emit('reminders');
  });
  // (The guide's tile for it shows the bell — or not — straight away, wherever the reminder was set from.)
  remBells(c, p, !on);
  V.emit('reminders');
  return !on;
};
V.checkReminders = function () {
  if (!S.data) return;
  var now = Date.now();
  // Which reminders this device has already shown, kept on the device (3.0.2: it was kept only until the page
  // reloaded — and phones reload often: Android drops a page in the background, the app reloads when the server
  // answers again or a new version is out — so every reminder for a programme still on came back each time, and one
  // set to switch channel switched again). Per profile. Not on the reminder itself: the reminders are replaced
  // whenever another device of this profile changes anything.
  var key = 'remFired.' + ((S.profile && S.profile.id) || '');
  var fired = V._remFired && V._remFired.key === key ? V._remFired.m : null;
  if (!fired) { fired = V.ls.get(key, {}) || {}; V._remFired = { key: key, m: fired }; }
  // Due: starting within the minute, or started in the last 10 minutes (the app opened a little late) — not one that
  // began long ago: the guide shows what's on.
  var due = S.data.reminders.filter(function (r) { return r.s - now < 60e3 && now - r.s < 10 * 60e3 && !r.done && !fired[r.k + '|' + r.s]; });
  var shown = [];
  due.forEach(function (r) {
    r.done = true;
    fired[r.k + '|' + r.s] = r.e || r.s + 3 * 3600e3;
    var c = V.entry(r.k);
    if (c) shown.push({ r: r, c: c });
  });
  var changed = due.length > 0;
  Object.keys(fired).forEach(function (fk) { if (!(fired[fk] > now - 3600e3)) { delete fired[fk]; changed = true; } });
  if (changed) V.ls.set(key, fired);
  if (shown.length) {
    var msgOf = function (x) { return V.t('“{t}” is starting on {n}', { t: x.r.t, n: x.c.n }); };
    // One set to switch channel (the first, if several): it does, with its countdown; the others are told.
    var sw = !document.hidden && V.reminderSwitch ? shown.filter(function (x) { return x.r.sw || V.pref('reminderAction') === 'switch'; })[0] : null;
    if (sw) V.reminderSwitch(sw.c, sw.r);
    var rest = shown.filter(function (x) { return x !== sw; });
    // Several at once: one message, not a stack of them over the page.
    if (rest.length === 1) V.toast(msgOf(rest[0]), { action: { label: V.t('Watch'), fn: function () { V.play(rest[0].c); } }, ms: 20000 });
    else if (rest.length > 1) V.toast(msgOf(rest[0]) + V.tn(rest.length - 1, ', and {n} more you asked about', ', and {n} more you asked about'), { action: { label: V.t('TV guide'), fn: function () { V.router.go('#/live'); } }, ms: 20000 });
    shown.forEach(function (x) { V.systemNote(msgOf(x), { tag: 'reminder:' + x.r.k + '|' + x.r.s }, '#/channel/' + encodeURIComponent(x.r.k)); });
  }
  var keep = S.data.reminders.filter(function (r) { return r.e > now; });
  // Finished ones just drop off here; the server tidies its own copy (never send a whole list from an old copy).
  if (keep.length !== S.data.reminders.length) S.data.reminders = keep;
};
