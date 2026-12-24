'use strict';
// 3.0.10: phones and tablets, the installed app, and accessibility. The page's own files run in a small stand-in for a browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** An element that takes whatever is asked of it. */
function node(tag = 'div') {
  const L = {}, A = {};
  const n = { tagName: tag.toUpperCase(), style: {}, dataset: {}, children: [], hidden: false, value: '', innerHTML: '', textContent: '', className: '', q: {}, isConnected: true,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute(k, v) { A[k] = v; }, getAttribute: (k) => (k in A ? A[k] : null), removeAttribute(k) { delete A[k]; }, append() {}, appendChild(c) { n.children.push(c); return c; }, remove() {}, focus() {}, contains: () => true, closest: () => null,
    querySelector: (q) => (q in n.q ? n.q[q] : (n.q[q] = node())), querySelectorAll: () => [], cloneNode: () => node(), addEventListener(t, f) { (L[t] = L[t] || []).push(f); }, removeEventListener() {}, fire(t, e) { (L[t] || []).forEach((f) => f(e || {})); } };
  return n;
}
/** The app's files with a server that answers what `serve(method, path, body)` returns: { status, body } or 'offline'. */
function page(files, serve, over = {}) {
  const calls = [], ls = over.ls || {};
  const doc = Object.assign(node(), { body: node('body'), documentElement: Object.assign(node('html'), over.doc || {}), createElement: node, cookie: '', readyState: 'loading', hidden: false, activeElement: null });
  const store = { getItem: (k) => (k in ls ? ls[k] : null), setItem(k, v) { ls[k] = String(v); }, removeItem(k) { delete ls[k]; } };
  const w = Object.assign({ console: { log() {}, warn() {}, error() {} }, document: doc, navigator: { userAgent: 'Test', onLine: true, maxTouchPoints: 0 }, location: { hash: '#/home', protocol: 'https:', host: 'x', origin: 'https://x', search: '', replace() {}, reload() { w.reloads = (w.reloads || 0) + 1; } }, history: {},
    setTimeout: (f, ms) => { const t = setTimeout(f, over.ms ? over.ms(ms) : ms); if (t.unref && ms > 1000) t.unref(); return t; }, clearTimeout, setInterval: () => 0, clearInterval() {}, addEventListener() {}, Blob, ArrayBuffer, URL, URLSearchParams, Map, Set, Promise, AbortController,
    matchMedia: () => ({ matches: false, addEventListener() {} }), localStorage: store, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, screen: {}, innerWidth: 390, innerHeight: 844,
    fetch: async (p, o = {}) => {
      const body = typeof o.body === 'string' ? JSON.parse(o.body) : o.body;
      calls.push([o.method || 'GET', p, body]);
      const a = await serve(o.method || 'GET', p, body);
      if (a === 'offline') throw new TypeError('Failed to fetch');
      if (a.raw) return a.raw;
      const text = JSON.stringify(a.body === undefined ? null : a.body);
      return { ok: !(a.status >= 400), status: a.status || 200, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) };
    } }, over.w || {});
  w.window = w; w.self = w;
  vm.createContext(w);
  for (const f of ['i18n.js', 'core.js', ...files]) { vm.runInContext(read('web/js/' + f), w, { filename: f }); w.V.route = w.V.route || (() => {}); }
  const V = w.V, S = V.S;
  V.toasts = []; V.toast = (m, o) => { V.toasts.push((o && o.error ? '!' : '') + m); }; V.reportError = null;
  V.router = { refresh() {}, go() {}, render() {} }; V.updateUnread = () => {};
  return { w, V, S, calls, ls };
}
const data = (over) => ({ prefs: {}, progress: {}, history: [], list: [], favs: [], hidden: [], ratings: {}, bookmarks: [], reminders: [], searches: [], ...over });

