'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { fetchAny, netWhy } = require('./net');
const { SchedulesDirect } = require('./schedulesdirect');
const P = require('./parse');
const { parseXMLTV } = require('./xmltv');
const { Library } = require('./library');
const { JsonFile } = require('./store');
const { HttpError, uid, log, isUrl, readText } = require('./util');
const { Stalker } = require('./stalker');
const { MediaServer } = require('./mediaserver');
const { Worker } = require('worker_threads');

/** Kinds whose saved copy lib/listworker.js can read (the others need more of the server, and are small). */
const WORKER_TYPES = new Set(['url', 'file', 'xtream']);
const WORKER_TIMEOUT = 10 * 60e3; // (reading even the biggest list on another thread takes well under this)
/**
 * A list's saved copy read into entries on another thread (lib/listworker.js), so a huge one doesn't hold the
 * server up. Resolves to { items, epgUrls, format, name }; rejects if that thread failed (the caller then reads it here).
 * pack (Catalog.itemOpts): the catalogue's items made of them there, packed — { items: null, count, urls, pack }
 * (lib/catalog.js packItems).
 */
function parseInWorker(file, l, pack) {
  return new Promise((resolve, reject) => {
    let w;
    const limit = Math.round(require('v8').getHeapStatistics().heap_size_limit / 1048576);
    try { w = new Worker(path.join(__dirname, 'listworker.js'), { workerData: { file, list: JSON.parse(JSON.stringify(l)), pack }, resourceLimits: { maxOldGenerationSizeMb: limit } }); } catch (e) { return reject(e); }
    let head = null, done = false;
    const items = [];
    // (A thread that never answers would leave start-up or the catalogue build waiting for good: given up on, and
    // that list left unread rather than read here — it would hang the server the same way.)
    const timer = setTimeout(() => { if (!done) { done = true; const e = new Error('the reading thread took too long'); e.timeout = true; reject(e); w.terminate(); } }, WORKER_TIMEOUT).unref();
    w.once('exit', () => clearTimeout(timer));
    w.on('message', (m) => {
      if (m.error) { done = true; reject(new Error(m.error)); w.terminate(); }
      else if (m.pack) { done = true; resolve({ ...m.head, items: null, pack: m.pack }); }
      else if (m.head) head = m.head;
      else if (m.items) { for (const it of m.items) items.push(it); setImmediate(() => w.postMessage(1)); }
      else if (m.done) { done = true; const { count, ...rest } = head || {}; resolve({ ...rest, items }); }
    });
    w.on('error', (e) => { if (!done) { done = true; reject(e); } });
    w.on('exit', (code) => { if (!done) { done = true; reject(new Error(`the reading thread stopped (${code})`)); } });
  });
}

/** One address of each kind among a list's entries (by its first letters): enough to know its hosts (_hosts). */
function sampleUrls(items) {
  const seen = new Set(), out = [];
  for (const it of items) { const u = it.url || '', k = u.slice(0, 40); if (!seen.has(k)) { seen.add(k); out.push(u); } }
  return out;
}
// The lists' packed items kept in memory from one build of the catalogue to the next, at most (all lists together).
const PACKS_MAX = 256 << 20;

/**
 * A file just written takes the place of the old one. (3.0.10: a shared Windows folder in Docker refuses a rename for a
 * moment now and then — "EPERM", someone has the old file open: tried again, then copied over it, as lib/store.js does.
 * The whole refresh was thrown away for it, after minutes of downloading, and the list shown as failed.)
 */
async function putInPlace(tmp, file) {
  for (let i = 0; i < 3; i++) {
    try { return await fs.promises.rename(tmp, file); } catch (e) { if (e.code === 'ENOENT') throw e; await new Promise((r) => setTimeout(r, 100 * (i + 1))); }
  }
  await fs.promises.copyFile(tmp, file);
  await fs.promises.unlink(tmp).catch(() => {});
}
/** Write a file without blocking, and only replace the old copy once the new one is complete. */
async function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  // (What was written of one that couldn't be finished goes — up to 400 MB, on a disk that's full. 3.0.10)
  try { await fs.promises.writeFile(tmp, data); } catch (e) { await fs.promises.unlink(tmp).catch(() => {}); throw e; }
  await putInPlace(tmp, file);
}

/**
 * Save a provider's (often 100 MB+) answer as JSON a slice at a time: JSON.stringify of the whole thing would hold
 * up the server for a second or more, and need a second copy of it in memory as one huge string.
 */
async function writeJsonSliced(file, data) {
  const tmp = file + '.tmp';
  const fh = await fs.promises.open(tmp, 'w');
  // (writeFile, not write: a nearly full disk takes part of a piece without saying so, and the next went after the gap.)
  try {
    let first = true;
    await fh.writeFile('{');
    for (const k of Object.keys(data)) {
      const v = data[k];
      if (v === undefined) continue;
      await fh.writeFile((first ? '' : ',') + JSON.stringify(k) + ':');
      first = false;
      if (Array.isArray(v) && v.length > 2000) {
        await fh.writeFile('[');
        for (let i = 0; i < v.length; i += 2000) await fh.writeFile((i ? ',' : '') + v.slice(i, i + 2000).map((x) => (x === undefined ? 'null' : JSON.stringify(x))).join(','));
        await fh.writeFile(']');
      } else await fh.writeFile(JSON.stringify(v));
    }
    await fh.writeFile('}');
  } catch (e) { await fs.promises.unlink(tmp).catch(() => {}); throw e; } finally { await fh.close(); }
  await putInPlace(tmp, file);
}

const MAX_LIST_BYTES = 400 * 1024 * 1024;

// What went wrong, in words that say what to do about it (3.0.10: "getaddrinfo ENOTFOUND", "terminated", a bare "HTTP 520").
const httpWhy = (n) => (n === 401 || n === 403 ? ' (check the address, login or that the account is active)' : n === 404 ? ' (there’s nothing at that address)'
  : [429, 456, 458, 509].includes(n) ? ' (too many requests or connections for this account just now)' : n >= 500 ? ' (a problem on the provider’s side)' : '');

/** Downloads a URL into a Buffer (any encoding; gzip handled by fetch), with a size limit. */
async function download(url, { ua, headers = {}, timeout = 180000, limit = MAX_LIST_BYTES } = {}) {
  // (3.0.10: timeout is how long nothing comes, not how long all of it takes: a big provider's films from a slow server —
  // 40 MB at 300 KB a second — were given up on at two minutes, every time, and asked for again half an hour later. A
  // quarter of an hour for all of it, at most.)
  const ac = new AbortController(), late = () => ac.abort(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
  const most = setTimeout(late, Math.max(15 * 60e3, timeout));
  let quiet = setTimeout(late, timeout);
  try { return await fetchWhole(url, { ua, headers, limit, signal: ac.signal, onData: () => { clearTimeout(quiet); quiet = setTimeout(late, timeout); } }); } finally { clearTimeout(most); clearTimeout(quiet); }
}
async function fetchWhole(url, { ua, headers, limit, signal, onData }) {
  let res;
  try {
    res = await fetchAny(url, { headers: { 'User-Agent': ua, Accept: '*/*', ...headers }, redirect: 'follow', signal });
  } catch (e) {
    throw new Error(`Couldn’t download it: ${netWhy(e)}`);
  }
  if (!res.ok) { if (res.body) res.body.cancel().catch(() => {}); throw new Error(`The server answered HTTP ${res.status}${httpWhy(res.status)}`); }
  const chunks = [];
  let size = 0;
  try {
    for await (const c of Readable.fromWeb(res.body)) {
      size += c.length;
      onData();
      if (size > limit) break;
      chunks.push(c);
    }
  } catch (e) { throw new Error(`Couldn’t download it: ${netWhy(e)}`); }
  if (size > limit) throw new Error(`That file is too big (more than ${Math.round(limit / 1048576)} MB).`);
  let buf = Buffer.concat(chunks);
  // (Unpacked up to a limit, and not while holding the server: a small file that unpacks to gigabytes ran it out of memory.)
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    // (512 MB: no text can be longer here, so a bigger one was unpacked for nothing, to end in "Cannot create a string longer than 0x1fffffe8 characters". 3.0.10)
    const max = Math.min(512 << 20, Math.max(limit, 64 << 20) * 8);
    buf = await new Promise((ok, no) => require('zlib').gunzip(buf, { maxOutputLength: max }, (e, out) => (e ? no(new Error(e.code === 'ERR_BUFFER_TOO_LARGE' ? `That file is too big (more than ${Math.round(max / 1048576)} MB).` : 'That file is damaged (it couldn’t be unpacked).')) : ok(out))));
  }
  return buf;
}

function xtNorm(server) {
  let s = String(server || '').trim();
  if (!s) throw new HttpError(400, 'Enter the server address.');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  let u;
  try { u = new URL(s); } catch { throw new HttpError(400, 'That server address isn’t valid.'); }
  const username = u.searchParams.get('username'), password = u.searchParams.get('password');
  u.search = ''; u.hash = '';
  const p = u.pathname.replace(/\/(get|player_api|xmltv|panel_api)\.php$/i, '').replace(/\/+$/, '');
  return { server: u.origin + p, username, password };
}
const xq = (c, extra = {}) => new URLSearchParams({ username: c.username, password: c.password, ...extra }).toString();
/** Runs a generator in ~25 ms slices, letting the server answer requests in between. */
function runSteps(g, slice = 25) {
  return new Promise((resolve, reject) => {
    const run = () => {
      const end = Date.now() + slice;
      try { while (Date.now() < end) if (g.next().done) return resolve(); } catch (e) { return reject(e); }
      setImmediate(run);
    };
    run();
  });
}
/**
 * A provider's list as an array: some panels send an object keyed by id instead. Anything else (an error object,
 * `{user_info:{auth:0}}`, null) is not a list: null, never fake entries. `key`: a field every entry must have.
 */
function xtList(x, key) {
  if (Array.isArray(x)) return x;
  if (!x || typeof x !== 'object') return null;
  const v = Object.values(x);
  return v.every((e) => e && typeof e === 'object' && !Array.isArray(e) && (!key || key in e)) ? v : null;
}
/** The same without what can't be an entry — null, or one with no id (3.0.10: a single null among 50,000 failed the whole refresh). None left of some: not a list. */
function xtGood(x, key) {
  const list = xtList(x, key), ok = (e) => !!e && typeof e === 'object' && e[key] !== undefined && e[key] !== null && e[key] !== '';
  if (!list || list.every(ok)) return list;
  const some = list.filter(ok);
  return some.length ? some : null;
}
/** A panel's text field as text: a number (a film called 300) as it reads, a list joined, anything else nothing. (3.0.10: an object as a plot or picture went out to every device.) */
const xtStr = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : Array.isArray(v) ? v.filter((x) => typeof x === 'string' || typeof x === 'number').join(', ') : '');
/** A film's or series' own details, with text where text belongs (see xtStr). */
const xtTexts = (info) => { for (const k of ['plot', 'description', 'cast', 'actors', 'director', 'genre']) if (info[k] && typeof info[k] !== 'string') info[k] = xtStr(info[k]); return info; };
/** A panel's date in ms: seconds or milliseconds since 1970, or written out ("2027-01-31 12:00:00": read as the number 2027 before 3.0.10, an account that ran out in 1970). 0: none. */
function xtTime(v) {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : 0;
  if (n >= 0) return n < 1e11 ? Math.floor(n) * 1000 : n < 1e14 ? n : 0;
  const t = String(v).trim();
  return /^\d{4}-\d\d?-\d\d?/.test(t) ? Date.parse(t.replace(' ', 'T')) || Date.parse(t) || 0 : 0;
}
/** The first of these that has a year in it: "2011-03-02", "02-03-2011" (read as the year 2), "N/A" (kept the date after it from being looked at). */
function xtYear(...vals) {
  for (const v of vals) {
    const n = parseInt(v, 10);
    if (n >= 1000 && n < 3000) return n;
    const m = v ? /(?:^|\D)((?:18|19|20)\d\d)(?!\d)/.exec(String(v)) : null;
    if (m) return +m[1];
  }
  return 0;
}
/**
 * An Xtream account's answers put together (lib/lists.js _xtLoad, and lib/xtworker.js beside the server): res holds
 * the six answers — categories and streams for live, films and series — each a value, null, or an Error. A part that
 * failed or isn't a list (a "Too many requests" page, a login error…) would empty that whole part: that part is kept
 * from the saved copy instead (saved() → it, or null). With no saved copy to keep, it fails.
 *
 * (3.0.9) A part that had plenty and now comes back as an empty list — a panel having a bad moment answers "[]" — took
 * every film away from everyone until the next refresh, 12 hours later. The saved copy of that part stays for up to
 * 6 hours of asking again (every half hour, as for a part that failed); still empty then, it's believed.
 * l.status: parts (how many of each the last refresh had), emptySince (when a part first came back empty).
 */
