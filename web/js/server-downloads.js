/* Save films and episodes in a shared folder. Only the server knows the paths.
   Keep the existing device download available even when the server is offline. */
'use strict';
(function () {
  var api = '/api/server-downloads', admin = '/api/admin/server-downloads';
  var dl = V.serverDownloads = {};
  function enabled() { return S.settings && S.settings.serverDownloads && S.profile && !S.profile.guest && !S.offline; }

  dl.selected = function (d) {
    var target = V.$('[data-destination]', d);
    return target && target.value === 'server';
  };

  dl.picker = function (d) {
    if (!enabled()) return;
    V.api(api).then(function (a) {
      if (!a.destinations.length || !document.documentElement.contains(d)) return;
      var fields = document.createElement('div'), device = V.$('[data-device-only]', d);
      fields.innerHTML = '<label class="field"><span>' + V.t('Destination') + '</span><select class="input" data-destination>' +
        '<option value="device">' + V.t('This device') + '</option><option value="server">' + V.t('Server') + '</option></select></label>' +
        '<div data-folder hidden><label class="field"><span>' + V.t('Library') + '</span><select class="input" data-library>' +
        a.destinations.map(function (f) { return '<option value="' + V.esc(f.id) + '">' + V.esc(f.name) + '</option>'; }).join('') +
        '</select></label><p class="dim small">' + V.t('The server saves the video in this shared library. You can close the app after adding it to the queue.') + '</p></div>';
      var quality = V.$('[data-q]', d).closest('label');
      quality.parentNode.insertBefore(fields, quality);
      V.$('[data-destination]', d).onchange = function () {
        var on = dl.selected(d);
        V.$('[data-folder]', d).hidden = !on;
        device.hidden = on;
        V.$('.dlg-f .primary', d).textContent = on ? V.t('Add to queue') : V.t('Download');
      };
    }, function () { /* Keep device downloads working without a connection. */ });
  };

  dl.add = function (d, items, sk) {
    var body = {
      keys: items.map(function (i) { return i.k; }), sk: sk,
      destination: V.$('[data-library]', d).value, height: +V.$('[data-q]', d).value,
      audioLang: V.pref('audioLang') || '',
    };
    return V.api(api, { body: body }).then(function () {
      V.toast(V.t('Added to server downloads'), { action: { label: V.t('View'), fn: function () { V.router.go('#/downloads'); } } });
    });
  };

  // Keep the server queue independent of the files stored on this device.
  dl.queue = function () {
    if (!enabled()) return null;
    var el = document.createElement('section'), stopped = false, timer, version = 0, last = '';
    function render(a) {
      var pending = a.jobs.filter(function (j) { return j.state === 'queued' || j.state === 'waiting'; });
      var names = Object.create(null);
      a.destinations.forEach(function (f) { names[f.id] = f.name; });
      var states = { queued: V.t('Queued'), waiting: V.t('Waiting for a free connection'), running: V.t('Saving'), done: V.t('Saved'), failed: V.t('Failed'), cancelled: V.t('Cancelled') };
      function button(action, label, icon) {
        return '<button type="button" data-do="' + action + '" class="' + (icon ? 'icon-btn' : 'btn sm') + '" aria-label="' + V.esc(label) + '">' +
          (icon ? V.icon(icon) : V.esc(label)) + '</button>';
      }
      var html = !a.destinations.length && !a.jobs.length ? '' :
        '<div class="card-sec"><h2>' + V.t('Server downloads') + '</h2>' +
        (a.jobs.length ? '<ul class="hist">' + a.jobs.map(function (j) {
          var pos = pending.indexOf(j), active = pos >= 0 || j.state === 'running';
          var info = [names[j.destination], j.height ? j.height + 'p' : V.t('Original'), j.audioLang, states[j.state], j.bytes ? V.fmtSize(j.bytes) : ''].filter(Boolean).join(' · ');
          return '<li data-job="' + V.esc(j.id) + '"><div class="hist-b"><b>' + V.esc(j.title) + '</b><span class="dim">' + V.esc(info) + '</span>' +
            (j.error ? '<span class="err">' + V.esc(V.tm(j.error)) + '</span>' : '') + '</div>' +
            (pos > 0 ? button('up', V.t('Move up'), 'up') : '') +
            (pos >= 0 && pos < pending.length - 1 ? button('down', V.t('Move down'), 'down') : '') +
            (j.state === 'failed' || j.state === 'cancelled' ? button('retry', V.t('Retry')) : '') +
            (active ? button('cancel', V.t('Cancel')) : button('clear', V.t('Remove from history'), 'x')) + '</li>';
        }).join('') + '</ul>' : '<p class="dim">' + V.t('No server downloads yet.') + '</p>') + '</div><h2>' + V.t('This device') + '</h2>';
      if (html === last) return;
      var focus = el.contains(document.activeElement) && document.activeElement.closest('[data-do]');
      var job = focus && focus.closest('[data-job]').dataset.job;
      last = html;
      el.innerHTML = html;
      if (job) V.$$('[data-job]', el).forEach(function (row) {
        if (row.dataset.job !== job) return;
        var b = V.$('[data-do="' + focus.dataset.do + '"]', row) || V.$('button', row);
        if (b) b.focus();
      });
    }
    function fetchJobs(update) {
      var current = ++version;
      clearTimeout(timer);
      update.then(function (a) {
        if (stopped || version !== current) return;
        render(a);
        var busy = a.jobs.some(function (j) { return ['queued', 'running', 'waiting'].indexOf(j.state) >= 0; });
        timer = setTimeout(poll, busy ? 2500 : 15000);
      }, function (e) {
        if (stopped || version !== current) return;
        if (!last) el.innerHTML = V.failed(e);
        timer = setTimeout(poll, 15000);
      });
    }
    function poll() {
      if (document.hidden) timer = setTimeout(poll, 5000);
      else fetchJobs(V.api(api));
    }
    el.onclick = function (e) {
      var b = e.target.closest('[data-do]');
      if (!b || b.disabled) return;
      var action = b.dataset.do, path = api + '/' + encodeURIComponent(b.closest('[data-job]').dataset.job);
      function send(ok) {
        if (!ok || stopped) return;
        b.disabled = true;
        fetchJobs((action === 'cancel' || action === 'clear' ? V.del(path) : V.put(path, { move: action })).then(function (a) {
          b.disabled = false;
          return a;
        }, function (err) { b.disabled = false; V.fail(err); throw err; }));
      }
      if (action === 'cancel') V.confirm(V.t('Cancel this server download?'), { ok: V.t('Cancel download'), danger: true }).then(send);
      else send(true);
    };
    poll();
    return { el: el, stop: function () { stopped = true; clearTimeout(timer); } };
  };

  (V.adminExtraTabs = V.adminExtraTabs || []).push(['server-downloads', V.t('Server downloads'), 'dvr']);
  V.adminTabs['server-downloads'] = function (body) {
    function draw(a) {
      body.innerHTML = '<section class="card-sec"><h2>' + V.t('Destination libraries') + '</h2>' +
        '<p class="dim">' + V.t('Choose which shared folders people can save films and episodes to. Leave all unchecked to turn off server downloads.') + '</p>' +
        a.folders.map(function (f) {
          return '<label class="check"><input type="checkbox" data-lib value="' + V.esc(f.id) + '"' +
            (a.destinations.indexOf(f.id) >= 0 ? ' checked' : '') + (!f.writable ? ' disabled' : '') + '><span>' + V.esc(f.name) +
            (f.writable ? '' : ' · ' + V.t('Read only')) + '</span></label>';
        }).join('') +
        '<p><a href="#/admin/lists">' + V.t('Manage lists') + '</a></p>' +
        '<label class="field"><span>' + V.t('Who can save to the server') + '</span><select class="input" data-access>' +
        [['admin', V.t('Admins only')], ['priority', V.t('Priority profiles and admins')], ['everyone', V.t('Everyone')]].map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === a.access ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></label><div class="btn-row"><button class="btn primary" data-save>' + V.t('Save') +
        '</button><a class="btn" href="#/downloads">' + V.t('Downloads') + '</a></div></section>';
      var save = V.$('[data-save]', body);
      save.onclick = function () {
        save.disabled = true;
        var ids = V.$$('[data-lib]:checked:not(:disabled)', body).map(function (i) { return i.value; });
        V.put(admin, { destinations: ids, access: V.$('[data-access]', body).value }).then(function (updated) {
          S.settings.serverDownloads = updated.destinations.length > 0;
          V.toast(V.t('Saved'));
          draw(updated);
        }, function (err) { save.disabled = false; V.fail(err); });
      };
    }
    V.api(admin).then(draw, function (e) { body.innerHTML = V.failed(e); });
  };
})();
