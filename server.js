#!/usr/bin/env node
'use strict';
// (3.0.9: whoever read this program's output has gone — the log it was piped to, the terminal, Docker's log keeper. A
// line that can't be written is dropped. Before, that was an "unexpected error", which was logged — another line that
// can't be written — and so on without end: the server kept a processor busy with it, answering slowly and never
// finishing the nightly backup; and the front, which has no such net, stopped, and the site with it.)
for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
// Enough memory, and something on screen while restarting. Node stops a program at about 4 GB unless told otherwise;
// a few hundred thousand catalogue entries plus large TV guides, while a provider's list is being refreshed, can need
// more. So a small "front" process (lib/front.js) holds the web port and runs this server as a child process with a
// higher limit (60% of the machine's memory, between 4 and 12 GB; MAX_MEMORY_MB sets it). While the server starts or
// restarts, the front shows visitors "Back in a moment"; when it stops by itself (an update), the front starts it
// again. NO_RESPAWN=1 (or NO_FRONT=1) turns this off and runs the server directly.
// (A one-off command — --set-password — runs on its own, not as a server the front would start again and again.)
/**
 * An update's files, all written beside the old ones (x.new) and named in .update, put in their place. (3.0.10: also when
 * the server starts: cut off between two of them — the power, a container stopped — the app was half old and half new, and
 * mightn't start again. Here, in the one file that needs none of the others.)
 */
function placeUpdate() {
  const fs = require('fs'), at = (f) => require('path').join(__dirname, f);
  let files;
  try { files = JSON.parse(fs.readFileSync(at('.update'), 'utf8')); } catch { return false; }
  for (const f of files) {
    // (Moved already before it was cut off; or a folder that refuses to rename for the moment, as a shared Windows one does.)
    if (!fs.existsSync(at(f) + '.new')) continue;
    try { fs.renameSync(at(f) + '.new', at(f)); } catch { fs.copyFileSync(at(f) + '.new', at(f)); fs.unlinkSync(at(f) + '.new'); }
  }
  fs.unlinkSync(at('.update'));
  return true;
}
const asFront = !process.env.IPTV_CHILD && !process.env.NO_RESPAWN && !process.env.NO_FRONT && !process.argv.includes('--set-password');
{
  let done = false;
  try { done = placeUpdate(); } catch (e) { console.error(`An update that was cut off can’t be finished: ${e.message}`); }
  if (done) console.log('An update that was cut off half-way has been finished.');
  // (This very process is the old server.js: it mustn't go on with the new lib files. The front starts a new one.)
  if (done && !asFront) { console.log('Start the server again.'); process.exit(1); }
}
// (3.0.10: an older Node goes wrong in ways that say nothing about it.)
if (parseInt(process.versions.node, 10) < 20 && !process.env.IPTV_CHILD) console.error(`\n  !! This needs Node.js 20 or newer, and this is ${process.versions.node}: parts of it won’t work, if it starts at all. Get a newer one from https://nodejs.org\n`);
if (asFront) {
  const v8 = require('v8');
  // (3.0.10: of what a container may use, when it has been given a limit: 60% of the whole computer's was more than that,
  // so the server never tidied its memory in time and was killed at the limit, in the middle of an evening.)
  const os = require('os'), most = (process.constrainedMemory && process.constrainedMemory()) || Infinity;
  // (And of a small one that share too: never less than 4 GB, a container given 4 had all of it for this alone, or more than it has.)
  const share = Math.floor(Math.min(os.totalmem(), most) / 1048576 * 0.6);
  const want = Number(process.env.MAX_MEMORY_MB) || Math.min(12288, most < os.totalmem() ? share : Math.max(4096, share));
  const have = v8.getHeapStatistics().heap_size_limit / 1048576;
  const fcfg = require('./lib/config');
  const tlsF = require('./lib/front').readTls(fcfg);
  require('./lib/front').startFront({
    script: __filename, args: process.argv.slice(2), execArgv: [...process.execArgv, ...(have < want * 0.9 || (most < os.totalmem() && have > want * 1.1) ? [`--max-old-space-size=${want}`] : [])],
    port: fcfg.port, host: fcfg.host, tls: tlsF, dataDir: fcfg.dataDir,
  });
  return; // (the rest of this file runs in the child)
}
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Readable } = require('stream');

require('./lib/quickload'); // (first: how the others are read)
const cfg = require('./lib/config');
const { JsonFile } = require('./lib/store');
const { Epg, titleFinder } = require('./lib/epg');
const { dist: typos } = require('./lib/follow');
const { Overrides } = require('./lib/overrides');
const { Media } = require('./lib/media');
const { TextSubs } = require('./lib/textsubs');
const { Proxy } = require('./lib/proxy');
const { Reach, kindOfUrl, xtreamHls } = require('./lib/reach');
const { zipFolder, unzip } = require('./lib/zip');
const { putRestored, RESTORING, RESTORED } = require('./lib/restore');
const { Stats } = require('./lib/stats');
const { Concurrency } = require('./lib/concurrency');
const { fetchAny, setProxyResolver, testProxy, proxyFor } = require('./lib/net');
const { Lists } = require('./lib/lists');
const { Catalog, genresOf, norm: catalogNorm } = require('./lib/catalog');
const catsnap = require('./lib/catsnap');
const Titles = require('./lib/titles');
const Smart = require('./lib/smartcats');
const { cssFallbacks } = require('./lib/cssfallbacks');
const { I18n } = require('./lib/i18n');
const { Accounts } = require('./lib/accounts');
const { UserData } = require('./lib/userdata');
const { Hub, Social } = require('./lib/social');
const { Bans, norm: ipNorm } = require('./lib/bans');
const { BadCopies, copyId } = require('./lib/badcopies');
const { Tmdb, ownYear: tmdbOwnYear, yearConflict: tmdbYearConflict } = require('./lib/tmdb');
const { TmdbFixes, run: runTmdbFix } = require('./lib/tmdbfix');
const { MdbList } = require('./lib/mdblist');
const CopyFit = require('./lib/copyfit');
const { CopySplits, run: runCopySplits } = require('./lib/copysplit');
const { castVerdict, dirVerdict } = require('./lib/tmdbcheck');
const { Recs } = require('./lib/recs');
const { Markers } = require('./lib/markers');
const { ConnTest } = require('./lib/conntest');
const { listUsage: usageOf, mineOnly: onlyBy } = require('./lib/usage');
const { Held } = require('./lib/held');
const P = require('./lib/parse');
const { xmlEsc, fmtTime, moreTags } = require('./lib/xmltv');
const { readText, HttpError, sendJSON, sendText, readBody, readJSON, isUrl, clampInt, log, isGuestId, wireStatus, dropComments } = require('./lib/util');
const { ErrorReports, scrub } = require('./lib/errors');
const { makeRelay, testRelay, testRelayProxy, newSecret, relayDownloads, updateRelay, bundledRelay, playId, acctId, relayCfg, relayWire, pushRelaySettings, clearRelay } = require('./lib/streamrelay');
const frontLink = require('./lib/front'); // (telling the front when this server is about to stop)

let L = { names: {}, list: () => [] };
try { L = require('./lib/langs'); } catch {}

// ---------------------------------------------------------------- storage & settings
const D = cfg.dataDir;
// (3.0.10: a data folder it can't write to, or a full disk, met anywhere while starting: said in words, on the page as
// well — lib/front.js startProblem. Once it has started, errors are handled below: the server keeps running.)
const cantStart = (e) => {
  const why = frontLink.startProblem(e, { dataDir: D });
  console.error(why ? `\n${why.log}\n` : e);
  frontLink.tellFrontProblem(why && why.page, () => process.exit(1));
};
process.on('uncaughtException', cantStart);
// (A restore the server was stopped in the middle of: the rest of it, before anything is read.)
if (putRestored(D)) log('The restore that was under way when the server stopped is finished.');
// Problems on viewers' devices and server errors, kept for fixing (Admin → Error reports; lib/errors.js).
const reports = new ErrorReports({ dataDir: D, log, version: cfg.version, root: cfg.root });
fs.mkdirSync(D, { recursive: true });
const preset = cfg.presets || {};
const DEFAULT_SETTINGS = {
  brand: { name: (preset.brand && preset.brand.name) || 'Superstation', logo: (preset.brand && preset.brand.logo) || '', accent: (preset.brand && preset.brand.accent) || '' },
  userAgent: 'VLC/3.0.21 LibVLC/3.0.21',
  routing: 'direct-first', // 'direct-first' | 'server' | 'direct-only'
  defaultLangs: Array.isArray(preset.defaultLangs) ? preset.defaultLangs : [],
  showUnknownLang: true,
  hiddenGroups: [], hiddenKeys: [],
  epgDays: 7, epgPastDays: 7, epgRefreshHours: 12,
  transcodePreset: 'veryfast', transcodeCrf: 22, transcodeMaxHeight: 1080, maxTranscodes: 3, maxSessions: 10, remuxReadrate: 0, hwaccel: '',
  tmdbKey: '', introDetection: true,
  mdblistKey: '', mdblistLibrary: true, // (ratings from IMDb, Rotten Tomatoes… and lists: lib/mdblist.js)
  adminOnlyProfiles: false, allowDownloads: true, allowParties: true,
  off: {}, // whole areas switched off for everyone: see AREAS

  noAdult: false, // (no adult (18+) content for anyone: left out of the catalogue — lib/catalog.js isAdult)
  guestProfile: false, guestKids: false, guestMaxCert: '', guestAdult: false, // (a Guest on "Who's watching?": lib/accounts.js startGuest)
  exportKey: crypto.randomBytes(12).toString('hex'),
  allowedHosts: [],
  // Outgoing proxies (Admin → Network): [{ id, name, url, video }]; `proxy` is the default for everything.
  proxies: [], proxy: '',
  // The stream relay on an internet machine (relay/relay.js) for viewers' direct streams: { url, secret, all }.
  relay: { url: '', secret: '', all: true },
  // A plain-http address of this server (e.g. http://192.168.1.20:8080) that https pages switch to so streams from
  // http-only providers can play straight from the provider instead of through the server.
  directAddress: '', directSwitch: 'ask', // 'ask' | 'auto' | 'off'
  // Category clean-up: tidy names, plus the admin's rules [{ match, to, hide, types }].
  tidyGroups: true, groupRules: [],
  backupDays: 7, // nightly backups kept
  exportNoLocked: false, // the exported playlist and guide without what's behind the parental PIN (exportable)
  // The server's time zone (for the guide's days, recordings and screen time) when TZ isn't set in the environment:
  // the setup page fills it in from the admin's browser; Admin → Security can change it.
  timeZone: '',
  setupDone: true, // the setup guide (web/js/setupguide.js) finished or put away (a new install: false from the setup page on)
};
const settingsStore = new JsonFile(path.join(D, 'settings.json'), DEFAULT_SETTINGS, { sure: true });
const settings = () => settingsStore.data;
// The export links' key is made up at random by DEFAULT_SETTINGS: until settings.json was first written, it was a new
// one at every start, and the links given to other apps (Kodi, TiviMate…) stopped working after each restart.
if (!settingsStore.readFailed && settingsStore.data.exportKey === DEFAULT_SETTINGS.exportKey) settingsStore.save();
// The starting site password, when one is given (SITE_PASSWORD, defaults.json). Without one a new install opens the
// setup page, where the admin chooses it ("changeme" is still what installs made before that were given).
const presetPassword = process.env.SITE_PASSWORD || preset.sitePassword || '';
const defaultPassword = presetPassword || 'changeme';
// node server.js --set-password 'new password' — handled here, before anything else starts: the rest (the
// converter's temp folder, timers…) is for a running server, and setting up the converter wiped the temp folder of a
// server already running (or, run as root in Docker, made it again owned by root, so the server couldn't write there).
// And only while the server is stopped: a running one keeps the accounts in memory and saves them back over the new
// password at its next save, so the change was silently lost. Something answering on the server's port means it runs.
const pwArg = process.argv.indexOf('--set-password');
if (pwArg > 0) {
  const sock = require('net').connect({ host: ['0.0.0.0', '::', ''].includes(cfg.host) ? '127.0.0.1' : cfg.host, port: cfg.port });
  sock.setTimeout(3000);
  sock.once('connect', () => {
    sock.destroy();
    console.error(`The server is running (something answers on port ${cfg.port}): a password set now would be overwritten by it.\n` +
      'Stop it first, then run this again — in Docker: docker compose stop, then docker compose run --rm iptv node server.js --set-password \'…\', then docker compose start.\n' +
      '(Or change the password while signed in as the admin: Admin → Security.)');
    process.exit(1);
  });
  const change = () => {
    sock.destroy();
    try { const accounts = new Accounts(D, { defaultPassword, setupIfNew: !presetPassword }); accounts.setSitePassword(process.argv[pwArg + 1]); JsonFile.flushAll(); accounts.store.flush(true); console.log('Site password changed. Every device has been signed out.'); process.exit(0); } catch (e) { console.error(e.message); process.exit(1); }
  };
  sock.once('error', change); // (refused: nothing listens there)
  sock.once('timeout', change);
  return; // (the rest of this file is the server)
}
// The time zone: TZ in the environment (docker-compose, the system's) wins; otherwise the one in the settings.
const TZ_FROM_ENV = process.env.TZ || '';
/** An admin's player layout, kept to its shape: { layout: { zone: [control, …] } }, names only, each control once per layout. */
function cleanPlayerLayout(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const out = {};
  for (const k of Object.keys(o).slice(0, 24)) {
    const z = o[k];
    if (!/^[a-z][a-z-]{1,30}$/.test(k) || !z || typeof z !== 'object' || Array.isArray(z)) continue;
    const seen = new Set(), zz = {};
    for (const zn of Object.keys(z).slice(0, 16)) {
      if (!/^[a-z][a-z-]{1,20}$/.test(zn) || !Array.isArray(z[zn])) continue;
      zz[zn] = z[zn].filter((c) => typeof c === 'string' && /^[a-z]{2,20}$/.test(c) && !seen.has(c) && seen.add(c)).slice(0, 40);
    }
    if (Object.keys(zz).length) out[k] = zz;
  }
  return Object.keys(out).length ? out : null;
}
const validTz = (tz) => { try { return !!tz && !!new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone; } catch { return false; } };
const applyTz = () => { if (TZ_FROM_ENV) return; const tz = settings().timeZone; if (validTz(tz)) process.env.TZ = tz; else delete process.env.TZ; };
applyTz();
const IN_DOCKER = fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv') || // (Docker; Podman)
  (() => { try { return /docker|containerd|kubepods/.test(fs.readFileSync('/proc/1/cgroup', 'utf8')); } catch { return false; } })();

const media = new Media(cfg, D, settings);
const proxy = new Proxy(settings);
const reach = new Reach(proxy);
const stats = new Stats(D);
proxy.onBytes = (split, n) => stats.bytes(split ? 'split' : 'relay', n);
/** Count what a response sends (for Admin → Statistics). */
function countBytes(res, kind) {
  let n = 0;
  const w = res.write, e = res.end;
  res.write = function (c, ...a) { if (c && typeof c !== 'function') n += c.length || 0; return w.call(this, c, ...a); };
  res.end = function (c, ...a) { if (c && typeof c !== 'function') n += c.length || 0; return e.call(this, c, ...a); };
  res.once('close', () => stats.bytes(kind, n));
}
const accounts = new Accounts(D, { defaultPassword, setupIfNew: !presetPassword });
const userdata = new UserData(path.join(D, 'users'));
const hub = new Hub();
// Addresses the admin has put off the server for a while (Admin → Overview → Remove): lib/bans.js.
const bans = new Bans(D);
// Copies that play something else (another title under this one's name), hidden by the admin: lib/badcopies.js.
const badCopies = new BadCopies(D);
// TMDB matches put right in the background, from what the provider says about each title: lib/tmdbfix.js.
const tmdbFixes = new TmdbFixes(D);
const social = new Social(D, { hub, accounts });
// The admin's channel edits, guide offsets and parental locks (Admin → Channels).
const overrides = new Overrides(D);
// (The saved guides are read in the background: a big set is gigabytes, and the server answers meanwhile.)
const epg = new Epg(path.join(D, 'epg'), { offsets: overrides.d.guideOffsets, background: true });
let catalog;
let rebuildTimer = null;
let parkTimer = null; // (see jobsAfterCatalog)
let catalogNow = false; // (the next catalogue is one every device should load straight away)
let rebuildAt = 0; // (when that is: 0, none planned)
let rebuildLists = false; // (the one planned is only because of the lists: not needed when they're in already — see rebuildCatalog)
const scheduleRebuild = (ms = 1500, onlyLists = false) => {
  clearTimeout(rebuildTimer);
  rebuildLists = onlyLists === true && (!rebuildAt || rebuildLists);
  rebuildAt = Date.now() + ms;
  rebuildTimer = setTimeout(() => { rebuildAt = 0; rebuildCatalog(false, rebuildLists); }, ms);
};
const lists = new Lists({
  dir: path.join(D, 'lists'), media, getSettings: settings,
  // (While the lists due are being refreshed one after another: once, when the last of them is done — onRound — or a
  // quarter of an hour after the first. Each list takes minutes to come in, so waiting 20 seconds for the next made a
  // build of half a minute for each, and every device loaded the catalogue that many times. One planned sooner stays.)
  onChange: (round) => { if (!round) scheduleRebuild(1500, true); else if (!rebuildAt) scheduleRebuild(15 * 60e3, true); },
  onRound: () => { if (rebuildAt > Date.now() + 1500) scheduleRebuild(1500, true); },
  onGuides: (what, id, data) => {
    if (what === 'data') epg.setSource(id, data, { soon: true });
    else if (what === 'removed') epg.removeSource(id);
    epg.setOrder(lists.guides().filter((g) => g.enabled).map((g) => g.id));
    for (const sid of epg.sources.keys()) if (!lists.guides().some((g) => g.id === sid && g.enabled)) epg.removeSource(sid);
  },
});
catalog = new Catalog({ lists, epg, getSettings: settings });
// (Copies that play something else, hidden by the admin: lib/badcopies.js.)
catalog.isBadCopy = (l, t, u) => badCopies.has(l, t, u);
// Copies that are another film of the same name, each a title of its own as that film (lib/copysplit.js).
const copySplits = new CopySplits(D);
catalog.copySplit = (l, t, u) => copySplits.of(copyId(l, t, u));
catalog.splitList = () => copySplits.all();
catalog.overrides = overrides;
const metaOf = (k) => tmdb.meta.data.m[k] || (catalog.keyWas && tmdb.meta.data.m[catalog.keyWas.get(k)]); // (a title's, by its key or the one it has just had: lib/catalog.js keyWas)
catalog.decorate = (it) => applyMeta(it, metaOf(it.k)); // (applyMeta and tmdb: further down, used once built)
// Smarter categories (lib/smartcats.js): each item's, worked out when the catalogue is built (and again when the
// admin changes them, or details come in). A channel's guide says what it shows: the next 12 hours' categories.
catalog.tagger = () => Smart.tagger(settings(), {
  meta: (k) => metaOf(k) || null,
  epgCats: (it) => { try { const out = []; for (const p of epg.range(it.epg, Date.now(), Date.now() + 12 * 3600e3)) for (const c of p.c || []) out.push(c); return out; } catch { return []; } },
});
// The TMDB entry each title was matched to (by its key in the last build): titles that are one entry are merged.
// (Only a sure match: picked by hand, or TMDB's title is clearly this title — a match found by searching a name is
// sometimes another film, and merging on it would hide one of them.)
// The provider's own TMDB number counts too when its year agrees with the title's own (a wrong number — "Fall" given
// "Fall 2: Deadpoint"'s — is years off, and is looked up by name instead: lib/tmdb.js).
catalog.tmdbOf = (k, it) => {
  try {
    const m = tmdb.map.data.m[k];
    if (!m || !m.id) return null;
    if (m.manual) return m;
    const d = tmdb.meta.data.m[k];
    if (!d || String(d.tmdb) !== String(m.id) || !it) return null;
    const own = it._ys && it._ys.includes(d.y) ? d.y : tmdbOwnYear(it); // (_ys: its copies give several years, TMDB's among them)
    if (d.title && Titles.sameTitle(it.n, own, d.title, d.y)) return m;
    // (byYear: sure only by the provider's number and the year — not enough to keep two titles apart: lib/catalog.js.)
    return m.list && own && d.y && Math.abs(own - d.y) <= 1 ? { ...m, byYear: 1 } : null;
  } catch { return null; }
};
// Any match, sure or not (with TMDB's details for it to measure against) — for copyVouch.
catalog.tmdbAny = (k) => { try { const m = tmdb.map.data.m[k], d = tmdb.meta.data.m[k]; return m && m.id && d && String(d.tmdb) === String(m.id) ? m : null; } catch { return null; } };
// The language TMDB says a title is in, when its list only hinted at one (applyLang below puts it on), or null.
catalog.tmdbLang = (it) => { try { return settings().tmdbLangs === false ? null : Tmdb.langFor(it, tmdb.meta.data.m[it.k], L.names || {}); } catch { return null; } };
// A film whose match isn't sure by its name ("Black Box (Flight 298)", "Harry Potter et l'Ordre du Phénix"): that TMDB
// entry all the same when one of its copies' provider says so — its own number for the copy is this one — and the file
// runs as long as the film (not TMDB's running time copied over). Only what's known: the copy-length check's answers
// already on disk, nothing asked for (lib/catalog.js _sameTmdbSteps puts it in with the title that surely is that film).
catalog.copyVouch = (it, id) => {
  try {
    const d = tmdb.meta.data.m[it.k];
    if (!d || String(d.tmdb) !== String(id) || !(d.d > 0)) return false;
    for (let alt = -1; alt < Math.min((it.alts || []).length, 8); alt++) {
      const f = copyFacts(it, alt, d);
      if (String(f.tmdb) === String(id) && f.cls === 'match' && !(f.y && d.y && Math.abs(f.y - d.y) > 1)) return true;
    }
  } catch {}
  return false;
};
// Copies in other languages (a French "L'Étrange Noël de monsieur Jack" beside "The Nightmare Before Christmas"): shown
// once to each profile, in its own language, when they're surely one TMDB entry (lib/catalog.js payload).
catalog.foldId = (it) => { const m = catalog.tmdbOf(it.k, it); return m && m.id ? it.t + ':' + m.id : ''; };
// The languages anyone in the household can see (each profile's own, or the server default): titles in others are
// left out of the catalogue. null = someone sees every language, keep all.
catalog.keepLangs = () => {
  const S = settings();
  const langs = new Set();
  let unknown = false;
  for (const p of accounts.profiles) {
    const l = Array.isArray(p.langs) ? p.langs : (S.defaultLangs || []);
    if (!l.length) return null;
    for (const x of l) langs.add(x);
    if (typeof p.unknownLang === 'boolean' ? p.unknownLang : S.showUnknownLang !== false) unknown = true;
  }
  return langs.size ? { langs, unknown } : null;
};
// (A refreshed list's items for the catalogue are made beside the server, as it's read: lib/lists.js packSteps.)
lists.itemOpts = () => catalog.itemOpts();
// A refreshed list with nothing new that anyone here can see: no build, only the jobs that follow one.
lists.onSame = () => { if (!rebuilding && !catalogReady) jobsAfterCatalog(); };
// Someone's languages changed (Settings → Languages, Admin → Languages, a new profile): rebuild once the household's
// combined choice differs from the one the catalogue was built with.
const keepSig = (k = catalog.keepLangs()) => (k ? JSON.stringify([[...k.langs].sort(), k.unknown]) : 'all');
let builtKeep = null;
setInterval(() => { if (builtKeep !== null && keepSig() !== builtKeep && !rebuilding) { log('Languages changed: rebuilding the catalogue'); builtKeep = keepSig(); scheduleRebuild(3000); } }, 15e3).unref(); // (builtKeep: set after each build)

// ---- outgoing proxies: a list's own choice, else the default (Admin → Network)
function proxyById(id) { return (settings().proxies || []).find((x) => x.id === id) || null; }
/** The proxy for a list ('' = none). */
function listProxy(listId) {
  const l = listId && lists.all().find((x) => x.id === listId);
  const choice = l ? l.proxy || '' : '';
  if (choice === 'none') return null;
  return proxyById(choice) || proxyById(settings().proxy) || null;
}
setProxyResolver((url) => {
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/i.test(url)) return '';
  const owner = lists.ownerOf(url);
  const p = owner ? listProxy(owner) : proxyById(settings().proxy);
  return p ? p.url : '';
});
/** Viewers' direct streams through the stream relay (lib/streamrelay.js): which lists, and their signed addresses. */
// The relay reaches providers straight, through each list's own proxy (the same one this server uses), or through
// one chosen proxy (Admin → Network & proxies → Stream relay).
const relayProxyMode = () => (settings().relay || {}).proxy || '';
const relayProxyOf = (url) => {
  const m = relayProxyMode();
  if (!m) return '';
  if (m === 'list') return proxyFor(url);
  const px = proxyById(m);
  return px ? px.url : '';
};
const relayOf = makeRelay({ getSettings: settings, listOf: (id) => lists.all().find((x) => x.id === id), proxyOf: relayProxyOf });
/** Does video from this list have to go through the server (its proxy is set to carry video)? */
const videoViaProxy = (listId) => { const p = listProxy(listId); return !!(p && p.video); };
const tmdbT0 = Date.now();
const tmdb = new Tmdb({
  dataDir: D, getKey: () => settings().tmdbKey, base: cfg.tmdbBase, getLang: () => settings().tmdbLang || '',
  // (Smarter categories: streaming services in the household's country, keywords, studios — Admin → Categories.)
  getRegion: () => Smart.config(settings()).region, wantExtras: () => { const c = Smart.config(settings()); return c.on && c.extras; },
});
// Ratings from more places (IMDb, Rotten Tomatoes, Metacritic, Letterboxd…) and MDBList lists, with a free key.
const mdblist = new MdbList({ dataDir: D, getKey: () => settings().mdblistKey || '', log });
// The saved TMDB details, read behind (3.0.9): 64 files one after another before the server answered anything was most of
// a start — 5 to 18 seconds on a Windows folder shared into Docker. The saved catalogue has the posters, plots and names
// on its titles already, so it's shown meanwhile; what goes through all the details waits for this. One title's, asked
// for sooner, are read there and then (lib/store.js).
// (After the saved catalogue's file, which is what everyone waits for: they share a slow disk.)
const SNAP_FILE = path.join(D, 'catalog.snapshot');
let snapFile = catsnap.read(SNAP_FILE);
snapFile.catch(() => {}); // (told when it's used)
// (3.0.10: and made into objects once the saved catalogue is in place — catalogIn. The two took turns, a piece of the one,
// a tenth of a second, for each of the other's: the catalogue, which every page waits for, came seconds later for it.)
let catalogIn;
const afterSaved = new Promise((r) => { catalogIn = r; });
let detailsIn = snapFile.catch(() => {}).then(() => tmdb.meta.warm(8, afterSaved)).catch((e) => log('TMDB details:', e && e.message));
// (Each series' episode details are read when it's opened — lib/store.js lazy; the rest in the background a while
// after the start.)
{ const t = setTimeout(() => { if (tmdb.eps.warm) tmdb.eps.warm().catch(() => {}); }, 90e3); if (t.unref) t.unref(); }
const recs = new Recs({ dir: path.join(D, 'users'), catalog, userdata, accounts, tmdb });
// Guests (Admin → Profiles): nothing they watch, like or list is kept, and nothing of theirs reaches anyone else.
accounts.guestCfg = () => { const s = settings(); return { on: !!s.guestProfile, kids: !!s.guestKids, maxCert: s.guestMaxCert, adult: !!s.guestAdult }; };
accounts.onGuestEnd = (id) => { userdata.remove(id); recs.forget(id); };
setInterval(() => accounts.dropIdleGuests(), 3600e3).unref();

/**
 * A film's or series' language when the provider only hinted at it (its category said "EN", or nothing said anything:
 * lib/catalog.js marks those _lgw): TMDB's original language, so each profile's languages are kept to ("Hopeu" in
 * "|EN| FOREIGN MOVIES" is Korean). Not for cartoons and children's titles — those are usually dubbed — nor a copy
 * that's multi-language. Admin → Languages & content can turn it off. (_lg0: the language before, so this can run
 * again.)
 */
function applyLang(it, m) {
  if (it.t !== 'movie' && it.t !== 'show') return;
  if (it._lg0) { it.lg = it._lg0; it._lg0 = undefined; }
  if (settings().tmdbLangs === false) return;
  const lg = Tmdb.langFor(it, m, L.names || {});
  if (lg) { it._lg0 = it.lg || []; it.lg = lg; }
}
function applyMeta(it, m) {
  if (!m) return;
  applyLang(it, m);
  // Someone in the household picked this match by hand: its details win over the provider's.
  const force = !!m.manual;
  const ownYear = tmdbOwnYear(it); // (the provider's: TMDB's goes on below when there's none)
  if (m.pop) it.pop = m.pop;
  // TMDB's genres are the consistent ones (the provider's vary from category to category).
  if (m.gn && m.gn.length) it.gn = genresOf(m.gn);
  // (3.0.10: the same text already — a title from the saved catalogue: TMDB's own copy of it, so it's in memory once.)
  for (const k of ['plot', 'cast', 'dir', 'bd', 'c', 'tmdb']) if ((force || !it[k] || it[k] === m[k]) && m[k] && (!Array.isArray(m[k]) || m[k].length)) it[k] = m[k];
  // (_ym: the year is TMDB's, not the provider's — lib/tmdb.js ownYear. 1970: an empty date on the provider's side.)
  if (it._ys && m.y && it._ys.includes(m.y)) it.y = m.y; // (its copies don't agree on it, and one of them has TMDB's)
  if ((force || !ownYear) && m.y && m.y !== it.y) { if (!ownYear) it._ym = 1; it.y = m.y; }
  if ((force || !it.r) && m.r) it.r = m.r;
  if ((force || !it.d) && m.d) it.d = m.d;
  if (m.col) it.col = m.col.id; else if (force) delete it.col;
  // TMDB's title, the same for every copy ("Spider Man Into The Spiderverse" → "Spider-Man: Into the Spider-Verse") —
  // when the match is sure: picked by hand, or a name that's clearly the same title
  // (a match found by searching the name could be another film of a similar name: then the provider's name stays).
  if (m.title && it.n !== m.title && settings().tmdbTitles !== false && (force || Titles.sameTitle(it.n, ownYear, m.title, m.y))) it.n = m.title;
  if (!it.logo && m.poster) it.logo = m.poster;
  if (m.poster) it.poster = m.poster;
  // (IMDb's and Rotten Tomatoes' ratings, for sorting Movies and Series by them: lib/mdblist.js, with its key.)
  const mr = m.tmdb && settings().mdblistKey ? mdblist.compactOf(it.t, m.tmdb) : null;
  if (mr) { if (mr.i > 0) it.ri = mr.i; else delete it.ri; if (mr.t >= 0) it.rtm = mr.t; else delete it.rtm; } else { delete it.ri; delete it.rtm; }
}
/**
 * TMDB's details (m) taken off a title again, before its match is looked up once more: what applyMeta put there. (Its
 * genres and name stay till the new ones go on, or the next build: the provider's own were replaced by them.)
 */
function unMeta(it, m) {
  if (!m) return;
  for (const k of ['plot', 'cast', 'dir', 'bd', 'c', 'tmdb', 'r', 'd', 'pop', 'poster']) if (it[k] && it[k] === m[k]) delete it[k]; // (tmdb: the provider's own number is text, TMDB's isn't)
  if (it.logo && it.logo === m.poster) it.logo = '';
  if (it._ym) { delete it._ym; delete it.y; }
  if (m.col && it.col === m.col.id) delete it.col;
  if (it._lg0) { it.lg = it._lg0; it._lg0 = undefined; }
}
let rebuilding = null, rebuildAgain = false, catalogReady = null;
/**
 * Rebuild the catalogue: at start-up in one go, afterwards in slices so nobody's stream stalls while it runs.
 * onlyLists: asked for because a list came in. (3.0.10: not built when the last build has it already. One refreshed
 * while the catalogue was being built is mostly in that build, which reads the lists one after another; the whole was
 * built once more straight after all the same — after each start, with the lists due then coming in during a build.)
 */
function rebuildCatalog(now, onlyLists) {
  if (now === true) { const from = inputParts(); catalog.build(); builtSig = sigOf(from); return afterRebuild(); }
  if (rebuilding) { rebuildAgain = onlyLists && rebuildAgain !== 'all' ? 'lists' : 'all'; return rebuilding; }
  if (onlyLists && builtSig && builtSig === catalogInputs()) { if (!catalogReady) jobsAfterCatalog(); return Promise.resolve(); }
  // (What it's made from, as it is now: saved with the catalogue, so the next start can tell whether it's still right.)
  const from = inputParts();
  // (A failure is logged and the next change tries again: one bad build mustn't stop all later ones.)
  const done = detailsIn.then(() => catalog.buildAsync()).then(() => { builtSig = sigOf(tookLists(from)); return afterRebuild(); }).catch((e) => log('Catalogue rebuild failed:', e && e.stack || e));
  rebuilding = done;
  done.then(() => {
    rebuilding = null;
    if (rebuildAgain) { const why = rebuildAgain; rebuildAgain = false; rebuildCatalog(false, why === 'lists'); }
  });
  return done; // (resolves when this build is in place, not after any queued after it)
}
/** What people have saved by a title's key goes with it to its new one (map: old → new). → how many things moved. */
function moveSaved(map) {
  let moved = 0;
  for (const pr of accounts.profiles) { const n = userdata.migrateKeys(pr.id, map); if (n) { moved += n; recs.touch(pr.id, 5000); hub.toProfile(pr.id, 'data', { field: '*' }); } } // (its open devices: they have the old keys)
  for (const pr of accounts.profiles) moved += p10.viewing.migrateKeys(pr.id, map);
  // (3.0.9: and what else is kept by a title's key. Parental locks: lib/overrides.js apply().)
  return moved + social.migrateKeys(map) + (dvrHooks.dvrRenamed ? dvrHooks.dvrRenamed(map) : 0) + p4.mych.migrateKeys(map) + markers.migrateKeys(map) + (p9Hooks.renamed ? p9Hooks.renamed(map) : 0);
}
// (3.0.9: a provider's episodes too. Their keys come from their series' name and language as it was read — not known
// until then, so not part of a build — and once TMDB gave it another name or language, or someone corrected its match,
// every episode watched, and where you were in them, was forgotten. Kept for each series: what they were last named by.)
const epsNamed = new JsonFile(path.join(D, 'episode-names.json'), { m: {} }, { delay: 5000, background: true }); // series key → [name, language]
// (before: its name as 3.0.8 read it, when that was wrong — Catalog._item.)
catalog.onEpisodes = (show, now, eps, before) => {
  const m = epsNamed.data.m, also = epsNamed.data.also || {}, was = m[show.k] || before;
  // (also: what those of a series put together with this one were named by — see seriesMoved. 3.0.10)
  const others = Object.hasOwn(also, show.k) ? also[show.k] : [];
  if (!others.length && m[show.k] && was[0] === now[0] && was[1] === now[1] && (was[2] || 0) === (now[2] || 0)) return;
  m[show.k] = now;
  delete also[show.k];
  epsNamed.save();
  if (!was && !others.length) return;
  const map = new Map();
  for (const w of [was, ...others]) if (w) for (const [from, to] of Catalog.episodeKeysMoved(eps, w, now)) if (!map.has(from)) map.set(from, to);
  // (Which episodes are known, for the alerts of new ones: all of them looked new, and were announced.)
  const sn = showsSeen.data.m[show.k];
  if (sn && sn.eps) { sn.eps = sn.eps.map((k) => map.get(k) || k); showsSeen.save(); }
  const moved = moveSaved(map);
  if (moved) log(`Moved ${moved} saved things to the episodes of “${show.n}”, named differently now`);
};
/**
 * A title whose name is read another way now ("2017)" was "IT"): not found before, it's looked for on TMDB by the better
 * name (true: that doesn't move). Found, its match goes along; one that isn't clearly this title is asked for again (re),
 * and stays until the answer is in. (3.0.10: all of them were dropped, the right ones too: thousands of titles without
 * poster and plot after an update, for the day looking them up takes.)
 */
const reMatched = (from, to) => {
  const m = catalog.reread && catalog.reread.has(from) ? tmdb.map.data.m[from] : null;
  if (!m || m.manual) return false;
  if (m.id && !tmdb.clearly(catalog.get(to), m, tmdb.meta.data.m[from])) m.re = 1;
  return !m.id;
};
/**
 * TMDB's matches and details go to the new keys too, a few thousand names at a time. (3.0.10: a build's renames are a
 * name or two for nearly every title, 150,000 and more, and all of them at once held the server up after each build.)
 */
async function moveMatches(map, keep) {
  let part = new Map(), at = Date.now();
  const go = () => { const p = part; part = new Map(); if (p.size) tmdb.migrateKeys(p, keep); };
  for (const [from, to] of map) {
    if (!reMatched(from, to)) part.set(from, to);
    if (part.size < 2000) continue;
    go();
    if (Date.now() - at > 15) { await new Promise((r) => setImmediate(r)); at = Date.now(); }
  }
  go();
}
function afterRebuild() {
  builtKeep = keepSig(catalog._keep || null); // (what this build used)
  // Titles renamed by the tidy-up or merged: move history, lists, favourites… and TMDB matches to the new keys.
  if (catalog.renamed && catalog.renamed.size) {
    if (Catalog.seriesMoved(epsNamed.data, catalog.renamed, (k) => catalog.byKey.has(k))) epsNamed.save();
    const moved = moveSaved(catalog.renamed);
    moveMatches(catalog.renamed, catalog.mergedKeys).catch((e) => log('TMDB:', e.message)); // (3.0.10: not counted below: nobody saved those)
    if (moved) log(`Moved ${moved} saved things to renamed titles`);
  }
  // (TMDB's details went on each title while it was built: catalog.decorate.)
  catalog.cache.clear();
  // (After the admin took adult content out — or put it back — every device loads the new catalogue now, the ones
  // that otherwise wait until it suits them too: web/js/main.js.)
  const now = catalogNow && catalog.adultInfo().off === !!settings().noAdult;
  if (now) catalogNow = false;
  if (!catalog.sameAsBefore) hub.toAll('catalog', now ? { version: catalog.version, now: true } : { version: catalog.version });
  afterCatalog();
}
/** After a new catalogue (built, or the saved one at start-up): the jobs that go through it, a little later. */
function afterCatalog() {
  // (Titles one TMDB entry that this build left apart — years apart, say: no reason to build it again for them.)
  // (In slices: it goes through every title's name — lib/catalog.js pendingSameTmdbAsync.)
  const items = catalog.items;
  const looked = sameTmdbLooked = detailsIn.then(() => catalog.pendingSameTmdbAsync()).catch(() => []).then((l) => { if (looked === sameTmdbLooked && items === catalog.items) sameTmdbLeft = new Set(l); });
  jobsAfterCatalog();
}
function jobsAfterCatalog() {
  setTimeout(() => checkNewEpisodes().catch((e) => log('New episodes:', e.message)), 20e3);
  // (The original language of titles looked up before it was kept: from TMDB's answers on disk, once.)
  setTimeout(() => backfillLangs(), 25e3);
  // Ready before anyone searches for an actor (made in the background, in slices).
  setTimeout(() => peopleIndex().catch(() => {}), 30e3);
  // New titles: look them up on TMDB in the background (a minute later, so start-up stays quick).
  clearTimeout(rebuildCatalog.enrichTimer);
  rebuildCatalog.enrichTimer = setTimeout(() => autoEnrich(), 60e3);
  // TMDB's details of titles that aren't in the catalogue (any more), put away compressed: more than half of them, in a
  // house whose lists have changed a few times (3.0.10). After the jobs above, and not while it's built again.
  clearTimeout(parkTimer);
  parkTimer = setTimeout(function park() {
    if (rebuilding || catalogReady || enrichJob || langsFilling) { parkTimer = setTimeout(park, 60e3); parkTimer.unref(); return; }
    const c = catalog.byKey, merged = catalog.mergedKeys || new Set();
    detailsIn.then(() => tmdb.meta.park((k) => c.has(k) || merged.has(k))).then((n) => { if (n) log(`TMDB: details of ${n.toLocaleString('en-US')} titles that aren’t in the catalogue put away`); }).catch((e) => log('TMDB details:', e.message));
  }, 3 * 60e3);
  parkTimer.unref();
}
epg.onChange = () => { if (catalog && catalog.epgChanged()) hub.toAll('catalog', { version: catalog.version }); };

// ---- the finished catalogue, saved for a quick start next time (lib/catsnap.js)
// Putting a catalogue of millions of entries together takes minutes (reading every list, sorting out duplicates and
// languages). The result is saved a minute after it last changed; a restart puts it back in seconds, and builds it
// again — in the background, with the saved one in use meanwhile — only when something it's made from has changed.
// (SNAP_FILE: above, where it's read at the start.)
// (The code that decides what the catalogue holds: an update to it means building again.)
const CODE_SIG = crypto.createHash('sha1').update(['catalog.js', 'titles.js', 'lists.js', 'parse.js', 'langs.js', 'events.js', 'overrides.js', 'stalker.js', 'mediaserver.js', 'library.js', 'shared/m3u.js']
  .map((f) => { try { return readText(path.join(__dirname, 'lib', f)); } catch { return ''; } }).join('\u0000')).digest('hex');
let builtSig = ''; // what the catalogue in use was made from (catalogInputs at the start of its build)
/** Everything the catalogue is made from, as one fingerprint. */
const catalogInputs = () => sigOf(inputParts());
const sigOf = (x) => { const h = crypto.createHash('sha1').update(CODE_SIG).update(x.conf); for (const [, l] of x.lists) h.update(l.conf).update(l.has); return h.digest('hex'); };
/** What a build began with, and each list refreshed while it ran that it took all the same (lists.taken: which copy). */
function tookLists(from) {
  for (const [id, now] of inputParts().lists) {
    const was = from.lists.get(id), took = lists.taken.get(id);
    if (was && took && was.conf === now.conf && now.has === `|=${took}`) was.has = now.has;
  }
  return from;
}
/** The same in its parts: { conf (the settings), lists: Map(id → { conf (its settings), has (what's in it) }) }. */
function inputParts() {
  const S = settings(), out = new Map();
  const conf0 = JSON.stringify([S.tidyGroups, S.groupRules, S.hiddenGroups, S.hiddenKeys, S.defaultLangs, S.showUnknownLang, keepSig(), overrides.d, !!S.noAdult, badCopies.sig(), copySplits.sig()]);
  for (const l of lists.all().concat(lists.extras || [])) {
    const { status, account, connTest, ...conf } = l; // (how its last refresh or connection test went doesn't change what's in it)
    const part = { conf: JSON.stringify(conf), has: '' };
    out.set(l.id, part);
    if (l.type === 'folder' || (lists.extras || []).includes(l)) {
      // (The household's own folders and "My channels": their entries, which are in memory and small.)
      const p = lists.parsed.get(l.id);
      const h = crypto.createHash('sha1');
      for (const it of (p && p.items) || []) h.update(JSON.stringify(it)); // (all of it: a channel's logo or number, a film's plot, are changes too)
      part.has = h.digest('hex');
      continue;
    }
    // (What the catalogue takes from the saved copy, when its refresh worked that out: the same after a refresh that
    // changed nothing anyone here can see, so the next start needn't build it again either.)
    const st = l.status || {}, now = lists._stat(l);
    part.has = !now ? '|none' : st.sum && st.sumOf === now ? `|=${st.sum}` : `|${now}`;
  }
  return { conf: conf0, lists: out };
}
// (SNAPSHOT_QUIET_MS: how long it must stay the same before it's saved — shorter in tests.)
const SNAP_QUIET = Number(process.env.SNAPSHOT_QUIET_MS) || 60e3;
let snapVersion = '', snapSig = '', snapAt = 0, snapSaving = false, lastSeenVersion = '', versionSince = Date.now();
async function saveSnapshot() {
  if (snapSaving || JsonFile.frozen || !builtSig || !catalog.items.length) return;
  snapSaving = true;
  const v = catalog.version, sig = builtSig, t = Date.now();
  try {
    const bytes = await catsnap.save(SNAP_FILE, { v: 1, sig, at: Date.now(), ...catalog.snapshotHead(), lists: lists.snapshotMeta() }, catalog.items, catalog.snapshotHistory());
    if (JsonFile.frozen) { try { fs.unlinkSync(SNAP_FILE); } catch {} } // (a backup was restored meanwhile)
    else log(`Catalogue saved for a quick start (${(bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t) / 1000).toFixed(1)} s)`);
  } catch (e) { log('Couldn’t save the catalogue for a quick start:', e.message); }
  snapVersion = v; snapSig = sig; snapAt = Date.now(); // (also after a failure: tried again on the next change, not every few seconds)
  snapSaving = false;
}
setInterval(() => {
  if (catalog.version !== lastSeenVersion) { lastSeenVersion = catalog.version; versionSince = Date.now(); return; }
  // (Once it has stayed the same a minute: not in the middle of a burst of changes.)
  // (Or built again from changed lists with the same result: saved with what it's made from now.)
  // (Details filled in from TMDB change it every few minutes while that runs: then at most every 5 minutes.)
  if (rebuilding || catalogReady || Date.now() - versionSince < SNAP_QUIET) return;
  if (builtSig !== snapSig || (catalog.version !== snapVersion && Date.now() - snapAt > 5 * SNAP_QUIET)) saveSnapshot();
}, Math.min(15e3, SNAP_QUIET / 4)).unref();

// ---- new episodes of shows people follow (in My List, or watched in the last 4 months)
const showsSeen = new JsonFile(path.join(D, 'shows-seen.json'), { m: {} }); // show key → { ad, eps: [keys], at }
let followsOf = () => []; // series followed with the bell on their page (lib/routes-p10.js)
let checkingEps = false;
async function checkNewEpisodes() {
  if (checkingEps) return;
  checkingEps = true;
  try {
    const followers = new Map(); // show key → [profile ids]
    const since = Date.now() - 120 * 86400e3;
    for (const pr of accounts.profiles) {
      if (userdata.prefs(pr.id).newEpisodeAlerts === false) continue;
      const d = userdata.of(pr.id).data;
      // (3.0.9: only series this profile may see now. One it had watched before the admin set an age limit, blocked it or
      // locked it, or that it hid itself, went on being announced to it by name and picture.)
      const f = catalog.filterFor(pr), hid = new Set(d.hidden || []), locks = pr.kids && overrides.hasLocks;
      const add = (k) => { if (!k) return; const it = catalog.get(k); if (!it || it.t !== 'show' || hid.has(k) || !f.test(it) || (locks && overrides.isLocked(it))) return; const l = followers.get(k) || []; if (!l.includes(pr.id)) l.push(pr.id); followers.set(k, l); };
      for (const k of d.list) add(k);
      for (const k of followsOf(pr.id)) add(k);
      for (const h of d.history) if (h.at > since && h.sk) add(h.sk);
      for (const p of Object.values(d.progress)) if (p.at > since && p.sk) add(p.sk);
    }
    const seen = showsSeen.data.m;
    for (const [sk, pids] of followers) {
      const show = catalog.get(sk);
      if (!show) continue;
      const prev = seen[sk];
      let eps;
      if (show.xt && show.xt.kind === 'series') {
        // Xtream: the series list says when a series last changed; only then ask for its episodes (fresh).
        if (prev && prev.ad && show.ad && show.ad <= prev.ad) continue;
        try { eps = await catalog.episodes(sk, prev ? 0 : 12 * 3600e3); } catch { continue; }
        await new Promise((ok) => setTimeout(ok, 800));
      } else eps = (catalog.shows.get(sk) || []).map((k) => catalog.get(k)).filter(Boolean);
      const keys = eps.map((e) => e.k);
      if (!prev) { seen[sk] = { ad: show.ad || 0, eps: keys, at: Date.now() }; continue; }
      const known = new Set(prev.eps || []);
      const fresh = eps.filter((e) => !known.has(e.k));
      // (3.0.9: those known before stay known. An answer without them — one of the series' providers slow or down just
      // then — had them all announced as new the next time it was complete.)
      seen[sk] = { ad: show.ad || 0, eps: [...new Set((prev.eps || []).concat(keys))], at: Date.now() };
      if (!fresh.length || fresh.length > 40) continue; // a whole show re-listed isn't "new episodes"
      for (const pid of pids) {
        if (!userdata.addNewEpisodes(pid, sk, fresh.map((e) => e.k))) continue;
        hub.toProfile(pid, 'data', { field: 'newEps' });
        const e = fresh[fresh.length - 1];
        hub.toProfile(pid, 'notify', { kind: 'episode', title: fresh.length > 1 ? `${fresh.length} new episodes of ${show.n}` : `New episode of ${show.n}`, body: e.et || `Season ${e.s}, episode ${e.e}`, k: sk, i: show.logo || '' });
      }
    }
    for (const k of Object.keys(seen)) if (!followers.has(k) && Date.now() - (seen[k].at || 0) > 200 * 86400e3) delete seen[k];
    showsSeen.save();
  } finally { checkingEps = false; }
}

/** What ffmpeg should open for an item: a local file or the stream address with its headers. */
/**
 * Where this server reads a copy of a title from. raw: the provider's own address, never the stream relay's (to tell
 * which provider it is, or how a browser would reach it).
 */
function inputOf(it, alt = -1, overrideUrl = '', { raw = false } = {}) {
  // (Only the main copy is the media-folder file: a provider's copy chosen instead is that copy, not the file.)
  if (it.loc && !(alt >= 0 && it.alts && it.alts[alt])) {
    const li = lists.libraryItem(it.loc.list, it.loc.id);
    return li ? { input: li.path, headers: {}, local: li } : null;
  }
  const a = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt] : { u: it.u, h: it.h };
  const u = overrideUrl || a.u;
  // (A media-folder file kept as another copy of a provider's title — "local:<list>:<id>", see localItemKey: the file
  // itself, not that address handed to ffmpeg as if it were one.)
  const lm = typeof u === 'string' && /^local:([^:/]+):([^:/]+)$/.exec(u);
  if (lm) { const li = lists.libraryItem(lm[1], lm[2]); return li ? { input: li.path, headers: {}, local: li } : null; }
  // A Stalker portal's entry: this server's own address, which asks the portal for the stream just then.
  if (/^\/api\/proxy\/stalker\//.test(u)) return { input: loopback(u), headers: {} };
  // Playlist entries can name files on the server itself (file:// or a plain path).
  if (/^file:/i.test(u)) {
    let file = null;
    try { file = require('url').fileURLToPath(u); } catch {}
    if (!file || !LOCAL_MEDIA.test(file) || !fs.existsSync(file)) return null;
    return { input: file, headers: {}, local: { path: file } };
  }
  // A list that uses the stream relay: this server's own reading of its streams — conversions, downloads, recordings,
  // other apps, a look inside — goes through the relay too, so the provider only ever sees the relay (and its proxy).
  // The relay sends the headers the provider needs. (The same address each time for a while: what was found out
  // about a stream is kept by its address.)
  if (!raw && /^https?:\/\//i.test(u || '') && relayOf.uses(lists.ownerOf(u) || (alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].l : it.src))) {
    const h = { ...(settings().userAgent ? { 'User-Agent': settings().userAgent } : {}), ...(a.h || {}) };
    // Films and episodes (one file, not HLS): from the relay's own copy of the whole film — the same one devices play
    // from — so a film is fetched from the provider once, at full speed, the conversion starts on what's already
    // there and seeks within it straight away, and the provider connection is free again once it's all in.
    // (Unless the admin chose to have the relay just pass films or episodes on: Admin → Stream relay.)
    const whole = (it.t === 'movie' || it.t === 'episode') && relayOf.diskFor(it.t) && !overrideUrl && !/^(hls|dash)$/.test(kindOfUrl(u))
      ? { whole: true, k: it.k, alt, list: alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].l : it.src, len: it.d || 0 } : null;
    return { input: relayWrapped(u, h, whole), headers: {}, viaRelay: true, raw: u, whole: !!whole };
  }
  // Behind a proxy: ffmpeg reads it through the server's own relay, which goes through the proxy.
  if (isUrl(u) && listProxy(lists.ownerOf(u) || (alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].l : it.src))) {
    return { input: loopback(proxy.sign(u, { h: a.h || {} })), headers: {}, viaProxy: true };
  }
  return { input: u, headers: a.h || {} };
}
/** The stream relay's address for one provider address, for this server's own use (kept for a day; good for a week). */
const relayMemo = new Map();
function relayWrapped(u, h, whole) {
  // (The relay's secret and the proxy are part of what's remembered: after either changed, the old address answered 403 — or went the old way — for a day.)
  const rs = settings().relay || {};
  // (The proxy the relay goes through is its own choice — Admin → Stream relay, relayProxyOf — not the server's default
  // proxy: keyed by that one, a change there kept handing out addresses without the new proxy for a day.)
  let rpx = '';
  try { rpx = relayProxyOf(u) || ''; } catch {}
  const key = u + '\n' + JSON.stringify(h) + '\n' + (rs.url || '') + '\n' + crypto.createHash('sha1').update(String(rs.secret || rs.key || '') + '|' + String(settings().proxy || '') + '|' + rpx).digest('hex').slice(0, 12) + (whole ? '\nw' + whole.k + '|' + whole.alt : '');
  const m = relayMemo.get(key);
  if (m && Date.now() - m.at < 86400e3) return m.url;
  const url = relayOf.wrap(u, h, { ttl: 7 * 86400, ...(whole || {}) });
  // (Was cleared outright past 20,000: a playlist export bigger than that cleared it partway, so every export address
  // changed from one refresh to the next. Now big enough for a whole catalogue's export (~0.7 KB an entry), and only the
  // oldest half goes — a Map keeps insertion order, so those are the ones signed first.)
  if (relayMemo.size >= 120000) { let drop = relayMemo.size >> 1; for (const k of relayMemo.keys()) { if (drop-- <= 0) break; relayMemo.delete(k); } }
  relayMemo.set(key, { url, at: Date.now() });
  return url;
}
/** An address for the server's own relay that ffmpeg (on this machine) can open without signing in. */
function loopback(pathq) { return `${tls ? 'https' : 'http'}://127.0.0.1:${cfg.port}${castSign(pathq, 48)}`; }
/**
 * How many connections the provider account behind an item allows at once (0 = unknown / no limit).
 * Accounts that allow only one must never get a second connection from this server while someone watches —
 * the provider would refuse it or, worse, cut the viewer off.
 */
function connLimit(it, alt = -1) {
  const id = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].l : it.src;
  const l = id && lists.store.data.lists.find((x) => x.id === id);
  // What the admin's connection test measured for this kind beats what the provider claims.
  const m = measuredLimit(l, it.t);
  if (m !== null) return m;
  const n = parseInt(l && l.account && l.account.maxConnections, 10);
  return n > 0 ? n : 0;
}
/** The tested number of streams at once for a kind of item (0 = no limit found; null = not tested). */
function measuredLimit(l, t) {
  const r = l && l.connTest && l.connTest[t === 'movie' ? 'movie' : t === 'episode' || t === 'show' ? 'show' : 'live'];
  if (!r || !(r.max >= 1)) return null;
  return r.limited ? r.max + ((r.already != null ? r.already : l.connTest.already) || 0) : 0;
}
const oneConnection = (it, alt = -1) => connLimit(it, alt) === 1;
function listFormats(it, alt = -1) {
  const id = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].l : it.src;
  const l = id && lists.store.data.lists.find((x) => x.id === id);
  return (l && l.account && l.account.formats) || [];
}
const markers = new Markers({ dataDir: D, catalog, media, inputOf: (e, alt) => inputOf(e, alt), allowed: (e, alt = -1) => {
  // (It reads 2 episodes at once: only with that many of the provider's connections free now, whoever has the others —
  // on an account of 3 with two people watching, the third film's reading cut one of them off.)
  const n = connLimit(e, alt);
  if (n === 0) return true;
  if (n < 3) return false;
  try { return held.room(srcList(e, alt), n, 2) || null; } catch { return true; } // (null: not just now)
} });
markers.enabled = () => settings().introDetection !== false;
// (3.0.10: what it reads with is counted with the rest this server holds, and stops with it: lib/held.js.)
markers.onRead = (e, lid) => held.take({ list: lid, kind: 'intro', k: e.k, n: 2, stop: () => markers.giveWay() });

// ---------------------------------------------------------------- helpers
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.ts': 'video/mp2t', '.m3u8': 'application/vnd.apple.mpegurl',
};

const gzCache = new Map(); // (compressed scripts and styles, by file and time changed: serveFile)
const gzMaking = new Map(); // (the ones being compressed just now: same key → the promise of it)
function serveFile(req, res, file, { type, download, cache, headers: extra } = {}) {
  let st;
  try { st = fs.statSync(file); } catch { throw new HttpError(404, 'File not found'); }
  if (!st.isFile()) throw new HttpError(404, 'File not found');
  const headers = {
    'Content-Type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes', 'Cache-Control': cache || 'no-cache', 'Last-Modified': st.mtime.toUTCString(), ...(extra || {}),
  };
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(typeof download === 'string' ? download : path.basename(file))}`;
  // ("bytes=-" names no bytes at all: answered with the whole file — it made a range starting at NaN, and the read threw.)
  let range = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/);
  if (range && range[1] === '' && range[2] === '') range = null;
  // Not changed since the copy the browser has: nothing to send.
  if (!range && !download && req.headers['if-modified-since'] && Date.parse(req.headers['if-modified-since']) >= Math.floor(st.mtimeMs / 1000) * 1000) { res.writeHead(304, { 'Cache-Control': headers['Cache-Control'], 'Last-Modified': headers['Last-Modified'] }); return res.end(); }
  // Text (scripts, styles) compressed: a third of the size, which a slow device (a games console) feels at every start.
  if (!range && !download && /\.(js|mjs|css|json|svg|txt|html|vtt)$/i.test(file) && st.size > 1024 && st.size < 8e6 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const key = file + '|' + st.mtimeMs;
    const send = (gz) => { res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length, Vary: 'Accept-Encoding' }); res.end(req.method === 'HEAD' ? undefined : gz); };
    const gz = gzCache.get(key);
    if (gz) return send(gz);
    // (Read and compressed off the main thread: the player's libraries are up to 1.1 MB, and compressing them at
    // level 9 took the server 20–370 ms each on the first ask after a start, with every other request waiting.
    // Several devices asking at once share one compression.)
    let job = gzMaking.get(key);
    if (!job) {
      job = fs.promises.readFile(file).then((buf) => new Promise((ok, no) => zlib.gzip(buf, { level: 9 }, (e, z) => (e ? no(e) : ok(z)))));
      gzMaking.set(key, job);
      job.then((z) => { gzCache.set(key, z); while (gzCache.size > 64) gzCache.delete(gzCache.keys().next().value); }, () => {}).finally(() => gzMaking.delete(key));
    }
    // (If it can't be read or compressed now, it's sent as it is.)
    return job.then(send, () => { if (res.headersSent) { res.destroy(); return; } res.writeHead(200, { ...headers, 'Content-Length': st.size }); if (req.method === 'HEAD') { res.end(); return; } fs.createReadStream(file).on('error', () => res.destroy()).pipe(res); });
  }
  // ("bytes=-" names no bytes at all: read as no range — it used to reach the file reader as NaN, which threw after
  // the headers had gone, a server error for a request a player can make.)
  if (range && st.size && (range[1] !== '' || range[2] !== '')) {
    let start = range[1] === '' ? st.size - parseInt(range[2], 10) : parseInt(range[1], 10);
    let end = range[1] !== '' && range[2] !== '' ? parseInt(range[2], 10) : st.size - 1;
    start = Math.max(0, start); end = Math.min(end, st.size - 1);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

/**
 * Compressed off the main thread when it's big (the guide for 400 channels, the XMLTV export: megabytes, which held
 * every other request up for tens to hundreds of milliseconds); small ones straight away, where it costs nothing.
 */
const gzipBig = (raw, level, then) => {
  if (raw.length < 65536) return then(zlib.gzipSync(raw, { level }));
  zlib.gzip(raw, { level }, (e, gz) => then(e ? null : gz)); // (null: sent as it is)
};
function sendGz(req, res, raw, gz, type, etag, cache) {
  if (etag && req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, ...(cache ? { 'Cache-Control': cache } : {}) }); return res.end(); }
  const h = { 'Content-Type': type, 'Cache-Control': cache || 'no-cache', Vary: 'Accept-Encoding' };
  if (etag) h.ETag = etag;
  if (gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': gz.length }); return res.end(gz); }
  if (typeof raw === 'function') raw = raw(); // (unpacked only for the rare client that can't take gzip)
  res.writeHead(200, { ...h, 'Content-Length': raw.length });
  res.end(raw);
}
/**
 * A route's answer: compressed when it's big and the device takes that (the coming-up list was 206 KB, Admin's
 * statistics 324 KB — sent as they were to a phone at home). Never kept by the browser, as before.
 */
function sendOut(req, res, obj) {
  const raw = Buffer.from(JSON.stringify(obj));
  if (raw.length < 8192 || !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': raw.length, 'Cache-Control': 'no-store' });
    return res.end(req.method === 'HEAD' ? undefined : raw);
  }
  gzipBig(raw, 4, (gz) => {
    if (res.headersSent || res.destroyed) return; // (the device went away while it was being compressed)
    if (!gz) { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': raw.length, 'Cache-Control': 'no-store' }); return res.end(req.method === 'HEAD' ? undefined : raw); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': gz.length, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' });
    res.end(req.method === 'HEAD' ? undefined : gz);
  });
}
function sendJsonGz(req, res, obj) {
  const raw = Buffer.from(JSON.stringify(obj));
  if (raw.length < 2048) return sendJSON(res, 200, obj);
  // (Not compressed at all for the rare device that can't take it.)
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return sendGz(req, res, raw, null, 'application/json; charset=utf-8');
  gzipBig(raw, 5, (gz) => { if (!res.headersSent && !res.destroyed) sendGz(req, res, raw, gz, 'application/json; charset=utf-8'); });
}

const LOCAL_MEDIA = /\.(mp4|m4v|mkv|avi|mov|webm|wmv|flv|mpg|mpeg|ts|m2ts|mts|vob|3gp|ogv|divx|mp3|m4a|aac|flac|ogg|oga|opus|wav|wma|asf|rm|rmvb)$/i;
const NATIVE_EXT = /\.(mp4|m4v|webm|mp3|m4a|aac|flac|ogg|oga|opus|wav)$/i;
const secureReq = (req) => !!req.socket.encrypted || (cfg.trustProxy && /^https/i.test(req.headers['x-forwarded-proto'] || ''));
// Behind a proxy, the address it added is the last one in X-Forwarded-For; anything before it came from the visitor
// and could be made up (say, a local-network address to reach the tuner, or a new one per guess to dodge sign-in
// limits). So: reading from the end, the first address that isn't a proxy of ours — not a local one, and not
// Cloudflare's (in front of a local nginx/Caddy/Traefik it's a hop too) — or the first if they're all local (a
// visitor on the home network).
const CLOUDFLARE = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22']
  .map((c) => { const [a, n] = c.split('/'); return [a.split('.').reduce((x, o) => x * 256 + Number(o), 0), 2 ** (32 - Number(n))]; });
const CLOUDFLARE6 = /^(2400:cb00|2606:4700|2803:f800|2405:b500|2405:8100|2a06:98c[0-7]|2c0f:f248):/i;
function cloudflareIp(ip) {
  const v = String(ip || '').replace(/^::ffff:/, '');
  if (CLOUDFLARE6.test(v)) return true;
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const n = ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4];
  return CLOUDFLARE.some(([a, size]) => n >= a && n < a + size);
}
/**
 * Did this request come from outside the home network — through a tunnel, a proxy or a forwarded port? (For
 * "data saver when I'm away": web/js/player.js. Nothing is decided on it but that, so the headers are read whether or
 * not proxies are trusted: saying you're away only makes your own picture smaller.)
 */
function awayFrom(req) {
  const { privateIp } = require('./lib/outputs');
  const ips = [req.socket.remoteAddress || '', ...String(req.headers['cf-connecting-ip'] || '').split(','), ...String(req.headers['x-forwarded-for'] || '').split(',')].map((s) => s.trim()).filter(Boolean);
  return ips.some((ip) => !privateIp(ip) && !cloudflareIp(ip));
}
const clientIp = (req) => {
  const peer = req.socket.remoteAddress || '';
  if (!cfg.trustProxy) return peer;
  const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!hops.length) return peer;
  const { privateIp } = require('./lib/outputs');
  for (let i = hops.length - 1; i >= 0; i--) if (!privateIp(hops[i]) && !cloudflareIp(hops[i])) return hops[i];
  return hops[0];
};

/** A JSON body that must be an object (`null`, a number or a string become {} instead of a crash further on). */
async function readObj(req) {
  const b = await readJSON(req);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
}
const GUEST_DENY = /^\/api\/(?:admin\/|dvr\b|homelists\b|wishlist\b|follow\b|series-follow\b|messages|party\b|lists\b|me$|me\/avatar|profiles$|markers\/|item\/[^/]+\/(?:match|order)|screentime\/|pair\/approve|reminders|new-episodes|onboard)/;
const connSeen = new Map(); // connection id → when its page last asked the server anything (its own session's only)
function requireProfile(ctx) {
  if (!ctx.profile) throw new HttpError(403, 'Choose a profile first.');
  // (This page is alive — /api/devices goes by it. Only a signed-in page's own connection counts.)
  if (ctx.conn && ctx.sess) {
    if (!connSeen.has(ctx.conn)) { const c = hub.conn(ctx.conn); if (c && c.sess === ctx.sess.id) connSeen.set(ctx.conn, Date.now()); }
    else connSeen.set(ctx.conn, Date.now());
  }
  return ctx.profile;
}
/**
 * What a manager (a profile the admin gave that role: Admin → Profiles) may ask for besides what everyone can.
 * Everything else under /api/admin stays the admin's alone — settings, lists and their sign-in details, profiles,
 * PINs and parental locks, the site password, devices, backups and restores, updates, keys and webhooks.
 * [method or '*', path]. The routes themselves hold back the few things inside these that aren't a manager's
 * (locking channels; answering their own request for more time).
 */
const MANAGER_API = [
  ['GET', /^\/api\/admin$/], // (a cut-down view: no settings, no list addresses)
  ['*', /^\/api\/admin\/channels(?:\/|$)/], // rename, logo, number, category, guide, hide, order
  ['GET', /^\/api\/admin\/guide-(?:channels|peek)$/], // (choosing a channel's guide)
  ['POST', /^\/api\/admin\/(?:lists|guides)\/[^/]+\/refresh$/],
  ['GET', /^\/api\/admin\/health$/],
  ['*', /^\/api\/admin\/health\/(?:lists\/[^/]+\/check|prefer|forget)$/],
  ['GET', /^\/api\/admin\/errors(?:\/[^/]+)?$/],
  ['PUT', /^\/api\/admin\/errors\/[^/]+$/], // (mark fixed or reopen; deleting is the admin's)
  ['GET', /^\/api\/admin\/screentime(?:\/pending)?$/],
  ['POST', /^\/api\/admin\/screentime\/(?:requests\/[^/]+|[^/]+\/grant)$/],
];
const isManager = (p) => !!(p && p.manager === true && !p.kids && !p.guest && !p.admin);
const managerMay = (method, pathname) => MANAGER_API.some(([m, re]) => (m === '*' || m === method || (m === 'GET' && method === 'HEAD')) && re.test(pathname));
function requireAdmin(ctx) {
  const p = requireProfile(ctx);
  // (ctx.mgrOk: this request is one of MANAGER_API — set where requests are matched to routes.)
  if (!p.admin && !(ctx.mgrOk && isManager(p))) throw new HttpError(403, 'Only the admin can do that.');
  return p;
}
/**
 * The admin, with the admin's PIN given again (the X-Admin-Pin header): for what replaces the server's code or all of
 * its data — an update, a restore. A session left open on a device, or its cookie in the wrong hands, isn't enough
 * for those. (Wrong PINs count and lock like any other: lib/accounts.js.)
 */
function requireAdminPin(ctx, req) {
  const p = requireAdmin(ctx);
  const pin = String(req.headers['x-admin-pin'] || '').slice(0, 16);
  if (!pin) throw new HttpError(403, 'This needs the admin’s PIN again.');
  if (!accounts.checkPin(p.id, pin, ctx.sess)) throw new HttpError(403, 'That isn’t the admin’s PIN.');
  return p;
}
function item(ctx, k) {
  const p = requireProfile(ctx);
  // A recording (lib/routes-p12.js): "rec:<id>".
  if (k.startsWith('rec:') && dvrHooks.dvrItem) return dvrHooks.dvrItem(p, k);
  const it = catalog.visible(p, k);
  if (!it) throw new HttpError(404, 'That isn’t available.');
  // Behind the parental PIN (Admin → Channels): not until this device has entered it.
  if (overrides.hasLocks && overrides.isLocked(it, (x) => catalog.get(x)) && !overrides.allowed(ctx)) throw new HttpError(423, p.kids ? 'This is locked.' : 'This is locked. Enter the parental PIN to watch it.');
  return it;
}
/**
 * item(), for the player's own calls: an episode the server doesn't know right now is read again from its series
 * first. (Episodes are read from the provider when their series is opened — after a restart, a device still playing
 * one would otherwise get "That isn't available" for every way of playing it.) sk: its series, as the device has it.
 */
const epReads = new Map(); // series key → the read in progress (several calls at once read it once)
async function itemAsync(ctx, k, sk) {
  if (!catalog.get(k) && sk && typeof sk === 'string' && !k.startsWith('rec:')) {
    const show = catalog.get(sk);
    if (show && show.t === 'show' && catalog.visible(requireProfile(ctx), show.k)) {
      if (!epReads.has(show.k)) epReads.set(show.k, catalog.episodes(show.k).catch(() => null).finally(() => epReads.delete(show.k)));
      await epReads.get(show.k);
    }
  }
  return item(ctx, k);
}
// (Integrations add their own flags: subtitles — see lib/routes-p5.js.)
let p5Public = () => ({});
let p8Public = () => ({}); // (event channels: lib/routes-p8.js)
function publicSettings() {
  const s = settings();
  return {
    ...p5Public(), ...p8Public(),
    brand: s.brand, routing: s.routing, allowDownloads: s.allowDownloads !== false, allowParties: s.allowParties !== false,
    off: Object.fromEntries(AREAS.filter((a) => s.off && s.off[a] === true).map((a) => [a, true])),
    ffmpeg: media.available, tmdb: !!s.tmdbKey, mdblist: !!s.mdblistKey, mdblistLibrary: !!s.mdblistKey && s.mdblistLibrary !== false && mdblist.count() > 0, version: cfg.version, defaultLangs: s.defaultLangs, showUnknownLang: s.showUnknownLang !== false,
    langNames: L.names || {}, introDetection: s.introDetection !== false && !!markers.detector,
    directAddress: s.directAddress || '', directSwitch: s.directSwitch || 'ask',
    features: ['browserRoute', 'copyCodecs'],
    smartFailover: s.smartFailover !== false, // (see /api/play/race)
    phoneDock: s.phoneDock !== false, // (a phone held upright: the video on top, its page below — web/js/watch.js)
    tapToPause: !!s.tapToPause, // (a tap or click on the picture pauses — off: only the pause button does)
    playerLayout: s.playerLayout || null, // (the admin's arrangement of the player's controls — web/js/playerlayout.js)
    smart: Smart.publicView(s), // smarter categories (lib/smartcats.js)
    epgPlaceholders: overrides.placeholders, parentalPin: overrides.hasPin,
    // Lists whose direct streams go through the stream relay (so devices never go straight to those providers).
    relayLists: relayOf.conf() ? lists.all().filter((l) => relayOf.uses(l.id)).map((l) => l.id) : [],
  };
}

// ---------------------------------------------------------------- areas the admin can switch off
// (Admin → Playback → What's switched on. The pages and menus go in the browser — web/js/core.js V.AREAS — and the
// area's own requests are refused here, so an old tab or another app can't keep using it. Watch parties and
// downloads have their own older switches: allowParties, allowDownloads.)
const AREAS = ['messages', 'multiview', 'trailers', 'moods', 'viewing', 'wishlist', 'queue', 'follow', 'themes', 'rightnow', 'people', 'reviews', 'logos'];
// (Whole sentences, so that each can be put into another language: web/lang.)
const AREA_OFF = { messages: 'Messages are switched off on this server.', trailers: 'Trailers are switched off on this server.', viewing: 'Viewing statistics are switched off on this server.', wishlist: 'The wishlist is switched off on this server.', queue: 'The play queue is switched off on this server.', follow: 'Following teams is switched off on this server.' };
const AREA_API = [
  ['messages', /^\/api\/messages(?:-react)?(?:\/|$)/, false],
  ['trailers', /^\/api\/trailers$/, false],
  ['viewing', /^\/api\/(?:viewing(?:\/|$)|me\/week$)/, false],
  ['wishlist', /^\/api\/wishlist(?:\/|$)/, false],
  ['queue', /^\/api\/queue$/, true], // (changes only: what's queued is still read with the rest of a profile's things)
  ['follow', /^\/api\/follow(?:\/|$)/, false],
];
const areaOff = (a) => { const o = settings().off; return !!(o && o[a] === true); };
function areaGuard(method, pathname) {
  const o = settings().off;
  if (!o) return;
  for (const [a, re, writesOnly] of AREA_API) {
    if (o[a] === true && re.test(pathname) && !(writesOnly && (method === 'GET' || method === 'HEAD'))) throw new HttpError(403, AREA_OFF[a]);
  }
}

// ---------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler, level = 'profile') => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, level });
};

// ---- removing a viewer (Admin → Overview → watching now → Remove): their address is turned away for a while
/** When a ban ends, in words: "in 45 minutes", "at 9:30 PM", "on Sat, Nov 21 at 9:30 PM" — or never. */
function banUntil(b, lang = 'en') {
  if (!b.until) return '';
  const say = (s, v) => langs().t(lang, s, v), loc = lang === 'en' ? 'en-US' : lang;
  const ms = b.until - Date.now(), d = new Date(b.until);
  const time = d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' });
  if (ms < 90 * 60e3) { const m = Math.max(1, Math.round(ms / 60e3)); return m === 1 ? say('in 1 minute') : say('in {n} minutes', { n: m }); }
  if (d.toDateString() === new Date().toDateString()) return say('at {time}', { time });
  return say('on {day} at {time}', { time, day: d.toLocaleDateString(loc, { weekday: 'short', month: 'short', day: 'numeric', ...(ms > 300 * 86400e3 ? { year: 'numeric' } : {}) }) });
}
/** The answer to everything a banned address asks for: the API says so (and the app shows this page), a page says so. */
const escH = (x) => String(x || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function sendBanned(req, res, pathname, b) {
  // (3.0.10: in the visitor's language: a page of English was all that somebody taken off a French household's server saw.)
  const lang = langs().pick(req), say = (s, v) => langs().t(lang, s, v), when = banUntil(b), whenHere = banUntil(b, lang);
  const msg = `You’ve been removed from this server by the admin${when ? ` — you can come back ${when}` : ''}.`;
  res.setHeader('X-Banned', '1');
  res.setHeader('Cache-Control', 'no-store');
  const page = req.method === 'GET' && !/^\/(api|c|k|h|vendor)\//.test(pathname) && !/\.(js|css|json|webmanifest|png|svg|ico|jpe?g|webp|woff2?|vtt|m3u8?|ts|mp4)$/i.test(pathname);
  if (!page) return sendJSON(res, 403, { error: msg + (b.reason ? ` (${b.reason})` : ''), banned: true, until: b.until || 0, reason: b.reason || '' });
  const brand = escH(((settings().brand || {}).name) || say('This server'));
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escH(say('You’ve been removed'))}</title>` +
    `<style>html,body{margin:0;height:100%;background:#0b0d12;color:#e8eaf0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}main{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;box-sizing:border-box}h1{font-size:1.6rem;margin:.2rem 0 .6rem}p{max-width:32rem;margin:.3rem 0;color:#b9bdc9}.r{margin-top:1rem;padding:.7rem 1rem;border-radius:10px;background:#1a1d26;color:#e8eaf0}.b{font-size:.8rem;letter-spacing:.12em;text-transform:uppercase;color:#7d8394}</style></head>` +
    `<body><main><div class="b">${brand}</div><h1>${escH(say('You’ve been removed'))}</h1><p>${whenHere ? say('The admin has taken you off this server — you can come back {when}.', { when: `<b>${escH(whenHere)}</b>` }) : say('The admin has taken you off this server until they let you back in.')}</p>` +
    (b.reason ? `<p class="r">${escH(b.reason)}</p>` : '') + `</main></body></html>`;
  return sendText(res, 403, html, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store', 'X-Banned': '1' });
}
/**
 * Removes the device playing on a live connection: what it plays stops, it's banned by its address for `minutes`
 * (0: until lifted) — so every device at that address is turned away too — and, when asked, it's signed out as well.
 */
route('POST', '/api/admin/kick', async (req, res, p, q, ctx) => {
  const admin = requireAdmin(ctx);
  const b = await readObj(req);
  const c = hub.conn(String(b.conn || ''));
  if (!c) throw new HttpError(404, 'That device isn’t connected any more.');
  if (!c.ip) throw new HttpError(400, 'There’s no address to ban for this device.');
  if (ipNorm(c.ip) === ipNorm(clientIp(req))) throw new HttpError(400, 'That device is at the same address as you — banning it would shut you out too (and anyone else there).');
  const who = (accounts.profile(c.pid) || {}).name || '';
  const ban = bans.add({ ip: c.ip, minutes: b.minutes, reason: b.reason, who, device: c.deviceName, by: admin.name });
  const at = [...hub.conns].filter((o) => ipNorm(o.ip) === ban.ip);
  // Their page is told (it stops playing and shows why), then their live connections end.
  for (const o of at) hub.send(o, 'kicked', { until: ban.until, reason: ban.reason });
  setTimeout(() => { for (const o of at) hub.drop(o); }, 300).unref();
  // What the server was converting for that address stops now rather than when it goes idle.
  for (const s of [...media.sessions.values()]) if (s.ip && ipNorm(s.ip) === ban.ip) media.stopSession(s.id);
  if (b.signOut) accounts.endSession(c.sess);
  log(`Admin: ${who || 'a viewer'} on ${c.deviceName || 'a device'} removed ${ban.until ? 'until ' + new Date(ban.until).toLocaleString('en-US') : 'until let back in'}${ban.reason ? ` (${ban.reason})` : ''}${b.signOut ? ', and signed out' : ''}`);
  return { ok: true, ban, devices: at.length };
});
route('GET', '/api/admin/bans', (req, res, p, q, ctx) => { requireAdmin(ctx); return { bans: bans.list().map((b) => ({ ...b, when: banUntil(b) })) }; });
route('DELETE', '/api/admin/bans/:id', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  if (!bans.lift(p.id)) throw new HttpError(404, 'That ban has already ended.');
  return { ok: true };
});

// ---- copies that play something else (lib/badcopies.js): hidden for everyone by the admin
route('GET', '/api/admin/badcopies', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  return { copies: badCopies.list.slice().sort((a, b) => b.at - a.at) };
});
/** Hides one copy of a film or an episode: { k, sk (an episode's series), alt (-1 the first copy), why }. */
route('POST', '/api/admin/badcopies', async (req, res, p, q, ctx) => {
  const admin = requireAdmin(ctx);
  const b = await readObj(req);
  const it = await itemAsync(ctx, String(b.k || ''), b.sk ? String(b.sk) : undefined);
  if (it.t !== 'movie' && it.t !== 'episode') throw new HttpError(400, 'Only a film’s or an episode’s copy can be hidden.');
  const alt = Number.isInteger(b.alt) && b.alt >= 0 && it.alts && it.alts[b.alt] ? b.alt : -1;
  const lid = srcList(it, alt);
  const show = it.t === 'episode' && it.sk ? catalog.get(it.sk) : null;
  const name = it.t === 'episode' ? `${(show && show.n) || it.n}${Number.isInteger(it.s) ? ` S${it.s}:E${it.e}` : ''}` : `${it.n}${it.y ? ` (${it.y})` : ''}`;
  const l = lists.all().find((x) => x.id === lid);
  const id = badCopies.add({ list: lid, t: it.t, url: alt >= 0 ? it.alts[alt].u : it.u, k: it.k, sk: it.sk || '', n: name, listName: (l && l.name) || '', why: String(b.why || '').slice(0, 200), by: admin.name });
  const left = goodCopies(it).length;
  log(`Admin: a copy of “${name}” from ${(l && l.name) || 'a provider'} hidden for everyone — it plays something else${left ? ` (${left} other ${left === 1 ? 'copy' : 'copies'} left)` : ' (no other copy: the title goes)'}`);
  if (it.t === 'movie') scheduleRebuild(100);
  return { ok: true, id, left };
});
route('DELETE', '/api/admin/badcopies/:id', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const was = badCopies.remove(p.id);
  if (!was) throw new HttpError(404, 'That copy isn’t hidden.');
  if (was.t === 'movie') scheduleRebuild(100);
  return { ok: true };
});

// ---- sign in (site password)
route('POST', '/api/login', async (req, res) => {
  const { password } = await readObj(req);
  await accounts.loginAhead(password, clientIp(req));
  const token = accounts.login(password, clientIp(req), req.headers['user-agent']);
  res.setHeader('Set-Cookie', accounts.cookie(token, secureReq(req)));
  return { ok: true };
}, 'public');
// ---- setting up a new install (web/setup.html): the site password and the admin profile, chosen once
route('POST', '/api/setup', async (req, res) => {
  const ready = () => { if (!accounts.d.site.setup || accounts.profiles.length) throw new HttpError(409, 'This server has been set up already. Sign in with its password.'); };
  ready();
  // (From the home network only: a server reachable from the internet before it's set up can't be taken over.)
  if (awayFrom(req)) throw new HttpError(403, 'Set the server up from a device on the same home network as the server.');
  const b = await readObj(req);
  ready(); // (two devices at once: the first one wins)
  const pw = String(b.password || '');
  if (pw.length < 6) throw new HttpError(400, 'Choose a site password of at least 6 characters.');
  // The admin profile first (its name and PIN are checked there), then the password.
  const prof = accounts.create({ name: b.name, pin: b.pin, avatar: b.avatar }, null, settings());
  accounts.setSitePassword(pw);
  if (!TZ_FROM_ENV && validTz(b.tz)) { settings().timeZone = String(b.tz); applyTz(); }
  settings().setupDone = false; // (the setup guide comes next)
  settingsStore.save();
  const token = accounts.newSession(clientIp(req), req.headers['user-agent']);
  accounts.select(accounts.sessionOf(token), prof.id, String(b.pin || ''), true);
  res.setHeader('Set-Cookie', accounts.cookie(token, secureReq(req)));
  log(`Set up: the site password was chosen and the admin profile “${prof.name}” made`);
  return { ok: true };
}, 'public');
route('POST', '/api/logout', (req, res) => {
  accounts.logout(req);
  dropStaleConns(); // (this device's live connection too: it stops getting the profile's messages and commands)
  res.setHeader('Set-Cookie', accounts.clearCookie());
  return { ok: true };
}, 'site');

// ---- profiles
route('GET', '/api/boot', (req, res, p, q, ctx) => ({
  ...publicSettings(),
  profiles: accounts.profiles.map((x) => accounts.summary(x)),
  guest: accounts.guestSummary(), // (the Guest button, when the admin allows guests)
  // Open straight into this device's profile when nothing has to be asked (no PIN, or it's remembered here).
  current: (accounts.resumable(ctx.sess) || {}).id || null,
  last: ctx.sess.profileId || null,
  device: ctx.sess.name,
  firstRun: accounts.profiles.length === 0,
  app: (bundle && bundle.v) || '', // (with no profile open there's no live connection to say it: V.checkApp)
  defaultPassword: accounts.d.site.isDefault,
  languages: L.list ? L.list() : [],
  uiLangs: langs().list(), // (the languages the app itself can be shown in: Settings → This device)
}), 'site');
route('POST', '/api/profiles', async (req, res, p, q, ctx) => {
  const b = await readObj(req);
  const prof = accounts.create(b, ctx.sess, settings());
  if (accounts.profiles.length === 1) { accounts.select(ctx.sess, prof.id, String(b.pin || '')); }
  hub.toAll('profiles', {});
  return accounts.summary(prof);
}, 'site');
route('POST', '/api/profiles/:id/select', async (req, res, p, q, ctx) => {
  const { pin, remember } = await readObj(req);
  await accounts.pinAhead(p.id, pin, ctx.sess);
  const prof = accounts.select(ctx.sess, p.id, pin === undefined ? undefined : String(pin), remember !== false);
  p5.onSignIn(prof, ctx.sess);
  return { ok: true, profile: accounts.view(prof) };
}, 'site');
route('POST', '/api/profiles/leave', async (req, res, p, q, ctx) => {
  const b = await readObj(req).catch(() => ({}));
  if (ctx.otherTab) return { ok: true }; // (it's another profile that's open now, in another tab: that one stays)
  // (A guest leaving: what it watched is forgotten.)
  if (ctx.sess.profileId && isGuestId(ctx.sess.profileId)) accounts.endGuest(ctx.sess.profileId);
  if (b && b.lock) accounts.lock(ctx.sess); else { ctx.sess.profileId = null; accounts.store.save(); }
  return { ok: true };
}, 'site');

// ---- me
route('GET', '/api/me', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  sendJsonGz(req, res, { profile: accounts.view(prof), data: userdata.snapshot(prof.id), settings: publicSettings(), unread: social.unread(prof.id), catalogVersion: catalog.version, alerts: prof.admin ? accountAlerts() : [], away: awayFrom(req) });
});
route('PUT', '/api/me', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  const allowed = ['name', 'avatar', 'langs', 'unknownLang', 'interests', 'pin', 'currentPin'];
  const patch = Object.fromEntries(Object.entries(b).filter(([k]) => allowed.includes(k)));
  if (prof.kids && ('langs' in patch || 'unknownLang' in patch) && !prof.admin) { /* kids may still choose languages */ }
  accounts.update(prof.id, patch, { self: true, sess: ctx.sess });
  if ('pin' in patch) dropStaleConns(); // (other devices that knew the old PIN)
  if ('langs' in patch || 'unknownLang' in patch || 'interests' in patch) recs.touch(prof.id, 2000);
  hub.toAll('profiles', {});
  // (3.0.9: its other devices too: languages chosen on the phone left the TV with the old ones' films and channels
  // until it was started again.)
  if ('langs' in patch || 'unknownLang' in patch) hub.toProfile(prof.id, 'profile', {}, ctx.conn);
  else if ('name' in patch || 'avatar' in patch) hub.toProfile(prof.id, 'profile', { look: true }, ctx.conn);
  return accounts.view(prof);
});
// Profile photos: stored as data/avatars/<profile id>.jpg (sent already shrunk to a square JPEG by the app).
const AVATARS = path.join(D, 'avatars');
route('PUT', '/api/me/avatar', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const { image } = await readObj(req); // (a body of `null` made this a server error)
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ''));
  if (!m) throw new HttpError(400, 'Send a JPG, PNG or WebP picture.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 400e3) throw new HttpError(413, 'That picture is too big.');
  const ok = (m[1] === 'jpeg' && buf[0] === 0xff && buf[1] === 0xd8) || (m[1] === 'png' && buf[1] === 0x50) || (m[1] === 'webp' && buf.slice(8, 12).toString() === 'WEBP');
  if (!ok) throw new HttpError(400, 'That isn’t a picture.');
  fs.mkdirSync(AVATARS, { recursive: true });
  // (Beside the old one first: a full disk left the profile with neither.)
  const face = path.join(AVATARS, prof.id + '.img');
  try { fs.writeFileSync(face + '.tmp', buf); try { fs.renameSync(face + '.tmp', face); } catch { fs.copyFileSync(face + '.tmp', face); fs.unlinkSync(face + '.tmp'); } } catch (e) { try { fs.unlinkSync(face + '.tmp'); } catch {} throw e; }
  accounts.setAvatar(prof.id, `img:${prof.id}:${Date.now().toString(36)}`);
  hub.toAll('profiles', {});
  hub.toProfile(prof.id, 'profile', { look: true }, ctx.conn);
  return accounts.view(accounts.profile(prof.id));
});
route('GET', '/api/avatar/:pid', async (req, res, p) => {
  const file = path.join(AVATARS, String(p.pid).replace(/[^a-z0-9]/gi, '') + '.img');
  // (Read without holding the server up: the data folder can be a slow shared folder, and the profile picker asks for
  // every profile's picture at once.)
  let buf;
  try { buf = await fs.promises.readFile(file); } catch { throw new HttpError(404, 'No picture'); }
  const type = buf[0] === 0x89 ? 'image/png' : buf.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : 'image/jpeg';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.end(buf);
}, 'site');
route('PUT', '/api/me/prefs', async (req, res, p, q, ctx) => { const prof = requireProfile(ctx); const r = userdata.setPrefs(prof.id, await readObj(req)); changed(ctx, prof, 'prefs'); return r; });
route('DELETE', '/api/me', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const { pin } = await readObj(req);
  if (prof.admin) throw new HttpError(400, 'The admin profile can’t be removed. Make someone else the admin first.');
  if (prof.kids) throw new HttpError(403, 'A kids profile is removed by the admin (Admin → Profiles).');
  await accounts.pinAhead(prof.id, pin, ctx.sess);
  if (!accounts.checkPin(prof.id, pin, ctx.sess)) throw new HttpError(403, 'Wrong PIN.');
  accounts.remove(prof.id); userdata.remove(prof.id); social.forgetProfile(prof.id);
  dropStaleConns(); // (its other devices' live connections)
  hub.toAll('profiles', {});
  return { ok: true };
});

// ---- catalogue & details
/**
 * Lists are in and nothing of them is in the catalogue yet: the first one is still being put together. (3.0.10: a big
 * first list takes half a minute more after "Added", a minute or two on a small computer, and Home said to add a
 * playlist, the setup guide that the lists have no live channels.)
 */
const firstBuild = () => !catalog.items.length && !!(rebuilding || rebuildAt || catalogReady || lists.running.size) && lists.all().some((l) => l.enabled !== false && (lists.running.has(l.id) || (l.status && l.status.count > 0)));
route('GET', '/api/catalog/state', (req, res, p, q, ctx) => { requireProfile(ctx); return { building: firstBuild(), total: catalog.items.length }; });
route('GET', '/api/catalog', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  // ?lite=1: the light catalogue (TVs and games consoles: Catalog.liteItem) — not kept on the device, so no changes-only.
  const lite = q.get('lite') === '1';
  // The device has this version already (after a restart too: the saved catalogue keeps its version): nothing to
  // make or send.
  const current = catalog.etagFor(prof, lite);
  if (!q.get('page') && (req.headers['if-none-match'] === current || (!lite && q.get('since') === current))) { res.writeHead(304, { ETag: current }); return res.end(); }
  // (Made in slices: a big catalogue takes a second or so to put together, and nobody else should wait for it.)
  // A huge catalogue can take a while to put together (and other profiles' copies are made one at a time): rather
  // than keep the device waiting past what a proxy allows (Cloudflare: 100 s), say "not yet" and let it ask again.
  // (Titles in several languages are put together by TMDB's details: just after a start, once those are in.)
  // (3.0.10: a page of the version the device has begun with, though there's a newer one since.)
  const begun = parseInt(q.get('page'), 10) > 0 && q.get('v') && q.get('v') !== current ? catalog.given(prof, lite, q.get('v')) : null;
  const making = begun ? null : detailsIn.then(() => catalog.payloadAsync(prof, lite));
  // (3.0.10: a device with no copy of its own gets the last one made when the new one isn't there in a few seconds — while
  // the catalogue is built on a busy computer it was sent away after 50 s, again and again. The changes since come after.)
  const last = () => (begun || parseInt(q.get('page'), 10) > 0 || (q.get('since') && !lite) || req.headers['if-none-match'] ? null : catalog.given(prof, lite));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms, null).unref());
  const out = begun || (await Promise.race([making, wait(last() ? 6e3 : 50e3)])) || last();
  if (!out) { res.setHeader('Retry-After', '5'); throw new HttpError(503, 'The catalogue is still being put together.'); }
  // In pages (see Catalog._payloadSteps): page 0 says how many there are, and the device fetches the rest with
  // ?page=N&v=<the ETag of page 0>. A later page of a version that has since been replaced: 409, start again.
  const page = Math.max(0, parseInt(q.get('page'), 10) || 0);
  if (page) {
    const v = q.get('v');
    if (v && v !== out.etag) throw new HttpError(409, 'The catalogue changed while it was loading.');
    if (page >= out.pages.length) throw new HttpError(404, 'That part of the catalogue isn’t there.');
    return sendGz({ headers: { ...req.headers, 'if-none-match': '' } }, res, () => out.raw(page), out.pages[page], 'application/json; charset=utf-8', out.etag);
  }
  // A device that has an older copy asks for just the changes.
  const since = lite ? '' : q.get('since');
  if (since && req.headers['if-none-match'] !== out.etag) {
    const d = await catalog.deltaAsync(prof, since);
    if (d && d.same) { res.writeHead(304, { ETag: d.etag }); return res.end(); }
    if (d) return sendGz(req, res, d.raw, d.gz, 'application/json; charset=utf-8', d.etag);
  }
  sendGz(req, res, () => out.raw(0), out.pages[0], 'application/json; charset=utf-8', out.etag);
});
/**
 * Stream addresses for titles from the light catalogue (lz: sent without them), asked for when one is played: { items:
 * [{k, u, a, h}] } for up to 50 the profile may see. (Behind the parental PIN: not until it's entered.)
 * &whole=1 (3.0.10): the titles themselves, as the catalogue has them — what this profile is in the middle of, asked for
 * while the rest of a big catalogue is still on its way to the device (store.js V.wantItems). &lite=1: the light ones.
 */
route('GET', '/api/addresses', (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const items = [];
  if (q.get('whole') === '1') {
    const t = q.get('lite') === '1' ? Catalog.liteTables() : null;
    for (const k of String(q.get('keys') || '').split(',').filter(Boolean).slice(0, 50)) {
      const it = catalog.visible(ctx.profile, k);
      if (!it) continue;
      const o = Catalog.compact(it);
      if (overrides.hasLocks && overrides.isLocked(it, (x) => catalog.get(x))) Catalog.lockedOut(o); // (as in the catalogue)
      items.push(t ? Catalog.liteItem(o, t) : o);
    }
    return t ? { items, P: t.P, SC: t.SC } : { items };
  }
  for (const k of String(q.get('keys') || '').split(',').filter(Boolean).slice(0, 50)) {
    let it;
    try { it = item(ctx, k); } catch { continue; }
    if (overrides.hasLocks && overrides.isLocked(it, (x) => catalog.get(x)) && !overrides.allowed(ctx)) continue;
    const c = Catalog.compact(it);
    items.push({ k, u: c.u, a: c.a, h: c.h });
  }
  return { items };
});
route('GET', '/api/item/:k', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  let it = item(ctx, p.k);
  // (The provider's own details of a film, the first time it's opened: not waited for long when TMDB's are here
  // already — a slow provider held the whole page up. What it sends is kept, for next time.)
  const had = tmdb.meta.data.m[it.k];
  it = await Promise.race([catalog.details(it.k), new Promise((r) => setTimeout(r, had && had.at ? 1200 : 4000, null).unref())]) || it;
  const have = tmdb.meta.data.m[it.k];
  if (tmdb.enabled() && (it.t === 'movie' || it.t === 'show') && !(have && have.at && have.v === 2)) {
    try { const m = await tmdb.details(it); applyMeta(it, m); } catch {}
  }
  const mt = tmdb.map.data.m[it.k];
  const out = { ...Catalog.compact(it), plot: it.plot || '', cast: it.cast || '', dir: it.dir || '', tr: it.tr || '', poster: it.poster || '', markers: it.t === 'episode' || it.t === 'movie' ? markers.get(it.k) : null, col: it.col || 0, fixed: !!(mt && mt.manual) };
  if (it.t === 'show') {
    const eps = await catalog.episodes(it.k).catch((e) => { out.epsError = 'The provider didn’t send the episodes just now.'; log(`Episodes of “${it.n}”: ${e.message}`); return []; });
    // Each episode's own details from TMDB (titles, plots, pictures, air dates): fetched now when they aren't here
    // yet (a few seconds at most; otherwise they're there next time).
    if (eps.length && tmdb.enabled() && settings().tmdbEpisodes !== 'off') {
      const seasons = [...new Set(eps.map((e) => e.s).filter((n) => Number.isInteger(n)))];
      await Promise.race([tmdb.episodes(it, { seasons }).catch(() => null), new Promise((r) => setTimeout(r, 4000))]);
    }
    out.episodes = withEpisodeMeta(it, eps.filter((e) => goodCopies(e).length).map((e) => ({ ...Catalog.compact(e), plot: (e.plot || '').slice(0, 400) })));
    Object.assign(out, comingEpisodes(it, eps));
  }
  if (it.sk) { const show = catalog.get(it.sk); if (show) out.show = { k: show.k, n: show.n, i: show.logo || '' }; }
  // Others in the household who watched it.
  out.watchedBy = accounts.profiles.filter((x) => x.id !== prof.id && userdata.of(x.id).data.history.some((h) => h.k === it.k || h.sk === it.k)).map((x) => x.id);
  return out;
});
/** A YouTube video id from what a provider sends as its trailer (an id, or a link to it): '' if neither. */
const youtubeId = (s) => { const m = /(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/.exec(String(s || '')) || /^([\w-]{11})$/.exec(String(s || '').trim()); return m ? m[1] : ''; };
/**
 * Trailers (Trailers page, and "Watch the trailer"): the YouTube video of each title asked for — the provider's,
 * or TMDB's — { key: { v: videoId, p: plot } }, for up to 12 titles at a time that this profile may see.
 */
route('GET', '/api/trailers', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const keys = [...new Set(String(q.get('k') || '').split(',').filter(Boolean))].slice(0, 12);
  const out = {};
  await Promise.all(keys.map(async (k) => {
    let it;
    try { it = item(ctx, k); } catch { return; }
    if (it.t !== 'movie' && it.t !== 'show') return;
    const tr = youtubeId(it.tr) || (tmdb.enabled() ? await tmdb.trailer(it).catch(() => '') : '');
    if (tr) out[k] = { v: tr, p: String(it.plot || '').slice(0, 320) };
  }));
  return out;
});
route('GET', '/api/show/:k/episodes', async (req, res, p, q, ctx) => {
  const it = item(ctx, p.k);
  let eps;
  try { eps = await catalog.episodes(it.k); } catch (e) {
    // The provider didn't answer: say so plainly (the page offers to try again).
    throw new HttpError(502, `The provider didn’t send this series’ episodes (${String(e.message || e).replace(/^Couldn’t download it: /, '')}). Try again in a moment.`);
  }
  const out = withEpisodeMeta(it, eps.filter((e) => goodCopies(e).length).map((e) => ({ ...Catalog.compact(e), plot: (e.plot || '').slice(0, 400) })));
  // (Their pictures may be shown through the server too: lib/imgproxy.js.)
  for (const e of out) for (const u of [e.i, e.i2]) if (u && typeof u === 'string' && u.startsWith('http:')) { if (imgAllowed.extra.size > 50000) imgAllowed.extra.clear(); imgAllowed.extra.add(u); }
  return out;
});
/**
 * Episodes TMDB knows of that come after the last one on the lists: ones still to air ("Airs 12 Nov") and ones aired
 * that the lists haven't added yet. (Only after the last one here: a gap in the middle is more often a numbering
 * difference than a missing episode.) And the next one to air: { upcoming: [...], next: { s, e, et, air } }.
 */
function comingEpisodes(show, eps) {
  const m = tmdb.eps.data.m[show.k];
  if (!m || !m.s) return {};
  let ls = -1, le = -1;
  for (const e of eps) if (Number.isInteger(e.s) && e.s > 0 && Number.isInteger(e.e) && (e.s > ls || (e.s === ls && e.e > le))) { ls = e.s; le = e.e; }
  if (ls < 0) return {};
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = [];
  for (const sn of Object.keys(m.s).map(Number).filter((n) => n >= ls).sort((a, b) => a - b)) {
    if (upcoming.length >= 40) break; // (the inner break only ended that season: each later one added one more)
    const se = m.s[sn];
    for (const en of Object.keys(se).map(Number).sort((a, b) => a - b)) {
      if (sn === ls && en <= le) continue;
      const [t, plot, still, air, mins, r] = se[en];
      // (Aired a long while ago and still not here: likely never coming to these lists — not listed.)
      if (air && air < today && Date.now() - Date.parse(air) > 120 * 86400e3) continue;
      upcoming.push({ s: sn, e: en, et: t || '', air: air || '', plot: String(plot || '').slice(0, 300), i: still || '', d: mins ? mins * 60 : 0, r: r || 0, out: !!(air && air <= today) });
      if (upcoming.length >= 40) break;
    }
  }
  const out = { upcoming };
  // (Only one after the last here: the provider's seasons numbered differently would make it look behind.)
  if (m.nx && m.nx[3] && m.nx[3] >= today && (m.nx[0] > ls || (m.nx[0] === ls && m.nx[1] > le))) out.next = { s: m.nx[0], e: m.nx[1], et: m.nx[2], air: m.nx[3] };
  if (m.end) out.ended = true;
  return out;
}
/** A name that says nothing ("Episode 3", "S01E03", the series' own name): TMDB's episode title is better. */
const plainEpTitle = (t, show) => !t || /^(?:(?:episode|ep\.?|e|folge|cap[ií]tulo|[ée]pisode)\s*\d+|s\d+\s*[ex]\s*\d+|\d+)$/i.test(String(t).trim()) || catalogNorm(t) === catalogNorm(show.n);
/** Episodes (as sent to devices) with TMDB's details of each filled in where the provider's are missing or plain. */
function withEpisodeMeta(show, list) {
  const m = tmdb.eps.data.m[show.k]; // (also with automatic fetching off: what was fetched here)
  if (!m || !m.s) return list;
  return list.map((o) => {
    const x = m.s[o.s] && m.s[o.s][o.e];
    if (!x) return o;
    const [t, plot, still, air, mins, r] = x;
    const out = { ...o, tm: 1 };
    if (t && plainEpTitle(o.et, show)) out.et = t;
    if (plot && !o.plot) out.plot = plot.slice(0, 400);
    if (still && (!o.i || o.i === show.logo || o.i === show.poster)) out.i = still;
    if (air) out.air = air;
    if (mins && !o.d) out.d = mins * 60;
    if (r && !o.r) out.r = r;
    return out;
  });
}
route('GET', '/api/recs', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const r = await recs.fresh(prof.id, q.get('force') ? 0 : 6 * 3600e3);
  return r || { top: [], rows: [], household: [] };
});

// ---- search, beyond the names (the names themselves: web/js/search.js, in the browser)
// People — actors, directors and creators, from the provider's details and TMDB's (both) — the other names titles go by
// (TMDB's title, its original one, what it's called elsewhere: "La casa de papel" finds Money Heist), and what they're
// about (TMDB's keywords: "heist", "time travel"). Built in slices when the catalogue changes.
let peopleIdx = null; // { version, people: Map(key → entry), byPre: Map(3 letters → [entries]), aka: Map(norm name → [keys]), akaPre, kw: Map(norm keyword → [keys]), kwPre }
let peopleBuilding = null;
/** Plain letters, as the browser's search has them (web/js/core.js V.norm). */
// (Letters with no accent to take off spelt out first — "soren" finds Søren — the same ones as V.norm.)
const TRANSLIT = { '\u00df': 'ss', '\u00f8': 'o', '\u00e6': 'ae', '\u0153': 'oe', '\u0142': 'l', '\u0111': 'd', '\u00fe': 'th', '\u0131': 'i', '\u00f0': 'd' };
const translit = (s) => s.replace(/[\u00df\u00f8\u00e6\u0153\u0142\u0111\u00fe\u0131\u00f0]/g, (c) => TRANSLIT[c]);
const snorm = (s) => translit(String(s || '').toLowerCase()).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9Ѐ-ӿ؀-ۿ぀-ヿ一-鿿가-힯]+/g, ' ').trim();
/** The words of a person's name, the apostrophes left out. (3.0.10: "lupita nyongo" and "conan obrien" found nobody.) */
const plainWords = (key) => key.replace(/['’‘`´]/g, '').split(/[\s.-]+/).filter(Boolean);
function peopleIndex() {
  if (peopleIdx && peopleIdx.version === catalog.version) return Promise.resolve(peopleIdx);
  if (!peopleBuilding || peopleBuilding.version !== catalog.version) {
    const version = catalog.version;
    const steps = function* () {
      const people = new Map(), byPre = new Map(), aka = new Map(), akaPre = new Map(), kw = new Map(), kwPre = new Map();
      // (A name or keyword as it's written → what it became: most come back on many titles.)
      const written = new Map(), kwn = new Map();
      const kwNorm = (w) => { let n = kwn.get(w); if (n === undefined) kwn.set(w, (n = snorm(w))); return n; };
      // (3.0.10: titles in plain lists. Two sets and a list of words for each of 274,000 people were half of this index, most of the
      // sets empty or with one title in them. Titles come one after another, so one that's there already is the last.)
      const put = (l, k) => { if (l[l.length - 1] !== k) l.push(k); };
      const NONE = [];
      const pre = (map, words, e) => { for (const w of new Set(words.map((x) => x.slice(0, 3)))) { if (!w) continue; const l = map.get(w); if (l) l.push(e); else map.set(w, [e]); } };
      // (3.0.9: each name and keyword made plain once — an actor's is on every title they're in — and a few hundred
      // titles at a time, not 4,096: up to 0.4 s in one go, after every build.)
      const add = (name, k, role) => {
        const n = String(name || '').trim();
        if (n.length < 3) return;
        let e = written.get(n);
        if (!e) {
          const key = translit(n.toLowerCase()).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’‘`´]/g, "'");
          e = people.get(key);
          if (!e) { people.set(key, (e = { key, name: n === key ? key : n, cast: NONE, dir: NONE })); pre(byPre, plainWords(key), e); }
          written.set(n, e);
        }
        if (e[role] === NONE) e[role] = [k]; else put(e[role], k);
      };
      const toSet = (map, preMap, name, k) => {
        if (!name || name.length < 2) return;
        const l = map.get(name);
        if (l) put(l, k); else { map.set(name, [k]); pre(preMap, name.split(' '), name); }
      };
      const items = catalog.items;
      for (let i = 0; i < items.length; i++) {
        if ((i & 255) === 0) yield;
        const it = items[i];
        if (it.t !== 'movie' && it.t !== 'show') continue;
        const m = tmdb.meta.data.m[it.k];
        const cast = new Set(String(it.cast || '').split(',').slice(0, 8).map((x) => x.trim()));
        const dir = new Set(String(it.dir || '').split(',').slice(0, 3).map((x) => x.trim()));
        if (m) { for (const c of String(m.cast || '').split(',').slice(0, 8)) cast.add(c.trim()); for (const d of String(m.dir || '').split(',').slice(0, 3)) dir.add(d.trim()); }
        for (const c of cast) add(c, it.k, 'cast');
        for (const d of dir) add(d, it.k, 'dir');
        if (!m) continue;
        const own = snorm(it.n);
        for (const t of [m.title, m.ot, ...(m.aka || [])]) { const n = snorm(t); if (n && n !== own) toSet(aka, akaPre, n, it.k); }
        for (const w of m.kw || []) toSet(kw, kwPre, kwNorm(w), it.k);
      }
      return { version, people, byPre, aka, akaPre, kw, kwPre };
    };
    const job = { version };
    job.promise = detailsIn.then(() => Catalog.runSliced(steps())).then((idx) => { peopleIdx = idx; return idx; }).finally(() => { if (peopleBuilding === job) peopleBuilding = null; });
    peopleBuilding = job;
  }
  // (While a new one is made — the catalogue changes every few minutes while TMDB fills in details — the last one does.)
  return peopleIdx ? Promise.resolve(peopleIdx) : peopleBuilding.promise;
}
/** Every word typed starts a word of the name ("tom han", "nolan", "j lawrence"). */
const wordsStart = (toks, words) => toks.every((t) => words.some((w) => w.startsWith(t)));
/** People whose name fits what's typed, with their titles this profile may see, newest first. role: only actors ('cast') or directors and creators ('dir'). */
function peopleHits(idx, prof, raw, role, max = 4) {
  const toks = plainWords(raw);
  if (!toks.length || raw.length < 3) return [];
  const f = catalog.filterFor(prof);
  const hits = [];
  // Only names with a word starting like the longest word typed need checking.
  const longest = toks.slice().sort((a, b) => b.length - a.length)[0];
  let cands = longest.length >= 3 ? idx.byPre.get(longest.slice(0, 3)) || [] : idx.people.values();
  const wordsOf = (e) => plainWords(e.key); // (split when needed: kept for 274,000 people they were a good part of the index)
  let fits = (e) => { const w = wordsOf(e); return wordsStart(toks, w) && !(toks.length === 1 && toks[0].length < 4 && !w.includes(toks[0])); };
  // (3.0.10: nobody spelled like that: a letter or two wrong, for a name and surname or a long surname. "leonardo
  // dicapro" and "arnold schwarzeneger" found nothing at all. The longest word has to start with the right letter.)
  let near = 0;
  if (longest.length >= 5 && (toks.length > 1 || longest.length >= 7) && ![...cands].some(fits)) {
    near = 1;
    cands = new Set();
    for (const [pre, l] of idx.byPre) if (pre[0] === longest[0]) for (const e of l) cands.add(e);
    const close = (t, w) => { if (w.startsWith(t)) return true; const mx = t.length >= 7 ? 2 : t.length >= 4 ? 1 : 0; return mx > 0 && ((Math.abs(t.length - w.length) <= mx && typos(t, w, mx) <= mx) || (w.length > t.length && typos(t, w.slice(0, t.length), 1) <= 1)); };
    fits = (e) => { const ws = wordsOf(e); return ws.some((w) => close(longest, w)) && toks.every((t) => t === longest || ws.some((w) => close(t, w))); };
  }
  for (const e of cands) {
    if (!fits(e)) continue;
    const keys = (r) => (role && role !== r ? [] : [...e[r]].map((k) => catalog.get(k)).filter((it) => it && f.test(it)).sort((a, b) => (b.y || 0) - (a.y || 0)).map((it) => it.k));
    const cast = keys('cast'), dir = keys('dir');
    if (!cast.length && !dir.length) continue;
    // (The whole name typed first; then a word typed that's a whole word of the name — "paul" is Adrian Paul before Rob Paulsen.)
    const exact = (e.key === raw ? 50 : 0) + 40 * ((w) => toks.filter((t) => w.includes(t)).length)(wordsOf(e));
    // (A creator is a series' director: told apart for the label.)
    const shows = dir.filter((k) => (catalog.get(k) || {}).t === 'show').length;
    hits.push({ name: e.name, role: dir.length > cast.length ? (shows > dir.length / 2 ? 'creator' : 'dir') : 'cast', cast: cast.slice(0, 60), dir: dir.slice(0, 60), score: exact + cast.length + dir.length * 1.5, ...(near ? { near } : {}) });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, max);
}
const qnorm = (q) => translit(String(q || '').trim().toLowerCase()).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’‘`´]/g, "'");
route('GET', '/api/search/people', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const raw = qnorm(q.get('q'));
  if (raw.length < 3) return [];
  return peopleHits(await peopleIndex(), prof, raw, q.get('role') === 'cast' || q.get('role') === 'dir' ? q.get('role') : '');
});
/** People, other names and what titles are about, for the search page: { people, aka: [keys], about: [{ name, keys }] }. */
route('GET', '/api/search/extra', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const raw = qnorm(q.get('q')), nq = snorm(raw), role = q.get('role') === 'cast' || q.get('role') === 'dir' ? q.get('role') : '';
  const out = { people: [], aka: [], akaMore: [], about: [] };
  if (nq.length < 3) return out;
  const idx = await peopleIndex();
  out.people = peopleHits(idx, prof, raw, role, 6);
  if (q.get('people') === 'only') return out;
  const f = catalog.filterFor(prof);
  const toks = nq.split(' ');
  const longest = toks.slice().sort((a, b) => b.length - a.length)[0];
  const best = (keys, n) => [...keys].map((k) => catalog.get(k)).filter((it) => it && f.test(it)).sort((a, b) => (b.pop || 0) - (a.pop || 0) || (b.r || 0) - (a.r || 0)).slice(0, n).map((it) => it.k);
  // Other names: close (the name, or how it starts) and loose (a word of it) — the close ones go with the best matches.
  const akaKeys = new Set(), akaClose = new Set();
  for (const name of new Set(idx.akaPre.get(longest.slice(0, 3)) || [])) {
    // (Whole words, but the last word typed may be the start of one — from three letters.)
    const ws = name.split(' ');
    const fits = toks.every((t, i) => ws.some((w) => w === t || (i === toks.length - 1 && t.length >= 3 && w.startsWith(t))));
    const close = name === nq || (name.startsWith(nq + ' ') && (toks.length > 1 || nq.length >= 6));
    if (close || fits) for (const k of idx.aka.get(name)) { akaKeys.add(k); if (close) akaClose.add(k); }
    if (akaKeys.size > 400) break;
  }
  out.aka = best(akaClose, 30);
  out.akaMore = best([...akaKeys].filter((k) => !akaClose.has(k)), 30);
  // What it's about: keywords that are what's typed (or start with it, from 4 letters), with a few titles at least.
  const kws = [];
  for (const name of new Set(idx.kwPre.get(longest.slice(0, 3)) || [])) {
    if (!(name === nq || (nq.length >= 4 && (name.startsWith(nq) || (toks.length > 1 && wordsStart(toks, name.split(' '))))))) continue;
    kws.push({ name, n: idx.kw.get(name).length, exact: name === nq });
  }
  kws.sort((a, b) => b.exact - a.exact || b.n - a.n);
  // (In that order, the titles of each worked out only until three have enough: every keyword starting with "love"
  // or "fami" had all its titles filtered and sorted on each key press before.)
  for (const x of kws) {
    if (out.about.length >= 3) break;
    const keys = best(idx.kw.get(x.name), 40);
    if (keys.length >= 3) out.about.push({ name: x.name, keys });
  }
  return out;
});

// ---- film series (TMDB collections)
route('GET', '/api/collection/:k', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const it = item(ctx, p.k);
  if (!tmdb.enabled() || !it.col) return null;
  const col = await tmdb.collection(it.col).catch(() => null);
  if (!col) return null;
  const f = catalog.filterFor(prof);
  const byTmdb = new Map();
  // (Only the copies of this series' films are tested against the profile's limits: testing every film here, on every
  // film page opened, took ~45 ms of the server's time for a catalogue of 100,000 titles; this takes ~5 ms.)
  const want = new Set(col.parts.map((x) => String(x.id)));
  for (const x of catalog.items) if (x.t === 'movie' && x.tmdb && want.has(String(x.tmdb)) && f.test(x)) { const l = byTmdb.get(String(x.tmdb)) || []; l.push(x); byTmdb.set(String(x.tmdb), l); }
  const allowed = new Set(f.langs || []);
  const best = (l) => l.slice().sort((a, b) => (((b.lg || []).some((x) => allowed.has(x)) ? 1 : 0) - ((a.lg || []).some((x) => allowed.has(x)) ? 1 : 0)))[0];
  for (const part of col.parts) {
    let match = byTmdb.get(String(part.id));
    if (!match) match = catalog.findTitle(part.title, part.year).map((k) => catalog.get(k)).filter((x) => x && x.t === 'movie' && f.test(x) && (!x.y || !part.year || Math.abs(x.y - part.year) <= 1));
    if (match && match.length) part.k = best(match).k;
  }
  return { ...col, have: col.parts.filter((x) => x.k).length };
});

// ---- "wrong details?": pick the right TMDB entry for a title (for everyone)
route('GET', '/api/item/:k/matches', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  if (prof.kids) throw new HttpError(403, 'Ask a grown-up to fix this one.');
  const it = item(ctx, p.k);
  if (!tmdb.enabled()) throw new HttpError(400, 'The admin hasn’t added a TMDB key, so details can’t be looked up.');
  const options = await tmdb.candidates(it, String(q.get('q') || '').slice(0, 100));
  // A film: each option's running time, and which run as long as the copies here do (most of them) — likely the one.
  let copyLen = 0;
  if (it.t === 'movie') {
    await surveyCopies(it, 4000).catch(() => {});
    copyLen = CopyFit.consensus(goodCopies(it).map((alt) => copyFacts(it, alt).len), 0, lenTol());
    await Promise.all(options.filter((o) => o.type === 'movie').map(async (o) => {
      try {
        const j = await tmdb.get(`/movie/${o.id}`, { append_to_response: 'credits,release_dates,keywords,watch/providers' });
        o.runtime = j && j.runtime ? j.runtime * 60 : 0;
        if (copyLen && o.runtime) o.fits = CopyFit.classify(copyLen, o.runtime, lenTol()) === 'match';
      } catch {}
    }));
    options.sort((a, b) => b.current - a.current || (!!b.fits - !!a.fits));
  }
  return { current: tmdb.map.data.m[it.k] || null, options, copyLen };
});
route('POST', '/api/item/:k/match', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  if (prof.kids) throw new HttpError(403, 'Ask a grown-up to fix this one.');
  const it = item(ctx, p.k);
  const b = await readObj(req);
  if (!b.none && !(Number(b.id) > 0)) throw new HttpError(400, 'Pick one of the suggestions.');
  const m = await tmdb.setMatch(it, b.none ? { none: true } : { id: b.id, type: b.type });
  if (m) applyMeta(it, m);
  else { for (const k of ['plot', 'cast', 'dir', 'bd', 'tmdb', 'poster', 'col']) delete it[k]; }
  log(`${prof.name} corrected the details of “${it.n}”${m ? ` → ${m.title} (${m.y})` : ' (no match)'}`);
  catalog.metaChanged();
  hub.toAll('catalog', { version: catalog.version });
  for (const pr of accounts.profiles) recs.touch(pr.id, 10000);
  return { ok: true, item: Catalog.compact(it) };
});

// ---- something for several of you
route('GET', '/api/recs/group', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const ids = [...new Set([prof.id, ...String(q.get('ids') || '').split(',')])].filter((id) => accounts.profile(id)).slice(0, 8);
  if (ids.length < 2) throw new HttpError(400, 'Pick at least one other person.');
  // (3.0.9: something everyone picked may watch — a child's age limit, adult titles, blocked categories; not each one's
  // languages. With nothing in common, the grown-ups' own picks were suggested for watching with the child.)
  const fs1 = [catalog.filterFor(prof), ...ids.filter((id) => id !== prof.id).map((id) => catalog.filterFor({ ...accounts.profile(id), langs: [], unknownLang: true }))];
  const f = { test: (it) => fs1.every((x) => x.test(it)) };
  const each = await Promise.all(ids.map((id) => recs.fresh(id, 6 * 3600e3).catch(() => null)));
  const score = new Map(); // key → [score per profile]
  each.forEach((r, i) => {
    if (!r) return;
    const ranked = [...(r.top || [])];
    for (const row of r.rows || []) for (const k of row.keys || []) if (!ranked.includes(k)) ranked.push(k);
    ranked.slice(0, 400).forEach((k, pos) => { const a = score.get(k) || new Array(ids.length).fill(0); a[i] = Math.max(a[i], 1 - pos / 400); score.set(k, a); });
  });
  const seen = new Set();
  const disliked = new Set();
  for (const id of ids) {
    const d = userdata.of(id).data;
    for (const h of d.history) { seen.add(h.k); if (h.sk) seen.add(h.sk); }
    for (const [k, v] of Object.entries(d.ratings)) if (v < 0) disliked.add(k);
    for (const k of d.hidden) disliked.add(k);
  }
  const out = [];
  for (const [k, a] of score) {
    if (seen.has(k) || disliked.has(k)) continue;
    const it = catalog.get(k);
    if (!it || !f.test(it) || (it.t !== 'movie' && it.t !== 'show')) continue;
    // Everyone should like it: the least keen person counts most.
    const min = Math.min(...a), mean = a.reduce((x, y) => x + y, 0) / a.length;
    if (min <= 0) continue;
    out.push([k, min * 0.7 + mean * 0.3]);
  }
  // Nothing in common yet: the best of each person's picks, taking turns.
  if (out.length < 12) {
    for (let pos = 0; pos < 30; pos++) for (const r of each) { const k = r && r.top && r.top[pos]; if (k && !seen.has(k) && !disliked.has(k) && !out.some((x) => x[0] === k)) { const it = catalog.get(k); if (it && f.test(it)) out.push([k, -pos]); } }
  }
  out.sort((x, y) => y[1] - x[1]);
  return { ids, keys: out.slice(0, 40).map((x) => x[0]), common: out.filter((x) => x[1] > 0).length };
});

// ---- a new profile says what it likes (so recommendations are good from the start)
route('GET', '/api/onboard', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const f = catalog.filterFor(prof);
  const pop = new Map();
  for (const pr of accounts.profiles) for (const h of userdata.of(pr.id).data.history.slice(0, 300)) { const k = h.sk || h.k; pop.set(k, (pop.get(k) || 0) + 1); }
  const year = new Date().getFullYear();
  const cands = [];
  for (const it of catalog.items) {
    if ((it.t !== 'movie' && it.t !== 'show') || !f.test(it) || !(it.poster || it.logo) || !it.gn || !it.gn.length) continue;
    const r = it.r || 0;
    if (r < 6.3 && !pop.has(it.k)) continue;
    const recent = it.y ? Math.max(0, 1 - (year - it.y) / 30) : 0.3;
    cands.push([it, r / 10 + recent * 0.6 + Math.min(1, (pop.get(it.k) || 0) / 3) + (it.tmdb ? 0.2 : 0)]);
  }
  cands.sort((a, b) => b[1] - a[1]);
  // A spread across genres, films and series.
  const per = new Map();
  const out = [];
  for (const [it] of cands) {
    const g = it.gn[0] + it.t;
    if ((per.get(g) || 0) >= 4) continue;
    per.set(g, (per.get(g) || 0) + 1);
    out.push(it.k);
    if (out.length >= 48) break;
  }
  return { keys: out };
});
route('POST', '/api/onboard', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  for (const k of (Array.isArray(b.keys) ? b.keys : []).slice(0, 30)) if (catalog.get(String(k))) userdata.rate(prof.id, String(k), 1);
  userdata.setPrefs(prof.id, { onboarded: true });
  recs.touch(prof.id, 500);
  changed(ctx, prof, 'ratings');
  return { ok: true };
});
route('GET', '/api/me/week', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const days = userdata.week(prof.id, 14);
  const d = userdata.of(prof.id).data;
  const since = Date.now() - 7 * 86400e3;
  const top = new Map();
  for (const h of d.history) { if (h.at < since) break; const k = h.sk || h.k; top.set(k, (top.get(k) || 0) + (h.s || 0)); }
  return { days, top: [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, s]) => ({ k, s, n: (catalog.get(k) || {}).n || '' })) };
});
route('DELETE', '/api/new-episodes/:sk', (req, res, p, q, ctx) => { const prof = requireProfile(ctx); if (userdata.clearNewEpisodes(prof.id, p.sk)) changed(ctx, prof, 'newEps'); return { ok: true }; });

// ---- guide
const nowCache = new Map();
function epgVisible(prof) {
  const f = catalog.filterFor(prof);
  const locked = overrides.hasLocks ? (it) => overrides.isLocked(it) : () => false;
  return catalog.items.filter((it) => it.epg && (it.t === 'live' || it.t === 'radio') && f.test(it) && !locked(it));
}
/** A channel's own guide shift in ms (tvg-shift plus the admin's offset): the device applies it to /api/epg data. */
const chanShift = (it) => ((it.sh || 0) + (it.eoff || 0)) * 3600e3;
const progOut = (x) => { const o = { s: x.s, e: x.e, t: x.t }; if (x.st) o.st = x.st; if (x.d) o.d = x.d.length > 320 ? x.d.slice(0, 320) + '…' : x.d; if (x.c) o.c = x.c; if (x.ep) o.ep = x.ep; if (x.ic) o.ic = x.ic; if (x.n) o.n = 1; if (x.r) o.r = x.r; return o; };
const nowMaking = new Map(); // (several devices asking at once — a server just back: one answer made for all of them)
route('GET', '/api/epg/now', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  // ?once=1 (3.0.10): channels with the same guide — a station's copies, its HD and 4K ones — share its listings: sent for
  // the first of them, the others by its key (same: {key: that key}). With 16,000 channels on 4,000 guides that was 16 MB
  // for a device to read and keep, for the 4 there is.
  const once = q.get('once') === '1';
  const ck = catalog.version + catalog.filterFor(prof).sig + (once ? '|once' : '');
  const hit = nowCache.get(ck);
  const send = async (e) => {
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return sendGz(req, res, null, e.gz, 'application/json; charset=utf-8');
    // (Only the compressed copy is kept: the unpacked one, megabytes for each set of profile limits and each catalogue
    // version, is made again for the rare device that can't take gzip — off the main thread too.)
    const raw = await new Promise((ok, no) => zlib.gunzip(e.gz, (err, b) => (err ? no(err) : ok(b))));
    sendGz(req, res, raw, null, 'application/json; charset=utf-8');
  };
  if (hit && Date.now() - hit.t < 60e3) return send(hit);
  if (nowMaking.has(ck)) return send(await nowMaking.get(ck));
  const now = Date.now();
  // (3.0.9: put together in slices, as text. In one go, 12,000 channels with a guide — 29 MB of it — held the server up
  // for over half a second, for each set of profile limits, each time a device started and every 20 minutes.)
  // (3.0.10: and compressed as it's made, off the main thread, half a megabyte at a time. Put together into one piece
  // first — 83 MB for 30,000 channels — it held everybody up for a third of a second on its own, more on a busy
  // computer, and took that much memory besides.)
  const pack = zlib.createGzip({ level: 5, chunkSize: 1 << 18 }), got = [];
  let go = () => {};
  const packed = new Promise((ok, no) => { pack.on('data', (d) => got.push(d)); pack.on('end', ok); pack.on('error', (e) => { no(e); go(); }); });
  pack.on('drain', () => go());
  packed.catch(() => {});
  const making = Catalog.runSliced((function* () {
    let text = `{"at":${now},"p":{`, first = true, n = 0;
    const seen = new Map(), same = {};
    for (const it of epgVisible(prof)) {
      if ((++n & 15) === 0) yield;
      // (In the guide's own times: a channel shown some hours shifted needs its window moved by as much.)
      const sh = chanShift(it);
      if (once) { const id = sh + '|' + it.epg, had = seen.get(id); if (had) { same[it.k] = had; continue; } seen.set(id, it.k); }
      const list = epg.range(it.epg, now - 3 * 3600e3 - sh, now + 8 * 3600e3 - sh);
      if (!list.length) continue;
      // (Each programme's description only for what's on and coming up in the next three hours — what the rows, the
      // channel panel and the player show. The rest went to every device on every start and every 20 minutes: 6.5 of
      // the 10.8 MB, for 4,000 channels. The guide and a channel's page ask for their own, with descriptions.)
      const soon = now + 3 * 3600e3 - sh, past = now - sh;
      text += (first ? '' : ',') + JSON.stringify(it.k) + ':' + JSON.stringify(list.map((x) => { const o = progOut(x); if (o.d && (x.e <= past || x.s >= soon)) delete o.d; return o; }));
      first = false;
      if (text.length > 1 << 19) { const room = pack.write(Buffer.from(text)); text = ''; if (!room) yield new Promise((ok) => { go = ok; }); }
    }
    pack.end(text + '}' + (once ? ',"same":' + JSON.stringify(same) : '') + '}');
  })()).then(() => packed).then(() => ({ t: Date.now(), gz: Buffer.concat(got) })).catch((e) => { pack.destroy(); throw e; });
  nowMaking.set(ck, making);
  let entry;
  try { entry = await making; } finally { nowMaking.delete(ck); }
  // (Answers over a minute old are never used again: let them go, rather than keep up to 20 of them — the catalogue's
  // version changes every few minutes while TMDB details come in, and each version left one behind.)
  for (const [k, e] of nowCache) if (Date.now() - e.t >= 60e3) nowCache.delete(k);
  nowCache.set(ck, entry);
  if (nowCache.size > 20) nowCache.delete(nowCache.keys().next().value);
  return send(entry);
});
route('GET', '/api/epg/range', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const from = Number(q.get('from')) || Date.now() - 3600e3;
  const keys = String(q.get('keys') || '').split(',').slice(0, 400);
  // At most 3 days at a time for many channels (the guide); a channel's own page asks for its catch-up week too (it
  // used to get only the oldest 3 days of that, so it said "No guide information").
  const to = Math.min(Number(q.get('to')) || from + 6 * 3600e3, from + (keys.length <= 4 ? 12 : 3) * 86400e3);
  const out = {};
  for (const k of keys) {
    const it = catalog.visible(prof, k);
    if (it && it.epg && !(overrides.hasLocks && overrides.isLocked(it) && !overrides.allowed(ctx))) out[k] = epg.range(it.epg, from, to).map(progOut);
  }
  sendJsonGz(req, res, out);
});
/**
 * Why a channel has no listings, in plain words — so an empty guide row doesn't look like the app being broken: no
 * guide added at all, a guide that failed to download, no guide carrying this channel, or listings that ran out.
 */
route('GET', '/api/epg/why/:k', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const it = catalog.visible(prof, p.k);
  if (!it || (it.t !== 'live' && it.t !== 'radio')) throw new HttpError(404, 'Channel not found');
  if (overrides.hasLocks && overrides.isLocked(it) && !overrides.allowed(ctx)) throw new HttpError(404, 'Channel not found');
  const admin = !!(ctx.profile && ctx.profile.admin);
  const errOf = (g) => (admin ? ' — “' + g.name + '” failed to update (' + String(g.status.error || 'unknown error').slice(0, 120) + ')' : ' — a guide failed to update');
  const guides = lists.guides().filter((g) => g.enabled !== false);
  const failed = guides.filter((g) => g.status && g.status.ok === false);
  const out = (reason, text, fix) => ({ reason, text, fix: admin ? fix : 'The person who runs this server can sort it out (Admin → TV guides).' });
  if (it.epg) {
    const now = Date.now(), list = epg.range(it.epg, now - 86400e3, now + 14 * 86400e3);
    const last = list.length ? list[list.length - 1].e : 0;
    if (list.length && last > now) return { ...out('gap', 'This channel’s guide has listings, but none for the time you’re looking at.', 'Guides often cover only a day or two ahead; nothing to fix unless it stays empty.'), until: last };
    return out('ran-out', 'This channel’s listings have run out: its guide hasn’t brought new ones' + (failed.length ? errOf(failed[0]) + '.' : '.'), 'Admin → TV guides → Refresh, or check the guide’s address.');
  }
  if (!guides.length && !epg.stats().channels) return out('no-guide', 'No TV guide has been added to this server yet, so no channel has listings.', 'Admin → TV guides → add your provider’s guide address, or use “Find guides”.');
  if (failed.length && failed.length === guides.length) return out('failed', 'The TV guide couldn’t be downloaded' + (admin ? ' (' + String(failed[0].status.error || 'unknown error').slice(0, 120) + ')' : '') + ', so there are no listings right now.', 'Admin → TV guides → Refresh, or check the guide’s address.');
  const id = epg.resolve({ epgOverride: it.eo, tvgId: it.tvgId, tvgName: it.tvgName, name: it._o ? it._o.n : it.n });
  if (id) return out('empty', 'A guide lists this channel but has no programmes for it — the guide’s provider sends none.', 'Admin → Lists → edit channels → pick another guide channel for it, or add a second guide.');
  return out('no-match', 'None of the ' + (guides.length || 'added') + ' TV guide' + (guides.length === 1 ? '' : 's') + ' carr' + (guides.length === 1 ? 'ies' : 'y') + ' this channel' + (it.tvgId ? (admin ? ' (the provider calls it “' + String(it.tvgId).slice(0, 60) + '”)' : '') : ' (the provider gave it no guide name)') + '. The channel itself still plays.', 'Admin → Lists → edit channels → pick its guide channel by hand, or add a guide that covers it (“Find guides”).');
}, 'site');
route('GET', '/api/epg/search', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  // (Accents off both sides: "cafe" finds "Café", "søren" finds "Soren". Titles are only folded when the quick test
  // misses and they have a letter beyond ASCII, so the usual search costs what it did.)
  const fold = (t) => translit(String(t).toLowerCase()).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const hit = titleFinder(String(q.get('q') || '').slice(0, 100), fold);
  if (!hit) return [];
  const now = Date.now();
  let hits = []; // [how far from now, channel, programme, its shift]
  const nearest = (l) => l.sort((a, b) => a[0] - b[0]).slice(0, 150);
  // (3.0.9: every channel's, the 150 nearest to now kept as it goes. It stopped at the first 600 found, a few channels'
  // two weeks of "news", and what was on now on all the others wasn't there. With a breath every 20 ms: a rare word had
  // every programme of every guide gone through in one go.)
  let breath = Date.now();
  // (Each guide channel's listings looked through once, however many channels share them, with one case-blind test
  // rather than lower-casing every title: a search held the server up for over half a second.)
  // (3.0.10: and shown once, on the best of those channels — a favourite, one with catch-up, one in HD. The same
  // programme on seven lists' copies of a channel, in HD, SD and 4K, was the whole answer.)
  const favs = new Set(userdata.of(prof.id).data.favs || []);
  const rate = (it) => (favs.has(it.k) ? 4 : 0) + (it.cu ? 2 : 0) + (/\b(?:HD|FHD|UHD|4K)\b/i.test(it.n) ? 1 : 0);
  const chans = new Map();
  for (const it of epgVisible(prof)) {
    const sh = chanShift(it), key = it.epg + '|' + sh, c = chans.get(key), v = rate(it);
    if (!c) chans.set(key, { it, sh, v }); else if (v > c.v) { c.it = it; c.v = v; }
  }
  for (const { it, sh } of chans.values()) {
    if (Date.now() - breath > 20) { await new Promise((r) => setImmediate(r)); breath = Date.now(); }
    const kept = it.cu ? Math.min(2, it.cu.days || 2) * 86400e3 : 0;
    for (const x of epg.range(it.epg, now - 7 * 86400e3 - sh, now + 8 * 86400e3 - sh)) {
      if (!hit(x.t, x.st)) continue;
      const s = x.s + sh, e = x.e + sh;
      // (What's on now first; what's over and can't be played any more last.)
      hits.push([s <= now && e > now ? 0 : e <= now && now - s > kept ? 30 * 86400e3 + now - s : Math.abs(s - now), it.k, x, sh]);
    }
    if (hits.length > 3000) hits = nearest(hits);
  }
  return nearest(hits).map(([, k, x, sh]) => { const o = progOut(x); o.s += sh; o.e += sh; return { k, ...o }; });
});

// ---- your data
route('POST', '/api/progress', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  const rec = userdata.progress(prof.id, b);
  hub.toProfile(prof.id, 'progress', { k: b.k, rec }, ctx.conn);
  return rec || {};
});
route('POST', '/api/played', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  // (3.0.9: still the same title: its recommendations when it's over, a minute and a half after the last report. Each
  // report, once a minute for each person watching, had them all worked out again: 75,000 titles scored, and TMDB's 50
  // answers for what was watched read from disk.)
  const last = userdata.of(prof.id).data.history[0];
  const going = !!last && last.k === String(b.k) && Date.now() - last.at < 3 * 60e3;
  userdata.played(prof.id, b);
  recs.touch(prof.id, going ? 90e3 : 20e3);
  changed(ctx, prof, 'history');
  return { ok: true };
});
route('POST', '/api/toggle', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const { field, k, on } = await readObj(req);
  if (!['list', 'favs', 'hidden'].includes(field)) throw new HttpError(400, 'Unknown list');
  const v = userdata.toggle(prof.id, field, String(k), on);
  if (field !== 'favs') recs.touch(prof.id, 5000);
  hub.toProfile(prof.id, 'data', { field }, ctx.conn);
  return { on: v };
});
// Tell this profile's other devices that something changed, so they show it without a reload.
const changed = (ctx, prof, field) => hub.toProfile(prof.id, 'data', { field }, ctx.conn);
route('POST', '/api/rate', async (req, res, p, q, ctx) => { const prof = requireProfile(ctx); const { k, v } = await readObj(req); userdata.rate(prof.id, String(k), Number(v) || 0); recs.touch(prof.id, 3000); changed(ctx, prof, 'ratings'); return { ok: true }; });
route('POST', '/api/bookmarks', async (req, res, p, q, ctx) => { const prof = requireProfile(ctx); const r = userdata.addBookmark(prof.id, await readObj(req)); changed(ctx, prof, 'bookmarks'); return r; });
route('PUT', '/api/bookmarks/:id', async (req, res, p, q, ctx) => { const prof = requireProfile(ctx); const r = userdata.editBookmark(prof.id, p.id, (await readObj(req)).note); changed(ctx, prof, 'bookmarks'); return r; });
route('DELETE', '/api/bookmarks/:id', (req, res, p, q, ctx) => { const prof = requireProfile(ctx); userdata.removeBookmark(prof.id, p.id); changed(ctx, prof, 'bookmarks'); return { ok: true }; });
route('POST', '/api/reminders', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  const list = b.add || b.remove ? userdata.reminder(prof.id, b) : (userdata.setReminders(prof.id, b.list), null);
  changed(ctx, prof, 'reminders');
  return { ok: true, list };
});
route('POST', '/api/searches', async (req, res, p, q, ctx) => { userdata.addSearch(requireProfile(ctx).id, (await readObj(req)).q); return { ok: true }; });
route('DELETE', '/api/searches', (req, res, p, q, ctx) => { const prof = requireProfile(ctx); userdata.removeSearch(prof.id, q.get('q') || ''); changed(ctx, prof, 'searches'); return { ok: true }; });
route('POST', '/api/impressions', async (req, res, p, q, ctx) => { userdata.impressions(requireProfile(ctx).id, (await readObj(req)).keys); return { ok: true }; });
route('PUT', '/api/home', async (req, res, p, q, ctx) => { const prof = requireProfile(ctx); const r = userdata.setHome(prof.id, await readObj(req)); changed(ctx, prof, 'home'); return r; });
route('DELETE', '/api/history', (req, res, p, q, ctx) => { const prof = requireProfile(ctx); userdata.clearHistory(prof.id, q.get('k') || '', q.get('progress') === '1'); recs.touch(prof.id, 3000); changed(ctx, prof, 'history'); return { ok: true }; });

// ---- playback
function relayable(it, url) {
  if (!url) return true;
  if (p4.relayable(it, url)) return true;
  const hosts = new Set();
  const add = (u) => { try { hosts.add(new URL(u).host); } catch {} };
  add(it.u);
  for (const a of it.alts || []) add(a.u);
  if (it.cu && it.cu.source) add(it.cu.source);
  // (Only a web address on one of this item's own hosts: never a file, and an item without a host has none.)
  let h;
  try { const x = new URL(url); if (!/^https?:$/.test(x.protocol)) return false; h = x.host; } catch { return false; }
  return !!h && hosts.has(h);
}
route('POST', '/api/play/relay', async (req, res, p, q, ctx) => {
  const b = await readObj(req);
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  if (!b.url) requireCopy(ctx, it, Number.isInteger(b.alt) ? b.alt : -1);
  const src = inputOf(it, Number.isInteger(b.alt) ? b.alt : -1, b.url || '');
  if (!src || src.local) throw new HttpError(400, 'Nothing to relay');
  if (b.url && !relayable(it, b.url)) throw new HttpError(403, 'That address doesn’t belong to this channel');
  if (!isUrl(src.input)) throw new HttpError(400, 'Only web addresses can be relayed');
  await makeRoom(it, Number.isInteger(b.alt) ? b.alt : -1, ctx.conn);
  const hdr = { h: src.headers };
  const out = { url: proxy.sign(src.input, hdr) };
  if (b.check) await proxy.check(src.input, hdr);
  if (b.sniff) Object.assign(out, await proxy.sniff(src.input, hdr));
  // (A TV's own player: signed in the same answer, as for /api/play/session.)
  if (b.sign === true && requireProfile(ctx) && /^\/api\/proxy\b/.test(out.url)) out.signed = castSign(out.url, 24);
  return out;
});
// How can this viewer's browser get the stream straight from the provider? (see lib/reach.js)
route('POST', '/api/play/reach', async (req, res, p, q, ctx) => {
  const b = await readObj(req);
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  const alt = Number.isInteger(b.alt) ? b.alt : -1;
  if (!b.url) requireCopy(ctx, it, alt);
  choseCopy(ctx, it, alt);
  await makeRoom(it, alt, ctx.conn); // (a backup copy goes on to its provider from here: /api/play/sources made room for the first one)
  return reachOf(req, it, b, ctx.conn);
});
/**
 * How this device can reach a copy of a title itself: /api/play/reach, and — for the copy it puts first — in the same
 * answer as /api/play/sources (one trip to the server fewer before the video is asked for).
 */
async function reachOf(req, it, b, me = '') {
  if (b.url && !relayable(it, b.url)) throw new HttpError(403, 'That address doesn’t belong to this channel');
  const src = inputOf(it, Number.isInteger(b.alt) ? b.alt : -1, b.url || '', { raw: true });
  if (!src || src.local || !isUrl(src.input)) throw new HttpError(400, 'Not a web address');
  const origin = typeof b.origin === 'string' && /^https?:\/\/[^/]+$/.test(b.origin) ? b.origin : `${req.secure ? 'https' : 'http'}://${req.headers.host}`;
  if (b.forget) { reach.forget(src.input, origin); return { ok: true }; }
  const alt = Number.isInteger(b.alt) ? b.alt : -1;
  // Through the stream relay: the device fetches from the relay, which sends the headers the provider needs and lets
  // web pages read the answer — so it plays "directly" without this server or the provider's permission.
  if (relayOf.uses(srcList(it, alt))) {
    const a = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt] : { u: it.u, h: it.h };
    const raw = b.url || a.u;
    const headers = { ...(settings().userAgent ? { 'User-Agent': settings().userAgent } : {}), ...(a.h || {}) };
    let kind = kindOfUrl(raw) || (it.t === 'live' && xtreamHls(raw) ? 'ts' : '');
    // No telling from the name: ask (through this server's proxy) what it is.
    let info = null;
    if (!kind) { info = await reach.check(raw, { h: a.h || {} }, origin, '', { limit: lastFree(it, alt, me) ? 1 : connLimit(it, alt), formats: listFormats(it, alt), mixedOk: true }).catch(() => null); kind = (info && info.kind) || 'ts'; }
    const finite = it.t === 'movie' || it.t === 'episode' || it.t === 'catchup' || !!(info && info.finite);
    // Films and episodes (one file, not HLS): the relay fetches them whole onto its disk and plays them from there, so
    // seeking is instant and the provider connection is free again once it's all there (see relayFinished below).
    const whole = (it.t === 'movie' || it.t === 'episode') && relayOf.diskFor(it.t) && kind !== 'hls' ? { whole: true, k: it.k, alt, list: srcList(it, alt), len: it.d || 0 } : null;
    const out = { kind, finite, mse: true, url: relayOf.wrap(raw, headers, whole), blocked: '', split: false, splitUrl: '', relay: true, alt: null };
    // Xtream live channels in MPEG-TS are also served as HLS (better on phones and TVs): that through the relay too.
    const xh = it.t === 'live' && kind === 'ts' ? xtreamHls(raw) : '';
    if (xh) out.alt = { url: relayOf.wrap(xh, headers), mse: true, split: false };
    if (kind === 'ffmpeg' || kind === 'native') { const cx = (await copyCodecs(it, alt).catch(() => null)) || (kind === 'ffmpeg' && (it.t === 'movie' || it.t === 'episode') ? await sniffCodecs(it, alt, me) : null); if (cx) out.codecs = cx; }
    return out;
  }
  if (videoViaProxy(srcList(it, alt))) return { kind: '', url: src.input, blocked: 'proxy' };
  const out = await reach.check(src.input, { h: src.headers }, origin, typeof b.ua === 'string' ? b.ua.slice(0, 300) : '', { limit: lastFree(it, alt, me) ? 1 : connLimit(it, alt), formats: listFormats(it, alt), mixedOk: !!b.mixedOk });
  // Films and episodes: Chrome and Edge play many MKV files themselves when the codecs suit — the provider says which.
  if (out.kind === 'ffmpeg' || out.kind === 'native') {
    const cx = (await copyCodecs(it, alt).catch(() => null)) || (out.kind === 'ffmpeg' && (it.t === 'movie' || it.t === 'episode') && !out.blocked ? await sniffCodecs(it, alt, me) : null);
    if (cx) out.codecs = cx;
  }
  return out;
}
/** Which list a copy of an item comes from. */
function srcList(it, alt = -1) { return alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].l : it.src; }
/** A title's copies the admin hasn't hidden for playing something else (-1: the first; then its backups' numbers). */
function goodCopies(it) {
  const all = [-1, ...(it.alts || []).map((x, i) => i)];
  if (!badCopies.list.length) return all;
  return all.filter((alt) => !badCopies.has(srcList(it, alt), it.t, alt >= 0 ? it.alts[alt].u : it.u));
}
/**
 * Admin → Lists: for each list, its live channels, series and films once duplicates are combined, and how many of
 * those no other list has ([count, only here] each). Worked out in slices after a catalogue change; the last counts
 * are shown meanwhile.
 */
let listCounts = { version: null, by: null, pending: null };
function listCountsNow() {
  if (catalog && listCounts.version !== catalog.version && !listCounts.pending) {
    const items = catalog.items, v = catalog.version;
    listCounts.pending = (async () => {
      const by = {};
      const kind = { live: 'live', radio: 'live', movie: 'movie', show: 'show' };
      for (let i = 0; i < items.length; i++) {
        if ((i & 8191) === 0) await new Promise((r) => setImmediate(r));
        const it = items[i], t = kind[it.t];
        if (!t) continue;
        const ids = new Set();
        if (it.src) ids.add(it.src);
        for (const a of it.alts || []) if (a.l) ids.add(a.l);
        for (const x of it.xts || []) if (x && x.l) ids.add(x.l);
        for (const id of ids) {
          const c = by[id] || (by[id] = { live: [0, 0], show: [0, 0], movie: [0, 0] });
          c[t][0]++;
          if (ids.size === 1) c[t][1]++;
        }
      }
      if (items === catalog.items) listCounts.version = v;
      listCounts.by = by;
    })().catch((e) => log('List counts:', e.message)).finally(() => { listCounts.pending = null; });
  }
  return listCounts.by;
}
/** Streams the household is watching right now from each list (direct or through the server). */
/** Filled in by lib/routes-p12.js (the DVR): recordings running now, and "rec:<id>" items. */
const dvrHooks = { dvrConns: null, dvrItem: null, dvrOwnerOk: null };
// Live TV that other apps (Plex, Jellyfin… through the HDHomeRun tuner) are watching right now: set once the
// outputs exist (lib/routes-p4.js).
let otherAppConns = () => [];
/** Watching a channel through a conversion it shares with others (lib/media.js _join)? They take one connection together. */
function sharedConv(c) {
  if (!c.playing || !media.sessions.size) return '';
  for (const s of media.sessions.values()) if (s.conn && s.conn === c.id && s.k === c.playing.k && s.live && !s.exited && media.sharedWith(s)) return 'conv:' + s.dir;
  return '';
}
function listUsage() {
  // (Recordings running now, and other apps' tuner streams, hold a provider connection too.)
  const conns = [...hub.conns, ...(dvrHooks.dvrConns ? dvrHooks.dvrConns() : []), ...otherAppConns()];
  return usageOf(conns, { listOf: (k, alt) => { const it = catalog.get(k); return it ? srcList(it, alt) : ''; }, sharedPartyOf: (c) => (p2Hooks.sharedPartyOf && p2Hooks.sharedPartyOf(c)) || sharedConv(c), freed: relayFinished.freed, pooled: relayFinished.pooled });
}
/**
 * What this server holds of a provider's connections for something else than a stream being watched: lib/held.js. Those
 * counted among the viewers too, to be shown there (`bg`: subtitles being made or checked), aren't counted twice.
 */
const viewersOn = (lid) => (listUsage().get(lid) || []).filter((c) => !c.bg);
const usedOn = (lid) => viewersOn(lid).length + relayFinished.extra(lid);
const held = new Held({ used: usedOn, onNeed: (lid) => { if (p9Hooks.yield) p9Hooks.yield(lid); } });
/**
 * Is there one connection, at most, for this copy just now (for `me`, whose own stream there is about to end)? Then what
 * this server opens and closes just before the device's own — a look inside, a test of how it can be reached — is given
 * a moment to be let go of by the provider. (3.0.10: only on accounts of one. On an account of two with somebody
 * watching it's the same: the look had the second one, and the conversion or the device was refused right after it.)
 */
const lastFree = (it, alt, me = '') => {
  const n = connLimit(it, alt), lid = srcList(it, alt);
  return n === 1 || (n > 1 && n - viewersOn(lid).filter((c) => !onlyBy(c, me)).length - relayFinished.extra(lid) - held.count(lid) <= 1);
};
/**
 * The copy a device was told to play, or is starting: that's whose connection it's about to take. (3.0.10: until it
 * played — ten seconds, on a slow start — it was counted at its main copy's provider, whichever it was given: somebody
 * else was told that one was in use, and that the other one, with room for one, was free.)
 */
function choseCopy(ctx, it, alt) {
  const c = ctx.conn && hub.conn(ctx.conn);
  if (!c || !ctx.profile || c.pid !== ctx.profile.id) return;
  c.chose = { k: it.k, alt, at: Date.now() };
  if (c.playing && c.playing.k === it.k && !c.playing.said) c.playing.alt = alt;
}
const NO_ROOM = 'Every connection to this provider is in use right now, so this can’t be read beside what’s being watched.';
/**
 * Can nothing of this copy be read while somebody watches it? On an account of one, unless the stream relay keeps it
 * whole: then both read the relay's copy, fetched over one connection. (3.0.10: refused there too, so on a provider that
 * allows one connection a film's own subtitles and sound tracks were never offered when it played as it is.)
 */
const onlyOne = (it, alt, src) => oneConnection(it, alt) && !(src && src.whole && relayFinished.joins(it, alt));
/**
 * For what reads a title beside whoever watches it (lib/media.js, lib/textsubs.js, lib/picsubs.js), asked just before
 * it opens a connection, with how to stop it → what lets go of it again; or it's refused: there's no room.
 * (A film the stream relay keeps whole takes one connection however many read it: neither counted nor refused.)
 */
const beside = (it, alt, src, prof, kind) => (stop) => {
  if (src.local || (src.whole && relayFinished.joins(it, alt))) return () => {};
  const lid = srcList(it, alt), users = viewersOn(lid);
  // (Whoever asks is watching it: counted also before their device has said so.)
  const there = !prof || users.some((c) => (c.viewers || [c]).some((v) => v.pid === prof.id));
  if (!held.claim(lid, connLimit(it, alt), kind, users.length + relayFinished.extra(lid) + (there ? 0 : 1))) throw Object.assign(new HttpError(409, NO_ROOM), { busy: true });
  return held.take({ list: lid, kind, k: it.k, viewer: kind === 'subs', stop });
};
/**
 * Somebody (the connection `me`) is about to watch this copy: what's only read beside others stops when there isn't
 * room for all, and so does the conversion of a device that has gone without a word (its tab closed, its battery empty:
 * it's kept 45 seconds, in case). wait: the provider is given a moment to notice, as after any connection closed here.
 */
async function makeRoom(it, alt, me, { wait = true, said = false } = {}) { // (said: it's among those playing already)
  const lid = srcList(it, alt), limit = connLimit(it, alt);
  if (!lid) return;
  const joins = relayFinished.joins(it, alt);
  const used = viewersOn(lid).filter((c) => !onlyBy(c, me) && !(joins && c.relayShared)).length + relayFinished.extra(lid) + (said ? 0 : 1);
  // (A look inside this very title, begun when its page was opened: over in a second or two, and what a conversion
  // needs first. Stopped, it would be made all over again.)
  const look = limit > 0 && used + held.count(lid) > limit && held.of(lid).find((x) => x.kind === 'look' && x.k === it.k && x.over);
  if (look && wait) await Promise.race([look.over, new Promise((ok) => setTimeout(ok, 2500))]);
  let n = held.giveWay(lid, limit, used);
  if (Date.now() - (held.gave.get(lid) || 0) < 1000) n++; // (stopped a moment ago for this very start: as good as now)
  if (limit > 0) {
    let over = used + held.count(lid) - limit;
    for (const s of media.sessions.values()) {
      if (s.list !== lid || s.exited || s.cast || !s.conn || s.conn === me || hub.conn(s.conn) || Date.now() - s.lastAccess < 20e3) continue;
      if (++over > 0) { media.stopSession(s.id); n++; }
    }
  }
  if (n && wait) await new Promise((ok) => setTimeout(ok, 1200));
}
// Connections in use per provider, every minute (Admin → Statistics → Watching at once).
const concurrency = new Concurrency(D, {
  usage: () => listUsage(),
  lists: () => lists.all().filter((l) => l.type !== 'folder').map((l) => ({ id: l.id, name: l.name })),
  limitOf: (id) => { const l = lists.store.data.lists.find((x) => x.id === id); const m = measuredLimit(l, 'live'); if (m !== null) return m; const n = parseInt(l && l.account && l.account.maxConnections, 10); return n > 0 ? n : 0; },
  extra: (id) => relayFinished.extra(id),
});
/**
 * Films and episodes through the stream relay. Every 10 s (5 s while any play) the server asks the relay which it has
 * whole on its disk — their viewers no longer use a provider connection, so those don't count towards the list's limit
 * — and tells it what's still being played, so it stops fetching films nobody watches.
 *
 * A relay 5 also shares each provider account's connections between the films of that account: the server tells it
 * how many it may use (the account's limit, less what everyone else is watching from it — at least one), and the relay
 * switches between the films so that every viewer has 10 minutes ready. Together those films then count as one
 * connection here (lib/usage.js), so another film of the same account can start instead of being "busy". The times the
 * relay couldn't keep up are kept for Admin → Statistics.
 */
const relayFinished = (() => {
  let done = new Set(), busy = false, downloading = false, v5 = false, seq = 0, runs = new Map(), timer = null;
  let serving = new Set(); // films the relay is actually fetching or serving for someone (only those share its connections)
  // Just started (a restart): not every device has said what it's watching yet, so for a minute the relay keeps the
  // shares it had — it mustn't take a connection a live viewer is still using.
  const bootAt = Date.now();
  const isFilm = (pl) => {
    if (!pl || !pl.k) return null;
    const it = catalog.get(pl.k);
    const alt = Number.isInteger(pl.alt) ? pl.alt : -1;
    return it && (it.t === 'movie' || it.t === 'episode') && relayOf.uses(srcList(it, alt)) ? { it, alt } : null;
  };
  const playingIds = () => {
    const ids = new Set();
    const add = (pl) => { const f = isFilm(pl); if (f) ids.add(playId(pl.k, f.alt)); };
    for (const c of hub.conns) { add(c.playing); for (const t of c.multi || []) add(t); }
    return ids;
  };
  /** The connections each list's films may share: its limit less everyone else watching from it (at least 1). */
  const budgets = () => {
    const out = {};
    let use = null;
    for (const l of lists.all()) {
      if (l.type === 'folder' || !relayOf.uses(l.id)) continue;
      const ms = [measuredLimit(l, 'movie'), measuredLimit(l, 'episode')].filter((x) => x !== null);
      const lim = ms.length ? (ms.includes(0) ? Math.max(...ms) : Math.min(...ms)) : (parseInt(l.account && l.account.maxConnections, 10) || 0);
      if (!(lim > 0)) continue;
      if (!use) use = listUsage();
      // (And what this server reads there itself, an HLS film's download say. Not intros: those go through the relay's own copies.)
      const others = (use.get(l.id) || []).filter((c) => !c.relayShared && !c.bg).length + held.of(l.id).reduce((n, x) => n + (x.kind === 'intro' ? 0 : x.n), 0);
      out[acctId(l.id)] = Math.max(1, lim - others);
    }
    return out;
  };
  const poll = async () => {
    const r = relayOf.conf();
    if (busy || !r) { if (!r) { done = new Set(); runs = new Map(); } return; }
    const ids = playingIds();
    if (!ids.size && !downloading) { done = new Set(); runs = new Map(); return; }
    busy = true;
    try {
      const j = await relayDownloads(r.url, r.secret, [...ids], fetch, { budget: Date.now() - bootAt > 60000 ? budgets() : null, since: seq, full: true });
      if (!j) return;
      // (A relay 8 whose settings aren't the admin's — it restarted without its folder, or missed a change: sent again.)
      if (Number(j.version) >= 8 && j.cfg !== relayWire(r).tag && Date.now() - relayPushed.at > 60e3) relaySettingsPush().catch(() => {});
      const next = new Set();
      for (const f of j.films) if (f.done) for (const i of f.ids || []) next.add(i);
      done = next;
      downloading = j.films.some((f) => f.downloading);
      v5 = Number(j.version) >= 5;
      const sv = new Set();
      for (const f of j.films) if (f.readers > 0 || f.downloading) for (const i of f.ids || []) sv.add(i);
      serving = sv;
      if ((Number(j.seq) || 0) < seq) seq = 0; // (the relay started again: its numbering too)
      // Which list each account id is (the relay only knows the ids).
      const byAcct = new Map(lists.all().map((l) => [acctId(l.id), l.id]));
      runs = new Map();
      for (const [a, x] of Object.entries(j.accounts || {})) if (byAcct.has(a)) runs.set(byAcct.get(a), Number(x.runs) || 0);
      for (const e of j.strain) {
        if (e.seq <= seq) continue;
        const lid = byAcct.get(e.a) || '';
        // (Said once: after this server restarts, the relay sends all it still remembers again — hundreds of old
        // moments were logged as if they had just happened.)
        if (!concurrency.relayStrain(lid, e)) continue;
        log(`The stream relay couldn’t keep up${lid ? ' with ' + ((lists.all().find((l) => l.id === lid) || {}).name || 'a list') : ''}: ${e.viewers} watching, ${e.runs}${e.budget ? ' of ' + e.budget : ''} connections.`);
      }
      seq = Math.max(seq, j.seq || 0);
    } finally { busy = false; }
  };
  const tick = () => { timer = setTimeout(() => { poll().catch(() => {}).finally(tick); }, playingIds().size ? 5000 : 10000); timer.unref(); };
  tick();
  let poked = null;
  return {
    freed: (pl) => {
      if (!done.size || !pl || !pl.k) return false;
      return done.has(playId(pl.k, Number.isInteger(pl.alt) ? pl.alt : -1));
    },
    /**
     * A film the relay 5 fetches whole for this play (it shares the account's connections with the others) — going by
     * what the relay itself reports, so a film that plays some other way (HLS, through this server, a watch party)
     * still counts as a connection of its own.
     */
    pooled: (pl) => { if (!v5 || !isFilm(pl)) return false; return serving.has(playId(pl.k, Number.isInteger(pl.alt) ? pl.alt : -1)); },
    /** Whether a new film from this list would join the relay's shared connections (not an HLS one: those aren't whole). */
    joins: (it, alt) => {
      if (!v5 || !(it.t === 'movie' || it.t === 'episode') || !relayOf.uses(srcList(it, alt)) || !relayOf.diskFor(it.t)) return false;
      const u = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].u : it.u;
      return kindOfUrl(u) !== 'hls';
    },
    /** The relay is known to share an account's connections between its films (version 5 on). */
    shares: () => { v5 = true; },
    /** Connections the relay uses for a list beyond the one its films count as. */
    extra: (listId) => Math.max(0, (runs.get(listId) || 0) - 1),
    /** Something started or stopped: tell the relay soon (a live channel on the same account takes a connection). */
    poke: (now) => {
      if (!relayOf.conf()) return;
      if (now) { clearTimeout(poked); poked = null; poll().catch(() => {}); return; } // (someone is about to start: tell the relay at once)
      if (poked) return;
      poked = setTimeout(() => { poked = null; poll().catch(() => {}); }, 3000); poked.unref();
    },
  };
})();
/** Filled in by feature modules (lib/routes-p2.js): watch-party connection sharing. */
const p2Hooks = { sharedPartyOf: null, partyShareDefault: null };
/** Filled in by lib/routes-p9.js (channel health): each play's outcome, and which copy of a channel to try first. */
const p9Hooks = { played: null, rank: null, renamed: null };
/**
 * What's inside one copy of a film or episode — { v: 'h264', a: 'ac3', pix } — as its Xtream provider describes it
 * (episodes carry it from the series details; films ask get_vod_info once, cached for a week). null when unknown.
 */
const codecMemo = new Map();
// Matroska's names for what's inside (the track list is near the start of the file).
const MKV_V = [['V_MPEGH/ISO/HEVC', 'hevc'], ['V_MPEG4/ISO/AVC', 'h264'], ['V_AV1', 'av1'], ['V_VP9', 'vp9'], ['V_VP8', 'vp8'], ['V_MPEG2', 'mpeg2video'], ['V_MPEG4/ISO/', 'mpeg4']];
const MKV_A = [['A_EAC3', 'eac3'], ['A_AC3', 'ac3'], ['A_DTS', 'dts'], ['A_TRUEHD', 'truehd'], ['A_AAC', 'aac'], ['A_OPUS', 'opus'], ['A_VORBIS', 'vorbis'], ['A_FLAC', 'flac'], ['A_MPEG/L3', 'mp3'], ['A_MPEG/L2', 'mp2'], ['A_PCM', 'pcm']];
/** An MKV's picture and (first) sound codec from its first bytes: { v, a, pix: '' }, or null when they aren't there. */
function mkvCodecs(buf) {
  const s = buf.toString('latin1');
  const first = (list) => { let best = null; for (const [id, name] of list) { const i = s.indexOf(id); if (i >= 0 && (!best || i < best.i)) best = { i, name }; } return best ? best.name : ''; };
  const v = first(MKV_V);
  return v ? { v, a: first(MKV_A), pix: '' } : null;
}
/**
 * An MKV whose provider doesn't say what's inside (a playlist's episodes, most films): its first 256 KB are read —
 * through the stream relay when the list uses it — to see. Then a browser that plays such files itself (Chrome, Edge)
 * can play it straight from the relay instead of having it converted on this server. Remembered per address.
 */
async function sniffCodecs(it, alt = -1, me = '') {
  const src = inputOf(it, alt, '', { raw: true });
  if (!src || src.local || !isUrl(src.input) || !/\.(mkv|webm)(?:[?#]|$)/i.test(src.input)) return null;
  const key = 'sniff:' + src.input;
  if (codecMemo.has(key)) return codecMemo.get(key);
  const viaRelay = relayOf.uses(srcList(it, alt));
  const url = viaRelay ? relayOf.wrap(src.input, src.headers || {}) : src.input;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 6000);
  let cx = null, read = false;
  try {
    const r = await fetchAny(url, { headers: { ...(viaRelay ? {} : src.headers || {}), Range: 'bytes=0-262143' }, signal: ac.signal });
    if (r.ok && r.body) {
      const parts = [];
      let n = 0;
      for await (const c of r.body) { parts.push(Buffer.from(c)); n += c.length; if (n >= 262144) break; }
      cx = mkvCodecs(Buffer.concat(parts));
      read = n >= 65536;
    }
  } catch {} finally { clearTimeout(timer); ac.abort(); }
  // (Not remembered when it couldn't be read — the account busy, say: asked again next time.)
  if (codecMemo.size > 5000) codecMemo.clear();
  if (cx || read) codecMemo.set(key, cx);
  // (A one-connection account: give the provider a moment to free that connection before the device opens its own.)
  if (cx && lastFree(it, alt, me)) await new Promise((ok) => setTimeout(ok, 1200));
  return cx;
}
async function copyCodecs(it, alt = -1) {
  const a = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt] : null;
  if (it.t === 'episode') return (a ? a.cx : it.cx) || null;
  const ref = copyVodRef(it, alt);
  if (!ref) return null;
  const key = `${ref.lid}:${ref.id}`;
  if (codecMemo.has(key)) return codecMemo.get(key);
  const info = await vodInfo(ref.lid, ref.id);
  const v = (info && info.video) || {}, au = (info && info.audio) || {};
  const cx = v.codec_name ? { v: String(v.codec_name).toLowerCase(), a: String(au.codec_name || '').toLowerCase(), pix: String(v.pix_fmt || '') } : null;
  if (cx && v.color_transfer) cx.tr = String(v.color_transfer).slice(0, 20); // (HDR or not, when the provider says)
  if (codecMemo.size > 5000) codecMemo.clear();
  codecMemo.set(key, cx);
  return cx;
}
// ---- each copy's length against TMDB's: which copies are the film its details are for (lib/copyfit.js)
const copyLens = new CopyFit.CopyLens(D);
/** How close a copy's length must be to TMDB's to count as the same film (Admin → Recommendations; seconds). */
const lenTol = () => Math.min(10, Math.max(1, Number(settings().lengthTolerance) || 2)) * 60;
const copyUrl = (it, alt) => (alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt].u : it.u);
/** A film copy's place at its provider, when that's an Xtream list (whose film info says how long the file runs). */
function copyVodRef(it, alt = -1) {
  if (!it || it.t !== 'movie') return null;
  const a = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt] : null;
  const m = /\/movie\/[^/]+\/[^/]+\/(\d+)\.\w+(?:\?|$)/.exec(copyUrl(it, alt) || '');
  // (The title's provider details are the main copy's only when they're from its list: a copy merged in fills in the
  // details of a main copy that has none — catalog _merge — and that copy's length was then taken for the main one's,
  // so a main copy of unknown length could be scored, and split off, as the other copy's film.)
  const own = it.xt && it.xt.l === it.src ? it.xt : null;
  const lid = a ? a.l : (own && own.l) || it.src;
  const id = a ? m && m[1] : (own && own.id) || (m && m[1]);
  const l = lid && lists.all().find((x) => x.id === lid);
  return id && l && l.type === 'xtream' ? { lid, id: String(id) } : null;
}
/** A film's info from its provider (saved for a week): one request at a time for the same copy, whoever asks. */
const vodAsking = new Map();
function vodInfo(lid, id) {
  const k = `${lid}:${id}`;
  let p = vodAsking.get(k);
  if (!p) { p = lists.xtVod(lid, id).finally(() => vodAsking.delete(k)); vodAsking.set(k, p); }
  return p;
}
/** The TMDB details a film's copies are measured against — only once they're for its current match. */
function matchMeta(it) {
  const m = tmdb.meta.data.m[it.k], mt = tmdb.map.data.m[it.k];
  return m && mt && mt.id && String(m.tmdb) === String(mt.id) ? m : null;
}
/**
 * What's known about one copy, without asking its provider: how long it runs (as a player saw it, or as its provider
 * says), against TMDB's length; the TMDB number and year the provider gives it; whether its cast is TMDB's.
 * → { alt, len, real (seen playing), cls, tmdb, y, castV, s (lower: likelier the film; WRONG and over: something else) }
 */
function copyFacts(it, alt, m = matchMeta(it)) {
  const ref = copyVodRef(it, alt);
  const pf = (ref && lists.xtVodFacts(ref.lid, ref.id, CopyFit.factsOf)) || { len: 0, tmdb: 0, y: 0, cast: '', dir: '' };
  const copy = copyId(srcList(it, alt), it.t, copyUrl(it, alt));
  const real = copyLens.get(copy);
  const tm = it.t === 'movie' ? m : null;
  // (A provider's length of whole minutes that is TMDB's running time to the second is TMDB's, not the file's.)
  const copied = !real && pf.whole && tm && tm.d > 0 && Math.abs(pf.len - tm.d) < 1;
  const len = real || (copied ? 0 : pf.len);
  const a = alt >= 0 && it.alts ? it.alts[alt] : null;
  const f = {
    alt, copy, cast: pf.cast || '', dir: pf.dir || '', len, real: !!real, cls: tm ? CopyFit.classify(len, tm.d, lenTol()) : '', tmdb: pf.tmdb, y: pf.y,
    castV: tm && pf.cast && tm.cast ? castVerdict(pf.cast, String(tm.cast).split(/\s*,\s*/)) : '',
    dirV: tm && pf.dir && tm.dir ? dirVerdict(pf.dir, String(tm.dir).split(/\s*,\s*/)) : '',
    // What the file is like: its picture size, HDR, sound and its language, and whether it's a rough copy (filmed in a
    // cinema…): by the catalogue's reading of its name, or its provider's name for it.
    size: CopyFit.sizeOf(pf.w, pf.h), h: pf.h || 0, hdr: !!pf.hdr, vc: pf.vc || '', ch: pf.ch || 0, al: pf.al || '',
    rough: (a ? a.cam : it.cam) ? (pf.rough || 'CAM') : (pf.rough || ''), d3: !!(a ? a.d3 : it.d3),
  };
  f.s = CopyFit.copyScore(f, tm ? { id: tm.tmdb, y: tm.y } : null);
  return f;
}
/**
 * Asks the providers for the film info of a title's copies they haven't been asked about: one request at a time per
 * provider list, the lists at once. Waits at most ms (the rest carry on, for next time).
 */
function surveyCopies(it, ms = 8000) {
  if (!it || it.t !== 'movie') return Promise.resolve();
  const by = new Map();
  for (const alt of goodCopies(it)) {
    const r = copyVodRef(it, alt);
    if (r && !lists.xtVodCached(r.lid, r.id)) (by.get(r.lid) || by.set(r.lid, []).get(r.lid)).push(r);
  }
  if (!by.size) return Promise.resolve();
  const work = Promise.all([...by.values()].map(async (rs) => { for (const r of rs.slice(0, 40)) await vodInfo(r.lid, r.id).catch(() => null); }));
  return Promise.race([work, new Promise((ok) => { const t = setTimeout(ok, ms); if (t.unref) t.unref(); })]);
}

/**
 * How well this browser can play one copy straight from the provider: 0 as it is, 1 probably as it is (an MKV
 * Chrome/Edge plays, MPEG-TS), 2 by converting it in the browser, 3 only by converting on the server, 4 only by
 * re-encoding the picture there.
 * caps: what the browser said it can do { mkv, hevc, vp9, av1, ac3, eac3, mb }.
 */
function playScore(url, cx, caps, size) {
  const n = playScore1(url, cx, caps);
  // (3 — by converting on the server — is two things: passing the picture on with its sound converted, many times faster
  // than it plays, and re-encoding the picture, which for 4K HEVC most computers can't do as fast as it plays. As one
  // and the same, the bigger picture won: a console without HEVC got the 4K copy, re-encoded, instead of the 1080p one
  // passed on as it is — and "It didn't start in time", 30 s later. A 4K copy whose format isn't known counts as HEVC
  // there: nearly all are. 3.0.9)
  if (n !== 3) return n;
  const reenc = cx ? !((cx.v === 'h264' && !/10|12|422|444/.test(cx.pix || '')) || caps[cx.v]) : false;
  return reenc || (size === '4K' && !caps.hevc) ? 4 : 3;
}
function playScore1(url, cx, caps) {
  const ext = (((url || '').split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i) || [])[1] || '').toLowerCase();
  const vOk = !cx || (cx.v === 'h264' && !/10|12|422|444/.test(cx.pix || '')) || (cx.v === 'hevc' && caps.hevc) || (cx.v === 'vp9' && caps.vp9) || (cx.v === 'av1' && caps.av1);
  const aOk = !cx || !cx.a || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(cx.a) || (cx.a === 'ac3' && caps.ac3) || (cx.a === 'eac3' && caps.eac3);
  const mbAudio = cx && ['ac3', 'eac3', 'flac', 'aac', 'mp3', 'opus', 'vorbis'].includes(cx.a); // what the browser can convert
  if (/^(mp4|m4v|mov|webm|m3u8)$/.test(ext)) return vOk && aOk ? 0 : vOk && caps.mb && mbAudio ? 2 : 3;
  if (ext === 'mkv') {
    if (!cx) return caps.mkv ? 1 : caps.mb ? 2 : 3;
    if (vOk && aOk && caps.mkv) return 1;
    return vOk && caps.mb && mbAudio ? 2 : 3;
  }
  if (ext === 'ts' || !ext) return cx && !aOk ? (caps.mb && mbAudio ? 2 : 3) : 1;
  return 3; // AVI, WMV…
}

/**
 * Which copy of a title to play first: copies whose provider has a free connection, and that this page can play
 * straight from the provider (an https page can't play http streams directly). When every copy's provider is busy
 * with someone in the household, say who — so the viewer can take over or wait.
 */
// ---- a title's copies as people see them: how big the picture is, whether it's a rough copy (filmed in a cinema…),
// its sound and language, and whether it runs as long as the film — for choosing one (the title page's "Sources" and
// the player's Source menu).
const SIZE_RANK = { SD: 1, '720p': 2, '1080p': 3, '4K': 4 };
/** The languages a profile watches in (its own, or the admin's default for profiles), or null: all of them. */
const viewerLangs = (prof) => { const l = prof && Array.isArray(prof.langs) ? prof.langs : (settings().defaultLangs || []); return l.length ? new Set(l) : null; };
/** Whether a profile sees what has no language label (its own choice, or the admin's default). */
const viewerUnknown = (prof) => (prof && typeof prof.unknownLang === 'boolean' ? prof.unknownLang : settings().showUnknownLang !== false);
/**
 * Is this copy of a film or episode in one of the profile's languages (lib/copyfit.js langOk)? Its provider's word
 * for its sound first, else its own label — not the title's: multi-language and unlabelled copies are put in with a
 * household's titles as backups, and were offered to every profile that could see the title.
 */
function copyAllowed(prof, it, alt, f) {
  const langs = viewerLangs(prof);
  if (!langs || !it || (it.t !== 'movie' && it.t !== 'episode')) return true;
  const a = alt >= 0 && it.alts ? it.alts[alt] : null;
  const label = a ? (a.lg || it.lg) : (it.mlg || it.lg);
  const audio = it.t === 'movie' ? (f || copyFacts(it, alt)).al : '';
  return CopyFit.langOk(label, audio, langs, viewerUnknown(prof), L);
}
/** A title's copies this profile is offered: the admin's hidden ones out (goodCopies), and those in other languages. */
const copiesFor = (prof, it) => goodCopies(it).filter((alt) => copyAllowed(prof, it, alt));
// A device stores only list IDs. Offer names from the viewer's catalogue, without inspecting any streams.
route('GET', '/api/library-sources', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const found = new Set(), active = lists.all().filter((l) => l.enabled !== false);
  const locked = overrides.hasLocks && !overrides.allowed(ctx);
  for (const it of catalog.items) {
    if (found.size === active.length) break;
    if (it.t !== 'movie' && it.t !== 'episode' && it.t !== 'show') continue;
    if (found.has(it.src) && !it.alts && !it.xts) continue;
    if (!catalog.visible(prof, it.k) || (locked && overrides.isLocked(it, (x) => catalog.get(x)))) continue;
    for (const alt of copiesFor(prof, it)) found.add(srcList(it, alt));
    if (it.t === 'show') for (const x of it.xts || []) if (x.l) found.add(x.l);
  }
  return { lists: active.filter((l) => found.has(l.id)).map((l) => ({ id: l.id, name: l.name, local: l.type === 'folder' })) };
});

// Keep the first viable copy from the chosen list ahead of quality-based tie breakers.
function preferSource(it, prefer, alt) {
  return prefer && srcList(it, alt) === prefer ? -1 : 0;
}
const copyLook = (f) => (f ? { size: f.size || '', hdr: !!f.hdr, rough: f.rough || '', vc: f.vc || '', ch: f.ch || 0, al: f.al || '', len: f.len || 0, cls: f.cls || '', wrong: f.s >= CopyFit.WRONG } : {});
/** A copy asked for by number that the profile isn't offered: refused (the player goes on to the next). */
function requireCopy(ctx, it, alt) {
  if (it && ctx && ctx.profile && !copyAllowed(ctx.profile, it, alt)) throw new HttpError(403, 'That copy isn’t in your languages (Settings → You → Languages).');
}
route('GET', '/api/title/:k/sources', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const it = await itemAsync(ctx, p.k, q.get('sk') || '');
  // A channel's copies: the picture its name on that list says, and the list — in the order they're tried. (3.0.10: the
  // player's menu could only say "Main copy", "Copy 2", "Copy 3": which was the 4K one, or the other provider's?)
  if (it && it.t === 'live') {
    const cs = copiesFor(prof, it), hc = p9Hooks.rank ? p9Hooks.rank(it) : null;
    cs.sort((x, y) => (hc ? hc(x) - hc(y) : 0) || (copyFailed(it, x) - copyFailed(it, y)) || (slowList(srcList(it, x)) - slowList(srcList(it, y))) || (x - y));
    return { d: 0, sources: cs.map((alt) => { const lid = srcList(it, alt), l = lid && lists.all().find((x) => x.id === lid); return { alt, name: (l && l.name) || '', size: (alt >= 0 ? it.alts[alt].pq : it.pq) || '' }; }) };
  }
  if (!it || (it.t !== 'movie' && it.t !== 'episode')) throw new HttpError(404, 'Not found');
  let copies = goodCopies(it);
  // (Copies its providers haven't been asked about: asked now, a few seconds at most — as playing would.)
  if (it.t === 'movie' && copies.length > 1 && q.get('ask') !== '0') await surveyCopies(it, 2500).catch(() => {});
  const mm = matchMeta(it);
  // (Only the copies in this profile's languages: the others aren't for it at all.)
  const rows = copies.map((alt) => ({ alt, f: copyFacts(it, alt, mm) })).filter((x) => copyAllowed(prof, it, x.alt, x.f)).map(({ alt, f }) => {
    const lid = srcList(it, alt), l = lid && lists.all().find((x) => x.id === lid);
    return { alt, name: (l && l.name) || '', ...copyLook(f), s: f.s, d3: f.d3 };
  });
  copies = rows.map((r) => r.alt);
  const hr = p9Hooks.rank ? p9Hooks.rank(it) : null;
  const rank = (x) => preferSource(it, q.get('prefer'), x.alt);
  rows.sort((x, y) => (x.wrong - y.wrong) || (rank(x) - rank(y)) || (!!x.rough - !!y.rough) || (x.d3 - y.d3) || (hr ? hr(x.alt) - hr(y.alt) : 0) || (slowList(srcList(it, x.alt)) - slowList(srcList(it, y.alt))) || (Math.round(x.s * 2) - Math.round(y.s * 2)) || ((SIZE_RANK[y.size] || 0) - (SIZE_RANK[x.size] || 0)) || (copies.indexOf(x.alt) - copies.indexOf(y.alt)));
  return { d: mm && mm.d ? mm.d : 0, sources: rows.map((r) => { delete r.s; delete r.d3; return r; }) };
});
route('POST', '/api/play/sources', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  const https = /^https:/i.test(String(b.origin || ''));
  const use = listUsage();
  const out = [];
  // (Not a copy the admin hid because it plays something else: lib/badcopies.js. Nor one in a language this profile
  // doesn't watch in — copyAllowed.)
  const good = goodCopies(it);
  if (!good.length) throw new HttpError(410, 'This was taken off: what the provider has under this name plays something else.');
  const copies = good.filter((alt) => copyAllowed(prof, it, alt));
  if (!copies.length) throw new HttpError(410, 'There’s no copy of this in your languages (Settings → You → Languages).');
  // Films and episodes: also what each copy's file is like, so the one this browser plays as it is goes first
  // (the same episode is often an MP4 on one provider and an MKV with Dolby sound on another).
  const caps = b.caps && typeof b.caps === 'object' ? b.caps : null;
  const vodItem = it.t === 'movie' || it.t === 'episode';
  const rank = (x) => preferSource(it, vodItem && b.prefer, x.alt);
  // (And how long each copy of a film runs, from its provider's info, while that's asked for anyway: the copies that
  // run as long as TMDB's entry go first — the others are likely another film, another cut, or a trailer.)
  const survey = it.t === 'movie' && copies.length > 1 ? surveyCopies(it, 2500).catch(() => {}) : null;
  const cxs = caps && vodItem && copies.length > 1
    ? await Promise.race([Promise.all(copies.map((alt) => copyCodecs(it, alt).catch(() => null))), new Promise((r) => setTimeout(() => r(copies.map(() => null)), 2500))])
    : copies.map(() => null);
  // Priority profiles: when a provider has no free connection, a priority viewer takes one from someone on a standard
  // profile (their player stops and says who needed it). Standard viewers can't take one from a priority viewer.
  if (survey) await survey;
  const mm = matchMeta(it);
  const facts = new Map(copies.map((alt) => [alt, copyFacts(it, alt, mm)]));
  const mePri = !!prof.priority;
  // (The films the stream relay shares connections for count as one entry: its plays are in `viewers`.)
  // (So are those of a watch party, and of a channel converted once for several: lib/usage.js.)
  const members = (c) => c.viewers || [c];
  const isPri = (c) => members(c).some((v) => !!(accounts.profile(v.pid) || {}).priority);
  const mineOnly = (c) => onlyBy(c, ctx.conn);
  for (const alt of copies) {
    const lid = srcList(it, alt);
    const l = lid && lists.all().find((x) => x.id === lid);
    const url = alt >= 0 ? it.alts[alt].u : it.u;
    const limit = connLimit(it, alt);
    const joins = relayFinished.joins(it, alt); // (a film the relay shares connections for: the others don't hold it up)
    const users = (use.get(lid) || []).filter((c) => !c.bg && !mineOnly(c) && !(joins && c.relayShared)); // (this device's multiview tiles do count)
    let busy = limit > 0 && users.length >= limit;
    const who = (c) => ({ conn: c.id, pid: c.pid, name: (accounts.profile(c.pid) || {}).name || '', device: c.deviceName, n: c.playing.n, k: c.playing.k, tile: !!c.tile, mine: c.pid === prof.id, priority: isPri(c) });
    // (Taking the relay's shared connection back means stopping every film on it.)
    const whoAll = (c) => members(c).map((v) => who({ ...c, id: v.id, pid: v.pid, tile: v.tile, deviceName: v.deviceName || c.deviceName, viewers: null, relayShared: false }));
    let bump = [], locked = false;
    if (busy) {
      const need = users.length - limit + 1;
      // Your own other devices first, then whoever started watching most recently.
      // (A recording is never bumped.)
      const ownAll = (c) => members(c).every((v) => v.pid === prof.id);
      const standard = users.filter((c) => !c.rec && !isPri(c) && !ownAll(c));
      const own = users.filter((c) => !c.rec && ownAll(c));
      if (mePri && own.length + standard.length >= need) {
        bump = [].concat(...[...own, ...standard.slice().sort((p1, p2) => (p2.playing.at || 0) - (p1.playing.at || 0))].slice(0, need).map(whoAll));
        busy = false;
      } else if (!mePri) {
        // Taking over is only possible from standard viewers (or yourself).
        locked = users.filter((c) => !c.rec && (!isPri(c) || ownAll(c))).length < need;
      }
    }
    const mixed = https && /^http:/i.test(url || '') && !b.mixedOk;
    out.push({
      alt, list: lid || '', name: (l && l.name) || '', limit, busy, mixed, proxy: videoViaProxy(lid),
      fmt: caps && vodItem ? playScore(url, cxs[copies.indexOf(alt)], caps, copyLook(facts.get(alt)).size) : 0,
      // (Each of those sharing one: "Take over" stops all of them, or the connection isn't free.)
      by: busy || bump.length ? [].concat(...users.map((c) => (c.relayShared ? who(c) : whoAll(c)))) : [],
      bump, locked,
      // (A download would have to stop for it: after a copy with a connection really free.)
      dl: limit > 0 && !busy && held.of(lid).some((x) => x.kind === 'download') && users.length + 1 + held.of(lid).reduce((n, x) => n + (x.kind === 'download' ? x.n : 0), 0) > limit ? 1 : 0,
      fit: (({ cls, len, s: sc }) => ({ cls, len, s: sc }))(facts.get(alt)),
      q: copyLook(facts.get(alt)),
    });
  }
  // Free first (a copy that needs someone bumped after a truly free one); copies that are likely something else (their
  // length far from TMDB's, a 2-minute clip) after the rest; then the admin's preferred backup and copies that work
  // (channel health) and quick providers; then the copies closest to TMDB's length (and whose provider's TMDB number
  // and cast agree); then ones this page can play directly; then the list order.
  const hr = p9Hooks.rank ? p9Hooks.rank(it) : null;
  // (A rough copy — filmed in a cinema — after every proper one; among copies otherwise alike, the bigger picture.)
  const wrong = (x) => (x.fit.s >= CopyFit.WRONG ? 1 : 0), fitRank = (x) => Math.round(x.fit.s * 2);
  const gone = (x) => (copyFailed(it, x.alt) ? 1 : 0);
  const in3d = (x) => (facts.get(x.alt).d3 ? 1 : 0); // (3.0.10: after the flat ones, as they're often the biggest)
  const rough = (x) => (x.q.rough ? 1 : 0), big = (x) => -(SIZE_RANK[x.q.size] || 0);
  const order = out.slice().sort((x, y) => (x.busy - y.busy) || (!!x.bump.length - !!y.bump.length) || (x.dl - y.dl) || (wrong(x) - wrong(y)) || (rank(x) - rank(y)) || (rough(x) - rough(y)) || (in3d(x) - in3d(y)) || (hr ? hr(x.alt) - hr(y.alt) : 0) || (gone(x) - gone(y)) || (slowList(x.list) - slowList(y.list)) || (fitRank(x) - fitRank(y)) || (x.mixed - y.mixed) || (x.proxy - y.proxy) || (x.fmt - y.fmt) || (big(x) - big(y)) || (copies.indexOf(x.alt) - copies.indexOf(y.alt)));
  const allBusy = out.every((x) => x.busy);
  // About to start on an account whose films the relay shares: it hears about the new viewer now, not in a few seconds.
  if (!allBusy && out.some((x) => !x.busy && (use.get(x.list) || []).some((c) => c.relayShared))) relayFinished.poke(true);
  if (allBusy && out.length) concurrency.turnedAway(ctx.sess.id + '|' + it.k, out.map((x) => x.list)); // (Statistics: turned away)
  if (!allBusy && order.length) choseCopy(ctx, it, order[0].alt);
  if (!allBusy && order.length && !order[0].bump.length) await makeRoom(it, order[0].alt, ctx.conn);
  // (b.reach: the device also wants to know how it can reach the copy that goes first — saves asking separately.)
  let first = null;
  if (b.reach && typeof b.reach === 'object' && order.length && !allBusy && !order[0].bump.length && it.t !== 'catchup') {
    const alt = order[0].alt;
    const asked = Date.now();
    const info = await reachOf(req, it, { alt, origin: b.origin, ua: b.reach.ua, mixedOk: b.mixedOk }, ctx.conn).catch(() => null);
    // (No answer in its 12 seconds: said so, or the device asked the same again and waited another 12 for it. 3.0.10)
    if (info || Date.now() - asked > 5000) first = { alt, info };
  }
  return { sources: order, allBusy, directAddress: settings().directAddress || '', reach: first };
});
/**
 * Smart failover (Admin → Playback): which copies of a title work right now, tried all at once instead of one after
 * another (each taking up to a minute to give up). Each copy's provider is asked briefly — through the stream relay when
 * its list uses it: an HLS playlist and its newest segment, or a stream's first bytes. Only one copy per provider
 * account at a time, and none on an account with no free connection (this device's own failing stream doesn't count).
 * { order: [{ alt, ok, ms, err, busy, untested }] }: working ones first, quickest first.
 */
const { probe: probeCopy } = require('./lib/health');
/**
 * How quickly each list's provider has been answering lately: from the looks smart failover takes (/api/play/race)
 * and from how long plays took to start (/api/stats/play). /api/play/sources puts a copy on a provider that's been
 * very slow (over 8 seconds) or didn't answer when looked at in the last ten minutes after the others (failed plays
 * are Channel health's to rank, as the admin set it) — so it isn't the one
 * tried first, which was where the 30–60 second starts came from.
 */
const listSpeed = new Map(); // list id → { ms (smoothed), failAt, slowAt }
function noteSpeed(lid, ms, ok) {
  if (!lid) return;
  const s = listSpeed.get(lid) || { ms: 0, failAt: 0 };
  if (!ok) s.failAt = Date.now();
  else { s.ms = s.ms ? s.ms * 0.6 + ms * 0.4 : ms; if (ms < 5000) s.failAt = 0; }
  listSpeed.set(lid, s);
}
/**
 * A player gave up on a copy from this list because it hadn't started after 9 seconds while another copy answered
 * quickly (given: true), or a video from it started (ms). Its copies go after the others' for six hours, or until one
 * of its videos starts in under 8 seconds — a quick look at it (the race) can't tell: such a list often answers at
 * once and then sends the video slowly, and the copy being played is never looked at on a one-connection account.
 */
function noteStart(lid, ms, given) {
  if (!lid) return;
  const s = listSpeed.get(lid) || { ms: 0, failAt: 0 };
  if (given) s.slowAt = Date.now();
  else if (ms > 0 && ms < 8000) s.slowAt = 0;
  listSpeed.set(lid, s);
}
/**
 * A copy that its provider, looked at for the player's failover, said at once it hasn't got: after the title's others for
 * ten minutes, or until it plays. (3.0.10: it counted against the whole provider — every other channel of it was then
 * played from another list for ten minutes, and zapping through one dead channel was enough. A copy only a player says
 * failed is Channel health's to rank, as the admin set it.)
 */
const copyFails = new Map(); // address → when
const noteCopy = (it, alt, ok) => {
  const u = copyUrl(it, alt);
  if (!u) return;
  copyFails.delete(u);
  if (!ok) { copyFails.set(u, Date.now()); if (copyFails.size > 2000) copyFails.delete(copyFails.keys().next().value); }
};
const copyFailed = (it, alt) => Date.now() - (copyFails.get(copyUrl(it, alt)) || 0) < 600e3;
/** What a "no" from the provider says about that one address only (not the account, its limits, or the provider itself). */
const goneCode = (c) => c >= 400 && c < 500 && ![401, 403, 407, 408, 425, 429, 451].includes(c) && !(c >= 456 && c <= 470);
const slowList = (lid) => { const s = lid && listSpeed.get(lid); return !!s && ((s.failAt && Date.now() - s.failAt < 600e3) || (s.slowAt && Date.now() - s.slowAt < 6 * 3600e3) || s.ms > 8000); };
route('POST', '/api/play/race', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  if (settings().smartFailover === false) return { order: [] };
  const b = await readObj(req);
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  const skip = new Set((Array.isArray(b.exclude) ? b.exclude : []).map(Number));
  // (current: the copy this device is trying right now — looked at too when its account has room for one more.)
  const current = Number.isInteger(b.current) ? b.current : null;
  const curList = current !== null ? srcList(it, current) : null;
  const copies = copiesFor(prof, it).filter((a) => !skip.has(a));
  const use = listUsage();
  const others = (lid) => (use.get(lid) || []).filter((c) => !c.bg && !(c.relayShared ? c.viewers.every((v) => v.id === ctx.conn) : c.viewers ? onlyBy(c, ctx.conn) : c.id === ctx.conn));
  const out = [], tasks = [], lists = new Set();
  // (Answered 1.5 seconds after the first copy that works, not when the slowest has given up — up to 8 s: a copy still
  // silent by then is "slow to answer", which the player treats as not working.)
  const t0 = Date.now(), asked = new Set();
  let done = false, firstOk;
  const someOk = new Promise((ok) => { firstOk = ok; });
  for (const alt of copies) {
    const a = alt >= 0 ? it.alts[alt] : { u: it.u, h: it.h, l: it.src };
    const lid = srcList(it, alt);
    if (!a || !/^https?:\/\//i.test(a.u || '')) { out.push({ alt, untested: true }); continue; }
    const limit = connLimit(it, alt);
    // (The copy this device is starting holds — or is about to hold — one of its account's connections: that counts
    // for every copy on the same account, not only for itself.)
    if (limit > 0 && others(lid).length + (lid === curList ? 1 : 0) >= limit) { out.push({ alt, busy: true }); continue; }
    // (Only what's read beside others is in the way — lib/held.js: not looked at, but it can play; there's room made below.)
    if (limit > 0 && others(lid).length + held.count(lid) + (lid === curList ? 1 : 0) >= limit) { out.push({ alt, untested: true }); continue; }
    // (One look per account at a time, at most six at once: the rest stay untested.)
    if (lists.has(lid) || tasks.length >= 6) { out.push({ alt, untested: true }); continue; }
    lists.add(lid);
    const h = proxy.headers({ h: a.h || {} });
    const via = viaRelay(a.u, h, lid);
    asked.add(alt);
    tasks.push(probeCopy(via ? via.url : a.u, via ? via.headers : h, { fetch: fetchAny, timeout: 8000 }).then((r) => {
      const e = { alt, ok: !!r.ok, ms: r.ms || 0, err: r.ok ? '' : r.err || 'No answer', list: lid };
      // (The stream relay itself not answering says nothing about the provider or the channel.)
      const ours = !!(via && r.unreached);
      if (!ours) { const gone = !r.ok && goneCode(r.code); noteSpeed(lid, e.ms, e.ok || gone); if (e.ok || gone) noteCopy(it, alt, e.ok); }
      if (!ours && p9Hooks.probed) { try { p9Hooks.probed(it, alt, r); } catch {} }
      if (e.ok) firstOk();
      if (!done) { out.push(e); asked.delete(alt); }
      return e;
    }));
  }
  await Promise.race([Promise.all(tasks), someOk.then(() => new Promise((ok) => setTimeout(ok, 1500)))]);
  done = true;
  for (const alt of asked) out.push({ alt, ok: false, ms: Date.now() - t0, err: 'Slow to answer', slow: true });
  const rank = (e) => (e.ok ? 0 : e.untested ? 1 : e.busy ? 2 : 3);
  // (Of those that answer, a copy that's likely something else — its length far from TMDB's — after the rest.)
  const mm = matchMeta(it);
  const wrong = (e) => (copyFacts(it, e.alt, mm).s >= CopyFit.WRONG ? 1 : 0);
  out.sort((x, y) => rank(x) - rank(y) || wrong(x) - wrong(y) || (x.ms || 0) - (y.ms || 0));
  if (out[0] && !out[0].busy && out[0].alt !== current) await makeRoom(it, out[0].alt, ctx.conn);
  // (A one-connection account: give the provider a moment to let the look's connection go before the device opens its own.)
  if (out[0] && out[0].ok && lastFree(it, out[0].alt, ctx.conn)) await new Promise((ok) => setTimeout(ok, 1200));
  return { order: out.map(({ list, ...e }) => e) };
});
// A player says how long a copy really runs (a film or an episode, once it has started): it counts for more than the
// provider's word when copies are put in order, and in the TMDB checks.
route('POST', '/api/play/length', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const b = await readObj(req);
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  if (it.t !== 'movie' && it.t !== 'episode') return { ok: false };
  const alt = Number.isInteger(b.alt) && b.alt >= -1 && b.alt < ((it.alts || []).length) ? b.alt : -1;
  const d = Number(b.d);
  return { ok: copyLens.set(copyId(srcList(it, alt), it.t, copyUrl(it, alt)), d) };
});
/**
 * Does a title fit its TMDB details? Its title page asks, and says so when they may be another film's or series': none
 * of its copies runs as long as TMDB's entry (within the admin's minutes), the provider's cast isn't TMDB's, or it's
 * another name from another year. Asks the providers about copies not looked at yet (at most 8 s).
 * → { level: 'ok' | 'warn' | '', reasons, tmdb: { title, y, d }, copies: [{ alt, len, cls }], tol (minutes) }
 */
route('GET', '/api/title/:k/fit', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const it = item(ctx, p.k);
  if (!tmdb.enabled() || (it.t !== 'movie' && it.t !== 'show')) return { level: '', reasons: [], copies: [] };
  if (it.t === 'movie') await surveyCopies(it, 8000).catch(() => {});
  const m = matchMeta(it), mt = tmdb.map.data.m[it.k] || {};
  const facts = it.t === 'movie' ? goodCopies(it).map((alt) => copyFacts(it, alt, m)) : [];
  const v = CopyFit.verdict({ kind: it.t, name: it.n, year: tmdbOwnYear(it), cast: it.cast && m && String(it.cast) !== String(m.cast || '') ? it.cast : '', manual: !!mt.manual }, m, facts, Titles.sameTitle, lenTol());
  return {
    ...v, tol: lenTol() / 60, tmdb: m ? { title: m.title, y: m.y || 0, d: m.d || 0 } : null,
    copies: facts.map((f) => ({ alt: f.alt, len: f.len, cls: f.cls, real: f.real })),
  };
});

// Looking up every film's copies in the background (Admin → Recommendations → Corrected matches): how long each file
// runs, from its provider's film info, a request every few seconds — films that may be another title's copy under
// another name first, then those with several copies, the most popular first. A copy asked about in the last week isn't asked again. New lengths are then used by the TMDB checks.
// Each provider is asked at its own pace, all at once (Admin setting, on by default): one request every 4 s to each
// provider's address, as before, rather than one every 4 s between all of them — 85,000 copies over 7 lists took four
// and a half days.
let surveyJob = null, lastSurvey = null, surveyTimer = null;
function startSurvey(auto = false) {
  if (surveyJob) return surveyJob.status;
  if (!catalog || (auto && settings().copySurvey === false)) return null;
  const films = catalog.items.filter((it) => it.t === 'movie' && copyVodRef(it, -1) || (it.t === 'movie' && it.alts && it.alts.length));
  // First the films that may be another title's copy under another name: matched — not surely — to a TMDB entry another
  // title surely is ("Black Box (Flight 298)" beside "Black Box"). Their providers' details are what can show they're one
  // (catalog.copyVouch). Then those with several copies, the most popular first.
  // (3.0.9: a breath every 20 ms, below, once it's started: comparing 53,000 films' names with TMDB's, twice, held the
  // server up for 2 s each time.)
  const first = new Set(), firstKeys = new Set();
  const inOrder = async (breathe) => {
    const sureIds = new Set(), unsure = [];
    for (const it of films) { await breathe(); const m = catalog.tmdbOf(it.k, it); if (m && m.id) sureIds.add(String(m.id)); if (!m) unsure.push(it); }
    for (const it of unsure) { const a = catalog.tmdbAny(it.k); if (a && sureIds.has(String(a.id))) { first.add(it); firstKeys.add(it.k); } }
    films.sort((a, b) => (first.has(b) - first.has(a)) || (!!(b.alts && b.alts.length) - !!(a.alts && a.alts.length)) || ((b.pop || 0) - (a.pop || 0)));
  };
  const atOnce = settings().copySurveyAtOnce !== false;
  const job = surveyJob = { status: { running: true, started: Date.now(), total: films.length, done: 0, asked: 0, failed: 0, atOnce } };
  const st = job.status, errs = new Map();
  const stop = () => surveyJob !== job || (auto && settings().copySurvey === false);
  // A queue of copies to ask about for each provider (one for them all when not at once), filled in the films' order;
  // a film counts as done when the last of its copies has been asked about.
  const queues = new Map(), workers = new Map(), left = new Map();
  let scanned = false, wake = null;
  // (Once the possible copies under another name are all looked at: the catalogue built again, so they're put together.)
  let firstLeft = 0, firstScanned = false, firstAsked = 0;
  const firstOver = () => { if (firstScanned && firstLeft === 0 && firstAsked) { firstAsked = 0; log('Copy lengths: films that may be another title’s copy were looked at — building the catalogue again to put them together'); tmdbRebuild(30e3); } };
  const filmDone = (k) => { const n = (left.get(k) || 1) - 1; if (n > 0) left.set(k, n); else { left.delete(k); st.done++; if (firstKeys.has(k)) { firstLeft--; firstOver(); } } };
  const worker = async (q, key) => {
    for (;;) {
      if (stop()) return;
      const w = q.shift();
      if (!w) { if (scanned) return; await new Promise((ok) => setTimeout(ok, 500)); continue; }
      if ((errs.get(w.lid) || 0) >= 8) { filmDone(w.k); continue; } // (a provider that stopped answering: its copies are left)
      try { await vodInfo(w.lid, w.id); st.asked++; errs.set(w.lid, 0); fixSoon.add(w.k); if (firstKeys.has(w.k)) firstAsked++; } catch { st.failed++; errs.set(w.lid, (errs.get(w.lid) || 0) + 1); }
      filmDone(w.k);
      // (Every 500 new lengths — counted, not "a multiple of 500": the providers' answers step past it.)
      if (st.asked - (st.fixAt || 0) >= 500) { st.fixAt = st.asked; scheduleTmdbFix(60e3, true); }
      if (wake) { const f = wake; wake = null; f(); }
      await new Promise((ok) => setTimeout(ok, 4000));
    }
  };
  // (By the provider's address, not the list: two lists can be two accounts with the same provider.)
  const hostOf = new Map();
  const keyOf = (lid) => {
    if (!atOnce) return '*';
    if (!hostOf.has(lid)) { let h = lid; try { h = new URL(lists.get(lid).server).host.toLowerCase() || lid; } catch {} hostOf.set(lid, h); }
    return hostOf.get(lid);
  };
  const put = (w) => {
    const key = keyOf(w.lid);
    let q = queues.get(key);
    if (!q) { queues.set(key, (q = [])); workers.set(key, worker(q, key)); }
    q.push(w);
  };
  (async () => {
    // (A breath every 20 ms: whether each copy was asked about already is read from a file of its own — slow on a
    // Windows folder shared into Docker — and going through 256 films between breaths held the server up 3–6 s.)
    let breath = Date.now();
    const breathe = async () => { if (Date.now() - breath > 20) { await new Promise((ok) => setImmediate(ok)); breath = Date.now(); } };
    let queued = 0;
    await inOrder(breathe);
    for (const it of films) {
      if (stop()) { st.stopped = true; break; }
      // (Far enough ahead of every provider that none waits: then the looking through waits for them.)
      for (;;) {
        queued = 0; let hungry = false;
        for (const q of queues.values()) { queued += q.length; if (q.length < 20 && !(q.length && (errs.get(q[0].lid) || 0) >= 8)) hungry = true; }
        if (queued < 5000 || hungry || stop()) break;
        await new Promise((ok) => { wake = ok; setTimeout(ok, 5000); });
      }
      let n = 0;
      for (const alt of goodCopies(it)) {
        await breathe();
        const r = copyVodRef(it, alt);
        if (!r || lists.xtVodFacts(r.lid, r.id, CopyFit.factsOf) || (errs.get(r.lid) || 0) >= 8) continue;
        n++;
        put({ k: it.k, lid: r.lid, id: r.id });
      }
      if (n) { left.set(it.k, n); if (firstKeys.has(it.k)) firstLeft++; } else st.done++;
      if (!firstScanned && !firstKeys.has(it.k)) { firstScanned = true; firstOver(); }
      await breathe();
    }
    scanned = true;
    if (!firstScanned) { firstScanned = true; firstOver(); }
    await Promise.all([...workers.values()]);
    if (stop()) st.stopped = true;
  })().catch((e) => { st.error = e.message; }).finally(() => {
    scanned = true;
    st.running = false; st.finished = Date.now();
    lastSurvey = st;
    if (surveyJob === job) surveyJob = null;
    if (st.asked) scheduleTmdbFix(60e3, true);
  });
  return st;
}
function scheduleSurvey(ms) {
  clearTimeout(surveyTimer);
  surveyTimer = setTimeout(() => { try { startSurvey(true); } catch (e) { log('Copy lengths:', e.message); } }, ms);
  if (surveyTimer.unref) surveyTimer.unref();
}
// (Fifteen minutes after start-up, then once a day: new copies, and a week's worth of saved info to renew.)
scheduleSurvey(15 * 60e3);
{ const t = setInterval(() => { if (!surveyJob) scheduleSurvey(1000); }, 24 * 3600e3); if (t.unref) t.unref(); }

// Playback statistics: the player says which route it used and for how long (Admin → Statistics).
route('POST', '/api/stats/play', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  let provider = '', type = '', it = null;
  try {
    it = item(ctx, String(b.k || ''));
    type = it.t;
    const src = inputOf(it, Number.isInteger(b.alt) ? b.alt : -1, '', { raw: true });
    if (src && !src.local && isUrl(src.input)) provider = new URL(src.input).host;
  } catch {}
  if (it && p9Hooks.played) { try { p9Hooks.played(it, Number.isInteger(b.alt) ? b.alt : -1, b); } catch (e) { log(`Channel health: ${e.message}`); } }
  // (Given up on as slow to start, never having played: its list's copies aren't the first ones tried for a while.)
  if (it && b.failed && !b.started && /slow to start/i.test(String(b.msg || ''))) noteStart(srcList(it, Number.isInteger(b.alt) ? b.alt : -1), 0, true);
  if (it && !b.cu && !b.failed && Number.isInteger(b.alt)) noteCopy(it, b.alt, true);
  if (b.failed) { if (!b.backup) stats.fail(); return { ok: true }; } // (a copy that failed: Channel health's to rank, as the admin set it)
  // (cms: how long this copy itself took, when an earlier copy was given up on first — its wait isn't this one's doing.)
  const sms = Number(b.cms) > 0 ? Number(b.cms) : Number(b.ms);
  if (it && sms > 0) noteStart(srcList(it, Number.isInteger(b.alt) ? b.alt : -1), sms, false);
  // (Played straight from the provider: how long it took is the provider's doing. A converted start isn't counted.)
  if (it && sms > 0 && !b.failed && /^(native|direct|helper)$/.test(String(b.route || ''))) noteSpeed(srcList(it, Number.isInteger(b.alt) ? b.alt : -1), Math.min(sms, 120000), true);
  return { id: stats.play({ route: String(b.route || ''), reason: String(b.reason || ''), provider, host: String(b.host || req.headers.host || ''), profile: prof.guest ? 'guest' : prof.id, type, startMs: b.ms, phases: b.ph && typeof b.ph === 'object' ? b.ph : null }) };
});
route('POST', '/api/stats/watch', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  stats.watch(String(b.id || ''), b.sec, prof.guest ? 'guest' : prof.id); // (guests: together, as "Guest")
  return { ok: true };
});
route('GET', '/api/admin/stats', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const names = {};
  for (const pr of accounts.d.profiles) names[pr.id] = pr.name;
  names.guest = 'Guests';
  return stats.summary(clampInt(q.get('days'), 1, 120, 30), names);
});
route('DELETE', '/api/admin/stats', (req, res, p, q, ctx) => { requireAdmin(ctx); stats.reset(); concurrency.reset(); return { ok: true }; });
// How many streams each provider served at once, and how close to its limit (Admin → Statistics).
route('GET', '/api/admin/stats/concurrency', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  return concurrency.report(clampInt(q.get('days'), 1, 120, 7), clampInt(q.get('tz'), -840, 840, 0));
});
// The optional browser helper for desktop Chrome/Edge (extension/), named after this site.
route('GET', '/api/direct-helper.zip', (req, res) => {
  const name = `${settings().brand.name || 'Superstation'} – Direct Streams`.slice(0, 75);
  // (The address it was downloaded from is written in as already allowed; any other site carrying the app's tag must
  // be confirmed by the viewer first. The page's own name, as the browser sees it: location.hostname.)
  const here = String((cfg.trustProxy && req.headers['x-forwarded-host']) || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
  const preset = /^[a-z0-9.\-\[\]:]{1,253}$/.test(here) ? [here] : [];
  const buf = zipFolder(path.join(cfg.root, 'extension'), 'direct-streams-helper', (file, data) => {
    if (file === 'bg.js') return Buffer.from(data.toString('utf8').replace('var PRESET = [];', `var PRESET = ${JSON.stringify(preset)};`));
    if (file !== 'manifest.json') return data;
    const m = JSON.parse(data.toString('utf8'));
    m.name = name;
    return Buffer.from(JSON.stringify(m, null, 2));
  });
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="direct-streams-helper.zip"', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}, 'site');
/**
 * A head start: a film's or episode's page is open, with its Play button showing. The look inside the file (ffprobe:
 * 1–3 seconds with most providers, and the first thing a conversion waits for) is done now and kept for ten minutes,
 * so pressing Play starts converting at once. Only when the account has a connection to spare, never for a local
 * file or one looked at already, and at most one every three seconds per profile. Answers straight away.
 */
const warmAt = new Map(); // profile → when it last asked
/**
 * The stream relay fetches a film or episode onto its disk ahead of its being played (3.0.0, for what plays next):
 * the same sealed address a device would be given (reachOf), asked for its first quarter megabyte. The relay goes on
 * fetching for a couple of minutes with nobody reading (its idle time), so the device's own request finds the
 * beginning there. Once per copy every 10 minutes. → whether it was asked.
 */
const relayAheadAt = new Map();
function relayAhead(it, alt) {
  const lid = srcList(it, alt);
  if (!relayOf.conf() || !relayOf.uses(lid) || !relayOf.diskFor(it.t)) return false;
  const a = alt >= 0 && it.alts && it.alts[alt] ? it.alts[alt] : { u: it.u, h: it.h };
  const raw = a && a.u;
  if (!raw || !isUrl(raw) || /^(hls|dash)$/.test(kindOfUrl(raw))) return false;
  if (Date.now() - (relayAheadAt.get(raw) || 0) < 10 * 60e3) return true;
  relayAheadAt.set(raw, Date.now());
  if (relayAheadAt.size > 200) relayAheadAt.delete(relayAheadAt.keys().next().value);
  const headers = { ...(settings().userAgent ? { 'User-Agent': settings().userAgent } : {}), ...(a.h || {}) };
  const url = relayOf.wrap(raw, headers, { whole: true, k: it.k, alt, list: lid, len: it.d || 0 });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 25000);
  fetch(url, { headers: { Range: 'bytes=0-262143' }, signal: ac.signal })
    .then(async (r) => { try { for await (const c of r.body) { void c; } } catch {} })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
  return true;
}
route('POST', '/api/play/warm', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  if (settings().warmStart === false) return { ok: false, why: 'off' };
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  if (it.t !== 'movie' && it.t !== 'episode') return { ok: false, why: 'kind' };
  const alt = Number.isInteger(b.alt) ? b.alt : -1;
  // 3.0.0: what plays next (b.next: the last minute and a half of an episode, or its end card), on a list whose films
  // and episodes the stream relay keeps on its disk: the relay starts fetching its beginning now, so autoplay starts at
  // once. The relay shares each account's connections itself (it only starts when one is free: the episode playing is
  // usually all on its disk by then), so the server doesn't count it here.
  const ahead = b.next === true ? relayAhead(it, alt) : false;
  if (!media.available || !media.probeAvailable) return { ok: ahead, why: ahead ? undefined : 'off', ahead: ahead || undefined };
  const src = inputOf(it, alt, '');
  if (!src || src.local || !isUrl(src.input)) return { ok: ahead, why: 'local', ahead: ahead || undefined };
  if (media.probeCached(src.input, src.headers)) return { ok: true, cached: true, ahead: ahead || undefined };
  if (Date.now() - (warmAt.get(prof.id) || 0) < 3000) return { ok: ahead, why: 'soon', ahead: ahead || undefined };
  // (Room for it: nobody on this list's account right now when it allows one connection, and no other head start
  // running on it — so a head start never takes the connection a viewer is about to need, and two never overlap.)
  const lim = connLimit(it, alt), lid = srcList(it, alt);
  const using = usedOn(lid) + held.count(lid);
  if (lim !== 0 && using + (lim === 1 ? 1 : 2) > lim) return { ok: ahead, why: 'busy', ahead: ahead || undefined };
  warmAt.set(prof.id, Date.now());
  if (warmAt.size > 500) warmAt.delete(warmAt.keys().next().value);
  // (Counted while it lasts, and stopped when somebody needs the connection for something else: lib/held.js.)
  const ac = new AbortController();
  const look = media.probe(src.input, { headers: src.headers, signal: ac.signal });
  const done = held.take({ list: lid, kind: 'look', k: it.k, stop: () => ac.abort(), over: look.catch(() => null) });
  look.then(done, done);
  return { ok: true, ahead: ahead || undefined };
}, 'site');

/** What a device said about itself beyond its codecs, tidied (see /api/play/session and lib/media.js needsVideoTranscode). */
function convCaps(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const out = {};
  if (Array.isArray(c.fmp4)) out.fmp4 = c.fmp4.slice(0, 6).map(String).filter((x) => ['av1', 'vp9'].includes(x));
  if (c.hevcMp4 === true) out.hevcMp4 = true;
  if (c.hevc10 === false) out.hevc10 = false;
  if (c.own === true) out.own = true; // (played by the device's own HLS player, which starts at three pieces)
  if (c.keyed === true) out.keyed = true; // (a copy started part-way may keep the file's clock: lib/media.js _start)
  if (c.maxH && typeof c.maxH === 'object') {
    out.maxH = {};
    for (const k of ['h264', 'hevc', 'av1', 'vp9']) { const n = clampInt(c.maxH[k], 0, 4320, 0); if (n >= 240) out.maxH[k] = n; }
  }
  return out;
}
// Conversions being got ready, by the name their player gave the question (b.start), so it can take it back (b.cancel).
const starting = new Map();
const notWanted = () => new HttpError(410, 'Not wanted any more');
route('POST', '/api/play/session', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  if (typeof b.cancel === 'string') { const stop = starting.get(prof.id + '|' + b.cancel); if (stop) stop(); return { ok: !!stop }; }
  // (The viewer gave up while it started — zapped to another channel, closed the page: the look and the conversion stop
  // at once, not when they're done; see lib/media.js.)
  let pr, d, s;
  const left = new AbortController(), startId = typeof b.start === 'string' && b.start.length <= 40 ? prof.id + '|' + b.start : '';
  const stop = () => { left.abort(); if (s) media.stopSession(s.id); };
  if (startId) starting.set(startId, stop);
  res.once('close', () => { if (startId) starting.delete(startId); if (!res.writableFinished) stop(); });
  const it = await itemAsync(ctx, String(b.k || ''), b.sk);
  if (b.url && !relayable(it, b.url)) throw new HttpError(403, 'That address doesn’t belong to this channel');
  if (!b.url) requireCopy(ctx, it, Number.isInteger(b.alt) ? b.alt : -1);
  const src = inputOf(it, Number.isInteger(b.alt) ? b.alt : -1, b.url || '');
  if (!src) throw new HttpError(404, 'File not found');
  const isProto = /^(rtmpt?e?s?|rtsps?|udp|rtp|srt|mmsh?|mmst):\/\//i.test(src.input);
  if (!src.local && !isUrl(src.input) && !isProto) throw new HttpError(400, 'This kind of address can’t be played');
  const alt = Number.isInteger(b.alt) ? b.alt : -1;
  // (The channel is being converted for somebody else just now: what was found inside it still holds, and it can be shared.)
  if (it.t === 'live' && media.running(src.input, src.headers)) media.recall(src.input, src.headers);
  const wasCached = media.probeCached(src.input, src.headers);
  // (A film or episode is finite even when the look inside timed out: then its listed length stands in.)
  const film = it.t === 'movie' || it.t === 'episode' || b.live === false;
  const codecs = Array.isArray(b.codecs) ? b.codecs.map(String) : ['h264'];
  const height = clampInt(b.height, 0, 2160, 0);
  // Data saver: a smaller picture when this has to be converted anyway — never a reason to convert (the device
  // asks for a size itself, `height`, only when the viewer chose one).
  const saverH = b.saver === true ? 480 : 0;
  // What else the device said about itself (web/js/player.js convCaps): which formats it takes in MP4 pieces, whether
  // its HEVC is 8-bit only, the tallest picture it decodes. Only ever used to choose how to convert.
  const caps = convCaps(b.caps);
  // (A console's or TV's own player — a PlayStation says no more than that it needs a signed address — or an iPhone's.)
  const own = (b.sign === true && !(caps && caps.keyed)) || !!(caps && caps.own);
  const capH = caps && caps.maxH && caps.maxH.h264 && caps.maxH.h264 < (Number(settings().transcodeMaxHeight) || 1080) ? caps.maxH.h264 : 0;
  choseCopy(ctx, it, alt);
  await makeRoom(it, alt, ctx.conn);
  if (left.signal.aborted) throw notWanted();
  // How to convert it, from the look inside (ffprobe: codecs, length, audio tracks).
  const decide = (pr) => {
    const finite = (film || !!(pr && pr.duration > 0)) && b.live !== true;
    const transcode = b.mode === 'transcode' || media.needsVideoTranscode(pr, codecs, caps) || !!(height && pr && pr.height && pr.height > height);
    // (b.audioOnly: the viewer chose "sound only" for a live channel — the player's listening mode.)
    const audioOnly = !!(pr && !pr.vcodec && pr.acodec) || it.t === 'radio' || b.audioOnly === true;
    // The viewer's preferred audio language picks the track, unless they chose one.
    let audioTrack = clampInt(b.audio, 0, 64, 0);
    // (Never a commentary or an audio description by itself — lib/media.js sideSound. On a channel "English commentary"
    // is the match with English words: taken when there's no other.)
    const main = pr && pr.audio ? pr.audio.filter((a) => !a.side) : [];
    if (b.audio === undefined && finite && main.length && pr.audio[0].side) audioTrack = main[0].i;
    if (b.audio === undefined && b.audioLang && pr && pr.audio && pr.audio.length > 1) {
      const want = String(b.audioLang).slice(0, 2).toLowerCase();
      const mine = (a) => String(a.lang || '').toLowerCase().startsWith(want) || (L.code && L.code(a.lang) === want);
      const hit = main.find(mine) || (!finite && pr.audio.find(mine));
      if (hit) audioTrack = hit.i;
    }
    // Sound this ffmpeg can't decode (AC-4 on some broadcast channels): another track that it can, else the picture
    // without sound, said to the viewer — rather than a stream that fails altogether.
    let noAudio = false, noSound = '';
    const tracks = pr && pr.audio ? pr.audio : [];
    const cur = tracks.find((a) => a.i === audioTrack) || tracks[0];
    if (cur && !audioOnly && !media.canDecode(cur.codec)) {
      const other = tracks.find((a) => media.canDecode(a.codec));
      if (other) audioTrack = other.i; else { noAudio = true; noSound = String(cur.codec || 'unknown').slice(0, 20); }
    }
    // A picture this ffmpeg can't decode (H.266 on an older ffmpeg) can't be converted: said plainly.
    const cant = transcode && !audioOnly && pr && pr.vcodec && !media.canDecode(pr.vcodec) ? String(pr.vcodec).slice(0, 20) : '';
    // (MP4 pieces for a copy of AV1 or VP9 — MPEG-TS can't carry them — and of HEVC for Apple's own player.)
    const seg = !transcode && !audioOnly && media.segmentsFor(pr, caps) === 'fmp4' ? 'fmp4' : 'ts';
    return {
      finite, live: !finite, transcode, audioOnly, audioTrack, seek: finite ? Math.max(0, Number(b.seek) || 0) : 0, duration: finite ? (pr && pr.duration > 0 ? pr.duration : Number(it.d) || 0) : 0,
      // (A film's; not a channel's, whose sound can change kind from one programme to the next, nor for a console's or
      // TV's own player, which gets its copies as it always has.)
      copySound: finite && !transcode && !audioOnly && !noAudio && seg === 'ts' && !own && media.soundCopies(tracks.find((a) => a.i === audioTrack)),
      seg, hdr: media.hdrKind(pr), interlaced: !!(pr && pr.field), noAudio, noSound, cant, vcodec: pr ? pr.vcodec || '' : '',
    };
  };
  const cantConvert = (d) => new HttpError(415, `This video’s format (${d.cant.toUpperCase()}) is one the server’s ffmpeg can’t convert${media.version ? ` (ffmpeg ${media.version})` : ''}. A newer ffmpeg may.`);
  const start = (d) => media.startSession({ input: src.input, headers: src.headers, live: d.live, seek: d.seek, video: d.transcode ? 'h264' : 'copy', audioOnly: d.audioOnly, audioTrack: d.audioTrack, height: height || (d.transcode ? (saverH && (!capH || saverH < capH) ? saverH : capH) : 0), label: it.n, owner: prof.id, ip: clientIp(req), priority: (pid) => !!(accounts.profile(pid) || {}).priority, fmp4: d.seg === 'fmp4', hdr: d.hdr, interlaced: d.interlaced, noAudio: d.noAudio, copySound: d.copySound, vcodec: d.vcodec, keyed: !!(caps && caps.keyed), own, signal: left.signal, ahead: b.sign === true && !d.live ? 3 : 1 }).catch((e) => { if (left.signal.aborted) return null; throw e; });
  // Quicker: when the format is already known (the provider's details for a film or episode; a live channel is almost
  // always H.264) and the account has room for two connections, the conversion starts straight away with the look
  // inside alongside, instead of one after the other — a few seconds sooner. If the look finds it needs something
  // else (another audio language, converting the picture), the conversion starts again that way.
  // (3.0.9: a film the stream relay keeps whole takes one connection however many read it — the look and the conversion
  // both read the relay's copy — so one free connection is enough for that, and nothing has to be let go in between:
  // on an account of one, every converted film waited for the look and 1.5 s more.)
  let guess = null;
  const shared = !!src.whole && relayFinished.joins(it, alt), lastOne = lastFree(it, alt, ctx.conn);
  if (!wasCached && !src.local && !isProto && settings().quickStart !== false && (!height || b.mode === 'transcode')) {
    const lid = srcList(it, alt);
    const lim = connLimit(it, alt);
    const others = viewersOn(lid).filter((c) => !(c.relayShared ? c.viewers.every((v) => v.id === ctx.conn) : c.viewers ? onlyBy(c, ctx.conn) : c.id === ctx.conn)).length + held.count(lid);
    if (lim === 0 || others + (shared ? 1 : 2) <= lim) {
      const cx = film && b.mode !== 'transcode' ? await copyCodecs(it, alt).catch(() => null) : null;
      if (b.mode === 'transcode' || !film || (cx && cx.v)) {
        guess = decide(cx && cx.v ? { vcodec: cx.v, pixfmt: cx.pix || '', acodec: cx.a || 'aac', duration: 0, transfer: cx.tr || '' } : null);
        if (guess.cant) throw cantConvert(guess);
        if (!film && b.live !== false) { guess.live = true; guess.finite = false; guess.seek = 0; guess.duration = 0; }
      }
    }
  }
  if (left.signal.aborted || res.destroyed || res.closed) throw notWanted();
  // (t: where the time went — the look inside, getting the conversion going — for Admin → Statistics → Time to start.)
  const t0 = Date.now(), t = { look: 0, conv: 0 };
  if (guess) {
    // (The conversion is what the viewer waits for: once it's ready, the look inside gets 5 more seconds, not 15.)
    const look = media.probe(src.input, { headers: src.headers, timeout: 15000, signal: left.signal, live: !film, once: guess.transcode && !guess.audioOnly ? 'sdr' : true }).catch(() => null);
    s = await start(guess);
    if (!s) throw notWanted();
    t.conv = Date.now() - t0;
    pr = await Promise.race([look, new Promise((ok) => setTimeout(() => ok(null), 5000))]);
    // (A channel's picture that hadn't come yet when the look ended: the copy's own first piece says what it is.)
    if (pr && !film && pr.vcodec && !pr.height && !guess.transcode && !guess.audioOnly) pr = await media.lookAtPiece(pr, s, src.input, src.headers);
    t.look = Date.now() - t0 - t.conv;
    d = decide(pr);
    if (!pr) d = guess; // (the look inside didn't answer: what's running stays)
    else if (d.cant) { media.stopSession(s.id); throw cantConvert(d); }
    else if (d.transcode !== guess.transcode || d.audioOnly !== guess.audioOnly || d.audioTrack !== guess.audioTrack || d.live !== guess.live || d.seg !== guess.seg || d.noAudio !== guess.noAudio || (d.transcode && d.hdr && !guess.hdr && media.canTonemap)) {
      log(`Session ${s.id}: the stream needs ${d.transcode !== guess.transcode ? (d.transcode ? 'converting' : 'no converting') : d.live !== guess.live ? 'playing as a film' : d.seg !== guess.seg ? 'another kind of pieces' : d.noAudio !== guess.noAudio ? 'its sound left out' : d.hdr && !guess.hdr ? 'its HDR colours brought down' : 'another audio track'} — starting again`);
      media.stopSession(s.id);
      const t1 = Date.now();
      s = await start(d);
      if (!s) throw notWanted();
      t.conv += Date.now() - t1;
    }
  } else {
    // (A channel seen earlier today on an account of one: made by what was found then — lib/media.js recall.)
    const seen = !wasCached && !film && !src.local && !isProto && lastOne ? media.recall(src.input, src.headers) : null;
    if (seen) {
      d = decide(seen);
      if (!d.cant) {
        s = await start(d);
        if (!s) throw notWanted();
        t.conv = Date.now() - t0;
        if (await media.sameInside(seen, s, d.audioOnly)) pr = seen;
        else { log(`Session ${s.id}: the channel isn’t what it was when it was last looked at — looking again`); media.stopSession(s.id); media.forgetLook(src.input, src.headers); s = null; await new Promise((ok) => setTimeout(ok, 1500)); if (left.signal.aborted) throw notWanted(); }
      }
    }
    if (!s) {
    pr = await media.probe(src.input, { headers: src.headers, timeout: isProto ? 20000 : 15000, signal: left.signal, live: !film, again: lastOne ? 1500 : 0 });
    if (left.signal.aborted) throw notWanted();
    if (!pr && (isProto || src.local)) throw new HttpError(502, 'The server couldn’t open that stream.');
    // One-connection accounts: let the provider free the slot the look-inside used before the real connection.
    if (!wasCached && !src.local && !shared && lastOne) await new Promise((ok) => setTimeout(ok, 1500));
    if (left.signal.aborted) throw notWanted();
    d = decide(pr);
    if (d.cant) throw cantConvert(d);
    t.look = Date.now() - t0;
    s = await start(d);
    if (!s) throw notWanted();
    t.conv = Date.now() - t0 - t.look;
    }
  }
  // The viewer gave up while it started (zapped to another channel): nobody will ever hear of this conversion, so it
  // can't be stopped by them — stopped here, rather than holding the provider connection for the 45 s until it's
  // reaped (on a one-connection account the channel they zapped to was refused meanwhile).
  if (left.signal.aborted || res.destroyed || res.closed) { media.stopSession(s.id); throw notWanted(); }
  const { audioTrack, duration, transcode } = d;
  s.list = src.local ? '' : srcList(it, alt); s.k = it.k; s.conn = ctx.conn || ''; // (whose it is, for makeRoom)
  // (A TV's or console's own HLS player, not one in the page: see the playlist below.)
  s.own = own;
  s.apple = own && !!(caps && caps.keyed); // (an iPhone's, an Apple TV's: see the playlist below)
  // A TV's own player fetches it without this browser's sign-in (web/js/player.js signMedia): signed here, which saves
  // asking for it separately.
  const signed = b.sign === true ? castSign(`/api/session/${s.id}/index.m3u8`, 24) : '';
  return {
    url: `/api/session/${s.id}/index.m3u8`, signed, quick: !!guess, t, sessionId: s.id, offset: s.offset, audioTrack, duration, mode: transcode ? 'transcode' : 'remux',
    // (seg: the kind of pieces — 'fmp4' needs a player that takes them; noSound: the sound's format couldn't be
    // decoded and it plays without; tone: HDR was brought down to ordinary colours.)
    seg: s.seg || 'ts', noSound: d.noSound || undefined, tone: s.tone || undefined,
    audio: pr ? pr.audio : [], subs: pr ? pr.subs.filter((x) => x.text || x.pic) : [], chapters: pr ? pr.chapters : [], height: pr ? pr.height : 0, vcodec: pr ? pr.vcodec : '',
  };
});
// DASH through the server: Shaka asks for every manifest/segment here (only addresses on the item's own hosts).
route('GET', '/api/dash', async (req, res, p, q, ctx) => {
  if (req.headers['x-app'] !== '1') throw new HttpError(403, 'Missing X-App header');
  const it = item(ctx, String(q.get('k') || ''));
  const url = String(q.get('u') || '');
  if (!isUrl(url) || !relayable(it, url)) throw new HttpError(403, 'That address doesn’t belong to this channel');
  const alt = clampInt(q.get('alt'), -1, 99, -1);
  const src = inputOf(it, alt, '', { raw: true });
  const headers = proxy.headers({ h: (src && src.headers) || {} });
  // (A list that uses the stream relay: from there, which sends the headers.)
  const viaRelay = relayOf.uses(lists.ownerOf(url) || srcList(it, alt));
  const upUrl = viaRelay ? relayWrapped(url, headers) : url;
  const sendH = viaRelay ? {} : headers;
  if (req.headers.range) sendH.Range = req.headers.range;
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  let up;
  try { up = await fetchAny(upUrl, { headers: sendH, signal: ac.signal, redirect: 'follow' }); } catch (e) { if (ac.signal.aborted) return; throw new HttpError(502, `Upstream error: ${(e.cause && e.cause.message) || e.message}`); }
  const out = { 'Cache-Control': 'no-cache' };
  const enc = !!up.headers.get('content-encoding');
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { if (enc && k === 'content-length') continue; const v = up.headers.get(k); if (v) out[k] = v; }
  res.writeHead(up.status, out);
  if (!up.body) return res.end();
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
});
route('GET', '/api/session/:sid/:file', async (req, res, p) => {
  if (!/^(index\.m3u8|seg\d+\.(ts|m4s)|init\.mp4)$/.test(p.file)) throw new HttpError(400, 'Bad file');
  const s = media.touch(p.sid);
  if (!s) throw new HttpError(410, 'Playback session ended');
  // (Its ffmpeg was killed or crashed mid-way — lib/media.js: the playlist would never grow again.)
  if (s.dead && p.file === 'index.m3u8') { media.stopSession(p.sid); throw new HttpError(410, 'Playback session ended'); }
  const file = path.join(s.dir, p.file);
  countBytes(res, 'convert');
  if (/^seg/.test(p.file)) s.at = parseInt(p.file.slice(3), 10); // (how far it's being watched: lib/media.js _keepRoom)
  const got = s.asked || (s.asked = { list: 0, pieces: 0 }); // (what this device's player fetched, for a start that failed: ping)
  if (p.file === 'index.m3u8') got.list++; else if (/^seg/.test(p.file)) got.pieces++;
  if (p.file === 'index.m3u8') {
    // The playlist may not be written yet (ffmpeg just restarted after a seek or a dropped connection): wait a few
    // seconds for it rather than failing; players ask again after a "not ready yet".
    let text = null;
    for (let i = 0; i < 40 && text === null; i++) {
      try { text = await fs.promises.readFile(file, 'utf8'); } catch (e) { // (not a blocking read: asked every few seconds by each player)
        if (e.code !== 'ENOENT') throw e;
        if (!media.touch(p.sid) || s.dead) throw new HttpError(410, 'Playback session ended');
        await new Promise((ok) => setTimeout(ok, 250));
      }
    }
    // A device's own HLS player (a console's, a TV's) wants three pieces in a list that's still growing. Given the one
    // there is as a conversion begins, Chrome's gives up with an error (tried: one or two fail, three play), and others
    // wait and ask again only after a whole piece's time, up to 10 s: "It didn't start in time". So its first list is
    // sent once it has three, or after 12 s as it is. (hls.js starts with one, and isn't kept waiting.) 3.0.9
    if (text !== null && s.own && got.list === 1) {
      const few = (x) => (x.match(/#EXTINF/g) || []).length < 3 && !/#EXT-X-ENDLIST/.test(x);
      // (Apple's players don't give up on a shorter list: until 3.0.9 they were given one piece and started. What the
      // others buy them is not running dry a few seconds in. Worth 4 seconds — 6 for a channel, which comes no faster
      // than it plays and never gets further ahead than it starts — not the 12 of a slow provider. 3.0.10)
      for (const till = Date.now() + (!s.apple ? 12000 : s.live ? 6000 : 4000); few(text) && !s.exited && !res.destroyed && Date.now() < till;) {
        await new Promise((ok) => setTimeout(ok, 100));
        try { text = await fs.promises.readFile(file, 'utf8'); } catch { break; }
      }
      try { text = await fs.promises.readFile(file, 'utf8'); } catch {} // (ended meanwhile: its last pieces and end mark)
    }
    if (text === null) { res.writeHead(503, { 'Retry-After': '2', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('The conversion hasn’t started yet'); }
    return sendText(res, 200, text, 'application/vnd.apple.mpegurl', req.cast ? { 'Access-Control-Allow-Origin': '*' } : {});
  }
  serveFile(req, res, file, { type: /\.ts$/.test(p.file) ? 'video/mp2t' : 'video/mp4', cache: 'max-age=3600', headers: req.cast ? { 'Access-Control-Allow-Origin': '*' } : {} });
}, 'site');
// (The player's check of the connection between a device and here, when a video keeps buffering.)
route('GET', '/api/ping', () => ({ t: Date.now() }), 'site');
route('POST', '/api/session/:sid/ping', (req, res, p, q, ctx) => {
  const s = media.touch(p.sid);
  if (s) { s.pinged = true; if (ctx.conn) s.conn = ctx.conn; } // (its live connection is another one after a reconnect)
  if (s && s.dead) { media.stopSession(p.sid); return { alive: false }; } // (its ffmpeg died mid-way: lib/media.js)
  // (?start=1: it didn't start on that device. What its player had asked for by then goes into the error report: a
  // player that never fetched the list, one still waiting for pieces, and one that has them and shows nothing are
  // three different troubles.)
  if (s && q.get('start') === '1') return fs.promises.readdir(s.dir).then((l) => l.filter((f) => /^seg/.test(f)).length, () => 0).then((made) => ({ alive: true, asked: { ...(s.asked || { list: 0, pieces: 0 }), made } }));
  return { alive: !!s };
}, 'site');
route('DELETE', '/api/session/:sid', (req, res, p, q, ctx) => {
  // (Its own, or the admin's to stop: a session id seen in a log isn't a way to stop someone else's film.)
  const se = media.sessions.get(p.sid);
  if (se && se.owner && !(ctx.profile && (ctx.profile.id === se.owner || ctx.profile.admin))) throw new HttpError(403, 'That stream isn’t yours to stop.');
  media.stopSession(p.sid);
  return { ok: true };
}, 'site');
route('GET', '/api/proxy', (req, res, p, q) => proxy.handle(req, res, q, req.cast), 'site');
/**
 * The catalogue item a media-folder file belongs to ('' = none): the title itself, or the title it's another copy of
 * — a folder's copy of a film the provider has too is kept as one of that film's other copies, at "local:<list>:<id>"
 * (not "/api/local/…": looking only for that let such a file through to every profile). Made once per catalogue.
 */
const localIndex = { items: null, v: '', m: new Map() };
function localItemKey(list, id) {
  if (localIndex.items !== catalog.items || localIndex.v !== catalog.version) {
    const m = new Map();
    const add = (f, k) => { if (f && !m.has(f)) m.set(f, k); };
    const ofUrl = (u) => {
      if (typeof u !== 'string' || (u[0] !== 'l' && u[0] !== '/')) return ''; // (most are a provider's http address)
      let x = /^local:([^:/]+):([^:/]+)$/.exec(u);
      if (x) return x[1] + '/' + x[2];
      x = /^\/api\/local\/([^/]+)\/([^/?]+)$/.exec(u);
      return x ? x[1] + '/' + x[2] : '';
    };
    // (In catalogue order, the first title that has the file wins — as the search this replaces did.)
    for (const x of catalog.items) {
      if (x.loc) add(x.loc.list + '/' + x.loc.id, x.k);
      add(ofUrl(x.u), x.k);
      if (x.alts) for (const a of x.alts) add(ofUrl(a && a.u), x.k);
    }
    localIndex.items = catalog.items; localIndex.v = catalog.version; localIndex.m = m;
  }
  return localIndex.m.get(list + '/' + id) || '';
}
/**
 * May this profile have this media-folder file (or its picture)? The same as the title it belongs to — an episode goes
 * with its series (catalog.visible). A file no title has (hidden by the admin, or left out for its language) only for
 * the admin, once there's a catalogue at all (not while the first one is still being made, when nothing's in it).
 */
function localFileOk(ctx, list, id) {
  const prof = requireProfile(ctx);
  const k = localItemKey(list, id);
  if (!k) { if (!prof.admin && catalog.items.length) throw new HttpError(404, 'File not found'); return; }
  try { item(ctx, k); } catch (e) { if (e.status === 404 || e.status === 403) throw new HttpError(404, 'File not found'); throw e; }
}
route('GET', '/api/local/:list/:id', (req, res, p, q, ctx) => {
  // (Recordings belong to the profile that made them; a Chromecast's signed address is allowed through.)
  if (p.list === 'dvr' && !req.cast && dvrHooks.dvrOwnerOk && !dvrHooks.dvrOwnerOk(ctx && ctx.profile, p.id)) throw new HttpError(404, 'File not found');
  // A media-folder file: only for a profile that may watch it (a cast link was checked when it was made).
  if (p.list !== 'dvr' && !req.cast) {
    localFileOk(ctx, p.list, p.id);
  }
  countBytes(res, 'local');
  const li = lists.libraryItem(p.list, p.id);
  if (!li) throw new HttpError(404, 'File not found');
  serveFile(req, res, li.path, { headers: req.cast ? { 'Access-Control-Allow-Origin': '*' } : {} });
}, 'site');
route('GET', '/api/file/:k', (req, res, p, q, ctx) => {
  countBytes(res, 'local');
  // (A TV's own player has no sign-in: a signed address, checked against this profile when it was made — cast/link.)
  const it = req.cast ? catalog.get(p.k) : item(ctx, p.k);
  if (!it) throw new HttpError(404, 'Not a file on this server');
  const src = inputOf(it, clampInt(q.get('alt'), -1, 99, -1));
  if (!src || !src.local) throw new HttpError(404, 'Not a file on this server');
  serveFile(req, res, src.input, { headers: req.cast ? { 'Access-Control-Allow-Origin': '*' } : {} });
}, 'site');
route('GET', '/api/art/:list/:id', async (req, res, p, q, ctx) => {
  localFileOk(ctx, p.list, p.id); // (a title's picture only for those who may see the title)
  const lib = lists.libraries.get(p.list);
  const li = lib && lib.get(p.id);
  if (!li) throw new HttpError(404, 'Not found');
  let file;
  try { file = await lib.thumb(li); } catch { throw new HttpError(404, 'No artwork'); }
  serveFile(req, res, file, { cache: 'private, max-age=86400' });
}, 'site');
// Pictures at plain-http addresses — most providers' channel logos — for pages opened at an https address, where the
// browser won't load them (lib/imgproxy.js). Only the catalogue's own pictures.
const imgAllowed = { v: null, set: new Set(), extra: new Set() }; // (extra: a series' episodes, fetched when it's opened)
const imgProxy = new (require('./lib/imgproxy').ImgProxy)(path.join(D, 'cache', 'img'), {
  fetch: fetchAny,
  headers: () => (settings().userAgent ? { 'User-Agent': settings().userAgent } : {}),
  allowed: (u) => {
    if (!catalog) return false;
    if (imgAllowed.v !== catalog.version) {
      const set = new Set();
      for (const it of catalog.items) for (const u of [it.logo, it.poster, it.bd]) if (u && typeof u === 'string' && u.startsWith('http:')) set.add(u);
      imgAllowed.v = catalog.version; imgAllowed.set = set;
    }
    return imgAllowed.set.has(u) || imgAllowed.extra.has(u);
  },
});
route('GET', '/api/img', async (req, res, p, q) => {
  let got;
  try { got = await imgProxy.get(String(q.get('u') || '')); } catch (e) { throw new HttpError(e.status || 404, e.message); }
  // (Never run as a page of this site, whatever it holds — an SVG can carry script.)
  serveFile(req, res, got.file, { type: got.type, cache: 'private, max-age=604800', headers: { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", 'X-Content-Type-Options': 'nosniff' } });
}, 'site');
route('GET', '/api/probe/:k', async (req, res, p, q, ctx) => {
  const it = item(ctx, p.k);
  const src = inputOf(it, clampInt(q.get('alt'), -1, 99, -1));
  if (!src) throw new HttpError(404, 'Not found');
  // (Looked inside a moment ago — the head start its page asked for, or a conversion: that answer, with no new
  // connection, even on an account that allows only one. 3.0.0: so its tracks and chapters are known there too.)
  if (!media.probeCached(src.input, src.headers) && onlyOne(it, clampInt(q.get('alt'), -1, 99, -1), src)) throw new HttpError(409, 'The provider allows only one connection at a time, so the server can’t look inside while you watch.');
  const pr = await media.probe(src.input, { headers: src.headers, hold: beside(it, clampInt(q.get('alt'), -1, 99, -1), src, ctx.profile, 'inside') });
  if (!pr) throw new HttpError(502, 'Couldn’t read the stream');
  return { duration: pr.duration, vcodec: pr.vcodec, acodec: pr.acodec, height: pr.height, audio: pr.audio, subs: pr.subs, chapters: pr.chapters };
});
route('GET', '/api/subs/:k/:track', async (req, res, p, q, ctx) => {
  const it = item(ctx, p.k), alt = clampInt(q.get('alt'), -1, 99, -1);
  const src = inputOf(it, alt);
  if (!src) throw new HttpError(404, 'Not found');
  const track = clampInt(p.track, 0, 99, 0);
  // (Read before, or being read just now: no connection needed. It was refused then too, before 3.0.10.)
  if (!media.textSubs.known(src.input, track) && onlyOne(it, alt, src)) throw new HttpError(409, 'The provider allows only one connection at a time, so subtitles inside the file can’t be read while you watch.');
  // (A conversion that started part-way through: the cues move back by that much — lib/routes-p5.js shiftVtt.)
  const off = Number(q.get('offset')) || 0;
  const hold = beside(it, alt, src, ctx.profile, 'subs');
  let vtt;
  if (q.get('soon') !== '1') vtt = await media.subtitles(src.input, track, { headers: src.headers, hold }); // (all of it: a page from before 3.0.10)
  else {
    // What has been read so far, and the rest as it's asked for (got): lib/textsubs.js. A last line named "more" at 100
    // hours tells the page there's more to come, and what it has had (player.js _moreSubs).
    media.requireFfmpeg();
    const got = String(q.get('got') || '');
    const r = await media.textSubs.soon(src.input, track, { headers: src.headers, hold, at: Math.max(0, Number(q.get('at')) || 0), got });
    if (got) return r.again ? r : { cues: r.cues.map((c) => [c[0] - off, c[1] - off, c[2], c[3]]).filter((c) => c[1] > 0), n: r.n, done: r.done };
    vtt = r.vtt || 'WEBVTT\n\n' + r.cues.map((c) => TextSubs.cue(c)).join('\n') + (r.done ? '' : '\n' + TextSubs.cue([360000 + off, 360001 + off, r.n], 'more'));
  }
  if (off) vtt = require('./lib/routes-p5').shiftVtt(vtt, -off);
  sendText(res, 200, vtt, 'text/vtt; charset=utf-8');
});
const BLANK_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'); // 1×1, transparent
route('GET', '/api/frame/:k', async (req, res, p, q, ctx) => {
  const it = item(ctx, p.k);
  if (it.t === 'live') throw new HttpError(400, 'Not for live channels');
  if (oneConnection(it, q.get('shot') === '1' ? clampInt(q.get('alt'), -1, 99, -1) : -1)) throw new HttpError(409, 'The provider allows only one connection at a time.');
  // (shot=1: the player's screenshot of a stream it can't copy itself — one played straight from the provider, which
  // the browser won't let the page read: full size, at that very moment, from the copy playing.)
  const shot = q.get('shot') === '1';
  const src = inputOf(it, shot ? clampInt(q.get('alt'), -1, 99, -1) : -1);
  if (!src) throw new HttpError(404, 'Not found');
  const t = shot ? Math.round((Number(q.get('t')) || 0) * 10) / 10 : Math.round((Number(q.get('t')) || 0) / 10) * 10;
  // The browser drops a seek-bar preview as soon as the mouse moves on: its ffmpeg (and provider connection) stops
  // then too, unless someone else waits for the same picture. (Already gone before we got here: nothing is started.)
  const ac = new AbortController();
  if (res.destroyed || res.closed || req.destroyed) ac.abort();
  else res.once('close', () => { if (!res.writableFinished) ac.abort(); });
  // Previews from a provider: at most one picture being taken at a time per list on an account with a connection
  // limit (a few otherwise), so a row of previews can't take the connections the viewers need.
  const group = shot || src.local ? '' : srcList(it, -1);
  let file;
  try {
    file = await media.frame(src.input, t, { headers: src.headers, width: clampInt(q.get('w'), 120, 640, 240), png: shot, signal: ac.signal, group, max: connLimit(it, -1) > 0 ? 1 : 3, hold: beside(it, shot ? clampInt(q.get('alt'), -1, 99, -1) : -1, src, ctx.profile, 'preview') });
  } catch (e) {
    if (ac.signal.aborted) return; // (nobody to answer)
    // Busy: an empty picture, quickly and not kept — the player shows no preview there, and tries again next time
    // (an error would count against previews for the whole title: player.js).
    if (e.busy && !shot) { res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store', 'Content-Length': BLANK_GIF.length, 'X-Frame': 'busy' }); return res.end(BLANK_GIF); }
    throw e;
  }
  if (res.destroyed || res.closed) return;
  serveFile(req, res, file, { cache: 'private, max-age=604800' });
  if (shot) res.once('close', () => fs.unlink(file, () => {})); // (a full-size screenshot is for now, not for keeping)
});
// How many downloads this profile has running: a season saved as files is sent one episode at a time (downloads.js),
// each started when the one before has finished, so it never takes a whole account's connections at once.
const dlRunning = new Map();
const dlEnded = new Map(); // profile → how many of its downloads have ended since the server started
/** Is this title's download one more connection to its provider, and is there one? null: it takes none (a file here, the relay's own copy). */
const dlSpot = (it, alt, src) => (src.local || (src.whole && relayFinished.joins(it, alt)) ? null : { lid: srcList(it, alt), limit: connLimit(it, alt) });
const dlStopped = new Set(); // "profile|title": downloads stopped because somebody watching needed the connection
// A stored download can start much later. Resolve the list again then, after applying the profile's copy rules.
function downloadCopy(prof, it, q) {
  const copies = copiesFor(prof, it);
  const id = q.get('prefer');
  const alt = q.has('alt') ? copies.find((n) => String(n) === q.get('alt')) :
    id ? copies.find((n) => srcList(it, n) === id) : copies[0];
  if (alt === undefined) throw new HttpError(409, 'This title is unavailable from the selected source.');
  return alt;
}
route('GET', '/api/downloads/active', (req, res, p, q, ctx) => {
  const id = requireProfile(ctx).id, out = { n: dlRunning.get(id) || 0, ended: dlEnded.get(id) || 0 };
  // (k: the next one's title. free: false — its provider's connections are all in use, so it waits; gave: it had begun,
  // and was stopped for somebody watching. 3.0.10)
  if (q.get('k')) {
    const it = item(ctx, String(q.get('k'))), alt = downloadCopy(ctx.profile, it, q);
    const src = inputOf(it, alt), at = src && dlSpot(it, alt, src);
    out.free = !at || held.room(at.lid, at.limit);
    if (dlStopped.delete(id + '|' + it.k)) out.gave = true;
  }
  return out;
}, 'site');
route('GET', '/api/download/:k', async (req, res, p, q, ctx) => {
  countBytes(res, 'download');
  const prof = requireProfile(ctx);
  dlRunning.set(prof.id, (dlRunning.get(prof.id) || 0) + 1);
  res.once('close', () => { const n = (dlRunning.get(prof.id) || 1) - 1; if (n > 0) dlRunning.set(prof.id, n); else dlRunning.delete(prof.id); dlEnded.set(prof.id, (dlEnded.get(prof.id) || 0) + 1); });
  if (settings().allowDownloads === false && !prof.admin) throw new HttpError(403, 'Downloads are turned off.');
  const it = item(ctx, p.k);
  if (it.t === 'live' || it.t === 'show') throw new HttpError(400, 'Only movies, episodes and audio can be downloaded.');
  const alt = downloadCopy(prof, it, q);
  const src = inputOf(it, alt);
  if (!src) throw new HttpError(404, 'Not found');
  // (3.0.10: it takes one of the provider's connections for as long as it lasts, and nothing knew: on an account of two
  // with somebody watching, the next person was refused, or cut the first one off. Counted now; not begun when all are in
  // use; and it stops when somebody needs its connection to watch and no other copy is free: lib/held.js.)
  const spot = dlSpot(it, alt, src);
  if (spot && !held.claim(spot.lid, spot.limit, 'download')) throw new HttpError(503, 'Every connection to this provider is in use right now. Try the download again when somebody has stopped watching.');
  if (spot) {
    const free = held.take({ list: spot.lid, kind: 'download', k: it.k, stop: () => { if (dlStopped.size > 500) dlStopped.clear(); dlStopped.add(prof.id + '|' + it.k); log(`Download of “${it.n}” stopped: somebody watching needed the connection to its provider.`); res.destroy(); } });
    if (res.destroyed || res.closed) free(); else res.once('close', free);
  }
  const safe = it.n.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 120) || 'video';
  const height = clampInt(q.get('height'), 0, 2160, 0);
  const pr = await media.probe(src.input, { headers: src.headers });
  if (!pr) throw new HttpError(502, 'Couldn’t read the video.');
  // (Gone while the look inside ran — the 'close' that came then isn't sent again: nothing is opened for nobody. The
  // fetch below would otherwise hold a provider connection, paused on a closed answer, with no one to abort it.)
  if (res.destroyed || res.closed) return;
  const okVideo = !pr.vcodec || (pr.vcodec === 'h264' && !/10le|12le|422|444/.test(pr.pixfmt || ''));
  const okAudio = !pr.acodec || ['aac', 'mp3'].includes(pr.acodec);
  const isMp4 = /mp4|mov/.test(pr.format) || NATIVE_EXT.test(src.input.split('?')[0]);
  const ext = !pr.vcodec && pr.acodec ? (pr.acodec === 'mp3' ? '.mp3' : pr.acodec === 'flac' ? '.flac' : '.m4a') : '.mp4';
  res.setHeader('X-Duration', String(Math.round(pr.duration || 0)));
  // (Only asked about — a download manager, a phone's own: what it is, and nothing else. The whole film was fetched, or
  // converted to its end, for an answer that carries none of it, one of the provider's connections taken all along.)
  if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': pr.vcodec ? 'video/mp4' : MIME[ext] || 'audio/mp4', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe + ext)}`, 'Cache-Control': 'no-store' }); return res.end(); }
  if (isMp4 && okVideo && okAudio && !height) {
    if (src.local) return serveFile(req, res, src.input, { download: safe + path.extname(src.input) });
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    // (Gone while the provider was asked: the abort isn't a server error to log and report — nobody to answer.)
    // (3.0.10: from where it broke off: a browser goes on with a download by itself after the connection dropped, or once
    // it was paused, when the answer has a name — ETag — and takes "from byte N". Hours of a big film were fetched again.)
    const tagOf = (size) => `"${crypto.createHash('sha1').update(`${it.k}|${srcList(it, alt)}|${alt}|${size}`).digest('hex').slice(0, 20)}"`;
    const from = /^bytes=(\d+)-$/.exec(String(req.headers.range || '').trim());
    const ask = async (range) => {
      try { return await fetchAny(src.input, { headers: { ...proxy.headers({ h: src.headers }), ...(range ? { Range: `bytes=${range}-` } : {}) }, signal: ac.signal, redirect: 'follow' }); } catch (e) { if (ac.signal.aborted) return null; throw new HttpError(502, `Upstream error: ${(e.cause && e.cause.message) || e.message}`); }
    };
    let up = await ask(from && Number(from[1]) > 0 ? from[1] : '');
    if (up && from && Number(from[1]) > 0) {
      // (Not the same file as before, or not from there: all of it, from the start.)
      const cr = /^bytes (\d+)-\d+\/(\d+)$/.exec(up.headers.get('content-range') || '');
      if (up.status === 206 && cr && cr[1] === from[1] && (!req.headers['if-range'] || req.headers['if-range'] === tagOf(cr[2]))) {
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe + '.mp4')}`, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Range': cr[0], 'Content-Length': Number(cr[2]) - Number(cr[1]), ETag: tagOf(cr[2]) });
        Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
        return;
      }
      if (up.status !== 200) { try { await up.body?.cancel(); } catch {} up = await ask(''); }
    }
    if (!up) return;
    if (!up.ok) throw new HttpError(502, `The stream server answered HTTP ${up.status}`);
    const h = { 'Content-Type': 'video/mp4', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe + '.mp4')}`, 'Cache-Control': 'no-store' };
    if (up.headers.get('content-length') && !up.headers.get('content-encoding')) { h['Content-Length'] = up.headers.get('content-length'); if (up.headers.get('accept-ranges') === 'bytes') { h['Accept-Ranges'] = 'bytes'; h.ETag = tagOf(h['Content-Length']); } }
    res.writeHead(200, h);
    Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
    return;
  }
  if (!pr.vcodec && pr.acodec) {
    // Audio: hand over as-is if the browser can play it, else convert to AAC.
    if (src.local && NATIVE_EXT.test(src.input)) return serveFile(req, res, src.input, { download: safe + path.extname(src.input) });
  }
  // Sound this ffmpeg can't decode (AC-4): another track it can, else the picture without sound — as for playing
  // (/api/play/session), rather than a download that fails at once.
  let audioTrack = clampInt(q.get('audio'), 0, 64, 0), noAudio = false;
  const tracks = pr.audio || [];
  const cur = tracks.find((a) => a.i === audioTrack) || tracks[0];
  if (cur && pr.vcodec && !media.canDecode(cur.codec)) { const other = tracks.find((a) => media.canDecode(a.codec)); if (other) audioTrack = other.i; else noAudio = true; }
  media.mp4(src.input, { headers: src.headers, transcode: !okVideo || !!(height && pr.height > height), height, audioTrack, noAudio, hdr: media.hdrKind(pr), interlaced: !!pr.field, copySound: media.soundCopies(tracks.find((a) => a.i === audioTrack)) }, req, res, safe + ext);
});
route('GET', '/api/markers/:k', (req, res, p, q, ctx) => { const it = item(ctx, p.k); markers.want(it.k, clampInt(q.get('alt'), -1, 999, -1)); return markers.get(it.k); });
route('POST', '/api/markers/:k', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const it = item(ctx, p.k);
  const b = await readObj(req);
  return markers.set(it.k, b.kind, b.start === null ? null : b.start, b.end, { season: !!b.season, by: prof.id, dur: Number(b.dur) || 0 });
});

// ---- social
/** A screen's name says it's a television ("Safari on TV", a Tizen or webOS browser…). */
const isTvName = (name) => /\bTV\b|Tizen|webOS|BRAVIA|Android TV|GoogleTV|AFT/i.test(name || '');
route('GET', '/api/social', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const presence = [];
  for (const c of hub.conns) {
    if (c.pid === prof.id || !c.playing || c.playing.hidden) continue;
    const pr = userdata.prefs(c.pid);
    if (pr.presence === false) continue;
    const it = catalog.visible(prof, c.playing.k);
    if (it && overrides.hasLocks && overrides.isLocked(it) && !overrides.allowed(ctx)) continue; // (a locked channel isn't named to those it's locked for)
    // (An episode says which series and episode it is: the browser only has the episodes of series it has opened.)
    if (it) presence.push({ pid: c.pid, k: c.playing.k, n: it.n, i: it.logo || '', at: c.playing.at, tv: isTvName(c.deviceName), ...(it.t === 'episode' && it.sk ? { sk: it.sk, s: it.s, e: it.e, et: it.et || '' } : {}) });
  }
  return {
    profiles: accounts.profiles.map((x) => ({ ...accounts.summary(x), online: hub.online().includes(x.id) })),
    conversations: social.conversations(prof.id), unread: social.unread(prof.id), lists: social.lists(), parties: social.partiesFor(prof.id), presence,
  };
});
route('GET', '/api/messages/:conv', (req, res, p, q, ctx) => social.thread(requireProfile(ctx).id, p.conv, Number(q.get('before')) || Infinity));
route('POST', '/api/messages', async (req, res, p, q, ctx) => social.send(requireProfile(ctx).id, await readObj(req)));
route('POST', '/api/messages/:conv/read', (req, res, p, q, ctx) => ({ n: social.markRead(requireProfile(ctx).id, p.conv) }));
route('POST', '/api/messages-react', async (req, res, p, q, ctx) => { const b = await readObj(req); return social.react(requireProfile(ctx).id, b.id, b.emoji); });
route('DELETE', '/api/messages/:id', (req, res, p, q, ctx) => { const prof = requireProfile(ctx); social.removeMessage(prof.id, p.id, prof.admin); return { ok: true }; });
route('POST', '/api/lists', async (req, res, p, q, ctx) => social.createList(requireProfile(ctx).id, (await readObj(req)).name));
route('PUT', '/api/lists/:id', async (req, res, p, q, ctx) => { const prof = requireProfile(ctx); return social.editList(prof.id, p.id, await readObj(req), prof.admin); });
route('DELETE', '/api/lists/:id', (req, res, p, q, ctx) => { const prof = requireProfile(ctx); social.removeList(prof.id, p.id, prof.admin); return { ok: true }; });
route('POST', '/api/party', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  if (settings().allowParties === false) throw new HttpError(403, 'Watch parties are turned off.');
  const b = await readObj(req);
  const pit = item(ctx, String(b.k || ''));
  // Share one provider connection (through the server) when the provider's connections are limited.
  if (typeof b.share !== 'boolean') b.share = !!(p2Hooks.partyShareDefault && p2Hooks.partyShareDefault(pit));
  return social.createParty(prof.id, b);
});
route('GET', '/api/party/:id', (req, res, p, q, ctx) => { requireProfile(ctx); return social.partyView(social.party(p.id)); });
route('POST', '/api/party/:id/join', (req, res, p, q, ctx) => social.joinParty(requireProfile(ctx).id, p.id));
route('POST', '/api/party/:id/leave', (req, res, p, q, ctx) => { social.leaveParty(requireProfile(ctx).id, p.id); return { ok: true }; });
route('POST', '/api/party/:id/state', async (req, res, p, q, ctx) => social.partyState(requireProfile(ctx).id, p.id, await readObj(req)));
route('POST', '/api/party/:id/chat', async (req, res, p, q, ctx) => social.partyChat(requireProfile(ctx).id, p.id, await readObj(req)) || { ok: true });
route('POST', '/api/party/:id/settings', async (req, res, p, q, ctx) => { social.partySettings(requireProfile(ctx).id, p.id, await readObj(req)); return { ok: true }; });

// ---- live connection, presence, devices
route('GET', '/api/events', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  hub.open(req, res, { pid: prof.id, sess: ctx.sess.id, ip: clientIp(req), deviceId: String(q.get('device') || '').slice(0, 40), deviceName: String(q.get('name') || ctx.sess.name).slice(0, 60), app: (bundle && bundle.v) || '' });
});
// A device's live connection ended: what it was playing stops counting (webhooks "stopped", the viewing dashboard,
// the stream relay's share). (Can be called twice — on the request closing and on a write error.)
hub.onClose = (c) => {
  if (c.closed) return;
  c.closed = true;
  const was = c.playing || (c.multi && c.multi.length);
  try { p5.onClose(c); } catch (e) { log(`Presence clean-up: ${e.message}`); }
  if (was) relayFinished.poke();
  // (Not at once: a live connection that drops — a poor line, a proxy that ends long ones — is back in a second or two, and
  // the film's subtitles were read from the provider all over again each time.)
  if (c.playing) setTimeout(leftTitle, 20e3, c.playing.k).unref();
};
/** A device no longer plays this: what's read of it for its viewer (its subtitles) stops, unless another device is at it. */
const leftTitle = (k) => { for (const c of hub.conns) if (!c.closed && ((c.playing && c.playing.k === k) || (c.multi || []).some((t) => t.k === k))) return; held.left(k); };
/**
 * Ends live connections whose device was signed out (sign out, Admin → Devices, a new site password), whose profile
 * was removed, or whose profile's PIN was changed since this device entered it. Their page reconnects and is asked
 * to sign in or choose a profile again.
 */
function dropStaleConns() {
  for (const c of [...hub.conns]) {
    const s = accounts.sessionById(c.sess);
    const prof = accounts.profile(c.pid);
    if (s && s.expires >= Date.now() && prof && accounts.pinCurrent(s, prof)) continue;
    try { c.res.end(); } catch {}
  }
}
route('POST', '/api/presence', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  const c = hub.conn(String(b.conn || ''));
  if (c && c.pid === prof.id) {
    const was = c.playing;
    c.playing = b.playing && b.playing.k ? { k: String(b.playing.k), pos: Number(b.playing.pos) || 0, at: was && was.k === String(b.playing.k) ? was.at : Date.now(), n: String(b.playing.n || '').slice(0, 200), alt: Number.isInteger(b.playing.alt) ? b.playing.alt : c.chose && c.chose.k === String(b.playing.k) && Date.now() - c.chose.at < 60e3 ? c.chose.alt : -1, said: Number.isInteger(b.playing.alt), hidden: !!b.playing.hidden } : null;
    if ((was && was.k) !== (c.playing && c.playing.k) || (was && was.alt) !== (c.playing && c.playing.alt) || 'multi' in b) relayFinished.poke(); // (what plays changed: the relay's share of the account may too)
    // Multiview: every tile uses a provider connection of its own.
    if ('multi' in b) {
      const old = new Map((c.multi || []).map((t) => [t.k, t.at]));
      c.multi = Array.isArray(b.multi) ? b.multi.filter((t) => t && t.k).slice(0, 9).map((t) => ({ k: String(t.k), n: String(t.n || '').slice(0, 200), alt: Number.isInteger(t.alt) ? t.alt : -1, hidden: !!t.hidden, at: old.get(String(t.k)) || Date.now(), tile: true })) : null;
    }
    // What plays now needs its connections, and what was read for a title they left isn't needed any more (lib/held.js).
    for (const t of [Number.isInteger(b.playing && b.playing.alt) ? c.playing : null, ...('multi' in b && c.multi ? c.multi : [])]) { const it = t && catalog.get(t.k); if (it) makeRoom(it, t.alt, '', { wait: false, said: true }).catch(() => {}); }
    if (was && was.k !== (c.playing && c.playing.k)) leftTitle(was.k);
    p5.onPresence(c); // (webhooks: playback started / stopped)
  }
  return { ok: true };
});
setInterval(() => { const t = Date.now() - 3600e3; for (const [k, v] of connSeen) if (v < t) connSeen.delete(k); }, 600e3).unref();
route('GET', '/api/devices', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  // Someone else's private viewing shows as just "playing", without what it is.
  const shown = (c) => (c.playing && c.playing.hidden && c.pid !== ctx.profile.id ? { k: '', n: 'something', hidden: true, at: c.playing.at, pos: 0, alt: -1 } : c.playing);
  // Screens it may control (ok), and — not for a guest — other profiles' screens it can ask to (ok: false): those
  // without what's on them, until the person there says yes.
  const now = Date.now();
  // One entry per screen: a device that reconnected leaves its old connections half-open for a while, and each showed
  // up as another copy of it. Of one browser's connections (same sign-in, device and profile) the newest is a screen,
  // and so is any other whose page has spoken since that one connected (two windows of one browser are two screens;
  // a page that reloaded never speaks on its old connection again).
  const groups = new Map();
  for (const c of hub.conns) {
    if (!c.pid) continue;
    const key = c.sess + '|' + (c.deviceId || '') + '|' + c.pid;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const live = new Map();
  for (const g of groups.values()) {
    const newest = g.reduce((a, c) => (c.at >= a.at ? c : a));
    for (const c of g) {
      const seen = connSeen.get(c.id) || 0;
      if (c === newest || c.id === ctx.conn || (seen > newest.at && now - seen < 90e3)) live.set(c.id, c);
    }
  }
  const seen = [...live.values()].filter((c) => c.pid && (canControl(ctx, c) || (!prof.guest && c.sess !== ctx.sess.id)));
  // Screens of the same name (two TVs of one make): "TV", "TV (2)" — the same one each time, also after it reconnected.
  const byName = new Map();
  for (const c of seen) if (c.id !== ctx.conn && c.deviceId) { const k = c.deviceName + '|' + c.pid; byName.set(k, (byName.get(k) || new Set()).add(c.deviceId)); }
  const nth = (c) => { const g = c.id !== ctx.conn && byName.get(c.deviceName + '|' + c.pid), i = g && g.size > 1 ? [...g].sort().indexOf(c.deviceId) : 0; return i > 0 ? ` (${i + 1})` : ''; };
  return seen.map((c) => {
    const ok = canControl(ctx, c);
    const asked = !ok && [...remoteAsks.values()].some((a) => a.from === ctx.sess.id && a.to === c.id && !a.no && now - a.at < 60e3);
    return { conn: c.id, name: c.deviceName + nth(c), deviceId: ok ? c.deviceId : '', playing: ok ? shown(c) : null, at: c.at, profile: c.pid !== ctx.profile.id ? (accounts.profile(c.pid) || {}).name || '' : '', tv: isTvName(c.deviceName), ok, asked };
  });
});
const COMMANDS = ['play', 'pause', 'resume', 'stop', 'seek', 'toggle', 'skip', 'volume', 'mute', 'subs', 'audio', 'next', 'prev', 'zap', 'channel', 'sleep', 'watch', 'unwatch', 'restart', 'live', 'takeover', 'key', 'nav'];
const REMOTE_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'GoBack', 'ContextMenu'];
const REMOTE_PAGES = ['home', 'live', 'guide', 'movies', 'series', 'mine', 'search', 'recordings', 'onlater'];
route('POST', '/api/devices/:conn/command', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const c = hub.conn(p.conn);
  const b = await readObj(req);
  // Taking over a provider connection someone else in the household is using: any profile may ask them to stop.
  // A priority viewer's connection can only be taken by another priority viewer (or by themselves on another device).
  if (b.cmd === 'takeover' && c) {
    const them = accounts.profile(c.pid) || {};
    if (them.priority && !ctx.profile.priority && c.pid !== ctx.profile.id) throw new HttpError(403, `${them.name || 'That viewer'} has priority, so their connection can’t be taken over.`);
    hub.send(c, 'command', { cmd: 'takeover', from: ctx.profile.name, device: ctx.sess.name, priority: !!ctx.profile.priority && !them.priority, k: b.k ? String(b.k) : undefined });
    return { ok: true };
  }
  if (!canControl(ctx, c)) throw new HttpError(404, 'That device isn’t connected any more.');
  if (!COMMANDS.includes(b.cmd)) throw new HttpError(400, 'Unknown command');
  const out = { cmd: b.cmd, from: ctx.sess.name, conn: ctx.conn || '' };
  if (b.k) out.k = String(b.k);
  if (b.k && b.sk) out.sk = String(b.sk).slice(0, 300); // (an episode's series: the screen may not have its episodes yet)
  for (const k of ['pos', 'd', 'v', 'i', 'n', 'dir', 'min']) if (b[k] !== undefined) out[k] = Number(b[k]) || 0;
  if (typeof b.on === 'boolean') out.on = b.on;
  // The phone as the TV's remote control: its arrow keys, OK and Back, and going to a page (with a search).
  if (b.cmd === 'key') { if (!REMOTE_KEYS.includes(b.key)) throw new HttpError(400, 'Unknown key'); out.key = b.key; }
  if (b.cmd === 'nav') { if (!REMOTE_PAGES.includes(b.to)) throw new HttpError(400, 'Unknown page'); out.to = b.to; if (typeof b.q === 'string') out.q = b.q.slice(0, 100); }
  hub.send(c, 'command', out);
  return { ok: true };
});

// ---- signing in a TV with a phone: the TV shows a code (and QR code), a signed-in phone approves it
const pairs = new Map(); // id → { code, secret, created, ip, ua, approved }
const PAIR_TTL = 10 * 60e3;
const pairCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (const b of crypto.randomBytes(6)) c += A[b % A.length]; return c; };
const pairFails = new Map(); // approving device's session → { n: wrong codes, until }
const sweepPairs = () => {
  for (const [id, x] of pairs) if (Date.now() - x.created > PAIR_TTL) pairs.delete(id);
  for (const [k, f] of pairFails) if (f.until < Date.now()) pairFails.delete(k);
};
function siteOrigin(req) {
  const host = (cfg.trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || req.headers.host || `localhost:${cfg.port}`;
  return `${secureReq(req) ? 'https' : 'http'}://${host}`;
}
route('POST', '/api/pair/start', async (req, res) => {
  sweepPairs();
  const ip = clientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  // The same sign-in page asking again (reloaded, or its code ran out): its old code is replaced rather than counted.
  const body = await readObj(req).catch(() => ({}));
  const prev = body && typeof body.prev === 'string' ? pairs.get(body.prev) : null;
  if (prev && prev.ip === ip && !prev.approved) pairs.delete(body.prev);
  if ([...pairs.values()].filter((x) => x.ip === ip).length >= 8 || pairs.size > 200) throw new HttpError(429, 'Too many sign-in codes. Wait a few minutes.');
  const id = crypto.randomBytes(12).toString('base64url');
  let code;
  do code = pairCode(); while ([...pairs.values()].some((x) => x.code === code));
  const secret = crypto.randomBytes(18).toString('base64url');
  pairs.set(id, { code, secret, created: Date.now(), ip, ua, approved: null });
  const link = `${siteOrigin(req)}/#/pair?c=${code}`;
  return { id, secret, code: code.slice(0, 3) + '-' + code.slice(3), link, qr: qrSvg(link, { size: 240 }), expires: Date.now() + PAIR_TTL };
}, 'public');
route('GET', '/api/pair/:id', (req, res, p, q) => {
  const x = pairs.get(p.id);
  // (Compared as bytes: a secret of the right length in characters but with a non-ASCII one in it made timingSafeEqual
  // throw on the unequal byte lengths — a 500 instead of "expired".)
  const sb = Buffer.from(String(q.get('s') || ''));
  if (!x || sb.length !== Buffer.byteLength(x.secret) || !crypto.timingSafeEqual(sb, Buffer.from(x.secret))) throw new HttpError(404, 'That code has expired.');
  if (Date.now() - x.created > PAIR_TTL) { pairs.delete(p.id); throw new HttpError(410, 'That code has expired.'); }
  if (!x.approved) return { waiting: true };
  pairs.delete(p.id);
  const by = accounts.sessionById(x.approved.sess);
  // The phone that approved it was signed out since (or its sign-in ran out): its approval goes with it.
  if (!by || by.expires < Date.now()) throw new HttpError(410, 'That code has expired.');
  const extra = { pairedBy: x.approved.sess, name: deviceNameOf(x.ua) };
  if (x.approved.profileId) {
    // Opened as the approver's own profile: they proved it on their phone, so no PIN needed on the TV — for no
    // longer than the phone itself keeps it: "remember on this device" off holds for 30 minutes on the TV too (see
    // the 30-minute rule in handle()), and a PIN the phone no longer has open isn't passed on at all.
    const prof = accounts.profile(x.approved.profileId);
    const ok = by.pinOk && by.pinOk[x.approved.profileId];
    const now = Date.now();
    // (Not opened at all then: the TV asks "Who's watching?" and the PIN.)
    if (!prof || !(prof.pin && prof.pin.hash)) {
      extra.profileId = x.approved.profileId;
      extra.pinOk = { [x.approved.profileId]: { at: now, until: now + 180 * 86400e3, via: 'pair' } };
    } else if (accounts.pinRemembered(by, prof.id)) {
      const short = typeof ok === 'number' || ok.until - ok.at <= 31 * 60e3;
      extra.profileId = prof.id;
      extra.pinOk = { [prof.id]: { at: now, until: short ? now + 30 * 60e3 : ok.until, via: 'pair' } };
    }
  }
  const token = accounts.newSession(clientIp(req), x.ua, extra);
  res.setHeader('Set-Cookie', accounts.cookie(token, secureReq(req)));
  log(`Signed in ${extra.name} with a code approved on ${(by && by.name) || 'another device'}`);
  return { ok: true };
}, 'public');
route('POST', '/api/pair/approve', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const b = await readObj(req);
  sweepPairs();
  const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Wrong codes are limited per device, so codes other TVs are showing can't be found by trying them all.
  const now = Date.now();
  const f = pairFails.get(ctx.sess.id);
  if (f && f.until > now && f.n >= 10) throw new HttpError(429, 'Too many wrong codes. Wait a few minutes.');
  const x = [...pairs.values()].find((y) => y.code === code);
  if (!x) {
    pairFails.set(ctx.sess.id, f && f.until > now ? { n: f.n + 1, until: f.until } : { n: 1, until: now + 10 * 60e3 });
    throw new HttpError(404, 'That code isn’t right, or it has expired. Check the TV for the current code.');
  }
  // (Already approved from another device and not yet collected by the TV: a second approval would quietly swap whose
  // sign-in — and profile — the TV gets. The same device may approve again, e.g. to change "as me".)
  if (x.approved && x.approved.sess !== ctx.sess.id) throw new HttpError(409, 'That code has already been approved on another device.');
  x.approved = { sess: ctx.sess.id, profileId: b.as === 'me' ? prof.id : null, by: prof.id };
  return { ok: true, device: deviceNameOf(x.ua) };
});
const { deviceName: deviceNameOf } = require('./lib/accounts');
const { qrSvg, qrTerminal } = require('./lib/qr');
// A QR code (SVG) for an address of this app, e.g. the TV's "Control from your phone" (opens its remote on the phone).
route('GET', '/api/qr', (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const text = String(q.get('text') || '').slice(0, 400);
  if (!/^https?:\/\/[^\s]+$/i.test(text)) throw new HttpError(400, 'A web address is needed');
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=3600' });
  res.end(qrSvg(text, { size: 240 }));
});

// ---- the plain-http "direct address": an https page hands this device over so http-only providers play directly
const handoffs = new Map(); // token → { sess, to, exp }
route('POST', '/api/handoff', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const base = String(settings().directAddress || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new HttpError(400, 'The admin hasn’t set a direct address.');
  const b = await readObj(req).catch(() => ({}));
  const to = typeof b.to === 'string' && /^#\/[\w/?=&%.,:+-]*$/.test(b.to) ? b.to : '#/home';
  for (const [k, v] of handoffs) if (v.exp < Date.now()) handoffs.delete(k);
  const token = crypto.randomBytes(24).toString('base64url');
  handoffs.set(token, { sess: ctx.sess.id, to, exp: Date.now() + 90e3 });
  return { url: `${base}/h/${token}` };
});
function handoffLanding(req, res, token) {
  const h = handoffs.get(token);
  handoffs.delete(token);
  const from = h && h.exp > Date.now() && accounts.sessionById(h.sess);
  // (A sign-in that ran out meanwhile isn't handed on — as with a TV's code approved by a phone, /api/pair/:id.)
  if (!from || from.expires < Date.now()) { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
  const extra = { profileId: from.profileId, pinOk: from.pinOk || {}, pairedBy: from.id, name: from.name };
  const tok = accounts.newSession(clientIp(req), req.headers['user-agent'], extra);
  res.writeHead(302, { Location: '/' + h.to, 'Set-Cookie': accounts.cookie(tok, secureReq(req)), 'Cache-Control': 'no-store' });
  res.end();
}

// ---- remote control: a phone drives a TV
/**
 * May this phone (its profile, its session) control that screen? Its own profile's screens, always. Anyone else's —
 * the admin's phone, a parent's on the kids' TV, the phone that signed a TV in — only once the person at that screen
 * said yes to it (remoteAllowed: asked with /api/devices/:conn/ask). Until then the phone doesn't see what's on it.
 */
function mayControl(prof, sessId, c) {
  if (!c || !prof) return false;
  if (c.pid === prof.id) return true;
  return remoteAllowed(sessId, c, prof.id);
}
// Phones a screen let in: "<screen's session>|<phone's session>" → { pid: the screen's profile then, until }.
// (For as long as the screen stays on that profile, 12 hours at most; and the screen can stop it.)
const remoteOk = new Map();
const remoteAsks = new Map(); // id → { from: phone's session, fromConn, name, device, to: screen's conn, at, no }
const REMOTE_OK_MS = 12 * 3600e3;
function remoteAllowed(sessId, c, by) {
  if (!sessId || !c || !c.pid) return false;
  const k = c.sess + '|' + sessId, a = remoteOk.get(k);
  if (!a) return false;
  if (a.by && by && a.by !== by) return false; // (allowed for the profile that asked: not for another one on that phone)
  if (a.pid !== c.pid || a.until < Date.now()) { remoteOk.delete(k); return false; }
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, a] of remoteOk) if (a.until < now) remoteOk.delete(k);
  for (const [id, a] of remoteAsks) if (now - a.at > 10 * 60e3) remoteAsks.delete(id);
}, 10 * 60e3).unref();
/** A phone asks to use another profile's screen as its remote: the screen is asked (allow / don't allow). */
route('POST', '/api/devices/:conn/ask', (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  if (prof.guest) throw new HttpError(403, 'Guests can’t use other screens as a remote.');
  const c = hub.conn(p.conn);
  if (!c || !c.pid || c.sess === ctx.sess.id) throw new HttpError(404, 'That device isn’t connected any more.');
  if (canControl(ctx, c)) return { ok: true };
  const now = Date.now();
  const mine = [...remoteAsks.values()].filter((a) => a.from === ctx.sess.id && a.to === c.id);
  if (mine.some((a) => a.no && now - a.no < 60e3)) throw new HttpError(429, 'They said no. Ask again in a minute.');
  const waiting = mine.find((a) => !a.no && now - a.at < 60e3);
  if (waiting) return { asked: true };
  if ([...remoteAsks.values()].filter((a) => a.from === ctx.sess.id && now - a.at < 60e3).length >= 5) throw new HttpError(429, 'Wait a minute before asking again.');
  const id = crypto.randomBytes(9).toString('base64url');
  remoteAsks.set(id, { from: ctx.sess.id, by: prof.id, fromConn: ctx.conn, name: prof.name, device: ctx.sess.name || '', to: c.id, at: now });
  hub.send(c, 'remote-ask', { id, from: prof.name, device: ctx.sess.name || '' });
  return { asked: true };
});
/** The screen's answer (only that screen can give it). */
route('POST', '/api/remote-ask/:id', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const a = remoteAsks.get(p.id);
  const c = a && hub.conn(a.to);
  if (!a || !c || c.sess !== ctx.sess.id) throw new HttpError(404, 'That request has gone.');
  const b = await readObj(req);
  const ok = b.allow === true;
  if (ok) { remoteOk.set(c.sess + '|' + a.from, { pid: c.pid, by: a.by, until: Date.now() + REMOTE_OK_MS }); remoteAsks.delete(p.id); } else a.no = Date.now();
  const back = a.fromConn && hub.conn(a.fromConn);
  if (back && back.sess === a.from) hub.send(back, 'remote-answer', { conn: c.id, name: c.deviceName || '', ok });
  return { ok: true };
});
/** The screen stops every phone it let in. */
route('POST', '/api/remote-ok/stop', (req, res, p, q, ctx) => {
  requireProfile(ctx);
  let n = 0;
  for (const k of [...remoteOk.keys()]) if (k.startsWith(ctx.sess.id + '|')) { remoteOk.delete(k); n++; }
  return { stopped: n };
});
function canControl(ctx, c) { return mayControl(ctx.profile, ctx.sess && ctx.sess.id, c); }
route('POST', '/api/devices/state', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  const b = await readObj(req);
  const me = hub.conn(String(b.conn || ''));
  if (!me || me.sess !== ctx.sess.id) return { ok: false };
  for (const id of (Array.isArray(b.to) ? b.to : []).slice(0, 10)) {
    const c = hub.conn(String(id));
    // The receiving phone must be allowed to control this device.
    if (c && mayControl(accounts.profile(c.pid), c.sess, me)) hub.send(c, 'devstate', { from: me.id, state: b.state || null });
  }
  return { ok: true };
});

// ---- casting: short-lived links a Chromecast/AirPlay receiver can open without signing in
const castSecret = crypto.randomBytes(32);
const castSign = (pathq, hours = 8) => {
  const exp = Math.floor(Date.now() / 1000) + hours * 3600;
  // (What the link opens: a conversion session's files, a signed proxy address, or one file of a media folder —
  // not every file in that folder.)
  const parts = pathq.split('?')[0].split('/');
  // (A portal's item — /api/proxy/stalker/<list>/<kind>/<id> — is signed whole; a proxy address as /api/proxy alone.)
  const keep = parts[2] === 'local' ? 5 : parts[2] === 'proxy' ? (parts[3] === 'stalker' ? parts.length : 3) : 4;
  const data = Buffer.from(JSON.stringify({ p: parts.slice(0, keep).join('/'), e: exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', castSecret).update(data).digest('base64url').slice(0, 24);
  return `/c/${data}.${sig}${pathq}`;
};
route('POST', '/api/cast/link', async (req, res, p, q, ctx) => {
  const prof = requireProfile(ctx);
  const { path: pq, hours, cast: castTo } = await readObj(req);
  if (!/^\/api\/(session|proxy|local|file)\b/.test(String(pq || ''))) throw new HttpError(400, 'Only stream addresses can be cast');
  // A playlist's file on this server (/api/file/<key>, web/js/player.js): only a title this profile may watch.
  const fm = String(pq).split('?')[0].match(/^\/api\/file\/([^/]+)$/);
  if (/^\/api\/file\b/.test(String(pq))) { if (!fm) throw new HttpError(400, 'Only stream addresses can be cast'); item(ctx, fm[1]); }
  // A media-folder file or a recording: only one this profile may watch.
  const lm = String(pq).split('?')[0].match(/^\/api\/local\/([^/]+)\/([^/]+)$/);
  if (/^\/api\/local\b/.test(String(pq)) && !lm) throw new HttpError(400, 'Only stream addresses can be cast');
  if (lm && lm[1] === 'dvr') { if (dvrHooks.dvrOwnerOk && !dvrHooks.dvrOwnerOk(prof, lm[2])) throw new HttpError(404, 'File not found'); }
  else if (lm) {
    const k = localItemKey(lm[1], lm[2]);
    if (!k) throw new HttpError(404, 'File not found');
    item(ctx, k); // (hidden or locked for this profile: refused)
  }
  // Only what this profile itself could open: its own conversion session, a proxy address (which carries its own
  // signature, checked when used), or a portal item it may watch — never a bare prefix that opens everyone's.
  const pathOnly = String(pq).split('?')[0];
  const sm = pathOnly.match(/^\/api\/session\/([A-Za-z0-9_-]+)\/[^/]+/);
  const st = pathOnly.match(/^\/api\/proxy\/stalker\/[^/]+\/(live|vod|ep)\/[^/]+$/);
  if (/^\/api\/session\b/.test(pathOnly)) {
    if (!sm) throw new HttpError(400, 'Only stream addresses can be cast'); // (one session's files — its id is only known to those playing it — never all of them)
  } else if (st) {
    if (st[1] !== 'ep') { const sit = catalog.items.find((x) => x.u === pathOnly || (x.alts || []).some((a) => a.u === pathOnly)); if (!sit) throw new HttpError(404, 'File not found'); item(ctx, sit.k); }
    else {
      // An episode: only of a series this profile may watch (its id is "<series>|<season>~<n>") — a hidden or locked
      // series' episodes were signed for anyone who knew the address.
      const em = pathOnly.match(/^\/api\/proxy\/stalker\/([^/]+)\/ep\/([^/]+)$/);
      let eid = em[2]; try { eid = decodeURIComponent(eid); } catch {}
      const sid = eid.split('|')[0];
      const show = catalog.items.find((x) => x.t === 'show' && [x.xt, ...(x.xts || [])].some((y) => y && y.kind === 'series' && y.l === em[1] && String(y.id) === sid));
      if (!show) throw new HttpError(404, 'File not found');
      item(ctx, show.k);
    }
  } else if (/^\/api\/proxy\b/.test(pathOnly) && pathOnly !== '/api/proxy') throw new HttpError(400, 'Only stream addresses can be cast');
  // (cast: it's a Chromecast's: kept through a pause — lib/media.js _idleFor.)
  if (sm && castTo === true) { const s = media.touch(sm[1]); if (s) s.cast = true; }
  // (hours: a TV's own player, signed for a day — see web/js/player.js signMedia — rather than a cast's 8 hours.)
  return { url: castSign(String(pq), clampInt(hours, 1, 24, 8)) };
});

// ---- admin
// A QR code of this server's address, for the setup guide's "open it on your phone" (web/js/setupguide.js).
route('GET', '/api/admin/qr', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const t = String(q.get('text') || '');
  if (!/^https?:\/\/[^\s]{1,200}$/.test(t)) throw new HttpError(400, 'Only a web address');
  return { svg: qrSvg(t, { size: 180 }) };
});
// ---- admin
let kindCounts = { items: null, n: 0, by: {} }; // how many channels, films… the catalogue has (items: a WeakRef — held here, a big catalogue that had been replaced stayed in memory beside the new one until Admin was opened again)
route('GET', '/api/admin', async (req, res, p, q, ctx) => {
  const who = requireAdmin(ctx);
  // A manager: names and how each list and guide is doing — no addresses, sign-in details, settings or devices.
  if (!who.admin) {
    const st = (x) => ({ ok: !!(x && x.ok), error: x && x.error ? scrub(String(x.error)).slice(0, 300) : null, count: (x && x.count) || 0, at: (x && x.at) || null });
    return {
      manager: true, settings: {},
      lists: lists.all().map((l) => ({ id: l.id, name: l.name, type: l.type, enabled: l.enabled !== false, status: st(l.status), refreshing: lists.running.has(l.id) })),
      guides: lists.guides().map((g) => ({ id: g.id, name: g.name, enabled: g.enabled !== false, status: st(g.status) })),
      profiles: accounts.profiles.map((x) => ({ id: x.id, name: x.name, avatar: x.avatar, kids: !!x.kids, admin: !!x.admin })),
      status: { version: cfg.version, catalog: { version: catalog.version, total: catalog.items.length }, errors: reports.summary() },
    };
  }
  const s = settings();
  // (3.0.10: counted once for each catalogue, not for each of Admin's pages and every 4 s while a list is refreshed.)
  if (!kindCounts.items || kindCounts.items.deref() !== catalog.items || kindCounts.n !== catalog.items.length) {
    kindCounts = { items: new WeakRef(catalog.items), n: catalog.items.length, by: {} };
    for (const it of catalog.items) kindCounts.by[it.t] = (kindCounts.by[it.t] || 0) + 1;
  }
  const counts = kindCounts.by;
  const use = listUsage();
  return {
    settings: adminSettingsView(),
    lists: lists.all().map((l) => ({ ...lists.view(l), uniq: (listCountsNow() || {})[l.id] || null, testing: !!(connTest.status(l.id) || {}).running, inUse: (use.get(l.id) || []).map((c) => ({ name: (accounts.profile(c.pid) || {}).name || '', device: c.deviceName, n: c.playing.n })) })), guides: lists.guides().map((g) => lists.guideView(g)),
    profiles: accounts.profiles.map((x) => ({ ...accounts.view(x), online: hub.online().includes(x.id) })),
    devices: accounts.sessionsList(),
    me: ctx.sess ? ctx.sess.id : null,
    status: {
      version: cfg.version, ffmpeg: media.available, ffmpegVersion: media.version, hw: media.hw, hwCheck: media.hwCheck, tonemap: media.canTonemap, encoders: [...media.encoders].filter((e) => /h264_/.test(e)),
      sessions: [...media.sessions.values()].map((x) => ({ id: x.id, label: x.label, owner: x.owner, transcode: x.transcode, hw: x.hw, height: x.height, startedAt: x.startedAt })),
      catalog: { version: catalog.version, total: catalog.items.length, counts, shows: catalog.shows.size, building: firstBuild() },
      epg: epg.stats(), tmdb: { enabled: tmdb.enabled(), error: tmdb.lastError, matched: tmdb.metaCount },
      mdblist: { enabled: mdblist.enabled(), rated: mdblist.count(), usedToday: mdblist.used(), error: mdblist.data.err || '', fill: mdblist.status }, intro: !!markers.detector,
      dataDir: D, listen: `${cfg.host}:${cfg.port}`, platform: `${process.platform} ${os.release()}`, node: process.version, uptime: Math.round(process.uptime()), mem: process.memoryUsage().rss, items: catalog.items.length,
      defaultPassword: accounts.d.site.isDefault, needsRestart: !!update.needsRestart, exportBase: `/k/${s.exportKey}`, alerts: accountAlerts(), errors: reports.summary(), disk: await diskState(),
      damaged: JsonFile.damaged.slice(-10).map((x) => ({ file: path.relative(D, x.file).replace(/\\/g, '/'), from: x.from, at: x.at })),
      unsaved: JsonFile.unsaved().slice(0, 5).map((x) => ({ file: path.relative(D, x.file).replace(/\\/g, '/'), why: x.why })),
      backupFailed,
      tz: { now: Intl.DateTimeFormat().resolvedOptions().timeZone, env: TZ_FROM_ENV }, docker: IN_DOCKER, lanUrls: lanUrls(),
    },
    watching: [...hub.conns].filter((c) => c.playing).map((c) => ({ pid: c.pid, device: c.deviceName, k: c.playing.k, n: c.playing.n, at: c.playing.at })),
  };
});
route('PUT', '/api/admin/settings', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const b = await readObj(req);
  const s = settings();
  let relayPushSoon = false; // (the relay's settings changed: sent to it once saved)
  const num = (k, min, max) => { if (k in b) s[k] = clampInt(b[k], min, max, s[k]); };
  // (Plain printable characters only: a curly quote or a line break pasted in made every request to a provider fail.)
  if (typeof b.userAgent === 'string') {
    const ua = b.userAgent.trim();
    if (ua && !/^[\x20-\x7e]{1,300}$/.test(ua)) throw new HttpError(400, 'The player name sent to providers (User-Agent) can only have plain letters, digits and punctuation — check for curly quotes or line breaks.');
    s.userAgent = ua || DEFAULT_SETTINGS.userAgent;
  }
  if (['direct-first', 'server', 'direct-only'].includes(b.routing)) s.routing = b.routing;
  if (['everyone', 'admin', 'off'].includes(b.subGen)) s.subGen = b.subGen; // (who may have subtitles made from a film's sound: lib/routes-p13.js)
  if (b.off && typeof b.off === 'object' && !Array.isArray(b.off)) s.off = Object.fromEntries(AREAS.filter((a) => b.off[a] === true).map((a) => [a, true]));
  if (Array.isArray(b.defaultLangs)) s.defaultLangs = b.defaultLangs.map(String);
  for (const k of ['showUnknownLang', 'adminOnlyProfiles', 'allowDownloads', 'allowParties', 'introDetection', 'tmdbAuto', 'tmdbAutoFix', 'copySurvey', 'copySurveyAtOnce', 'tmdbTitles', 'smartFailover', 'phoneDock', 'tapToPause', 'quickStart', 'warmStart', 'tmdbLangs', 'guestProfile', 'guestKids', 'guestAdult', 'noAdult', 'peopleAhead', 'exportNoLocked']) if (k in b) s[k] = !!b[k];
  if (['', '0', '1', '2', '3'].includes(String(b.guestMaxCert === undefined ? 'x' : b.guestMaxCert))) s.guestMaxCert = String(b.guestMaxCert);
  if (b.guestProfile === false) for (const id of [...accounts.guests.keys()]) accounts.endGuest(id); // (guests turned off: those in now leave)
  // TMDB: each episode's details when a series is opened ('open') or only when fetched here ('off'); its language.
  if (['open', 'off'].includes(b.tmdbEpisodes)) s.tmdbEpisodes = b.tmdbEpisodes;
  if (typeof b.tmdbLang === 'string' && /^([a-z]{2}(-[A-Z]{2})?)?$/.test(b.tmdbLang)) s.tmdbLang = b.tmdbLang;
  if (Array.isArray(b.hiddenGroups)) s.hiddenGroups = b.hiddenGroups.map(String);
  if (Array.isArray(b.hiddenKeys)) s.hiddenKeys = b.hiddenKeys.map(String);
  if (typeof b.transcodePreset === 'string' && /^(ultrafast|superfast|veryfast|faster|fast|medium)$/.test(b.transcodePreset)) s.transcodePreset = b.transcodePreset;
  if ('hwaccel' in b && ['', 'vaapi', 'nvenc', 'qsv', 'videotoolbox'].includes(b.hwaccel)) { s.hwaccel = b.hwaccel; media.hwFailed = false; media.hwCheck = null; }
  if (typeof b.tmdbKey === 'string' && !/^•/.test(b.tmdbKey)) s.tmdbKey = b.tmdbKey.trim();
  if (typeof b.mdblistKey === 'string' && !/^•/.test(b.mdblistKey)) { s.mdblistKey = b.mdblistKey.trim().slice(0, 100); setTimeout(mdblistFill, 5000); }
  if ('mdblistLibrary' in b) s.mdblistLibrary = !!b.mdblistLibrary;
  num('epgDays', 1, 21); num('epgPastDays', 0, 14); num('epgRefreshHours', 1, 168); num('transcodeCrf', 16, 35); num('transcodeMaxHeight', 240, 2160);
  num('maxTranscodes', 0, 32); num('maxSessions', 1, 64); num('remuxReadrate', 0, 10); num('lengthTolerance', 1, 10);
  // (The name alone, however it was pasted: "https://tv.example.com/" was saved as it was, and never matched anything.)
  if (Array.isArray(b.allowedHosts)) s.allowedHosts = b.allowedHosts.map((x) => String(x).trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '')).filter(Boolean);
  if (typeof b.timeZone === 'string') {
    const tz = b.timeZone.trim();
    if (tz && !validTz(tz)) throw new HttpError(400, `“${tz}” isn’t a time zone this server knows. It looks like Europe/London or America/New_York.`);
    s.timeZone = tz;
    applyTz();
  }
  if ('setupDone' in b) s.setupDone = !!b.setupDone;
  // Where each control sits in the player, per layout (Admin → Player layout; web/js/playerlayout.js). null: as built in.
  if ('playerLayout' in b) {
    const pl = cleanPlayerLayout(b.playerLayout);
    if (pl) s.playerLayout = pl; else delete s.playerLayout;
  }
  if (b.brand && typeof b.brand === 'object') {
    s.brand = {
      name: String(b.brand.name || '').trim().slice(0, 60) || s.brand.name,
      logo: typeof b.brand.logo === 'string' && b.brand.logo.length < 600000 ? b.brand.logo : s.brand.logo,
      accent: /^#[0-9a-f]{6}$/i.test(b.brand.accent || '') ? b.brand.accent : '',
    };
  }
  if (b.newExportKey) s.exportKey = crypto.randomBytes(12).toString('hex');
  if (Array.isArray(b.proxies)) {
    s.proxies = b.proxies.filter((x) => x && typeof x === 'object').slice(0, 20).map((x) => {
      const old = (s.proxies || []).find((y) => y.id === x.id);
      let url = String(x.url || '').trim();
      // The form shows passwords masked: keep the saved one.
      // (Only the password: the rest is what was typed — changing the host with the password left masked used to keep the old address and say "Saved".)
      if (old && /:•+@/.test(url)) url = unmaskProxy(url, old.url);
      if (url && !/^(https?|socks5h?|socks):\/\/[^\s]+$/i.test(url)) throw new HttpError(400, `“${url}” isn’t a proxy address (http://host:port or socks5://user:password@host:port).`);
      return { id: String(x.id || crypto.randomBytes(4).toString('hex')).slice(0, 20), name: String(x.name || '').trim().slice(0, 40) || 'Proxy', url, video: !!x.video };
    }).filter((x) => x.url);
  }
  if (typeof b.proxy === 'string') s.proxy = (s.proxies || []).some((x) => x.id === b.proxy) ? b.proxy : '';
  if (b.relay && typeof b.relay === 'object') {
    const r = { ...(s.relay || {}) };
    if (typeof b.relay.url === 'string') {
      const u = b.relay.url.trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(u)) throw new HttpError(400, 'The relay’s address looks like https://relay.example.com (or http://its-ip:8090).');
      r.url = u;
    }
    if (b.relay.newSecret || (r.url && !r.secret)) r.secret = newSecret();
    if ('all' in b.relay) r.all = !!b.relay.all;
    if ('proxy' in b.relay) { const v = String(b.relay.proxy || ''); r.proxy = v === 'list' || (s.proxies || []).some((x) => x.id === v) ? v : ''; }
    // How it handles films and episodes (made safe by relayCfg; sent to the relay below, once saved).
    if (b.relay.cfg && typeof b.relay.cfg === 'object') { r.cfg = relayCfg({ cfg: { ...relayCfg(r), ...b.relay.cfg } }); relayPushSoon = true; }
    s.relay = r;
  }
  if (typeof b.directAddress === 'string') {
    const d = b.directAddress.trim().replace(/\/+$/, '');
    if (d && !/^http:\/\/[^\s/]+$/i.test(d)) throw new HttpError(400, 'The direct address is a plain http address of this server, like http://192.168.1.20:8080');
    s.directAddress = d;
  }
  if (['ask', 'auto', 'off'].includes(b.directSwitch)) s.directSwitch = b.directSwitch;
  if ('tidyGroups' in b) s.tidyGroups = !!b.tidyGroups;
  if (Array.isArray(b.groupRules)) s.groupRules = b.groupRules.filter((r) => r && typeof r === 'object').slice(0, 300).map((r) => ({ match: String(r.match || '').trim().slice(0, 120), to: String(r.to || '').trim().slice(0, 60), hide: !!r.hide, types: Array.isArray(r.types) ? r.types.filter((t) => ['live', 'movie', 'show', 'radio'].includes(t)) : [] })).filter((r) => r.match);
  num('backupDays', 0, 60);
  // Smarter categories (Admin → Categories): put on every item again straight away (no rebuild needed).
  let smartChanged = false;
  if (b.smart && typeof b.smart === 'object') { const was = JSON.stringify(Smart.config(s)); s.smart = Smart.clean(b.smart, s.smart); smartChanged = JSON.stringify(Smart.config(s)) !== was; }
  settingsStore.save();
  if ('hwaccel' in b) await media.testHw().catch(() => null); // so Admin can say straight away whether it works
  if ('tmdbLangs' in b) relang('settings');
  if (smartChanged) { smartRetag('settings'); smartTrending(); if (!enrichJob) setTimeout(() => autoEnrich(), 5000); }
  if ('hiddenGroups' in b || 'hiddenKeys' in b || 'defaultLangs' in b || 'showUnknownLang' in b || 'groupRules' in b || 'tidyGroups' in b || 'tmdbTitles' in b || 'noAdult' in b) { if ('noAdult' in b) catalogNow = true; scheduleRebuild(100); }
  hub.toAll('settings', publicSettings());
  // (The relay's settings, or its address: sent to it now, and whether it took them shown on the page.)
  const relayPush = relayPushSoon || (b.relay && typeof b.relay === 'object' && ('url' in b.relay || b.relay.newSecret)) ? await relaySettingsPush().catch(() => null) : null;
  return relayPush ? { ...adminSettingsView(), _relayPush: relayPush } : adminSettingsView();
});
route('POST', '/api/admin/accounts/check', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const out = [];
  // (Every list with an account: Xtream, a playlist link from an Xtream panel, a portal — at the same time.)
  await Promise.all(lists.all().filter((x) => x.enabled && (lists.xtAccountOf(x) || x.type === 'stalker')).map(async (l) => out.push({ id: l.id, account: await lists.accountStatus(l.id, 0).catch(() => null) })));
  return out;
});
/** Provider accounts that run out soon (shown to the admin). */
function accountAlerts() {
  const out = [];
  for (const l of lists.all()) {
    const a = l.account;
    if (!l.enabled || !a) continue;
    if (a.expires) { const days = Math.floor((a.expires - Date.now()) / 86400e3); if (days <= 14) out.push({ kind: 'expiry', list: l.name, id: l.id, days }); }
    // (3.0.10: "Expired" isn't said twice of one that has run out.)
    if (a.status && !/^active$/i.test(a.status) && !(a.expires < Date.now() && a.expires && /expired/i.test(a.status))) out.push({ kind: 'status', list: l.name, id: l.id, status: a.status });
  }
  // (The most pressing first: a device is told of the first one only, and one running out in 13 days hid one that had stopped. 3.0.10)
  const when = (x) => (x.kind === 'status' ? -1 : x.days);
  return out.sort((x, y) => when(x) - when(y));
}
// Account details once a day (expiry, connections), without waiting for the next list refresh.
// (Each list's account a few times a day; a new list's within a few minutes.)
const checkAccounts = () => { for (const l of lists.all()) if (l.enabled && (lists.xtAccountOf(l) || l.type === 'stalker') && (!l.account || !l.account.checkedAt || Date.now() - l.account.checkedAt > 20 * 3600e3) && !(l.account && l.account.errorAt && Date.now() - l.account.errorAt < 3600e3)) lists.accountStatus(l.id, 0).catch(() => {}); };
setInterval(checkAccounts, 5 * 60e3).unref();
// How the relay handles films and episodes (Admin → Stream relay → Films and episodes): sent to it (relay 8 and later)
// when saved, when it turns out to have others (relayFinished below), and every 10 minutes; it keeps them on its disk.
let relayPushed = { tag: '', at: 0, res: null };
async function relaySettingsPush() {
  const r = relayOf.conf();
  if (!r) return null;
  const w = relayWire(r);
  const res = await pushRelaySettings(r.url, r.secret, w, fetch);
  relayPushed = { tag: res.ok ? w.tag : '', at: Date.now(), res };
  if (res.ok) relayFinished.shares(); // (a relay that takes these is newer than the one that began sharing: known before the first film after a restart)
  if (!res.ok && !res.old) log(`Stream relay: its settings couldn’t be sent (${res.error || 'it didn’t take them'})`);
  return res;
}
setTimeout(() => { if (relayOf.conf()) relaySettingsPush().catch(() => {}); }, 20e3).unref();
setInterval(() => { if (relayOf.conf()) relaySettingsPush().catch(() => {}); }, 10 * 60e3).unref();
// What's on the relay's disk now, and whether it has the admin's settings (for the page; quicker than the full test).
route('GET', '/api/admin/relay/status', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const r = relayOf.conf();
  if (!r) return { ok: false, error: 'Save the relay’s address first.' };
  const out = await testRelay(r.url, r.secret, fetch);
  const mine = bundledRelay();
  if (out.ok && mine) out.latest = mine.version;
  // (Not the admin's settings — a relay just set up, or started without its folder: sent now.)
  if (out.ok && Number(out.version) >= 8) {
    out.settingsOk = out.cfg === relayWire(r).tag;
    if (!out.settingsOk) { const pr = await relaySettingsPush().catch(() => null); if (pr && pr.ok) { out.settingsOk = true; if (pr.disk) out.disk = pr.disk; } }
  }
  return out;
});
// Clears the relay's disk: every film nobody is watching right now.
route('POST', '/api/admin/relay/clear', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const r = settings().relay || {};
  if (!r.url || !r.secret) return { ok: false, error: 'Save the relay’s address first.' };
  return clearRelay(r.url, r.secret, fetch);
});
// The stream relay: its secret (to copy onto the relay machine) and a test that it's there with the same secret.
route('GET', '/api/admin/relay/secret', (req, res, p, q, ctx) => { requireAdmin(ctx); return { secret: (settings().relay || {}).secret || '' }; });
route('POST', '/api/admin/relay/test', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const r = settings().relay || {};
  if (!r.url || !r.secret) return { ok: false, error: 'Save the relay’s address first.' };
  const out = await testRelay(r.url, r.secret, fetch);
  // Relay 8 and later: has the admin's settings for films and episodes (sent now if not), and what's on its disk.
  if (out.ok && Number(out.version) >= 8) {
    if (out.cfg !== relayWire(r).tag) { const pr = await relaySettingsPush().catch(() => null); out.settingsOk = !!(pr && pr.ok); if (pr && pr.disk) out.disk = pr.disk; } else out.settingsOk = true;
  }
  const mine = bundledRelay();
  if (out.ok && mine) { out.latest = mine.version; out.outdated = String(out.version) !== mine.version; }
  // The address providers see when the relay connects itself (its own, or its VPN's: docs/stream-relay.md).
  const own = out.ok ? await testRelayProxy(r.url, r.secret, '', fetch).catch(() => ({ ok: false })) : null;
  if (own && own.ok && own.ip) out.ownIp = own.ip;
  // Its proxies: and through each proxy it would use.
  if (out.ok && relayProxyMode()) {
    const used = new Map();
    if (relayProxyMode() === 'list') {
      for (const l of lists.all()) { if (!relayOf.uses(l.id)) continue; const px = listProxy(l.id); if (px) used.set(px.url, px.name || 'Proxy'); }
    } else { const px = proxyById(relayProxyMode()); if (px) used.set(px.url, px.name || 'Proxy'); }
    out.proxies = [];
    for (const [url, name] of [...used].slice(0, 5)) {
      const t = await testRelayProxy(r.url, r.secret, url, fetch);
      // (A relay older than version 4 ignores proxies: the address seen is its own.)
      if (t.ok && own.ok && t.ip && t.ip === own.ip) { t.ok = false; t.error = 'The relay isn’t using the proxy — update the relay (version 4 or later uses proxies).'; }
      out.proxies.push({ name, ...t });
    }
    if (!used.size) out.proxyNote = relayProxyMode() === 'list' ? 'None of the lists that use the relay has a proxy, so it connects to providers itself.' : 'That proxy isn’t there any more.';
  }
  return out;
});
// Sends this server's relay.js to the relay, which swaps it in and restarts (a few seconds without the relay).
route('POST', '/api/admin/relay/update', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const r = settings().relay || {};
  if (!r.url || !r.secret) return { ok: false, error: 'Save the relay’s address first.' };
  return updateRelay(r.url, r.secret, fetch);
});
route('POST', '/api/admin/proxy/test', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const b = await readObj(req);
  let url = String(b.url || '').trim();
  const saved = (settings().proxies || []).find((x) => x.id === b.id);
  if (saved && /:•+@/.test(url)) url = unmaskProxy(url, saved.url);
  try { return await testProxy(url); } catch (e) { return { ok: false, error: (e.cause && e.cause.message) || e.message }; }
});
/** Settings as the admin page sees them (secrets masked). */
function adminSettingsView() {
  const s = settings();
  return { ...s, _hwCheck: media.hwCheck, tmdbKey: s.tmdbKey ? '••••' + s.tmdbKey.slice(-4) : '', mdblistKey: s.mdblistKey ? '••••' + s.mdblistKey.slice(-4) : '', proxies: (s.proxies || []).map((x) => ({ ...x, url: x.url.replace(/:([^:@/]+)@/, ':••••@') })), relay: { url: (s.relay || {}).url || '', all: (s.relay || {}).all !== false, hasSecret: !!(s.relay || {}).secret, proxy: (s.relay || {}).proxy || '', cfg: relayCfg(s.relay || {}) } };
}
route('POST', '/api/admin/password', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const { next } = await readObj(req);
  accounts.setSitePassword(next, ctx.sess._key);
  dropStaleConns(); // (every other device was signed out)
  return { ok: true };
});
route('POST', '/api/admin/lists', async (req, res, p, q, ctx) => { requireAdmin(ctx); return lists.add(await readObj(req), undefined, { wait: 45000 }); });
route('POST', '/api/admin/lists/upload', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const buf = await readBody(req, 400 * 1024 * 1024);
  return lists.add({ type: 'file', name: q.get('name') || '', fileName: q.get('fileName') || '', lang: q.get('lang') || '' }, buf, { wait: 45000 });
});
route('PUT', '/api/admin/lists/:id', async (req, res, p, q, ctx) => { requireAdmin(ctx); return lists.update(p.id, await readObj(req)); });
route('PUT', '/api/admin/lists/:id/file', async (req, res, p, q, ctx) => { requireAdmin(ctx); return lists.replaceFile(p.id, await readBody(req, 400 * 1024 * 1024)); });
route('DELETE', '/api/admin/lists/:id', (req, res, p, q, ctx) => { requireAdmin(ctx); lists.remove(p.id); return { ok: true }; });
// Connection test: how many streams of each kind the list plays at once (Admin → Lists).
/** A provider address (and the headers it needs) as this server should fetch it: through the stream relay when the list uses it. */
const viaRelay = (url, headers, listId) => (/^https?:\/\//i.test(url || '') && relayOf.uses(lists.ownerOf(url) || listId) ? { url: relayWrapped(url, headers || {}), headers: {} } : null);
const connTest = new ConnTest({ lists, catalog, headers: (h) => proxy.headers({ h }), usage: (id) => listUsage().get(id) || [], log, via: viaRelay });
route('POST', '/api/admin/lists/:id/conntest', async (req, res, p, q, ctx) => { requireAdmin(ctx); const b = await readObj(req).catch(() => ({})); return connTest.start(p.id, { kinds: Array.isArray(b.kinds) ? b.kinds : null }); });
route('GET', '/api/admin/lists/:id/conntest', (req, res, p, q, ctx) => { requireAdmin(ctx); lists.get(p.id); return { job: connTest.status(p.id), saved: lists.get(p.id).connTest || null }; });
route('DELETE', '/api/admin/lists/:id/conntest', (req, res, p, q, ctx) => { requireAdmin(ctx); return connTest.stop(p.id); });
// A big list can take minutes (download, read, rebuild the catalogue): wait up to 45 s, then answer "still going"
// (a page behind Cloudflare gives up after 100 s with "Server error 524"). The list's row shows when it's done.
/** A proxy address typed with its password shown masked (•••): the saved password put back, everything else as typed. */
function unmaskProxy(typed, saved) {
  let pw = '';
  try { pw = new URL(saved).password; } catch {}
  return pw ? typed.replace(/:•+@/, ':' + pw + '@') : saved;
}
// (A manager gets "done", "still going" or what went wrong with any address taken out — not the list itself.)
const forManager = (who, job) => (who.admin ? job : job.then((r) => (r && r.running ? { running: true } : { ok: true }), (e) => { throw new HttpError((e && e.status) || 502, scrub(String((e && e.message) || 'That didn’t work.')).slice(0, 300)); }));
route('POST', '/api/admin/lists/:id/refresh', async (req, res, p, q, ctx) => {
  const who = requireAdmin(ctx);
  const job = lists.refresh(p.id);
  const late = new Promise((ok) => setTimeout(() => ok({ running: true }), 45000).unref());
  return forManager(who, Promise.race([job, late]));
});
route('POST', '/api/admin/guides/:id/refresh', async (req, res, p, q, ctx) => {
  const who = requireAdmin(ctx);
  const late = new Promise((ok) => setTimeout(() => ok({ running: true }), 45000).unref());
  return forManager(who, Promise.race([lists.refreshGuide(p.id).then((g) => lists.guideView(g)), late]));
});
route('POST', '/api/admin/lists-order', async (req, res, p, q, ctx) => { requireAdmin(ctx); lists.reorder((await readObj(req)).ids || []); return { ok: true }; });
// (3.0.10: "still going" after 45 s, as for a refresh: a Schedules Direct lineup takes minutes, and behind Cloudflare
// adding one ended in an error page while the guide came.)
route('POST', '/api/admin/guides', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const job = lists.addGuide(await readObj(req)); // (a wrong address or login: said at once)
  const late = new Promise((ok) => setTimeout(() => ok({ running: true }), 45000).unref());
  return Promise.race([job.then((g) => lists.guideView(g)), late]);
});
// Schedules Direct (lib/schedulesdirect.js): the lineups on the admin's account, to add one as a guide.
route('POST', '/api/admin/schedulesdirect/lineups', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  try { return { lineups: await lists.sdLineups(await readObj(req)) }; } catch (e) { throw new HttpError(e.status || 502, e.message); }
});
route('PUT', '/api/admin/guides/:id', async (req, res, p, q, ctx) => { requireAdmin(ctx); return lists.guideView(lists.updateGuide(p.id, await readObj(req))); });
route('DELETE', '/api/admin/guides/:id', (req, res, p, q, ctx) => { requireAdmin(ctx); lists.removeGuide(p.id); return { ok: true }; });
route('PUT', '/api/admin/profiles/:id', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const b = await readObj(req);
  // (The admin's own PIN changed here: this device keeps it; every other device needs the new one.)
  const prof = accounts.update(p.id, b, { byAdmin: true, sess: p.id === ctx.profile.id ? ctx.sess : null });
  recs.touch(prof.id, 2000);
  hub.toAll('profiles', {});
  hub.toProfile(prof.id, 'profile', {});
  if ('pin' in b) dropStaleConns();
  return accounts.view(prof);
});
route('DELETE', '/api/admin/profiles/:id', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  accounts.remove(p.id); userdata.remove(p.id); social.forgetProfile(p.id);
  hub.toProfile(p.id, 'removed', {});
  dropStaleConns();
  hub.toAll('profiles', {});
  return { ok: true };
});
route('POST', '/api/admin/profiles/:id/make-admin', (req, res, p, q, ctx) => { const a = requireAdmin(ctx); accounts.transferAdmin(a.id, p.id); hub.toAll('profiles', {}); hub.toProfile(p.id, 'profile', {}); hub.toProfile(a.id, 'profile', {}, ctx.conn); return { ok: true }; }); // (3.0.9: both profiles' devices: the new admin's had no Admin button until reloaded)
route('POST', '/api/admin/devices/prune', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const body = await readObj(req).catch(() => ({}));
  const days = Math.max(1, Math.min(365, +body.days || 30));
  const removed = accounts.endIdleSessions(days, ctx.sess && ctx.sess.id);
  dropStaleConns();
  return { ok: true, removed };
});
// (Signing a device out also ends its live connection, which would otherwise keep getting messages and commands.)
route('DELETE', '/api/admin/devices/:id', (req, res, p, q, ctx) => { requireAdmin(ctx); accounts.endSession(p.id); dropStaleConns(); return { ok: true }; });
route('GET', '/api/admin/groups', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const groups = new Map();
  const langs = {};
  const add = (it) => {
    const key = it.g;
    const e = groups.get(key) || { name: key, count: 0, types: {}, langs: {} };
    e.count++; e.types[it.t] = (e.types[it.t] || 0) + 1;
    for (const l of it.lg.length ? it.lg : ['?']) { e.langs[l] = (e.langs[l] || 0) + 1; langs[l] = (langs[l] || 0) + 1; }
    groups.set(key, e);
  };
  for (const l of lists.all()) { const parsed = lists.parsed.get(l.id); if (!parsed) continue; }
  for (const it of catalog.items) if (it.t !== 'episode') add(it);
  for (const g of settings().hiddenGroups) if (!groups.has(g)) groups.set(g, { name: g, count: 0, types: {}, langs: {}, hidden: true });
  // (The adult (18+) entries the lists hold, by provider category, for the switch that leaves them out for everyone.)
  return { groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)), langs, adult: catalog.adultInfo() };
});
route('POST', '/api/admin/tmdb/test', async (req, res, p, q, ctx) => { requireAdmin(ctx); try { return { ok: await tmdb.test() }; } catch (e) { return { ok: false, error: e.message }; } });

// ---- Ratings from more places, and lists, from MDBList (lib/mdblist.js; Admin → Recommendations) — 3.0.0
route('POST', '/api/admin/mdblist/test', async (req, res, p, q, ctx) => { requireAdmin(ctx); return mdblist.test(); });
route('POST', '/api/admin/mdblist/fill', async (req, res, p, q, ctx) => { requireAdmin(ctx); if (!mdblist.enabled()) throw new HttpError(400, 'Add an MDBList key first.'); mdblistFill(true); return { ok: true, status: mdblist.status }; });
route('GET', '/api/admin/mdblist', (req, res, p, q, ctx) => { requireAdmin(ctx); return { enabled: mdblist.enabled(), rated: mdblist.count(), usedToday: mdblist.used(), error: mdblist.data.err || '', fill: mdblist.status }; });
/** A title's ratings from IMDb, Rotten Tomatoes, Metacritic, Letterboxd… for its page: { ratings: [{ src, label, value, votes, url }] }. */
route('GET', '/api/title/:k/ratings', async (req, res, p, q, ctx) => {
  requireProfile(ctx);
  let it = item(ctx, p.k);
  if (it.t === 'episode' && it.sk) it = catalog.get(it.sk) || it;
  if ((it.t !== 'movie' && it.t !== 'show') || !mdblist.enabled()) return { ratings: [] };
  const m = tmdb.meta.data.m[it.k], id = (m && m.tmdb) || it.tmdb;
  if (!id) return { ratings: [] };
  let r = null;
  try { r = await mdblist.media(it.t, id); } catch { r = mdblist.cached(it.t, id); }
  if (!r) return { ratings: [] };
  const { SOURCES } = require('./lib/mdblist');
  const label = Object.fromEntries(SOURCES);
  // (The page already shows TMDB's own rating.)
  const ratings = r.ratings.filter((x) => x.src !== 'tmdb').sort((a, b) => SOURCES.findIndex((s) => s[0] === a.src) - SOURCES.findIndex((s) => s[0] === b.src)).map((x) => ({ ...x, label: label[x.src] || x.src }));
  // (Its library ratings follow what its page found.)
  const mr = mdblist.compactOf(it.t, id);
  if (mr) { if (mr.i > 0) it.ri = mr.i; if (mr.t >= 0) it.rtm = mr.t; }
  return { ratings, imdb: r.imdb || '' };
});
/** The ratings found since the catalogue was built, on its titles (as applyMeta puts them there); devices told if any changed. */
async function mdblistOn() {
  const items = catalog.items, meta = tmdb.meta.data.m;
  let n = 0;
  await Catalog.runSliced((function* () {
    for (let i = 0; i < items.length; i++) {
      if ((i & 1023) === 0) yield;
      const it = items[i], m = it.t === 'movie' || it.t === 'show' ? meta[it.k] : null;
      const mr = m && m.tmdb ? mdblist.compactOf(it.t, m.tmdb) : null, ri = mr && mr.i > 0 ? mr.i : undefined, rtm = mr && mr.t >= 0 ? mr.t : undefined;
      if (!m || (it.ri === ri && it.rtm === rtm)) continue;
      if (ri) it.ri = ri; else delete it.ri;
      if (rtm !== undefined) it.rtm = rtm; else delete it.rtm;
      n++;
    }
  })());
  if (n && items === catalog.items) { catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); } // (built again meanwhile: they went on then)
}
/**
 * The library's IMDb and Rotten Tomatoes ratings (for sorting): a few minutes after the start, and twice a day, the
 * films and series with a TMDB match that weren't asked for in three weeks, many at a time. When enough changed
 * they go on the titles there and then. (3.0.10: the whole catalogue was built again for them.)
 */
function mdblistFill(now) {
  if (!mdblist.enabled() || settings().mdblistLibrary === false || mdblist.filling) return;
  const titles = [];
  for (const it of catalog.items) {
    if (it.t !== 'movie' && it.t !== 'show') continue;
    const m = tmdb.meta.data.m[it.k], id = (m && m.tmdb) || it.tmdb;
    if (id) titles.push({ type: it.t, id: String(id) });
  }
  mdblist.fill(titles).then((got) => {
    if (got > 0) log(`MDBList: ratings for ${got} titles`);
    if (got >= (now ? 1 : 25)) return mdblistOn();
  }).catch((e) => log('MDBList:', e.message));
}
{ const t1 = setTimeout(() => mdblistFill(), 5 * 60e3); if (t1.unref) t1.unref(); const t2 = setInterval(() => mdblistFill(), 12 * 3600e3); if (t2.unref) t2.unref(); }
let enrichJob = null;
let enrichCounts = null; // (Admin → Recommendations: the counts, kept for a moment)
/**
 * startEnrich in the background, after a build. (3.0.9: the titles whose match is doubtful are looked for in slices first — comparing the names of
 * 73,000 titles with TMDB's in one go held the server up for half a second, a minute after every build.)
 */
async function autoEnrich() {
  await detailsIn; // (sooner, a title not read yet would be read there and then, each piece with everyone waiting)
  try {
    if (enrichJob || !tmdb.enabled() || settings().tmdbAuto === false) return;
    // (3.0.10: those with something to look up too, by a quick look: going through all of them again was as long a wait.)
    const items = catalog.items, doubtful = [], maybe = [];
    const meta = tmdb.meta.data.m, map = tmdb.map.data.m, extras = tmdb.wantExtras();
    await Catalog.runSliced((function* () {
      for (let i = 0; i < items.length; i++) {
        if ((i & 511) === 0) yield;
        const it = items[i];
        if (it.t !== 'movie' && it.t !== 'show') continue;
        const bad = tmdb.doubtful(it), d = meta[it.k], m = map[it.k];
        if (bad) doubtful.push(it);
        if (bad || !d || (extras && !d.x) || (m && (m.re || (!m.id && !m.none)))) maybe.push(it);
      }
    })());
    if (items !== catalog.items) return; // (built again meanwhile: done after that build)
    startEnrich(true, { doubtful, maybe });
  } catch (e) { log('TMDB:', e.message); }
}
/**
 * Fill in posters, plots, genres, cast and directors from TMDB — started by the admin, and automatically in the
 * background whenever the catalogue changes. Devices get the new details every few minutes (and at the end).
 *   mode 'visible'  titles the household can see that have no details yet (the automatic one)
 *        'missing'  every title without details, whatever its language
 *        'all'      every title again (refreshes details already fetched)
 *        'groups'   titles in the chosen categories (`groups`: ["movie|Action", "show|Netflix Series"]), refetching
 *   types: ['movie','show'] to limit it; also skips titles TMDB had no match for unless `retry`.
 */
function startEnrich(auto = false, opts = {}) {
  if (enrichJob || !tmdb.enabled()) return enrichJob ? enrichJob.status : null;
  if (auto && settings().tmdbAuto === false) return null; // (Admin → Recommendations: new titles only when asked)
  const mode = auto ? 'visible' : opts.mode || 'visible';
  const types = new Set(Array.isArray(opts.types) && opts.types.length ? opts.types : ['movie', 'show']);
  const groups = new Set((opts.groups || []).map(String));
  const meta = tmdb.meta.data.m, map = tmdb.map.data.m;
  // (One not found before, whose name has other forms that weren't searched for then — "Vampire Carnival, Crave": once.)
  // (Asked for again after a while: lib/tmdb.js askAgain. By itself only so many a day, the newer films apart from the
  // rest: thousands of a big list's films aren't on TMDB, and all of them would come due on the same day. 3.0.10)
  const day = Math.floor(Date.now() / 86400e3), left = tmdb.againLeft && tmdb.againLeft.day === day ? tmdb.againLeft : (tmdb.againLeft = { day, new: 300, old: 200 });
  const again = (it) => { const w = tmdb.askAgain(it); return !!w && (!auto || left[w]-- > 0); };
  const noMatch = (it) => map[it.k] && map[it.k].none && !(opts.retry && !map[it.k].manual) && (map[it.k].sn || map[it.k].manual || !Titles.searchNames(it.n).length) && !(visible(it) && again(it));
  const filters = accounts.profiles.map((pr) => catalog.filterFor(pr));
  const visible = (it) => filters.some((f) => f.test(it));
  // Titles matched to a film years apart from them — a name search for a title with no year ("Resident Evil" added
  // in 2020 → the 2026 film), or a provider's wrong TMDB number ("Fall" 2022 → "Fall 2: Deadpoint") — or to a
  // better-known film whose title only has their name in it ("Men" → "12 Angry Men"): looked up again
  // (tmdb.doubtful).
  // (3.0.10: there and then, the wrong poster, plot and year taken off first. The whole catalogue was built again before
  // the look-up — a second build after nearly every refresh, for one title — and mostly the same entry was found again.)
  const doubted = new Map(); // key → its match and details before; whether that may have put it together with another title
  // (Not answered — TMDB away, the key refused, stopped: as they were, and looked up another time.)
  const putBack = () => {
    let n = 0;
    for (const [k, was] of doubted) {
      const m = map[k];
      if (!m || m.id || m.none) continue;
      map[k] = was.m; meta[k] = was.d; n++;
      const it = catalog.get(k);
      if (it) applyMeta(it, was.d);
    }
    if (n) { tmdb.map.save(); tmdb.meta.save(); }
  };
  if (auto || mode === 'visible' || mode === 'missing') {
    for (const it of opts.doubtful || catalog.items) {
      if ((it.t !== 'movie' && it.t !== 'show') || !types.has(it.t) || !tmdb.doubtful(it) || !(mode === 'missing' || visible(it))) continue;
      // (A wrong number from the provider: not used again — the name is looked up instead. rc: once — what that
      // finds stays: see tmdb.doubtful.)
      doubted.set(it.k, { m: map[it.k], d: meta[it.k], joined: !!((it.alts || it.xts) && catalog.tmdbOf(it.k, it)) });
      map[it.k] = tmdb.again(map[it.k]);
      unMeta(it, meta[it.k]);
      delete meta[it.k];
    }
    if (doubted.size) {
      tmdb.map.save(); tmdb.meta.save();
      log(`TMDB: ${doubted.size === 1 ? '1 title was' : `${doubted.size} titles were`} matched to a film or series years apart from them, or to a better-known one whose title only has their name in it — looking them up again`);
    }
  }
  // (Smarter categories want each title's streaming services and keywords: details from before those were kept are fetched again.)
  const extras = tmdb.wantExtras();
  let todo = (opts.maybe || catalog.items).filter((it) => {
    if (!types.has(it.t)) return false;
    if (mode === 'groups') return groups.has(`${it.t}|${it.g}`) && !(map[it.k] && map[it.k].none && map[it.k].manual);
    if (mode === 'all') return !(map[it.k] && map[it.k].manual) && !noMatch(it);
    if (map[it.k] && map[it.k].re && (mode === 'missing' || visible(it))) return true; // (its name is read better now: reMatched)
    if (meta[it.k] && extras && !meta[it.k].x && (mode === 'missing' || visible(it))) return true;
    // (Details but a match emptied to be looked up again: a merged copy's, before 3.0.10. Never looked up since: now.)
    const lost = meta[it.k] && map[it.k] && !map[it.k].id && !map[it.k].none;
    if ((meta[it.k] && !lost) || noMatch(it)) return false;
    return mode === 'missing' || visible(it);
  });
  if (!todo.length) return { running: false, total: 0, done: 0, mode, nothing: true }; // (none doubted then either: those are to do)
  // What the household watches comes first, then what it can see; titles in languages nobody uses last.
  const mine = new Set();
  for (const pr of accounts.profiles) { const d = userdata.of(pr.id).data; for (const h of d.history) mine.add(h.sk || h.k); for (const k of d.list) mine.add(k); }
  const rank = (it) => (mine.has(it.k) ? 0 : visible(it) ? 1 : 2) * 2 + (meta[it.k] ? 1 : 0); // (titles with no details at all before extras)
  todo = todo.map((it, i) => ({ it, r: rank(it), i })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.it);
  // (Those asked for again by a better name: as they are meanwhile, what they had taken off if it's another film.)
  for (const it of todo) if (map[it.k] && map[it.k].re && meta[it.k]) doubted.set(it.k, { m: map[it.k], d: meta[it.k], joined: false });
  const refresh = mode === 'all' || mode === 'groups';
  if (refresh) for (const it of todo) { if (map[it.k] && !map[it.k].manual) { if (map[it.k].none) delete map[it.k]; } if (meta[it.k]) meta[it.k].at = 0; }
  if (opts.retry) for (const it of todo) if (map[it.k] && map[it.k].none && !map[it.k].manual) delete map[it.k];
  log(`TMDB: ${auto ? 'filling in' : `fetching (${mode})`} details for ${todo.length} titles`);
  let lastPush = Date.now();
  let pushed = 0, news = 0; // (news: titles whose details changed. One looked up again that came out the same is none.)
  let apart = false; // (a wrong match that may have put two titles together: only a build takes them apart)
  // (3.0.9: only when something was found since the last time. A title TMDB has no page for, or whose look-up fails, is
  // tried again after every build: the catalogue then got a new version for nothing, a minute after each build — even
  // one that had come out the same as before — and every device loaded it again, TVs and consoles all of it.)
  const push = () => { lastPush = Date.now(); if (news === pushed) return; pushed = news; catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); };
  const tagger = catalog.tagger ? catalog.tagger() : null;
  const retag = (it) => { if (tagger && tagger.on) { const sc = tagger.tag(it); if (sc && sc.length) it.sc = sc; else delete it.sc; } };
  const label = mode === 'groups' ? [...groups].map((g) => g.split('|').slice(1).join('|')).slice(0, 3).join(', ') + (groups.size > 3 ? ` +${groups.size - 3}` : '') : '';
  enrichJob = { status: { running: true, total: todo.length, done: 0, found: 0, missed: 0, current: '', started: Date.now(), auto, mode, label } };
  enrichCounts = null;
  const job = enrichJob;
  tmdb.enrich(todo, {
    onStart: (it) => { job.status.current = it.n; },
    onItem: (it, m) => { const was = doubted.get(it.k); if (was && was.m.re && String(was.d.tmdb) !== String(m.tmdb)) unMeta(it, was.d); applyMeta(it, m); fixSoon.add(it.k); retag(it); job.status.found++; if (Date.now() - lastPush > 5 * 60e3) push(); },
    onDone: (it, m) => {
      job.status.done++; if (!m) job.status.missed++;
      const was = doubted.get(it.k), now = map[it.k];
      if (!was) { if (m) news++; return; }
      if (!now || (!now.id && !now.none) || String(now.id) === String(was.m.id)) return; // (no answer: putBack; or the same again)
      news++;
      if (was.joined) apart = true;
      if (!m) { if (was.m.re) unMeta(it, was.d); retag(it); }
    },
    stop: () => enrichJob !== job,
    fresh: refresh,
  }).catch((e) => { job.status.error = e.message; }).finally(() => {
    putBack();
    push();
    // Titles that are now known to be one TMDB entry ("Austin Powers 2: The Spy Who Shagged Me" and "Austin Powers:
    // The Spy Who Shagged Me"): they become one title, with every copy as a source, when the catalogue is built again.
    // (3.0.10: one or two of them after a refresh, as nearly each one brings: with the next build, or a quarter of an hour
    // later if none comes. A build of its own for them, half a minute later, was one more new catalogue for every device.)
    const wait = (n) => (auto && n <= 3 ? 15 * 60e3 : 30e3);
    if (apart) tmdbRebuild(wait(1));
    else if (job.status.found) sameTmdbPending().then((n) => { if (n && tmdbRebuild(wait(n))) log(`TMDB: titles found to be the same film or series — ${wait(n) > 60e3 ? 'they’re put together when the catalogue is next built, in a quarter of an hour at the latest' : 'building the catalogue again to put them together'}`); });
    job.status.running = false; job.status.finished = Date.now(); job.status.current = '';
    lastEnrich = job.status;
    if (enrichJob === job) enrichJob = null;
    // (New details in: the matches are checked against what the provider says — lib/tmdbfix.js.)
    // (3.0.9: those titles only. Every new film or two had all 75,000 titles and their 85,000 copies gone over again,
    // several times a day besides the six-hourly check.)
    if (job.status.found) scheduleTmdbFix(2 * 60e3, true);
  });
  return job.status;
}
let lastEnrich = null;
/** Every title's language again (TMDB's original language: applyLang), for devices to get when any changed. */
function relang(why) {
  const meta = tmdb.meta.data.m;
  let n = 0;
  for (const it of catalog.items) {
    if (it.t !== 'movie' && it.t !== 'show') continue;
    const before = String(it.lg || '');
    applyLang(it, meta[it.k]);
    if (String(it.lg || '') !== before) n++;
  }
  if (n) { catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); log(`Languages from TMDB: ${n.toLocaleString('en-US')} films and series changed (${why})`); }
  return n;
}
let langsFilled = false, langsFilling = false; // (langsFilling: it's going through every title's details: see jobsAfterCatalog)
async function backfillLangs() {
  await detailsIn;
  if (langsFilled) return;
  langsFilled = langsFilling = true;
  try { const n = await tmdb.backfillLanguages(); if (n) { log(`TMDB: original languages of ${n.toLocaleString('en-US')} titles read from saved answers`); relang('saved TMDB answers'); } } catch (e) { langsFilled = false; log('TMDB languages:', e.message); } // (not done: again after the next build — the titles already filled in are skipped)
  langsFilling = false;
}
/**
 * Are there films or series that a build would now put together (two titles, one sure TMDB entry, same language) —
 * besides those the last build left apart (sameTmdbLeft: years apart, say)? How many. catalog.pendingSameTmdb: the same rules.
 */
let sameTmdbLeft = new Set(), sameTmdbLooked = null;
async function sameTmdbPending() {
  try { await sameTmdbLooked; return (await catalog.pendingSameTmdbAsync()).filter((k) => !sameTmdbLeft.has(k)).length; } catch { return 0; }
}
/**
 * The catalogue built again for TMDB's sake (titles found to be one, or matches dropped): a few times in a few hours
 * at most — never over and over (each build moves everyone's devices to a new catalogue). False when it's skipped.
 */
const tmdbBuilds = [];
function tmdbRebuild(ms) {
  const now = Date.now();
  while (tmdbBuilds.length && now - tmdbBuilds[0] > 6 * 3600e3) tmdbBuilds.shift();
  if (tmdbBuilds.length >= 4) {
    if (!tmdbRebuild.said || now - tmdbRebuild.said > 3600e3) { tmdbRebuild.said = now; log('TMDB: not building the catalogue again yet (built for TMDB 4 times in 6 hours) — the changes go on at the next build'); }
    return false;
  }
  tmdbBuilds.push(now);
  if (!rebuildAt || rebuildAt > now + ms) scheduleRebuild(ms); // (one planned sooner stays)
  return true;
}

// ---- TMDB matches put right (lib/tmdbfix.js; Admin → Recommendations → Corrected matches)
let fixJob = null, lastFix = null, fixTimer = null;
/** How long each film actually runs, from what the household has watched (the player's length of the file). */
function realLengths() {
  const all = new Map();
  for (const pr of accounts.profiles) {
    let prog;
    try { prog = userdata.of(pr.id).data.progress || {}; } catch { continue; }
    for (const [k, r] of Object.entries(prog)) {
      if (!r || r.sk || (r.t && r.t !== 'movie') || !(r.d > 600) || r.d > 6 * 3600) continue;
      (all.get(k) || all.set(k, []).get(k)).push(r.d);
    }
  }
  const out = new Map();
  for (const [k, a] of all) { a.sort((x, y) => x - y); out.set(k, a[Math.floor(a.length / 2)]); }
  return out;
}
/** Check every film's and series' TMDB match against the provider's evidence, and correct the clearly wrong ones. */
// The films whose copies' lengths came in since the last check (the copy lookups, above): after every 500 of those,
// only they are checked — going over all 75,000 titles every half hour, all day while the lookups ran, kept the server
// busy for minutes each time. Every six hours, and when asked in Admin, it's all of them.
const fixSoon = new Set();
function startTmdbFix(auto = false, only = null) {
  if (fixJob) return fixJob.status;
  if (!tmdb.enabled() || !catalog) return null;
  if (auto && (settings().tmdbAutoFix === false || enrichJob)) return null;
  const lengths = realLengths();
  let items;
  if (only) { const ks = new Set(only); items = catalog.items.filter((it) => ks.has(it.k) && (it.t === 'movie' || it.t === 'show')); if (!items.length) return null; }
  else items = catalog.items.filter((it) => it.t === 'movie' || it.t === 'show');
  if (!only) fixSoon.clear();
  const job = fixJob = { status: { running: true, started: Date.now(), auto, total: items.length, checked: 0, asked: 0, fixed: 0, current: '' } };
  const fixed = [];
  Tmdb.job(() => runTmdbFix(items, {
    tmdb, fixes: tmdbFixes, same: Titles.sameTitle, ownYear: tmdbOwnYear, conflict: (it, y) => tmdbYearConflict(it, y),
    realLength: (k) => lengths.get(k) || 0, stop: () => fixJob !== job, status: job.status,
    // (Each copy's length and the TMDB number its provider gives it, as known — no provider asked: lib/copyfit.js.)
    copies: (it) => goodCopies(it).map((alt) => copyFacts(it, alt)), tol: lenTol(),
    // (The right entry's details fetched now, so the title shows them as soon as the catalogue is built again.)
    onFix: async (it, pick) => { fixed.push(`${pick.putBack ? 'put back: ' : ''}“${it.n}” → ${pick.title}${pick.year ? ` (${pick.year})` : ''}`); await tmdb.details(it); },
  })).then(() => fixJob === job && Tmdb.job(() => runCopySplits(items, {
    // Then copies that are another film of the same name: their own titles, as that film (lib/copysplit.js).
    tmdb, same: Titles.sameTitle, tol: lenTol(), splits: copySplits, fixes: tmdbFixes, status: job.status, stop: () => fixJob !== job,
    meta: (it) => matchMeta(it), copies: (it) => goodCopies(it).map((alt) => copyFacts(it, alt)),
    onSplit: (it, f, pick) => { fixed.push(`a ${CopyFit.fmt(f.len)} copy of “${it.n}” → ${pick.title}${pick.year ? ` (${pick.year})` : ''}`); },
  }))).catch((e) => { job.status.error = e.message; }).finally(() => {
    job.status.running = false; job.status.finished = Date.now(); job.status.current = '';
    lastFix = job.status;
    if (fixJob === job) fixJob = null;
    if (fixed.length) {
      log(`TMDB: corrected ${fixed.length} matches the provider’s details said were another title (or put back ones a rule no longer allows): ${fixed.slice(0, 8).join(', ')}${fixed.length > 8 ? ' …' : ''}`);
      if (!tmdbRebuild(5000)) { catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); }
      for (const pr of accounts.profiles) recs.touch(pr.id, 30000);
    }
  });
  return job.status;
}
let fixAll = false; // (a check of every title is due: one of only the new lengths' films doesn't take its place)
function scheduleTmdbFix(ms, newLengthsOnly = false) {
  if (!newLengthsOnly) fixAll = true;
  clearTimeout(fixTimer);
  fixTimer = setTimeout(() => {
    try {
      if (fixJob) { scheduleTmdbFix(60e3, !fixAll); return; } // (one under way: after it)
      // (Details being fetched: startTmdbFix(true) would refuse, and the films waiting — or the check of every title —
      // were dropped with fixSoon cleared and fixAll off. After it, then.)
      if (enrichJob && settings().tmdbAutoFix !== false) { scheduleTmdbFix(60e3, !fixAll); return; }
      const only = fixAll ? null : [...fixSoon];
      if (only) fixSoon.clear();
      fixAll = false;
      startTmdbFix(true, only);
    } catch (e) { log('TMDB corrections:', e.message); }
  }, ms);
  if (fixTimer.unref) fixTimer.unref();
}
// (At start-up, after the first lookups have had their turn, and every six hours: new evidence comes with watching.)
scheduleTmdbFix(10 * 60e3);
{ const t = setInterval(() => { if (!fixJob) scheduleTmdbFix(1000); }, 6 * 3600e3); if (t.unref) t.unref(); }
route('GET', '/api/admin/tmdb/fixes', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  return {
    on: settings().tmdbAutoFix !== false, job: fixJob ? fixJob.status : null, last: lastFix, list: tmdbFixes.list.slice(0, 200),
    tol: lenTol() / 60, survey: { on: settings().copySurvey !== false, atOnce: settings().copySurveyAtOnce !== false, job: surveyJob ? surveyJob.status : null, last: lastSurvey },
  };
});
route('POST', '/api/admin/tmdb/fixes', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  if (!tmdb.enabled()) throw new HttpError(400, 'Add a TMDB key first.');
  return { ok: true, job: startTmdbFix(false) };
});
route('POST', '/api/admin/tmdb/survey', (req, res, p, q, ctx) => { requireAdmin(ctx); return { ok: true, job: startSurvey(false) }; });
route('DELETE', '/api/admin/tmdb/survey', (req, res, p, q, ctx) => { requireAdmin(ctx); if (surveyJob) { surveyJob.status.stopped = true; lastSurvey = surveyJob.status; } surveyJob = null; return { ok: true }; });
route('DELETE', '/api/admin/tmdb/fixes', (req, res, p, q, ctx) => { requireAdmin(ctx); if (fixJob) { fixJob.status.stopped = true; lastFix = fixJob.status; } fixJob = null; return { ok: true }; });
// Undo: the match it had, kept for good (picked by hand, as far as the checks go: they never touch it again).
route('POST', '/api/admin/tmdb/fixes/:id/undo', async (req, res, p, q, ctx) => {
  const a = requireAdmin(ctx);
  const f = tmdbFixes.get(p.id);
  if (!f) throw new HttpError(404, 'That correction isn’t listed any more.');
  if (f.undone) return { ok: true, fix: f };
  // A copy split off as another film: back to its title, and not split off again.
  if (f.why === 'copy') {
    copySplits.off(f.copy);
    tmdbFixes.mark(f.id, { undone: Date.now() });
    log(`${a.name} put a copy of “${f.n}” back (it had been taken for ${f.to.title}${f.to.y ? ` (${f.to.y})` : ''})`);
    if (!tmdbRebuild(3000)) { catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); }
    return { ok: true, fix: f };
  }
  const it = catalog.get(f.k);
  if (!it) throw new HttpError(404, 'That title isn’t in the catalogue any more.');
  const m = await tmdb.setMatch(it, { id: f.from.id, type: f.from.type });
  if (m) applyMeta(it, m);
  tmdbFixes.mark(f.id, { undone: Date.now() });
  log(`${a.name} undid the TMDB correction of “${it.n}” (back to ${f.from.title}${f.from.y ? ` (${f.from.y})` : ''})`);
  if (!tmdbRebuild(3000)) { catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); }
  return { ok: true, fix: f };
});

// ---- smarter categories (lib/smartcats.js; Admin → Categories)
let smartTagging = null, smartAgain = '';
/** Every item's categories again (admin changed them, the server started, the guide moved on): devices told if any changed. */
function smartRetag(why) {
  // (One under way uses the categories as they were when it began: asked again meanwhile — the admin changed them
  // again — it's done once more after it, or the new choice waited for the six-hourly pass.)
  if (smartTagging) { smartAgain = why; return smartTagging; }
  if (!catalog.items.length) return smartTagging;
  smartTagging = detailsIn.then(() => catalog.retag()).then((n) => {
    if (n) { catalog.metaChanged(); hub.toAll('catalog', { version: catalog.version }); log(`Smarter categories: ${n.toLocaleString('en-US')} items changed (${why})`); }
    return n;
  }).catch((e) => log('Smarter categories:', e.message)).finally(() => { smartTagging = null; if (smartAgain) { const w = smartAgain; smartAgain = ''; smartRetag(w); } });
  return smartTagging;
}
const trending = new Smart.Trending({ tmdb, catalog: () => catalog, region: () => Smart.config(settings()).region });
function smartTrending(force) {
  const c = Smart.config(settings());
  if (!c.on || !c.kinds.top || !tmdb.enabled()) return Promise.resolve(null);
  return trending.refresh(force).then((r) => {
    if (r) hub.toAll('trending', { at: r.at });
    // (Some charts TMDB didn't give: asked again in half an hour, not at the six-hourly pass.)
    if (r && r.failed && !smartTrending.again) { smartTrending.again = setTimeout(() => { smartTrending.again = null; smartTrending(true); }, 30 * 60e3); if (smartTrending.again.unref) smartTrending.again.unref(); }
    return r;
  }).catch((e) => log('Trending:', e.message));
}
// (A few minutes after start, then every 6 hours: TMDB's charts; and the categories again, as the guides move on.)
setTimeout(() => smartTrending(), 120e3).unref();
// (force: the charts are kept "6 hours" from when the last fetch ended, a little after this ran — not forced, every
// other run found them a minute too young and they were fetched every 12 hours.)
// (3.0.9: not when a build that changed the catalogue did it in the last five hours: it gave every device one more
// new catalogue, for the channels whose guide had moved on a little.)
setInterval(() => { smartTrending(true); if (Smart.config(settings()).on && !(!catalog.sameAsBefore && Date.now() - (catalog._builtAt || 0) < 5 * 3600e3)) smartRetag('every 6 hours'); }, 6 * 3600e3).unref();
// (3.0.9: a list switched on again: its channels' listings are read back from disk after the build, so what their guide
// says they show wasn't among their categories until the six-hourly pass.)
epg.onRead = () => { if (Smart.config(settings()).on && !rebuilding) smartRetag('listings read back'); };
route('GET', '/api/smart/trending', async () => {
  const c = Smart.config(settings());
  if (!c.on || !c.kinds.top) return { at: 0, lists: {} };
  if (!trending.raw) await Promise.race([smartTrending(), new Promise((r) => setTimeout(r, 4000))]);
  return trending.view();
});
// What Admin → Categories shows: every category with how many channels, films and series it has now.
route('GET', '/api/admin/smart', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const c = Smart.config(settings());
  const counts = {};
  for (const it of catalog.items) for (const id of it.sc || []) { const e = counts[id] || (counts[id] = {}); e[it.t] = (e[it.t] || 0) + 1; }
  const tv = trending.raw ? trending.view() : null;
  if (tv) for (const [id, l] of Object.entries(tv.lists)) counts[id] = { movie: (l.movie || []).length, show: (l.show || []).length };
  const meta = tmdb.meta.data.m;
  let fetched = 0, withExtras = 0;
  for (const it of catalog.items) if ((it.t === 'movie' || it.t === 'show') && meta[it.k]) { fetched++; if (meta[it.k].x) withExtras++; }
  return {
    config: c, kinds: Smart.KINDS, builtins: Smart.BUILTINS, counts, season: Smart.inSeason(),
    tmdb: tmdb.enabled(), extras: { fetched, withExtras }, trendingAt: trending.raw ? trending.raw.at : 0,
  };
});
route('POST', '/api/admin/smart/refresh', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  await smartRetag('asked');
  smartTrending(true);
  return { ok: true };
});
route('POST', '/api/admin/tmdb/enrich', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  if (!tmdb.enabled()) throw new HttpError(400, 'Add a TMDB key first.');
  const b = await readObj(req).catch(() => ({}));
  // (A list or nothing: a string or an object here threw at startEnrich's .map — a 500 instead of an answer.)
  if (b.groups != null && !Array.isArray(b.groups)) throw new HttpError(400, 'Choose at least one category.');
  if (b.mode === 'groups' && !(b.groups || []).length) throw new HttpError(400, 'Choose at least one category.');
  return startEnrich(false, { mode: ['visible', 'missing', 'all', 'groups'].includes(b.mode) ? b.mode : 'visible', groups: b.groups, types: b.types, retry: !!b.retry }) || { running: false };
});
// Progress, and what's left to fetch (overall and per category).
// (The counts go through every title: worked out at most every 15 s, as the page asks every 2 s while a job runs.)
route('GET', '/api/admin/tmdb/enrich', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  if (enrichCounts && Date.now() - enrichCounts.at < 15000 && enrichCounts.v === catalog.version) return { job: enrichJob ? enrichJob.status : null, last: lastEnrich, counts: enrichCounts.counts, groups: enrichCounts.groups };
  const meta = tmdb.meta.data.m, map = tmdb.map.data.m;
  const counts = { titles: 0, fetched: 0, noMatch: 0, missing: 0 };
  const groups = new Map();
  for (const it of catalog.items) {
    if (it.t !== 'movie' && it.t !== 'show') continue;
    counts.titles++;
    const key = `${it.t}|${it.g}`;
    const g = groups.get(key) || groups.set(key, { id: key, t: it.t, name: it.g, total: 0, fetched: 0 }).get(key);
    g.total++;
    if (meta[it.k]) { counts.fetched++; g.fetched++; } else if (map[it.k] && map[it.k].none) counts.noMatch++; else counts.missing++;
  }
  const sorted = [...groups.values()].sort((a, b) => a.t.localeCompare(b.t) || a.name.localeCompare(b.name));
  enrichCounts = { at: Date.now(), v: catalog.version, counts, groups: sorted };
  return { job: enrichJob ? enrichJob.status : null, last: lastEnrich, counts, groups: sorted };
});
route('DELETE', '/api/admin/tmdb/enrich', (req, res, p, q, ctx) => { requireAdmin(ctx); if (enrichJob) { enrichJob.status.stopped = true; lastEnrich = enrichJob.status; } enrichJob = null; return { ok: true }; });

// ---- each episode's details from TMDB, for many series at once (Admin → Recommendations)
let epsJob = null, lastEps = null;
/** The series a choice means: the household's (watched, in My List, followed), every series with TMDB details, or chosen categories. */
function seriesFor(mode, groups) {
  const shows = catalog.items.filter((it) => it.t === 'show');
  if (mode === 'groups') { const g = new Set((groups || []).map(String)); return shows.filter((it) => g.has(`show|${it.g}`)); }
  if (mode === 'all') return shows.filter((it) => tmdb.meta.data.m[it.k]);
  const mine = new Set();
  for (const pr of accounts.profiles) {
    const d = userdata.of(pr.id).data;
    for (const h of d.history) mine.add(h.sk || h.k);
    for (const k of d.list) mine.add(k);
    for (const k of followsOf(pr.id)) mine.add(k);
  }
  return shows.filter((it) => mine.has(it.k));
}
let epsCountsKept = null;
function epsCounts() {
  // (Counted at most every 15 seconds: going through 676,000 episodes took a fifth of a second, on every look at
  // Admin → Recommendations and every two seconds while episode details were being fetched.)
  if (epsCountsKept && Date.now() - epsCountsKept.at < 15000 && epsCountsKept.v === catalog.version) return epsCountsKept.counts;
  const counts = epsCountsNow();
  epsCountsKept = { at: Date.now(), v: catalog.version, counts };
  return counts;
}
function epsCountsNow() {
  let shows = 0, withEps = 0, episodes = 0;
  for (const it of catalog.items) {
    if (it.t !== 'show' || !tmdb.meta.data.m[it.k]) continue;
    shows++;
    const e = tmdb.eps.brief(it.k);
    if (e && e.s) { withEps++; episodes += e.n; }
  }
  return { shows, withEps, episodes, household: seriesFor('mine').length };
}
route('GET', '/api/admin/tmdb/episodes', (req, res, p, q, ctx) => { requireAdmin(ctx); return { job: epsJob ? epsJob.status : null, last: lastEps, counts: epsCounts() }; });
route('POST', '/api/admin/tmdb/episodes', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  if (!tmdb.enabled()) throw new HttpError(400, 'Add a TMDB key first.');
  if (epsJob) return epsJob.status;
  const b = await readObj(req).catch(() => ({}));
  const mode = ['mine', 'all', 'groups'].includes(b.mode) ? b.mode : 'mine';
  // (A list or nothing: a string or an object threw at seriesFor's .map — a 500 instead of an answer.)
  if (mode === 'groups' && b.groups != null && !Array.isArray(b.groups)) throw new HttpError(400, 'Choose at least one category.');
  const fresh = !!b.fresh;
  const todo = seriesFor(mode, b.groups).filter((it) => { if (fresh) return true; const e = tmdb.eps.brief(it.k); return !e || Date.now() - e.at > 14 * 86400e3 || e.miss; });
  if (!todo.length) return { running: false, nothing: true };
  const job = epsJob = { status: { running: true, mode, total: todo.length, done: 0, found: 0, episodes: 0, current: '', started: Date.now() } };
  log(`TMDB: fetching episode details for ${todo.length} series`);
  (async () => {
    for (const it of todo) {
      if (epsJob !== job) break;
      job.status.current = it.n;
      try { const r = await tmdb.episodes(it, { fresh }); if (r && r.s) { job.status.found++; for (const n in r.s) job.status.episodes += Object.keys(r.s[n]).length; } } catch (e) { if (/key/i.test(e.message)) { job.status.error = e.message; break; } }
      job.status.done++;
    }
  })().finally(() => {
    job.status.running = false; job.status.finished = Date.now(); job.status.current = '';
    lastEps = job.status;
    if (epsJob === job) epsJob = null;
  });
  return job.status;
});
route('DELETE', '/api/admin/tmdb/episodes', (req, res, p, q, ctx) => { requireAdmin(ctx); if (epsJob) { epsJob.status.stopped = true; lastEps = epsJob.status; } epsJob = null; return { ok: true }; });
route('DELETE', '/api/admin/sessions/:id', (req, res, p, q, ctx) => { requireAdmin(ctx); media.stopSession(p.id); return { ok: true }; });
route('GET', '/api/admin/fs', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  let dir = q.get('path');
  if (!dir) {
    const roots = [{ name: 'Home', path: os.homedir() }];
    if (process.platform === 'win32') { for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') if (fs.existsSync(`${l}:\\`)) roots.push({ name: `${l}:`, path: `${l}:\\` }); } else {
      roots.push({ name: '/', path: '/' });
      for (const m of ['/media', '/mnt', '/Volumes', '/data', '/srv']) if (fs.existsSync(m)) roots.push({ name: m, path: m });
    }
    return { path: '', parent: null, dirs: roots };
  }
  dir = path.resolve(dir);
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { throw new HttpError(400, `Can’t open ${dir}: ${e.code}`); }
  const dirs = [];
  let files = 0;
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) { try { isDir = fs.statSync(path.join(dir, e.name)).isDirectory(); } catch {} }
    if (isDir) dirs.push({ name: e.name, path: path.join(dir, e.name) }); else files++;
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? '' : parent, dirs, files };
});
/**
 * Everything worth keeping in the data folder, as one gzipped file. Provider downloads (Xtream/M3U copies) are left
 * out — they're fetched again after a restore — except uploaded playlist files, which can't be.
 */
// What a backup says it is from. (The project was called browser-iptv-player until 2.3: its backups are still taken.)
const APP_ID = 'superstation-iptv';
const APP_IDS = [APP_ID, 'browser-iptv-player'];
// (3.0.10: meta-eps too: TMDB's details of each episode, 160 MB here, most of every nightly backup — like meta, asked for
// again when a series is opened. An older backup that has them is still put back whole.)
const NOT_BACKED_UP = ['tmp', 'cache', 'epg', 'thumbs', 'xt', 'backups', 'meta', 'meta-eps', 'recordings', 'people'];
// (3.0.10: "x.json.corrupt-<when>": the check looked for names that start with "corrupt", which none do.)
const NOT_KEPT = /\.(bak|tmp|tmp-bg)$|\.corrupt-\d+$/;
/**
 * A file for the backup, or null when it's gone. (3.0.10: one that can't be read just now — a shared Windows folder
 * saying "busy" — is asked for again, and then what the server has in memory of it is taken. It was left out without a
 * word: a backup without the profiles or the lists looked like any other, until it was needed.)
 */
async function readForBackup(rel, full) {
  for (let i = 0; ; i++) {
    try { return await fs.promises.readFile(full); } catch (e) {
      if (e.code === 'ENOENT') return null;
      if (i < 3) { await new Promise((r) => setTimeout(r, 100 * (i + 1))); continue; }
      const f = [...JsonFile.all].find((x) => x.file === full && !x.readFailed);
      if (f) return Buffer.from(JSON.stringify(f.data));
      log(`Backup: ${rel} couldn’t be read (${e.message}) — it isn’t in this backup.`);
      return null;
    }
  }
}
/**
 * Writes a backup to a stream (a file, or the download), as it goes: each file read from disk without holding the
 * server up, the whole never held as one string. (It used to be read, turned into one string and compressed in one
 * go — 300 MB here, and the server answered nothing for 10 seconds every night at 3: data/people, 2.9.1's 280 MB of
 * people's pages, would have made it too big to be one string at all.) The file is the same as before.
 * Left out: what's fetched or worked out again by itself — provider downloads (Xtream/M3U copies; uploaded playlist
 * files are kept, they can't be fetched), TMDB's answers and titles' and episodes' details, people's pages, guides,
 * thumbnails, recordings.
 */
async function writeBackupTo(out) {
  JsonFile.flushAll();
  const redownload = new Set(lists.all().filter((l) => l.type === 'xtream' || l.type === 'url').map((l) => lists.rawFile(l)));
  const files = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      // (whisper: a speech-to-text program and its model, hundreds of megabytes that can be fetched again — lib/subgen.js.)
      if (e.isDirectory()) { if (!NOT_BACKED_UP.includes(e.name) && !(rel === '' && (e.name === 'whisper' || e.name === RESTORING))) walk(full, r); } else if (!NOT_KEPT.test(e.name) && !redownload.has(full) && full !== SNAP_FILE) files.push([r, full]);
    }
  };
  walk(D, '');
  const gz = zlib.createGzip();
  gz.pipe(out);
  const done = new Promise((ok, no) => { out.once('finish', ok); out.once('close', ok); out.once('error', no); gz.once('error', no); });
  // (The download closed part-way, or the file couldn't be written — disk full: the pipe lets go, the compressor never
  // drains, and a write waiting for it waited for ever. The nightly backup then never ran again until a restart, as
  // `backupRunning` never settled. So a write also ends when the output does, and the rest is skipped.)
  let gone = false;
  const over = done.then(() => { gone = true; }, () => { gone = true; });
  const put = (text) => (gone ? Promise.resolve() : Promise.race([new Promise((ok) => { if (gz.write(text)) ok(); else gz.once('drain', ok); }), over]));
  await put(JSON.stringify({ app: APP_ID, version: cfg.version, createdAt: new Date().toISOString() }).slice(0, -1) + ',"files":{');
  let first = true;
  for (const [r, full] of files) {
    if (gone) break;
    const buf = await readForBackup(r, full);
    if (!buf) continue;
    await put((first ? '' : ',') + JSON.stringify(r) + ':"' + buf.toString('base64') + '"');
    first = false;
  }
  await put('}}');
  if (gone) gz.destroy(); else gz.end();
  await done;
}
route('GET', '/api/admin/backup', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="iptv-backup-${new Date().toISOString().slice(0, 10)}.json.gz"` });
  await writeBackupTo(res);
});
// Nightly backups in data/backups (kept for `backupDays` days).
const BACKUPS = path.join(D, 'backups');
const backupName = (d = new Date()) => `backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json.gz`;
/** The disk the data is on, for Admin → Overview: the room left (-1: it doesn't say). What couldn't be saved is said on its own. */
async function diskState() {
  let free = -1;
  try { const s = await fs.promises.statfs(D); if (s.blocks > 0) free = s.bavail * s.bsize; } catch {}
  return { free };
}
function backupList() {
  try { return fs.readdirSync(BACKUPS).filter((f) => /^backup-[\w-]+\.json\.gz$/.test(f)).sort().reverse().map((f) => ({ name: f, size: fs.statSync(path.join(BACKUPS, f)).size, at: fs.statSync(path.join(BACKUPS, f)).mtimeMs })); } catch { return []; }
}
// (3.0.10: what's left of one the server was stopped in the middle of. Never listed, never overwritten when it was made
// by hand — its name has the minute in it — and as big as a backup.)
try { for (const f of fs.readdirSync(BACKUPS)) if (/^backup-[\w-]+\.json\.gz\.tmp$/.test(f)) fs.unlinkSync(path.join(BACKUPS, f)); } catch {}
let backupRunning = null;
let backupFailed = null; // the last one that couldn't be made: { at, error } (Admin → Overview, and the list of backups)
async function writeBackup(name = backupName()) {
  // (while: two waiting on the same one — "Back up now" twice during the nightly one — mustn't then both write at once,
  // to the same .tmp file when it's the same minute.)
  while (backupRunning) await backupRunning.catch(() => {});
  const tmp = path.join(BACKUPS, name + '.tmp');
  // (The rename is part of the write: freed before it, a second "Back up now" in the same minute opened — and emptied —
  // the same .tmp while it was being renamed. A failed write doesn't leave its .tmp behind for ever, either.)
  // (The folder that can't be made — a file of that name, no rights — is a backup that failed too.)
  backupRunning = Promise.resolve().then(() => { fs.mkdirSync(BACKUPS, { recursive: true }); return writeBackupTo(fs.createWriteStream(tmp, { flush: true })); }).then(() => fs.promises.rename(tmp, path.join(BACKUPS, name)));
  try { await backupRunning; backupFailed = null; } catch (e) {
    backupFailed = { at: Date.now(), error: e.code === 'ENOSPC' || e.code === 'EDQUOT' ? 'The disk is full.' : e.message };
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  } finally { backupRunning = null; }
  // (3.0.10: only the nightly ones, by their exact name: one made by hand, or a file someone put there themselves
  // ("backup-before-the-move"), is theirs to delete — it counted as the oldest night and was deleted, or as the newest
  // and a real one was. And with nightly ones switched off (0) those there stay: "Back up now" kept only the last seven.)
  const keep = settings().backupDays;
  if (keep > 0) for (const b of backupList().filter((x) => /^backup-\d{4}-\d\d-\d\d\.json\.gz$/.test(x.name)).slice(keep)) { try { fs.unlinkSync(path.join(BACKUPS, b.name)); } catch {} }
  return name;
}
setInterval(() => {
  if (!settings().backupDays || backupRunning) return;
  const now = new Date();
  if (now.getHours() < 3 || fs.existsSync(path.join(BACKUPS, backupName(now)))) return;
  writeBackup().then((n) => log(`Nightly backup: ${n}`), (e) => log('Nightly backup failed:', e.message));
}, 15 * 60e3).unref();
route('GET', '/api/admin/backups', (req, res, p, q, ctx) => { requireAdmin(ctx); return { list: backupList(), days: settings().backupDays, making: backupMaking, failed: backupFailed }; });
// "Back up now": a backup takes a few minutes, and Cloudflare (and other proxies) give up on an answer after 100 s — the
// button showed an error page while the backup went on being made. It answers within 20 s either way: done, or still
// being made (the list says so, and shows it when it's done).
let backupMaking = null;
route('POST', '/api/admin/backups', async (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  const now = new Date();
  const name = backupName(now).replace('.json.gz', `-manual-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}.json.gz`);
  backupMaking = name;
  const job = writeBackup(name).then((n) => { log(`Backup made by hand: ${n}`); return n; }, (e) => { log('Backup failed:', e.message); throw e; }).finally(() => { if (backupMaking === name) backupMaking = null; });
  const done = await Promise.race([job, new Promise((r) => setTimeout(r, 20e3, null))]);
  if (!done) job.catch(() => {});
  return done ? { name: done } : { name, making: true };
});
route('GET', '/api/admin/backups/:name', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  if (!/^backup-[\w-]+\.json\.gz$/.test(p.name)) throw new HttpError(400, 'Bad name');
  serveFile(req, res, path.join(BACKUPS, p.name), { download: p.name.replace(/^backup/, 'iptv-backup') });
});
route('DELETE', '/api/admin/backups/:name', (req, res, p, q, ctx) => { requireAdmin(ctx); if (!/^backup-[\w-]+\.json\.gz$/.test(p.name)) throw new HttpError(400, 'Bad name'); try { fs.unlinkSync(path.join(BACKUPS, p.name)); } catch {} return { ok: true }; });
route('POST', '/api/admin/backups/:name/restore', async (req, res, p, q, ctx) => {
  requireAdminPin(ctx, req);
  if (!/^backup-[\w-]+\.json\.gz$/.test(p.name)) throw new HttpError(400, 'Bad name');
  // (A backup gone from the folder, or one cut short — written while the disk was full: a clear answer, not a 500 in Admin → Errors.)
  let data;
  try { data = readBackup(fs.readFileSync(path.join(BACKUPS, p.name))); } catch (e) { throw new HttpError(e.code === 'ENOENT' ? 404 : 400, e.code === 'ENOENT' ? 'That backup isn’t there any more.' : 'That backup file is damaged — nothing was changed.'); }
  await restoreFiles(data);
  const bye = () => { log(`Restored ${p.name} — restarting.`); frontLink.tellFrontStopping(); media.stopAll(); setTimeout(() => process.exit(0), 500); };
  // (When the answer has gone out — or after 5 seconds if it never does: the files are already replaced, and a server that carried on would never save again.)
  res.once('finish', bye); setTimeout(bye, 5000).unref();
  return { ok: true, restart: true };
});
/**
 * A backup as read from its file, unpacked. (3.0.9: one bigger than a string can be — half a gigabyte unpacked, which
 * the details of a big catalogue's episodes alone go towards — is taken apart a file at a time. It was made without
 * complaint every night, as writeBackupTo writes it piece by piece, and then couldn't be put back: "damaged".)
 */
function readBackup(raw, most = 400e6) {
  const buf = raw[0] === 0x1f ? zlib.gunzipSync(raw) : raw;
  if (buf.length <= most) return JSON.parse(buf.toString('utf8'));
  const bad = () => new Error('not a backup');
  const at = buf.indexOf(',"files":{');
  if (at < 0 || at > 1e5) throw bad();
  const out = { ...JSON.parse(buf.toString('utf8', 0, at) + '}'), files: {} };
  let p = at + 10;
  // (As writeBackupTo writes it: "name":"base64", … — base64 has no quotes in it, and a name's are escaped.)
  while (buf[p] !== 0x7d) {
    if (buf[p] === 0x2c) p++;
    if (buf[p] !== 0x22) throw bad();
    let e = p + 1;
    while (e < buf.length && buf[e] !== 0x22) e += buf[e] === 0x5c ? 2 : 1;
    const name = JSON.parse(buf.toString('utf8', p, e + 1));
    if (buf[e + 1] !== 0x3a || buf[e + 2] !== 0x22) throw bad();
    const end = buf.indexOf(0x22, e + 3);
    if (end < 0) throw bad();
    out.files[name] = buf.toString('latin1', e + 3, end);
    p = end + 1;
  }
  if (buf.toString('latin1', p) !== '}}') throw bad(); // (cut short)
  return out;
}
async function restoreFiles(data) {
  if (!data || !APP_IDS.includes(data.app) || !data.files || typeof data.files !== 'object') throw new HttpError(400, 'That isn’t a backup file from this app.');
  // (Checked whole before anything is written: a file that's wrong part-way through used to leave half the old data
  // and half the new.)
  for (const [rel, b64] of Object.entries(data.files)) if (typeof rel !== 'string' || typeof b64 !== 'string') throw new HttpError(400, 'That backup file is damaged — nothing was changed.');
  // Don't let the in-memory copies overwrite what is restored.
  await JsonFile.settleAll();
  // (3.0.10: written beside the data first, all of it, and only then put in place. Each file used to be written over the
  // one there: a disk that filled up, or the server killed, part-way left half the old data and half the new, and the
  // file being written cut short. Killed while they are being put in place: the next start does the rest.)
  const side = path.join(D, RESTORING);
  try {
    fs.rmSync(side, { recursive: true, force: true });
    fs.mkdirSync(side, { recursive: true });
    for (const [rel, b64] of Object.entries(data.files)) {
      if (rel.includes('..') || path.isAbsolute(rel) || rel === RESTORED) continue;
      // (Never a program for this server to run: what is in <data>/whisper is put there by whoever runs the server.)
      if (/^[\\/]*whisper[\\/]/i.test(rel)) continue;
      // (A folder where one of its files goes: found out now, not once the others are in place.)
      if (fs.statSync(path.join(D, rel), { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error(`${rel} is a folder in the data folder — nothing was changed.`), { code: 'EISDIR' });
      const f = path.join(side, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      // (On the disk itself, as lib/store.js's saves are: the power gone right after, a file with nothing in it would be
      // read from its .bak — which is of what was just replaced.)
      const buf = Buffer.from(b64, 'base64');
      try { fs.writeFileSync(f, buf, { flush: true }); } catch (e) { if (e.syscall !== 'fsync') throw e; fs.writeFileSync(f, buf); }
    }
    fs.writeFileSync(path.join(side, RESTORED), '');
  } catch (e) { try { fs.rmSync(side, { recursive: true, force: true }); } catch {} JsonFile.resumeAll(); throw e.code === 'ENOSPC' || e.code === 'EDQUOT' ? new HttpError(507, 'There isn’t enough room on the server’s disk to put this backup back — nothing was changed.') : e; } // (a full disk, say: this server goes on, and must go on saving)
  // (The saved catalogue was made from what's being replaced: built again from the restored lists and settings.)
  try { fs.unlinkSync(SNAP_FILE); } catch {}
  putRestored(D, { again: true });
}

// ---- updates: new code dropped into the app folder (or uploaded here as a .zip) takes effect without a rebuild
const CODE_FILES = /^(server\.js|package\.json|Dockerfile|docker-entrypoint\.sh|README\.md|IMPROVEMENTS\.md|VENDOR\.md|SECURITY\.md|ARCHITECTURE\.md|LICENSE|defaults\.example\.json|\.dockerignore|relay\/relay\.js|(lib|web|public|extension|test)\/.+)$/;
// (relay/relay.js too: Admin → Stream relay sends this server's copy to the relay as its update, so an update that
// left it out kept offering the relay the old one.)
const inDocker = fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv'); // (Docker; Podman)
function codeSignature() {
  const h = crypto.createHash('sha1');
  const walk = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|data|test|\.git|github)$/.test(e.name)) walk(f); } else if (/\.(js|css|html|json)$/.test(e.name)) { try { const st = fs.statSync(f); h.update(f + st.size + st.mtimeMs); } catch {} }
    }
  };
  walk(path.join(cfg.root, 'lib'));
  walk(path.join(cfg.root, 'web'));
  for (const f of ['server.js', 'package.json']) { try { const st = fs.statSync(path.join(cfg.root, f)); h.update(f + st.size + st.mtimeMs); } catch {} }
  return h.digest('hex');
}
/** The same, without holding the server up: some 210 files, looked at every minute (slow when the app is on a shared folder). */
async function codeSignatureLater() {
  const h = crypto.createHash('sha1');
  const look = async (f, name = f) => { try { const st = await fs.promises.stat(f); h.update(name + st.size + st.mtimeMs); } catch {} };
  const walk = async (dir) => {
    let ents = [];
    try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|data|test|\.git|github)$/.test(e.name)) await walk(f); } else if (/\.(js|css|html|json)$/.test(e.name)) await look(f);
    }
  };
  await walk(path.join(cfg.root, 'lib'));
  await walk(path.join(cfg.root, 'web'));
  for (const f of ['server.js', 'package.json']) await look(path.join(cfg.root, f), f);
  return h.digest('hex');
}
const update = { started: Date.now(), sig: '', webSig: '', pending: null, version: cfg.version };
function webSignature() { try { return buildBundle().v; } catch { return ''; } }
/** Restart when nobody is watching through the server (or after 30 minutes regardless). */
function restartWhenIdle(reason) {
  if (update.pending) return;
  update.pending = { reason, since: Date.now() };
  log(`Update: ${reason} — restarting when nobody is watching through the server.`);
  const tick = setInterval(() => {
    // (Other apps' HDHomeRun tuner streams too: their own ffmpeg or pass-through, not in media.sessions — otherAppConns.)
    const busy = media.sessions.size > 0 || !!(dvrHooks.dvrConns && dvrHooks.dvrConns().length) || otherAppConns().length > 0; // (recordings too)
    if (busy && Date.now() - update.pending.since < 30 * 60e3) return;
    clearInterval(tick);
    hub.toAll('restarting', {});
    frontLink.tellFrontStopping(); // (new visitors get "Back in a moment" from now on, not a server about to go)
    lists.stopping();
    JsonFile.flushAll();
    setTimeout(() => process.exit(0), 800);
  }, 5000);
}
let lookingAtCode = false;
setInterval(async () => {
  if (lookingAtCode) return;
  lookingAtCode = true;
  let sig;
  try { sig = await codeSignatureLater(); } finally { lookingAtCode = false; }
  if (sig === update.sig || !update.sig) return; // ('': the start's own look isn't done)
  // Wait until the files stop changing (a copy in progress).
  setTimeout(async () => {
    if (await codeSignatureLater() !== sig || sig === update.sig) return;
    update.sig = sig;
    let pkg = cfg.version;
    try { pkg = JSON.parse(fs.readFileSync(path.join(cfg.root, 'package.json'), 'utf8')).version; } catch {}
    update.version = pkg;
    // Only the web app changed: rebuild it and ask open pages to reload. Server code: a restart.
    const old = bundle && bundle.v;
    let serverChanged = true;
    try { serverChanged = update.serverSig !== serverSignature(); } catch {}
    if (!serverChanged) { const v = webSignature(); if (v && v !== old) { log('Update: the web app changed — devices will reload.'); hub.toAll('app-updated', { v }); } return; }
    // The admin restarts the server when it suits them (it's never restarted for them, unless SELF_RESTART=1).
    if (process.env.SELF_RESTART === '1') restartWhenIdle('new server code');
    else { update.needsRestart = true; log('Update: new server code is on disk — it takes effect when you restart the server.'); }
  }, 10e3);
}, 60e3).unref();
function serverSignature() {
  const h = crypto.createHash('sha1');
  for (const f of ['server.js', 'package.json', ...fs.readdirSync(path.join(cfg.root, 'lib')).map((x) => 'lib/' + x)]) { try { const st = fs.statSync(path.join(cfg.root, f)); h.update(f + st.size + st.mtimeMs); } catch {} }
  return h.digest('hex');
}
// (3.0.10: as it is at the start, looked at beside the rest of the start: 300 files, one after another before anything was
// answered, were seconds with the app on a slow shared folder.)
(async () => {
  const h = crypto.createHash('sha1');
  for (const f of ['server.js', 'package.json', ...(await fs.promises.readdir(path.join(cfg.root, 'lib'))).map((x) => 'lib/' + x)]) { try { const st = await fs.promises.stat(path.join(cfg.root, f)); h.update(f + st.size + st.mtimeMs); } catch {} }
  update.serverSig = h.digest('hex');
  update.sig = await codeSignatureLater();
})().catch(() => { update.serverSig = serverSignature(); update.sig = codeSignature(); });
// (In the Docker image the app folder belongs to root while the server runs as another user: a zip can't be written there.)
const codeWritable = () => { try { fs.accessSync(cfg.root, fs.constants.W_OK); return true; } catch { return false; } };
const NOT_WRITABLE = 'This server can’t write to its own program folder (in Docker, update by pulling the new image).';
route('GET', '/api/admin/update', (req, res, p, q, ctx) => {
  requireAdmin(ctx);
  return { version: cfg.version, onDisk: update.version, needsRestart: !!update.needsRestart, pending: update.pending, docker: inDocker, autoRestart: process.env.SELF_RESTART === '1', started: update.started, writable: codeWritable(), canRestart: canRestart() };
});
// (3.0.10: "restart the server to finish" — for whoever updated it from a phone that meant going to the computer it runs
// on. Only where something starts it again: the front, lib/front.js.)
const canRestart = () => !!process.env.IPTV_FRONT && process.connected === true;
route('POST', '/api/admin/update/restart', async (req, res, p, q, ctx) => {
  requireAdminPin(ctx, req);
  if (!canRestart()) throw new HttpError(409, 'Nothing would start this server again: restart it yourself.');
  log('Restarting: asked for in Admin → Backups & updates.');
  hub.toAll('restarting', {});
  setTimeout(shutdown, 500); // (the answer, and word to every page, go out first)
  return { ok: true };
});
let updateWriting = null; // an update's files being written, beside the ones in use
route('POST', '/api/admin/update', async (req, res, p, q, ctx) => {
  requireAdminPin(ctx, req);
  // (Told before the upload is read, rather than as a 500 from the first file it can't write.)
  if (!codeWritable()) throw new HttpError(409, NOT_WRITABLE);
  const buf = await readBody(req, 100 * 1024 * 1024);
  let files;
  try { files = unzip(buf); } catch (e) { throw new HttpError(400, e.message); }
  // A zip of the folder ("superstation-iptv/server.js") or of its contents ("server.js").
  const prefix = files.some((f) => f.name === 'server.js') ? '' : ((files.find((f) => /(^|\/)server\.js$/.test(f.name)) || {}).name || '').replace(/server\.js$/, '');
  const picked = files.map((f) => ({ ...f, rel: f.name.startsWith(prefix) ? f.name.slice(prefix.length) : '' })).filter((f) => f.rel && CODE_FILES.test(f.rel) && !f.rel.includes('..'));
  if (!picked.some((f) => f.rel === 'server.js') || !picked.some((f) => f.rel === 'package.json')) throw new HttpError(400, 'That zip doesn’t contain this app (no server.js / package.json).');
  let version = '';
  try { version = JSON.parse(picked.find((f) => f.rel === 'package.json').data.toString('utf8')).version; } catch {}
  // (3.0.10: all of it written first, then put in place: a disk that filled up part-way left the app half old, half new.)
  // (And put in place in one go, finished at the next start should it be cut off: placeUpdate, at the top of this file.)
  let put = false;
  while (updateWriting) await updateWriting; // (another one sent at the same time)
  try {
    // (On the disk itself — the power gone just after, an app of files with nothing in them would never start again — so
    // side by side and behind everyone's back: three hundred of them, one after another on a slow folder, are seconds.)
    let next = 0;
    const some = async () => {
      while (next < picked.length) {
        const f = picked[next++], dest = path.join(cfg.root, f.rel);
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        try { await fs.promises.writeFile(dest + '.new', f.data, { flush: true }); } catch (e) { if (e.syscall !== 'fsync') throw e; await fs.promises.writeFile(dest + '.new', f.data); }
      }
    };
    const all = Promise.allSettled(Array.from({ length: 6 }, some)).then((l) => l.find((x) => x.reason));
    updateWriting = all.then(() => {});
    const bad = await all;
    if (bad) throw bad.reason;
    fs.writeFileSync(path.join(cfg.root, '.update.tmp'), JSON.stringify(picked.map((f) => f.rel)));
    fs.renameSync(path.join(cfg.root, '.update.tmp'), path.join(cfg.root, '.update'));
    put = true;
    placeUpdate();
  } catch (e) {
    if (!put) for (const x of picked) { try { fs.unlinkSync(path.join(cfg.root, x.rel) + '.new'); } catch {} }
    // (A folder inside the app that this user can't write to: a clear answer, not a 500.)
    if (/^(EACCES|EPERM|EROFS)$/.test(e.code)) throw new HttpError(409, NOT_WRITABLE);
    throw e;
  } finally { updateWriting = null; }
  log(`Update: ${picked.length} files from an uploaded zip (version ${version || '?'}) — your settings and data were left alone.`);
  update.sig = codeSignature();
  update.version = version || update.version;
  const auto = process.env.SELF_RESTART === '1';
  if (auto) restartWhenIdle('update uploaded'); else update.needsRestart = true;
  return { ok: true, files: picked.length, version, restart: auto };
});
route('POST', '/api/admin/restore', async (req, res, p, q, ctx) => {
  requireAdminPin(ctx, req);
  let data;
  try { data = readBackup(await readBody(req, 2 * 1024 * 1024 * 1024)); } catch { throw new HttpError(400, 'That isn’t a backup file from this app.'); }
  await restoreFiles(data);
  const bye = () => { log('Backup restored — restarting.'); frontLink.tellFrontStopping(); media.stopAll(); setTimeout(() => process.exit(0), 500); };
  // (When the answer has gone out — or after 5 seconds if it never does: the files are already replaced, and a server that carried on would never save again.)
  res.once('finish', bye); setTimeout(bye, 5000).unref();
  return { ok: true, restart: true };
});

// ---- feature modules: each registers its routes here (one line each, kept apart so parallel work merges cleanly)
// [routes:p1]
require('./lib/routes-p1')({ route, requireProfile, readJSON, HttpError, item, inputOf, isUrl, proxy, castSign, siteOrigin, relayOf, srcList: (it, alt) => srcList(it, alt), settings });

// [routes:p2]
require('./lib/routes-p2')({ route, requireProfile, readJSON, social, item, inputOf, isUrl, proxy, srcList, connLimit, fetchAny, hooks: p2Hooks, stats, makeRoom, lastFree });

// [routes:p3]
require('./lib/routes-p3')({ route, requireProfile, requireAdmin, readJSON, HttpError, serveFile, catalog: () => catalog, epg, lists, overrides, hub, settings, progOut, chanShift, scheduleRebuild, nowCache });

// [routes:p4]
const p4 = require('./lib/routes-p4')({
  route, requireProfile, requireAdmin, readJSON, HttpError, catalog, lists, accounts, epg, settings, tmdb, media, proxy, castSign, inputOf, videoViaProxy,
  overrides, item: (ctx, k) => item(ctx, k), connLimit, listUsage, serveFile, clientIp, userdata, Catalog, dataDir: D, ready: () => catalogReady,
  relayExtra: (id) => relayFinished.extra(id), held, viaRelay, timeUp: (prof) => p11.timeUp(prof), origin: (req) => siteOrigin(req), homeUrl: () => settings().directAddress || lanUrls()[0] || '',
  loopbackBase: () => `${tls ? 'https' : 'http'}://127.0.0.1:${cfg.port}`, // (other apps' tuner streams fetch the relay through this server)
});
// (Counted like recordings: nobody can take the connection over from an app this server can't tell to stop.)
otherAppConns = () => [...p4.outputs.active].filter(([, a]) => a.kind === 'hdhr' && a.live)
  .map(([id, a]) => ({ id, pid: a.pid, deviceName: 'HDHomeRun tuner', playing: { k: a.k, n: a.n, at: a.since, alt: -1 }, rec: true }));

// [routes:p5]
// Subtitles found online, the live viewing dashboard, the speed test, API keys and webhooks.
const p5 = require('./lib/routes-p5')({
  route, requireProfile, requireAdmin, readJSON, D, lists, accounts, userdata, hub, tmdb, item, clientIp, listUsage, srcList, connLimit, accountAlerts, COMMANDS,
  catalog: () => catalog, fetch: fetchAny, defaultLangs: () => settings().defaultLangs, proxyHeaders: (it) => proxy.headers({ h: it.h }), log, overrides,
  // (Checking fetched subtitles against a title's sound: lib/subcheck.js.)
  inputOf, media, dvrHooks, relayExtra: (id) => relayFinished.extra(id), held,
  bansList: () => bans.list().map((b) => ({ ...b, when: banUntil(b) })),
});
p5Public = p5.publicFlags;

// [routes:errors] Error reports from devices (and the admin's view of them).
reports.install({ route, requireAdmin, readBody, HttpError, clientIp });

// [routes:p11] Screen time and bedtime for profiles (enforced on the server), the profile's default remote buttons.
const p11 = require('./lib/routes-p11')({ route, routes, requireProfile, requireAdmin, readJSON, HttpError, D, accounts, hub, media, social, tuner: p4.outputs });
require('./lib/routes-p12')({ route, requireProfile, requireAdmin, readJSON, D, catalog: () => catalog, epg, chanShift, inputOf, srcList, connLimit, listUsage, accounts, hub, media, lists, item, hooks: dvrHooks, userdata, overrides, starting: () => catalogReady, relayExtra: (id) => relayFinished.extra(id), held });
// [routes:p10] Home rows from TMDB lists, the Wishlist and new-arrival alerts, and "Your viewing".
const p10 = require('./lib/routes-p10')({ route, requireProfile, requireAdmin, readJSON, D, userdata, accounts, hub, tmdb, mdblist, catalog: () => catalog, areaOff });
followsOf = p10.followsOf;
{ const prev = p5Public; p5Public = () => ({ ...prev(), ...p10.publicFlags() }); }
// [routes:p13] Subtitles made from a film's sound, when a speech-to-text program is on the server (lib/subgen.js).
const p13 = require('./lib/routes-p13')({ route, requireProfile, requireAdmin, readJSON, HttpError, D, settings, catalog: () => catalog, item, inputOf, srcList, connLimit, listUsage, hub, media, hooks: dvrHooks, relayExtra: (id) => relayFinished.extra(id), held });
// [routes:p14] More from TMDB when a page asks: a title's logo, cast with photos, facts and reviews; people; episode orders.
const p14deps = {
  route, requireProfile, requireAdmin, readJSON, HttpError, tmdb, catalog: () => catalog, item, userdata, areaOff, certLevel: require('./lib/catalog').certLevel, log, hub,
  byTmdb: (t, id) => trending._index().m.get(t + id) || [],
  byTmdbIndex: () => trending._index().m,
};
const p14 = require('./lib/routes-p14')(p14deps);
// People's pages ready ahead: who is in the titles here, from their details on disk, and the likeliest people's pages
// fetched ahead and kept small (lib/people.js; Admin → Recommendations → People's pages).
{
  const { People, imgOf } = require('./lib/people');
  const people = new People(D, {
    tmdb, Tmdb, log, items: () => (catalog ? catalog.items : []),
    pageFile: (type, id) => { const r = p14.more.titleReq({ type, id }); return tmdb.cacheFile(r.p, r.params); },
    on: () => settings().peopleAhead !== false && !areaOff('people'),
  });
  p14deps.people = people;
  p14deps.peopleImg = imgOf;
  // A few minutes after starting, then twice a day: titles new since last time read, then the pages fetched ahead.
  const peopleRun = () => { if (!catalog || !tmdb.enabled() || areaOff('people')) return; people.build().then(() => people.ahead()); };
  setTimeout(peopleRun, 4 * 60e3).unref();
  setInterval(peopleRun, 12 * 3600e3).unref();
}
{ const prev = p5Public; p5Public = () => ({ ...prev(), ...p13.publicFlags() }); }
// [routes:p15] Titles alike, for "More like this" on a title's page (and more like those).
require('./lib/routes-p15')({ route, requireProfile, readJSON, HttpError, catalog: () => catalog, recs, tmdb, userdata });
// [routes:p7] The play queue (per profile, synced between its devices).
require('./lib/routes-p7')({ route, requireProfile, readJSON, HttpError, userdata, hub, catalog: () => catalog });
// [routes:p9] Channel health (dead channels, uptime, background checks) and finding guides and logos in public databases.
require('./lib/routes-p9')({
  route, requireProfile, requireAdmin, readJSON, HttpError, D, catalog: () => catalog, lists, hub, epg, overrides, nowCache, listUsage, log,
  fetch: fetchAny, headers: (h) => proxy.headers({ h }), via: viaRelay, connTest, media, p4, hooks: p9Hooks, heldOn: (id) => held.count(id) > 0,
});
// [routes:p8] Following teams and competitions (Events, automatic reminders); event / PPV channels' listings from their names.
const p8 = require('./lib/routes-p8')({ route, requireProfile, requireAdmin, readJSON, HttpError, D, catalog: () => catalog, epg, lists, userdata, accounts, hub, overrides, chanShift, nowCache, areaOff });
p8Public = p8.publicFlags;
// [routes:p6] Picture subtitles (PGS, VobSub, DVB) for the player to draw itself.
require('./lib/routes-p6')({ route, item, inputOf, connLimit, media, lists, beside, onlyOne });

// ---- exports for other apps (VLC, Kodi, Plex…): /k/<exportKey>/playlist.m3u and /k/<exportKey>/epg.xml
/**
 * Goes through n things a slice at a time — fn(from, to) — letting other requests through every ~15 ms. (The whole
 * catalogue at once — 106,000 items for the playlist export, every programme of a week for the guide's — held every
 * other request up for most of a second at each refresh of another app.)
 */
function inSlices(n, fn) {
  return new Promise((ok, no) => {
    let i = 0;
    const step = () => {
      try {
        const t = Date.now();
        while (i < n && Date.now() - t < 15) { const e = Math.min(n, i + 200); fn(i, e); i = e; }
      } catch (err) { return no(err); }
      if (i < n) setImmediate(step); else ok();
    };
    step();
  });
}
/**
 * An export, made once and kept for a minute: other apps (and several of them at once) ask again and again, and each
 * one cost the whole catalogue's worth of work. `sig` says what it was made from; asking while it's being made shares
 * that making. Compressed off the main thread (a 30 MB playlist is a tenth of that).
 */
const exportMade = new Map(); // what ('m3u' | 'xml') -> { sig, at, job: Promise<{ raw, gz }> }
function exportOnce(what, sig, make) {
  const c = exportMade.get(what);
  if (c && c.sig === sig && Date.now() - c.at < 60e3) return c.job;
  const job = make().then((raw) => new Promise((ok) => gzipBig(raw, 6, (gz) => ok({ raw, gz }))));
  const e = { sig, at: Date.now(), job };
  exportMade.set(what, e);
  // (Let go of afterwards — up to 30 MB — and at once if making it failed, so the next ask tries again.)
  const drop = () => { if (exportMade.get(what) === e) exportMade.delete(what); };
  job.then(() => setTimeout(drop, 60e3).unref(), drop);
  return job;
}
function sendExport(req, res, out, type, extra) {
  if (res.headersSent || res.destroyed) return; // (the app went away meanwhile)
  const h = { 'Content-Type': type, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ...(extra || {}) };
  const gz = out.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  res.writeHead(200, { ...h, ...(gz ? { 'Content-Encoding': 'gzip' } : {}), 'Content-Length': (gz ? out.gz : out.raw).length });
  res.end(req.method === 'HEAD' ? undefined : gz ? out.gz : out.raw);
}
/** What the exported playlist and guide hold: never adult or in-app-only things, and locked ones as the admin set it. */
const exportable = (it) => !it.adult && p4.exportable(it) && !(settings().exportNoLocked && overrides.hasLocks && overrides.isLocked(it, (k) => catalog.get(k)));
const exportSig = () => (settings().exportNoLocked ? overrides.sig() : '');
function exportM3U(req, res, key) {
  // (Behind two proxies the headers are lists — "https, http" — and were put in every address as they are: none opened.)
  const site = siteOrigin(req), b = `${site}/k/${key}`;
  const s = settings();
  // (Each list's own relay and proxy choice too: viaRelay reads them, and changing one doesn't make a new catalogue.)
  const sig = [catalog.version, b, exportSig(), s.userAgent, JSON.stringify(s.relay || {}), s.proxy, JSON.stringify(s.proxies || []),
    JSON.stringify(lists.all().map((l) => [l.id, l.relay || '', l.proxy || '']))].join('\n');
  return exportOnce('m3u', sig, () => {
    const all = catalog.items; // (a new catalogue is a new array: this one stays as it is while it's gone through)
    const ua = settings().userAgent ? { 'User-Agent': settings().userAgent } : {};
    // (Turned into bytes a slice at a time: one 30 MB string made into bytes at the end held the server up again.)
    const parts = [Buffer.from(P.head(`${b}/epg.xml`))];
    return inSlices(all.length, (from, to) => {
      const items = [];
      for (let i = from; i < to; i++) {
        const it = all[i];
        if (!(it.u && it.t !== 'show' && exportable(it))) continue;
        const rel = it.loc ? null : viaRelay(it.u, { ...ua, ...(it.h || {}) }, it.src);
        items.push({
          // (A list that uses the stream relay: other apps go through it too. Then without the channel's catch-up, whose
          // addresses an app makes from the channel's own; straight from the provider, it's what the list said — it was
          // left out, and apps that have catch-up showed none.)
          name: it.n, url: it.loc ? `${b}/file/${it.loc.list}/${it.loc.id}` : rel ? rel.url : it.u, catchup: it.cu && !rel ? it.cu : undefined, tvgId: it.epg ? it.k : '', tvgName: it.n, logo: it.logo && it.logo.startsWith('/api/channel-logo/') ? `${b}/logo/${it.logo.slice(18)}` : p4.outputs._pic(site, it.logo), group: it.g, chno: it.num || '', headers: it.h || {}, type: it.t === 'episode' ? 'series' : it.t,
        });
      }
      parts.push(Buffer.from(P.body(items)));
    }).then(() => { parts.push(Buffer.from('\n')); return Buffer.concat(parts); });
  }).then((out) => sendExport(req, res, out, 'audio/x-mpegurl; charset=utf-8', { 'Content-Disposition': 'inline; filename="playlist.m3u"' }));
}
function exportXmltv(req, res) {
  // (The guide's data is a new object at each change, so it's part of what the kept copy was made from.)
  const site = siteOrigin(req); // (an uploaded logo has an address other apps can open: outputs.js _pic)
  const sig = [catalog.version, site, exportSig(), settings().epgDays, Math.floor(Date.now() / 60e3)].join('\n');
  const c = exportMade.get('xml');
  if (c && c.sig === sig && (c.idx !== epg.idx || c.virtual !== epg.virtual)) exportMade.delete('xml');
  const job = exportOnce('xml', sig, () => {
    const now = Date.now();
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="superstation-iptv">'];
    const live = catalog.items.filter((it) => it.epg && exportable(it));
    for (const it of live) out.push(`<channel id="${xmlEsc(it.k)}"><display-name>${xmlEsc(it.n)}</display-name>${it.logo ? `<icon src="${xmlEsc(p4.outputs._pic(site, it.logo))}"/>` : ''}</channel>`);
    // (Lines joined and made into bytes a slice at a time — the same text as joining them all with '\n' at the end.)
    const parts = [Buffer.from(out.join('\n'))];
    const days = settings().epgDays;
    return inSlices(live.length, (from, to) => {
      const out = [];
      for (let i = from; i < to; i++) {
        const it = live[i];
        const sh = chanShift(it);
        // (Two days back for a channel with catch-up in the exported playlist: apps offer past programmes from here. Not all it keeps: this is made whole, in memory.)
        const back = it.cu && !it.loc && !relayOf.uses(lists.ownerOf(it.u) || it.src) ? Math.min(2, it.cu.days || 2) * 86400e3 : 0;
        for (const x of epg.range(it.epg, now - Math.max(2 * 3600e3, back) - sh, now + days * 86400e3 - sh)) {
          let s = `<programme start="${fmtTime(x.s + sh)}" stop="${fmtTime(x.e + sh)}" channel="${xmlEsc(it.k)}"><title>${xmlEsc(x.t)}</title>`;
          if (x.st) s += `<sub-title>${xmlEsc(x.st)}</sub-title>`;
          if (x.d) s += `<desc>${xmlEsc(x.d)}</desc>`;
          out.push(s + moreTags(x) + '</programme>');
        }
      }
      if (out.length) parts.push(Buffer.from('\n' + out.join('\n')));
    }).then(() => { parts.push(Buffer.from('\n</tv>')); return Buffer.concat(parts); });
  });
  const e = exportMade.get('xml');
  if (e && e.job === job && !e.idx) { e.idx = epg.idx; e.virtual = epg.virtual; }
  return job.then((out) => sendExport(req, res, out, 'application/xml; charset=utf-8'));
}

// ---------------------------------------------------------------- web app (built from web/ on start)
const WEB = path.join(cfg.root, 'web');
const PUBLIC = path.join(cfg.root, 'public');
let bundle = null;
// The app in other languages (lib/i18n.js): one file each in web/lang.
let i18n = null;
const langs = () => (process.env.DEV || !i18n ? (i18n = new I18n(path.join(WEB, 'lang'), log)) : i18n);
/** The app's files read side by side, for buildBundle: a hundred of them one after another held every start up on a slow disk (3.0.10). */
async function webTexts() {
  const texts = new Map(), read = async (f) => { texts.set(f, await fs.promises.readFile(f, 'utf8')); };
  const order = JSON.parse(await fs.promises.readFile(path.join(WEB, 'order.json'), 'utf8'));
  await Promise.all([...order.js.map((f) => path.join(WEB, 'js', f)), ...order.css.map((f) => path.join(WEB, 'css', f)), path.join(WEB, 'index.html')].map(read));
  return texts;
}
function buildBundle(texts) {
  const readText1 = (f) => (texts && texts.get(f)) || readText(f);
  const order = JSON.parse(readText(path.join(WEB, 'order.json')));
  const parts = order.js.map((f) => ({ file: f, text: readText1(path.join(WEB, 'js', f)) }));
  const js = parts.map((p) => `/* ${p.file} */\n` + p.text).join('\n;\n');
  const css = cssFallbacks(order.css.map((f) => readText1(path.join(WEB, 'css', f))).join('\n'));
  const html = readText1(path.join(WEB, 'index.html'));
  const tr = langs();
  const v = crypto.createHash('sha1').update(js + css + html + fs.readFileSync(path.join(WEB, 'early.js'), 'utf8') + tr.stamp()).digest('hex').slice(0, 10);
  const mk = (s) => { const raw = Buffer.from(s); return { raw, gz: zlib.gzipSync(raw, { level: 9 }), etag: `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"` }; };
  // (3.0.10: each says itself which version it is, on its first and its last line. The address says which one was asked
  // for, which isn't always the one that came: when the new app.js can't be fetched just after an update, the service
  // worker gives the one it kept — see V.checkApp.)
  bundle = { v, js: mk(`window.APP_V="${v}";${dropComments(js)}`), css: mk(`${dropComments(css)}\n:root{--app-v:${v}}`), html, lang: new Map(tr.list().filter((l) => l.code !== 'en').map((l) => [l.code, mk(tr.script(l.code))])), sw: mk(fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8').replace('__VERSION__', v)) };
  reports.setBundle(v, parts); // (so error reports can name the file and line in web/js)
  return bundle;
}
const getBundle = () => (process.env.DEV ? buildBundle() : bundle || buildBundle());
/** /lang/<code>.js: a language's texts for the page's script. (Asked for by the sign-in page too.) */
function sendLang(req, res, pathname, kept) {
  const m = /^\/lang\/([a-z0-9-]+)\.js$/.exec(pathname);
  const l = m && getBundle().lang.get(m[1]);
  if (!l) throw new HttpError(404, 'Not found');
  return sendGz(req, res, l.raw, l.gz, 'text/javascript; charset=utf-8', l.etag, kept);
}
function appHtml(req) {
  const b = getBundle();
  const s = settings();
  const brand = s.brand || {};
  const esc = (x) => String(x || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return langs().page(b.html, langs().pick(req)).replace(/__V__/g, b.v).replace(/__BRAND__/g, esc(brand.name)).replace('__ACCENT__', /^#[0-9a-f]{6}$/i.test(brand.accent || '') ? `<style>:root{--brand:${brand.accent}}</style>` : '');
}
const LOGIN_HTML = () => fs.readFileSync(path.join(WEB, 'login.html'), 'utf8');
const SETUP_HTML = () => fs.readFileSync(path.join(WEB, 'setup.html'), 'utf8');

/**
 * What the pages may load and run — the backstop if a title, a channel name or a guide entry from a provider ever
 * got written into a page unescaped: script only from this server (and Google's Cast library), never written into
 * the page or its HTML. Pictures, video and requests go anywhere — that's the providers, and the browser plays
 * straight from them. Workers from blob: addresses are hls.js's and mpegts.js's; WebAssembly is the in-browser
 * converter's sound decoder; the frames are trailers. And no other site may show these pages in a frame.
 * (web/index.html and web/login.html therefore carry no script of their own: web/early.js, web/login.js.)
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob: https://www.gstatic.com",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data: blob:',
  'media-src * data: blob:',
  'connect-src * data: blob:',
  "font-src 'self' data: https://fonts.gstatic.com", // (Chrome's Cast button: its device list loads Google's fonts — it was refused, and reported as an error)
  "worker-src 'self' blob:",
  "child-src 'self' blob: https://www.youtube-nocookie.com",
  "frame-src 'self' https://www.youtube-nocookie.com",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

// ---------------------------------------------------------------- server
const HOSTNAME = os.hostname().toLowerCase();
/**
 * This computer's addresses on the home network, as links. In a container (Docker's own network) its addresses are
 * the container's, of no use to anyone outside it: those (172.16–31.x) are left out, and usually nothing is left.
 */
function lanUrls() {
  if (!['0.0.0.0', '::'].includes(cfg.host)) return [];
  const proto = cfg.httpsCert && cfg.httpsKey ? 'https' : 'http';
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && !(IN_DOCKER && /^172\.(1[6-9]|2\d|3[01])\./.test(i.address)))
    .map((i) => `${proto}://${i.address}:${cfg.port}`);
}
function hostAllowed(hostHeader) {
  if (!hostHeader) return true;
  const h = hostHeader.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) return true;
  // (3.0.10: one word, "http://nas:8080": a computer's name at home. In Docker this server's own name is the container's,
  // so a new install opened that way was turned away. No website has such an address, so none can pose as it.)
  if (/^[a-z0-9_-]+$/.test(h)) return true;
  if (h === HOSTNAME || h === `${HOSTNAME}.local` || h === HOSTNAME.split('.')[0] || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.ts.net')) return true;
  if (cfg.allowedHosts.includes('*') || cfg.allowedHosts.includes(h) || (settings().allowedHosts || []).includes(h)) return true;
  try { if (settings().directAddress && new URL(settings().directAddress).hostname.toLowerCase() === h) return true; } catch {}
  // Once the site password isn't the default one, any address is fine (a stranger's page can't sign in).
  return !accounts.d.site.isDefault;
}

const WRONG_NAME = 'This server doesn’t answer to “{a}”. Add it with the ALLOWED_HOSTS setting (see README), or open it by its IP address and set the server up first.';
async function handle(req, res) {
  let u;
  // (An address like "//" or "//a:b" isn't a path at all: answer it rather than leave the request hanging.)
  try { u = new URL(req.url, 'http://x'); } catch { return sendJSON(res, 400, { error: 'Bad request' }); }
  let pathname;
  try { pathname = decodeURIComponent(u.pathname); } catch { pathname = u.pathname; }
  const ctx = { sess: null, profile: null, conn: String(req.headers['x-conn'] || '').slice(0, 40) };
  try {
    // (Behind several proxies X-Forwarded-Host can be "a, b": the first is the address the browser used.)
    // (And the one said when it's turned away: it named the address between the proxy and this server, which is fine.)
    const asked = cfg.trustProxy && req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : req.headers.host;
    if (!hostAllowed(asked)) {
      const why = WRONG_NAME.replace('{a}', () => String(asked).slice(0, 200));
      const lang = langs().pick(req), here = langs().t(lang, WRONG_NAME, { a: String(asked).slice(0, 200) });
      // (In a browser, a page: the first thing a new install showed behind a domain name was {"error":"…"}.)
      if (req.method === 'GET' && /text\/html/.test(req.headers.accept || '')) return sendText(res, 403, `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>403</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">${here.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</body>`, 'text/html; charset=utf-8');
      throw new HttpError(403, why);
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (cfg.csp) { res.setHeader('Content-Security-Policy', CSP); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); }
    // Put off the server by the admin (Admin → Overview → Remove): turned away, whatever's asked for, until the time is up.
    const ban = bans.of(clientIp(req));
    if (ban) return sendBanned(req, res, pathname, ban);
    // Just started: the page loads straight away; what needs the catalogue waits for it to be ready.
    // (At most 40 s — with the catalogue's own wait, under 100 s in all: a huge catalogue can take longer after a restart than a proxy waits — Cloudflare gives up after
    // 100 s and the page gets its error page. "Starting up" instead, and the page asks again by itself.)
    if (catalogReady && /^\/(api|c|k|h)\//.test(pathname) && !/^\/api\/(login|boot|pair\/|events|profiles\/[^/]+\/select$|profiles\/leave$)/.test(pathname)) {
      const ready = await Promise.race([catalogReady.then(() => true, () => true), new Promise((r) => setTimeout(r, 40e3, false).unref())]);
      if (!ready) { res.setHeader('Retry-After', '5'); return sendJSON(res, 503, { error: 'The server is starting up — the catalogue is nearly ready.', starting: true }); }
    }

    // Cast links: /c/<token>/api/session/... etc. — no cookie needed, CORS open, valid for a few hours.
    const cm = pathname.match(/^\/c\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)(\/api\/(?:session|proxy|local|file)\/?.*)$/);
    if (cm) {
      const sig = crypto.createHmac('sha256', castSecret).update(cm[1]).digest('base64url').slice(0, 24);
      let tok;
      try { tok = JSON.parse(Buffer.from(cm[1], 'base64url').toString('utf8')); } catch {}
      const sigOk = sig.length === cm[2].length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(cm[2]));
      // (A link for a conversion session opens that session's files; one for a proxy address or a portal's item opens
      // exactly that — not everything under /api/proxy. And links only read: never DELETE or POST.)
      // (cm[3] is decoded, the signed path may not be: a portal's episode is /api/proxy/stalker/<list>/ep/<id>%7C<…>,
      // and its link — ffmpeg's, for a conversion, or a cast's — was always refused as "expired". Compared decoded too.)
      let tp = typeof (tok && tok.p) === 'string' ? tok.p : null;
      try { if (tp) tp = decodeURIComponent(tp); } catch {}
      const under = tok && typeof tok.p === 'string' && [tok.p, tp].some((p) => cm[3] === p || (/^\/api\/(session|local)\//.test(p) && cm[3].startsWith(p + '/')));
      if (!sigOk || !tok || tok.e < Date.now() / 1000 || !under || !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) throw new HttpError(403, 'This cast link has expired.');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Headers': 'Range', 'Access-Control-Allow-Methods': 'GET, HEAD' }); return res.end(); }
      req.cast = `/c/${cm[1]}.${cm[2]}`;
      pathname = cm[3];
      ctx.sess = { id: 'cast' };
      for (const r of routes) {
        if (r.level !== 'site' || (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD'))) continue;
        const m = pathname.match(r.re);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => { params[k] = m[i + 1]; });
        const out = await r.handler(req, res, params, u.searchParams, ctx);
        if (!res.headersSent && out !== undefined) sendOut(req, res, out);
        return;
      }
      throw new HttpError(404, 'Not found');
    }

    // Exports with the access key.
    const km = pathname.match(/^\/k\/([a-f0-9]+)\/(playlist\.m3u|epg\.xml|file\/([^/]+)\/([^/]+)|logo\/([a-f0-9]{20}\.(?:png|jpg|webp)))$/);
    if (km) {
      if (!crypto.timingSafeEqual(Buffer.from(km[1].padEnd(24).slice(0, 24)), Buffer.from(String(settings().exportKey).padEnd(24).slice(0, 24))) || km[1] !== settings().exportKey) throw new HttpError(401, 'Wrong access key');
      if (km[2] === 'playlist.m3u') return await exportM3U(req, res, km[1]);
      if (km[2] === 'epg.xml') return await exportXmltv(req, res);
      if (km[5]) { const lf = overrides.logoPath(km[5]); if (!lf) throw new HttpError(404, 'Not found'); return serveFile(req, res, lf, { cache: 'max-age=86400' }); }
      // (Not recordings: they're each profile's own, and the exported playlist never names them.)
      const li = km[3] === 'dvr' ? null : lists.libraryItem(km[3], km[4]);
      if (!li) throw new HttpError(404, 'Not found');
      return serveFile(req, res, li.path);
    }

    // Other apps: Xtream Codes logins and the HDHomeRun tuner (off unless the admin turned them on).
    if (await p4.handle(req, res, pathname, u.searchParams)) return;

    const hm = pathname.match(/^\/h\/([A-Za-z0-9_-]{20,})$/);
    if (hm && req.method === 'GET') return handoffLanding(req, res, hm[1]);

    // The automation API (Home Assistant, scripts): API keys instead of cookies, so no CSRF header is needed.
    if (pathname.startsWith('/api/v1/')) { await p5.handleApi(req, res, pathname, u.searchParams); return; }

    ctx.sess = accounts.session(req);
    if (ctx.sess && ctx.sess.profileId) ctx.profile = accounts.profile(ctx.sess.profileId);
    // The profile's PIN was changed since this device entered it: choose the profile again (with the new PIN).
    if (ctx.profile && !accounts.pinCurrent(ctx.sess, ctx.profile)) ctx.profile = null;
    // "Remember on this device" off: the PIN holds for 30 minutes of not using the profile, counted from its last
    // use here — it used to hold for as long as the page stayed signed in, admin's profile included.
    if (ctx.profile && ctx.profile.pin && ctx.profile.pin.hash) {
      const v = ctx.sess.pinOk && ctx.sess.pinOk[ctx.profile.id];
      if (v && typeof v === 'object' && v.until - v.at <= 31 * 60e3) {
        if (Date.now() > v.until) { ctx.profile = null; ctx.sess.profileId = null; accounts.store.save(); }
        else if (v.until - Date.now() < 25 * 60e3) { v.at = Date.now(); v.until = v.at + 30 * 60e3; accounts.store.save(); }
      }
    }
    // A page still showing another profile than the one open on this browser now (switched in a second tab): it's told
    // to choose again. (3.0.9: what it did went to the other profile — its place in a film, My List, its messages.)
    const pid = String(req.headers['x-pid'] || (pathname === '/api/events' && u.searchParams.get('pid')) || '');
    if (pid && ctx.profile && pid !== ctx.profile.id) { ctx.profile = null; ctx.otherTab = true; }
    // A guest watches, and what it does stays on its device's visit (in memory): nothing that would be kept or reach
    // anyone else — recordings, wishlists, messages, watch parties, followed series, its own profile, the admin's pages.
    if (ctx.profile && ctx.profile.guest && req.method !== 'GET' && req.method !== 'HEAD' && GUEST_DENY.test(pathname)) throw new HttpError(403, 'Guests can’t do that — choose your own profile for it.');
    // Keep the browser's cookie as fresh as the session: renewed once a day when the app is opened, so a device in
    // regular use never has to sign in again.
    if (ctx.sess && (pathname === '/' || pathname === '/api/boot') && Date.now() - (ctx.sess.cookieAt || ctx.sess.created) > 86400e3) {
      ctx.sess.cookieAt = Date.now();
      accounts.store.save();
      res.setHeader('Set-Cookie', accounts.cookie(accounts.token(req), secureReq(req)));
    }

    // CSRF: changes must come from our own pages (a custom header can't be sent cross-site without CORS approval).
    if (pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method) && req.headers['x-app'] !== '1') throw new HttpError(403, 'Missing X-App header');

    if (pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
        const m = pathname.match(r.re);
        if (!m) continue;
        if (r.level !== 'public' && !ctx.sess) throw new HttpError(401, 'Sign in required');
        areaGuard(req.method, pathname);
        ctx.mgrOk = managerMay(req.method, pathname);
        if (r.level === 'profile' && !ctx.profile) throw new HttpError(403, 'Choose a profile first.');
        const params = {};
        r.keys.forEach((k, i) => { params[k] = m[i + 1]; });
        const out = await r.handler(req, res, params, u.searchParams, ctx);
        if (!res.headersSent && out !== undefined) sendOut(req, res, out);
        return;
      }
      throw new HttpError(ctx.sess ? 404 : 401, ctx.sess ? 'Not found' : 'Sign in required');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

    // Signed out: the sign-in page and a neutral icon are all there is.
    if (!ctx.sess) {
      if (pathname === '/favicon.ico' || pathname === '/icon.svg') return serveFile(req, res, path.join(PUBLIC, 'icon.svg'), { cache: 'max-age=86400' });
      if (pathname === '/login.js') return serveFile(req, res, path.join(WEB, 'login.js'), { type: 'text/javascript; charset=utf-8' });
      // A new install: the setup page (the site password and the admin profile) instead of signing in.
      const setup = !!accounts.d.site.setup;
      if (setup && pathname === '/setup.js') return serveFile(req, res, path.join(WEB, 'setup.js'), { type: 'text/javascript; charset=utf-8' });
      if (pathname.startsWith('/lang/')) return sendLang(req, res, pathname);
      if (pathname !== '/') { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
      const tr = langs(), lang = tr.pick(req);
      if (setup) return sendText(res, 200, tr.page(SETUP_HTML(), lang).replace('<!--away-->', awayFrom(req) ? '<p class="away" role="alert">' + tr.t(lang, 'This device isn’t on the same home network as the server. Set it up from one that is: on the server itself, open {address}', { address: 'http://localhost:' + cfg.port }) + '</p>' : ''), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
      return sendText(res, 200, tr.page(LOGIN_HTML(), lang), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
    }
    const b = getBundle();
    // (Asked for by its version — the page names it: /app.js?v=… — it can't change, so the browser keeps it and doesn't
    // ask again at every start: a round trip each before anything is drawn. Any other version, or none: checked, as before.)
    const kept = u.searchParams.get('v') === b.v && !process.env.DEV ? 'private, max-age=31536000, immutable' : '';
    if (pathname === '/app.js') return sendGz(req, res, b.js.raw, b.js.gz, 'text/javascript; charset=utf-8', b.js.etag, kept);
    if (pathname === '/app.css') return sendGz(req, res, b.css.raw, b.css.gz, 'text/css; charset=utf-8', b.css.etag, kept);
    if (pathname.startsWith('/lang/')) return sendLang(req, res, pathname, kept);
    // (The page's two small scripts that used to be written into it: see CSP.)
    if (pathname === '/early.js' || pathname === '/login.js') return serveFile(req, res, path.join(WEB, pathname.slice(1)), { type: 'text/javascript; charset=utf-8', ...(kept && pathname === '/early.js' ? { cache: kept } : {}) }); // (early.js: 3.0.10, as the others above; the page waits for it before anything else)
    if (pathname === '/sw.js') return sendGz(req, res, b.sw.raw, b.sw.gz, 'text/javascript; charset=utf-8', b.sw.etag);
    if (pathname === '/manifest.webmanifest') {
      const s = settings();
      return sendText(res, 200, JSON.stringify({
        name: s.brand.name, short_name: s.brand.name.slice(0, 14), start_url: '/', display: 'standalone', background_color: '#0b0d12', theme_color: '#0b0d12',
        icons: [{ src: '/brand-icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }, { src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
      }), 'application/manifest+json');
    }
    if (pathname === '/brand-icon.svg') {
      const s = settings();
      const logo = s.brand.logo || '';
      if (/^data:image\//.test(logo)) {
        const m = logo.match(/^data:(image\/[a-z+.-]+);base64,(.*)$/i);
        if (m) { const buf = Buffer.from(m[2], 'base64'); res.writeHead(200, { 'Content-Type': m[1], 'Content-Length': buf.length, 'Cache-Control': 'no-cache' }); return res.end(buf); }
      }
      return serveFile(req, res, path.join(PUBLIC, 'icon.svg'));
    }
    if (pathname === '/' || !path.extname(pathname)) return sendText(res, 200, appHtml(req), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache', 'X-Page': 'app' });
    const file = path.join(PUBLIC, path.normalize(pathname.slice(1)));
    if (!file.startsWith(PUBLIC + path.sep)) throw new HttpError(403, 'Forbidden');
    return serveFile(req, res, file, { cache: pathname.startsWith('/vendor/') ? 'public, max-age=2592000, immutable' : 'no-cache' });
  } catch (err) {
    // (3.0.10: a full disk, in words, and not filed as a fault of the server's: "ENOSPC: no space left on device, write".)
    if (!err.status && (err.code === 'ENOSPC' || err.code === 'EDQUOT')) { log(`${req.method} ${pathname}: ${err.message}`); err = new HttpError(507, 'The server’s disk is full. Make some room on it and try again.'); }
    const status = err.status || 500;
    if (status >= 500 && ![501, 502, 503, 504, 507].includes(status)) {
      console.error(err);
      if (!err.status) reports.addServer(err, { method: req.method, path: pathname, profile: ctx.profile && ctx.profile.name, device: ctx.sess && ctx.sess.name });
    }
    if (!res.headersSent) sendJSON(res, wireStatus(pathname, status), { error: err.message || 'Server error' });
    else res.destroy();
  }
}

const tls = frontLink.readTls(cfg);
// (Each request as a page's: what TMDB is asked for it goes ahead of the background jobs — lib/tmdb.js turn().)
// (3.0.6: the last few hundred requests — which page or call, when it came in and when it was done — so a spell of
// the server being busy can say which requests came in just before it: the one that held everything up is
// usually among them. Only the path's first parts, without anything after a "?", and long codes in it shortened.)
const reqLog = [];
const reqLabel = (req) => `${req.method} ${String(req.url || '').split('?')[0].split('/').slice(0, 4).map((s) => (s.length > 16 ? s.slice(0, 4) + '…' : s)).join('/')}`.slice(0, 80);
const handlePage = (req, res) => {
  const e = [reqLabel(req), Date.now(), 0];
  reqLog.push(e); if (reqLog.length > 400) reqLog.shift();
  res.once('close', () => { e[2] = Date.now(); });
  return Tmdb.page(() => handle(req, res));
};
const server = tls ? https.createServer(tls, handlePage) : http.createServer(handlePage);
// (3.0.10: an idle connection is kept longer than any proxy in front keeps its end — nginx 60 s, cloudflared and Traefik
// 90 s, Caddy 120 s. Closed here first (at 65 s before), a request the proxy was just sending down it met a closed
// connection: "502 Bad Gateway" now and then after a quiet minute, for no reason anybody could see.)
server.keepAliveTimeout = 125000;
server.requestTimeout = 0;
server.headersTimeout = 130000;

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log('Shutting down…');
  frontLink.tellFrontStopping();
  media.stopAll();
  lists.stopping(); // (a refresh under way isn't a crash: without this the list waited 6–48 hours after every restart that caught one)
  JsonFile.flushAll();
  // (What was still changed in that moment too — a place in a film, a setting: "saved" was answered, and it was gone.)
  setTimeout(() => { JsonFile.flushAll(); process.exit(0); }, 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
/** The background jobs under way just now, in words ("refreshing a list, putting the catalogue together"), or ''. */
function busyDoing() {
  const out = [];
  try {
    for (const l of lists.all()) if (lists.running.has(l.id)) out.push(`refreshing ${l.name}`);
    if (rebuilding) out.push('putting the catalogue together');
    if (fixJob) out.push('checking TMDB matches');
    if (surveyJob) out.push('looking up copies’ lengths');
    if (enrichJob) out.push('fetching TMDB details');
    // (3.0.10: these too — a spell hours after the last build, with none of the jobs above going on, couldn't be put down
    // to anything. The guides are put together a few seconds after the last one came in: said for a moment after.)
    if (lists.guidesRunning && lists.guidesRunning.size) out.push('fetching the TV guides');
    if (epg._making || Date.now() - epg.madeAt < 5000) out.push('putting the TV guides together');
    if (backupRunning) out.push('making a backup');
    if (smartTagging) out.push('sorting titles into categories');
    if (snapSaving) out.push('saving the catalogue for a quick start');
    if (epsJob) out.push('fetching episode details');
    const people = p14deps.people;
    if (people && people.status && people.status.building) out.push('reading who is in each title');
    if (people && people.aheadRun) out.push('fetching people’s pages');
    if (recs && recs.running && recs.running.size) out.push(`working out ${recs.running.size} profile${recs.running.size === 1 ? '’s' : 's’'} recommendations`);
    if (media && media.sessions && media.sessions.size) out.push(`${media.sessions.size} conversion${media.sessions.size === 1 ? '' : 's'} playing`);
  } catch {}
  return out.join(', ');
}
// The server being stuck (one job hogging it, so pages and streams wait): say so in the log, with how long, so slow
// spells can be matched up with what was going on at the time.
{
  let last = Date.now(), worst = 0, since = 0;
  let cpu = process.cpuUsage(), cpuFrom = cpu; // (the processor time this server had used, a second ago and when the spell began)
  // (3.0.4: how much of a spell was the memory clean-up — garbage collection, which stops everything while it runs
  // through a big heap — so a spell with no job under way can be told apart from one some code caused.)
  const gcs = [];
  try {
    const { PerformanceObserver } = require('perf_hooks');
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { gcs.push([e.startTime + performance.timeOrigin, e.duration]); if (gcs.length > 200) gcs.shift(); } }).observe({ entryTypes: ['gc'] });
  } catch {}
  const gcDuring = (from, to) => gcs.reduce((n, [at, d]) => (at + d >= from && at <= to ? n + d : n), 0);
  setInterval(() => {
    const now = Date.now(), lag = now - last - 1000;
    last = now;
    const cpuWas = cpu; cpu = process.cpuUsage();
    if (lag > 2000) { worst = Math.max(worst, lag); if (!since) { since = now - lag; cpuFrom = cpuWas; } }
    if (since && (lag <= 2000 || now - since > 60e3)) {
      const mem = process.memoryUsage();
      // (What was going on at the time, so a spell can be put down to something.)
      const gc = gcDuring(since - 1000, now);
      // (3.0.8: and how much the server itself was working in that time. Hardly at all: it was held up from outside —
      // the computer busy with something else or asleep, or a slow disk — and no job of its own is to blame.)
      const used = (cpu.user + cpu.system - cpuFrom.user - cpuFrom.system) / 1e6, spell = (now - since) / 1000;
      const heldUp = used < spell * 0.3;
      const doing = [heldUp ? 'the computer or its disk held it up (the server itself was hardly working)' : '', busyDoing(), gc >= 1000 ? `${(gc / 1000).toFixed(1)} s of it cleaning up memory` : ''].filter(Boolean).join(', ');
      log(`The server was busy for ${(worst / 1000).toFixed(1)} s and didn’t answer in that time (memory ${Math.round(mem.rss / 1048576)} MB)${doing ? ` — while ${doing}` : ''}`);
      // (In Admin → Errors too, as one issue counting each time: the log isn't always to hand — Docker's copy of it
      // had stopped showing anything — and spells like these were how the matches check showed itself.)
      // (Which requests came in just before it stuck, and how long each took: the details of the report.)
      const before = reqLog.filter((r) => r[1] >= since - 3000 && r[1] <= since + 250).slice(-8).reverse()
        .map((r) => `  ${r[0]} — came in ${((since - r[1]) / 1000).toFixed(1)} s before, ${r[2] ? `done after ${((r[2] - r[1]) / 1000).toFixed(1)} s` : 'still going'}`);
      const details = `Memory: ${Math.round(mem.rss / 1048576)} MB in all, ${Math.round(mem.heapUsed / 1048576)} MB in use by the code; ${(gc / 1000).toFixed(1)} s of the spell was cleaning up memory.\nProcessor time the server used: ${used.toFixed(1)} s of ${spell.toFixed(1)} s${heldUp ? ' — so it was waiting, not working: the computer was busy with something else, asleep, or its disk was slow' : ''}. The computer’s load: ${os.loadavg().map((x) => x.toFixed(1)).join(', ')}.\n` +
        (before.length ? `Requests that came in just before it:\n${before.join('\n')}` : 'No request came in just before it (something the server does by itself).');
      try { reports.addServer({ message: `The server was busy and didn’t answer for ${(worst / 1000).toFixed(1)} s${doing ? ` — while ${doing}` : ''}`, name: 'Busy', stack: details }, { where: 'the server being busy (a job hogging it)' }); } catch {}
      worst = 0; since = 0;
    }
  }, 1000).unref();
}
// A home server should keep running: log unexpected errors instead of dropping everyone's streams.
process.on('uncaughtException', (e) => { console.error('Unexpected error (the server keeps running):', e && e.stack || e); reports.addServer(e, { where: 'uncaught exception' }); });
process.removeListener('uncaughtException', cantStart);
process.on('unhandledRejection', (e) => { console.error('Unhandled promise rejection (the server keeps running):', e && e.stack || e); reports.addServer(e instanceof Error ? e : new Error(String(e)), { where: 'unhandled promise rejection' }); });

(async () => {
  const T = { modules: process.uptime() };
  let t = Date.now();
  // (Read while ffmpeg is looked for and the app's files are put together.)
  const saved = catsnap.load(snapFile).then((snap) => ({ snap }), (e) => ({ e }));
  snapFile = null; // (tens of megabytes: not kept)
  // (3.0.10: the app's files put together while ffmpeg answers, not after.)
  const pages = webTexts().catch(() => null).then((texts) => { buildBundle(texts); });
  pages.catch(() => {}); // (told below)
  media.onDetected = () => { log(media.available ? `ffmpeg found (${media.version || 'it still hasn’t said which'})` : 'ffmpeg not found'); media.testHw().catch(() => null); hub.toAll('settings', publicSettings()); };
  const ff = await media.detect();
  media.testHw().catch(() => null); // in the background: a viewer never waits on a hardware encoder that can't work
  T.ffmpeg = (Date.now() - t) / 1000; t = Date.now();
  for (const g of lists.guides()) if (!g.enabled) epg.removeSource(g.id);
  epg.setOrder(lists.guides().filter((g) => g.enabled).map((g) => g.id));
  await pages;
  T.bundle = (Date.now() - t) / 1000; t = Date.now();
  // Answer straight away ("getting ready…"); the catalogue is put in place in the background, and anything that needs
  // it waits for it. Quickest: the one saved last time (see saveSnapshot). Otherwise the saved lists are read and it's
  // built from them (with the guides in, so channels get their listings).
  const timing = () => Object.entries(T).map(([k, v]) => `${k} ${v.toFixed(1)} s`).join(', ');
  let stale = false;
  // (3.0.10: "Ready" is said once it can be reached as well. With little to read the catalogue is in place before the
  // port is open, and whatever waits for that line — a script, the tests on a busy machine — was refused.)
  let reachable; const answering = new Promise((ok) => { reachable = ok; });
  const sayReady = (rest) => answering.then(() => log(`Ready ${process.uptime().toFixed(1)} s after starting${rest}`));
  catalogReady = (async () => {
    let snap = null;
    { const r = await saved; snap = r.snap; if (r.e) log(`The saved catalogue can’t be used (${r.e.message}): building it from the lists`); }
    if (snap && snap.head && snap.head.v === 1 && snap.items.length) {
      lists.fromSnapshot(snap.head.lists || {});
      catalog.restore(snap.items, snap.head, snap.extras);
      catalogIn();
      // (Details found on TMDB since it was saved, once they're read: before any device is sent the catalogue.)
      const items = catalog.items;
      detailsIn = detailsIn.then(() => Catalog.runSliced((function* () {
        const meta = tmdb.meta.data.m;
        for (let i = 0; i < items.length && items === catalog.items; i++) { if ((i & 1023) === 0) yield; applyMeta(items[i], meta[items[i].k]); }
      })())).then(() => log(`TMDB’s details of ${tmdb.meta.count().toLocaleString('en-US')} titles are in ${process.uptime().toFixed(1)} s after starting`), (e) => log('TMDB details:', e && e.message));
      builtSig = snap.head.sig || '';
      builtKeep = keepSig(catalog._keep || null);
      snapVersion = catalog.version; snapSig = builtSig; snapAt = Date.now();
      stale = builtSig !== catalogInputs();
      T.catalog = (Date.now() - t) / 1000;
      sayReady(`, with the saved catalogue: ${catalog.items.length.toLocaleString('en-US')} items${stale ? ' — something it’s made from changed (lists, settings or an update), so it’s built again in the background meanwhile' : ''} (${timing()}, ${(snap.bytes / 1048576).toFixed(0)} MB)`);
      afterCatalog();
      // (The guides after it, and after the details, which devices with an older catalogue wait for.)
      detailsIn.then(() => { epg.load(); copyLens.s.warm(4).catch(() => {}); });
      // (Smarter categories as they are now — settings or the code may have changed — once the guides are in.)
      epg.ready.then(() => smartRetag('start')).catch(() => {});
      return;
    }
    catalogIn(); // (none: nothing to wait for)
    epg.load(); // (alongside the lists)
    await lists.loadSavedAsync();
    T.lists = (Date.now() - t) / 1000; t = Date.now();
    await epg.ready;
    T.guides = (Date.now() - t) / 1000; t = Date.now();
    await rebuildCatalog();
    T.catalog = (Date.now() - t) / 1000;
    sayReady(` (${timing()})`);
  })()
    .catch((e) => log('Start-up:', e && e.stack || e))
    .then(() => {
      catalogIn();
      catalogReady = null;
      detailsIn.then(() => epg.load());
      lists.startScheduler();
      // The saved catalogue was out of date: the lists it doesn't know are read, then it's built again (once the
      // guides are in, so channels keep their listings). Everything works with the saved one meanwhile.
      // (3.0.10: with lists due to be refreshed — two minutes from now, startScheduler — once those are in, or in a quarter
      // of an hour. After an update everything was built from the old copies, and again as the new ones came in.)
      if (stale) lists.loadSavedAsync({ missingOnly: true }).then(() => epg.ready).then(() => (rebuildAt ? null : lists.listsDue(Date.now() + 3 * 60e3).length ? scheduleRebuild(15 * 60e3) : rebuildCatalog())).catch((e) => log('Start-up:', e && e.stack || e));
    });
  // Under the front (lib/front.js), which holds the port and hands over each connection; otherwise on the port itself.
  const front = require('./lib/front');
  const announce = () => {
    const urls = lanUrls();
    reachable();
    log(`Answering ${process.uptime().toFixed(1)} s after starting (memory limit ${(require('v8').getHeapStatistics().heap_size_limit / 1073741824).toFixed(1)} GB)`);
    const shown = ['0.0.0.0', '::'].includes(cfg.host) ? 'localhost' : cfg.host;
    console.log('');
    console.log(`  ${settings().brand.name} ${cfg.version} is running`);
    console.log(`  ➜ Open      ${tls ? 'https' : 'http'}://${shown}:${cfg.port}   (on this computer)`);
    for (const u of urls) console.log(`  ➜ Network   ${u}   (from a phone, TV or another computer)`);
    // (In a container its own addresses mean nothing outside it: the computer's address is what to open.)
    // (Not when it listens on one address only — HOST=127.0.0.1: nothing else reaches it there. 3.0.10)
    if (!urls.length && ['0.0.0.0', '::'].includes(cfg.host)) console.log(`  ➜ Network   ${tls ? 'https' : 'http'}://<this computer's address>:${cfg.port}   (from a phone, TV or another computer)`);
    console.log(`  ➜ Data      ${D}`);
    console.log(`  ➜ ffmpeg    ${ff.slow ? 'there, but slow to answer: asked again' : ff.ffmpeg ? `found (${ff.version})` : 'NOT FOUND – conversion of MKV/AVI/HEVC/RTMP etc. is off'}`);
    if (accounts.presetApplied) console.log(`  ➜ Password  changed to the new one in ${process.env.SITE_PASSWORD ? "SITE_PASSWORD" : "defaults.json"} — everyone has been signed out`);
    else if (accounts.d.site.setup) console.log('  ➜ Set up    open it in a browser to choose the site password and make your admin profile (only from your home network)');
    else if (accounts.d.site.isDefault) console.log(`  ➜ Password  the site password is still the default (${defaultPassword}) — change it in Admin`);
    // A phone can scan this to open it (not when it's a container: its address isn't known in here).
    if (urls[0] && process.stdout.isTTY !== false && qrTerminal) { try { console.log(''); console.log(qrTerminal(urls[0]).split('\n').map((l) => '    ' + l).join('\n')); } catch {} }
    console.log('');
  };
  if (front.attachToFront(server)) { announce(); front.tellFrontReady(); } else try { server.listen(cfg.port, cfg.host, announce); } catch (e) { setImmediate(() => server.emit('error', e)); } // (thrown here: not a number)
  server.on('error', (e) => {
    const why = frontLink.startProblem(e, { port: cfg.port, host: cfg.host });
    console.error(why ? why.log : e);
    process.exit(1);
  });
})();