const XT_EMPTY_KEPT = 6 * 3600e3;
const XT_PARTS = [[1, 'live channels'], [3, 'films'], [5, 'series']];
const xtEmpty = (label) => `The ${label} came back empty: the saved copy of them is kept for a few hours.`;
/**
 * (3.0.10) The same for one that comes back with less than half of what it had: a panel answering in the middle of its own
 * update, or a page of a list taken for all of it. Returns what to say of it, or '' when it's to be believed: enough of
 * it, too few to tell, or still so after those hours.
 */
const xtShort = (n, had, label, since) => {
  if (!(had >= (n ? 50 : 20)) || n * 2 >= had || since < Date.now() - XT_EMPTY_KEPT) return '';
  return n ? `Only ${n} of the ${had} ${label} came: the saved copy of them is kept for a few hours.` : xtEmpty(label);
};
const xtKept = (label, said) => said.includes(xtEmpty(label)) || said.includes(` ${label} came: the saved copy of them is kept for a few hours.`);
/** Another provider's account since the saved copy was made (Lists.update): nothing in it is this one's, nor what's counted from it. */
const xtOther = (l) => !!(l.status && l.status.other);
function xtAssemble(info, res, saved, problems, l = {}) {
  const st = l.status || {};
  const why = (x) => (x instanceof Error ? x.message : x == null ? 'an empty answer' : x.user_info ? 'the login was refused' : 'an answer that isn’t a list');
  const part = (i, key, label, get) => {
    const list = res[i] instanceof Error ? null : xtGood(res[i], key);
    const short = list ? xtShort(list.length, (st.parts || {})[i], label, (st.emptySince || {})[i]) : '';
    if (short) {
      const kept = saved() && get(saved());
      if (Array.isArray(kept) && kept.length > list.length) { problems.push(short); return kept; }
    }
    if (list) return list;
    const old = saved() && get(saved());
    // (3.0.10: a part the panel doesn't have — 404 — and never had: none, and nothing wrong. Such a list was shown as
    // failed for good, and all of it asked for again every half hour.)
    if (i !== 1 && /HTTP 404/.test(why(res[i])) && (Array.isArray(old) ? !old.length : st.at === null || st.other)) return [];
    if (!Array.isArray(old)) {
      const e = new Error(`The server didn’t send the ${label} (${why(res[i])}).`);
      // (3.0.10: a new account with one part that doesn't come couldn't be
      // added at all. What came is taken, and the rest asked for again as after any refresh that came in part. Not
      // without its channels, though: that's an account that isn't right, or a panel busy just now.)
      if (i === 1 || !(st.at === null || st.other) || !XT_PARTS.some(([j]) => j !== i && (xtGood(res[j], j === 5 ? 'series_id' : 'stream_id') || []).length)) throw e;
      problems.push(`The ${label} didn’t load (${why(res[i])}). They’re asked for again later.`);
      return [];
    }
    problems.push(`The ${label} didn’t load (${why(res[i])}): the saved copy of them is kept.`);
    return old;
  };
  // (Categories only name the groups: without them, the saved ones, or none.)
  const cats = (i, k) => (res[i] instanceof Error ? null : xtGood(res[i], 'category_id')) || (saved() && saved().cats && xtList(saved().cats[k])) || [];
  const live = part(1, 'stream_id', 'live channels', (d) => d.live);
  const vod = part(3, 'stream_id', 'films', (d) => d.vod);
  const series = part(5, 'series_id', 'series', (d) => d.series);
  return { info, cats: { live: cats(0, 'live'), vod: cats(2, 'vod'), series: cats(4, 'series') }, live, vod, series, fetchedAt: Date.now() };
}
const XT_ACTS = ['get_live_categories', 'get_live_streams', 'get_vod_categories', 'get_vod_streams', 'get_series_categories', 'get_series'];
/** What to say of an answer that isn't one: a web page says itself what it is (its title: "Just a moment…", "Access denied"). */
function xtNot(text) {
  if (!/^\s*</.test(text)) return 'The server didn’t answer like an Xtream Codes server.';
  const m = /<title[^>]*>\s*([^<]{1,80})/i.exec(text.slice(0, 5000)), t = m ? m[1].trim() : '';
  return t ? `The server sent a web page instead of its lists: “${t}”. (Is the address right, and does the provider let this server in?)` : 'The server sent a web page instead of its lists. (Is the address right, and does the provider let this server in?)';
}
/** An answer's text as _xtApi reads it: null when empty, an Error when it isn't JSON. */
function xtParse(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return new Error(xtNot(text)); }
}
/** A real "info" answer (series or film details), not an empty body, a login error or a list. */
const xtInfo = (d, k) => !!(d && typeof d === 'object' && !Array.isArray(d) && !d.user_info && (d.info || d[k]));
const hasSeasons = (d) => !!(d && Array.isArray(d.seasons) && d.seasons.length);

/**
 * The admin's playlists ("lists") and guides. Each list is downloaded on a schedule, the last good copy is kept on
 * disk, and it's turned into plain items for the catalog. Kinds: url (any playlist format), file (uploaded),
 * xtream (Xtream Codes API), folder (media files on the server), stalker (Stalker/Ministra MAC portal),
 * mediaserver (a Jellyfin, Emby or Plex library).
 */
