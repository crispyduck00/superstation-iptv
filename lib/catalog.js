'use strict';
const crypto = require('crypto');
const zlib = require('zlib');
const P = require('./parse');
const { log } = require('./util');
const T = require('./titles');
const EV = require('./events');
// Items per page of the catalogue sent to devices (see _payloadSteps). Can be set lower for testing.
const PAGE = Math.max(10, Number(process.env.CATALOG_PAGE) || 100000);
// The light catalogue (TVs, games consoles — see liteItem): smaller pages, each one read in a moment on a slow device.
const LITE_PAGE = Math.max(10, Number(process.env.CATALOG_LITE_PAGE) || 12000);
// (3.0.10: the first page of a big one is a small one: it's all a device waits for before it shows anything, and 100,000
// titles are 4.5 MB — 25 seconds of spinner on a phone with 1.5 Mbit/s. The rest comes in the background, as ever.)
const FIRST_PAGE = Math.min(PAGE, 12000);
// Lists from providers (the only ones whose titles are left out for languages nobody uses).
const PROVIDER_TYPES = new Set(['url', 'file', 'xtream', 'stalker']);

let L;
try { L = require('./langs'); } catch { L = { detect: () => ({ langs: [], clean: '', cleanGroup: '' }), matches: () => true, names: {} }; }

// Adult (18+) content. A category says it best ("FOR ADULTS", "VOD - ADULT +18", "XXX"), and a provider's own adult
// mark counts too. A title on its own says very little: "Adult Swim", "xXx: Return of Xander Cage", "The Hustler",
// "The Playboy Murders", a documentary about a porn site and a film marked "(+18)" for its age rating aren't porn,
// nor is a round-the-clock channel of a drama with "Playboy" in its title. So only a channel's name is read for
// the usual words (a brand only as a channel: "Playboy TV"), and a film's or series' only for the unmistakable ones.
const ADULT = /(^|[^a-z])(xxx|adults?|adultos?|adultes?|adulti|erwachsene|18\s*\+|\+\s*18|porn\w*|eroti[ck]\w*|hustler|playboy|brazzers|nsfw)([^a-z]|$)/i;
const NOT_ADULT = /adult\s*swim|young\s*adults?|adult\s*(animation|animated|cartoons?|contemporary|hits|alternative|education|learning)|(pop|rock|hot|soft)\s*adult/gi;
const ADULT_CHANNEL = /(^|[^a-z])(xxx|porn\w*|brazzers|dorcel|red ?light|nsfw|adults? only|for adults|18\s*\+|\+\s*18)([^a-z0-9]|$)|(^|[^a-z])(playboy|hustler|penthouse)(?=[^a-z]*($|(tv|hd|fhd|uhd|4k|sd|channel)([^a-z]|$)))/i;
const ADULT_TITLE = /[[(]\s*xxx\s*[\])]|(^|[^a-z])(brazzers|nsfw)([^a-z]|$)/i;
const adultWords = (s) => !!s && ADULT.test(String(s).replace(NOT_ADULT, ' '));
/** Whether a list's entry is adult (18+) content: { adult (the provider's mark), group, category, name }, and its type. */
function isAdult(raw, type) {
  if (raw.adult === true) return true;
  if (adultWords(raw.group) || (raw.category !== raw.group && adultWords(raw.category))) return true;
  const name = String(raw.name || '').replace(NOT_ADULT, ' ');
  return (type === 'live' || type === 'radio' ? ADULT_CHANNEL : ADULT_TITLE).test(name);
}
const KIDS = /(^|[^a-z])(kids?|children|cartoons?|animation|animated|anime|family|junior|jr|toons?|baby|babies|preschool|enfants?|niños|infantil|kinder|bambini)([^a-z]|$)/i;
const QUALITY = /[\s._-]*[[(]?\b(4k|uhd|fhd|hd|sd|hevc|h\.?26[45]|x26[45]|1080p|720p|2160p|480p|hdr|dolby vision|multi[- ]?(?:sub|audio)?|vostfr|vf|subbed|dubbed)\b[\])]?/gi;

// How strict each certificate is (0 = little kids … 4 = adults only).
const CERT = {
  'g': 0, 'tv-y': 0, 'tv-y7': 0, 'tv-y7-fv': 0, 'tv-g': 0, 'u': 0, 'all': 0, '0': 0,
  'pg': 1, 'tv-pg': 1,
  'pg-13': 2, 'tv-14': 2, '12': 2, '12a': 2, '13': 2,
  'r': 3, 'tv-ma': 3, '15': 3, '16': 3, 'ma15+': 3, '17': 3,
  'nc-17': 4, 'x': 4, '18': 4, 'r18+': 4, 'xxx': 4,
  // Other countries' (TMDB gives a title's rating country by country; lib/tmdbmore.js picks which is used). Only
  // ones that mean the same everywhere: a bare "A" is "all ages" in Spain and Mexico and "adults only" in India, so
  // it — like "B", "C", "L", "M", "T" — stays unknown, and the next country's rating is taken.
  'tp': 0, 'al': 0, 'apta': 0, 'aa': 0, 'btl': 0, 'u/a': 1, 'ua': 1,
  '14a': 2, 'vm14': 2, 'b15': 3, '18a': 3, 'r18': 4, 'vm18': 4,
};
// (Remembered: a profile's filter asks this for every one of ~100,000 items, and there are only a few dozen
// different ratings — working each out again was most of the time a full pass over the catalogue took.)
const CERT_SEEN = new Map();
function certLevel(c) {
  if (!c) return -1;
  const s = String(c);
  let lvl = CERT_SEEN.get(s);
  if (lvl !== undefined) return lvl;
  lvl = certLevel0(s);
  if (CERT_SEEN.size > 2000) CERT_SEEN.clear();
  CERT_SEEN.set(s, lvl);
  return lvl;
}
function certLevel0(s) {
  const k = s.trim().toLowerCase().replace(/^(fsk|age|ages|rated)\s*:?\s*/, '').replace(/\s+/g, '');
  if (k in CERT) return CERT[k];
  // An age in it: "16", "K-12", "MA15+", "+13", "12PG".
  const m = /\d{1,2}/.exec(k);
  if (m) { const n = parseInt(m[0], 10); return n <= 6 ? 0 : n <= 10 ? 1 : n <= 14 ? 2 : n <= 17 ? 3 : 4; }
  return -1;
}

const QWORDS = /\b(hd|fhd|uhd|4k|sd|hevc|h265|h264|1080p|720p|backup|the)\b/g;
const norm0 = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(QWORDS, '').replace(/[^a-z0-9Ѐ-ӿ؀-ۿ぀-ヿ一-鿿가-힯]+/g, '');
/**
 * The name as a merge key. Scripts the line above drops (Greek, Hebrew, Thai, Devanagari…) can leave only digits or
 * nothing ("ΑΝΤ1" and "ΕΡΤ1" both → "1"), so different channels and films merged: then the name itself goes in too.
 * (Names that keep letters keep exactly the same key: it's in viewers' history and progress.)
 */
const norm = (s) => {
  const n = norm0(s);
  if (/\D/.test(n)) return n;
  const raw = String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  // (A name of only signs — "?!", "#" — keeps nothing at all: the name itself, or every such title of a year was one.)
  if (!/\p{L}/u.test(raw.replace(/[a-zЀ-ӿ؀-ۿ぀-ヿ一-鿿가-힯]+/g, ''))) return n || (/[\p{L}\p{N}]/u.test(raw) ? '' : String(s || '').trim().replace(/\s+/g, ' ').toLowerCase()); // (only a name of pure signs: a tags-only name like "HD" keeps its old empty key)
  return n + '|' + raw.replace(QWORDS, ' ').trim().replace(/\s+/g, ' ');
};
// A channel's name key: a name with nothing kept from it still goes by its guide id first, as it always did.
const liveNorm0 = (name, tvgId) => (norm0(name) ? norm(name) : String(tvgId || '').toLowerCase() || norm(name));
// (A channel an hour behind says so with its "+1": without it "ITV +1" was "ITV 1", and played as its backup copy. Not
// "CANAL+ 1", whose plus is its name's.)
const HOUR_BEHIND = /[^\s+]\s*\+([12])$/;
const liveNorm = (name, tvgId) => { const m = HOUR_BEHIND.exec(String(name || '')); return liveNorm0(name, tvgId) + (m ? '+' + m[1] : ''); };
// (crypto.hash, where there is one: the same digest without making a Hash object for each — a build makes several
// keys for each of a hundred thousand entries.)
const keyOf = typeof crypto.hash === 'function'
  ? (id) => crypto.hash('sha1', id, 'base64url').slice(0, 11)
  : (id) => crypto.createHash('sha1').update(id).digest('base64url').slice(0, 11);

const md5 = typeof crypto.hash === 'function' ? (s) => crypto.hash('md5', s, 'buffer') : (s) => crypto.createHash('md5').update(s).digest();

const LITTLE_MARKS = /[\u02b0-\u02b8\u02e0-\u02e4\u1d9b-\u1dbf\u2070-\u209f\u24b6-\u24e9]/;
const LITTLE_MARKS_G = /[\u02b0-\u02b8\u02e0-\u02e4\u1d9b-\u1dbf\u2070-\u209f\u24b6-\u24e9]+/g;
// (3.0.10: "ESPN HD 60FPS" is that channel too, as "ESPN ⁶⁰ᶠᵖˢ" was: not one of its own.)
const FPS = /[\s._-]*[[(]?\b[2356]\d ?fps\b[\])]?/gi;
function cleanTitle(s, legacy) {
  s = String(s || '');
  if (/\dfps|\d fps/i.test(s)) { const t = s.replace(FPS, ' ').trim(); if (t && t !== s) { T.asBefore.hit = true; if (!T.asBefore.on) s = t; } }
  let t = s.replace(QUALITY, ' ').replace(/[\u1d2c-\u1d6a]+/g, ' ');
  // Little marks providers add for quality or source ("VIRGIN ONE ˢ", "BBC Two Ⓖ", "ESPN ⁶⁰ᶠᵖˢ").
  // (`legacy`: as names were cleaned before, for the keys saved things used.)
  if (!legacy) t = t.replace(LITTLE_MARKS_G, ' ');
  // What's left between removed quality tags ("TF1 HDR/UHD/4K" → "TF1 / /"): drop the orphaned slashes and a
  // lone "+", but not the one in a name ("CANAL+").
  t = t.replace(/(?:\s*\/)+(?=\s|$|\+)/g, ' ').replace(/\s+\+(?=\s|$)/g, ' ').replace(/\s{2,}/g, ' ');
  t = t.replace(/[\s|:•·▎\/-]+$/, '').replace(/^[\s|:•·▎\/-]+/, '').trim();
  return t || String(s || '').trim();
}
function yearOf(s) {
  const m = String(s || '').match(/[([\s.-]((?:19|20)\d{2})[)\]\s.]*$/) || String(s || '').match(/\(((?:19|20)\d{2})\)/);
  return m ? parseInt(m[1], 10) : 0;
}
// (Only a language's or country's tag: "USA - Part 1" keeps its "USA" if it isn't one of these.)
const EP_L = '(?:EN|ENG|FR|FRE|FRA|DE|GER|DEU|ES|SPA|ESP|IT|ITA|NL|PT|BR|PL|TR|AR|RU|UK|GB|US|SE|SV|NO|DK|DA|FI|GR|EL|HU|CZ|CS|RO|BG|HR|SR|SK|SL|HE|HI|JA|JP|KO|KR|ZH|CN|VO|VF|VOST|VOSTFR|MULTI|LAT|LATAM|IN|PK|AL|EX|NF|AMZ|D\\+)';
const EP_LANG = new RegExp(`^(?:[|[(]\\s*)?${EP_L}(?:\\s*[|\\])])?\\s*(?:[-–:|]\\s*)+`);
const EP_TAG = new RegExp(`^[|[(]\\s*${EP_L}\\s*[|\\])]\\s*(?:[-–:|]\\s*)*`);
const ONLY_TAG = new RegExp(`^\\s*[|[(]?\\s*${EP_L}\\s*[|\\])]?\\s*[-–:|]*\\s*$`);
const EP_QUALITY = /(?:\s*[-–|]?\s*[[(]?\s*\b(?:2160p|1080p|720p|480p|4k|uhd|fhd|hevc|[xh]\.?26[45])\b\s*[)\]]?)+\s*$/i;
const EP_SXE = /^(?:S\d{1,3}\s*E\d{1,4}|\d{1,2}x\d{1,3})\s*(?:[-–:|.]\s*)*/i;
// The series' name at the start of an episode's. (The last few made are kept: a list's episodes of a series come one
// after another, and making it again for each took a good part of a build.)
const epShowRes = new Map();
const epShowRe = (show) => {
  let re = epShowRes.get(show);
  if (!re) {
    if (epShowRes.size >= 64) epShowRes.clear();
    re = new RegExp(`^${show.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:\\(\\d{4}\\))?\\s*(?:[-–:|]\\s*)*`, 'i');
    epShowRes.set(show, re);
  }
  return re;
};
/**
 * An episode's own name, without what a provider's file name puts round it (2.9): a language tag ("FR - ", "|EN| ",
 * "[DE] "), the series' name, the season and episode ("S01E01", "1x01"), and a name that's only "Episode 1"
 * ("Épisode 1", "Ep. 1", "Folge 1"…): then there's none, and the app says "Episode 1" in the viewer's words.
 */
function cleanEpTitle(title, show) {
  let t = String(title || '').trim();
  if (!t) return '';
  const showRe = show ? epShowRe(String(show)) : null;
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t.replace(EP_TAG, '').replace(EP_LANG, '');
    if (showRe) t = t.replace(showRe, '');
    t = t.replace(EP_SXE, '');
    if (t === before) break;
  }
  t = t.replace(/^[-–:|.\s]+/, '').replace(EP_QUALITY, '').trim(); // ("The Pilot 1080p")
  if (/^(?:episode|épisode|episodio|episódio|ep\.?|folge|aflevering|odcinek|avsnitt|afsnit|jakso|bölüm|серия|эпизод|chapter|capítulo|capitulo)\s*\d+$/i.test(t) || /^\d+$/.test(t)) return '';
  return t;
}

// A year at the end of a name, when it can be one: "Blade Runner 2049" and "Space: 2099" aren't dated by their names
// (a copy of either with its real year was otherwise another title, with a year to come shown on the undated one).
const nameYear = (s) => { const y = yearOf(s); return y && y <= new Date().getFullYear() + 2 ? y : 0; };
const stripYear = (s) => String(s || '').replace(/\s*[([]((?:19|20)\d{2})[)\]]\s*$/, '').replace(/\s+((?:19|20)\d{2})$/, '').trim();
/**
 * Genre names, tidied so the same genre from different sources (providers, TMDB's movie and TV lists, other
 * languages) groups together: "Sci-Fi & Fantasy" → Science Fiction + Fantasy, "Comédie" → Comedy, …
 */
const GENRE_ALIAS = new Map(Object.entries({
  'sci-fi': 'Science Fiction', scifi: 'Science Fiction', 'sci fi': 'Science Fiction', 'science-fiction': 'Science Fiction', 'science fiction': 'Science Fiction',
  'ciencia ficcion': 'Science Fiction', fantascienza: 'Science Fiction', 'sciencefiction': 'Science Fiction',
  documentary: 'Documentary', documentaries: 'Documentary', docu: 'Documentary', documentaire: 'Documentary', documental: 'Documentary', dokumentation: 'Documentary',
  dokumentarfilm: 'Documentary', dokumentar: 'Documentary', documentario: 'Documentary', documentales: 'Documentary', docs: 'Documentary',
  animation: 'Animation', animated: 'Animation', cartoon: 'Animation', cartoons: 'Animation', anime: 'Anime',
  animacion: 'Animation', animazione: 'Animation', 'dessin anime': 'Animation', zeichentrick: 'Animation',
  comedy: 'Comedy', comedie: 'Comedy', comedia: 'Comedy', komodie: 'Comedy', commedia: 'Comedy', sitcom: 'Comedy', sitcoms: 'Comedy', comedies: 'Comedy',
  'stand up': 'Comedy', standup: 'Comedy', 'stand up comedy': 'Comedy',
  drama: 'Drama', drame: 'Drama', dramas: 'Drama', dramma: 'Drama',
  horror: 'Horror', horreur: 'Horror', terror: 'Horror', terreur: 'Horror', orrore: 'Horror',
  thriller: 'Thriller', suspense: 'Thriller', crime: 'Crime', policier: 'Crime', 'true crime': 'Crime', krimi: 'Crime', crimen: 'Crime', policiaco: 'Crime', poliziesco: 'Crime',
  romance: 'Romance', romantic: 'Romance', romantik: 'Romance', romantique: 'Romance', romantico: 'Romance', romantica: 'Romance', romantisch: 'Romance',
  action: 'Action', accion: 'Action', azione: 'Action', adventure: 'Adventure', aventure: 'Adventure', aventura: 'Adventure', avventura: 'Adventure', abenteuer: 'Adventure',
  family: 'Family', familie: 'Family', famille: 'Family', familia: 'Family', familiar: 'Family', kids: 'Kids', children: 'Kids', enfants: 'Kids', kinder: 'Kids', infantil: 'Kids',
  fantasy: 'Fantasy', fantastique: 'Fantasy', fantasia: 'Fantasy', mystery: 'Mystery', mystere: 'Mystery', misterio: 'Mystery', mistero: 'Mystery',
  history: 'History', historical: 'History', historia: 'History', histoire: 'History', historique: 'History', geschichte: 'History', storia: 'History',
  war: 'War', guerra: 'War', guerre: 'War', krieg: 'War', politics: 'Politics', western: 'Western',
  music: 'Music', musical: 'Music', musique: 'Music', musica: 'Music', musik: 'Music', reality: 'Reality', 'reality tv': 'Reality', 'game show': 'Reality', gameshow: 'Reality',
  news: 'News', talk: 'Talk', 'talk show': 'Talk', talkshow: 'Talk', soap: 'Soap', 'tv movie': 'TV Movie', telefilm: 'TV Movie',
  sport: 'Sport', sports: 'Sport', biography: 'Biography', biopic: 'Biography', silent: 'Silent', 'silent movies': 'Silent', 'silent movie': 'Silent', 'silent film': 'Silent',
  short: 'Short', shorts: 'Short', 'short film': 'Short',
}));
const plainAccents = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
/**
 * One genre name, tidied: "Comedy." → Comedy, "Talk-Show" → Talk, "Mystère" → Mystery, "Krimi" → Crime; one that
 * isn't known keeps its words, each with a capital ("teen drama" → Teen Drama).
 */