// ---------------------------------------------------------------- the installed app
/** The service worker, with its caches and the network it's given. */
function worker(net, had = {}, version = 'v2') {
  const on = {}, stores = new Map(Object.entries(had).map(([n, o]) => [n, new Map(Object.entries(o))]));
  const box = (n) => { const m = stores.get(n) || stores.set(n, new Map()).get(n); return { put: async (u, r) => { m.set(u, r); }, match: async (u) => m.get(u) }; };
  const w = { URL, Promise, Date, Response: { error: () => ({ err: true }) }, location: { origin: 'https://x' }, clearTimeout, setTimeout: (f, ms) => setTimeout(f, ms / 100),
    caches: { open: async (n) => box(n), match: async (u) => { for (const m of stores.values()) if (m.has(u)) return m.get(u); }, keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n) },
    fetch: (u) => net(typeof u === 'string' ? u : u.url.replace('https://x', '')) };
  w.self = { addEventListener: (n, f) => { on[n] = f; }, skipWaiting() {}, clients: { claim() {} } };
  vm.createContext(w); vm.runInContext(read('web/sw.js').replace('__VERSION__', version), w);
  const life = async (n) => { let p; on[n]({ waitUntil: (x) => { p = x; } }); await p; };
  const get = (p, mode = 'no-cors') => { let r; on.fetch({ request: { url: 'https://x' + p, method: 'GET', mode }, respondWith: (x) => { r = x; }, waitUntil() {} }); return r; };
  return { stores, life, get };
}
const reply = (text, from) => ({ ok: true, status: 200, redirected: false, from, headers: { get: () => 'app' }, text: async () => text, clone() { return this; } });

test('the installed app keeps its texts in the household’s language over an update, and from the first visit', async () => {
  const html = '<script src="/lang/fr.js?v=v2" defer></script>';
  const net = async (u) => reply(u === '/' ? html : u, 'net');
  const w = worker(net, { 'app-v1': { '/': reply(html), '/lang/fr.js': reply('old') } });
  await w.life('install'); await w.life('activate');
  assert.deepStrictEqual([...w.stores.keys()], ['app-v2']);
  assert.strictEqual(await w.stores.get('app-v2').get('/lang/fr.js').text(), '/lang/fr.js?v=v2');
  // (Not to be had just then: the one from before.)
  const w2 = worker(async (u) => { if (/lang/.test(u)) throw new TypeError('x'); return net(u); }, { 'app-v1': { '/lang/fr.js': reply('old') } });
  await w2.life('install'); await w2.life('activate');
  assert.strictEqual(await w2.stores.get('app-v2').get('/lang/fr.js').text(), 'old');
});

test('a line that’s there but brings nothing: the saved app opens after a few seconds, its files without waiting as long each', async () => {
  const saved = { '/': reply('', 'saved'), '/app.js': reply('', 'saved') };
  const w = worker(() => new Promise(() => {}), { 'app-v2': saved });
  const wait = (p) => Promise.race([p, tick(200).then(() => ({ from: 'nothing' }))]);
  const t0 = Date.now();
  assert.strictEqual((await wait(w.get('/', 'navigate'))).from, 'saved');
  assert.ok(Date.now() - t0 >= 55, 'not before its time');
  const t1 = Date.now();
  assert.strictEqual((await wait(w.get('/app.js?v=v2'))).from, 'saved');
  assert.ok(Date.now() - t1 < 40, 'at once');
  assert.strictEqual((await wait(w.get('/lang/fr.js?v=v2'))).from, 'nothing', 'nothing saved: the network’s to bring');
  // An answer in time is the network's.
  const w2 = worker(async () => reply('', 'net'), { 'app-v2': saved });
  assert.strictEqual((await w2.get('/', 'navigate')).from, 'net');
});

test('a new version waits for a film started, a letter typed or a dialog opened just before the page loads again', async () => {
  const run = async (during, over = {}) => {
    const { V, w } = page(['realtime.js'], () => ({ body: {} }), { ms: (ms) => (ms === 1500 ? 10 : ms) });
    let dlg = null;
    w.document.querySelector = (q) => (/^script/.test(q) ? { getAttribute: () => '/app.js?v=old' } : /dialog/.test(q) ? dlg : null);
    V.$ = w.document.querySelector; V.$$ = () => []; V.watch = { it: null }; Object.assign(w.document.body.dataset, over);
    const kept = {}; V.ls.session = (k, v) => (v === undefined ? kept[k] : (kept[k] = v));
    V.newAppThere = () => Promise.resolve(true);
    V.checkApp('new');
    if (during) during(V, (d) => { dlg = d; });
    await tick(40);
    return [w.reloads || 0, V.toasts.length];
  };
  assert.deepStrictEqual(await run(), [1, 0], 'nobody busy: at once');
  assert.deepStrictEqual(await run((V) => { V.watch.it = {}; }), [0, 1]);
  assert.deepStrictEqual(await run((V) => { V.$$ = () => [{ type: 'text', value: 'x', defaultValue: '' }]; }), [0, 1]);
  assert.deepStrictEqual(await run((V, open) => { open({}); }), [0, 1]);
  assert.deepStrictEqual(await run((V) => { V.searchTypeAhead = { take() {} }; }), [0, 1]);
  assert.deepStrictEqual(await run(null, { page: 'multiview' }), [0, 1], 'four channels at once are being watched too');
});

