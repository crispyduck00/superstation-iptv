/* Downloads for watching offline. On https (or the server's own computer) videos are kept inside the app;
   otherwise they're saved as an MP4 file. In the original quality they come straight from the provider when it lets
   web pages read its files: as they are when the browser plays them, or turned into an MP4 in the browser (MKV,
   MPEG-TS, Dolby sound). Otherwise — or for a smaller copy — the server fetches and converts them. */
'use strict';
V.downloads = (function () {
  var queue = [];
  var active = null;
  var items = new Map(); // k -> record
  var canStore = function () { return window.isSecureContext && navigator.storage && navigator.storage.getDirectory && window.FileSystemFileHandle && 'createWritable' in FileSystemFileHandle.prototype; };
  var fileName = function (k) { return 'dl-' + k.replace(/[^\w-]/g, '_'); };
  /** The provider's own address for a download straight from it ('' when it can't be: special headers, http on https…). */
  var directUrl = function (it) {
    var u = it.u || '';
    if (!/^https?:/i.test(u) || (it.h && Object.keys(it.h).length) || S.settings.routing === 'server') return '';
    if (V.relayOn && V.relayOn()) return ''; // (streams go through the stream relay: downloads come through the server instead)
    if (location.protocol === 'https:' && /^http:/i.test(u) && !(V._mixedHosts && V._mixedHosts[(/^http:\/\/([^/?#]+)/i.exec(u) || [])[1]])) return '';
    var g = V.guessKind(u, it);
    return g === 'native' || (V.mbSupported() && (g === 'ffmpeg' || g === 'ts' || g === 'unknown')) ? u : '';
  };

  /**
   * Copies a film or episode from the provider into `w` (a file being written): as it is when it's a file browsers
   * play, else converted to MP4 in this browser. r gets bytes/size (or a 0–1000 progress) as it goes.
   * tick(r) is told now and then (by default it's saved as a Downloads record; a file saved with the save window
   * isn't one — saving it would put a stray row in Downloads, or overwrite a copy kept in the app).
   */
  function directTo(url, w, r, ac, tick) {
    tick = tick || save;
    var g = V.guessKind(url, {});
    if (g === 'native') {
      return fetch(url, { signal: ac.signal, credentials: 'omit', referrerPolicy: 'no-referrer' }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var ct = res.headers.get('Content-Type') || '';
        if (/text\/|json|mpegurl/i.test(ct)) throw new Error('not a video file');
        r.size = Number(res.headers.get('Content-Length')) || 0;
        r.type = /^(video|audio)\//.test(ct) ? ct : 'video/mp4';
        var reader = res.body.getReader(), last = 0;
        var copy = function () {
          return reader.read().then(function (chunk) {
            if (chunk.done) return;
            return w.write(chunk.value).then(function () {
              r.bytes += chunk.value.length;
              if (Date.now() - last > 700) { last = Date.now(); tick(r); }
              return copy();
            });
          });
        };
        return copy();
      });
    }
    return V.mbLoad().then(function (M) {
      var input = new M.Input({ source: new M.UrlSource(url, { getRetryDelay: function (n, err) { return n < 2 && !(err instanceof TypeError) ? 2 : null; } }), formats: M.ALL_FORMATS });
      return input.getPrimaryAudioTrack().then(function (at) {
        return Promise.all([at ? at.getCodecParameterString() : null, M.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 })]);
      }).then(function (c) {
        var ap = c[0], enc = c[1];
        var keep = ap && /^(mp4a|opus|mp3|flac|fLaC)/.test(ap);
        var out = new WritableStream({ write: function (chunk) { return w.write({ type: 'write', position: chunk.position, data: chunk.data }); } });
        var output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: false }), target: new M.StreamTarget(out, { chunked: true }) });
        return M.Conversion.init({ input: input, output: output, tracks: 'primary', audio: keep || !enc ? {} : { codec: enc, numberOfChannels: 2 }, showWarnings: false });
      }).then(function (conv) {
        if (!conv.isValid || (conv.discardedTracks || []).some(function (d) { return d.track && d.track.type === 'audio'; })) throw new Error(V.en('can’t be converted in the browser'));
        r.type = 'video/mp4'; r.size = 0; r.progress = 0;
        var last = 0;
        conv.onProgress = function (p) { r.progress = p; if (Date.now() - last > 700) { last = Date.now(); tick(r); } };
        ac.signal.addEventListener('abort', function () { conv.cancel().catch(function () {}); });
        return conv.execute();
      }).then(function () { if (input.dispose) input.dispose(); }, function (e) { if (input.dispose) input.dispose(); throw e; });
    });
  }

  /** The device has no room left (not something the provider or the server did). */
  var full = function (e) { return !!e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || '')); };
  var FULL_MSG = V.t('There’s no room left on this device. Delete some downloads and try again.');

  function load() {
    return V.idb.all('dl').then(function (list) {
      items.clear();
      // An interrupted download starts over; waiting ones go back in the queue (they'd otherwise wait forever).
      // (It runs again on a profile switch: the one downloading now keeps going, and nothing is queued twice.)
      // (Only this profile's waiting ones: another profile's on this device wait for that profile.)
      var pid = S.profile && S.profile.id, mine = function (r) { return !pid || !r.pid || r.pid === pid; };
      queue = queue.filter(mine);
      (list || []).forEach(function (r) {
        if (active && active.r.k === r.k) { items.set(r.k, active.r); return; }
        if (r.status === 'downloading') { r.status = 'failed'; r.error = V.en('Interrupted'); /* (kept in English like the other errors: shown through V.tm in the app's language) */ }
        items.set(r.k, r);
        place(r, pid, mine(r));
        if (r.status === 'queued' && mine(r)) {
          var i = queue.map(function (x) { return x.k; }).indexOf(r.k);
          if (i >= 0) queue[i] = r; else queue.push(r);
        }
      });
      V.emit('downloads');
      if (queue.length && S.profile && S.profile.id) pump();
    });
  }
  /**
   * How far a downloaded film was watched, kept with it on this device. (3.0.10: watched without a connection, it was
   * only in the page's memory: closed on the plane, it started from the beginning the next time — also one that was half
   * watched at home before — and the place never reached the server.) Offline: taken from here. With the server: what was
   * reached offline is sent (ago: the server keeps a newer one another device has), and what the server knows is noted.
   */
  function place(r, pid, own) {
    if (!S.data || !S.data.progress) return;
    if (!pid) { if (r.pr && !S.data.progress[r.k]) S.data.progress[r.k] = r.pr; return; }
    if (!own) return;
    if (!r.unsent || !r.pr) { note(r.k); return; }
    var p = r.pr, had = S.data.progress[r.k];
    if (!had || !(had.at > p.at)) S.data.progress[r.k] = p;
    V.api('/api/progress', { body: { k: r.k, p: p.w && !p.p ? p.d : p.p, d: p.d, sk: r.sk || '', n: r.n, t: r.t, ago: Math.max(0, Date.now() - p.at) } }).then(function () { r.unsent = false; V.idb.set(r.k, r, 'dl'); autoDel(r.k); }).catch(function () {}); // (not sent: again the next time the app opens)
  }
  function note(k) {
    var r = items.get(k), p = V.progressOf(k), off = !(S.profile && S.profile.id);
    if (!r || !p || (r.pr && r.pr.at === p.at && r.pr.p === p.p) || (!off && r.pid && r.pid !== S.profile.id)) return;
    r.pr = { p: p.p, d: p.d, w: p.w, at: p.at };
    r.unsent = off || !!(V.unsentProgress && V.unsentProgress()[k]); // (and see progress-unsent, below)
    V.idb.set(k, r, 'dl');
  }
  V.on('progress', note);
  V.on('progress-unsent', function (k) { var r = items.get(k); if (r && r.pr && !r.unsent) { r.unsent = true; V.idb.set(k, r, 'dl'); } });
  V.on('progress-sent', function (b) { var r = items.get(b.k); if (r && r.unsent && r.pr && r.pr.at <= b.at) { r.unsent = false; V.idb.set(b.k, r, 'dl'); autoDel(b.k); } });
  function save(r) { items.set(r.k, r); V.idb.set(r.k, r, 'dl'); V.emit('downloads'); }

  function downloadUrl(k, opts) {
    var q = [];
    if (opts.quality) q.push('height=' + opts.quality);
    if (opts.audio != null) q.push('audio=' + encodeURIComponent(opts.audio));
    else if (opts.audioLang) q.push('audioLang=' + encodeURIComponent(opts.audioLang));
    return '/api/download/' + encodeURIComponent(k) + (q.length ? '?' + q.join('&') : '');
  }

  function start(it, opts) {
    opts = opts || {};
    if (!S.settings.allowDownloads && !S.profile.admin) return V.toast(V.t('Downloads are turned off on this server.'), { error: true });
    if (it.t === 'live' || it.t === 'show') return V.toast(V.t('Only movies, episodes and audio can be downloaded.'), { error: true });
    if (opts.quality === undefined) return chooser(it);
    var url = downloadUrl(it.k, opts);
    var du = opts.quality || opts.audio != null || opts.audioLang ? '' : directUrl(it);
    // Saving it as a file, in the original quality, in Chrome/Edge: straight from the provider into the file.
    if ((!canStore() || opts.asFile) && du && window.showSaveFilePicker && !opts.quiet) {
      // (A file browsers play is copied as it is: an MP3, WebM, FLAC… keeps its own extension, not ".mp4" on
      // something that isn't one. Anything else is converted to MP4 here.)
      var ext0 = V.guessKind(du, {}) === 'native' && (/\.([a-z0-9]{2,5})$/i.exec(du.split(/[?#]/)[0]) || [])[1];
      var ext = ext0 ? '.' + ext0.toLowerCase() : '.mp4';
      var acc = {}; acc[ext === '.mp4' ? 'video/mp4' : /^\.(mp3|m4a|aac|oga|opus|flac|wav)$/.test(ext) ? 'audio/*' : 'video/*'] = [ext];
      var name = String(it.n || 'video').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) + ext;
      var rr = { k: it.k, n: it.n, bytes: 0, size: 0 }, ac0 = new AbortController();
      window.showSaveFilePicker({ suggestedName: name, types: [{ description: V.t('Video'), accept: acc }] }).then(function (fh) {
        return fh.createWritable().then(function (w) {
          V.toast(V.t('Downloading straight from the provider…'));
          return directTo(du, w, rr, ac0, function () {}).then(function () { return w.close(); }, function (e) { return w.abort().catch(function () {}).then(function () { throw e; }); });
        });
      }).then(function () { V.toast(V.t('Saved: {n}', { n: it.n })); }, function (e) {
        if (e && e.name === 'AbortError') return; // (the viewer closed the save window)
        V.toast(V.t('The provider doesn’t allow that from a web page — the server will fetch it instead.'));
        var a0 = document.createElement('a'); a0.href = url; a0.download = ''; document.body.appendChild(a0); a0.click(); a0.remove();
      });
      return;
    }
    if (!canStore() || opts.asFile) {
      var a = document.createElement('a');
      a.href = url; a.download = '';
      document.body.appendChild(a); a.click(); a.remove();
      if (!opts.quiet) V.toast(V.t('Download started — the server converts it to MP4 if needed.'));
      return;
    }
    var show = V.showOf(it);
    var r = { k: it.k, n: it.n, t: it.t, i: it.i || (show || {}).i || '', sk: it.sk || '', show: show ? show.n : '', s: it.s, e: it.e, et: it.et, d: it.d || 0, pid: S.profile.id, status: 'queued', bytes: 0, size: 0, at: Date.now(), quality: opts.quality || 0, u: du };
    if (opts.audio != null) r.audio = opts.audio;
    if (opts.audioLang) r.audioLang = opts.audioLang;
    save(r);
    // (Asked again while it still waits: this choice replaces the waiting one, rather than both going in the queue —
    // the first would download, then the second all over again into the same file.)
    queue = queue.filter(function (x) { return x.k !== r.k; });
    queue.push(r);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    if (!opts.quiet) V.toast(V.t('Added to Downloads'), { action: { label: V.t('View'), fn: function () { V.router.go('#/downloads'); } } });
    pump();
  }

  /**
   * Several episodes at once — a season, the whole series, the ones not watched yet — with one choice of quality.
   * Ones already downloaded (or on their way) are left out. Kept in the app, they download one after another in
   * Downloads; as files, the browser saves them one by one (it may ask once whether this site may save several).
   */
  function startMany(eps, opts) {
    // (Inside the app: this profile's own copies count, not another profile's on this device. As files: nothing to go by.)
    var have = function (k) { var r = items.get(k); return !opts.asFile && r && (!r.pid || r.pid === S.profile.id) && r.status !== 'failed' && r.status !== 'cancelled'; };
    var todo = eps.filter(function (e) { return e && e.k && !have(e.k); });
    if (!todo.length) return V.toast(V.t('Those are all downloaded already.'));
    if (opts.asFile) {
      // One at a time, the next when the server says the one before has finished: twenty at once would take every
      // connection the provider's account has (and twenty conversions on the server).
      V.toast(V.t('Saving {count} as files, one after another — keep this page open. Your browser may ask whether this site may save several.', { count: V.plural(todo.length, 'episode') }), { ms: 9000 });
      var left = todo.slice(), total = todo.length;
      var told = false, nextOne = function (ended0, clear) {
        if (!left.length) return V.toast(total > 1 ? V.t('All {total} episodes have been sent to your browser.', { total: total }) : V.t('Sent to your browser.'));
        // (No connection free at its provider: it waits for one, instead of failing at once like all those after it.)
        if (!clear) return room(left[0].k).then(function (a) { if (a.free !== false) return nextOne(a.ended === undefined ? ended0 : a.ended, true); if (!told) V.toast(V.t('Waiting for a free connection to the provider…')); told = true; setTimeout(function () { nextOne(ended0); }, 10000); });
        start(left.shift(), { quality: opts.quality, audioLang: opts.audioLang, asFile: true, quiet: true });
        var began = Date.now(), going = false;
        var poll = setInterval(function () {
          if (going) return;
          going = true;
          V.api('/api/downloads/active').then(function (r) {
            going = false;
            // (The next one when this one has ended — or never began, which shows after 20 seconds of nothing.)
            if (r.n > 0 && r.ended === ended0) return;
            if (r.ended > ended0 || Date.now() - began > 20000) { clearInterval(poll); nextOne(r.ended); }
          }).catch(function () { going = false; });
        }, 2000);
      };
      V.api('/api/downloads/active').then(function (r) { nextOne(r.ended || 0); }, function () { nextOne(0); });
      return;
    }
    todo.forEach(function (e) { start(e, { quality: opts.quality, audioLang: opts.audioLang, quiet: true }); });
    V.toast(V.tn(todo.length, '{count} added to Downloads', '{count} added to Downloads', { count: V.plural(todo.length, 'episode') }) + (eps.length > todo.length ? ' ' + V.t('({n} downloaded already)', { n: (eps.length - todo.length) }) : ''), { action: { label: V.t('View'), fn: function () { V.router.go('#/downloads'); } } });
  }

  // Keep the profile's language near the top, but leave the original download
  // untouched until the viewer asks the server to pick a particular sound track.
  function audioOptions(series) {
    var preferred = V.pref('audioLang'), langs = [], first = '';
    (S.boot.languages || []).forEach(function (l) {
      var option = '<option value="' + V.esc(l.code) + '">' + V.esc(l.name) + '</option>';
      if (l.code === preferred) first = option; else langs.push(option);
    });
    return '<label class="field"><span>' + V.t('Audio') + '</span><select class="input" data-audio>' +
      '<option value="">' + V.t('No preference') + '</option>' +
      '<optgroup label="' + V.esc(V.t('Preferred audio language')) + '">' + first + langs.join('') + '</optgroup></select></label>' +
      (series ? '<p class="dim small">' + V.t('Each episode uses the chosen language if available, or another main track.') + '</p>' :
        '<button type="button" class="btn sm" data-tracks>' + V.t('Show audio tracks') + '</button>');
  }
  function audioChoice(d) {
    var sel = V.$('[data-audio]', d), v = sel && sel.value;
    return /^\d+$/.test(v) ? { audio: +v } : { audioLang: v || '' };
  }
  // Only inspect a provider's file on request. Language selection works even
  // when its connection limit prevents looking inside before the download.
  function audioTracks(d, it) {
    var btn = V.$('[data-tracks]', d), sel = V.$('[data-audio]', d);
    if (!btn) return;
    btn.onclick = function () {
      btn.disabled = true;
      V.api('/api/probe/' + encodeURIComponent(it.k)).then(function (p) {
        var tracks = p.audio || [];
        if (!tracks.length) { btn.textContent = V.t('No audio tracks found.'); return; }
        var group = document.createElement('optgroup');
        group.label = V.t('Audio tracks');
        tracks.forEach(function (track) {
          var o = document.createElement('option');
          o.value = String(track.i);
          o.textContent = [V.t('Track {x}', { x: track.i + 1 }), V.trackName(track), (track.codec || '').toUpperCase(), track.channels ? track.channels + 'ch' : ''].filter(Boolean).join(' · ');
          group.appendChild(o);
        });
        sel.insertBefore(group, sel.children[1]);
        btn.hidden = true;
        sel.focus();
      }, function (e) { btn.disabled = false; V.fail(e); });
    };
  }

  /** A series' Download: which episodes (this season, the whole series, the ones not watched yet), quality and language. */
  function chooseSeries(show, season) {
    if (!S.settings.allowDownloads && !S.profile.admin) return V.toast(V.t('Downloads are turned off on this server.'), { error: true });
    var stored = canStore();
    V.loadEpisodes(show).then(function (eps) {
      eps = (eps || []).filter(function (e) { return e && e.t === 'episode'; });
      if (!eps.length) return V.toast(V.t('No episodes to download.'), { error: true });
      var seasons = [];
      eps.forEach(function (e) { if (seasons.indexOf(e.s) < 0) seasons.push(e.s); });
      var unwatched = eps.filter(function (e) { var pr = V.progressOf(e.k); return !(pr && pr.w); });
      var cur = season !== undefined && seasons.indexOf(season) >= 0 ? season : seasons[0];
      var opt = function (v, label, n, sel) { return '<option value="' + v + '"' + (sel ? ' selected' : '') + '>' + V.esc(label) + ' (' + V.plural(n, 'episode') + ')</option>'; };
      V.dialog({
        title: V.t('Download “{n}”', { n: show.n }),
        body: '<label class="field"><span>' + V.t('Episodes') + '</span><select class="input" data-which>' +
            seasons.map(function (s) { return opt('s' + s, s ? V.t('Season {s}', { s: s }) : V.t('Specials'), eps.filter(function (e) { return e.s === s; }).length, s === cur); }).join('') +
            (unwatched.length && unwatched.length < eps.length ? opt('new', V.t('Not watched yet'), unwatched.length) : '') +
            (seasons.length > 1 ? opt('all', V.t('The whole series'), eps.length) : '') + '</select></label>' +
          '<label class="field"><span>' + V.t('Quality') + '</span><select class="input" data-q><option value="0">' + V.t('Original') + '</option><option value="1080">1080p</option><option value="720" selected>' + V.t('720p (smaller)') + '</option><option value="480">' + V.t('480p (smallest)') + '</option></select></label>' +
          audioOptions(true) +
          (stored ? '<label class="check"><input type="checkbox" data-file><span>' + V.t('Save as files on this device instead of inside the app') + '</span></label>' : '<p class="dim small">' + V.t('This address isn’t secure (https), so each episode is saved as an MP4 file. On https they can be kept inside the app for offline watching.') + '</p>') +
          '<p class="dim small">' + V.t('They download one at a time. You can keep watching meanwhile; Downloads shows how far along they are.') + '</p>',
        actions: [{ label: V.t('Cancel') }, { label: V.t('Download'), primary: true, fn: function (d) {
          var w = V.$('[data-which]', d).value, q = +V.$('[data-q]', d).value, f = V.$('[data-file]', d);
          var pick = w === 'all' ? eps : w === 'new' ? unwatched : eps.filter(function (e) { return 's' + e.s === w; });
          startMany(pick.slice().sort(function (a, b) { return (a.s - b.s) || (a.e - b.e); }), { quality: q, audioLang: audioChoice(d).audioLang, asFile: !stored || (f && f.checked) });
        } }],
      });
    }, function (e) { V.toast(V.t('Couldn’t get the episodes: {message}', { message: V.tm(e.message) }), { error: true }); });
  }

  function chooser(it) {
    var stored = canStore();
    V.dialog({
      title: V.t('Download “{n}”', { n: it.n }),
      body: '<label class="field"><span>' + V.t('Quality') + '</span><select class="input" data-q><option value="0">' + V.t('Original') + '</option><option value="1080">1080p</option><option value="720" selected>' + V.t('720p (smaller)') + '</option><option value="480">' + V.t('480p (smallest)') + '</option></select></label>' +
        (it.t === 'movie' || it.t === 'episode' ? audioOptions(false) : '') +
        (stored ? '<label class="check"><input type="checkbox" data-file><span>' + V.t('Save as a file on this device instead of inside the app') + '</span></label>' : '<p class="dim small">' + V.t('This address isn’t secure (https), so the video is saved as an MP4 file you open with any player. On https it can be kept inside the app for offline watching.') + '</p>') +
        '<p class="dim small">' + V.t('Original quality can download straight from the provider. Choosing audio or a smaller size uses the server.') + '</p>',
      onOpen: function (d) { audioTracks(d, it); },
      actions: [{ label: V.t('Cancel') }, { label: V.t('Download'), primary: true, fn: function (d) {
        var opts = audioChoice(d), f = V.$('[data-file]', d);
        opts.quality = +V.$('[data-q]', d).value;
        opts.asFile = !stored || (f && f.checked);
        start(it, opts);
      } }],
    });
  }

  /** Has the title's provider a connection for it? (Asked before it begins: it would take the one somebody is watching with.) */
  function room(k) { return V.api('/api/downloads/active?k=' + encodeURIComponent(k)).catch(function () { return {}; }); }
  var WAIT = { wait: 1 }, waitT = null;

  function pump() {
    if (active || !queue.length) return;
    // (One waiting for a free connection is asked for again every 20 seconds; the others, of other providers, go first.)
    var now = Date.now(), n = 0;
    while (n < queue.length && queue[n].till > now) n++;
    clearTimeout(waitT);
    if (n === queue.length) { waitT = setTimeout(pump, 5000); return; }
    var r = queue.splice(n, 1)[0];
    active = { r: r, ac: new AbortController() };
    r.status = 'downloading'; save(r);
    if (r.u && !r.viaServer) {
      var ac = active.ac, wd = null, cur0 = active;
      r.direct = true;
      navigator.storage.getDirectory().then(function (dir) { return dir.getFileHandle(fileName(r.k), { create: true }); })
        .then(function (fh) { return fh.createWritable(); })
        .then(function (w) { wd = w; return directTo(r.u, w, r, ac); })
        .then(function () { return wd.close(); })
        .then(function () {
          r.status = 'done'; r.doneAt = Date.now();
          return navigator.storage.getDirectory().then(function (dir) { return dir.getFileHandle(fileName(r.k)); }).then(function (fh) { return fh.getFile(); }).then(function (f) { r.size = r.bytes = f.size; });
        })
        .then(function () { save(r); V.toast(V.t('Downloaded: {n}', { n: r.n })); active = null; if (cur0.done) cur0.done(); pump(); }, function (e) {
          var stop = function () { if (active === cur0) active = null; if (cur0.done) cur0.done(); };
          (wd ? wd.abort().catch(function () {}) : Promise.resolve()).then(function () {
            if (e && e.name === 'AbortError' || ac.signal.aborted) { r.status = 'cancelled'; stop(); if (!cur0.removing) remove(r.k, true); pump(); return; }
            // No room left: fetching it again through the server wouldn't help.
            if (full(e)) {
              r.status = 'failed'; r.error = FULL_MSG; stop(); save(r);
              V.toast(V.t('Download failed: {FULL_MSG}', { FULL_MSG: FULL_MSG }), { error: true });
              navigator.storage.getDirectory().then(function (dir) { return dir.removeEntry(fileName(r.k)); }).catch(function () {}).then(pump);
              return;
            }
            // The provider doesn't let web pages read it (or the file is something else): the server does it.
            r.viaServer = true; r.direct = false; r.bytes = 0; r.progress = 0; stop();
            queue.unshift(r); pump();
          });
        });
      return;
    }
    var res, w, reader, last = 0, cur = active;
    // Copy the download into the app's private storage piece by piece.
    var copy = function () {
      return reader.read().then(function (chunk) {
        if (chunk.done) return;
        return w.write(chunk.value).then(function () {
          r.bytes += chunk.value.length;
          if (Date.now() - last > 700) { last = Date.now(); save(r); }
          return copy();
        });
      });
    };
    room(r.k).then(function (a) {
      if (a.free === false) throw WAIT;
      r.wait = false;
      return fetch(downloadUrl(r.k, r), { signal: cur.ac.signal, credentials: 'same-origin' });
    }).then(function (x) {
      res = x;
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'HTTP ' + res.status); });
      r.size = Number(res.headers.get('Content-Length')) || 0;
      r.dur = Number(res.headers.get('X-Duration')) || r.d || 0;
      r.type = res.headers.get('Content-Type') || 'video/mp4';
      return navigator.storage.getDirectory();
    }).then(function (dir) { return dir.getFileHandle(fileName(r.k), { create: true }); })
      .then(function (fh) { return fh.createWritable(); })
      .then(function (writable) { w = writable; reader = res.body.getReader(); return copy(); })
      .then(function () { return w.close(); })
      .then(function () {
        r.status = 'done'; r.size = r.bytes; r.doneAt = Date.now();
        save(r);
        V.toast(V.t('Downloaded: {n}', { n: r.n }));
      }, function (e) {
        // Close the half-written file first (an open one can't be deleted, and its part would stay and use space).
        if (reader) reader.cancel().catch(function () {});
        return (w ? w.abort().catch(function () {}) : Promise.resolve()).then(function () {
          if (e && e.name === 'AbortError' || cur.ac.signal.aborted) { r.status = 'cancelled'; if (active === cur) active = null; if (!cur.removing) return remove(r.k, true); return; }
          // (Its connection was needed by somebody watching: it waits for one, and begins again. 3.0.10)
          return (e === WAIT ? Promise.resolve({ gave: true }) : room(r.k)).then(function (a) {
          if (a.gave && !cur.ac.signal.aborted) { r.status = 'queued'; r.wait = true; r.bytes = 0; r.till = Date.now() + 20000; queue.push(r); save(r); return; }
          r.status = 'failed'; r.error = full(e) ? FULL_MSG : e && e.name === 'TypeError' ? V.en('Can’t reach the server.') : (e && e.message) || V.t('unknown error'); // (a connection cut half-way: the browser's own words for it — "network error", "Load failed" — are English, whatever the app's language)
          save(r); // (3.0.10: this stood behind the note above, on its line: a failed download went on showing as downloading, and as "Interrupted" the next day)
          V.toast(V.t('Download failed: {error}', { error: V.tm(r.error) }), { error: true });
          return navigator.storage.getDirectory().then(function (dir) { return dir.removeEntry(fileName(r.k)); }).catch(function () {});
          });
        });
      }).then(function () { if (active === cur) active = null; if (cur.done) cur.done(); pump(); });
  }

  function remove(k, quiet) {
    queue = queue.filter(function (x) { return x.k !== k; });
    // Downloading now: stop it, and wait until its file is closed before deleting it.
    var stopped = Promise.resolve();
    if (active && active.r.k === k) {
      var a = active;
      a.removing = true;
      stopped = new Promise(function (res) { a.done = res; setTimeout(res, 5000); }); // (not forever, whatever happens)
      a.ac.abort();
    }
    var gone = stopped.then(function () {
      return navigator.storage && navigator.storage.getDirectory ? navigator.storage.getDirectory().then(function (dir) { return dir.removeEntry(fileName(k)); }).catch(function () {}) : null;
    });
    return gone.then(function () {
      items.delete(k);
      return V.idb.del(k, 'dl');
    }).then(function () {
      V.emit('downloads');
      if (!quiet) V.toast(V.t('Removed from this device'));
    });
  }

  function play(k) {
    var r = items.get(k);
    if (!r) return Promise.resolve();
    return navigator.storage.getDirectory().then(function (dir) { return dir.getFileHandle(fileName(k)); })
      .then(function (fh) { return fh.getFile(); })
      .then(function (file) {
        var url = URL.createObjectURL(file);
        // Let the file go once the player has moved on (checked just after a teardown: a retry or "Watch again" loads
        // this same file again; closing the player or playing something else doesn't).
        var off = V.on('player-teardown', function (p) {
          setTimeout(function () { if (!p.it || p.it.offlineUrl !== url) { off(); URL.revokeObjectURL(url); } }, 0);
        });
        var base = V.entry(k) || { k: r.k, n: r.n, t: r.t, i: r.i, sk: r.sk, s: r.s, e: r.e, et: r.et, d: r.dur || r.d };
        V.play(Object.assign({}, base, { offlineUrl: url, d: r.dur || base.d }));
      }).catch(function () { V.toast(V.t('That download is missing. Download it again.'), { error: true }); });
  }

  // Remove downloads you've finished watching (if the profile wants that).
  // (Not while this very copy plays: it counts as watched at 92%, or from the start when it was watched before, and
  // its file is read as it plays — deleting it then cut off the rest. It goes once the player has moved on.)
  var laterDel = {};
  var playingCopy = function (k) { var w = V.watch && V.watch.it; return !!(w && w.k === k && w.offlineUrl); };
  var autoDel = function (k) {
    if (!V.pref('autoDeleteWatched')) return;
    var p = V.progressOf(k), r = items.get(k);
    if (!(p && p.w && r && r.status === 'done') || r.unsent) return; // (unsent: once the server has heard it was watched — place, above)
    if (playingCopy(k)) { laterDel[k] = 1; return; }
    delete laterDel[k];
    remove(k, true);
  };
  V.on('progress', autoDel);
  V.on('player-teardown', function () {
    setTimeout(function () { Object.keys(laterDel).forEach(function (k) { if (!playingCopy(k)) { delete laterDel[k]; autoDel(k); } }); }, 0);
  });

  return { busy: function () { return !!(active || queue.length); }, start: start, startMany: startMany, chooseSeries: chooseSeries, remove: remove, play: play, load: load, list: function () { return Array.from(items.values()).sort(function (a, b) { return b.at - a.at; }); }, canStore: canStore, retry: function (k) { var r = items.get(k); if (r) { r.status = 'queued'; r.bytes = 0; r.viaServer = false; save(r); queue.push(r); pump(); } } };
})();