const normGenre = (g) => {
  const k = String(g || '').normalize('NFC').trim().toLowerCase().replace(/^[\s\-–—•*.:]+|[\s\-–—•*.:!]+$/g, '').replace(/\s+/g, ' ');
  if (!k || k.length > 28 || /^\d+$/.test(k)) return '';
  const p = plainAccents(k), sp = p.replace(/-/g, ' ');
  return GENRE_ALIAS.get(k) || GENRE_ALIAS.get(p) || GENRE_ALIAS.get(sp) || k.replace(/(^|[\s-])(\S)/g, (m, a, c) => a + c.toUpperCase());
};
/** A provider's or TMDB's genres ("Comedy, Drama", "Action &amp; Adventure", ["Crime"]) → tidied names, each once. */
const genresOfUncached = (s) => {
  const out = [];
  const ent = (x) => String(x).replace(/&amp;/gi, '&').replace(/&#0*39;|&apos;/gi, "'").replace(/&quot;/gi, '"').replace(/&nbsp;/gi, ' ');
  for (const part of (Array.isArray(s) ? s.map(ent) : ent(s || '').split(/[,/|&;]+/))) {
    for (const x of String(part).split(/\s+&\s+|\s+and\s+/i)) { const g = normGenre(x); if (g && !out.includes(g)) out.push(g); }
  }
  return out;
};
// (Remembered: the same few genre lists come up for most items — a saved catalogue's restore and TMDB's details tidy
// every item's at start-up. Only plain strings and arrays of them; each caller gets its own copy.)
const GENRES_SEEN = new Map();
const genresOf = (s) => {
  let key;
  if (typeof s === 'string') key = 's' + s;
  else if (Array.isArray(s) && s.every((x) => typeof x === 'string')) key = 'a' + JSON.stringify(s);
  else return genresOfUncached(s);
  let r = GENRES_SEEN.get(key);
  if (!r) { if (GENRES_SEEN.size >= 5000) GENRES_SEEN.clear(); r = genresOfUncached(s); GENRES_SEEN.set(key, r); }
  return r.slice();
};
const COUNTRY_TAG = /^\s*[[|(]?\s*([A-Z]{2,3})\s*[\]|):▎➾✦•-]/;
const COUNTRIES = new Set('US USA UK GB CA AU NZ IE ZA IN PK FR DE AT CH BE NL ES MX AR BR PT IT TR GR RU UA PL RO HU CZ SK BG RS HR BA SI MK AL SE NO DK FI IS EE LV LT CN JP KR VN TH ID MY PH SA AE EG MA DZ TN IQ IR IL'.split(' '));

/**
 * The combined catalogue: every enabled list merged into one, duplicates folded together (other copies become
 * backup streams), languages detected, series grouped into shows, and each item given a stable key so progress,
 * bookmarks and recommendations survive list refreshes.
 */
// Streaming-service labels providers put in front of titles ("NF - Title" = from Netflix): not part of the name.
const IN_3D = /(?:^|[\s([|_.-])3D(?=$|[\s)\]|_.-])/; // (all of a film's copies when it's its name, "Saw 3D": then it says nothing)
const SERVICE = /^\s*(NF|NETFLIX|D\+|DSNP|DISNEY\+?|A\+|ATV\+?|APPLE TV\+?|AMZ|PRIME|HBO|MAX|HULU|PCK|PEACOCK|P\+|PARAMOUNT\+?|TOP|SC|SPT)\s*[-|:]\s+/i;
// Recordings made in a cinema: kept, but only as a backup to a proper copy of the same film.
// Names of things that come round every year (sports above all): the same name a year apart is another event.
// Two copies years apart (a remake given the original's TMDB entry): not put together. (1970: an empty release date.)
const realYear = (y) => (y === 1970 ? 0 : y || 0);
// Movie IDs supplied by lists (including local movie folders). Zero means unknown.
const movieId = (it) => it && it.t === 'movie' && it.tmdb && /^[1-9]\d*$/.test(it.tmdb) ? String(it.tmdb) : '';
const otherMovie = (a, b) => {
  const left = movieId(a), right = movieId(b);
  return !!left && !!right && left !== right;
};
const movieKey = (kp, id) => kp.replace(':\u0000', ':t' + id + ':\u0000');

// The name key ignores "The". Keep the two films apart before _sameTitleSteps can
// compare their IDs. Keep the existing key with its owner, or the lower ID on a fresh build.
function distinguishMovie(it, prev, byKey) {
  const owner = byKey.get(it.k);
  const collision = otherMovie(prev, it);
  if (!collision && (prev || !byKey.size || (owner && !otherMovie(owner, it)))) return;
  const moveFirst = collision && (movieId(owner) === it.tmdb || (!owner && +it.tmdb < +prev.tmdb));
  const split = moveFirst ? prev : it;
  const kp = movieKey(split._kp, split.tmdb);
  const k = keyOf(kp.replace('\u0000', split.lg[0] || ''));
  // A list can be temporarily offline. Keep the surviving film's own key and
  // don't alias the absent film's history or parental locks to it.
  if (!collision && !byKey.has(k)) return;
  split._kp = kp;
  split.k = k;
  split._lk = [];
  return split;
}

// (_ys: the years a title's copies give, when they don't agree: apart from all of them.)
const yearsApart = (a, b, by = 1) => {
  if (a._ys || b._ys) return (a._ys || [a.y]).every((y) => (b._ys || [b.y]).every((z) => yearsApart({ y }, { y: z }, by)));
  const x = realYear(a.y), y = realYear(b.y); return !!(x && y && Math.abs(x - y) > by);
};
// (_ny: the year written in the name. 3.0.10: "Charmed (1998)" and "Charmed (2018)" with no TMDB numbers were one series,
// episodes and all. Five years at least: some providers write the year of the latest season.)
const otherShow = (a, b) => (a.tmdb && b.tmdb && a.tmdb !== '0' && b.tmdb !== '0' ? a.tmdb !== b.tmdb && yearsApart(a, b) : !!a._ny && !!b._ny && Math.abs(a._ny - b._ny) >= 5);
const EVENTISH = /\b(?:race|qualifying|qualification|practice|training|grand prix|gp|vs?\.?|versus|ufc|wwe|aew|nxt|nfl|nba|nhl|mlb|f1|motogp|nascar|week|round|stage|match|matchday|highlights|final|semi-?final|awards?|oscars|grammys|ceremony|festival|concert|live|edition|season|episode|part|raw|smackdown|dynamite|rampage|collision)\b|\b(?:19|20)\d{2}[.-]\d{2}[.-]\d{2}\b/i;
/**
 * Which piece of an event, or of a film in parts, a name is: the part of the night (prelims, main card, countdown…),
 * the part's number, the day it was on. "" for the whole thing. (Words like "Live", "vs", "Final" alone say nothing:
 * "Live and Let Die", "Freddy vs. Jason", "Final Destination".)
 */
const PIECES = [
  [/\bearly[\s-]*pr[ei]l?im\w*/i, 'early'], [/\bpr(?:el|em)i?[lm]\w*s?\b/i, 'prelims'], [/\bmain[\s-]*card\b/i, 'main'],
  [/\bcountdown\b/i, 'countdown'], [/\bweigh[\s-]*ins?\b/i, 'weighin'], [/\bpress(?:er|[\s-]*conference)\b/i, 'press'],
  [/\bembedded\b/i, 'embedded'], [/\bbreakdown\b/i, 'breakdown'], [/\bhighlights?\b/i, 'highlights'], [/\brecap\b/i, 'recap'],
  [/\b(?:pre|post)[\s-]*(?:show|fight|game)\b|\bkick[\s-]*off\b/i, 'show'], [/\bqualifying\b|\bqualification\b/i, 'quali'],
  [/\bpractice\b|\bfp[1-3]\b/i, 'practice'], [/\bsprint\b/i, 'sprint'], [/\bshootout\b/i, 'shootout'],
];
const PIECE_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
function pieceOf(name) {
  const s = String(name || '');
  // (The main card is what a fight night's video without a part named is: "UFC 334: Gane vs. Hokit" / "… (Main Card)".)
  const cards = PIECES.filter(([re, w]) => re.test(s) && w !== 'main' && !(w === 'prelims' && /\bearly[\s-]*pr[ei]l?im/i.test(s))).map(([, w]) => w);
  const pm = s.match(/\b(?:part|pt|chapter|vol(?:ume)?|day|night|round|stage|week)\.?\s*(\d{1,2}(?:\s*&\s*\d{1,2})?|one|two|three|four|five|six|iii|ii|iv|vi|i|v)\b/i);
  const part = pm ? pm[1].replace(/\s+/g, '').toLowerCase().replace(/^[a-z]+$/, (w) => String(PIECE_NUM[w] || w)) : '';
  const dm = s.match(/\b((?:19|20)\d{2})[.\-\s/](\d{2})[.\-\s/](\d{2})\b/) || s.match(/\b(s\d{1,2}\s*w\d{1,2})\b/i);
  const day = dm ? (dm[3] ? dm[1] + dm[2] + dm[3] : dm[1].replace(/\s+/g, '').toLowerCase()) : '';
  return { cards: cards.sort().join('+'), part, day };
}
// The numbers in two names, when both have some and they differ ("… 1" / "… 2"; not "Death Race 4" / "Death Race:
// Beyond Anarchy", nor a year).
const numsOf = (s) => (looseName(s).match(/\d+/g) || []).filter((n) => n.length < 4 || +n < 1900 || +n > 2100).map(Number).sort((a, b) => a - b).join(',');
const numsApart = (a, b) => { const x = numsOf(a), y = numsOf(b); return !!x && !!y && x !== y; };
const samePiece = (a, b) => { const x = pieceOf(a.n), y = pieceOf(b.n); return x.cards === y.cards && x.day === y.day && x.part === y.part; };
/**
 * A name as _sameTitleSteps compares titles: as the key's (norm), and besides — "Part II", "Part Two", "Pt2" and "II" are "2"
 * ("Rocky V" / "Rocky 5", "A Quiet Place Part II" / "A Quiet Place Part 2"), letters accents can't be taken off are
 * plain ("Kıskanmak" / "Kiskanmak", "Kiralık Aşk" / "Kiralik Ask"), and words in another script after a name in
 * Latin letters are left out ("River Of Ghosts رودخانه ارواح"). (Not the key itself: that's in viewers' history.)
 */
const LROMAN = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
function looseName(name) {
  let s = T.plainLetters(String(name || ''));
  const w = s.split(/\s+/);
  let end = w.length;
  while (end > 0 && /\p{L}/u.test(w[end - 1]) && !/\p{Script=Latin}/u.test(w[end - 1])) end--;
  if (end < w.length && w.slice(0, end).filter((x) => /\p{Script=Latin}{2}/u.test(x)).length >= 2) s = w.slice(0, end).join(' ');
  s = s.replace(/\s*&\s*/g, ' and ')
    .replace(/\b(?:part|pt|chapter)\.?\s+(one|two|three|four|five|six)\b/gi, (x, w) => PIECE_NUM[w.toLowerCase()]) // ("Dune: Part Two" / "Dune Part 2")
    .replace(/\b(?:part|pt|chapter)\.?\s*(?=\d{1,2}\b|(?:ii|iii|iv|vi|vii|viii|ix)\b)/gi, '')
    .replace(/\b(ii|iii|iv|vi|vii|viii|ix)\b/gi, (r) => LROMAN[r.toLowerCase()])
    // ("V" and "X" only at the end or before a colon: "Rocky V", "The Prophecy V: Forsaken" — not "V for Vendetta".)
    .replace(/(\S\s+)([vx])(?=\s*(?::|$))/gi, (x, a, r) => a + LROMAN[r.toLowerCase()]);
  return norm(s);
}
// A fight night's prelims and main card, "Part One" and "Part Two", Monday's and Tuesday's show — one TMDB id, two
// videos: kept apart when they're different pieces (a part's number against none is the same film: "Mesrine, Part 2 -
// Public Enemy #1" / "Mesrine: Public Enemy #1"). Two copies of one piece are one, however each provider writes it.
const eventApart = (a, b) => {
  if (a.t !== 'movie' || !(EVENTISH.test(a.n) || EVENTISH.test(b.n))) return false;
  const x = pieceOf(a.n), y = pieceOf(b.n);
  return x.cards !== y.cards || x.day !== y.day || (!!x.part && !!y.part && x.part !== y.part);
};
const CAMRIP = /\s*[[(]\s*(?:HD)?(?:CAM|TS|TELESYNC|TELECINE|TC|SCREENER|SCR|HDTS)(?:[- ]?RIP)?\s*[\])]/i;
const SERVICE_NAMES = { nf: 'Netflix', netflix: 'Netflix', 'd+': 'Disney+', dsnp: 'Disney+', 'disney+': 'Disney+', disney: 'Disney+', 'a+': 'Apple TV+', 'atv+': 'Apple TV+', atv: 'Apple TV+', 'apple tv+': 'Apple TV+', 'apple tv': 'Apple TV+', amz: 'Prime Video', prime: 'Prime Video', hbo: 'HBO', max: 'Max', hulu: 'Hulu', pck: 'Peacock', peacock: 'Peacock', 'p+': 'Paramount+', 'paramount+': 'Paramount+', paramount: 'Paramount+' };
const DIVIDER = /^\s*[#=*~]{3,}.*[#=*~]{3,}\s*$|^\s*[#=*~_\-–—•.\s]+\s*$/;

/**
 * A list's entry as far as its language: { type, ep, showName, ev, evp, dname, det, langs }, or null for one that isn't
 * something to watch.
 */
function readEntry(l, raw) {
  if (!raw.url && raw.type !== 'show') return null;
  if (raw.relative) return null;
  // Providers put fake "channels" in as headings ("##### SPORT #####"): not something anyone can watch.
  if ((raw.type === 'live' || raw.type === 'radio') && DIVIDER.test(raw.name || '')) return null;
  let type = raw.type;
  let ep = raw.ep || null;
  let showName = raw.show || '';
  // (An episode written out in words was a film of its own before 3.0.10: read as one when it's asked how things were.)
  const epOf = (series) => { const e = P.episode(raw.name, series); if (e && (e.words || e.was)) { L.asBefore.hit = true; if (L.asBefore.on) { if (e.words) return null; e.show = e.was; } } return e; };
  if (type === 'series') {
    const e = epOf(/\/series\//.test(raw.url));
    if (e) { type = 'episode'; ep = { season: e.season, episode: e.episode, title: e.title }; showName = e.show; } else type = 'movie';
  } else if (type === 'movie' && !ep && /\/series\//.test(raw.url)) { // (the address first: the name's test is slow, and every film came through it)
    const e = epOf(true);
    if (e) { type = 'episode'; ep = { season: e.season, episode: e.episode, title: e.title }; showName = e.show; }
  }
  // Pay-per-view channels that carry the event in their name: name the channel, keep the event aside.
  let ev = (type === 'live' || type === 'radio') ? T.liveEvent(raw.name) : null;
  // (Other ways of writing it, with the start time: lib/events.js. The channel then gets listings from its name.)
  const evp = type === 'live' && EV.maybeEvent(raw.name) ? EV.parseEventName(raw.name, { tz: l.evTz || l.tz }) : null;
  if (!ev && evp) ev = { n: evp.chan, tag: evp.tag, ev: evp.title ? (evp.comp ? evp.comp + ': ' : '') + evp.title : '', evs: evp.none ? 'none' : evp.ended ? 'ended' : evp.live ? 'live' : '', own: true };
  const dname = ev ? (ev.tag ? `${ev.tag}: ${ev.n}` : ev.n) : raw.name;
  let det = L.detect({ name: dname, group: raw.group || '', tvgLanguage: raw.lang || '', tvgCountry: raw.country || '', tvgId: raw.tvgId || '', category: raw.category || '', type });
  let langs = l.lang ? [l.lang] : det.langs || [];
  if (!l.lang) { const r = T.refineLangs(type, raw.name, raw.group || raw.category || '', langs, ev && ev.tag, L.fromCountry); if (r) langs = r; }
  return { type, ep, showName, ev, evp, dname, det, langs };
}
/** Is it in languages nobody in the household watches? */
const otherLang = (R, keep) => R.langs.length > 0 && !L.matches(R.langs, keep.langs, { unknown: keep.unknown });

/**
 * A list's entries as the catalogue's items, packed: { parts: [compressed JSON, PACK items each], dropped, adult, sum }.
 * Made on the thread that read the list (opt: Catalog.itemOpts), without those the catalogue leaves out anyway: with a
 * million entries, most in languages nobody here watches, the build went into handing every one of them over to the
 * server's thread, tidying it up there and clearing it away. (sum: what the parts hold, to tell whether it changed.)
 */
const PACK = 1000;
const utf8 = new TextDecoder();
function packItems(l, items, opt) {
  const c = new Catalog({ lists: null, epg: null, getSettings: () => opt.S });
  c._keepFor = opt.keep; c._noAdult = opt.S.noAdult; c._dropped = 0;
  c._adultSeen = { n: 0, groups: new Map(), max: Infinity };
  if (opt.splits && Object.keys(opt.splits).length) { const { copyId } = require('./badcopies'); c.copySplit = (id, t, u) => opt.splits[copyId(id, t, u)] || null; }
  const parts = [], h = crypto.createHash('sha1'), enc = new TextEncoder(), groupCache = new Map();
  let cur = [];
  // (Compressed, on this thread — 3.0.10: they stay in memory from one build to the next, 135 MB for seven lists.
  // A copy of its own size: it's handed over to the server's thread.)
  const flush = () => { const x = enc.encode(JSON.stringify(cur)); h.update(x); parts.push(new Uint8Array(zlib.deflateRawSync(x, { level: 1 }))); cur = []; };
  for (const raw of items) {
    const it = c._item(l, raw, groupCache);
    if (it && cur.push(it) === PACK) flush();
  }
  if (cur.length) flush();
  const adult = { n: c._adultSeen.n, groups: [...c._adultSeen.groups] };
  return { parts, dropped: c._dropped, adult, sum: h.update(JSON.stringify(adult)).digest('hex') };
}

/** Keeps what a provider's details just added to a title (had: as it was), for the next build: Catalog._carry. */
function learnt(it, had) {
  for (const k of ['plot', 'cast', 'dir', 'gn', 'bd', 'tr', 'tmdb', 'd', 'c', 'y']) if (it[k] && it[k] !== had[k]) (it._vd || (it._vd = {}))[k] = it[k];
}

/** The picture a channel's name says it has, as the provider writes it ('' = it doesn't). */
const pictureMark = (n) => { const m = /(?:^|[^A-Za-z0-9])(4K|8K|UHD|FHD|HD|SD|2160p|1080p|720p|576p)(?![A-Za-z0-9])/i.exec(String(n || '')); return m ? ({ UHD: '4K', '2160P': '4K', '1080P': 'FHD', '720P': 'HD', '576P': 'SD' })[m[1].toUpperCase()] || m[1].toUpperCase() : ''; };

class Catalog {
  constructor({ lists, epg, getSettings }) {
    this.lists = lists;
    this.epg = epg;
    this.getSettings = getSettings;
    this.items = [];
    this.byKey = new Map();
    this.shows = new Map(); // showKey -> [episode keys] (from playlists)
    this.extra = new Map(); // lazily loaded episodes (Xtream)
    this.version = '0';
    this.cache = new Map();
    this.titleIndex = new Map(); // normalised title -> [keys] (for recommendations)
    this.history = new Map(); // ETag of a payload → { sig, hashes: Map(key → fingerprint) } (for sending only changes)
  }

  /** Build the catalogue in one go (start-up, tests). */
  build() {
    if (this.lists.buildStarts) this.lists.buildStarts();
    const g = this._steps();
    while (!g.next().done);
    if (this.lists.buildEnds) this.lists.buildEnds(true);
  }

  /** Build in short slices so the server keeps answering (and streams keep flowing) while a big catalogue is rebuilt. */
  buildAsync(slice = 25) {
    return new Promise((resolve, reject) => {
      if (this.lists.buildStarts) this.lists.buildStarts();
      this._async = true; // (lists are read on another thread: a yielded promise is waited for)
      const g = this._steps();
      let waited = 0; // (20 s of a build at the most)
      const done = (e) => { this._async = false; if (this.lists.buildEnds) this.lists.buildEnds(!e); if (e) reject(e); else resolve(); };
      const run = () => {
        // (3.0.10: a device waiting for the catalogue there is goes first: taking turns with the build, it waited twice as long.)
        if (this.pending && this.pending.size && waited < 20e3) { waited += 20; setTimeout(run, 20); return; }
        const end = Date.now() + slice;
        try {
          while (Date.now() < end) {
            const r = g.next();
            if (r.done) return done();
            if (r.value && typeof r.value.then === 'function') { r.value.then(() => setImmediate(run), done); return; }
          }
        } catch (e) { return done(e); }
        setImmediate(run);
      };
      run();
    });
  }

  *_steps() {
    const t0 = Date.now();
    let n = 0;
    this._building = true;
    this._epgDirty = false;
    const S = this.getSettings();
    const hiddenGroups = new Set((S.hiddenGroups || []).map((g) => g.toLowerCase()));
    const hiddenKeys = new Set(S.hiddenKeys || []);
    const merged = new Map();
    const order = [];
    const groupCache = new Map();
    // Languages nobody in the household watches are left out altogether (not just hidden from each profile): a
    // provider with millions of titles in a dozen languages then costs only what the household can see.
    this._keep = this.keepLangs ? this.keepLangs() : null;
    this._dropped = 0;
    this._noAdult = !!S.noAdult; // (Admin → Content: no adult content for anyone)
    this._adultSeen = { n: 0, groups: new Map() };
    const providerIds = new Set(this.lists.all().filter((l) => PROVIDER_TYPES.has(l.type)).map((l) => l.id));
    const opts = this._async ? this.itemOpts() : null;
    const shared = new Map(), same1 = (k, v) => { const x = shared.get(k); if (x !== undefined && typeof x === typeof v) return x; shared.set(k, v); return v; };
    const burst = !!(this._builtAt && Date.now() - this._builtAt < 3 * 60e3);
    for (const l of this.lists.all().concat(this.lists.extras || [])) {
      if (!l.enabled) continue;
      // (Only the providers' lists: the household's own folders and media servers are always kept.)
      this._keepFor = PROVIDER_TYPES.has(l.type) ? this._keep : null;
      const take = (it) => {
        if (!it) return;
        let prev = merged.get(it.k);
        if (movieId(it)) {
          const split = distinguishMovie(it, prev, this.byKey);
          if (split === it) prev = merged.get(it.k);
          else if (split) { merged.set(split.k, split); prev = null; }
        }
        // (A series' key has no year in it: a remake of the same name — "One Piece" 1999 and 2023 — is another series when
        // the providers' TMDB numbers and years both say so, with its year in its key. They were one, their episodes mixed.)
        if (prev && it.t === 'show' && otherShow(prev, it)) {
          const dated = (x) => {
            x._yk = x.y; // (in its episodes' keys too: see episodes)
            x._kp = x._kp.replace(':\u0000', `:${x.y}:\u0000`);
            x.k = keyOf(x._kp.replace('\u0000', x.lg[0] || ''));
            return merged.get(x.k);
          };
          // (3.0.10: the key without a year stays with the series that had it in the last build. It was the first one's, so
          // a list in another order gave the one series what had been watched, listed and locked of the other.)
          const had = this.byKey.get(it.k);
          if (had && had.t === 'show' && prev.y && it.y && yearsApart(had, prev) && !yearsApart(had, it) && prev._kp) {
            const k = it.k, same = dated(prev);
            merged.set(k, it); order.push(it);
            if (same) { this._merge(same, prev); order.splice(order.indexOf(prev), 1); } else merged.set(prev.k, prev);
            return;
          }
          prev = dated(it);
        }
        if (!prev) { merged.set(it.k, it); order.push(it); return; }
        this._merge(prev, it);
      };
      // Its items as they were made last time, or made now beside the server (lists.packSteps).
      const pack = opts && this.lists.packSteps ? yield* this.lists.packSteps(l, opts) : null;
      if (pack) {
        this._dropped += pack.dropped;
        if (pack.adult) { const A = this._adultSeen; A.n += pack.adult.n; for (const [g, k] of pack.adult.groups) if (A.groups.has(g) || A.groups.size < 500) A.groups.set(g, (A.groups.get(g) || 0) + k); }
        for (const part of pack.parts) {
          yield;
          for (const it of JSON.parse(utf8.decode(zlib.inflateRawSync(part)))) {
            if ((++n & 511) === 0) yield;
            // (One copy of what thousands of them share: their language, category, list.)
            it.lg = same1(it.lg.join(), it.lg); it.g = same1(it.g, it.g); it.src = l.id;
            if (it.rg) it.rg = same1(it.rg, it.rg);
            take(it);
          }
        }
        continue;
      }
      if (this.lists.itemSteps) yield* this.lists.itemSteps(l, { worker: !!this._async });
      const parsed = this.lists.parsed.get(l.id);
      if (!parsed || !parsed.items) continue;
      yield;
      // (Every 512: each entry takes some 20 µs to tidy up, so 2,048 between yields held requests up for 50 ms or more.)
      for (const raw of parsed.items) { if ((++n & 511) === 0) yield; take(this._item(l, raw, groupCache)); }
      // Its raw entries let go now, not when the catalogue is done: only the list being read is in memory, not every
      // list at once. (Kept for a build that follows another within a few minutes — an admin trying out settings — so
      // the next one doesn't read them all again: those go a few minutes after, as before.)
      if (!burst && this.lists.releaseItemsOf) this.lists.releaseItemsOf(l);
    }
    yield;
    yield* this._inferLangSteps(order);
    yield;
    // A title whose language was only worked out from its category is the same title as one already known in that
    // language ("TOP 500" copy of a film that's also in "Action"): merge them; otherwise it gets its proper key.
    // Same title + year (or channel name + country) with a known language: index them.
    const known = new Map();
    const listLang = new Map(); // list → language → count (to find each list's main language)
    let nk = 0;
    for (const it of order) {
      if ((++nk & 8191) === 0) yield;
      if (!it._kp || !it.lg || !it.lg.length || it._noLang) continue;
      const ll = listLang.get(it.src) || new Map();
      ll.set(it.lg[0], (ll.get(it.lg[0]) || 0) + 1);
      listLang.set(it.src, ll);
      const list = known.get(it._kp) || [];
      list.push(it);
      known.set(it._kp, list);
    }
    yield;
    // (3.0.10: its language is worked out from its category, by what most of it is in: one title more or less in there,
    // and it has none now, or one again. Its key changed with it, and what was watched and listed by the other was lost.)
    const homeLangs = this._keep && this.byKey.size ? [...this._keep.langs] : [];
    const hadKey = (it, k) => { const was = this.byKey.get(k); if (was && was.t === it.t && it._lk) it._lk.push(['\u0001' + k, 'k', 1]); };
    for (let i = 0; i < order.length; i++) {
      if ((i & 8191) === 0) yield;
      const it = order[i];
      if (!it._kp) continue;
      const kp = it._kp;
      it._kp = undefined;
      const wasUnknown = it._noLang;
      it._noLang = undefined;
      if (!wasUnknown || merged.get(it.k) !== it) continue;
      // Still no language: if exactly one language has this same title, it's that one ("TOP 500" copy of a film).
      if (!it.lg || !it.lg.length) {
        const cands = (known.get(kp) || []).filter((c) => c !== it && !otherMovie(c, it));
        const langs = new Set(cands.map((c) => c.lg[0]));
        let into = langs.size === 1 ? cands[0] : null;
        if (!into && langs.size > 1) {
          // Several languages have it: the list's main language is the best guess for an unlabelled copy.
          const ll = listLang.get(it.src);
          const main = ll ? [...ll.entries()].sort((a, b) => b[1] - a[1])[0][0] : '';
          into = cands.find((c) => c.lg[0] === main) || null;
        }
        if (into) { merged.delete(it.k); this._merge(into, it); order[i] = null; }
        else for (const l of homeLangs) hadKey(it, keyOf(kp.replace('\u0000', l)));
        continue;
      }
      let nk = keyOf(kp.replace('\u0000', it.lg[0]));
      if (otherMovie(merged.get(nk), it)) nk = keyOf(movieKey(kp, it.tmdb).replace('\u0000', it.lg[0]));
      const other = merged.get(nk);
      merged.delete(it.k);
      if (other && other !== it) { this._merge(other, it); order[i] = null; continue; }
      hadKey(it, it.k);
      it.k = nk;
      merged.set(nk, it);
    }
    { let w = 0; for (let i = 0; i < order.length; i++) if (order[i]) order[w++] = order[i]; order.length = w; }
    yield;
    yield* this._sameTitleSteps(order, merged);
    yield;
    yield* this._sameChannelSteps(order, merged);
    yield;
    // (Before the next step too: it goes by what TMDB said of a title's key.)
    const moved = new Map(); // a series' own key → the one it keeps
    const fresh = yield* this._keepKeySteps(order, merged, moved); // (those whose key is a new one)
    yield* this._sameTmdbSteps(order, merged);
    yield;
    yield* this._keepKeySteps(fresh, merged, moved);
    yield;
    // Shows from playlist episodes.
    const shows = new Map();
    let ns = 0;
    for (const it of order) {
      if ((++ns & 16383) === 0) yield;
      if (it.t !== 'episode') continue;
      while (moved.has(it.sk)) it.sk = moved.get(it.sk);
      let show = merged.get(it.sk);
      if (!show) {
        show = { k: it.sk, t: 'show', n: it.show, g: it.g, lg: it.lg, logo: it.logo, src: it.src, ad: it.ad, adult: it.adult, kids: it.kids, eps: [], _fromEps: true, _lgw: it._lgw };
        merged.set(show.k, show);
        order.push(show);
      }
      if (!show.eps) show.eps = [];
      show.eps.push(it.k);
      if (!show.logo && it.logo) show.logo = it.logo;
      if (it.ad > (show.ad || 0)) show.ad = it.ad;
      // (An adult episode makes its series adult: episodes are sent, and played, by their series' limits.)
      if (it.adult) show.adult = true;
    }
    // A series made from a playlist's episodes that another list has as a series of the same name (in a language
    // the household watches the same way): one series, with the playlist's episodes and the other's together. Two
    // such series of the same name (the English and the multi-language copy of a playlist's episodes): one too.
    {
      const { langOf } = this._homeLangs();
      const keyOfShow = (it) => langOf(it) + '|' + norm(it.n);
      const series = new Map(), byId = new Map();
      const idOf = (it) => { const m = this.tmdbOf ? this.tmdbOf(it.k, it) : null; return m && m.id ? String(m.id) : ''; };
      const fromEps = [];
      let n = 0;
      for (const it of order) {
        if (it.t !== 'show' || merged.get(it.k) !== it) continue;
        if ((++n & 2047) === 0) yield; // (each name against TMDB's: a sixth of a second for twenty thousand)
        if (it._fromEps) { fromEps.push(it); it._fromEps = undefined; continue; }
        const k = keyOfShow(it);
        (series.get(k) || series.set(k, []).get(k)).push(it);
        const id = idOf(it);
        if (id) { const ik = langOf(it) + '|' + id; (byId.get(ik) || byId.set(ik, []).get(ik)).push(it); }
      }
      yield;
      const gone = new Set();
      // (The same episode twice — the English and the multi-language copy: one episode, the other its backup.)
      const take = (x, s) => {
        if (!x.eps) x.eps = [];
        const have = new Map();
        for (const ek of x.eps) { const e = merged.get(ek); if (e) have.set(e.s + ':' + e.e, e); }
        for (const ek of s.eps) {
          const e = merged.get(ek);
          if (!e) continue;
          const same = have.get(e.s + ':' + e.e);
          if (same) { this._merge(same, e); merged.delete(ek); gone.add(e); continue; }
          e.sk = x.k;
          x.eps.push(ek);
          have.set(e.s + ':' + e.e, e);
        }
        (x._lk || (x._lk = [])).push(['\u0001' + s.k, 'k', 1]); // (1: merged — see mergedKeys)
        if (!x.logo && s.logo) x.logo = s.logo;
        if (s.ad > (x.ad || 0)) x.ad = s.ad;
        if (s.adult) x.adult = true;
        merged.delete(s.k);
        gone.add(s);
      };
      const rest = new Map();
      for (const s of fromEps) {
        if (!s.eps.length) continue;
        // (The same TMDB entry, else the same name.)
        const sid = idOf(s);
        const ci = sid ? byId.get(langOf(s) + '|' + sid) || [] : [];
        const c = ci.length === 1 ? ci : series.get(keyOfShow(s)) || [];
        if (c.length === 1) take(c[0], s);
        else if (!c.length) { const k = keyOfShow(s); (rest.get(k) || rest.set(k, []).get(k)).push(s); }
        // (several series with that name: left as they are)
      }
      const rank = (it) => { const lg = it.lg || [], l = langOf(it); return lg.length === 1 && lg[0] === l ? 0 : lg.includes(l) ? 1 : lg.length ? 2 : 3; };
      for (const g of rest.values()) {
        if (g.length < 2) continue;
        g.sort((a, b) => rank(a) - rank(b));
        for (const s of g.slice(1)) take(g[0], s);
      }
      if (gone.size) { let w = 0; for (let i = 0; i < order.length; i++) if (!gone.has(order[i])) order[w++] = order[i]; order.length = w; }
      for (const it of order) { if (it._cc) it._cc = undefined; if (it._ny) it._ny = undefined; }
    }
    yield;
    for (const show of merged.values()) {
      if ((++ns & 4095) === 0) yield;
      if (show.t !== 'show' || !show.eps) continue;
      show.eps.sort((a, b) => { const x = merged.get(a), y = merged.get(b); return x.s - y.s || x.e - y.e; });
      shows.set(show.k, show.eps);
    }
    yield;
    // Channel numbers: the list's own where given (the first channel to have it), otherwise the one it had in the last
    // build, otherwise counted on from the highest. (Every provider counts from 1, so most channels of the second list
    // and on are numbered here: counted afresh each time, one channel more or less in the first list gave thousands of
    // others a new number — sent to every device after each refresh, and in the guides and recorders fed from here.
    // Lists added, switched off or put in another order: counted afresh, so the channels follow the lists' order.)
    const byList = this.lists.all().filter((l) => l.enabled).map((l) => l.id).join(), keepNums = this._numbered === undefined || this._numbered === byList;
    let maxNum = 0;
    const used = new Set(), numless = [], unnumbered = [];
    for (const it of order) {
      if (it.t !== 'live' && it.t !== 'radio') continue;
      if (it.num && !used.has(it.num)) { used.add(it.num); maxNum = Math.max(maxNum, it.num); } else numless.push(it);
    }
    yield;
    for (const it of numless) {
      const was = keepNums && this.byKey.get(it.k), n = was ? (was._o ? was._o.num : was.num) || 0 : 0; // (_o: before the admin's own number for it)
      if (n && !used.has(n)) { it.num = n; used.add(n); maxNum = Math.max(maxNum, n); } else unnumbered.push(it);
    }
    for (const it of unnumbered) it.num = ++maxNum;

    let items = order.filter((it) => !hiddenKeys.has(it.k) && !hiddenGroups.has(String(it.g).toLowerCase()) && !(it.rg && hiddenGroups.has(String(it.rg).toLowerCase())));
    // Copies of a film that play something else (the admin hid them: lib/badcopies.js): left out — another copy takes
    // the first one's place, and a film with none left goes.
    const bad = this.isBadCopy;
    if (bad) {
      const left = [], all = items;
      const playable = (it) => {
        if (it.t !== 'movie') return true;
        const alts = it.alts || [];
        const good = alts.filter((a) => !bad(a.l, it.t, a.u));
        if (!bad(it.src, it.t, it.u)) { if (good.length !== alts.length) it.alts = good.length ? good : undefined; return true; }
        if (!good.length) return false;
        const n = good.shift();
        it.u = n.u; it.src = n.l;
        if (n.h) it.h = n.h; else delete it.h;
        delete it.xt; // (the provider's own details were the hidden copy's)
        // (So were the media-folder file, the DRM key, the DASH flag, the language and whether it's a cinema recording:
        // left, the hidden file would still be what plays — inputOf goes by loc first — or the new copy with its key.)
        delete it.loc; delete it.dr; delete it.dash;
        if (n.lg) it.mlg = n.lg; else delete it.mlg;
        if (n.cam) it.cam = 1; else delete it.cam;
        if (n.d3) it.d3 = 1; else delete it.d3;
        it.alts = good.length ? good : undefined;
        return true;
      };
      for (let i = 0; i < all.length; i++) { if ((i & 4095) === 0) yield; if (playable(all[i])) left.push(all[i]); }
      items = left;
    }
    yield;
    // Now that every title's language is known as well as it can be: leave out the rest nobody here could see (an
    // episode goes with its series).
    const keep = this._keep;
    if (keep) {
      const ok = (it) => !providerIds.has(it.src) || L.matches(it.lg || [], keep.langs, { unknown: keep.unknown });
      const before = items.length;
      const w = [];
      for (let i = 0; i < items.length; i++) {
        if ((i & 16383) === 0) yield;
        const it = items[i];
        const show = it.t === 'episode' && it.sk ? merged.get(it.sk) : null;
        if (ok(show && show.lg && show.lg.length ? show : it)) w.push(it);
      }
      items = w;
      this._dropped += before - items.length;
      const kept = new Set();
      for (const it of items) if (it.t === 'show') kept.add(it.k);
      for (const k of [...shows.keys()]) if (!kept.has(k)) shows.delete(k);
    }
    // Titles renamed by the tidy-up (or merged with another copy): old key → new key, so saved things move over.
    // (mergedKeys: those of copies merged into another title — they're in the lists again next time, so what's kept
    // by their own key stays too: TMDB's match, by which they're merged again. See tmdb.migrateKeys.)
    const renamed = new Map(), mergedKeys = new Set(), reread = new Set(); // (reread: keys of names read wrongly before)
    let nr = 0;
    for (const it of order) {
      if ((++nr & 2047) === 0) yield;
      if (it._sp) it._sp = undefined;
      if (!it._lk) continue;
      if (it.t !== 'episode') { let ks = null; for (const lk of it._lk) if (Array.isArray(lk) && lk[2] && lk[0] !== '\u0001' + it.k) (ks || (ks = new Set())).add(lk[0].slice(1)); if (ks) it._ks = [...ks]; } // (see _keepKeySteps)
      for (const lk of it._lk) {
        const [tpl, field, wasMerged, better] = Array.isArray(lk) ? lk : [lk, 'k'];
        const old = tpl[0] === '\u0001' ? tpl.slice(1) : tpl.includes('\u0000') ? keyOf(tpl.replace('\u0000', (it.lg && it.lg[0]) || '')) : keyOf(tpl);
        const to = it[field];
        if (to && old !== to && !merged.has(old)) { if (better && renamed.has(old)) continue; if (field === 'k' && !wasMerged && (better || this.byKey.has(old)) && !this._readAsBefore(it, old)) reread.add(old); renamed.set(old, to); if (wasMerged) mergedKeys.add(old); }
      }
      it._lk = undefined;
    }
    yield;
    yield* this._sameCopySteps(order, merged, renamed);
    yield;
    // The admin's channel edits (names, logos, numbers, categories, hidden…), kept apart so they survive refreshes.
    if (this.overrides) items = this.overrides.apply(items, renamed);
    const byKey = new Map();
    for (let i = 0; i < items.length; i++) { if ((i & 32767) === 0) yield; byKey.set(items[i].k, items[i]); }
    // (By which key the last build had a renamed title: its details are still there, they move once this one is in place.
    // Without it every title an update reads better was without poster and plot until the build after. 3.0.10)
    this.keyWas = new Map();
    for (const [old, to] of renamed) { const was = this.byKey.get(old); if (was && (was.t === 'movie' || was.t === 'show') && (!this.keyWas.has(to) || !mergedKeys.has(old))) this.keyWas.set(to, old); }
    // Details kept apart from the lists (TMDB's: posters, plots, its titles), on every title.
    // (Every 4,096: comparing each title's name with TMDB's takes several µs, and 16,384 at a time held requests up for 80 ms.)
    // (A title whose copies are dated a year apart: the year it had, not whichever copy's came first this time — or TMDB's.)
    if (this.items.length) for (const it of items) if (it._ys) { const was = this.byKey.get(it.k); if (was && was.y !== it.y && it._ys.includes(was.y)) it.y = was.y; }
    if (this.decorate) for (let i = 0; i < items.length; i++) { if ((i & 4095) === 0) yield; this.decorate(items[i]); }
    // …and what was learnt since the last build that the lists don't say (see _carry).
    if (this.items.length) for (let i = 0; i < items.length; i++) { if ((i & 16383) === 0) yield; const was = this.byKey.get(items[i].k); if (was) Catalog._carry(items[i], was); }
    // (In slices: a title key for every film and series took over half a second in one go on a big catalogue.)
    const titleIndex = yield* Catalog._titleIndexSteps(items);
    yield;
    if (this.beforeLinks) { this.beforeLinks(items); yield; } // (event channels' listings, from their names: lib/routes-p8.js)
    const epgSig = yield* this._mapEpgSteps(items);
    yield;
    // Smarter categories (lib/smartcats.js), once the guide links and TMDB's details are on.
    if (this.tagger) yield* this._tagSteps(items, this.tagger());
    const vh = crypto.createHash('sha1').update(String(items.length) + '|');
    for (let i = 0; i < items.length; i++) { if ((i & 32767) === 0) yield; const it = items[i]; vh.update(it.k + (it.u || '') + (it.epg ? 'E' : '') + ','); }
    // Exactly what devices have already (the same lists built again — after an update, say): the version stays, so
    // they don't download it all again. (What devices get of each title, compared with the catalogue in use.)
    let same = false;
    if (this.items.length && this.version !== '0') {
      const was = this.version;
      same = (yield* this._sameSteps(items)) && this.version === was;
    }
    // Everything is ready: switch over in one go (nothing in between sees half a catalogue).
    // (Episodes read on demand stay — except those whose series is no longer in the catalogue: its list was removed
    // or switched off, and they'd otherwise stay playable, and in memory, for as long as the server runs.)
    for (const [k, e] of this.extra) { if (e.sk && !byKey.has(e.sk)) { this.extra.delete(k); continue; } if (!byKey.has(k)) byKey.set(k, e); }
    this.renamed = renamed;
    this.reread = reread;
    this.mergedKeys = mergedKeys;
    this.items = items;
    this.byKey = byKey;
    this.shows = shows;
    this._epgSig = epgSig;
    this.titleIndex = titleIndex;
    // The guide changed while this was being built: link the channels again, now on the new catalogue.
    this._building = false;
    if (this._epgDirty) { this._epgDirty = false; const sig = this._mapEpg(); if (sig !== this._epgSig) same = false; this._epgSig = sig; }
    if (this.epg && this.epg.useOnly && this._epgUsed && items.length) this.epg.useOnly(this._epgUsed).catch(() => {});
    // (Otherwise a new name every build: details added afterwards — TMDB, guide links — can differ even when the lists don't.)
    if (!same) { this.version = vh.digest('hex').slice(0, 12) + '.' + Date.now().toString(36); }
    this.sameAsBefore = same;
    this._numbered = byList;
    this._keyOfCopy = null;
    this.deltas = null;
    this._folds = null; // (it holds on to the items it's of)
    this.cache.clear();
    // The providers' raw entries aren't needed until the next rebuild: free them (they're read again from disk).
    // (A few minutes later, so a burst of changes — an admin trying out settings — doesn't read them all again each time.)
    if (this.lists.releaseItemsSoon) this.lists.releaseItemsSoon(); else if (this.lists.releaseItems) this.lists.releaseItems();
    this._builtAt = Date.now();
    log(`Catalogue: ${items.length} items (${items.reduce((n, it) => n + (it.t === 'show' ? 1 : 0), 0)} shows) in ${Date.now() - t0} ms${this._dropped ? ` — ${this._dropped.toLocaleString('en-US')} in languages nobody here uses left out` : ''}${same ? ' (the same as before: devices keep their copy)' : ''}`);
    return this.version;
  }

  /**
   * What an item is made from besides its list's entry (_item), for the threads that make them (packItems): the
   * household's languages, the settings, copies that are another film (splitList). null: this catalogue has more to go by.
   */
  itemOpts() {
    if (this.copySplit && !this.splitList) return null;
    const S = this.getSettings(), k = this.keepLangs ? this.keepLangs() : null;
    return {
      year: new Date().getFullYear(), keep: k ? { langs: [...k.langs].sort(), unknown: !!k.unknown } : null,
      S: { tidyGroups: S.tidyGroups !== false, groupRules: (S.groupRules || []).map((r) => ({ ...r })), noAdult: !!S.noAdult }, splits: this.splitList ? this.splitList() : null,
    };
  }

  /** Each item's smarter categories (it.sc), a slice at a time. Returns how many changed. */
  *_tagSteps(items, t) {
    let changed = 0;
    for (let i = 0; i < items.length; i++) {
      // (3.0.9: every 128, not 4,096: those, with their keywords and plots gone through, took up to half a second.)
      if ((i & 127) === 0) yield;
      const it = items[i];
      const sc = t && t.on ? t.tag(it) : null;
      const now = sc && sc.length ? sc : undefined;
      if (String(now || '') !== String(it.sc || '')) { changed++; if (now) it.sc = now; else delete it.sc; }
    }
    return changed;
  }
  /** The categories again, on the catalogue in use (the admin changed them; TMDB details came in): resolves to the number changed. */
  retag() {
    if (!this.tagger) return Promise.resolve(0);
    const t = this.tagger();
    return new Promise((resolve, reject) => {
      const items = this.items;
      const g = this._tagSteps(items, t);
      const run = () => {
        const end = Date.now() + 20;
        try { for (;;) { const r = g.next(); if (r.done) return resolve(r.value); if (Date.now() > end) break; } } catch (e) { return reject(e); }
        setImmediate(run);
      };
      run();
    });
  }

  /**
   * Do devices get exactly the same of these items as of the catalogue in use? (To the first difference: most builds
   * have one early on.) Channels that only went to another category by what their guide has on over the next hours
   * don't count, and stay where they were: those are looked at again every few hours (retag), and each build used to
   * send the whole catalogue out again for them.
   */
  *_sameSteps(items) {
    const old = this.items, back = [];
    if (old.length !== items.length) return false;
    for (let i = 0; i < items.length; i++) {
      if ((i & 1023) === 0) yield;
      const a = Catalog.compact(items[i]), b = Catalog.compact(old[i]);
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      if (a.k !== b.k || !a.E || (a.t !== 'live' && a.t !== 'radio')) return false;
      a.sc = b.sc = undefined;
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
      back.push([items[i], old[i].sc]);
    }
    for (const [it, sc] of back) if (sc) it.sc = sc; else delete it.sc;
    return true;
  }
  /**
   * What the last build's item had that comes from neither the lists nor TMDB, on the new one: the provider's own
   * details, asked for when a film's or series' page was opened (_vd: details, episodes), and an event channel's link to
   * the listings of an event that's over (see _mapEpgSteps). Without them one film opened, or one event over, made the
   * next build of the very same lists a new version, for every device to load again — and the page asked again.
   */
  static _carry(it, was) {
    if (was._vd && it.xt && was.xt && it.xt.l === was.xt.l && it.xt.id === was.xt.id) {
      for (const k in was._vd) if (!it[k]) it[k] = was._vd[k];
      it._vd = was._vd;
      if (was._vodLoaded) it._vodLoaded = true;
    }
    if (it.rn && it.rn === was.rn && was.epg === 'ev:' + it.k) it.epg = was.epg;
  }

  /** Normalised title → keys of the films and series with it (for recommendations). */
  static titleIndexOf(items) {
    const g = Catalog._titleIndexSteps(items);
    let r;
    while (!(r = g.next()).done);
    return r.value;
  }
  static *_titleIndexSteps(items) {
    const titleIndex = new Map();
    for (let i = 0; i < items.length; i++) {
      if ((i & 8191) === 0) yield;
      const it = items[i];
      if (it.t !== 'movie' && it.t !== 'show') continue;
      const nk = norm(stripYear(it.n));
      if (!nk) continue;
      const l = titleIndex.get(nk);
      if (l) l.push(it.k); else titleIndex.set(nk, [it.k]);
    }
    return titleIndex;
  }

  /**
   * What devices were sent of this version (per set of profile limits): kept with a saved catalogue, so after a
   * restart a device can still be sent just what changed since (see delta) instead of all of it again.
   */
  snapshotHistory() {
    const out = [];
    for (const [etag, h] of this.history) {
      if (etag !== '"' + crypto.createHash('sha1').update(this.version + h.sig).digest('hex').slice(0, 16) + '"') continue;
      out.push({ etag, sig: h.sig, k: [...h.hashes.keys()], h: [...h.hashes.values()] });
    }
    return out;
  }

  /** What a saved catalogue (lib/catsnap.js) keeps besides its items. */
  snapshotHead() {
    return { version: this.version, epgSig: this._epgSig || '', keep: this._keep ? { langs: [...this._keep.langs], unknown: !!this._keep.unknown } : null, dropped: this._dropped || 0, adult: this.adultInfo() };
  }

  /** The adult (18+) entries the lists hold, for Admin → Content: { off (left out for everyone), n, groups: [[name, count]] }. */
  adultInfo() {
    const A = this._adultSeen || { n: 0, groups: new Map() };
    return { off: !!this._noAdult, n: A.n, groups: [...A.groups].sort((a, b) => b[1] - a[1]).slice(0, 40) };
  }

  /**
   * A saved catalogue put in place, as a build would (start-up: seconds instead of reading every list again). Its
   * version stays the same, so devices that have this catalogue already don't download it again.
   */
  restore(items, head, history = []) {
    const byKey = new Map(), shows = new Map(), used = new Set();
    for (const it of items) {
      byKey.set(it.k, it);
      if (it.epg && !String(it.epg).startsWith('ev:')) used.add(it.epg);
      // (Genres as this version tidies them: a snapshot saved by an older one kept "Comedy." and the like.)
      if (it.gn && it.gn.length) it.gn = genresOf(it.gn);
      if (it.t === 'show' && it.eps) shows.set(it.k, it.eps);
    }
    // (Episodes read on demand stay — except those whose series is no longer in the catalogue: its list was removed
    // or switched off, and they'd otherwise stay playable, and in memory, for as long as the server runs.)
    for (const [k, e] of this.extra) { if (e.sk && !byKey.has(e.sk)) { this.extra.delete(k); continue; } if (!byKey.has(k)) byKey.set(k, e); }
    this.items = items;
    this.byKey = byKey;
    this.shows = shows;
    // (Made in slices — a quarter of a second in one go, while the first pages are asked for — or when first needed.)
    this.titleIndex = null;
    Catalog.runSliced(Catalog._titleIndexSteps(items)).then((x) => { if (this.items === items && !this.titleIndex) this.titleIndex = x; }, () => {});
    this.renamed = new Map(); this.reread = new Set();
    this.mergedKeys = new Set(); this._keyOfCopy = null;
    this._keep = head.keep ? { langs: new Set(head.keep.langs || []), unknown: !!head.keep.unknown } : null;
    this._dropped = head.dropped || 0;
    { const a = head.adult || {}; this._noAdult = !!a.off; this._adultSeen = { n: a.n || 0, groups: new Map(Array.isArray(a.groups) ? a.groups : []) }; }
    this._epgSig = head.epgSig || '';
    this._epgUsed = used;
    this.version = String(head.version || this.version);
    this.deltas = null;
    this._folds = null;
    this.cache.clear();
    for (const x of history) {
      if (!x || !x.etag || !Array.isArray(x.k) || !Array.isArray(x.h) || x.k.length !== x.h.length) continue;
      const hashes = new Map();
      for (let i = 0; i < x.k.length; i++) hashes.set(x.k[i], x.h[i]);
      this.history.set(x.etag, { sig: x.sig, hashes, at: Date.now() });
    }
  }

  /** A category's display name: tidied, then the admin's rules (rename / merge / hide). null = hidden. */
  _group(g, type) {
    const S = this.getSettings();
    const rules = S.groupRules || [];
    const ck = g + '\u0002' + type;
    const cache = this._gcache || (this._gcache = new Map());
    // (By whether names are tidied too: switched off or on, every category seen before kept its old name until a restart.)
    const gsig = (S.tidyGroups === false ? '-' : '+') + JSON.stringify(rules);
    if (this._gsig !== gsig) { cache.clear(); this._gsig = gsig; this._grules = rules.map((r) => ({ ...r, re: T.patternRe(r.match) })); }
    if (cache.has(ck)) return cache.get(ck);
    let out = S.tidyGroups === false ? g : T.tidyGroup(g);
    for (const r of this._grules) {
      if (r.types && r.types.length && !r.types.includes(type === 'episode' ? 'show' : type)) continue;
      if (!r.re.test(g) && !r.re.test(out)) continue;
      out = r.hide ? null : String(r.to || '').trim() || out;
      break;
    }
    cache.set(ck, out);
    return out;
  }

  /** An entry's item as it was made in 3.0.8 or 3.0.9 (v: 8, 9): the versions since read some names better (see the end of _item). */
  _asBefore(l, raw, groupCache, v) {
    const was = { _keepFor: this._keepFor, _noAdult: this._noAdult, _dropped: this._dropped, _adultSeen: this._adultSeen, copySplit: this.copySplit };
    Object.assign(this, { _keepFor: null, _noAdult: false, _adultSeen: null, copySplit: null });
    L.asBefore.on = T.asBefore.on = v;
    try { return this._item(l, raw, groupCache['before' + v] || (groupCache['before' + v] = new Map())); } finally { L.asBefore.on = T.asBefore.on = false; Object.assign(this, was); }
  }

  _item(l, raw, groupCache) {
    L.asBefore.hit = T.asBefore.hit = L.asBefore.old = T.asBefore.old = false;
    const R = readEntry(l, raw);
    if (!R) return null;
    // A language no profile here uses: left out now (unknown ones wait until their language has been worked out).
    if (this._keepFor && otherLang(R, this._keepFor)) { this._dropped++; return null; }
    const { type, ep, ev, evp, dname, det, langs } = R;
    let showName = R.showName;
    const gKey = (raw.group || '') + '\u0001' + (raw.category || '');
    // Adult (18+) content: counted by category for Admin → Content, and left out for everyone when the admin says so.
    const adult = isAdult(raw, type);
    if (adult) {
      const A = this._adultSeen || (this._adultSeen = { n: 0, groups: new Map() });
      A.n++;
      const ag = String(raw.group || raw.category || '').slice(0, 80) || '(no category)';
      if (A.groups.has(ag) || A.groups.size < (A.max || 500)) A.groups.set(ag, (A.groups.get(ag) || 0) + 1);
      if (this._noAdult) return null;
    }
    // The legacy name (before titles were tidied): its key is kept as an alias, so history, lists and favourites
    // made before the tidy-up move over to the new key.
    const legacyBase = (() => { const d0 = ev ? L.detect({ name: raw.name, group: raw.group || '', category: raw.category || '', type }) : det; return d0.clean || raw.name; })();
    let group = det.cleanGroup;
    if (group === undefined || group === null || group === '') {
      if (!groupCache.has(gKey)) groupCache.set(gKey, cleanTitle(raw.group || raw.category || ''));
      group = groupCache.get(gKey);
    }
    let base = det.clean || dname;
    let legacy = legacyBase;
    let svc = '', cam = false;
    if (type !== 'live' && type !== 'radio') {
      const sm = SERVICE.exec(base);
      if (sm) { svc = SERVICE_NAMES[sm[1].toLowerCase()] || ''; base = base.slice(sm[0].length); }
      const lm = SERVICE.exec(legacy);
      if (lm) legacy = legacy.slice(lm[0].length);
      if (CAMRIP.test(base)) { cam = true; base = base.replace(CAMRIP, ' '); legacy = legacy.replace(CAMRIP, ' '); }
      if (showName) { const ss = SERVICE.exec(showName); if (ss) showName = showName.slice(ss[0].length); showName = showName.replace(CAMRIP, ' '); }
    }
    // (The legacy way only differs on a name with the little marks it left: otherwise the same name is cleaned once.)
    const cleanBase = cleanTitle(base);
    const legacyName = (legacy === base && !LITTLE_MARKS.test(base) ? cleanBase : cleanTitle(legacy, true)) || raw.name;
    let name = T.stripShelf(cleanBase, type === 'live' || type === 'radio') || raw.name;
    let tidy = null;
    let was = null; // the name as the tidy-up made it before end tags were peeled off (its key is kept as an alias)
    if (type === 'movie' || type === 'show') {
      tidy = T.tidyVod(name, raw.year || 0);
      // (The country may already be gone from the name — the language detection takes "(US)" off too.)
      if (!tidy.co) { const cm2 = String(raw.name || '').match(/\S\s*[([](US|USA|UK|GB|CA|AU|NZ|IE|JP|KR|IN|MX|BR)[)\]]/); if (cm2) tidy.co = ({ USA: 'US', GB: 'UK' })[cm2[1]] || cm2[1]; }
      if (tidy.cam) cam = true;
      { const o = T.tidyVod(name, raw.year || 0, true); if (o.n !== tidy.n || o.y !== tidy.y) was = o; }
      name = tidy.n || name;
    }
    // ("Adult Animation", "Adult Swim", "Adult Cartoons": not for children, whatever words follow.)
    const kidsIn = (x) => KIDS.test(String(x || '').replace(/adult\s*(?:swim)?\s*(?:animation|animated|cartoons?|toons?|anime)?/gi, ' '));
    const kids = !adult && (kidsIn(raw.group) || kidsIn(raw.category) || kidsIn(raw.genre));
    const lang0 = langs[0] || '';
    const cm = String(raw.name || '').match(COUNTRY_TAG) || String(raw.group || '').match(COUNTRY_TAG);
    const country = cm && COUNTRIES.has(cm[1]) ? cm[1] : (raw.country || '').toUpperCase();
    const rawGroup = group;
    group = this._group(group, type);
    if (group === null) return null; // hidden by an admin rule
    const it = {
      t: type, n: name, g: group || (type === 'live' ? 'Channels' : type === 'radio' ? 'Radio' : type === 'show' || type === 'episode' ? 'Series' : 'Movies'),
      lg: langs, logo: raw.logo || '', u: raw.url || '', src: l.id, ad: raw.added || 0, adult, kids,
    };
    if (rawGroup && rawGroup !== it.g) it.rg = rawGroup;
    // A film's or series' language only guessed — from its category ("|EN| FOREIGN MOVIES"), a country, or nothing at
    // all — rather than said in its own name or by the admin: TMDB's original language may replace it (server.js).
    if ((type === 'movie' || type === 'show' || type === 'episode') && !l.lang && (!langs.length || ['group', 'category', 'country', 'tvg-id'].includes(det.source))) it._lgw = 1;
    if (ev) { if (ev.ev) it.ev = ev.ev; if (ev.evs) it.evs = ev.evs; }
    if (evp) it.rn = raw.name; // (read again for its listings as time goes by: lib/events.js)
    if (type === 'live') { const pq = pictureMark(raw.name); if (pq) it.pq = pq; } // (which copy is which, in the player's Source menu. 3.0.10)
    if (type === 'live' && /\b(?:HD|FHD|UHD|4K)\b/i.test(raw.name)) it.hd = 1; // (the tidied name loses it; Events prefer HD copies)
    if (tidy && tidy.note) it.note = tidy.note;
    if (tidy && tidy.co) it._cc = tidy.co; // ("The Office (US)": the country tells it from "The Office (UK)")
    if (!langs.length) { it._rg = raw.group || raw.category || ''; it._noLang = true; } // for the category-majority step in build()
    if (svc) it.svc = svc;
    if (cam) it.cam = 1;
    if (type === 'movie' && IN_3D.test(raw.name)) it.d3 = 1;
    if (raw.headers && Object.keys(raw.headers).length) it.h = raw.headers;
    if (type === 'live' || type === 'radio') {
      it.num = parseInt(raw.chno, 10) || 0;
      if (raw.tvgId) it.tvgId = raw.tvgId;
      if (raw.tvgName) it.tvgName = raw.tvgName;
      if (raw.catchup) it.cu = { ...raw.catchup, tz: raw.catchup.tz || l.tz || '' };
      if (raw.shift) it.sh = raw.shift;
      if (raw.artist) it.artist = raw.artist;
      // Same channel = same name (ignoring HD/FHD/… and language tags) in the same language and country.
      // (An event channel's key stays put as its event changes daily; per list, so two providers' "PPV 3" don't merge.)
      const ln = liveNorm(name, raw.tvgId);
      const id = `L:${ln}:${lang0}:${country}:${type}` + (ev && ev.own ? ':' + l.id : '');
      it.k = keyOf(id);
      it._kp = `L:${ln}:\u0000:${country}:${type}` + (ev && ev.own ? ':' + l.id : '');
      it._lk = [`L:${liveNorm(legacyName, raw.tvgId)}:\u0000:${country}:${type}`];
      if (HOUR_BEHIND.test(name)) it._lk.push(`L:${liveNorm0(name, raw.tvgId)}:\u0000:${country}:${type}`); // (its key before that)
      if (!(ev && ev.own)) it._co = country || '-'; // (for _sameChannelSteps; event channels stay per list)
      if (country) it.co = ({ USA: 'US', GB: 'UK' })[country] || country; // (smarter categories: Countries)
    } else if (type === 'episode') {
      // (The same for every episode of a series: once per name.)
      const lsk = '\u0005' + showName;
      let legacyShow = groupCache.get(lsk);
      if (legacyShow === undefined) {
        const y0 = stripYear(showName);
        // (Not when the year is the name: "EN - 1923 S01E01" was an episode of a series called "EN".)
        if (ONLY_TAG.test(y0)) groupCache.set('\u0006' + showName, true);
        legacyShow = cleanTitle(ONLY_TAG.test(y0) && L.asBefore.on !== 8 ? showName : y0) || showName || 'Unknown show'; groupCache.set(lsk, legacyShow);
      }
      // The series' name from an episode's ("EN| Case Closed S01 E01"): without the language and shelf tags, like
      // any other title. (Worked out once per series and category.)
      const ck = '\u0003' + legacyShow + '\u0001' + gKey;
      if (!groupCache.has(ck)) { const c0 = L.detect({ name: legacyShow, group: raw.group || '', category: raw.category || '', type: 'show' }).clean || legacyShow; groupCache.set(ck, T.stripShelf(cleanTitle(c0)) || legacyShow); }
      // (What's the same for every episode of the series, in this language — its tidied names, their keys' names and
      // the series' keys — worked out once too: a long series made it all again for each of hundreds of episodes.)
      const sck = ck + '\u0004' + lang0;
      let S = groupCache.get(sck);
      if (!S) {
        const shown = groupCache.get(ck);
        const show = T.tidyVod(shown).n || shown;
        const o = T.tidyVod(legacyShow, 0, true).n || legacyShow;
        const nl = norm(legacyShow), no = norm(o), ns = norm(show);
        S = { show, o, nl, no, ns, lsk: keyOf(`S:${nl}:${lang0}`), osk: o !== show ? keyOf(`S:${no}:${lang0}`) : '', sk: keyOf(`S:${ns}:${lang0}`), hit: L.asBefore.hit || T.asBefore.hit, old: L.asBefore.old || T.asBefore.old };
        groupCache.set(sck, S);
      }
      const show = S.show;
      it.show = show;
      it._lk = ['\u0001' + keyOf(`E:${S.nl}:${ep.season}:${ep.episode}:${lang0}`), ['\u0001' + S.lsk, 'sk']];
      if (S.o !== show) it._lk.push('\u0001' + keyOf(`E:${S.no}:${ep.season}:${ep.episode}:${lang0}`), ['\u0001' + S.osk, 'sk']);
      if (S.hit) L.asBefore.hit = true;
      if (S.old || groupCache.get('\u0006' + showName)) L.asBefore.hit = L.asBefore.old = true;
      it.s = ep.season; it.e = ep.episode; it.et = cleanEpTitle(ep.title, show) || (ep.title && cleanEpTitle(ep.title, legacyShow)) || '';
      it.n = `${show} S${String(it.s).padStart(2, '0')}E${String(it.e).padStart(2, '0')}${it.et ? ' ' + it.et : ''}`;
      it.sk = S.sk;
      it.k = keyOf(`E:${S.ns}:${it.s}:${it.e}:${lang0}`);
      if (raw.duration) it.d = raw.duration;
    } else if (type === 'show') {
      const y = raw.year || tidy.y || (tidy.own ? 0 : nameYear(legacyName));
      it.n = name;
      if (y) it.y = y;
      if (tidy.y) it._ny = tidy.y; // (see otherShow)
      // (A country tag keeps "The Office (US)" and "(UK)" apart; the key without it is kept as an alias.)
      const cc = tidy && tidy.co ? ':' + tidy.co : '';
      const nn = norm(it.n);
      it.k = keyOf(`S:${nn}${cc}:${lang0}`);
      it._kp = `S:${nn}${cc}:\u0000`;
      it._lk = [`S:${norm(stripYear(legacyName))}:\u0000`];
      if (cc) it._lk.push(`S:${nn}:\u0000`);
      it.xt = { l: l.id, kind: 'series', id: raw.xt.id };
      if (was) it._lk.push(`S:${norm(was.n)}:\u0000`);
    } else {
      const y = raw.year || tidy.y || (tidy.own ? 0 : nameYear(legacyName));
      const ly = raw.year || yearOf(legacyName);
      it.n = name;
      if (y) it.y = y;
      const cc = tidy && tidy.co ? ':' + tidy.co : '';
      const nn = norm(it.n);
      it.k = keyOf(`M:${nn}:${y || ''}${cc}:${lang0}`);
      it._kp = `M:${nn}:${y || ''}${cc}:\u0000`;
      it._lk = [`M:${norm(stripYear(legacyName) || legacyName)}:${ly || ''}:\u0000`];
      // (The key it had while a number in its name was taken for its year: what's saved by it moves over.)
      if (!y && ly) it._lk.push(`M:${nn}:${ly}${cc}:\u0000`);
      if (cc) it._lk.push(`M:${nn}:${y || ''}:\u0000`);
      if (was) it._lk.push(`M:${norm(was.n)}:${raw.year || was.y || yearOf(legacyName) || ''}:\u0000`);
      if (raw.duration) it.d = raw.duration;
    }
    if (raw.xt && type !== 'show') it.xt = { l: l.id, kind: raw.xt.kind, id: raw.xt.id };
    if (raw.local) it.loc = raw.local;
    if (raw.drm) it.dr = raw.drm;
    if (raw.dash) it.dash = 1;
    if (raw.rating) it.r = Math.round(raw.rating * 10) / 10;
    if (raw.plot) it.plot = raw.plot;
    if (raw.genre) it.gn = genresOf(raw.genre);
    if (raw.cast) it.cast = raw.cast;
    if (raw.director) it.dir = raw.director;
    if (raw.backdrop) it.bd = raw.backdrop;
    if (raw.trailer) it.tr = raw.trailer;
    if (raw.tmdb) it.tmdb = String(raw.tmdb);
    if (raw.cert) it.c = raw.cert;
    // A copy found to be another film of the same name (its length and TMDB say so: lib/copysplit.js): a title of its
    // own, as that film — the same name with that film's year (so it joins that film's copies, if there are any), and
    // apart from a namesake of the same year by its TMDB number. It takes nothing of the old title's history with it.
    const sp = type === 'movie' && this.copySplit ? this.copySplit(l.id, type, raw.url || '') : null;
    // (3.0.9: a name read better now — "EN - IT (2017)" was "2017)", "EN - 1923 S01E01" an episode of "EN", "(Re)Assignment"
    // "Assignment" — has another key: watched, listed and locked by the one it had, that goes along.)
    if ((L.asBefore.hit || T.asBefore.hit) && !L.asBefore.on && !(sp && sp.id)) {
      let old = L.asBefore.old || T.asBefore.old;
      for (const v of [9, 8]) {
      if (v === 8 && !old) break;
      const o = this._asBefore(l, raw, groupCache, v);
      old = old || L.asBefore.old || T.asBefore.old;
      // (3.0.10: and an episode written out in words, "Fargo S01 Ep03", from the film it was: watched, listed, rated.)
      if (o && (o.t === type || (type === 'episode' && o.t === 'movie')) && o.k !== it.k) {
        it._lk.push(['\u0001' + o.k, 'k', false, true]);
        if (o._kp) it._lk.push([o._kp, 'k', false, true]);
        if (o.sk && o.sk !== it.sk) it._lk.push(['\u0001' + o.sk, 'sk', false, true]);
        if (type === 'show' && !it._on) it._on = [norm(o.n), (o.lg && o.lg[0]) || '']; // (its episodes, once they're read: onEpisodes)
      }
      }
    }
    if (sp && sp.id) {
      const y = sp.y || it.y || 0;
      const apart = !sp.y || sp.y === (raw.year || (tidy && tidy.y) || yearOf(legacyName) || 0) ? `:t${sp.id}` : '';
      const cc = tidy && tidy.co ? ':' + tidy.co : '';
      if (y) it.y = y;
      it.k = keyOf(`M:${norm(it.n)}:${y || ''}${apart}${cc}:${lang0}`);
      it._kp = `M:${norm(it.n)}:${y || ''}${apart}${cc}:\u0000`;
      it._lk = [];
      it.tmdb = String(sp.id);
      it._sp = 1;
      delete it.plot; delete it.cast; delete it.dir; delete it.bd; delete it.tr; delete it.r; delete it.d; // (the provider's word for the other film)
    }
    return it;
  }

  _merge(a, b) {
    // A cinema recording never plays first when there's a proper copy: swap it into the backups.
    // (Each copy keeps its own language — lg on a backup, mlg for the main copy when it isn't the title's: a household
    // with one language has multi-language and unlabelled copies put in with its titles, and each profile's languages
    // then decide which copies it's offered — server.js copyAllowed.)
    // (3.0.10: nor does one in 3D, "Avatar (3D)" put with "Avatar" by TMDB: it's two pictures side by side on a TV that isn't.)
    if (b.u && (a.cam ? !b.cam : a.d3 && !b.d3 && !b.cam)) {
      const old = Object.assign({ u: a.u, h: a.h, l: a.src }, a.cam ? { cam: 1 } : null, a.d3 ? { d3: 1 } : null, { lg: a.mlg || a.lg }); // (it's still a cinema recording: the source list says so)
      if (!a.cam && IN_3D.test(a.n)) a.n = b.n;
      a.u = b.u; a.h = b.h; a.src = b.src; if (b.xt) a.xt = b.xt; else delete a.xt; // (the provider's details were the cinema copy's)
      a.mlg = b.mlg || b.lg;
      if (b.d) a.d = b.d; // (the running time is the proper copy's, not the recording's)
      // (So are the media-folder file, the DRM key and the DASH flag: left as the recording's, the proper copy's address
      // would be played as the recording's file — inputOf/castOf go by loc first — or with the recording's key.)
      if (b.loc) a.loc = b.loc; else delete a.loc;
      if (b.dr) a.dr = b.dr; else delete a.dr;
      if (b.dash) a.dash = 1; else delete a.dash;
      a.alts = (a.alts || []).filter((x) => x.u !== b.u);
      if (old.u) a.alts.push(old);
      delete a.cam; if (b.d3) a.d3 = 1; else delete a.d3;
      b = { ...b, u: '' };
    }
    if (b.u && b.u !== a.u && !(a.alts || []).some((x) => x.u === b.u)) {
      const lg = b.mlg || b.lg;
      (a.alts || (a.alts = [])).push(Object.assign({ u: b.u, h: b.h, l: b.src }, b.cam ? { cam: 1 } : null, b.d3 ? { d3: 1 } : null, lg ? { lg } : null, b.pq ? { pq: b.pq } : null));
    }
    // (b may already be a merged entry: its own backup copies come along too.)
    for (const x of b.alts || []) if (x.u && x.u !== a.u && !(a.alts || []).some((y) => y.u === x.u)) (a.alts || (a.alts = [])).push(x);
    // A series on several providers (or twice on one): every copy's episodes are used, so seasons only one has show.
    if (a.t === 'show' && (b.xt || b.xts)) {
      const xs = a.xts || (a.xts = a.xt ? [a.xt] : []);
      for (const x of [b.xt, ...(b.xts || [])]) if (x && !xs.some((y) => y.l === x.l && y.id === x.id)) xs.push(x);
    }
    // (Added to in place: a copy's own list, made for it alone — copied whole for each copy merged in, a channel with
    // many copies cost the square of their number.)
    if (b._lk) { if (a._lk) for (const x of b._lk) a._lk.push(x); else a._lk = b._lk.slice(); }
    if (b.k && b.k !== a.k) (a._lk || (a._lk = [])).push(['\u0001' + b.k, 'k', 1]); // (1: merged — see mergedKeys)
    if (!a.svc && b.svc) a.svc = b.svc;
    // (_ys: the years its copies give, when they don't agree — the one it has is kept, or TMDB's taken: applyMeta in server.js.)
    if (a.y && b.y && (b._ys || a.y !== b.y)) { const ys = a._ys || (a._ys = [a.y]); for (const y of b._ys || [b.y]) if (!ys.includes(y)) ys.push(y); }
    if (a.tmdb === '0' && movieId(b)) a.tmdb = b.tmdb;
    for (const k of ['logo', 'tvgId', 'tvgName', 'cu', 'plot', 'gn', 'cast', 'dir', 'bd', 'tr', 'tmdb', 'y', 'r', 'c', 'd', 'xt']) if (!a[k] && b[k]) a[k] = b[k];
    if (!a._ny && b._ny) a._ny = b._ny;
    if (b.ad > (a.ad || 0)) a.ad = b.ad;
    if (!a.lg.length && b.lg.length) { if (!a.mlg) a.mlg = a.lg; a.lg = b.lg; a._lgw = b._lgw; } // (the main copy stays unlabelled: mlg)
    // (A copy that says its language in its own name makes it sure for all of them.)
    else if (a._lgw && !b._lgw && b.lg.length && b.lg[0] === a.lg[0]) a._lgw = undefined;
    a.kids = a.kids || b.kids;
    a.adult = a.adult || b.adult;
  }

  /**
   * Films and series that are the same title but didn't get the same key: "Key & Peele" / "Key And Peele", a copy
   * without a year ("The Hunger Games" / "The Hunger Games (2012)"), or years one apart between providers ("Carry On
   * Jack" 1963 / 1964). Same type and language, and names equal once "&"/"and" and punctuation are ignored; then:
   *   • a TMDB id the provider gave that differs → different titles, never merged ("Ghostbusters" 1984 / 2016);
   *   • films: same year, or one apart, or one copy without a year when only one title by that name has one;
   *   • series: years at most one apart (or unknown) — a remake years later stays separate.
   * The first copy (list order) stays; the others become its backups (history etc. move over, see _lk).
   */
  /**
   * Channels that are the same but didn't get the same key: "FOX NEWS" in a "News" category and "US| FOX NEWS" (a
   * copy with no country and the one country that name has), or the same name in languages the household watches
   * the same way ("HITS" in a Malaysian and a Philippine category, both English). Different countries stay apart
   * ("SPACE" in Canada / the Caribbean). The first copy (list order, the household's own language first) stays.
   */
  *_sameChannelSteps(order, merged) {
    const { langOf } = this._homeLangs();
    const groups = new Map();
    let n = 0;
    for (const it of order) {
      if ((++n & 16383) === 0) yield;
      if ((it.t !== 'live' && it.t !== 'radio') || !it._co) continue;
      const m = liveNorm(it.n, it.tvgId);
      if (!m) continue;
      const k = `${it.t}|${langOf(it)}|${m}`;
      const g = groups.get(k);
      if (g) g.push(it); else groups.set(k, [it]);
    }
    yield;
    const gone = new Set();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      // ("USA" and "US", "GB" and "UK" are one country.)
      const countries = new Set(g.map((it) => ({ USA: 'US', GB: 'UK' })[it._co] || it._co).filter((c) => c !== '-'));
      if (countries.size > 1) {
        // Several countries: only same-country copies are one channel (the key already did that); no-country ones are
        // left alone (which country's would they be?).
        continue;
      }
      const lead = g[0];
      for (const it of g) if (it !== lead) { this._merge(lead, it); gone.add(it); }
    }
    for (const it of order) if (it._co) it._co = undefined;
    if (!gone.size) return;
    for (const it of gone) if (merged.get(it.k) === it) merged.delete(it.k);
    let w = 0;
    for (let i = 0; i < order.length; i++) if (!gone.has(order[i])) order[w++] = order[i];
    order.length = w;
  }

  /**
   * A title put together of copies with keys of their own keeps the key it had in the last build, whichever copy comes
   * first now. (3.0.10: it had the first one's, and which copy is first changes as providers add and reorder entries:
   * the title changed its key from one refresh to the next, everything saved by it was moved each time — history, lists,
   * locks, TMDB's match — and devices had to load it as another title. The copies, and which plays first, are as before.)
   * Also when the copy whose key it was is gone (_ks: the keys of the copies each title had): what was watched, listed
   * and locked by it was lost with that copy, though the title was still there from another list.
   */
  *_keepKeySteps(order, merged, moved) {
    const fresh = [];
    if (!this.byKey.size) return fresh;
    let n = 0;
    const of = this._keyOfCopy || (this._keyOfCopy = new Map()); // a copy's own key → the title's it was in
    if (!of.size) for (const it of this.items) { if ((++n & 16383) === 0) yield; if (it._ks) for (const k of it._ks) of.set(k, it.k); }
    for (const it of order) {
      if ((++n & 4095) === 0) yield;
      if (!it._lk || it.t === 'episode' || this.byKey.has(it.k)) continue;
      if (merged.get(it.k) !== it) continue; // (put in with another since)
      let kept = false;
      const keys = [of.get(it.k)];
      for (const lk of it._lk) if (Array.isArray(lk) && lk[2]) { const k = lk[0].slice(1); keys.push(k, of.get(k)); } // (2: a copy's own key — _merge)
      for (const old of keys) {
        const was = old && this.byKey.get(old);
        if (!was || was.t !== it.t || merged.has(old)) continue;
        merged.delete(it.k);
        it._lk.push(['\u0001' + it.k, 'k', 1]);
        if (it.t === 'show') moved.set(it.k, old);
        it.k = old;
        merged.set(old, it);
        kept = true;
        break;
      }
      if (!kept) fresh.push(it);
    }
    return fresh;
  }

  /**
   * Did the last build have this title by the same name and year under its old key — is only its language, say, read another
   * way now? Then what TMDB found for it stands: that went by the name. (3.0.10: all of it was dropped, and looked up again.)
   */
  _readAsBefore(it, old) {
    const was = this.byKey.get(old);
    return !!was && was.t === it.t && looseName(was.n) === looseName(it.n) && !(was.y && it.y && Math.abs(was.y - it.y) > 1);
  }

  /**
   * Titles of the last build that are gone, whose copy — the same entry of the same list — is another title's now: the
   * provider wrote its name another way ("Men" → "Men (2022)", "ESPN" → "US| ESPN"). (3.0.10: what was watched, listed
   * and locked by the old key was lost.) Only when it's clearly the same title: a number is sometimes given to another film.
   */
  *_sameCopySteps(order, merged, renamed) {
    const idOf = (l, u) => { const i = u.lastIndexOf('/') + 1, d = u.indexOf('.', i); return l + '|' + u.slice(i, d < 0 ? undefined : d); };
    const ids = (it) => (it.t === 'show' ? (it.xts || (it.xt ? [it.xt] : [])).map((x) => 's' + x.l + '|' + x.id)
      : (it.u ? [it.t[0] + idOf(it.src, it.u)] : []).concat((it.alts || []).map((a) => it.t[0] + idOf(a.l, a.u))));
    const gone = new Map();
    let n = 0;
    for (const it of this.items) {
      if ((++n & 16383) === 0) yield;
      if (it.t !== 'episode' && !merged.has(it.k) && !renamed.has(it.k)) for (const id of ids(it)) gone.set(id, it);
    }
    if (!gone.size) return;
    const num = (it) => (it.tmdb && it.tmdb !== '0' ? String(it.tmdb) : '');
    for (const it of order) {
      if ((++n & 4095) === 0) yield;
      if (it.t === 'episode') continue;
      for (const id of ids(it)) {
        const was = gone.get(id);
        if (!was || was.t !== it.t || renamed.has(was.k)) continue;
        const live = it.t === 'live' || it.t === 'radio', o = was._o || was;
        if (live ? liveNorm(it.n, it.tvgId) === liveNorm(o.n, was.tvgId) : looseName(it.n) === looseName(was.n) || T.sameTitle(it.n, it.y, was.n, was.y) || (num(it) && num(it) === num(was))) renamed.set(was.k, it.k);
      }
    }
  }

  /**
   * Films and series that are the same TMDB entry are one title, whatever each provider calls them ("BMF" / "Black
   * Mafia Family", "Spirited Away" / "Sen to Chihiro no Kamikakushi"). The id is the one TMDB matching found for the
   * title (tmdbOf, by the last build's keys), and only a sure one: TMDB's title is clearly this title, or someone
   * picked it by hand (a match found by searching a name is sometimes another film). Events only when named the same
   * (a fight night's prelims and main card share an id: eventApart). Same rules as _sameTitleSteps otherwise: within a language the
   * household watches the same way, its own-language copy first; years far apart stay apart.
   */
  *_sameTmdbSteps(order, merged) {
    const { home, langOf: ofLg } = this._homeLangs();
    // (A language only guessed from the category: TMDB's for it, when it says another — server.js applyLang puts that on
    // the title once it's built. 3.0.10: "Heat" in a list's French films, found to be in English, stayed beside the other
    // "Heat" in English, the two alike; and was reported as one to be put together after every look-up.)
    const said = new Map();
    const langOf = (it) => ofLg(said.has(it) ? { lg: said.get(it) } : it);
    const rank = (it) => { const lg = said.get(it) || it.lg || [], l = langOf(it); return (lg.length === 1 && lg[0] === l ? 0 : lg.includes(l) ? 1 : lg.length ? 2 : 3) + (said.has(it) ? 0.5 : 0); }; // (one whose list says it leads)
    const groups = new Map();
    const vouch = new Set(); // (matched, but not surely by the name: see below)
    let n = 0;
    for (const it of order) {
      // (Every 2,048: tmdbOf compares the title's name with TMDB's — 16,384 of those at a time took 70 ms or more.)
      if ((++n & 2047) === 0) yield;
      if (it.t !== 'movie' && it.t !== 'show') continue;
      const m = this.tmdbOf ? this.tmdbOf(it.k, it) : null;
      // (Only sure matches — see tmdbOf in server.js. A provider's own id alone isn't enough: some are wrong, and
      // TMDB's title for it is what shows whether it fits.)
      let id = m && m.id ? String(m.id) : '';
      if (!id && it.t === 'movie' && this.tmdbAny && this.copyVouch) { const a = this.tmdbAny(it.k); if (a && a.id) { id = String(a.id); vouch.add(it); } }
      if (!id) continue;
      const by = it._lgw && this.tmdbLang ? this.tmdbLang(it) : null;
      if (by) said.set(it, by);
      const k = `${it.t}|${id}|${langOf(it)}`;
      const g = groups.get(k);
      if (g) g.push(it); else groups.set(k, [it]);
    }
    yield;
    const gone = new Set();
    let nv = 0;
    for (const [k, g0] of groups) {
      if (g0.length < 2) continue;
      if ((++n & 63) === 0) yield; // (copyVouch reads the copies' saved details: a little at a time)
      // A film matched by searching its name, whose name isn't clearly TMDB's ("Black Box (Flight 298)", "Harry Potter
      // et l'Ordre du Phénix", "Dead Alive"): one with the title that surely is that entry when its provider's own facts
      // say so — the provider's TMDB number for the copy is this one, and the file runs as long as the film (copyVouch,
      // from the copy-length check's answers). Never the title's name: a sure one leads.
      const sure = g0.filter((it) => !vouch.has(it));
      if (!sure.length) continue;
      const id = k.split('|')[1];
      const g = sure.concat(g0.filter((it) => vouch.has(it) && this.copyVouch(it, id)));
      if (g.length < 2) continue;
      { const r = new Map(g.map((it, i) => [it, (vouch.has(it) ? 1e9 : 0) + (home.length ? rank(it) * 1e7 : 0) + i])); g.sort((a, b) => r.get(a) - r.get(b)); }
      // (Years far apart: a remake that a sloppy match gave the original's id. Left alone.)
      const lead = g[0];
      // (Several parts of one entry — "UFC 303 Main Card - Part 1", "Part 2", "Part 3": each its own, and none of them is
      // the one without a part either.)
      const parts = new Set(g.map((x) => pieceOf(x.n).part).filter(Boolean));
      for (const it of g.slice(1)) {
        // (Two years: a copy dated the year before TMDB's and one dated the year after it. 3.0.10: they stayed two titles.)
        if (otherMovie(lead, it) || yearsApart(lead, it, 2) || eventApart(lead, it)) continue;
        if (parts.size > 1 && pieceOf(lead.n).part !== pieceOf(it.n).part) continue;
        // (Its provider's facts don't tell a film's parts apart: "Jack the Ripper: The Case Reopened 2" stays.)
        if (vouch.has(it) && numsApart(lead.n, it.n)) continue;
        if (merged.get(it.k) !== it || merged.get(lead.k) !== lead) continue;
        if (said.has(it)) it.lg = said.get(it);
        this._merge(lead, it);
        gone.add(it);
        if (vouch.has(it)) nv++;
      }
    }
    this.lastVouched = nv;
    this.lastSameTmdb = gone.size;
    if (!gone.size) return;
    for (const it of gone) if (merged.get(it.k) === it) merged.delete(it.k);
    let w = 0;
    for (let i = 0; i < order.length; i++) if (!gone.has(order[i])) order[w++] = order[i];
    order.length = w;
  }

  /**
   * Titles in the catalogue now that a build would put together by their TMDB entry (_sameTmdbSteps, the same
   * rules): their groups ("movie|129|en"), none if none. (Compared with those after the last build in server.js: the
   * same ones left apart again — years apart, say — don't have it built again and again.)
   */
  pendingSameTmdb() {
    const g = this._pendingSameTmdbSteps();
    let r;
    while (!(r = g.next()).done);
    return r.value;
  }
  /**
   * The same in slices, so requests are answered meanwhile. (3.0.9: every film's and series' name is compared with
   * TMDB's for it, and 73,000 of those in one go held the server up for over a second after every build of the
   * catalogue, and again each time new titles had been looked up.)
   */
  pendingSameTmdbAsync() { return Catalog.runSliced(this._pendingSameTmdbSteps()); }
  *_pendingSameTmdbSteps() {
    const { home, langOf } = this._homeLangs();
    const rank = (it) => { const lg = it.lg || [], l = langOf(it); return lg.length === 1 && lg[0] === l ? 0 : lg.includes(l) ? 1 : lg.length ? 2 : 3; };
    const groups = new Map();
    let n = 0;
    for (const it of this.items) {
      if ((++n & 511) === 0) yield;
      if (it.t !== 'movie' && it.t !== 'show') continue;
      const m = this.tmdbOf ? this.tmdbOf(it.k, it) : null;
      if (!m || !m.id) continue;
      const k = `${it.t}|${m.id}|${langOf(it)}`;
      const g = groups.get(k);
      if (g) g.push(it); else groups.set(k, [it]);
    }
    const out = [];
    for (const [k, g] of groups) {
      if (g.length < 2) continue;
      if (home.length) g.sort((a, b) => rank(a) - rank(b));
      if (g.slice(1).some((it) => !otherMovie(g[0], it) && !yearsApart(g[0], it, 2) && !eventApart(g[0], it))) out.push(k);
    }
    return out.sort();
  }

  /** The household's languages, and which of them a copy counts as (see _sameTitleSteps). */
  _homeLangs() {
    const home = this._keep ? [...this._keep.langs] : [];
    const langOf = (it) => {
      const lg = it.lg || [];
      if (!home.length) return lg[0] || '';
      for (const l of home) if (lg.includes(l)) return l;
      return home.length === 1 && (!lg.length || lg.every((x) => x === 'mul')) ? home[0] : lg[0] || '';
    };
    return { home, langOf };
  }

  *_sameTitleSteps(order, merged) {
    const groups = new Map();
    let n = 0;
    // Which language a copy counts as. Normally its own; when the household's languages are known (see keepLangs),
    // copies anyone here would watch the same way are one title: "Get Smart" in English, the multi-language copy and
    // the "Hindi English Dubbed" one become one entry with the others as backups (the English one plays first).
    const { home, langOf } = this._homeLangs();
    // (The copy in exactly that language leads, then one that includes it, then multi-language, then unknown.)
    const rank = (it) => { const lg = it.lg || [], l = langOf(it); return lg.length === 1 && lg[0] === l ? 0 : lg.includes(l) ? 1 : lg.length ? 2 : 3; };
    for (const it of order) {
      // (Every 2,048: looseName for 16,384 titles took 40–70 ms in one go.)
      if ((++n & 2047) === 0) yield;
      if (it.t !== 'movie' && it.t !== 'show') continue;
      // (Series made from a playlist's episodes have their episodes under their own key: not merged here.)
      if (it.t === 'show' && it.eps) continue;
      const m = looseName(it.n);
      if (!m) continue;
      const k = `${it.t}|${langOf(it)}|${m}`;
      const g = groups.get(k);
      if (g) g.push(it); else groups.set(k, [it]);
    }
    yield;
    if (home.length) for (const g of groups.values()) if (g.length > 1) { if ((++n & 1023) === 0) yield; const r = new Map(g.map((it, i) => [it, rank(it) * 1e7 + i])); g.sort((a, b) => r.get(a) - r.get(b)); }
    const tm = (it) => (it.tmdb && it.tmdb !== '0' ? String(it.tmdb) : '');
    const sureMemo = new Map();
    const sureOf = (it) => { if (!this.tmdbOf || (it.t !== 'movie' && it.t !== 'show')) return ''; if (!sureMemo.has(it)) { const m = it.y ? this.tmdbOf(it.k, it) : null; sureMemo.set(it, m && m.id && !m.byYear ? String(m.id) : ''); } return sureMemo.get(it); };
    const gone = new Set();
    n = 0;
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      if ((++n & 255) === 0) yield;
      const event = EVENTISH.test(g[0].n);
      const heads = [], at = new Map(g.map((it, i) => [it, i]));
      // (How well a copy fits a title: 3 its TMDB number, 2 its year, 1 a year apart; false: not that title.)
      const fits = (h, it) => {
        if (h.cc && it._cc && h.cc !== it._cc) return false;
        // (A copy that's another film of the same name: only with copies TMDB says are that film.)
        if ((it._sp || h.it._sp) && !(tm(it) && h.tmdbs.has(tm(it)))) return false;
        // (Providers' TMDB numbers that differ: different titles — except a series of exactly the same name and first
        // year, one provider's number wrong ("Cunk on Earth" 2022 given "Cunk on…"'s), when TMDB's sure matches don't
        // say otherwise.)
        if (h.tmdbs.size && tm(it) && !h.tmdbs.has(tm(it)) && !h.ms.some((x) => sameShow(x, it))) return false;
        // (Two titles TMDB surely matched to different entries by their names: two films of one name and year — "Beast"
        // 2022 and "Beast" 2022. Only copies with a year of their own, and not by a provider's number and the year alone:
        // a name searched for with no year, or a provider's number, is sometimes another film's — "Creed 3".)
        if (sureApart(h, { sures: new Set(sureOf(it) ? [sureOf(it)] : []) })) return false;
        if (tm(it) && h.tmdbs.has(tm(it))) return 3;
        if (!it.y || !h.years.size) return false; // (decided below)
        if (h.years.has(it.y)) return 2;
        // A year apart: providers date a film by its festival or its release. Only with a TMDB id on one side to say
        // what it is, and never for things that happen every year ("GP van Las Vegas - Race" 2024 / 2025).
        if (event || !(tm(it) || h.tmdbs.size)) return false;
        for (const y of h.years) if (Math.abs(y - it.y) === 1) return 1;
        return false;
      };
      // (Are two titles found so far one after all — "Winter" 2012 and 2014, once a copy dated 2013 is with one of them?)
      const one = (a, b) => {
        if (!sameCc(a, b) || sureApart(a, b)) return false;
        const shared = [...b.tmdbs].some((t) => a.tmdbs.has(t));
        if ((a.it._sp || b.it._sp) && !shared) return false;
        if (shared) return true;
        if ((a.tmdbs.size && b.tmdbs.size) || !a.years.size || !b.years.size) return false;
        const by = [...b.years];
        return by.some((y) => a.years.has(y)) || (!event && (a.tmdbs.size > 0 || b.tmdbs.size > 0) && by.some((y) => a.years.has(y - 1) || a.years.has(y + 1)));
      };
      const sureApart = (h, x) => h.sures.size > 0 && x.sures.size > 0 && ![...x.sures].some((t) => h.sures.has(t));
      const sameShow = (a, b) => {
        if (a.t !== 'show' || !a.y || a.y !== b.y || norm(a.n) !== norm(b.n)) return false;
        const x = this.tmdbOf ? this.tmdbOf(a.k, a) : null, y = this.tmdbOf ? this.tmdbOf(b.k, b) : null;
        return !(x && x.id && y && y.id && String(x.id) !== String(y.id));
      };
      const sameCc = (a, b) => !(a.cc && b.cc && a.cc !== b.cc);
      const headOf = (it) => ({ it, ms: [it], more: [], cc: it._cc || '', years: new Set(it.y ? [it.y] : []), tmdbs: new Set(tm(it) ? [tm(it)] : []), sures: new Set(sureOf(it) ? [sureOf(it)] : []) });
      const join = (h, o) => { h.cc = h.cc || o.cc; for (const k of ['years', 'tmdbs', 'sures']) for (const x of o[k]) h[k].add(x); };
      // (3.0.10: which copies are one title mustn't hang on which comes first — a provider that sorts its films another
      // way had titles come together and apart at each refresh. So: those with a TMDB number first, as the others go by
      // theirs; each to the title it fits best, not the first it fits at all; and titles that turn out to be one, joined.
      // They're put together after that, in the lists' order: the first copy leads, as ever.)
      for (const it of g.filter(tm).concat(g.filter((x) => !tm(x)))) {
        let h = null, best = 0;
        for (const x of heads) { const f = fits(x, it) || 0; if (f > best) { best = f; h = x; } }
        if (h) { h.ms.push(it); join(h, headOf(it)); } else heads.push(headOf(it));
      }
      for (let i = 0; i < heads.length; i++) for (let j = i + 1; j < heads.length; j++) if (one(heads[i], heads[j])) { const [b] = heads.splice(j, 1); heads[i].ms.push(...b.ms); join(heads[i], b); j = i; }
      for (const h of heads) { if (h.ms.length > 1) h.ms.sort((a, b) => at.get(a) - at.get(b)); h.it = h.ms[0]; }
      heads.sort((a, b) => at.get(a.it) - at.get(b.it));
      // Copies without a year: into the one dated title of that name (none, or several → left as they are).
      const dated = heads.filter((h) => h.years.size);
      const undated = heads.filter((h) => !h.years.size);
      // (Not one the list had years before that title came out: "Resident Evil" added in 2020 isn't the 2026 film.)
      const addedY = (it) => (it.ad > 0 ? new Date(it.ad).getFullYear() : 0);
      const tooOld = (h, d) => { const ay = addedY(h.it); return !!ay && ay < Math.min(...d.years) - 1; };
      if (dated.length === 1) for (const h of undated) if (sameCc(dated[0], h) && !tooOld(h, dated[0]) && !sureApart(dated[0], h) && !(h.tmdbs.size && dated[0].tmdbs.size && ![...h.tmdbs].some((t) => dated[0].tmdbs.has(t)))) { dated[0].more.push(...h.ms); h.ms = []; join(dated[0], h); }
      // No copy has a year at all ("Incendies" in English and the multi-language copy): one title, unless the
      // providers' TMDB ids say they're different films. An event only when its name says which one it is, and it's
      // the same piece of it ("WWE RAW 2024.08.12" / "WWE RAW 2024-08-12", two lists' "UFC 301 Prelims" — not two
      // lists' "WWE Raw" of who knows which week).
      if (!dated.length && undated.length > 1 && (!event || /\d/.test(g[0].n))) {
        // (Several TMDB numbers among them: with the one most copies are of, whichever comes first.)
        const ids = undated.filter((h) => h.tmdbs.size);
        const first = ids.length < 2 ? undated[0] : ids.sort((a, b) => b.ms.length - a.ms.length || String([...a.tmdbs][0]).localeCompare(String([...b.tmdbs][0])))[0];
        for (const h of undated) if (h !== first && sameCc(first, h) && !sureApart(first, h) && !(h.tmdbs.size && first.tmdbs.size && ![...h.tmdbs].some((t) => first.tmdbs.has(t))) && (!event || samePiece(first.it, h.it))) { first.ms.push(...h.ms); h.ms = []; join(first, h); }
        first.ms.sort((a, b) => at.get(a) - at.get(b)); first.it = first.ms[0];
      }
      for (const h of heads) for (const it of h.ms.slice(1).concat(h.more)) { this._merge(h.it, it); gone.add(it); }
    }
    // Series under two names with the provider's TMDB id agreeing: "Ask ve Gozyasi" / "Ask ve Gozyasi - Queen of
    // Tears", "Lioness" / "Special Ops: Lioness" — same id, same year, one name inside the other. (Not films: there
    // providers give the prelims and the main card of a fight night the same id.)
    const byId = new Map();
    for (const it of order) {
      if (it.t !== 'show' || gone.has(it) || !tm(it)) continue;
      const k = `${tm(it)}|${langOf(it)}`;
      const g = byId.get(k);
      if (g) g.push(it); else byId.set(k, [it]);
    }
    yield;
    for (const g of byId.values()) {
      for (let i = 0; i < g.length; i++) {
        const a = g[i];
        if (gone.has(a)) continue;
        const na = looseName(a.n);
        for (let j = i + 1; j < g.length; j++) {
          const b = g[j];
          if (gone.has(b) || (a.y && b.y && a.y !== b.y) || (a._cc && b._cc && a._cc !== b._cc)) continue;
          const nb = looseName(b.n);
          if (na.length < 3 || nb.length < 3 || !(na.includes(nb) || nb.includes(na))) continue;
          this._merge(a, b);
          gone.add(b);
        }
      }
    }
    if (!gone.size) return;
    for (const it of gone) if (merged.get(it.k) === it) merged.delete(it.k);
    let w = 0;
    for (let i = 0; i < order.length; i++) if (!gone.has(order[i])) order[w++] = order[i];
    order.length = w;
    this.lastSameTitle = gone.size;
  }

  /** Posters, genres, cast… were filled in (TMDB): new version so devices fetch the catalogue again. */
  metaChanged() {
    this.version = this.version.split('.')[0] + '.m' + Date.now().toString(36);
    this.cache.clear();
  }

  /** Links channels to guide entries; returns a fingerprint of the links (to tell whether anything changed). */
  /**
   * Titles whose language couldn't be detected take the language most of their category has, when that's clear
   * (e.g. "|EU| FR SOCCER PPV" where the other channels say "FR:"). "|NA|" (North America) categories are English.
   */
  *_inferLangSteps(order) {
    const stats = new Map();
    let n = 0;
    for (const it of order) {
      if ((++n & 16383) === 0) yield;
      if (!it.lg || !it.lg.length) continue;
      const gk = it.src + '|' + it.g;
      const m = stats.get(gk) || new Map();
      m.set(it.lg[0], (m.get(it.lg[0]) || 0) + 1);
      stats.set(gk, m);
    }
    for (const it of order) {
      if ((++n & 16383) === 0) yield;
      if (it._rg === undefined) continue;
      const rg = it._rg;
      it._rg = undefined;
      if (it.lg && it.lg.length) continue; // a duplicate from another list supplied it
      const m = stats.get(it.src + '|' + it.g);
      if (m) {
        let total = 0, best = '', bn = 0;
        for (const [l, n] of m) { total += n; if (n > bn) { bn = n; best = l; } }
        if (bn >= 2 && bn / total >= 0.6 && best !== 'mul') { it.lg = [best]; it._lgw = 1; continue; }
      }
      if (/^\W*NA\W/i.test(rg) || /^\W*(USA|US|CA)\W/i.test(rg)) { it.lg = ['en']; it._lgw = 1; }
    }
  }

  _mapEpg(items = this.items) {
    const g = this._mapEpgSteps(items);
    let r;
    while (!(r = g.next()).done);
    return r.value;
  }

  *_mapEpgSteps(items) {
    if (!this.epg) return '';
    const h = crypto.createHash('sha1');
    const used = new Set();
    let n = 0;
    for (const it of items) {
      if ((++n & 16383) === 0) yield;
      if (it.t !== 'live' && it.t !== 'radio') continue;
      // Event channels: listings from their names (lib/events.js) come first, unless the admin picked a guide.
      if (it.rn && !it.eo && this.epg.virtual && this.epg.virtual.has('ev:' + it.k)) { it.epg = 'ev:' + it.k; h.update(it.k + '=ev;'); continue; }
      const id = this.epg.resolve({ epgOverride: it.eo, tvgId: it.tvgId, tvgName: it.tvgName, name: it._o ? it._o.n : it.n });
      if (id && this.epg.has(id)) { it.epg = id; used.add(id); h.update(it.k + (it.rn && !it.eo ? '=ev;' : '=' + id + ';')); continue; }
      // (3.0.9: an event channel whose event is long over keeps its link, to listings that are now empty, until the
      // catalogue is next built. Losing it gave the whole catalogue a new version, which every device loads again —
      // TVs and consoles all of it — about every 15 minutes, day and night, for events that had ended hours before.
      // The same for one that goes from its event to a guide: devices are only told that it has listings.)
      if (it.rn && !it.eo && it.epg === 'ev:' + it.k) { h.update(it.k + '=ev;'); continue; }
      if (it.epg) it.epg = undefined;
    }
    // Only these channels' programmes need to be in memory (the guide reads any others back if they become used).
    this._epgUsed = used;
    return h.digest('hex');
  }

  /**
   * Called when guide data changes: re-link channels to guide entries. Only when the links actually changed is the
   * catalogue re-versioned (which makes every device download it again) — a routine guide refresh doesn't.
   * Returns true when it changed.
   */
  epgChanged() {
    if (this._building) this._epgDirty = true; // (linked again on the new catalogue when the build finishes)
    const sig = this._mapEpg();
    // (Not before the first catalogue exists: then nothing is linked yet, and that doesn't mean nothing is used.)
    if (!this._building && this.items.length && this.epg.useOnly && this._epgUsed) this.epg.useOnly(this._epgUsed).catch(() => {});
    if (sig === this._epgSig) return false;
    this._epgSig = sig;
    this.version = this.version.split('.')[0] + '.' + Date.now().toString(36);
    this.cache.clear();
    return true;
  }

  get(key) { return this.byKey.get(key) || this.extra.get(key) || null; }

  // ------------------------------------------------------------ per-profile view
  /** What a profile is allowed to see: languages, content types, parental limits, hidden groups. */
  filterFor(profile) {
    const S = this.getSettings();
    const r = profile.restrictions || {};
    const langs = Array.isArray(profile.langs) ? profile.langs : (S.defaultLangs || []);
    const unknown = typeof profile.unknownLang === 'boolean' ? profile.unknownLang : S.showUnknownLang !== false;
    const allowedSet = new Set(langs);
    const types = new Set(r.types && r.types.length ? r.types : ['live', 'radio', 'movie', 'show', 'episode']);
    if (types.has('show')) types.add('episode');
    const blocked = new Set((r.blockedGroups || []).map((g) => g.toLowerCase()));
    const maxCert = r.maxCert === undefined || r.maxCert === '' || r.maxCert === null ? 99 : Number(r.maxCert);
    const kids = !!profile.kids;
    // (The admin profile has no other limits: it may, unless it turned adult groups off for itself — adultOff, Admin →
    // Profiles; nobody may when the admin has turned adult content off for everyone.)
    const adult = (profile.admin ? !r.adultOff : !!r.adult) && !kids && !(this.getSettings() || {}).noAdult;
    const sig = JSON.stringify([langs, unknown, [...types], [...blocked], maxCert, kids, adult]);
    // The same limits give the same filter: reused, so a request that checks hundreds of items one by one (the guide's
    // /api/epg/range, up to 400) doesn't build it again each time. (Keyed by everything the test below depends on, so
    // a profile's or the admin's settings changing simply gives another key.)
    const had = this._filters && this._filters.get(sig);
    if (had) return had;
    const filterLangs = langs.slice(); // (a copy: the filter is shared, and a profile's own list may be changed in place)
    const test = (it) => {
      if (!types.has(it.t)) return false;
      if (allowedSet.size) {
        if (L.matches) { if (!L.matches(it.lg || [], allowedSet, { unknown })) return false; } else if (!it.lg || !it.lg.length) { if (!unknown) return false; } else if (!it.lg.some((l) => allowedSet.has(l))) return false;
      }
      if (it.adult && !adult) return false;
      if (blocked.size && (blocked.has(String(it.g).toLowerCase()) || (it.rg && blocked.has(String(it.rg).toLowerCase())))) return false;
      const lvl = certLevel(it.c);
      // (A children's category or an "Animation" genre doesn't outweigh a rating that says otherwise: an R-rated
      // animated film stays off a kids profile.)
      if (kids) { if (lvl >= 3 || lvl > maxCert || !(it.kids || (lvl >= 0 && lvl <= Math.min(1, maxCert)))) return false; } else if (lvl > maxCert) return false;
      return true;
    };
    const f = { test, sig, langs: filterLangs };
    if (!this._filters || this._filters.size > 200) this._filters = new Map();
    this._filters.set(sig, f);
    return f;
  }

  visible(profile, key) {
    const it = this.get(key);
    if (!it) return null;
    const f = this.filterFor(profile);
    // An episode goes with its series, as in the list each device gets: a series a kids profile may see by its age
    // rating — kept on the series, not on each episode — plays there too. (Without its series: judged as a series.)
    if (it.t === 'episode' && it.sk) { const show = this.get(it.sk); if (show) return f.test(show) ? it : null; return f.test({ ...it, t: 'show' }) ? it : null; }
    return f.test(it) ? it : null;
  }

  static compact(it) {
    const o = { k: it.k, t: it.t, n: it.n, g: it.g };
    if (it.lg && it.lg.length) o.lg = it.lg;
    // Pictures: films and series prefer TMDB's poster (consistent, rarely broken); the provider's is the fallback.
    const pic = (it.t === 'movie' || it.t === 'show') && it.poster ? it.poster : it.logo;
    if (pic) o.i = pic;
    if (it.logo && it.poster && it.logo !== it.poster) o.i2 = pic === it.poster ? it.logo : it.poster;
    if (it.u) o.u = it.u;
    if (it.h) o.h = it.h;
    if (it.alts) o.a = it.alts.map((x) => (x.h ? { u: x.u, h: x.h } : { u: x.u }));
    if (it.num) o.no = it.num;
    if (it.epg) o.E = 1;
    if (it.cu) o.cu = it.cu;
    // Guide time shift: the playlist's own (tvg-shift) plus the admin's offset for this channel.
    if (it.sh || it.eoff) o.sh = (it.sh || 0) + (it.eoff || 0);
    if (it.so) o.so = it.so;
    if (it.dr) o.dr = it.dr;
    if (it.dash) o.dash = 1;
    if (it.y) o.y = it.y;
    if (it.r) o.r = it.r;
    if (it.c) o.c = it.c;
    if (it.gn) o.gn = it.gn;
    if (it.ad) o.ad = Math.round(it.ad / 1000);
    if (it.d) o.d = Math.round(it.d);
    if (it.sk) { o.sk = it.sk; o.s = it.s; o.e = it.e; if (it.et) o.et = it.et; }
    if (it.xt && it.t === 'show') o.x = 1;
    if (it.xt && it.t === 'movie') o.xv = 1;
    if (it.loc) o.lo = 1;
    if (it.svc) o.sv = it.svc;
    if (it.cam) o.cam = 1;
    if (it.kids) o.kd = 1;
    if (it.bd) o.bd = it.bd;
    if (it.artist) o.ar = it.artist;
    if (it.ev) o.ev = it.ev;
    if (it.evs) o.es = it.evs;
    if (it.rn) o.evc = 1; // an event channel
    if (it.note) o.nt = it.note;
    if (it.t === 'show' && it.eps) o.ne = it.eps.length;
    if (it.sc) o.sc = it.sc; // smarter categories (lib/smartcats.js)
    if (it.pop) o.pp = Math.round(it.pop); // how popular worldwide (TMDB)
    if (it.ri) o.ri = it.ri; // IMDb's rating ×10 (MDBList: server.js applyMeta)
    if (it.rtm >= 0) o.rtm = it.rtm; // Rotten Tomatoes' critics, %
    return o;
  }

  /** Tables for liteItem: the beginnings of addresses ("http://host/movie/user/pass/"), and smarter-category ids. */
  static liteTables() { return { P: [], pi: new Map(), SC: [], si: new Map() }; }

  /**
   * An item for the light catalogue — what a TV or games console loads (a PlayStation's browser runs out of memory on
   * a big full one and the page just dies). Films and episodes come without their stream addresses (lz: the device asks
   * for them when one is played: /api/addresses); no second picture or backdrop; the beginning of each address once
   * in a table (P) instead of on every item ("~3~12345.mkv"); smarter categories by number (SC). About half the size.
   */
  static liteItem(o, t) {
    const x = { ...o };
    if (x.t === 'movie' || x.t === 'episode') { if (x.u) x.lz = 1; if (x.a && x.a.length) x.na = x.a.length; delete x.u; delete x.a; delete x.h; } // (na: how many other copies, for the title page's "Sources")
    delete x.i2; delete x.bd;
    const pack = (s) => {
      if (typeof s !== 'string' || s[0] === '~') return s;
      const cut = s.lastIndexOf('/', s.indexOf('?') < 0 ? s.length : s.indexOf('?'));
      if (cut < 12) return s; // (no folder to share: as it is)
      const head = s.slice(0, cut + 1);
      let id = t.pi.get(head);
      if (id === undefined) { id = t.P.length; t.P.push(head); t.pi.set(head, id); }
      return '~' + id.toString(36) + '~' + s.slice(cut + 1);
    };
    if (x.i) x.i = pack(x.i);
    if (x.u) x.u = pack(x.u);
    if (x.a) x.a = x.a.map((a) => ({ ...a, u: pack(a.u) }));
    if (x.sc) x.sc = x.sc.map((id) => { let n = t.si.get(id); if (n === undefined) { n = t.SC.length; t.SC.push(id); t.si.set(id, n); } return n; });
    return x;
  }

  /**
   * The same items with the first `n` a bit of everything (four in ten channels, four films, two series; a kind there's
   * less of leaves its place to the others), then the rest as it was. Each kind keeps its own order.
   */
  static someOfEach(items, n) {
    if (items.length <= n) return items;
    const kind = (o) => (o.t === 'live' || o.t === 'radio' ? 0 : o.t === 'movie' ? 1 : o.t === 'show' ? 2 : 3);
    const have = [0, 0, 0, 0], take = [0, 0, 0, 0];
    for (const o of items) have[kind(o)]++;
    const share = [Math.floor(n * 0.4), Math.floor(n * 0.4), Math.floor(n * 0.2), 0];
    let left = n;
    for (let k = 0; k < 4; k++) { take[k] = Math.min(have[k], share[k]); left -= take[k]; }
    for (let k = 0; k < 4 && left; k++) { const more = Math.min(left, have[k] - take[k]); take[k] += more; left -= more; }
    const first = [], rest = [];
    for (const o of items) { const k = kind(o); if (take[k]) { take[k]--; first.push(o); } else rest.push(o); }
    return first.concat(rest);
  }

  /** A locked item as devices see it before the PIN: no addresses, no "has a guide" flag, marked locked. */
  static lockedOut(o) {
    delete o.u; delete o.a; delete o.h; delete o.E;
    o.lk = 1;
    return o;
  }

  /** The profile's catalogue as gzipped JSON, cached until the lists or the profile's limits change. */
  payload(profile) {
    const g = this._payloadSteps(profile, true);
    let r;
    while (!(r = g.next()).done);
    return r.value;
  }

  /** The ETag the payload for this profile has (or will have), worked out without making it. */
  etagFor(profile, lite) {
    return '"' + crypto.createHash('sha1').update(this.version + this.filterFor(profile).sig + (lite ? '|lite' : '')).digest('hex').slice(0, 16) + '"';
  }

  /** The same, put together in slices (and compressed off the main thread) so the server keeps answering. */
  payloadAsync(profile, lite) {
    const f = this.filterFor(profile);
    const ck = this.version + f.sig + (lite ? '|lite' : '');
    const hit = this.cache.get(ck);
    if (hit) return Promise.resolve(hit);
    // Several devices asking at once (they all hear about a new version together): make it once.
    if (!this.pending) this.pending = new Map();
    if (this.pending.has(ck)) return this.pending.get(ck);
    // One at a time: every profile asks at once after a change, and each build briefly holds a big copy in memory.
    const pr = (this._queue || Promise.resolve()).then(() => this.cache.get(this.version + f.sig + (lite ? '|lite' : '')) || Catalog.runSliced(this._payloadSteps(profile, false, lite, true))).finally(() => this.pending.delete(ck));
    this._queue = pr.catch(() => {});
    this.pending.set(ck, pr);
    return pr;
  }

  /**
   * A finished payload, in pages of PAGE items (each gzipped JSON). (Made out here on purpose: a getter written inside
   * the generator would keep that whole scope alive — including the uncompressed JSON — while the payload is cached.)
   */
  static packed(etag, pages, version, count) {
    return { etag, pages, gz: pages[0], version, count, bytes: pages.reduce((n, g) => n + g.length, 0), raw: (i = 0) => zlib.gunzipSync(pages[i]) };
  }

  /** Runs a generator in ~25 ms slices; a yielded promise (compression on the thread pool) is waited for. */
  static runSliced(g, slice = 25) {
    return new Promise((resolve, reject) => {
      const run = (val) => {
        const end = Date.now() + slice;
        try {
          for (;;) {
            const r = g.next(val);
            val = undefined;
            if (r.done) return resolve(r.value);
            if (r.value && typeof r.value.then === 'function') return r.value.then(run, reject);
            if (Date.now() >= end) return setImmediate(run);
          }
        } catch (e) { reject(e); }
      };
      run();
    });
  }

  *_payloadSteps(profile, sync, lite, once) {
    const f = this.filterFor(profile);
    const ck = this.version + f.sig + (lite ? '|lite' : '');
    const hit = this.cache.get(ck);
    if (hit) return hit;
    const items = this.items;
    const base = this.version; // (read now: it may move on while this is made)
    const all = yield* this._payloadItemSteps(f, items);
    // Live channels first, then films and series, then episodes: the first page is enough to start with.
    let out = [];
    for (const o of all) if (o.t === 'live' || o.t === 'radio') out.push(o);
    yield;
    for (const o of all) if (o.t !== 'live' && o.t !== 'radio') out.push(o);
    yield;
    // (3.0.10: and some of each kind in it. With 33,000 channels the first page was channels only: on a TV, Movies and
    // Series weren't even in the top bar until all of the catalogue had come, half a minute and more.)
    out = Catalog.someOfEach(out, lite ? LITE_PAGE : FIRST_PAGE);
    yield;
    // base: the catalogue version announced to devices when it changes (they compare against this one).
    const version = ck.length > 64 ? crypto.createHash('sha1').update(ck).digest('hex').slice(0, 16) : base;
    const etag = '"' + crypto.createHash('sha1').update(ck).digest('hex').slice(0, 16) + '"';
    // Sent PAGE items at a time: a catalogue of millions is hundreds of MB as one answer — too long for a proxy to
    // wait for (Cloudflare gives up after 100 s) and more text than one string can hold. Only the compressed pages are
    // kept; the rare client without gzip gets a page unpacked.
    // The light one: smaller items (liteItem) in smaller pages, with the tables to read them by.
    let sendItems = out, size = PAGE, tables = null;
    if (lite) {
      const t = Catalog.liteTables();
      sendItems = [];
      for (let i = 0; i < out.length; i++) { if ((i & 2047) === 0) yield; sendItems.push(Catalog.liteItem(out[i], t)); }
      tables = { P: t.P, SC: t.SC };
      size = LITE_PAGE;
    }
    // Where each page begins, and where the last one ends. (One that's only a little over a first page isn't cut in two.)
    const at = [0];
    if (!lite && sendItems.length > FIRST_PAGE * 2) at.push(FIRST_PAGE);
    while (at[at.length - 1] + size < sendItems.length) at.push(at[at.length - 1] + size);
    at.push(sendItems.length);
    const n = at.length - 1;
    const pages = [];
    // A fingerprint of every item in this version, so a device that has it can get just the changes later (a small
    // number, not a string: a big catalogue has hundreds of thousands of these). Taken from the text as it's made: each
    // item was put into words twice. (Not of the light one: its devices always load it whole, and as "a version" of the
    // same limits it pushed the ones that count out of the history — with a TV about, a phone away for two versions
    // was sent everything.)
    const hashes = lite ? null : new Map();
    for (let p = 0; p < n; p++) {
      // (The same text as JSON.stringify of the whole page, but the items a few thousand at a time with yields in
      // between: a page of 100,000 in one go held the server up for about a tenth of a second.)
      const head = JSON.stringify({ version, base, page: p, pages: n, total: sendItems.length, lite: lite ? 1 : undefined, ...(tables || {}) });
      // (Each piece as bytes straight away: a page's text made into one string, and that into bytes, was one step of a
      // tenth of a second.)
      const parts = [Buffer.from(head.slice(0, -1) + (head.length > 2 ? ',' : '') + '"items":[')];
      const end = at[p + 1];
      for (let i = at[p]; i < end; i += 1024) {
        let s = '';
        for (let j = i, e = Math.min(end, i + 1024); j < e; j++) {
          const o = sendItems[j], x = JSON.stringify(o);
          s += (j > at[p] ? ',' : '') + x;
          if (hashes) hashes.set(o.k, md5(x).readInt32LE(0) >> 1);
        }
        parts.push(Buffer.from(s));
        yield;
      }
      parts.push(Buffer.from(']}'));
      const json = Buffer.concat(parts);
      yield;
      pages.push(sync ? zlib.gzipSync(json, { level: 6 }) : yield new Promise((ok, no) => zlib.gzip(json, { level: 6 }, (e, z) => (e ? no(e) : ok(z)))));
    }
    const res = Catalog.packed(etag, pages, version, out.length);
    res.sig = this._givenSig(f, lite);
    // The catalogue changed while this was being made: don't file it under the new version.
    // (once — for a device that waits for it: 3.0.10. It gets this one, the last there was, and the changes since when it
    // hears of the new version. Made again from the start each time, on a busy computer it took longer than any device
    // is kept waiting.)
    if (items !== this.items || base !== this.version) {
      if (!once) return yield* this._payloadSteps(profile, sync, lite);
      if (hashes) this._remember(etag, f.sig, hashes);
      this._give(res);
      return res;
    }
    let bytes = res.bytes;
    for (const v of this.cache.values()) bytes += v.bytes;
    while (this.cache.size && (this.cache.size >= 30 || bytes > 200e6)) { const first = this.cache.keys().next().value; bytes -= this.cache.get(first).bytes; this.cache.delete(first); }
    this.cache.set(ck, res);
    this._give(res);
    if (lite) return res;
    this._remember(etag, f.sig, hashes);
    return res;
  }

  _remember(etag, sig, hashes) {
    this.history.set(etag, { sig, hashes, at: Date.now() });
    // Keep the last three versions for each set of profile limits (enough for devices that were away a while).
    const same = [...this.history].filter(([, h]) => h.sig === sig);
    for (const [e] of same.slice(0, Math.max(0, same.length - 3))) this.history.delete(e);
    while (this.history.size > 12) this.history.delete(this.history.keys().next().value);
  }

  /**
   * The last payloads made, kept a while after the catalogue has moved on (the pages only, 5 MB each at the most: four of
   * them, for ten minutes). 3.0.10: a device without a copy gets the last one when the new one takes long to make, and one
   * that's half-way through its pages gets the others: it was told to start again at each new version.
   */
  _give(res) {
    const g = this._given || (this._given = new Map());
    g.delete(res.etag);
    g.set(res.etag, res);
    while (g.size > 4) g.delete(g.keys().next().value);
    clearTimeout(this._givenTimer);
    this._givenTimer = setTimeout(() => { this._given = null; }, 10 * 60e3);
    if (this._givenTimer.unref) this._givenTimer.unref();
  }
  /** (What was behind the PIN then must be now too, and the other way round: the pages of a locked title have no address.) */
  _givenSig(f, lite) { const o = this.overrides; return f.sig + (lite ? '|lite' : '') + (o && o.sig ? o.sig() : ''); }
  /** The one with this ETag, or (none given) the last one made for this profile's limits; null when there's none. */
  given(profile, lite, etag) {
    if (!this._given) return null;
    const sig = this._givenSig(this.filterFor(profile), lite);
    let last = null;
    for (const r of this._given.values()) if (r.sig === sig && (!etag || r.etag === etag)) last = r;
    return last;
  }

  /**
   * Just what changed since the version a device already has (by its ETag): { set: [items], del: [keys] }, or null
   * when that version is too old or for different settings (the device then downloads everything).
   */
  delta(profile, since) {
    const g = this._deltaSteps(profile, since, true);
    let r;
    while (!(r = g.next()).done);
    return r.value;
  }
  deltaAsync(profile, since) {
    // Every device that had the same version gets the same answer: work it out once.
    const key = since + '|' + this.version + this.filterFor(profile).sig;
    if (!this.deltas) this.deltas = new Map();
    if (this.deltas.has(key)) return this.deltas.get(key);
    const pr = (this._queue || Promise.resolve()).then(() => Catalog.runSliced(this._deltaSteps(profile, since, false)));
    this._queue = pr.catch(() => {});
    this.deltas.set(key, pr);
    pr.catch(() => this.deltas.delete(key));
    while (this.deltas.size > 20) this.deltas.delete(this.deltas.keys().next().value);
    return pr;
  }

  *_deltaSteps(profile, since, sync) {
    const old = this.history.get(since);
    const f = this.filterFor(profile);
    if (!old || old.sig !== f.sig) return null;
    const full = sync ? this.payload(profile) : this.cache.get(this.version + f.sig) || (yield* this._payloadSteps(profile, false));
    if (full.etag === since) return { same: true, etag: full.etag };
    const now = this.history.get(full.etag);
    if (!now) return null;
    const set = [], del = [];
    const changed = new Set();
    for (const [k, h] of now.hashes) if (old.hashes.get(k) !== h) changed.add(k);
    for (const k of old.hashes.keys()) if (!now.hashes.has(k)) del.push(k);
    // Too many changes: the whole thing is just as quick (and a list of changes is one answer, not pages).
    if (changed.size + del.length > Math.min(now.hashes.size / 3, PAGE)) return null;
    if (changed.size) for (const o of yield* this._payloadItemSteps(f, this.items)) if (changed.has(o.k)) set.push(o);
    // (In pieces, as the pages are: a third of a big catalogue in one go held the server up for a tenth of a second.)
    const parts = [];
    for (let i = 0; i < set.length; i += 1024) { const s = JSON.stringify(set.slice(i, i + 1024)); parts.push(Buffer.from((i ? ',' : '') + s.slice(1, -1))); yield; }
    const json = Buffer.concat([Buffer.from(JSON.stringify({ delta: true, version: full.version, base: this.version }).slice(0, -1) + ',"set":['), ...parts, Buffer.from('],"del":' + JSON.stringify(del) + '}')]);
    const gz = sync ? zlib.gzipSync(json, { level: 6 }) : yield new Promise((ok, no) => zlib.gzip(json, { level: 6 }, (e, z) => (e ? no(e) : ok(z))));
    return { etag: full.etag, raw: json, gz, count: set.length + del.length };
  }

  _payloadItems(f) {
    const g = this._payloadItemSteps(f, this.items);
    let r;
    while (!(r = g.next()).done);
    return r.value;
  }

  *_payloadItemSteps(f, items) {
    const showOk = new Map();
    const out = [];
    // Behind the parental PIN: sent without stream addresses (the device asks for them once the PIN is entered).
    const ov = this.overrides;
    const locked = ov && ov.hasLocks ? (it) => ov.isLocked(it, (k) => this.get(k)) : null;
    // The same film or series in several copies this profile can see (its language, multi-language, unlabelled):
    // list it once — the copy in the profile's own language.
    const allowed = new Set(f.langs || []);
    const rank = (it) => ((it.lg || []).some((l) => allowed.has(l)) ? 0 : (it.lg || []).includes('mul') ? 1 : 2);
    const groups = new Map();
    // (Worked out once for a version, not again for each profile's copy of it: names as keys, and TMDB's entries.)
    let F = this._folds;
    if (!F || F.items !== items || F.version !== this.version) {
      F = { items, version: this.version, keys: [], ids: new Map() };
      for (let i = 0; i < items.length; i++) {
        if ((i & 4095) === 0) yield;
        const it = items[i];
        F.keys.push(it.t === 'movie' || it.t === 'show' ? it.t + ':' + norm(stripYear(it.n)) + ':' + (it.y || '') : '');
      }
      if (F.version === this.version) this._folds = F;
    }
    const foldId = this.foldId && ((it) => { let id = F.ids.get(it); if (id === undefined) F.ids.set(it, (id = this.foldId(it))); return id; });
    for (let i = 0; i < items.length; i++) {
      if ((i & 16383) === 0) yield;
      const it = items[i];
      if (it.t !== 'movie' && it.t !== 'show') continue;
      if (!f.test(it)) continue;
      let gk = F.keys[i];
      // The per-profile view also folds language variants by name and year.
      const byName = groups.get(gk);
      if (byName && movieId(it) && otherMovie(byName.find(movieId), it)) gk += ':t' + it.tmdb;
      const g = groups.get(gk);
      if (!g) groups.set(gk, [it]); else g.push(it);
    }
    yield;
    // Copies that are surely one TMDB entry under different names ("L'Étrange Noël de monsieur Jack" and "The Nightmare
    // Before Christmas" in another language): one group too (foldId, from the server).
    if (foldId) {
      const byId = new Map();
      let n = 0;
      for (const [gk, g] of groups) {
        if ((++n & 4095) === 0) yield; // (each title's name against TMDB's: a fifth of a second for them all)
        let id = '';
        for (const it of g) { id = foldId(it); if (id) break; }
        if (!id) continue;
        const other = byId.get(id);
        if (other && otherMovie(groups.get(other).find(movieId), g.find(movieId))) continue;
        if (other && other !== gk) { const og = groups.get(other); if (og) { for (const it of g) og.push(it); groups.delete(gk); } } else byId.set(id, gk);
      }
      yield;
    }
    const lead = new Map(); // item → the copies folded into it
    const folded = new Set();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => rank(a) - rank(b));
      lead.set(g[0], g.slice(1));
      for (const x of g.slice(1)) folded.add(x);
    }
    for (let i = 0; i < items.length; i++) {
      if ((i & 4095) === 0) yield;
      const it = items[i];
      if (it.t === 'episode') continue;
      if (folded.has(it) || !f.test(it)) continue;
      if (it.t === 'show') showOk.set(it.k, true);
      const o = Catalog.compact(it);
      if (locked && locked(it)) Catalog.lockedOut(o);
      const extra = lead.get(it);
      if (extra) {
        // (Only display details are borrowed: playback backups stay the item's own, which the server knows.)
        for (const x of extra) {
          const cx = Catalog.compact(x);
          for (const k of ['i', 'gn', 'y', 'r', 'c', 'bd', 'sc', 'pp']) if (o[k] === undefined && cx[k] !== undefined) o[k] = cx[k];
        }
      }
      out.push(o);
    }
    for (let i = 0; i < items.length; i++) {
      if ((i & 16383) === 0) yield;
      const it = items[i];
      if (it.t === 'episode' && showOk.has(it.sk)) { const o = Catalog.compact(it); if (locked && locked(it)) Catalog.lockedOut(o); out.push(o); }
    }
    return out;
  }

  // ------------------------------------------------------------ series episodes (lazy for Xtream)
  async episodes(showKey, maxAge) {
    const show = this.get(showKey);
    if (!show) return [];
    const out = (this.shows.get(showKey) || []).map((k) => this.get(k)).filter(Boolean);
    // Every copy of the series (other providers, or the same one listing it twice): the first is asked first and
    // its episodes play first; the others add backup copies of the same episodes and any seasons it doesn't have.
    const sources = (show.xts || (show.xt ? [show.xt] : [])).filter((x) => x && x.kind === 'series');
    // (Once one copy has answered, the others get a little longer, not as long as the slowest provider takes — a
    // series on eight lists waited for all eight before the player knew the next episode. A copy left out this time
    // is in the next answer: lists.xtSeries keeps what it read.)
    let answered;
    const firstIn = new Promise((ok) => { answered = ok; });
    const ask = (x) => this.lists.xtSeries(x.l, x.id, maxAge).then((data) => { answered(); return { x, data }; }, (err) => ({ x, err }));
    const late = (x) => firstIn.then(() => new Promise((ok) => setTimeout(() => ok({ x, err: new Error('slow'), late: true }), 2500).unref()));
    const got = await Promise.all(sources.map((x) => (sources.length > 1 ? Promise.race([ask(x), late(x)]) : ask(x))));
    if (got.length && got.every((g) => g.err) && !out.length) throw (got.find((g) => !g.late) || got[0]).err;
    for (const { x, data } of got) {
      if (!data) continue;
      if (data.info) {
        const had = { ...show };
        if (!show.plot && data.info.plot) show.plot = data.info.plot;
        if (!show.cast && data.info.cast) show.cast = data.info.cast;
        if (!show.dir && data.info.director) show.dir = data.info.director;
        if (!show.gn && data.info.genre) show.gn = genresOf(data.info.genre);
        if (!show.bd && data.info.backdrop_path) show.bd = Array.isArray(data.info.backdrop_path) ? data.info.backdrop_path[0] : data.info.backdrop_path;
        if (!show.tr && data.info.youtube_trailer) show.tr = data.info.youtube_trailer;
        if (!show.tmdb && data.info.tmdb_id) show.tmdb = String(data.info.tmdb_id);
        learnt(show, had);
      }
      for (const ep of data.episodes) {
        // (Episodes with no number — all 0 in a season — are each their own: told apart by the list's id for them,
        // not folded into one with the others as its backups, which then played instead.)
        const noNum = !ep.episode;
        // (3.0.9: a remake's have its year, as its own key does: the same key as the first series' episode, either one played the other's.)
        const epKey = keyOf(`E:${norm(show.n)}:${ep.season}:${ep.episode}:${show.lg[0] || ''}` + (show._yk ? `:y${show._yk}` : '') + (noNum ? `:${x.l}:${ep.id != null && ep.id !== '' ? ep.id : ep.url}` : ''));
        let ex = noNum ? out.find((e) => e.k === epKey)
          : out.find((e) => e.s === ep.season && e.e === ep.episode);
        // (An episode made on an earlier read is kept as it is and only added to: which copy is the main one and the
        // order of its backups must not change between reads — a player holding "backup 2" would get another copy,
        // or the main one, when a slow provider was left out of this answer.)
        if (!ex) {
          const prior = this.extra.get(epKey);
          if (prior && prior.t === 'episode' && prior.sk === show.k) { ex = prior; out.push(prior); this.byKey.set(prior.k, prior); }
        }
        if (ex) {
          if (ex.u !== ep.url && !(ex.alts || []).some((a) => a.u === ep.url)) {
            // (This list's copy has a new address — a changed login, another file: it takes its old place rather
            // than being added as one more copy beside an address that no longer works.)
            const mine = (ex.alts || []).filter((a) => a.l === x.l);
            const single = sources.filter((y) => y.l === x.l).length === 1;
            if (single && ex.src === x.l && ex.xt && ex.xt.kind === 'episode' && !mine.length) { ex.u = ep.url; ex.xt = { l: x.l, kind: 'episode', id: ep.id }; if (ep.cx) ex.cx = ep.cx; else delete ex.cx; }
            else if (single && mine.length === 1 && ex.src !== x.l) { mine[0].u = ep.url; if (ep.cx) mine[0].cx = ep.cx; else delete mine[0].cx; }
            else (ex.alts || (ex.alts = [])).push(ep.cx ? { u: ep.url, l: x.l, cx: ep.cx } : { u: ep.url, l: x.l });
          } else if (ex.u === ep.url && ep.cx && !ex.cx) ex.cx = ep.cx;
          continue;
        }
        const title = cleanEpTitle(ep.title, show.n);
        const k = epKey;
        const e = {
          k, t: 'episode', n: `${show.n} S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}${title ? ' ' + title : ''}`,
          g: show.g, lg: show.lg, logo: ep.img || show.logo, u: ep.url, src: x.l, sk: show.k, show: show.n, s: ep.season, e: ep.episode, et: title,
          d: ep.duration || 0, plot: ep.plot || '', adult: show.adult, kids: show.kids, xt: { l: x.l, kind: 'episode', id: ep.id },
        };
        if (ep.cx) e.cx = ep.cx;
        if (ep.rating) e.r = ep.rating;
        this.extra.set(k, e);
        this.byKey.set(k, e);
        out.push(e);
      }
    }
    out.sort((a, b) => a.s - b.s || a.e - b.e);
    if (sources.length && out.length && this.onEpisodes) { try { this.onEpisodes(show, [norm(show.n), show.lg[0] || '', show._yk || 0], out, show._on); } catch (e) { console.error('Episode names:', e); } }
    return out;
  }

  /**
   * What a series' episodes were last named by (d.m: series key → [name, language]) goes along when the series has another
   * key now: kept beside that one's own (d.also), until its episodes are read. (3.0.10: "Heroes (Complete Series)" is
   * "Heroes" now, and put with the other list's: its own watched episodes went by a name nobody knew any more, and were lost.)
   */
  static seriesMoved(d, renamed, has) {
    let n = 0;
    const also = d.also || (d.also = {});
    for (const k of new Set([...Object.keys(d.m), ...Object.keys(also)])) {
      const to = renamed.get(k);
      if (!to || to === k || has(k)) continue;
      const l = (Object.hasOwn(also, k) ? also[k] : []).concat(d.m[k] ? [d.m[k]] : []);
      also[to] = (Object.hasOwn(also, to) ? also[to] : []).concat(l).slice(-20);
      delete also[k]; delete d.m[k];
      n++;
    }
    return n;
  }

  /**
   * A provider's episodes are known by their series' name and language, and TMDB (or someone correcting its match)
   * changes those: which key each of these had when they were `was` ([name, language], as given to onEpisodes) and
   * which it has now. → Map(old → new) (3.0.9)
   */
  static episodeKeysMoved(eps, was, now) {
    const map = new Map();
    for (const e of eps) {
      if (!e.xt || e.xt.kind !== 'episode') continue; // (a playlist's: moved with the rest at each build — see renamed)
      const key = (w) => keyOf(`E:${w[0]}:${e.s}:${e.e}:${w[1]}` + (w[2] ? `:y${w[2]}` : '') + (!e.e ? `:${e.src}:${e.xt.id != null && e.xt.id !== '' ? e.xt.id : e.u}` : ''));
      const old = key(was);
      if (old !== e.k && key(now) === e.k) map.set(old, e.k);
    }
    return map;
  }

  /** Details for one item (plot, cast…), filling in from Xtream when the playlist has none. */
  async details(key) {
    const it = this.get(key);
    if (!it) return null;
    if (it.t === 'movie' && it.xt && !it._vodLoaded) {
      try {
        const info = await this.lists.xtVod(it.xt.l, it.xt.id);
        it._vodLoaded = true;
        const had = { ...it };
        if (info) {
          if (!it.plot && (info.plot || info.description)) it.plot = info.plot || info.description;
          if (!it.cast && (info.cast || info.actors)) it.cast = info.cast || info.actors;
          if (!it.dir && info.director) it.dir = info.director;
          if (!it.gn && info.genre) it.gn = genresOf(info.genre);
          if (!it.bd && info.backdrop_path) it.bd = Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path;
          if (!it.tr && info.youtube_trailer) it.tr = info.youtube_trailer;
          if (!it.tmdb && info.tmdb_id) it.tmdb = String(info.tmdb_id);
          // (Some providers send minutes in duration_secs — "78" with a runtime of 78: see copyfit.lengthOf. Taken as
          // seconds, a film ran 78 s: a custom channel's slot for it, lib/mychannels.js, was over in a minute.)
          if (!it.d && info.duration_secs) { const s = parseInt(info.duration_secs, 10) || 0, run = parseInt(info.runtime, 10) || 0; it.d = s > 0 && s < 400 && run && Math.abs(s - run) <= 2 ? run * 60 : s; }
          if (!it.c && (info.mpaa_rating || info.age)) it.c = info.mpaa_rating || info.age;
          if (!it.y && info.releasedate) it.y = parseInt(info.releasedate, 10) || 0;
          learnt(it, had);
        }
      } catch {}
    }
    return it;
  }

  /** Items whose title matches (for TMDB recommendations). */
  findTitle(title, year, id) {
    if (!this.titleIndex) this.titleIndex = Catalog.titleIndexOf(this.items);
    let ks = this.titleIndex.get(norm(stripYear(title))) || [];
    // TMDB's own id given (its "people also liked" lists): a title here known to be another TMDB entry, or from a year
    // well apart, is another film of the same name — "Dune" (2021) isn't the "Dune" (1984) TMDB suggested.
    if (id) {
      ks = ks.filter((k) => {
        const it = this.get(k);
        if (!it) return false;
        if (it.tmdb && it.tmdb !== '0') return String(it.tmdb) === String(id); // ("0": providers' way of saying none)
        return !year || !it.y || Math.abs(it.y - year) <= 1;
      });
    }
    if (!year || ks.length < 2) return ks;
    const exact = ks.filter((k) => { const it = this.get(k); return it && (!it.y || Math.abs(it.y - year) <= 1); });
    return exact.length ? exact : ks;
  }
}

module.exports = { Catalog, packItems, norm, keyOf, certLevel, cleanTitle, stripYear, yearOf, genresOf, ADULT, KIDS, isAdult, cleanEpTitle };