test('download audio inspects tracks only on request and sends even track zero through the server', async () => {
  const { V, S, w, calls } = page(['downloads.js'], () => ({ body: { audio: [{ i: 0, title: '<title>', codec: 'aac' }] } }));
  S.boot = { languages: [{ code: 'de', name: 'German' }] }; S.settings = { allowDownloads: true }; S.profile = { id: 'p' };
  V.pref = () => 'de'; V.trackName = (t) => t.title;
  const d = node('dialog'), sel = d.querySelector('[data-audio]'), paths = [];
  sel.insertBefore = (group) => { sel.group = group; };
  let opts;
  V.dialog = (o) => { opts = o; o.onOpen(d); };
  w.document.createElement = (tag) => {
    const n = node(tag);
    n.click = () => paths.push(n.href);
    return n;
  };
  V.downloads.start({ t: 'movie', n: 'Film', k: 'some/key', u: 'https://example.test/a.mp4' });
  assert.match(opts.body, /value="de">German/);
  assert.strictEqual(calls.length, 0);
  d.querySelector('[data-tracks]').onclick();
  await tick(5);
  assert.strictEqual(calls[0][1], '/api/probe/some%2Fkey');
  assert.match(sel.group.children[0].textContent, /<title>/);
  sel.value = '0';
  d.querySelector('[data-q]').value = '0';
  opts.actions[1].fn(d);
  assert.deepStrictEqual(paths, ['/api/download/some%2Fkey?audio=0']);
});