V.route('downloads', function (view) {
  // The title and progress of one row (what changes while it downloads).
  var rowBody = function (r) {
    var pct = r.size ? r.bytes / r.size : 0;
    return '<b>' + V.esc(r.show ? r.show + ' · S' + r.s + ':E' + r.e : r.n) + '</b>' +
      '<span class="dim">' + (r.status === 'done' ? V.fmtSize(r.size) + (r.quality ? ' · ' + r.quality + 'p' : '') : r.status === 'downloading' ? (r.progress !== undefined && r.direct && !r.size ? V.t('Converting in this browser · {n}%', { n: Math.round(r.progress * 100) }) : V.fmtSize(r.bytes) + (r.size ? ' ' + V.t('of {size}', { size: V.fmtSize(r.size) }) : r.direct ? ' ' + V.t('(straight from the provider)') : ' ' + V.t('(converting on the server)'))) : r.status === 'failed' ? V.t('Failed: {esc}', { esc: V.esc(V.tm(r.error) || '') }) : r.wait ? V.t('Waiting for a free connection') : V.t('Waiting…')) + '</span>' +
      (r.status === 'downloading' ? (r.progress !== undefined && r.direct && !r.size ? '<span class="bar"><i style="width:' + Math.round(r.progress * 100) + '%"></i></span>' : '<span class="bar"><i style="width:' + (r.size ? pct * 100 : 30) + '%"' + (r.size ? '' : ' class="indet"') + '></i></span>') : '');
  };
  var shape = null, bodies = []; // which rows are drawn, in order, with their status (their buttons depend on it); what each says
  var usage = function () {
    if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(function (e) { var u = V.$('[data-usage]', view); if (u) u.textContent = V.t('{size} used of {size2} available', { size: V.fmtSize(e.usage || 0), size2: V.fmtSize(e.quota || 0) }); });
  };
  var draw = function () {
    var list = V.downloads.list().filter(function (r) { return !S.profile || !S.profile.id || r.pid === S.profile.id || !r.pid; });
    // While something downloads this runs every half second or so: when the same rows are there, only rewrite the
    // text and bar of the ones that changed, rather than the whole page with its pictures (slow on TV browsers).
    var now = list.map(function (r) { return r.k + '\n' + r.status; }).join('\n\n');
    if (now === shape && list.length && V.$('.dl-list', view)) {
      var rows = V.$$('.dl-list > li', view);
      list.forEach(function (r, i) {
        var body = rowBody(r), el = rows[i] && V.$('.dl-b', rows[i]);
        if (el && body !== bodies[i]) { el.innerHTML = body; bodies[i] = body; }
      });
      usage();
      return;
    }
    shape = now;
    bodies = list.map(rowBody);
    view.innerHTML = V.pageHead(V.t('Downloads'), '<div class="page-tools"><span class="dim" data-usage></span></div>') +
      (V.downloads.canStore() ? '' : '<p class="note">' + V.icon('info') + ' ' + V.t('This address isn’t secure (https), so downloads are saved as MP4 files instead of inside the app. See the README to turn on https.') + '</p>') +
      (list.length ? '<ul class="dl-list">' + list.map(function (r, i) {
        return '<li data-k="' + V.esc(r.k) + '">' + V.art(r.i, r.n, 'art dl-art') + '<div class="dl-b">' + bodies[i] + '</div>' +
          (r.status === 'done' ? '<button class="btn sm primary" data-d="play">' + V.icon('play') + ' ' + V.t('Play') + '</button>' : r.status === 'failed' ? '<button class="btn sm" data-d="retry">' + V.t('Retry') + '</button>' : '') +
          '<button class="icon-btn" data-d="del" aria-label="' + V.t('Delete download') + '">' + V.icon('trash') + '</button></li>';
      }).join('') + '</ul>' : V.empty(V.t('No downloads'), V.t('Use {icon} on a film, an episode or a series (a season, or all of it) to watch it without a connection.', { icon: V.icon('download', 'tiny') }), '', 'download')) +
      '<label class="check"><input type="checkbox" data-auto' + (V.pref('autoDeleteWatched') ? ' checked' : '') + '><span>' + V.t('Delete downloads automatically once watched') + '</span></label>';
    usage();
    var auto = V.$('[data-auto]', view);
    if (auto) auto.onchange = function (e) { V.setPref('autoDeleteWatched', e.target.checked); };
  };
  draw();
  view.addEventListener('click', function (e) {
    var b = e.target.closest('[data-d]'); if (!b) return;
    var k = b.closest('[data-k]').dataset.k;
    if (b.dataset.d === 'play') V.downloads.play(k);
    else if (b.dataset.d === 'retry') V.downloads.retry(k);
    else V.confirm(V.t('Delete this download from this device?'), { ok: V.t('Delete'), danger: true }).then(function (ok) { if (ok) V.downloads.remove(k); });
  });
  var off = V.on('downloads', V.throttle(draw, 500));
  V.pageCleanup = off;
});