class Lists {
  constructor({ dir, media, getSettings, onChange, onGuides, onRound }) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'xt'), { recursive: true });
    this.store = new JsonFile(path.join(dir, 'lists.json'), { lists: [], guides: [] }, { sure: true });
    this.media = media;
    this.getSettings = getSettings;
    this.onChange = onChange || (() => {});
    this.onGuides = onGuides || (() => {});
    this.onRound = onRound || (() => {}); // (a round of refreshes is done: see startScheduler)
    this.parsed = new Map(); // id -> { items, epgUrls, format, name }
    this.libraries = new Map();
    this.running = new Map();
    this.revs = new Map(); // id -> how many times its saved copy was replaced
    this.packs = new Map(); // id -> { sig, parts, dropped, sum }: its items for the catalogue (packSteps)
    this.taken = new Map(); // id -> what the catalogue in use took of it (see _packId), and…
    this.taking = null; // …what the one being built has taken so far (null: none is)
    this.guideStatus = new Map();
    this.stalker = new Stalker();
    this.mediaserver = new MediaServer();
    // Sources that aren't the admin's lists but add entries the same way (e.g. "My channels"): { id, enabled, name, … }.
    this.extras = [];
    // Guides that come from somewhere other than an XMLTV address: 'scheme' → async (guide) => { channels, programmes }.
    this.guideProviders = {
      stalker: async (g) => {
        const l = this.get(g.url.slice('stalker:'.length));
        const data = JSON.parse(readText(this.rawFile(l)));
        return this.stalker.guide(l, data, { hours: Math.min(168, (Number(this.getSettings().epgDays) || 2) * 24) });
      },
      // A Schedules Direct lineup ("sd:<lineup id>"), with the account kept on the guide: lib/schedulesdirect.js.
      sd: async (g) => {
        if (!g.sd || !g.sd.user || !g.sd.hash) throw new Error('The Schedules Direct account isn’t set on this guide: remove it and add it again.');
        return this.sd.guide({ user: g.sd.user, hash: g.sd.hash }, g.url.slice(3), { days: Number(this.getSettings().epgDays) || 7 });
      },
    };
    this.sd = new SchedulesDirect({ dataDir: dir, ua: `superstation-iptv/${require('../package.json').version}` });
  }

  /** Kinds whose saved copy is JSON (an API's answers) rather than a playlist. */
  _isJson(l) { return l.type === 'xtream' || l.type === 'stalker' || l.type === 'mediaserver'; }
  _jsonItems(l, data) {
    if (l.type === 'stalker') return this.stalker.items(l, data);
    if (l.type === 'mediaserver') return this.mediaserver.items(l, data);
    return this._xtItems(l, data);
  }

  get ua() { return this.getSettings().userAgent; }
  all() { return this.store.data.lists; }
  guides() { return this.store.data.guides; }
  get(id) { const l = this.all().find((x) => x.id === id); if (!l) throw new HttpError(404, 'List not found'); return l; }
  rawFile(l) { return path.join(this.dir, `${l.id}.${this._isJson(l) ? 'json' : 'raw'}`); }

  /** Public view for the admin pages (passwords masked). */
  view(l) {
    const out = { ...l };
    if (out.password) out.password = '••••••••';
    if (out.token) out.token = '••••••••';
    const lib = this.libraries.get(l.id);
    if (lib) out.library = lib.status();
    out.refreshing = this.running.has(l.id);
    return out;
  }

  // ------------------------------------------------------------ admin changes
  /**
   * wait: how long the answer waits for the list to be read ({ running: true } then, and it goes on by itself). (3.0.10:
   * a big list from a slow provider takes minutes, and a proxy in front gives up after 100 s: the page said it had
   * failed, the list came all the same, and adding it again made two.)
   */
  async add(spec, content, { wait = 0 } = {}) {
    const type = spec.type;
    if (!['url', 'file', 'xtream', 'folder', 'stalker', 'mediaserver'].includes(type)) throw new HttpError(400, 'Unknown list type');
    const l = {
      id: uid(), type, name: String(spec.name || '').trim(), enabled: true,
      refreshHours: spec.refreshHours !== '' && spec.refreshHours != null && Number(spec.refreshHours) >= 0 ? Math.min(168, Number(spec.refreshHours)) : 12, // (an emptied box is the usual 12 hours, not "never")
      useGuide: spec.useGuide !== false, ua: String(spec.ua || '').trim(), lang: String(spec.lang || '').trim(),
      addedAt: Date.now(), status: { ok: false, error: null, count: 0, at: null },
    };
    if (type === 'url') {
      l.url = String(spec.url || '').trim(); // (pasted with a space in front, it was refused as not starting with http)
      if (!isUrl(l.url)) throw new HttpError(400, 'Enter a web address starting with http:// or https://');
      if (!l.name) { try { l.name = new URL(l.url).hostname; } catch {} }
    } else if (type === 'xtream') {
      const n = xtNorm(spec.server);
      l.server = n.server;
      l.username = String(spec.username || n.username || '').trim();
      l.password = String(spec.password || n.password || '').trim();
      if (!l.username || !l.password) throw new HttpError(400, 'Enter the username and password.');
      if (!l.name) l.name = new URL(l.server).hostname;
    } else if (type === 'file') {
      if (!content || !content.length) throw new HttpError(400, 'Choose a playlist file.');
      if (!l.name) l.name = String(spec.fileName || 'Uploaded list').replace(/\.[a-z0-9]+$/i, '');
      l.refreshHours = 0;
    } else if (type === 'folder') {
      const folders = (Array.isArray(spec.folders) ? spec.folders : [spec.folder]).map((f) => String(f || '').trim()).filter(Boolean).map((f) => path.resolve(f));
      if (!folders.length) throw new HttpError(400, 'Choose at least one folder.');
      const bad = folders.find((f) => !fs.existsSync(f) || !fs.statSync(f).isDirectory());
      if (bad) throw new HttpError(400, `Folder not found on the server: ${bad}`);
      l.folders = folders;
      if (!l.name) l.name = path.basename(folders[0]) || 'Media';
      l.refreshHours = 6;
    } else if (type === 'stalker') {
      Object.assign(l, this.stalker.spec(spec));
      if (!l.name) l.name = new URL(l.portal).hostname;
    } else if (type === 'mediaserver') {
      Object.assign(l, this.mediaserver.spec(spec));
      if (!l.name) l.name = { jellyfin: 'Jellyfin', emby: 'Emby', plex: 'Plex' }[l.kind];
      l.useGuide = false;
    }
    // Make sure it works before saving it.
    if (type === 'file') fs.writeFileSync(this.rawFile(l), content);
    this.all().push(l);
    let timer = null;
    const job = this.refresh(l.id, { throwErrors: true });
    try {
      const late = wait && await Promise.race([job.then(() => false), new Promise((r) => { timer = setTimeout(r, wait, true); })]);
      if (late) {
        // (Failing after that: it stays in the list with what went wrong, rather than vanishing without a word.)
        job.then(() => { this.store.save(); this._syncGuides(); }, () => {});
        return { ...this.view(l), running: true };
      }
      await job;
    } catch (e) {
      this.store.data.lists = this.all().filter((x) => x.id !== l.id);
      try { fs.unlinkSync(this.rawFile(l)); } catch {}
      this.store.save();
      throw new HttpError(400, e.message);
    } finally { clearTimeout(timer); }
    this.store.save();
    this._syncGuides();
    return this.view(l);
  }

  update(id, patch) {
    const l = this.get(id);
    if (typeof patch.url === 'string') patch.url = patch.url.trim();
    const before = `${l.url}|${l.server}|${l.username}|${l.portal}|${l.mac}`, was = { ...l };
    // (What decides whether it's downloaded again: the form sends the address and login every time, so going by
    // "was it sent" downloaded a 300,000-entry list again for a change of name.)
    const sig = () => JSON.stringify([l.url, l.server, l.username, l.password, l.ua, l.portal, l.mac, l.token, l.includeLive, l.vod, l.proxy]);
    const sigBefore = sig();
    if (l.type === 'url' && patch.url && !isUrl(patch.url)) throw new HttpError(400, 'That isn’t a web address (it should start with http:// or https://).');
    for (const k of ['name', 'ua', 'lang']) if (k in patch) l[k] = String(patch[k] || '').trim();
    if ('enabled' in patch) l.enabled = !!patch.enabled;
    if ('useGuide' in patch) l.useGuide = !!patch.useGuide;
    // (An emptied box or nonsense keeps what it was, not 0 — "never refresh" — as add() would give 12.)
    if ('refreshHours' in patch && patch.refreshHours !== '' && patch.refreshHours != null && Number(patch.refreshHours) >= 0) l.refreshHours = Math.min(168, Number(patch.refreshHours));
    if ('proxy' in patch) l.proxy = String(patch.proxy || '').slice(0, 40); // '' = the default, 'none', or a proxy id
    if ('relay' in patch) l.relay = ['on', 'off'].includes(patch.relay) ? patch.relay : ''; // viewers' direct streams through the stream relay: '' = the default
    if ('evTz' in patch) l.evTz = String(patch.evTz || '').trim().slice(0, 60); // event channels' times: '' = the provider's or the server's zone
    if (l.type === 'url' && patch.url && isUrl(patch.url)) l.url = String(patch.url).trim();
    if (l.type === 'xtream') {
      if (patch.server) l.server = xtNorm(patch.server).server;
      if (patch.username) l.username = String(patch.username).trim();
      if (patch.password && !/^•+$/.test(patch.password)) l.password = String(patch.password).trim();
    }
    if (l.type === 'stalker' || l.type === 'mediaserver') {
      const mod = l.type === 'stalker' ? this.stalker : this.mediaserver;
      const keep = { ...l };
      for (const k of ['password', 'token']) if (patch[k] === undefined || /^•+$/.test(String(patch[k]))) patch[k] = keep[k];
      const merged = mod.spec({ ...keep, ...patch });
      Object.assign(l, merged);
      if (l.type === 'stalker' && (patch.portal || patch.mac)) { delete l.api; this.stalker.sessions.delete(l.id); }
    }
    // A different account or address: the old connection test result doesn't apply — nor do the episodes and film
    // details kept from the old one (their ids are that provider's).
    if (`${l.url}|${l.server}|${l.username}|${l.portal}|${l.mac}` !== before) {
      delete l.connTest; this._dropXt(l.id);
      // (And the film details kept in memory from those files: xtVodCached gave the old provider's for 15 minutes.)
      this._vodForget(l.id);
      // (3.0.10: and when it's another provider's — both the address and the login — its next copy isn't measured by this
      // one, nor filled up from it: a provider with no films was given the old one's for hours, at addresses of its own
      // where none of them played. The same provider at a new address, or another login there: as before.)
      const other = l.type === 'xtream' ? l.server !== was.server && l.username !== was.username : l.type === 'stalker' ? l.portal !== was.portal : true;
      if (other && l.status) l.status.other = true;
    }
    this.store.save();
    this._syncGuides();
    if (sig() !== sigBefore && l.type === 'mediaserver' && l.status) l.status.other = true; // (without its live TV, or as another user: how much it had says nothing)
    if (sig() !== sigBefore) this.refresh(id, { again: true });
    else this.onChange();
    return this.view(l);
  }

  async replaceFile(id, content) {
    const l = this.get(id);
    if (l.type !== 'file') throw new HttpError(400, 'Only uploaded lists can be replaced');
    // (Read first: a wrong file — a photo, a web page — used to replace the saved playlist before being found out,
    // and the list was empty after the next restart.)
    let ok = false;
    try { const parsed = this._parseText(l, P.decodeText(Buffer.isBuffer(content) ? content : Buffer.from(String(content)))); ok = !!(parsed && parsed.items && parsed.items.length); } catch {}
    if (!ok) throw new HttpError(400, 'That file isn’t a playlist with channels or videos in it — the list was left as it is.');
    // (3.0.10: beside the old one first: a server killed while it was written over kept half a playlist, and an uploaded
    // one can't be fetched again.)
    await writeAtomic(this.rawFile(l), content);
    await this.refresh(id, { throwErrors: true, again: true });
    return this.view(l);
  }

  /** A list's kept episode lists and film details (data/lists/xt/<id>-…): gone with the list, or with its account. */
  _dropXt(id) {
    const dir = path.join(this.dir, 'xt');
    fs.readdir(dir, (e, names) => {
      const gone = (e ? [] : names).filter((n) => n.startsWith(id + '-') && n.endsWith('.json'));
      let left = gone.length;
      // (And once they're all gone, what was read from one of them meanwhile: xtVodFacts would keep it.)
      for (const n of gone) fs.unlink(path.join(dir, n), () => { if (--left === 0) this._vodForget(id); });
    });
  }

  /** The server is stopping in the ordinary way: a refresh under way isn't one that crashed it (see _interrupted). */
  stopping() {
    let any = false;
    for (const x of [...this.all(), ...this.guides()]) if (x.status && x.status.running) { delete x.status.running; any = true; }
    if (any) this.store.flush(true); // (now: a background write could be lost if the server dies, and these say whether it did)
  }

  remove(id) {
    const l = this.get(id);
    this.store.data.lists = this.all().filter((x) => x.id !== id);
    for (const f of [this.rawFile(l), path.join(this.dir, `${id}.library.json`)]) { try { fs.unlinkSync(f); } catch {} }
    this.parsed.delete(id);
    this.packs.delete(id); this.revs.delete(id); this.taken.delete(id);
    this.libraries.delete(id);
    this._dropXt(id);
    // (What's kept in memory for it too: a later list given the same id mustn't find this one's login or links.)
    if (this._msCache) this._msCache.delete(id);
    this._vodForget(id);
    if (this.stalker) { this.stalker.sessions.delete(id); this.stalker.cmds.delete(id); }
    if (this.hostOwner) for (const [h, x] of this.hostOwner) if (x === id) this.hostOwner.delete(h);
    this.store.save();
    this._syncGuides();
    this.onChange();
  }

  reorder(ids) {
    const byId = new Map(this.all().map((l) => [l.id, l]));
    if (!Array.isArray(ids)) throw new HttpError(400, 'Invalid JSON body');
    const next = [...new Set(ids)].map((i) => byId.get(i)).filter(Boolean);
    for (const l of this.all()) if (!next.includes(l)) next.push(l);
    this.store.data.lists = next;
    this.store.save();
    this.onChange();
  }

  // ------------------------------------------------------------ loading
  /**
   * A refresh that was still running when the server last stopped means the server died during it (most likely it
   * ran out of memory). Starting it again at once would just do the same, over and over: wait 6 hours (12, 24…), and
   * say so on the list. The saved copy keeps working meanwhile.
   */
  _interrupted() {
    let any = false;
    for (const x of [...this.all(), ...this.guides()]) {
      const st = x.status;
      if (!st || !st.running) continue;
      st.crashes = (st.crashes || 0) + 1;
      st.holdUntil = Date.now() + Math.min(48, 6 * 2 ** (st.crashes - 1)) * 3600e3;
      st.ok = false;
      st.error = 'The server stopped while refreshing this (probably out of memory). It tries again ' + (st.crashes > 1 ? 'later' : 'in 6 hours') + '; the saved copy is used meanwhile.';
      log(`“${x.name}”: the server stopped while refreshing it last time — not trying again until ${new Date(st.holdUntil).toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
      delete st.running;
      any = true;
    }
    if (any) this.store.flush(true); // (now: a background write could be lost if the server dies, and these say whether it did)
  }

  /** Reads each list's saved copy at startup (no network), then refreshes anything that's due. */
  loadSaved() {
    this._interrupted();
    for (const l of this.all()) {
      try { this._parseSaved(l); } catch (e) { log(`List “${l.name}”: saved copy unreadable (${e.message})`); }
    }
    this._syncGuides();
  }
  /**
   * The same without holding up the server: files are read in the background and turned into entries in short
   * slices, so the server already answers ("getting ready…") while big lists — hundreds of MB, slow on a shared
   * Windows drive in Docker — are read. (One JSON.parse of a big Xtream list is still a single step.)
   */
  async loadSavedAsync({ missingOnly = false } = {}) {
    if (!missingOnly) this._interrupted();
    for (const l of this.all()) {
      if (missingOnly && this.parsed.has(l.id)) continue;
      try {
        if (l.type === 'folder') { this._parseSaved(l); continue; }
        const f = this.rawFile(l);
        if (!fs.existsSync(f)) { this._parseSaved(l); continue; }
        // (A refresh that finished while the saved copy was being read has newer entries: they stay. An admin's
        // "refresh now" during a slow start-up was otherwise replaced by the older copy read here.)
        const was = this.parsed.get(l.id);
        if (WORKER_TYPES.has(l.type)) {
          let late = false;
          const pack = this._packFor(l), sig = pack && this._packSig(l, this._packConf(l, pack));
          const fresh = await parseInWorker(f, l, pack).catch((e) => { late = !!e.timeout; log(`List “${l.name}”: reading it on another thread failed (${e.message})${late ? '' : ' — reading it here'}`); return null; });
          if (late) continue;
          if (fresh) { if (this.all().includes(l) && this.parsed.get(l.id) === was) { const { pack: k, ...p } = fresh; this.parsed.set(l.id, p); if (k) this._keepPack(l.id, sig, k); this._hosts(l); } continue; }
        }
        const buf = await fs.promises.readFile(f);
        if (!this.all().includes(l) || this.parsed.get(l.id) !== was) continue; // (removed or refreshed meanwhile)
        await runSteps(this._parseBufSteps(l, buf, { was }));
      } catch (e) { log(`List “${l.name}”: saved copy unreadable (${e.message})`); }
    }
    this._syncGuides();
  }

  /**
   * Start-up from the saved catalogue (lib/catsnap.js): what each list's saved copy would tell — its guides, the
   * hosts its streams come from — is taken from there, and the copy itself is read only when the catalogue is next
   * put together (itemSteps). Lists the snapshot doesn't know: see loadSavedAsync({ missingOnly }).
   */
  fromSnapshot(meta) {
    this._interrupted();
    if (!this.hostOwner) this.hostOwner = new Map();
    for (const l of this.all()) {
      try {
        if (l.type === 'folder') { this._parseSaved(l); continue; }
        const m = meta && meta[l.id];
        if (!m || !fs.existsSync(this.rawFile(l))) continue;
        this.parsed.set(l.id, { items: null, epgUrls: m.epgUrls || [], format: m.format || '', name: m.name || '' });
        for (const h of m.hosts || []) this.hostOwner.set(h, l.id);
      } catch (e) { log(`List “${l.name}”: ${e.message}`); }
    }
    this._syncGuides();
  }
  /** What fromSnapshot needs again, per list (the rest is in the catalogue itself). */
  snapshotMeta() {
    const out = {};
    const hosts = new Map();
    for (const [h, id] of this.hostOwner || []) (hosts.get(id) || hosts.set(id, []).get(id)).push(h);
    for (const l of this.all()) {
      const p = this.parsed.get(l.id);
      if (!p || l.type === 'folder') continue;
      out[l.id] = { epgUrls: p.epgUrls || [], format: p.format || '', name: p.name || '', hosts: hosts.get(l.id) || [] };
    }
    return out;
  }

  _parseSaved(l, quiet) {
    if (l.type === 'folder') { this._library(l); this.parsed.set(l.id, this._folderItems(l)); return; }
    const f = this.rawFile(l);
    // No saved copy (e.g. just restored from a backup, which leaves provider downloads out): fetch it soon.
    if (!fs.existsSync(f)) { if (l.status) { l.status.at = 0; l.status.triedAt = 0; } return; }
    const g = this._parseBufSteps(l, fs.readFileSync(f));
    while (!g.next().done);
  }
  /** guard: { was } — nothing is set if the list's entries changed from `was` meanwhile (a refresh finished). */
  *_parseBufSteps(l, buf, guard) {
    let parsed;
    if (this._isJson(l)) {
      const text = buf.toString('utf8');
      yield;
      const data = JSON.parse(text);
      yield;
      parsed = this._jsonItems(l, data);
    } else {
      const text = P.decodeText(buf);
      yield;
      parsed = this._parseText(l, text);
    }
    yield;
    if (guard && this.parsed.get(l.id) !== guard.was) return;
    this.parsed.set(l.id, parsed);
    this._hosts(l);
  }

  /** A list's entries for building the catalogue: read again from the saved copy if they were released. */
  itemsFor(l) {
    const g = this.itemSteps(l);
    while (!g.next().done);
    return this.parsed.get(l.id);
  }
  /** The same, in steps (the catalogue builds in slices so the server keeps answering while a big list is read). */
  *itemSteps(l, { worker = false } = {}) {
    const p = this.parsed.get(l.id);
    if (!p || p.items || l.type === 'folder') return;
    try {
      const f = this.rawFile(l);
      if (!fs.existsSync(f)) return;
      // (On another thread when the caller waits for a yielded promise: Catalog.buildAsync does.)
      if (worker && WORKER_TYPES.has(l.type)) {
        let fresh = null, late = false;
        yield parseInWorker(f, l).then((r) => { fresh = r; }, (e) => { late = !!e.timeout; log(`List “${l.name}”: reading it on another thread failed (${e.message})${late ? '' : ' — reading it here'}`); });
        if (late) return;
        if (fresh) { if (this.parsed.get(l.id) === p) this.parsed.set(l.id, fresh); return; }
      }
      const buf = fs.readFileSync(f);
      yield;
      if (this._isJson(l)) {
        const text = buf.toString('utf8');
        yield;
        const data = JSON.parse(text);
        yield;
        const fresh = this._jsonItems(l, data);
        // (Unless the list was refreshed or removed meanwhile: then that newer state stays.)
        if (this.parsed.get(l.id) === p) this.parsed.set(l.id, fresh);
      } else {
        const text = P.decodeText(buf);
        yield;
        const fresh = this._parseText(l, text);
        if (this.parsed.get(l.id) === p) this.parsed.set(l.id, fresh);
      }
      // (The hosts are the same as when it was first read: the saved copy hasn't changed.)
    } catch (e) { log(`List “${l.name}”: saved copy unreadable (${e.message})`); }
  }
  // ------------------------------------------------------------ packed for the catalogue
  // The catalogue's items made of a list's entries beside the server, as JSON in pieces, and kept from one build to the
  // next: a build then reads again only the lists that changed, and the server's thread never holds a million entries as
  // objects. opts: what they go by besides the list (Catalog.itemOpts; itemOpts here: the same, asked — server.js).
  _packFor(l) { return (this.itemOpts && WORKER_TYPES.has(l.type) && this.itemOpts()) || undefined; }
  /**
   * What a pack is made from, besides the code: the list's settings and saved copy, and opts. conf: _packConf as it was
   * when the reading began — a list's language changed while it was read had what was made for the old one kept as the
   * new one's. (rev: each refresh is another copy, also where the disk's clock is too coarse to say so.)
   */
  _packSig(l, conf) {
    const st = this._stat(l);
    return st && `${this.revs.get(l.id) || 0}|${st}|${conf}`;
  }
  _stat(l) { try { const st = fs.statSync(this.rawFile(l)); return `${st.size}|${st.mtimeMs}`; } catch { return ''; } }
  _packConf(l, opts) { const { status, account, connTest, name, ...conf } = l; return JSON.stringify([conf, opts]); }
  /** What a pack holds: the same one gives the same titles. */
  _packId(conf, sum) { return crypto.createHash('sha1').update(conf + sum).digest('hex'); }
  _keepPack(id, sig, pack) {
    let n = 0;
    for (const [k, x] of this.packs) if (k !== id) n += x.bytes;
    const bytes = pack.parts.reduce((a, b) => a + b.length, 0);
    this.packs.delete(id);
    if (sig && n + bytes <= PACKS_MAX) this.packs.set(id, { ...pack, sig, bytes });
  }
  /** A build of the catalogue starts / is in place (false: it failed). See taken. */
  buildStarts() { this.taking = new Map(); }
  buildEnds(ok) { if (ok && this.taking) this.taken = this.taking; this.taking = null; }
  /** A list's packed items ({ parts, dropped, adult }), in steps; null when it isn't a list for this (itemSteps then). */
  *packSteps(l, opts) {
    const p = this.parsed.get(l.id);
    if (!p || p.items || !WORKER_TYPES.has(l.type)) return null;
    // (Again when its saved copy was replaced meanwhile: the catalogue would have the older one, and the refresh that
    // replaced it could have found nothing new against the catalogue before this.)
    for (let i = 0; i < 5; i++) {
      const conf = this._packConf(l, opts), sig = this._packSig(l, conf);
      if (!sig) return null;
      let k = this.packs.get(l.id);
      if (!k || k.sig !== sig) {
        let fresh = null, late = false;
        yield parseInWorker(this.rawFile(l), l, opts).then((r) => { fresh = r; }, (e) => { late = !!e.timeout; log(`List “${l.name}”: reading it on another thread failed (${e.message})`); });
        if (late) return { parts: [], dropped: 0 }; // (left out of this build, as itemSteps leaves it)
        if (!fresh) return null;
        if (this._packSig(l, conf) !== sig && i < 4) continue;
        k = fresh.pack;
        this._keepPack(l.id, sig, k);
      }
      if (this.taking) this.taking.set(l.id, this._packId(conf, k.sum));
      return k;
    }
  }

  releaseItemsSoon(ms = 3 * 60e3) {
    clearTimeout(this._releaseTimer);
    this._releaseTimer = setTimeout(() => this.releaseItems(), ms);
    if (this._releaseTimer.unref) this._releaseTimer.unref();
  }
  /**
   * Frees one list's raw entries as soon as the catalogue has taken what it needs from them (a big list is a few hundred
   * MB): while the catalogue is built, only the list being read is in memory, not all of them at once — the build's
   * peak about 500 MB lower. Not the household's own folders, nor a list with no saved copy to read them from again.
   */
  releaseItemsOf(l) {
    const p = this.parsed.get(l.id);
    if (!p || !p.items || l.type === 'folder' || !this.all().includes(l)) return;
    try { if (!fs.existsSync(this.rawFile(l))) return; } catch { return; }
    this.parsed.set(l.id, { ...p, items: null });
  }
  /** Frees the raw entries (big lists take hundreds of MB); the catalogue has what it needs. */
  releaseItems() {
    for (const [id, p] of this.parsed) { const l = this.all().find((x) => x.id === id); if (p.items && l && l.type !== 'folder') this.parsed.set(id, { ...p, items: null }); }
  }

  /** Which list each stream host belongs to (so requests to it use that list's proxy). */
  _hosts(l) {
    if (!this.hostOwner) this.hostOwner = new Map();
    for (const [h, id] of this.hostOwner) if (id === l.id) this.hostOwner.delete(h);
    const add = (u) => { const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#:]+)/i.exec(u || ''); if (m) this.hostOwner.set(m[1].toLowerCase(), l.id); };
    add(l.server); add(l.url); add(l.portal);
    const p = this.parsed.get(l.id);
    const seen = new Set();
    for (const it of (p && p.items) || []) {
      const u = it.url || '';
      const k = u.slice(0, 40);
      if (seen.has(k)) continue;
      seen.add(k);
      add(u);
    }
    for (const u of (p && p.urls) || []) add(u); // (its entries packed, not here: sampleUrls)
    for (const u of (p && p.epgUrls) || []) add(u);
  }
  ownerOf(url) {
    const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#:]+)/i.exec(url || '');
    return m && this.hostOwner ? this.hostOwner.get(m[1].toLowerCase()) || '' : '';
  }

  /**
   * The provider's account details right now (status, expiry, connections in use) — a quick request that doesn't
   * use a stream connection. Cached for `maxAge` ms.
   */
  /**
   * The Xtream account behind a list: an Xtream list's own, or a playlist link from an Xtream panel
   * (…/get.php?username=…&password=…), which has the same account. null for other lists.
   */
  xtAccountOf(l) {
    if (l.type === 'xtream') return l;
    if (l.type !== 'url') return null;
    const m = /^(https?:\/\/[^/?#]+)\/get\.php\?(.*)$/i.exec(l.url || '');
    if (!m) return null;
    const q = new URLSearchParams(m[2]);
    return q.get('username') && q.get('password') ? { server: m[1], username: q.get('username'), password: q.get('password'), ua: l.ua } : null;
  }
  /** Takes the account details an Xtream server sent (user_info) onto a list; a check that worked clears an old error. */
  _setAccount(l, u) {
    const exp = xtTime(u.exp_date);
    const { error, ...prev } = l.account || {};
    l.account = { ...prev, status: u.status || '', expires: exp || null, maxConnections: u.max_connections || '', activeConnections: u.active_cons || '', trial: String(u.is_trial) === '1', formats: u.allowed_output_formats || prev.formats || [], checkedAt: Date.now() };
  }

  async accountStatus(id, maxAge = 60e3) {
    const l = this.get(id);
    const xa = this.xtAccountOf(l);
    if (!xa && l.type !== 'stalker') return null;
    if (l.account && l.account.checkedAt && Date.now() - l.account.checkedAt < maxAge) return l.account;
    if (l.type === 'stalker') {
      try {
        const a = await this.stalker.account(l);
        // (account() answers an empty status when the portal didn't answer: the expiry known from last time stays, marked
        // as an error and asked again within the hour, instead of being wiped until the next day's check.)
        if (!a.status && l.account && (l.account.status || l.account.expires)) { const { error, ...prev } = l.account; l.account = { ...prev, error: 'The portal didn’t answer.', errorAt: Date.now() }; }
        else l.account = a;
        this.store.save();
      } catch (e) { l.account = { ...(l.account || {}), error: e.message, checkedAt: Date.now() }; }
      return l.account;
    }
    if (this._acct && this._acct[id]) return this._acct[id];
    (this._acct || (this._acct = {}))[id] = (async () => {
      try {
        const info = await this._xtApi(xa, '');
        if (!info || !info.user_info) throw new Error('The server didn’t send the account’s details.');
        // (3.0.10: what many panels answer once an account has run out, with nothing else in it: its end date was wiped
        // with that, and Admin's "has expired" went away the day it had.)
        if (String(info.user_info.auth) === '0') throw new Error('The server rejected that username or password.');
        this._setAccount(l, info.user_info);
        this.store.save();
      } catch (e) { l.account = { ...(l.account || {}), error: e.message, errorAt: Date.now() }; }
      return l.account;
    })().finally(() => { delete this._acct[id]; });
    return this._acct[id];
  }

  _parseText(l, text) {
    const base = l.type === 'url' ? l.url : '';
    const r = P.parse(text, base);
    if (!r.items.length) {
      // (3.0.10: what came instead is shown: mostly it says itself what's wrong, "Your subscription has expired".)
      let said = text.length < 5000 ? text.trim() : '';
      if (!said && !text.trim()) throw new Error(l.type === 'file' ? 'That file is empty.' : 'The server sent nothing instead of a playlist. (Often what it does for an account that has run out.)');
      if (/^[{[]/.test(said)) try { const j = JSON.parse(said); said = String([j.error, j.message, j.msg].find((x) => x && typeof x === 'string') || said); } catch {}
      if (said && l.type !== 'file' && !/^#EXT/i.test(said)) throw new Error(`This isn’t a playlist. The server answered: “${said.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '(address)').replace(/\s+/g, ' ').slice(0, 120)}”`);
      throw new Error(r.sawHeader ? 'The playlist has no playable entries.' : 'This doesn’t look like a playlist (M3U, PLS, XSPF, ASX or JSON).');
    }
    return { items: r.items, epgUrls: r.epgUrls || [], format: r.format || 'M3U', name: r.name || '' };
  }

  /** What the provider itself says is wrong with a list's account, if it was asked since `at`: '' when nothing. */
  _accountSays(l, at) {
    const a = l.account;
    if (!a || a.error || !(a.checkedAt >= at)) return '';
    const day = a.expires ? new Date(a.expires).toISOString().slice(0, 10) : '';
    if (/expired/i.test(a.status) || (a.expires && a.expires < Date.now())) return day && a.expires < Date.now() ? `The provider says this account ran out on ${day}.` : 'The provider says this account has run out.';
    return a.status && !/^active$/i.test(a.status) ? `The provider says this account is “${String(a.status).slice(0, 40)}”.` : '';
  }
  /**
   * A list that suddenly has less than half of what it had: its saved copy stays for a few hours of asking again, as for
   * one that came empty (xtShort); still so then, it's believed. (3.0.10: a download the provider cut short without
   * saying so, or an export in the middle of its own update, was taken for the whole: the rest was gone for 12 hours.)
   */
  _checkCount(l, n) {
    const st = l.status, had = st.count || 0;
    if (had < 100 || n * 2 >= had || st.other || st.shortSince < Date.now() - XT_EMPTY_KEPT || !fs.existsSync(this.rawFile(l))) return;
    if (!st.shortSince) st.shortSince = Date.now();
    throw new Error(`Only ${n} of its ${had} entries came: the saved copy is kept for a few hours.`);
  }

  async refresh(id, { throwErrors = false, again = false, round = false } = {}) {
    if (this.running.has(id)) {
      // (Changed while a refresh runs, e.g. a new address: that one fetched the old one, so go again once it's done.)
      if (again) (this.again || (this.again = new Set())).add(id);
      return this.running.get(id);
    }
    const job = this._refresh(id, throwErrors, round).finally(() => {
      this.running.delete(id);
      if (this.again && this.again.delete(id) && this.all().some((x) => x.id === id)) this.refresh(id).catch(() => {});
    });
    this.running.set(id, job);
    return job;
  }

  async _refresh(id, throwErrors, round) {
    const l = this.get(id);
    // (Removed while this ran: nothing of it is written or registered.)
    const gone = () => !this.all().includes(l);
    let partial = '', pack = null, packConf = '', same = false;
    const problems = [], started = Date.now();
    l.status = l.status || {};
    l.status.triedAt = Date.now();
    // Written down before starting: if the server dies during it, the next start knows (see loadSaved).
    l.status.running = Date.now();
    await this.store.written(); // (it must be on disk before the refresh can crash the server)
    if (gone()) return this.view(l);
    try {
      let parsed;
      if (l.type === 'url') {
        let buf = await download(l.url, { ua: l.ua || this.ua });
        // (3.0.10: read beside the server, as its saved copy is: a list of 300,000 entries held everyone up for seconds.)
        const f = this.rawFile(l), tmp = f + '.tmp', opts = this._packFor(l);
        packConf = opts && this._packConf(l, opts);
        try {
          await fs.promises.writeFile(tmp, buf); buf = null; // (up to 400 MB: read again from there)
          try {
            const r = await parseInWorker(tmp, l, opts);
            pack = r.pack || null; delete r.pack;
            parsed = r;
          } catch (e) { if (e.timeout) throw e; parsed = this._parseText(l, P.decodeText(await fs.promises.readFile(tmp))); log(`List “${l.name}”: reading it beside the server failed (${e.message}) — read here`); } // (nothing in it to play: that's thrown here too)
          if (!gone()) this._checkCount(l, parsed.items ? parsed.items.length : parsed.count);
        } catch (e) { await fs.promises.unlink(tmp).catch(() => {}); throw e; }
        if (gone()) { await fs.promises.unlink(tmp).catch(() => {}); return this.view(l); }
        await putInPlace(tmp, f);
      } else if (l.type === 'file') {
        parsed = this._parseText(l, P.decodeText(fs.readFileSync(this.rawFile(l))));
      } else if (l.type === 'xtream') {
        // (Beside the server — lib/xtworker.js — unless that thread can't be had: then here, as before.)
        const out = this.rawFile(l) + '.tmp';
        let beside = null;
        try { beside = await this._xtRefreshBeside(l, out); } catch (e) { if (!(e && e.worker)) throw e; log(`List “${l.name}”: reading it beside the server failed (${e.message}) — reading it here`); }
        if (beside && !beside.m3u) {
          parsed = beside.parsed; pack = beside.pack; packConf = beside.conf;
          if (!(parsed.items ? parsed.items.length : parsed.count)) { fs.promises.unlink(out).catch(() => {}); throw this._xtNothing(l); }
          if (gone()) { fs.promises.unlink(out).catch(() => {}); return this.view(l); }
          await putInPlace(out, this.rawFile(l));
          problems.push(...beside.problems);
        } else {
          const data = beside ? beside.m3u : await this._xtLoad(l, problems);
          parsed = this._xtItems(l, data);
          if (!parsed.items.length) throw this._xtNothing(l);
          if (gone()) return this.view(l);
          if (data.m3u) this._checkCount(l, parsed.items.length);
          await writeJsonSliced(this.rawFile(l), data);
        }
      } else if (l.type === 'folder') {
        const lib = this._library(l);
        await lib.scan();
        problems.push(...(lib.problems || []));
        parsed = this._folderItems(l);
      } else if (l.type === 'stalker' || l.type === 'mediaserver') {
        const data = await (l.type === 'stalker' ? this.stalker.load(l, this._portalSaved(l)) : this.mediaserver.load(l, this._msData(l)));
        if (l.type === 'stalker') this._portalShort(l, data, problems);
        const prevCmds = this.stalker.cmds.get(l.id);
        parsed = this._jsonItems(l, data);
        if (!parsed.items.length) {
          // (The portal's commands go with the copy still in use: an empty answer replaced them with none, and every
          // channel and film of the saved copy then failed to play — "doesn't list that any more" — until a restart.)
          if (l.type === 'stalker') { if (prevCmds) this.stalker.cmds.set(l.id, prevCmds); else this.stalker.cmds.delete(l.id); }
          throw new Error('The account works, but it has nothing to watch.');
        }
        if (gone()) return this.view(l);
        if (l.type === 'mediaserver') this._checkCount(l, parsed.items.length);
        await writeJsonSliced(this.rawFile(l), data);
      }
      if (problems.length) { const says = this._accountSays(l, started); if (says) problems.unshift(says); }
      partial = problems.join(' ');
      if (gone()) {
        if (l.type === 'folder') { this.libraries.delete(l.id); try { fs.unlinkSync(path.join(this.dir, `${l.id}.library.json`)); } catch {} }
        // (Removed while its new copy was being written: remove() deleted the old one before this one landed, and the
        // new one — up to 400 MB — was left on disk for good.)
        else { try { fs.unlinkSync(this.rawFile(l)); } catch {} }
        return this.view(l);
      }
      this.parsed.set(l.id, parsed);
      this.revs.set(l.id, (this.revs.get(l.id) || 0) + 1);
      if (pack) this._keepPack(l.id, this._packSig(l, packConf), pack); else this.packs.delete(l.id);
      this._hosts(l);
      const count = parsed.items ? parsed.items.length : parsed.count;
      // (What the catalogue takes from it, and of which saved copy: server.js catalogInputs, and the end of this.)
      delete l.status.sum; delete l.status.sumOf;
      if (pack) { l.status.sum = this._packId(packConf, pack.sum); l.status.sumOf = this._stat(l); }
      // Part of it failed (that part kept from the saved copy): saved, but shown as a problem and tried again sooner.
      Object.assign(l.status, { ok: !partial, error: partial || null, count, at: Date.now(), format: parsed.format });
      if (partial) { l.status.partial = true; l.status.problems = problems; l.status.fails = (l.status.fails || 0) + 1; } else { delete l.status.partial; delete l.status.problems; delete l.status.fails; }
      delete l.status.other; delete l.status.shortSince;
      // (What the next refresh compares with: xtAssemble.)
      if (l.type === 'xtream' || l.type === 'stalker') {
        // (Counted where the entries were made: read beside the server, they come packed, not as entries.)
        const since = {}, was = l.status.emptySince || {};
        for (const [i, label] of XT_PARTS) if (xtKept(label, partial)) since[i] = was[i] || Date.now();
        if (parsed.parts) l.status.parts = parsed.parts; else delete l.status.parts; // (its M3U export: no parts)
        if (Object.keys(since).length) l.status.emptySince = since; else delete l.status.emptySince;
      }
      delete l.status.crashes;
      // Nothing in it changed that anyone here can see (the catalogue in use, and the one being built if any, took the
      // very same): not built again — half a minute's work, and until now after each list's refresh.
      const id2 = pack && l.status.sum, t = this.taking && this.taking.get(l.id);
      same = !!id2 && !!this.onSame && this.taken.get(l.id) === id2 && (!t || t === id2);
      log(`List “${l.name}”: ${count} items${same ? ' (nothing changed that anyone here can see: the catalogue stays as it is)' : ''}`);
    } catch (e) {
      // (3.0.10: the provider's own word for it when it has one, instead of "The account works, but it has no channels" for
      // one that has run out. A playlist link from an Xtream panel has an account too: asked when an answer came at all.)
      if (l.type === 'url' && !gone() && this.xtAccountOf(l) && !/^Couldn’t download it|^Only \d/.test(e.message)) await Promise.race([this.accountStatus(l.id, 0).catch(() => {}), new Promise((r) => setTimeout(r, 15000).unref())]);
      // (Refused, past the end date it gave before: that's why.)
      const over = /rejected that username/.test(e.message) && l.account && l.account.expires && l.account.expires < Date.now();
      const says = over ? this._accountSays({ account: { ...l.account, error: '' } }, 0) : this._accountSays(l, started);
      if (says) e = Object.assign(new Error(says), { cause: e });
      Object.assign(l.status, { ok: false, error: e.message, fails: (l.status.fails || 0) + 1 });
      delete l.status.partial; delete l.status.problems;
      if (gone()) return this.view(l);
      log(`List “${l.name}” failed: ${e.message}${this.parsed.has(l.id) ? ' (keeping the saved copy)' : ''}`);
      if (throwErrors) { delete l.status.running; this.store.save(); throw e; }
    }
    delete l.status.running;
    if (gone()) return this.view(l);
    this.store.save();
    this._syncGuides();
    if (same) this.onSame(); else this.onChange(round); // (round: one of several being refreshed in a row — onRound follows)
    if (partial) log(`List “${l.name}”: ${partial}`);
    return this.view(l);
  }

  // ------------------------------------------------------------ Xtream Codes
  async _xtApi(l, action, params = {}) {
    const url = `${l.server}/player_api.php?${xq(l, action ? { action, ...params } : params)}`;
    const text = P.decodeText(await download(url, { ua: l.ua || this.ua, timeout: 120000 })).trim();
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new Error(xtNot(text)); }
  }

  /** Signed in, and nothing in it: why. (An expired account's lists come empty: that "the account works" sent people looking elsewhere.) */
  _xtNothing(l) {
    const s = String((l.account && l.account.status) || '');
    return new Error(s && !/^active$/i.test(s) ? `The provider says this account is “${s}”: it sends no channels or videos.` : 'The account works, but it has no channels or videos.');
  }

  /** The account's own answer (and its details noted), or the M3U export when the API isn't there: { info } | { m3u }. */
  async _xtInfo(l) {
    let info;
    try {
      info = await this._xtApi(l, '');
      if (!info || !info.user_info) throw new Error('The server didn’t answer like an Xtream Codes server.');
    } catch (e) {
      // (3.0.10: not for one that is the API: a panel that answered 502 there for a moment had its whole list replaced by
      // the export, with no years, plots or episodes, and other keys, for the 12 hours to the next refresh. Two days on, it is.)
      const st = l.status || {};
      if (st.format === 'Xtream Codes' && !st.other && Date.now() - (st.at || 0) < 48 * 3600e3) throw e;
      // Not the API? Many panels still offer the M3U export.
      try {
        const buf = await download(`${l.server}/get.php?${xq(l, { type: 'm3u_plus', output: 'ts' })}`, { ua: l.ua || this.ua });
        return { m3u: P.decodeText(buf), fetchedAt: Date.now() };
      } catch { throw e; }
    }
    if (String(info.user_info.auth) === '0') throw new Error('The server rejected that username or password.');
    // (The account's details came with it: no separate check needed. Only _setAccount: a second copy here replaced it
    // and lost the formats kept from before when the panel left them out — streams then asked for the wrong format.)
    this._setAccount(l, info.user_info);
    l.tz = (info.server_info && info.server_info.timezone) || '';
    return { info };
  }
  /** What a portal suddenly has much less of, or none, kept from the saved copy for a few hours (data: changed), and said. */
  _portalShort(l, data, problems) {
    const old = this._portalSaved(l)();
    if (!old || (old.of && old.of !== data.of) || l.status.other) return;
    for (const [i, label, key, cats] of [[1, 'live channels', 'channels', 'genres'], [3, 'films', 'vod', 'vodCats'], [5, 'series', 'series', 'seriesCats']]) {
      if (key !== 'channels' && l.vod === false) continue; // (the admin's choice)
      const was = old[key] || [], short = xtShort(data[key].length, was.length, label, (l.status.emptySince || {})[i]);
      if (!short) continue;
      problems.push(short);
      data[key] = was;
      const have = new Set(data[cats].map((c) => c.id));
      for (const c of old[cats] || []) if (!have.has(c.id)) data[cats].push(c);
    }
  }
  /** A portal's saved copy, read when it's first asked for (null: none). */
  _portalSaved(l) {
    let prev;
    return () => { if (prev === undefined) { prev = null; try { const d = JSON.parse(readText(this.rawFile(l))); if (d && Array.isArray(d.channels)) prev = d; } catch {} } return prev; };
  }
  _xtSaved(l) {
    let prev;
    return () => {
      if (prev === undefined) {
        prev = null;
        if (!xtOther(l)) try { const d = JSON.parse(readText(this.rawFile(l))); if (d && d.cats && !d.m3u) prev = d; } catch {}
      }
      return prev;
    };
  }

  async _xtLoad(l, problems = []) {
    const first = await this._xtInfo(l);
    if (first.m3u) return first;
    const res = (await this._xtParts(l)).map((x) => (x.e ? new Error(x.e) : xtParse(P.decodeText(x.b).trim())));
    return xtAssemble(first.info, res, this._xtSaved(l), problems, l);
  }

  /**
   * An Xtream refresh with the heavy part beside the server (lib/xtworker.js): the answers are fetched here, then read,
   * put together, turned into entries and saved there — a big provider's answers are 300,000 entries, and reading them
   * here held the server up for seconds at a time, for minutes, at every refresh. Resolves to { parsed, problems }
   * (or { m3u: the account's M3U export, as _xtInfo gave it }, read by the caller)
   * with the saved copy written to `out`; rejects with the refresh's own error, or { worker: true } when that thread
   * failed (the caller then does it all here).
   */
  async _xtRefreshBeside(l, out) {
    const first = await this._xtInfo(l);
    // (The M3U export: read here, as before — handed back as it is, so the caller doesn't download it all again.)
    if (first.m3u) return { m3u: first };
    const pack = this._packFor(l);
    // (As bytes, handed over without a copy: thirty megabytes made into text here and copied to the other thread held
    // the server up for a sixth of a second, twice or three times a refresh.)
    const texts = await this._xtParts(l);
    return new Promise((resolve, reject) => {
      let w;
      const limit = Math.round(require('v8').getHeapStatistics().heap_size_limit / 1048576);
      const conf = pack && this._packConf(l, pack);
      try { w = new Worker(path.join(__dirname, 'xtworker.js'), { workerData: { list: JSON.parse(JSON.stringify(l)), info: first.info, texts, saved: this.rawFile(l), out, pack }, transferList: texts.filter((x) => x.b).map((x) => x.b.buffer), resourceLimits: { maxOldGenerationSizeMb: limit } }); } catch (e) { return reject({ worker: true, message: e.message }); }
      let head = null, done = false;
      const items = [];
      // (A thread that never answers: this refresh fails, as a download that failed would, and the others go on.)
      const timer = setTimeout(() => { if (!done) { done = true; reject(new Error('reading it took too long')); w.terminate(); } }, WORKER_TIMEOUT).unref();
      w.once('exit', () => clearTimeout(timer));
      w.on('message', (m) => {
        if (m.fail) { done = true; reject(new Error(m.fail)); w.terminate(); }
        else if (m.error) { done = true; reject({ worker: true, message: m.error }); w.terminate(); }
        else if (m.pack) { done = true; const { problems, ...rest } = m.head; resolve({ parsed: { ...rest, items: null }, problems: problems || [], pack: m.pack, conf }); }
        else if (m.head) head = m.head;
        else if (m.items) { for (const it of m.items) items.push(it); setImmediate(() => w.postMessage(1)); }
        else if (m.done) { done = true; const { count, problems, ...rest } = head || {}; resolve({ parsed: { ...rest, items }, problems: problems || [] }); }
      });
      w.on('error', (e) => { if (!done) { done = true; reject({ worker: true, message: e.message }); } });
      w.on('exit', (code) => { if (!done) { done = true; reject({ worker: true, message: `the thread stopped (${code})` }); } });
    });
  }
  /**
   * The six answers as they came: { b: bytes } or { e: what went wrong } each. Those that didn't come, or came as a page
   * instead of data, are asked for once more, one by one, when the others are in. (3.0.10: panels that don't like six
   * requests at once refuse one of them; it was asked for half an hour later, with the hundred megabytes of all the
   * others again.) Not one that isn't there, isn't allowed, or already took two minutes.
   */
  async _xtParts(l) {
    const get = (a) => this._xtBytes(l, a).then((b) => ({ b: b.byteLength === b.buffer.byteLength ? b : new Uint8Array(b) }), (e) => ({ e: e.message }));
    const out = await Promise.all(XT_ACTS.map(get));
    const again = (x) => (x.e ? !/timed out|HTTP 40[0-7]|too big/.test(x.e) : /^\s*</.test(Buffer.from(x.b.subarray(0, 40)).toString('latin1')));
    // (All of them: that's no moment's hiccup.)
    if (!out.every(again)) for (let i = 0; i < out.length; i++) {
      if (!again(out[i]) || !this.all().includes(l)) continue;
      await new Promise((r) => setTimeout(r, this.partAgainMs === undefined ? 2000 : this.partAgainMs));
      const x = await get(XT_ACTS[i]);
      if (x.b && !again(x)) out[i] = x;
    }
    return out;
  }
  /** One API answer as it came, not read: see _xtApi. */
  _xtBytes(l, action, params = {}) {
    return download(`${l.server}/player_api.php?${xq(l, action ? { action, ...params } : params)}`, { ua: l.ua || this.ua, timeout: 120000 });
  }

  _xtItems(l, data) {
    const epgUrls = [`${l.server}/xmltv.php?${xq(l)}`];
    if (data.m3u) {
      const r = this._parseText({ ...l, type: 'url', url: l.server + '/' }, data.m3u);
      return { ...r, epgUrls: r.epgUrls.length ? r.epgUrls : epgUrls, format: 'Xtream Codes (M3U)' };
    }
    const cat = (list) => new Map(list.map((x) => [String(x.category_id), xtStr(x.category_name)]));
    const lc = cat(data.cats.live), vc = cat(data.cats.vod), sc = cat(data.cats.series);
    const formats = (data.info && data.info.user_info && data.info.user_info.allowed_output_formats) || [];
    const liveExt = !formats.length || formats.includes('ts') ? 'ts' : formats.includes('m3u8') ? 'm3u8' : formats[0];
    const U = encodeURIComponent(l.username), PW = encodeURIComponent(l.password);
    const items = [];
    for (const s of data.live) {
      const id = s.stream_id;
      const e = {
        name: xtStr(s.name) || `Channel ${id}`, type: s.stream_type === 'radio_streams' ? 'radio' : 'live',
        url: `${l.server}/live/${U}/${PW}/${id}.${liveExt}`, tvgId: xtStr(s.epg_channel_id), logo: xtStr(s.stream_icon),
        group: lc.get(String(s.category_id)) || 'Live', category: lc.get(String(s.category_id)) || '', chno: s.num ? String(s.num) : '',
        added: xtTime(s.added), xt: { kind: 'live', id }, headers: {},
      };
      if (String(s.is_adult) === '1') e.adult = true; // (the provider's own mark: lib/catalog.js isAdult)
      if (String(s.tv_archive) === '1') e.catchup = { type: 'xc', days: parseInt(s.tv_archive_duration, 10) || 7, tz: l.tz || '' };
      items.push(e);
    }
    for (const s of data.vod) {
      const id = s.stream_id;
      items.push({
        name: xtStr(s.name) || `Movie ${id}`, type: 'movie', url: `${l.server}/movie/${U}/${PW}/${id}.${xtStr(s.container_extension) || 'mp4'}`,
        logo: xtStr(s.stream_icon), group: vc.get(String(s.category_id)) || 'Movies', category: vc.get(String(s.category_id)) || '',
        rating: parseFloat(s.rating) || 0, added: xtTime(s.added), xt: { kind: 'vod', id }, tmdb: xtStr(s.tmdb || s.tmdb_id),
        year: xtYear(s.year, s.releaseDate), headers: {}, ...(String(s.is_adult) === '1' ? { adult: true } : null),
      });
    }
    for (const s of data.series) {
      const id = s.series_id;
      items.push({
        name: xtStr(s.name) || `Series ${id}`, type: 'show', url: '', logo: xtStr(s.cover), group: sc.get(String(s.category_id)) || 'Series',
        category: sc.get(String(s.category_id)) || '', rating: parseFloat(s.rating) || 0, added: xtTime(s.last_modified),
        plot: xtStr(s.plot), genre: xtStr(s.genre), cast: xtStr(s.cast), director: xtStr(s.director), year: xtYear(s.releaseDate, s.release_date, s.year),
        backdrop: xtStr(Array.isArray(s.backdrop_path) ? s.backdrop_path[0] : s.backdrop_path), trailer: xtStr(s.youtube_trailer), tmdb: xtStr(s.tmdb || s.tmdb_id),
        xt: { kind: 'series', id }, headers: {}, ...(String(s.is_adult) === '1' ? { adult: true } : null),
      });
    }
    return { items, epgUrls, format: 'Xtream Codes', name: '', parts: { 1: data.live.length, 3: data.vod.length, 5: data.series.length } }; // (parts: see _refresh)
  }

  /**
   * A provider's answer kept on disk for `ttl` ms. `ok(data)` says whether an answer is real: an empty or wrong one
   * counts as a failure, so it isn't kept (the older copy is used if there is one).
   */
  async _xtCached(l, key, ttl, fn, ok = (d) => d != null) {
    // (The id in the name is the provider's own text: anything but plain letters and digits is turned into a hash,
    // so an id like "../../users" can't make this read or write a file somewhere else.)
    const safe = /^[\w.~-]{1,80}$/.test(String(key)) ? String(key) : 'h' + crypto.createHash('sha1').update(String(key)).digest('hex');
    const f = path.join(this.dir, 'xt', `${l.id}-${safe}.json`);
    // (Read and written in the background: a series' page asks this for each copy of it, and five file operations each on
    // a slow shared folder held everyone else up for a quarter of a second or more. Written whole, then put in place.)
    const saved = async () => { try { const d = JSON.parse(await fs.promises.readFile(f, 'utf8')); return ok(d) ? d : undefined; } catch { return undefined; } };
    try {
      const st = await fs.promises.stat(f);
      if (Date.now() - st.mtimeMs < ttl) { const d = await saved(); if (d !== undefined) return d; }
    } catch {}
    try {
      const data = await fn();
      if (!ok(data)) throw new Error('The provider sent an empty answer.');
      const tmp = `${f}.tmp${this._xtN = (this._xtN || 0) + 1}`;
      // (Not kept — a full disk: used all the same.)
      try { await fs.promises.writeFile(tmp, JSON.stringify(data)); await fs.promises.rename(tmp, f); } catch { fs.promises.unlink(tmp).catch(() => {}); }
      return data;
    } catch (e) {
      const d = await saved();
      if (d !== undefined) return d;
      throw e;
    }
  }

  /** Episodes (and details) of an Xtream series. */
  async xtSeries(listId, seriesId, maxAge = 12 * 3600e3) {
    const l = this.get(listId);
    if (l.type === 'stalker') {
      const info = await this._xtCached(l, `ss${seriesId}`, maxAge, () => this.stalker.seriesInfo(l, seriesId), hasSeasons);
      return this.stalker.episodesOf(l, seriesId, info);
    }
    if (l.type === 'mediaserver') {
      const data = this._msData(l);
      // (The episodes' addresses carry the access token: the token is in the name, so a new login or key — the old
      // token signed out — isn't answered with addresses that no longer play, for up to 12 hours.)
      const tk = crypto.createHash('sha1').update(`${this.mediaserver._token(l, data)}|${data.user || ''}`).digest('hex').slice(0, 10);
      return this._xtCached(l, `ms${seriesId}-${tk}`, maxAge, () => this.mediaserver.episodes(l, data, seriesId), (d) => !!(d && Array.isArray(d.episodes) && d.episodes.length));
    }
    const data = await this._xtCached(l, `s${seriesId}`, maxAge, () => this._xtApi(l, 'get_series_info', { series_id: seriesId }), (d) => xtInfo(d, 'episodes'));
    const U = encodeURIComponent(l.username), PW = encodeURIComponent(l.password);
    const eps = [];
    for (const [season, list] of Object.entries((data && data.episodes) || {})) {
      for (const ep of xtGood(list, 'id') || []) {
        const info = (ep.info && typeof ep.info === 'object' && ep.info) || {};
        eps.push({
          id: ep.id, season: parseInt(ep.season || season, 10) || 0, episode: parseInt(ep.episode_num, 10) || 0, title: xtStr(ep.title),
          url: `${l.server}/series/${U}/${PW}/${ep.id}.${ep.container_extension || 'mp4'}`, duration: parseInt(info.duration_secs, 10) || 0,
          // What's inside the file (when the provider says), so the player knows whether the browser plays it as it is.
          cx: info.video && info.video.codec_name ? { v: String(info.video.codec_name).toLowerCase(), a: String((info.audio && info.audio.codec_name) || '').toLowerCase(), pix: String(info.video.pix_fmt || '') } : null,
          plot: xtStr(info.plot), img: xtStr(info.movie_image), rating: parseFloat(info.rating) || 0, aired: xtStr(info.releasedate) || xtStr(info.air_date),
        });
      }
    }
    eps.sort((a, b) => a.season - b.season || a.episode - b.episode);
    return { info: xtTexts((data && data.info) || {}), episodes: eps };
  }

  /** A film's provider info as last fetched (however long ago), without asking the provider: or null. */
  xtVodCached(listId, vodId) {
    let l;
    try { l = this.get(listId); } catch { return null; }
    if (l.type !== 'xtream' || !/^[\w.~-]{1,80}$/.test(`v${vodId}`)) return null;
    // (Kept in memory a while: the matches check reads every copy of every film, and reading each from disk — a
    // Windows folder shared into Docker — held the server up for seconds at a time.)
    const key = `${l.id}-v${vodId}`;
    const memo = this._vodMemo || (this._vodMemo = new Map());
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < (hit.info ? 15 * 60e3 : 5 * 60e3)) return hit.info;
    let info = null;
    try { const d = JSON.parse(fs.readFileSync(path.join(this.dir, 'xt', `${key}.json`), 'utf8')); info = (d && d.info) || null; } catch {}
    this._vodRemember(key, info);
    return info;
  }
  /**
   * What make (lib/copyfit.js factsOf) gets out of a film's provider info as last fetched, or null: only that is kept,
   * for as long as the server runs or until the provider's asked again.
   * (3.0.9: the matches check goes over every copy of every film twice, every six hours, and the copy lengths' look
   * through them does once a day: 85,000 copies, far more than the 20,000 xtVodCached keeps for a quarter of an hour, so
   * each pass read every one of those files again — minutes of reading, on a Windows folder shared into Docker, to find
   * out that nothing had changed.)
   */
  xtVodFacts(listId, vodId, make) {
    let l;
    try { l = this.get(listId); } catch { return null; }
    if (l.type !== 'xtream' || !/^[\w.~-]{1,80}$/.test(`v${vodId}`)) return null;
    const key = `${l.id}-v${vodId}`;
    const facts = this._vodFacts || (this._vodFacts = new Map());
    const have = facts.get(key);
    if (have !== undefined) return have;
    const hit = this._vodMemo && this._vodMemo.get(key);
    let info = hit && hit.info;
    if (!info) {
      try { const d = JSON.parse(fs.readFileSync(path.join(this.dir, 'xt', `${key}.json`), 'utf8')); info = (d && d.info) || null; } catch (e) {
        if (e.code !== 'ENOENT') return null; // (there, but not readable just now: looked at again next time)
        info = null;
      }
    }
    const f = info ? make(info) : null;
    // (The same cast and director on every copy of a film: kept once.)
    if (f) { const one = this._vodText || (this._vodText = new Map()); for (const k of ['cast', 'dir']) if (f[k]) { if (!one.has(f[k])) one.set(f[k], f[k]); f[k] = one.get(f[k]); } }
    facts.set(key, f);
    return f;
  }
  /** The film details kept in memory for a list are no longer its (another account, or the list is gone). */
  _vodForget(id) {
    for (const m of [this._vodMemo, this._vodFacts]) if (m) for (const k of [...m.keys()]) if (k.startsWith(id + '-v')) m.delete(k);
  }
  _vodRemember(key, info) {
    const memo = this._vodMemo || (this._vodMemo = new Map());
    memo.delete(key);
    memo.set(key, { at: Date.now(), info });
    if (memo.size > 20000) memo.delete(memo.keys().next().value);
  }

  async xtVod(listId, vodId) {
    const l = this.get(listId);
    if (l.type !== 'xtream') return {}; // (Stalker portals and media servers send the details with the list)
    const data = await this._xtCached(l, `v${vodId}`, 7 * 86400e3, () => this._xtApi(l, 'get_vod_info', { vod_id: vodId }), (d) => xtInfo(d, 'movie_data'));
    if (data && data.info) { xtTexts(data.info); this._vodRemember(`${l.id}-v${vodId}`, data.info); if (this._vodFacts) this._vodFacts.delete(`${l.id}-v${vodId}`); } // (what was just fetched: not the "nothing" kept from before)
    return (data && data.info) || {};
  }

  /** The small part of a media server list's saved copy that playing an episode needs (login, user). */
  _msData(l) {
    const c = this._msCache || (this._msCache = new Map());
    const hit = c.get(l.id);
    let st = null;
    try { st = fs.statSync(this.rawFile(l)).mtimeMs; } catch {}
    if (hit && hit.st === st) return hit.d;
    let d = {};
    try { const all = JSON.parse(readText(this.rawFile(l))); d = { user: all.user, token: all.token, kind: all.kind, as: all.as }; } catch {}
    c.set(l.id, { st, d });
    return d;
  }

  /** The real address of a Stalker portal's channel, film or episode, asked for just before playback. */
  async stalkerLink(listId, kind, id) {
    const l = this.get(listId);
    if (l.type !== 'stalker') throw new HttpError(404, 'Not a portal list');
    if (!this.stalker.cmds.has(l.id)) { const g = this.itemSteps(l); while (!g.next().done); if (!this.stalker.cmds.has(l.id)) this._parseSaved(l); }
    let seasonCmd = '';
    if (kind === 'ep') {
      const [series, rest] = String(id).split('|');
      const info = await this._xtCached(l, `ss${series}`, 12 * 3600e3, () => this.stalker.seriesInfo(l, series), hasSeasons);
      const season = ((info && info.seasons) || []).find((s) => s.id === String(rest).split('~')[0]);
      seasonCmd = season ? season.cmd : '';
      id = rest;
    }
    return this.stalker.createLink(l, kind, id, seasonCmd);
  }

  // ------------------------------------------------------------ media folders
  _library(l) {
    let lib = this.libraries.get(l.id);
    if (!lib) {
      lib = new Library({
        folders: () => l.folders || [], media: this.media,
        store: new JsonFile(path.join(this.dir, `${l.id}.library.json`), { items: {}, scannedAt: null }),
        thumbDir: path.join(this.dir, 'thumbs'),
      });
      this.libraries.set(l.id, lib);
    }
    return lib;
  }

  libraryItem(listId, id) {
    const lib = this.libraries.get(listId);
    return lib ? lib.get(id) : null;
  }

  _folderItems(l) {
    const lib = this._library(l);
    const items = [];
    for (const i of lib.items()) {
      const base = { url: `local:${l.id}:${i.id}`, local: { list: l.id, id: i.id }, logo: i.poster ? `/api/art/${l.id}/${i.id}` : `/api/art/${l.id}/${i.id}`, headers: {}, added: i.addedAt, duration: (i.probe && i.probe.duration) || 0 };
      if (i.type === 'episode') items.push({ ...base, name: `${i.show} S${String(i.season).padStart(2, '0')}E${String(i.episode).padStart(2, '0')}${i.title ? ' ' + i.title : ''}`, type: 'episode', group: 'TV Shows', show: i.show, ep: { season: i.season, episode: i.episode, title: i.title || '' } });
      else if (i.type === 'audio') items.push({ ...base, name: i.title, type: 'radio', group: i.album || 'Music', artist: i.artist || '', logo: i.poster ? base.logo : '' });
      else {
        // Jellyfin puts the movie ID on the containing folder. Read it here so cached scans work too.
        const dir = path.dirname(i.path);
        const tag = dir !== i.root && /\[tmdbid-([1-9]\d{0,10})\]/i.exec(path.basename(dir));
        if (tag) base.tmdb = tag[1];
        items.push({ ...base, name: i.title, type: 'movie', group: 'Movies', year: i.year || 0 });
      }
    }
    return { items, epgUrls: [], format: 'Media folder', name: '' };
  }

  // ------------------------------------------------------------ guides (XMLTV)
  /** Guides come from the lists (url-tvg / Xtream) plus any the admin adds by hand. */
  _syncGuides() {
    const manual = this.guides().filter((g) => !g.auto);
    const auto = [];
    const seen = new Set(manual.map((g) => g.url));
    for (const l of [...this.all(), ...this.extras]) {
      if (!l.enabled || l.useGuide === false) continue;
      const p = this.parsed.get(l.id);
      // Not loaded yet (start-up): keep the guides this list had, so their saved listings stay theirs
      // (dropping them here gave them new ids and every guide was fetched again).
      if (!p) {
        for (const g of this.guides()) if (g.auto && g.listId === l.id && !seen.has(g.url)) { seen.add(g.url); auto.push(g); }
        continue;
      }
      for (const url of p.epgUrls || []) {
        if (seen.has(url)) continue;
        seen.add(url);
        const prev = this.guides().find((g) => g.auto && g.url === url);
        auto.push(prev || { id: uid(), url, name: `From ${l.name}`, auto: true, listId: l.id, enabled: true, status: {} });
      }
    }
    const before = this.guides().map((g) => g.id).join();
    const had = new Set(this.guides().map((g) => g.id));
    this.store.data.guides = [...manual, ...auto];
    if (this.store.data.guides.map((g) => g.id).join() !== before) {
      this.store.save(); this.onGuides('changed');
      // A list's guide seen for the first time (a list just added, or one that now names a guide): fetched now, not at
      // the next check up to five minutes on — the guide stayed empty all that time after adding a list.
      for (const g of auto) if (!had.has(g.id) && !(g.status && (g.status.at || g.status.triedAt))) setTimeout(() => { if (this.guides().some((x) => x.id === g.id)) this.refreshGuide(g.id).catch(() => {}); }, 3000).unref();
    }
  }

  /** A guide as Admin sees it: a Schedules Direct one without its password hash. */
  guideView(g) { return g && g.sd ? { ...g, sd: { user: g.sd.user } } : g; }

  /** The lineups on a Schedules Direct account, to choose one from: { username, password } → [{ id, name, … }]. */
  sdLineups({ username, password }) {
    const user = String(username || '').trim();
    if (!user || !password) throw new HttpError(400, 'Enter the Schedules Direct user name and password.');
    return this.sd.lineups({ user, hash: SchedulesDirect.hash(String(password)) });
  }

  addGuide({ url, name, sd }) {
    if (sd && typeof sd === 'object') {
      const user = String(sd.username || '').trim(), lineup = String(sd.lineup || '').trim();
      if (!user || !sd.password) throw new HttpError(400, 'Enter the Schedules Direct user name and password.');
      if (!/^[A-Za-z0-9-]{3,80}$/.test(lineup)) throw new HttpError(400, 'Choose one of the account’s lineups.');
      if (this.guides().some((x) => x.url === 'sd:' + lineup)) throw new HttpError(400, 'That lineup is already one of the guides.');
      const g = { id: uid(), url: 'sd:' + lineup, name: String(name || '').trim().slice(0, 120) || `Schedules Direct: ${lineup}`, auto: false, enabled: true, status: {}, sd: { user, hash: SchedulesDirect.hash(String(sd.password)) } };
      this.guides().push(g);
      this.store.save();
      return this.refreshGuide(g.id);
    }
    url = String(url || '').trim();
    if (!isUrl(url)) throw new HttpError(400, 'Enter a web address starting with http:// or https://');
    const g = { id: uid(), url, name: String(name || '').trim() || new URL(url).hostname, auto: false, enabled: true, status: {} };
    this.guides().push(g);
    this.store.save();
    return this.refreshGuide(g.id);
  }

  updateGuide(id, patch) {
    const g = this.guides().find((x) => x.id === id);
    if (!g) throw new HttpError(404, 'Guide not found');
    const was = g.enabled;
    if ('enabled' in patch) g.enabled = !!patch.enabled;
    if ('name' in patch) g.name = String(patch.name || '').trim() || g.name;
    this.store.save();
    this.onGuides('changed');
    // Turned back on: its listings were dropped when it was turned off (the guide store deletes them), and its last
    // good fetch is recent, so the scheduler left it empty until the next refresh — up to 12 hours. Fetched now.
    if (g.enabled && !was) this.refreshGuide(g.id).catch(() => {});
    return g;
  }

  removeGuide(id) {
    const g = this.guides().find((x) => x.id === id);
    if (!g) throw new HttpError(404, 'Guide not found');
    if (g.auto) { g.enabled = false; } else this.store.data.guides = this.guides().filter((x) => x.id !== id);
    this.store.save();
    this.onGuides('removed', id);
  }

  /**
   * Downloads and parses one XMLTV guide; returns the parsed data for the Epg store. Asked again while it runs: the
   * running one (a big guide downloaded and read twice at once took twice the memory for nothing).
   */
  refreshGuide(id) {
    const run = this.guidesRunning || (this.guidesRunning = new Map());
    if (run.has(id)) return run.get(id);
    const job = this._refreshGuide(id).finally(() => run.delete(id));
    run.set(id, job);
    return job;
  }

  async _refreshGuide(id) {
    const g = this.guides().find((x) => x.id === id);
    if (!g) throw new HttpError(404, 'Guide not found');
    const s = this.getSettings();
    g.status = g.status || {};
    g.status.triedAt = Date.now();
    g.status.running = Date.now();
    await this.store.written(); // (see above)
    try {
      const now = Date.now();
      const scheme = (/^([a-z0-9]+):/i.exec(g.url) || [])[1];
      let data;
      if (scheme && this.guideProviders[scheme]) data = await this.guideProviders[scheme](g);
      else {
        const res = await fetchAny(g.url, { headers: { 'User-Agent': this.ua, Accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(10 * 60e3) }).catch((e) => { throw new Error(`Couldn’t download it: ${netWhy(e)}`); });
        if (!res.ok) throw new Error(`The server answered HTTP ${res.status}`);
        // (0 days in the past is a real choice — Admin allows it — not "unset": `|| 7` turned it into a week.)
        const past = Number.isFinite(Number(s.epgPastDays)) && s.epgPastDays !== '' && s.epgPastDays !== null ? Math.max(0, Number(s.epgPastDays)) : 7;
        data = await parseXMLTV(Readable.fromWeb(res.body), { from: now - past * 86400e3, to: now + (Number(s.epgDays) || 7) * 86400e3 });
      }
      g.status = { ok: true, error: null, at: Date.now(), triedAt: g.status.triedAt, channels: Object.keys(data.channels).length, programmes: data.programmeCount };
      this.store.save();
      this.onGuides('data', g.id, { channels: data.channels, programmes: data.programmes });
      log(`Guide “${g.name}”: ${g.status.channels} channels, ${g.status.programmes} programmes`);
    } catch (e) {
      // (Failing again and again: tried less and less often — 30 min, 1 h, 2 h… up to the normal refresh time.)
      g.status = { ...g.status, ok: false, error: e.message, fails: ((g.status && g.status.fails) || 0) + 1 };
      delete g.status.running;
      this.store.save();
      log(`Guide “${g.name}” failed: ${e.message}`);
    }
    return g;
  }

  // ------------------------------------------------------------ schedule
  /**
   * The lists to refresh now, by id. When one is due, those due within a tenth of their own time (12 hours: a little
   * over an hour) go with it: each refresh ends in a build of the catalogue and a new version on every device, and
   * seven lists each at their own time of day made fourteen of them. Once together, they stay together.
   */
  listsDue(now = Date.now()) {
    const due = [], soon = [];
    for (const l of this.all()) {
      if (!l.enabled || !l.refreshHours) continue;
      if (l.status && l.status.holdUntil > now) continue;
      const ok = l.status && l.status.ok, every = l.refreshHours * 3600e3;
      const last = (l.status && (ok ? l.status.at : l.status.triedAt)) || 0;
      const age = now - last;
      // (3.0.10: failing for six hours on end, or never whole: every two hours. Each try asks
      // the provider for all of its lists again, a hundred megabytes 48 times a day.)
      if (age > (l.status && !ok ? Math.min(every, (l.status.fails > 12 ? 120 : 30) * 60e3) : every)) due.push(l.id);
      else if (ok && age > every * 0.9) soon.push(l.id);
    }
    return due.length ? this.all().map((l) => l.id).filter((id) => due.includes(id) || soon.includes(id)) : [];
  }
  startScheduler() {
    // (One round at a time: a slow round, e.g. a big guide, could still be going when the next one starts.)
    const tick = async () => {
      if (this._ticking) return;
      this._ticking = true;
      try { await round(); } finally { this._ticking = false; }
    };
    const round = async () => {
      const now = Date.now();
      const due = this.listsDue(now);
      if (due.length) {
        for (const id of due) if (this.all().some((l) => l.id === id && l.enabled)) await this.refresh(id, { round: true }).catch(() => {});
        this.onRound();
      }
      const gh = (Number(this.getSettings().epgRefreshHours) || 12) * 3600e3;
      for (const g of this.guides()) {
        if (!g.enabled) continue;
        const st = g.status || {};
        if (st.holdUntil > now || (this.guidesRunning && this.guidesRunning.has(g.id))) continue;
        const last = (st.ok ? st.at : st.triedAt) || 0;
        const retry = Math.min(gh, 30 * 60e3 * Math.pow(2, Math.min(6, Math.max(0, (st.fails || 1) - 1))));
        if (now - last > (st.ok ? gh : retry)) await this.refreshGuide(g.id).catch(() => {});
      }
    };
    // (Not straight after starting: let the server settle and people get back to watching first.)
    setTimeout(tick, 2 * 60e3);
    setInterval(tick, 5 * 60e3).unref();
  }
}

module.exports = { sampleUrls, Lists, download, xtNorm, xtAssemble, xtParse };