test('a season saved inside the app keeps its audio choice in the queue, including on retry', async () => {
  const { V, S, w, calls } = page(['downloads.js'], (m, p) => (/^\/api\/download\//.test(p) ? { status: 502, body: { error: 'Offline' } } : { body: {} }),
    { w: { isSecureContext: true, FileSystemFileHandle: Object.assign(function () {}, { prototype: { createWritable() {} } }) } });
  S.boot = { languages: [{ code: 'de', name: 'German' }] }; S.settings = { allowDownloads: true }; S.profile = { id: 'p' };
  w.navigator.storage = { getDirectory: async () => ({ removeEntry: async () => {} }) };
  V.idb = { set() {} }; V.pref = () => 'de'; V.showOf = V.progressOf = () => null;
  V.loadEpisodes = async () => [2, 1].map((e) => ({ t: 'episode', k: 'ep' + e, n: 'Episode ' + e, s: 1, e }));
  let opts;
  V.dialog = (o) => { opts = o; };
  V.downloads.chooseSeries({ n: 'Show' });
  await tick();
  assert.doesNotMatch(opts.body, /data-tracks/);
  const d = node('dialog');
  d.querySelector('[data-which]').value = 's1';
  d.querySelector('[data-audio]').value = 'de';
  d.querySelector('[data-q]').value = '480';
  opts.actions[1].fn(d);
  await tick(5);
  V.downloads.retry('ep1');
  await tick(5);
  const saved = calls.map((c) => c[1]).filter((p) => p.startsWith('/api/download/'));
  assert.deepStrictEqual(saved, [1, 2, 1].map((n) => '/api/download/ep' + n + '?height=480&audioLang=de'));
});

test('a download that fails is shown and kept as failed, not as still downloading', async () => {
  const kept = {}, fail = { ok: false, status: 502, json: async () => ({ error: 'The provider refused.' }) };
  const { V, S, w } = page(['downloads.js'], (m, p) => (/^\/api\/download\//.test(p) ? { raw: fail } : { body: {} }),
    { w: { isSecureContext: true, FileSystemFileHandle: Object.assign(function () {}, { prototype: { createWritable() {} } }) } });
  w.navigator.storage = { getDirectory: async () => ({ removeEntry: async () => {} }) };
  V.idb = { set: async (k, r) => { kept[k] = r.status; }, all: async () => [], del: async () => {} }; 
  V.showOf = () => null; V.guessKind = () => 'hls'; S.settings = { allowDownloads: true }; S.profile = { id: 'p' };
  let said = 0; V.on('downloads', () => { said++; });
  V.downloads.start({ k: 'f1', t: 'movie', n: 'Film' }, { quality: 720 });
  await tick(5); const before = said; await tick(20);
  assert.strictEqual(V.downloads.list()[0].status, 'failed');
  assert.strictEqual(kept.f1, 'failed', 'on this device too');
  assert.ok(before >= 1 && said >= 2, 'and the page is told');
});

// ---------------------------------------------------------------- phones and tablets
const css = JSON.parse(read('web/order.json')).css.map((f) => read('web/css/' + f)).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
/** The rules inside every @media whose query is exactly `q`. */
const media = (q) => { let out = ''; for (let at = css.indexOf('@media ' + q + ' {'); at >= 0; at = css.indexOf('@media ' + q + ' {', at + 1)) { let i = css.indexOf('{', at) + 1, d = 1; const from = i; for (; d; i++) d += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0; out += css.slice(from, i - 1); } return out; };

test('touch sizes, 16px boxes and the notch are seen to on a phone held sideways and a tablet too, never on a TV', () => {
  const wide = media('(pointer: coarse) and (min-width: 761px)'), any = media('(pointer: coarse)');
  assert.match(wide, /html:not\(\.tv\) \.btn\.sm[^}]*min-height: 2\.5rem/);
  assert.match(wide, /html:not\(\.tv\) #topbar \.mainnav a \{[^}]*min-height: 2\.75rem/);
  assert.match(any, /\.icon-btn\.sm::after \{ content: ''; position: absolute; top: -4px/);
  assert.match(any, /html:not\(\.tv\) select \{ font-size: max\(16px, 1em\)/);
  assert.match(any, /--gutter: max\([^;]*safe-area-inset-left[^;]*safe-area-inset-right/);
  assert.match(css, /\n\.rn\.rn-strip \.rn-secs \{ margin: 0 calc\(var\(--gutter\) \* -1\); padding: \.4rem var\(--gutter\)/); // (at every width)
});

test('no words in the style sheets: they’d be in English for everyone', () => {
  assert.deepStrictEqual(css.match(/content: *['"][A-Za-z][^'"]{3,}['"]/g), null);
});

test('with a phone’s keyboard up, dialogs keep to what’s left of the screen — not when the page is only zoomed in', () => {
  const L = {}, vv = { height: 844, offsetTop: 0, scale: 1, addEventListener: (n, f) => { L[n] = f; } }, cls = new Set(), vars = {};
  const { w } = page([], () => ({ body: {} }), { w: { visualViewport: vv, }, doc: { classList: { toggle: (c, on) => { cls[on ? 'add' : 'delete'](c); } }, style: { setProperty: (k, v) => { vars[k] = v; } } } });
  assert.ok(L.resize, 'watched');
  vv.height = 500; vv.offsetTop = 40; L.resize();
  assert.deepStrictEqual([[...cls], vars], [['kb'], { '--vvh': '500px', '--vvt': '40px' }]);
  vv.scale = 2; vv.height = 422; L.resize(); assert.strictEqual(cls.size, 0);
  vv.scale = 1; vv.height = 844; L.resize(); assert.strictEqual(cls.size, 0);
  assert.match(css, /html\.kb dialog\.dlg \{[^}]*max-height: calc\(var\(--vvh/);
});

// ---------------------------------------------------------------- downloads
test('a download watched without a connection carries on where it was the next time, and the server hears of it once it’s back', async () => {
  const disk = { f1: { k: 'f1', n: 'Film', t: 'movie', status: 'done', pid: 'me', at: 1 }, f2: { k: 'f2', n: 'Other', t: 'movie', status: 'done', pid: 'you', at: 2 } };
  let up = false;
  const open = async (id, progress = {}) => {
    const p = page(['store.js', 'downloads.js'], () => (up ? { body: {} } : 'offline'));
    p.V.idb = { all: async () => Object.values(JSON.parse(JSON.stringify(disk))), set: async (k, r) => { disk[k] = JSON.parse(JSON.stringify(r)); }, del: async (k) => { delete disk[k]; } };
    p.S.profile = { id }; p.S.data = data({ progress }); p.S.settings = {};
    await p.V.downloads.load(); await tick(5);
    return p;
  };
  // At home: the place the server knows is noted with the download.
  up = true; await open('me', { f1: { p: 600, d: 5400, at: 1000 } });
  up = false; let a = await open('');
  assert.strictEqual(a.V.progressOf('f1').p, 600, 'offline it resumes from there');
  a.V.saveProgress({ k: 'f1', t: 'movie', n: 'Film' }, 2400, 5400, true); await tick(5);
  a = await open(''); // (closed and opened again, still without a connection)
  assert.strictEqual(a.V.progressOf('f1').p, 2400);
  // Someone else's profile first: not theirs to send.
  up = true; a = await open('you'); assert.strictEqual(a.calls.length, 0);
  a = await open('me', { f1: { p: 600, d: 5400, at: 1000 } });
  assert.deepStrictEqual([a.calls[0][1], a.calls[0][2].k, a.calls[0][2].p], ['/api/progress', 'f1', 2400]);
  assert.ok(a.calls[0][2].ago >= 0 && a.calls[0][2].ago < 60000);
  assert.strictEqual(a.V.progressOf('f1').p, 2400);
  a = await open('me', { f1: { p: 2400, d: 5400, at: Date.now() } }); assert.strictEqual(a.calls.length, 0, 'once');
  // The connection lost while the app is open: the same.
  up = false; a.V.saveProgress({ k: 'f1', t: 'movie', n: 'Film' }, 3000, 5400, true); await tick(5);
  assert.strictEqual(disk.f1.unsent, true);
  up = true; await a.V.flushProgress(); await tick(5); assert.strictEqual(disk.f1.unsent, false);
});

test('a server that doesn’t answer: the start says it’s connecting, and offers what was downloaded', async () => {
  let answer; const box = node(), made = [];
  const { V, w } = page(['main.js'], (m, p) => (p === '/api/boot' ? new Promise((ok) => { answer = ok; }) : { body: {} }), { ms: (ms) => ms / 200 });
  w.document.querySelector = (q) => (q === '#loading' ? box : /load-msg|load-dl/.test(q) ? null : (w.document.q[q] = w.document.q[q] || node()));
  box.querySelector = () => null; w.document.createElement = (t) => { const n = node(t); made.push(n); return n; };
  Object.assign(V, { initWatch() {}, player: {}, party: {}, checkReminders() {}, watch: {}, showProfiles() {}, enterApp() {}, applyTheme() {} });
  V.idb = { all: async () => [{ k: 'f', status: 'done' }] };
  let off = 0; V.offlineMode = () => { off++; };
  V.boot(); await tick(35);
  assert.ok(made.some((n) => n.className === 'load-msg' && n.textContent === 'Connecting to the server…'));
  assert.strictEqual(off, 0);
  await tick(40);
  const b = made.find((n) => /load-dl/.test(n.className)); assert.ok(b, 'the way to Downloads'); b.onclick();
  assert.strictEqual(off, 1);
  let entered = 0; V.enterApp = V.showProfiles = () => { entered++; }; answer({ body: { current: 'p' } }); await tick(5);
  assert.strictEqual(entered, 0, 'an answer after that doesn’t pull them out of a film');
});

// ---------------------------------------------------------------- reading it
const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (a, b, p) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p)).toString(16).padStart(2, '0')).join('');

test('in every look, what’s written on its colour, on its cards, as a link and as a failure can be read', () => {
  const { V } = page(['themes.js'], () => ({ body: {} }));
  // (Play on a film's page was white on the look's colour whatever it was: white on white in "OLED black".)
  assert.deepStrictEqual(css.match(/[^{}]*\{[^}]*background: var\(--accent\);[^}]*[ ;]color: #fff[^}]*\}/g), null);
  const lost = [];
  for (const t of V.THEMES) {
    const c = t.c, own = new RegExp('data-theme=' + t.id + '\\][^{}]*\\{[^}]*--danger: (#\\w{6})').exec(css);
    const danger = t.dark ? (own ? own[1] : '#ff5a5f') : '#b01e24';
    const want = (what, a, b) => { if (ratio(a, b) < 4.5) lost.push(`${t.id}: ${what} ${ratio(a, b).toFixed(2)}`); };
    want('on the colour', c.on, c.accent);
    for (const b of ['bg', 'card', 'card2']) { want('text on ' + b, c.text, c[b]); want('dim on ' + b, c.dim, c[b]); want('faint on ' + b, c.faint, c[b]); want('failure on ' + b, danger, c[b]); }
    want('link on card', mix(c.accent, c.text, 0.6), c.card); want('link in the note', mix(c.accent, c.text, 0.5), c.card2);
  }
  assert.deepStrictEqual(lost, []);
});

test('words on the household’s own colour are white or black, whichever reads better', () => {
  const { V } = page(['main.js'], () => ({ body: {} }));
  assert.deepStrictEqual(['#e50914', '#ffd23f', '#fff', '#004', 'red', ''].map(V.inkOn), ['#ffffff', '#0b0b0d', '#0b0b0d', '#ffffff', '', '']);
});

test('less movement asked for: what goes on for ever doesn’t flicker at a thousand turns a second', () => {
  for (const r of css.match(/[^{}]*\{[^}]*animation-duration: \.001s[^}]*\}/g)) assert.match(r, /animation-iteration-count: 1 !important/);
  assert.match(css, /\.reduce-motion \.spinner,[^{]*\{ animation: nbPulse 2\.4s/);
  assert.match(media('(prefers-reduced-motion: reduce)'), /\.spinner,[^{]*\{ animation: nbPulse 2\.4s/);
});

test('the player on a phone: Settings keeps its place beside a long programme name, and a swipe on the picture is the player’s', () => {
  assert.match(css, /\.vp-top > \[data-z=top-right\] \{ flex: none; \}/);
  assert.match(css, /\.vp-pprog \{ max-width: 100%; \}/);
  assert.match(css, /#player-layer:not\(\.mini\) \.vp \{ touch-action: pinch-zoom; \}/);
  assert.match(css, /html:has\(body\.watching\)[^{]*\{ overscroll-behavior-y: contain; \}/);
  assert.match(media('(max-width: 480px)'), /\.prog > \.btn\.sm \{ font-size: 0/);
});

test('big text and small phones: one row in the top bar, names under their own pictures, multiview clear of the clock', () => {
  assert.match(media('(min-width: 1101px)'), /#topbar \.mainnav \{ min-width: 0; overflow-x: auto/);
  assert.match(media('(max-width: 760px)'), /#topbar > \.brand \{ flex: 1 1 0; min-width: 0; \}/);
  assert.match(media('(max-width: 600px)'), /\.pf-n \{ white-space: normal/);
  assert.match(media('(max-width: 760px)'), /\.view-home \.hero \{ min-height: 0; height: auto; (?![^}]*max-height)/); // (as high as what's in it: nothing cut off)
  assert.match(css, /div\.mv \{ padding: env\(safe-area-inset-top\)/);
});

test('a dialog on a phone opens at its beginning, with the first box ready', async () => {
  const run = async (touch) => {
    const { V, w } = page([], () => ({ body: {} }));
    const got = []; w.document.createElement = (t) => { const n = node(t); n.showModal = () => {}; n.querySelector('.dlg-b input, .dlg-b select, .dlg-b textarea, .dlg-b button, .dlg-f .primary').focus = (o) => got.push(o); n.q['[autofocus]'] = null; return n; };
    w.document.querySelector = () => null; V.device.touch = touch; V.tvMode = false;
    V.dialog({ title: 'x', body: 'y' }); await tick(45);
    return got.map((o) => !!(o && o.preventScroll));
  };
  assert.deepStrictEqual([await run(true), await run(false)], [[true], [false]]);
});
