/* Choosing a film's source, 2.9.5: each copy said plainly — how big its picture is (4K, 1080p, 720p, SD), whether it's
   a rough copy filmed in a cinema (CAM, TS…), its sound and language, and whether it runs as long as the film (or is
   likely another film, another cut or a clip) — from the title page's "Sources" and the player's Source menu. The
   server works it out from what each provider says about its copy (/api/title/:k/sources), best first: the one that
   plays first is marked. */
'use strict';
(function () {
  var memo = {}; // (k → { at, r }: the player's menu and the title page ask for the same list)
  // (Kept per profile: the list is only the copies in that profile's languages, and switching profile doesn't reload
  // the page — another profile's list would make the player skip every copy this one may play.)
  var preferred = function () { return V.deviceSource ? V.deviceSource('play') : ''; };
  var mk = function (k) { return (S.profile && S.profile.id || '') + '|' + preferred() + '|' + k; };
  // (And forgotten when the catalogue loads again — as it does after this profile's languages change — since
  // sourcesKnown's list never goes out of date on its own.)
  V.on('catalog', function () { memo = {}; });
  var url = function (it, ask) { return '/api/title/' + encodeURIComponent(it.k) + '/sources' + (ask ? '' : '?ask=0') + (it.t === 'episode' && it.sk ? (ask ? '?' : '&') + 'sk=' + encodeURIComponent(it.sk) : ''); };
  /** A title's copies, best first: [{ alt, name, size, hdr, rough, vc, ch, al, len, cls, wrong }]. ask: its providers are
   *  asked about copies they haven't been (a few seconds at most); otherwise only what's known. */
  /** The copies (alt numbers) this profile is offered, once the list has been asked for; null before. */
  V.sourcesKnown = function (k) { var m = memo[mk(k)]; return m && m.r && m.r.sources ? m.r.sources.map(function (x) { return x.alt; }) : null; };
  V.sourcesOf = function (it, ask) {
    var key = mk(it.k), m = memo[key];
    if (m && Date.now() - m.at < (ask && !m.ask ? 0 : 120000)) return Promise.resolve(m.r);
    var path = url(it, ask);
    if (preferred()) path += (path.indexOf('?') < 0 ? '?' : '&') + 'prefer=' + encodeURIComponent(preferred());
    return V.api(path).then(function (r) { memo[key] = { at: Date.now(), r: r, ask: !!ask }; return r; });
  };

  var CODEC = { hevc: 'HEVC', h265: 'HEVC', h264: 'H.264', avc: 'H.264', av1: 'AV1', vp9: 'VP9', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2' };
  var ROUGH = { CAM: V.t('Filmed in a cinema'), TS: V.t('Filmed in a cinema (telesync)'), TC: V.t('Copied from a cinema reel (telecine)'), Screener: V.t('A screener copy'), R5: V.t('An early rough release') };
  var sound = function (ch) { return ch >= 8 ? '7.1' : ch >= 6 ? '5.1' : ch === 2 ? V.t('Stereo') : ch === 1 ? V.t('Mono') : ''; };
  /** How a copy's length sits with the film's (d: TMDB's length, seconds). */
  var fitText = function (r, d) {
    if (!r.len) return '';
    var len = V.fmtLen(r.len);
    if (r.cls === 'match') return len;
    if (r.cls === 'short') return len + ' ' + V.t('— a clip or a broken file');
    if (r.cls === 'off') return len + ' ' + V.t('— likely another film');
    if (r.cls === 'near' && d) { var m = Math.round(Math.abs(r.len - d) / 60); return len + ' ' + V.t('— {m} min {x} (another cut?)', { m: m, x: (r.len > d ? V.t('longer') : V.t('shorter')) }); }
    return len;
  };
  /** A copy's badge (picture size, or what kind of rough copy) and its one line of detail. */
  V.sourceBadge = function (r) {
    if (r.rough) return '<span class="src-q rough" title="' + V.esc(ROUGH[r.rough] || V.t('A rough copy')) + '">' + V.esc(r.rough) + '</span>';
    return r.size ? '<span class="src-q q-' + V.esc(r.size.toLowerCase()) + '">' + V.esc(r.size) + '</span>' : '<span class="src-q unk" title="' + V.t('The provider doesn’t say') + '">?</span>';
  };
  V.sourceLine = function (r, d) {
    return [r.rough ? ROUGH[r.rough] || V.t('A rough copy') : '', r.hdr ? 'HDR' : '', CODEC[r.vc] || '', sound(r.ch), r.al ? V.langName(r.al) : '', fitText(r, d)].filter(Boolean).join(' · ');
  };
  /** In a few words, for the player's menu: "1080p · Provider A", "CAM · Provider B". */
  V.sourceShort = function (r) { return [r.rough || r.size || '', r.name || ''].filter(Boolean).join(' · '); };

  /** The title page's "Sources": every copy, best first; choosing one plays it (from where you were). */
  V.sourcesDialog = function (it, opts) {
    opts = opts || {};
    var body = document.createElement('div');
    body.className = 'src-list';
    body.innerHTML = '<p class="dim small">' + V.t('Looking at the copies…') + '</p>';
    V.dialog({ title: V.t('Choose a source'), cls: 'src-dlg', body: body, onOpen: function (d) {
      V.sourcesOf(it, true).then(function (r) {
        var rows = (r && r.sources) || [];
        if (!rows.length) { body.innerHTML = '<p class="dim">' + V.t('No copies to choose from.') + '</p>'; return; }
        body.innerHTML = '<p class="dim small src-why">' + V.t('The first plays when you press Play. Copies filmed in a cinema, and any that are likely another film, go last. Only copies in your languages are here.') + '</p>' +
          rows.map(function (x, i) {
            var cur = opts.current !== undefined ? opts.current === x.alt : i === 0;
            return '<button type="button" class="src-row' + (x.wrong ? ' wrong' : '') + (cur ? ' on' : '') + '" data-alt="' + x.alt + '">' + V.sourceBadge(x) +
              '<span class="src-t"><b>' + V.esc(x.name || V.t('Copy {x}', { x: (i + 1) })) + (i === 0 ? ' <span class="src-first">' + V.t('Plays first') + '</span>' : '') + (opts.current === x.alt ? ' <span class="src-first">' + V.t('Playing') + '</span>' : '') + '</b>' +
              '<small>' + (V.esc(V.sourceLine(x, r.d)) || V.t('The provider says nothing more about it')) + '</small></span>' + V.icon('play', 'src-go') + '</button>';
          }).join('');
        var first = V.$('.src-row', body); if (first) first.focus();
      }, function (e) { body.innerHTML = '<p class="err">' + V.esc(V.tm(e.message) || V.t('Couldn’t look at the copies')) + '</p>'; });
      body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-alt]');
        if (!b) return;
        d.close();
        var alt = +b.getAttribute('data-alt');
        if (opts.pick) return opts.pick(alt);
        var p = V.progressOf ? V.progressOf(it.k) : null;
        V.play(it, p && !p.w && p.p > 20 ? { alt: alt, startAt: p.p } : { alt: alt });
      });
    } });
  };

  /** What the title page says under Play: "5 sources · up to 4K" (from what's known; nothing asked). */
  V.sourcesSummary = function (it, el) {
    if (!el || !it || it.t !== 'movie' || !((it.a && it.a.length) || it.na)) return;
    V.sourcesOf(it, false).then(function (r) {
      var rows = (r && r.sources) || [], rank = { SD: 1, '720p': 2, '1080p': 3, '4K': 4 }, best = '';
      rows.forEach(function (x) { if (!x.rough && !x.wrong && (rank[x.size] || 0) > (rank[best] || 0)) best = x.size; });
      var hdr = rows.some(function (x) { return x.hdr && !x.rough; }), rough = rows.length && rows.every(function (x) { return x.rough; });
      el.innerHTML = V.esc(rows.length + (rows.length === 1 ? ' ' + V.t('source') : ' ' + V.t('sources'))) + (best ? ' ' + V.t('· up to') + ' <b>' + V.esc(best) + '</b>' + (hdr ? ' HDR' : '') : '') + (rough ? ' · <span class="src-q rough">' + V.esc(rows[0].rough) + '</span> ' + V.t('only') : '');
    }, function () {});
  };
})();
