'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { uid, isUrl, log, HttpError, background } = require('./util');
const { scrub } = require('./errors'); // (ffmpeg's own words name the stream's address: not into the log as they are)
const { picKind } = require('./picsubs');
const { TextSubs } = require('./textsubs');

const IDLE_MS = 45000;
const THUMBS_BYTES = 256 * 1024 * 1024; // pictures kept for previews and artwork (a 240-wide preview is ~8 KB)

// (3.0.10: a film's conversion keeps every piece it has made, and a copied one comes as fast as the provider sends: a
// 60 GB film filled the disk. ffmpeg then goes on to the film's end, writing empty pieces and an empty list, and nothing
// else the server keeps can be saved. Below LOW a film far ahead of what's watched waits; below NONE none is started.)
const LOW = 2e9, NONE = 300e6;
const HOLD = 45, GO_ON = 20; // pieces ahead (of 4 s): held from so many, and going on again from so few

// Quality ladder for converted streams (height, video kbit/s).
const LADDER = { 2160: 16000, 1440: 9000, 1080: 6000, 720: 3000, 480: 1400, 360: 800, 240: 450 };

/**
 * Wraps ffmpeg/ffprobe: probing, thumbnails, subtitles, MP4 downloads and on-the-fly HLS sessions that
 * remux or transcode anything a browser can't play (MKV, AVI, WMV, HEVC, AV1, MPEG-2, AC-3/DTS audio, RTMP/RTSP/UDP…).
 */
/** ffmpeg's last words, said plainly (the full text stays in the server log). */
/** The HTTP status the provider answered ffmpeg with (0: none in its words). */
function ffmpegHttpStatus(stderr) {
  const t = String(stderr || '');
  const http = t.match(/Server returned (\d{3})[^\n]*|HTTP error (\d{3})/i);
  if (http) return +(http[1] || http[2]);
  // (Other codes are only named by their kind: "Server returned 4XX Client Error, but not one of 40{0,1,3,4}".)
  const kind = t.match(/Server returned ([45])XX/i);
  return kind ? +kind[1] * 100 : /404 Not Found/i.test(t) ? 404 : /403 Forbidden/i.test(t) ? 403 : 0;
}

// (…or it hung up as it was asked, sending nothing: "Error opening input files: End of file" was shown to viewers as it
// is, the same stream then asked for again to convert the picture.)
const CONNECT_ERR = /Connection refused|Connection timed out|timed out|Network is unreachable|Name or service not known|Failed to resolve|Connection reset by peer|Error opening input[^\n]*: (?:End of file|Input\/output error)/i;

/** Did the provider refuse or not answer (an HTTP status, or no connection at all)? Starting again won't help then. */
function providerFailed(stderr) { return !!ffmpegHttpStatus(stderr) || CONNECT_ERR.test(String(stderr || '')); }

/** A live address ffmpeg would study for longer than it needs (not FLV: its sound or picture may only turn up later). */
function slowLook(input) { return isUrl(input) && !/\.flv(?:[?#]|$)/i.test(input); }

/**
 * Is what a look inside found still good? For 10 minutes; a provider's film or episode (it has a length) for 6 hours:
 * the file doesn't change while it's watched, and each jump in a converted film after its first 10 minutes looked
 * inside again — a second connection to the provider, and on an account of one the look and 1.5 s more to wait (3.0.9).
 */
function lookFresh(input, hit) { return !!hit && Date.now() - hit.t < (isUrl(input) && hit.p && hit.p.duration > 0 ? 6 * 3600e3 : 600e3); }

/** ffmpeg failed because of the hardware encoder itself (its own words only; addresses left out). */
function hwEncoderFailed(stderr) {
  const t = String(stderr || '').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '');
  if (!t || providerFailed(t)) return false;
  return /vaapi|qsv|nvenc|cuda|videotoolbox|hwupload|hwaccel|hw_frames|hwdevice|AVHWDeviceContext|Device creation failed|\/dev\/dri|renderD|libva|Impossible to convert|Function not implemented/i.test(t);
}

/** The status a failed start answers with: 404 and 403 as the provider said (401 → 403: a 401 means "signed out" to the page), else 502. */
function sessionStatus(stderr) {
  const st = ffmpegHttpStatus(stderr);
  return st === 404 ? 404 : st === 401 || st === 403 ? 403 : 502;
}

function friendlyFfmpegError(stderr, code) {
  const t = String(stderr || '');
  const st = ffmpegHttpStatus(t);
  if (st === 404) return 'The provider says this stream doesn’t exist (404). It may have been removed — try again later or pick another source.';
  if (st === 401 || st === 403) return `The provider refused this stream (${st}). The account may be in use on another device, or expired.`;
  if (st === 429) return 'The provider is limiting connections right now (429). Wait a moment and try again.';
  if (st >= 500) return `The provider’s server had a problem (${st}). Try again in a moment.`;
  // (A 4xx ffmpeg names only by its kind — 405, 451, 458…: it came out as "Server returned 4XX Client Error, but not one
  // of 40{0,1,3,4}".)
  if (st >= 400) return 'The provider refused this stream (4xx). The account may be in use on another device, or this copy is down.';
  if (CONNECT_ERR.test(t)) return 'Couldn’t reach the provider’s server. Try again in a moment.';
  if (/Invalid data found when processing input/i.test(t)) return 'The provider sent something that isn’t a playable video.';
  const last = t.trim().split('\n').slice(-2).join(' ').replace(/\[[^\]]*@ 0x[0-9a-f]+\]\s*/gi, '').replace(/https?:\/\/\S+/g, '(stream address)').slice(0, 240);
  return `Couldn’t play this stream: ${last || `the converter stopped (code ${code})`}`;
}

const HW_ENC = { vaapi: 'h264_vaapi', nvenc: 'h264_nvenc', qsv: 'h264_qsv', videotoolbox: 'h264_videotoolbox' };
const videoRate = (height) => LADDER[Object.keys(LADDER).map(Number).sort((a, b) => a - b).find((h) => h >= height) || 1080] || 6000;
const hwVideo = (hw, kbps) => ['-c:v', HW_ENC[hw], '-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.3)}k`, '-bufsize', `${kbps * 2}k`];

/**
 * Where conversions write their pieces (3.0.4). In Docker, the container's own disk: the data folder is often a folder
 * of the computer shared into the container (Docker Desktop on Windows and macOS), where each file operation takes a
 * millisecond or more instead of a hundredth of one — and a few conversions writing there slowed everything else the
 * server read and wrote, which held it up for seconds at a time. Elsewhere (no Docker: the data folder is on this
 * computer's own disk; a system temp folder may be in memory) it stays in the data folder. CONVERT_TMP chooses another.
 * Only a temp folder with room (2 GB) is used.
 */
function convTmpDir(dataDir) {
  const own = path.join(dataDir, 'tmp');
  if (process.env.CONVERT_TMP) return path.resolve(process.env.CONVERT_TMP);
  let docker = false;
  try { docker = fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv'); } catch {} // (Docker; Podman)
  if (!docker) return own;
  const dir = path.join(require('os').tmpdir(), 'superstation-conv');
  try {
    const st = fs.statfsSync ? fs.statfsSync(require('os').tmpdir()) : null;
    if (st && st.bavail * st.bsize < 2 * 1024 ** 3) return own;
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return dir;
  } catch { return own; }
}

/**
 * A sound track that is talk about the film, or tells what's to be seen for who can't see it: never the one that starts
 * by itself. (3.0.10: a Spanish film whose only English track was the director's commentary started with that, for an
 * English viewer; so did one with its audio description first.)
 */
const SIDE_SOUND = /comment|kommentar|comentari|descri|audiodes|h[öo]rfilm|visually impaired|\bAD\b|isolated score/i;
const sideSound = (title, d) => !!(d && (d.comment || d.visual_impaired || d.descriptions)) || SIDE_SOUND.test(title || '');

class Media {
  constructor(cfg, dataDir, getSettings) {
    this.cfg = cfg;
    this.ffmpegBin = cfg.ffmpeg;
    this.ffprobeBin = cfg.ffprobe;
    this.getSettings = getSettings;
    this.available = false;
    this.probeAvailable = false;
    this.version = '';
    this.major = 0;
    this.encoders = new Set();
    this.sessions = new Map();
    this.tmpDir = convTmpDir(dataDir);
    this.cacheDir = path.join(dataDir, 'cache');
    this.probeCache = new Map();
    this._probing = new Map(); // looks inside a file that are running now, by the same key
    this._frames = new Map(); // pictures being taken now, by their cache file: { promise, proc, waiters, keep }
    this._frameGroups = new Map(); // pictures being taken now, by provider list (frame's group): how many
    this._partN = 0;
    this.filters = new Set(); // this ffmpeg's filters (detect)
    this.noDecode = new Set(); // formats this ffmpeg names but can't decode (detect)
    this.hwFailed = false;
    this.hwCheck = null; // { want, ok, why, at } — the last test of the chosen hardware encoder
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    // (Pieces left in the data folder by versions before 3.0.4.)
    if (this.tmpDir !== path.join(dataDir, 'tmp')) { try { fs.rmSync(path.join(dataDir, 'tmp'), { recursive: true, force: true }); } catch {} }
    fs.mkdirSync(path.join(this.cacheDir, 'thumbs'), { recursive: true });
    fs.mkdirSync(path.join(this.cacheDir, 'subs'), { recursive: true });
    this.textSubs = new TextSubs(this, path.join(this.cacheDir, 'subs'));
    this._leftAt = new Map(); // a live conversion and who watched it → when they left it (_join)
    this._reaper = setInterval(() => this._reap(), 10000);
    this._reaper.unref();
    this._roomer = setInterval(() => this._keepRoom().catch(() => {}), 2000);
    this._roomer.unref();
    // Seek-bar previews and artwork pictures are kept on disk; without this the folder only ever grew.
    this._thumbPruner = setTimeout(() => this._pruneThumbs(), 60e3);
    this._thumbPruner.unref();
    this._thumbPrunerEvery = setInterval(() => this._pruneThumbs(), 6 * 3600e3);
    this._thumbPrunerEvery.unref();
  }

  /**
   * Keeps cache/thumbs under max bytes, oldest pictures first, and clears parts left by pictures cut off (a crash,
   * a restart). Asynchronous: the folder can hold tens of thousands of pictures, and the server mustn't stop for it.
   */
  async _pruneThumbs(max = THUMBS_BYTES) {
    if (this._pruningThumbs) return;
    this._pruningThumbs = true;
    try {
      const dir = path.join(this.cacheDir, 'thumbs');
      let names;
      try { names = await fs.promises.readdir(dir); } catch { return; }
      const now = Date.now(), files = [];
      for (const n of names) {
        const full = path.join(dir, n);
        let st;
        try { st = await fs.promises.stat(full); } catch { continue; }
        if (!st.isFile()) continue;
        if (n.endsWith('.part')) { if (now - st.mtimeMs > 3600e3) fs.rm(full, { force: true }, () => {}); continue; }
        files.push({ full, size: st.size, at: st.mtimeMs });
      }
      let total = 0;
      for (const f of files.sort((a, b) => b.at - a.at)) {
        total += f.size;
        if (total > max) await fs.promises.rm(f.full, { force: true }).catch(() => {});
      }
    } finally { this._pruningThumbs = false; }
  }

  /**
   * What the ffmpeg here is and can do. (3.0.10: one that doesn't answer within its 10 seconds isn't one that's missing.
   * A computer busy with starting — after an update, everything else on it starting too — took 12, and the server then
   * said it had no ffmpeg until it was started again: no Dolby channel, no MKV film, nothing on a PlayStation. It's taken
   * as there, and asked again in the background with more time; onDetected() hears what it found.)
   */
  detect(wait = this.detectWait || 10000, again = 0) {
    let slow = false;
    const run = (bin, args) => new Promise((resolve) => {
      execFile(bin, args, { timeout: wait, maxBuffer: 4 << 20 }, (err, out) => {
        // (Not there, or not a program: that's for good. Stopped at its time, or the computer had no room for it: not.)
        const late = !!err && (err.killed || /^(EAGAIN|ENOMEM|EMFILE|ENFILE)$/.test(err.code));
        if (late) slow = true;
        resolve(err ? (late ? '' : null) : String(out));
      });
    });
    return Promise.all([run(this.ffmpegBin, ['-version']), run(this.ffprobeBin, ['-version']), run(this.ffmpegBin, ['-hide_banner', '-encoders']),
      run(this.ffmpegBin, ['-hide_banner', '-filters']), run(this.ffmpegBin, ['-hide_banner', '-codecs'])]).then(([f, p, enc, fil, cod]) => {
      // What this ffmpeg can do beyond the basics: its filters (HDR → SDR needs zscale and tonemap), and the formats
      // it knows by name but can't decode (AC-4 sound, say) — those are left out rather than failing the whole stream.
      // (3.0.11: ffmpeg 8 lists a filter with two marks before its name, not three. None was seen there, so interlaced
      // channels were converted with their comb lines, and HDR films with washed-out colours.)
      this.filters = new Set();
      for (const line of String(fil || '').split('\n')) { const m = line.match(/^\s*[T.][S.][C.]?\s+([a-z0-9_]+)\s/i); if (m) this.filters.add(m[1]); }
      this.noDecode = new Set();
      for (const line of String(cod || '').split('\n')) { const m = line.match(/^\s*([D.])[E.][VAS][I.][L.][S.]\s+([a-z0-9_]+)\s/); if (m && m[1] === '.') this.noDecode.add(m[2]); }
      this.available = f !== null;
      this.probeAvailable = p !== null;
      if (f) {
        const m = f.match(/ffmpeg version (\S+)/);
        this.version = m ? m[1] : 'unknown';
        const n = this.version.match(/(\d+)\./);
        this.major = n ? parseInt(n[1], 10) : 0;
        if (!this.major && /^n?\d{4}|git|N-/.test(this.version)) this.major = 99;
      }
      for (const line of String(enc || '').split('\n')) { const m = line.match(/^\s*V\S*\s+(\S+)/); if (m) this.encoders.add(m[1]); }
      if (slow && again < 5) {
        log('ffmpeg is slow to answer (the computer is busy): asking it again');
        const t = setTimeout(() => { this.detect(wait * 6, again + 1).then(() => { if (this.onDetected) this.onDetected(); }).catch(() => {}); }, wait / 2);
        t.unref();
      }
      return { slow, ffmpeg: this.available, ffprobe: this.probeAvailable, version: this.version };
    });
  }

  requireFfmpeg() {
    if (!this.available) throw new HttpError(501, 'This needs ffmpeg, which the server couldn’t find. Install ffmpeg (the Docker image includes it) and restart.');
  }

  get hwWant() { return (this.getSettings().hwaccel || this.cfg.hwaccel || '').toLowerCase(); }

  get hw() {
    const want = this.hwWant;
    if (!want || this.hwFailed) return '';
    if (this.hwCheck && this.hwCheck.want === want && !this.hwCheck.ok) return '';
    const enc = HW_ENC[want];
    return enc && this.encoders.has(enc) ? want : '';
  }

  /**
   * Try the chosen hardware encoder on a half-second test picture, so a viewer never waits on one that can't work.
   * Runs when the server starts and whenever the setting changes. The answer (and why, in plain words) is shown in Admin.
   */
  testHw() {
    const want = this.hwWant;
    const done = (ok, why) => { this.hwCheck = { want, ok, why: why || '', at: Date.now() }; if (!ok) log(`Hardware encoder ${want} isn't usable: ${why} Converting with software instead.`); return this.hwCheck; };
    if (!want) { this.hwCheck = null; return Promise.resolve(null); }
    const enc = HW_ENC[want];
    if (!this.available) return Promise.resolve(done(false, 'ffmpeg isn’t installed.'));
    if (!enc || !this.encoders.has(enc)) return Promise.resolve(done(false, `This ffmpeg wasn’t built with ${enc || want}.`));
    if (want === 'vaapi' && !fs.existsSync(this.cfg.vaapiDevice)) {
      return Promise.resolve(done(false, `There’s no graphics device at ${this.cfg.vaapiDevice} inside the container. On Linux, pass it in (devices: /dev/dri:/dev/dri in docker-compose.yml). Docker Desktop on Windows or Mac can’t pass Intel or AMD graphics through, so choose None there.`));
    }
    const a = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (want === 'vaapi') a.push('-vaapi_device', this.cfg.vaapiDevice);
    a.push('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-t', '0.5');
    a.push('-vf', want === 'vaapi' ? 'format=nv12,hwupload' : want === 'qsv' ? 'format=nv12' : 'format=yuv420p', '-c:v', enc, '-f', 'null', '-');
    return new Promise((resolve) => {
      execFile(this.ffmpegBin, a, { timeout: 20000, maxBuffer: 1 << 20 }, (err, out, errOut) => {
        if (this.hwWant !== want) return resolve(this.hwCheck); // the setting changed while this ran
        if (!err) return resolve(done(true));
        const said = String(errOut || err.message || '').split('\n').map((x) => x.replace(/^\[[^\]]*\]\s*/, '').trim()).filter(Boolean).slice(0, 2).join(' ').slice(0, 240);
        const hint = want === 'nvenc' ? ' The container needs the graphics card (gpus: all in docker-compose.yml), NVIDIA’s container support, and an image based on Debian or Ubuntu rather than Alpine.'
          : want === 'qsv' ? ' Quick Sync needs an Intel chip passed in through /dev/dri, which Docker Desktop on Windows or Mac can’t do.'
            : want === 'videotoolbox' ? ' VideoToolbox only works when the server runs straight on a Mac, not in Docker.'
              : ' The graphics driver inside the container may not support this chip.';
        resolve(done(false, `${enc} didn’t start (${said || 'no reason given'}).${hint}`));
      });
    });
  }

  _netArgs(input, { headers } = {}) {
    const a = [];
    if (isUrl(input)) {
      const h = { ...(headers || {}) };
      a.push('-user_agent', h['User-Agent'] || this.getSettings().userAgent);
      delete h['User-Agent'];
      const lines = Object.entries(h).filter(([k, v]) => /^[A-Za-z0-9-]+$/.test(k) && !/[\r\n]/.test(String(v))).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      if (lines) a.push('-headers', lines);
    } else if (/^rtsps?:/i.test(input)) a.push('-rtsp_transport', 'tcp');
    return a;
  }

  _inputArgs(input, { headers, live, seek, readrate, hw }) {
    const a = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...this._netArgs(input, { headers })];
    if (isUrl(input)) a.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '10', '-rw_timeout', '20000000');
    if (/^(udp|rtp|srt):/i.test(input)) a.push('-analyzeduration', '3000000', '-probesize', '3000000');
    // (A live channel: ffmpeg studies the first 5 seconds of an MPEG-TS stream before it does anything, even when it has
    // known all about it since the first one — and a channel arrives no faster than it plays, so every converted start
    // waited for them. 2 seconds do: what isn't known by then is picked up as it comes, exactly as after 5 (3.0.9).)
    else if (live && slowLook(input)) a.push('-analyzeduration', '2000000');
    // (+genpts for files too: an AVI — and other files that carry no picture timestamps — can't be copied without,
    // "first pts and dts value must be set", and it changes nothing for files that have them.)
    a.push('-fflags', live ? '+genpts+discardcorrupt' : '+genpts');
    if (hw === 'vaapi') a.push('-vaapi_device', this.cfg.vaapiDevice);
    if (seek > 0) a.push('-ss', String(seek));
    if (readrate && !live && this.major >= 5) a.push('-readrate', String(readrate));
    a.push('-i', input);
    return a;
  }

  /** Stream details: codecs, size, duration, and every audio/subtitle track. Cached for 10 minutes (see lookFresh). */
  /** Would probe() answer from its cache (no new connection)? */
  probeCached(input, headers = {}) {
    const hit = this.probeCache.get(input + '|' + JSON.stringify(headers || {}));
    return lookFresh(input, hit);
  }

  /**
   * What was found inside a channel earlier today, taken as still so (up to 6 hours after it was looked at; null when
   * there's nothing). For an account that allows one connection, where a look and the pause after it come before the
   * start each time (3.0.9): the conversion is made by this, and its first piece then shows whether it was right
   * (sameInside) — a channel that has changed since is looked at properly.
   */
  recall(input, headers = {}) {
    const hit = this.probeCache.get(input + '|' + JSON.stringify(headers || {}));
    if (!hit || !hit.p.vcodec || !hit.p.height || Date.now() - (hit.first || hit.t) > 6 * 3600e3) return null;
    hit.first = hit.first || hit.t;
    hit.t = Date.now();
    return hit.p;
  }
  forgetLook(input, headers = {}) { this.probeCache.delete(input + '|' + JSON.stringify(headers || {})); }
  /** Is the first piece of a conversion made by an earlier look what it should be: the picture copied the same kind, its sound there? */
  async sameInside(p, s, audioOnly) {
    const x = await this._probe(this._firstPiece(s, s.seg === 'fmp4'), { timeout: 4000 }, null);
    if (!x) return false;
    if (p.audio && p.audio.length && !s.noAudio && !x.acodec) return false;
    return audioOnly || (s.transcode ? !!x.vcodec : x.vcodec === p.vcodec && x.pixfmt === p.pixfmt);
  }
  /** What ffprobe opens to read a conversion's first piece. */
  _firstPiece(s, fmp4) { return fmp4 ? `concat:${path.join(s.dir, 'init.mp4')}|${path.join(s.dir, 'seg00000.m4s')}` : path.join(s.dir, 'seg00000.ts'); }

  probe(input, opts = {}) {
    if (!this.probeAvailable) return Promise.resolve(null);
    const ck = input + '|' + JSON.stringify(opts.headers || {});
    const hit = this.probeCache.get(ck);
    if (lookFresh(input, hit)) return Promise.resolve(hit.p);
    // (Being looked at right now — the warm-up a title's page asked for, or another viewer: wait for that look
    // instead of opening a second connection to the provider.)
    const going = this._probing.get(ck);
    if (going) return this._waitLook(going, opts.signal);
    // (3.0.9: opts.live — a channel is looked at for 3 seconds of it rather than 5 or more, which nearly always say
    // everything; when its picture hadn't come by then, it's looked at once more for as long as before — after
    // opts.again ms, for an account that must let go of the first — or not (opts.once): the first piece of the copy that's
    // being made says it (lookAtPiece), or — 'sdr' — it's converted whatever it is, and only HDR would change how.)
    const look = { n: 0, keep: false, stopped: false, proc: null, p: null };
    // (opts.hold: counted among the connections held beside whoever watches, or refused by it: lib/held.js. 3.0.10)
    const quit = () => { look.stopped = true; look.end(); try { look.proc.kill('SIGKILL'); } catch {} };
    let free = null;
    if (opts.hold) { try { free = opts.hold(quit); } catch (e) { return Promise.reject(e); } }
    const o = { ...opts, look };
    const pr = look.p = !(opts.live && slowLook(input)) ? this._probe(input, o, ck)
      : this._probe(input, { ...o, quick: true }, ck).then(async (p) => {
        if (!p || !p.vcodec || p.height || look.stopped || opts.once === true || (opts.once === 'sdr' && !/^(hevc|h265|av1|vp9)$/.test(p.vcodec))) return p;
        if (opts.again) await new Promise((ok) => setTimeout(ok, opts.again));
        return (await this._probe(input, o, ck)) || p;
      });
    this._probing.set(ck, look);
    const done = () => { if (this._probing.get(ck) === look) this._probing.delete(ck); };
    look.end = done;
    pr.then(done, done);
    if (free) pr.then(free, free);
    return this._waitLook(look, opts.signal);
  }

  /** opts.signal: whoever asked has gone (3.0.9). A look nobody waits for any more is stopped: it holds a provider connection. */
  _waitLook(look, signal) {
    if (!signal) { look.keep = true; return look.p; }
    look.n++;
    const gone = () => {
      if (--look.n > 0 || look.keep || look.stopped) return;
      look.stopped = true;
      look.end(); // (asked for again after this: a fresh look)
      try { look.proc.kill('SIGKILL'); } catch {}
    };
    if (signal.aborted) gone(); else signal.addEventListener('abort', gone, { once: true });
    look.p.finally(() => signal.removeEventListener('abort', gone)).catch(() => {});
    return look.p;
  }

  /** What a short look at a channel didn't get to see of its picture, from the first piece of the copy being made of it. */
  async lookAtPiece(p, s, input, headers = {}) {
    const x = await this._probe(path.join(s.dir, 'seg00000.ts'), { timeout: 4000 }, null);
    if (!x || x.vcodec !== p.vcodec || !x.height) return p;
    const all = { ...p, width: x.width, height: x.height, pixfmt: x.pixfmt, vprofile: x.vprofile, field: x.field, transfer: x.transfer };
    this.probeCache.set(input + '|' + JSON.stringify(headers || {}), { p: all, t: Date.now() });
    return all;
  }

  _probe(input, opts, ck) {
    const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters'];
    args.push(...this._netArgs(input, opts));
    if (isUrl(input)) args.push('-rw_timeout', '10000000');
    if (/^(udp|rtp|srt):/i.test(input)) args.push('-analyzeduration', '3000000', '-probesize', '3000000');
    else if (opts.quick) args.push('-analyzeduration', '3000000');
    args.push(input);
    if (opts.look && opts.look.stopped) return Promise.resolve(null);
    return new Promise((resolve) => {
      const proc = execFile(this.ffprobeBin, args, { timeout: opts.timeout || 20000, maxBuffer: 16 << 20 }, (err, out) => {
        if (err) return resolve(null);
        try {
          const j = JSON.parse(out);
          const st = j.streams || [];
          const v = st.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
          const audio = st.filter((s) => s.codec_type === 'audio');
          const subs = st.filter((s) => s.codec_type === 'subtitle');
          const tag = (s, k) => (s.tags && (s.tags[k] || s.tags[k.toUpperCase()])) || '';
          const p = {
            duration: parseFloat(j.format && j.format.duration) || 0,
            format: (j.format && j.format.format_name) || '',
            bitrate: parseInt(j.format && j.format.bit_rate, 10) || 0,
            vcodec: v ? v.codec_name : null,
            vprofile: v ? v.profile || '' : '',
            acodec: audio[0] ? audio[0].codec_name : null,
            width: v ? v.width : null,
            height: v ? v.height : null,
            pixfmt: v ? v.pix_fmt : null,
            // (For converting well: interlaced pictures are deinterlaced, HDR is brought down to ordinary colours.)
            field: v && v.field_order && !/progressive|unknown/.test(v.field_order) ? v.field_order : '',
            transfer: v ? v.color_transfer || '' : '',
            audioTracks: audio.length,
            audio: audio.map((s, i) => ({ i, lang: tag(s, 'language'), title: tag(s, 'title'), codec: s.codec_name, channels: s.channels || 0, prof: s.profile || '', def: !!(s.disposition && s.disposition.default), side: sideSound(tag(s, 'title'), s.disposition) })),
            subs: subs.map((s, i) => ({ i, lang: tag(s, 'language'), title: tag(s, 'title'), codec: s.codec_name, text: !/pgs|dvd_sub|dvb_sub|hdmv|xsub/.test(s.codec_name || ''), pic: picKind(s.codec_name), forced: !!(s.disposition && s.disposition.forced) })),
            chapters: (j.chapters || []).map((c) => ({ start: parseFloat(c.start_time) || 0, end: parseFloat(c.end_time) || 0, title: tag(c, 'title') })),
          };
          if (!ck || (opts.quick && p.vcodec && !p.height)) return resolve(p); // (looked at once more: see probe)
          this.probeCache.set(ck, { p, t: Date.now() });
          if (this.probeCache.size > 2000) this.probeCache.delete(this.probeCache.keys().next().value);
          resolve(p);
        } catch {
          resolve(null);
        }
      });
      if (opts.look) opts.look.proc = proc;
    });
  }

  /**
   * Does this need re-encoding for a device that can decode `codecs` (e.g. ['h264','hevc','av1','vp9'])?
   * caps — what else the device said about itself (web/js/player.js convCaps), all optional:
   *   fmp4: the codecs it plays from MP4 pieces (AV1 and VP9 can't travel in MPEG-TS, so they're only copied then);
   *   hevc10: false when its HEVC is 8-bit only; maxH: { codec: the tallest picture it decodes }.
   */
  needsVideoTranscode(p, codecs = ['h264'], caps = null) {
    if (!p || !p.vcodec) return false;
    const ok = new Set(codecs.map((c) => c.toLowerCase()));
    ok.add('h264');
    const name = { hevc: 'hevc', h265: 'hevc', av1: 'av1', vp9: 'vp9', h264: 'h264' }[p.vcodec];
    const pix = p.pixfmt || '';
    // (4:2:2, 4:4:4 and 12-bit pictures: no browser decodes those, whatever the format.)
    if (/422|444|12le|gbr/.test(pix)) return true;
    if (name === 'h264' && /10le/.test(pix)) return true; // Hi10P can't be decoded by browsers
    if (!name || !ok.has(name)) return true;
    // (Taller than the device decodes: a phone or stick whose decoder stops at 1080p gets it brought down.)
    const maxH = caps && caps.maxH && Number(caps.maxH[name]);
    if (maxH && p.height && Math.min(p.height, p.width || p.height) > maxH * 1.12) return true;
    if (name === 'hevc') return !!(caps && caps.hevc10 === false && /10le/.test(pix));
    // HLS in MPEG-TS pieces carries H.264 and HEVC; AV1 and VP9 only go in MP4 pieces, for a device that plays those.
    if (name === 'av1' || name === 'vp9') return !(caps && Array.isArray(caps.fmp4) && caps.fmp4.includes(name));
    return false;
  }

  /** The kind of HLS pieces a copy of this goes out in: MP4 for AV1 and VP9, and for HEVC when the device asks (Apple's own player). */
  segmentsFor(p, caps = null) {
    const name = p && { hevc: 'hevc', h265: 'hevc', av1: 'av1', vp9: 'vp9' }[p.vcodec];
    if (name === 'av1' || name === 'vp9') return 'fmp4';
    if (name === 'hevc' && caps && caps.hevcMp4 === true) return 'fmp4';
    return 'ts';
  }

  /** HDR (PQ or HLG) that this ffmpeg can bring down to ordinary colours when it re-encodes. */
  isHdr(p) { return !!this.hdrKind(p); }
  /** '' for ordinary video, else how the HDR is coded: 'smpte2084' (HDR10, Dolby Vision's base) or 'arib-std-b67' (HLG). */
  hdrKind(p) { const m = /smpte2084|arib-std-b67/.exec((p && p.transfer) || ''); return m ? m[0] : ''; }
  get canTonemap() { return !this.toneFailed && this.filters.has('zscale') && this.filters.has('tonemap') && this.filters.has('setparams'); }
  /** Can this ffmpeg decode it? (Only "no" for a format it names but has no decoder for; unknown names get tried.) */
  canDecode(codec) { return !!codec && codec !== 'none' && !this.noDecode.has(codec); }

  /**
   * Can this sound go out as it is? AAC in stereo or mono, of the kinds everything plays (3.0.10): it was made into AAC
   * again for every film whose picture was only copied, which was nearly all the work there was — and what the first
   * piece, after each jump too, waited for.
   */
  soundCopies(t) { return !!t && t.codec === 'aac' && (t.channels === 1 || t.channels === 2) && /^(LC|HE-AAC(v2)?)$/.test(t.prof || ''); }

  activeTranscodes() { return this._runs([...this.sessions.values()].filter((s) => s.transcode && !s.exited)); }
  /** How many ffmpegs these sessions are: viewers of one channel can share one (see _join). */
  _runs(list) { return new Set(list.map((s) => s.dir)).size; }

  /** A live conversion of this very stream going on (its look inside can be taken as still so: no connection for another). */
  running(input, headers = {}) { const of = input + '|' + JSON.stringify(headers || {}); return [...this.sessions.values()].some((s) => s.of === of && !s.exited && !s.dead); }
  /** Do others watch this conversion too? */
  sharedWith(s) { return [...this.sessions.values()].some((x) => x !== s && x.dir === s.dir); }

  /**
   * Somebody already watches this channel converted in just this way: the same pieces for both, one ffmpeg and one
   * connection to the provider instead of two (3.0.10; only watch parties shared). Each viewer has a session of their
   * own over it — their own name, idle time and what they fetched — and it runs until the last of them has gone.
   * Not one that has stopped growing (whoever left it is starting it again because of that), nor one that this same
   * profile is on, or left within the last minute, for that reason too. → the session, or null: start one.
   */
  async _join(key, { label, owner, ip, signal }) {
    const all = [...this.sessions.values()], main = all.find((s) => s.key === key && !s.exited && !s.dead && !s.cast);
    if (!main || all.some((s) => s.dir === main.dir && s.owner === owner) || Date.now() - (this._leftAt.get(key + '|' + owner) || 0) < 60e3) return null;
    if (main.isReady) {
      try { if (Date.now() - (await fs.promises.stat(path.join(main.dir, 'index.m3u8'))).mtimeMs > 8000) return null; } catch { return null; }
      if (this.sessions.get(main.id) !== main || main.exited || (signal && signal.aborted)) return null;
    }
    const s = Object.create(main.base || main); // (whether it goes on, its folder…: the first one's)
    const now = Date.now();
    Object.assign(s, { base: main.base || main, id: uid(), label, owner, ip, lastAccess: now, startedAt: now, asked: null, pinged: false, cast: false, own: false, apple: false, conn: '', at: 0 });
    this.sessions.set(s.id, s);
    const gone = () => this.stopSession(s.id);
    if (signal) signal.addEventListener('abort', gone, { once: true });
    try { await s.base.ready; } catch (e) {
      this.stopSession(s.id);
      if (e.status === 504 || providerFailed(e.stderr) || (signal && signal.aborted)) throw e; // (the provider said no: asked again at once, it says it again)
      return null;
    } finally { if (signal) signal.removeEventListener('abort', gone); }
    if (this.sessions.get(s.id) !== s) return null;
    s.lastAccess = Date.now();
    log(`Session ${s.id}: shares the conversion of ${s.base.id} ${label}`);
    return s;
  }

  /**
   * Starts ffmpeg writing an HLS playlist into a temp folder.
   * video: 'copy' keeps the original video; 'h264' re-encodes. height/kbps cap the quality when re-encoding.
   * fmp4 — MP4 pieces instead of MPEG-TS (see segmentsFor; `vcodec` says what's being copied); hdr — the
   * picture is HDR, brought down to ordinary colours when it's re-encoded; interlaced — it says it's interlaced; keyed —
   * a copy started part-way says where its picture really starts (see _start); noAudio — leave the sound out (a format
   * this ffmpeg can't decode would otherwise stop the whole stream).
   */
  async startSession({ input, headers, live, seek = 0, video = 'copy', audioOnly = false, audioTrack = 0, height = 0, label = '', owner = '', ip = '', priority = null, noSideOutputs = false, fmp4 = false, hdr = false, interlaced = false, noAudio = false, vcodec = '', keyed = false, own = false, signal = null, ahead = 1, copySound = false }) {
    this.requireFfmpeg();
    const key = live ? JSON.stringify([input, headers || {}, video, audioOnly, audioTrack, height, fmp4, hdr, interlaced, noAudio, noSideOutputs, own]) : '';
    if (key) { const s = await this._join(key, { label, owner, ip, signal }); if (s) return s; }
    if (signal && signal.aborted) throw new HttpError(503, 'Not wanted any more');
    if ((await this.room()) < NONE) throw new HttpError(503, 'The server’s disk is full, so it can’t convert videos right now. Make some room on it, then try again.');
    const st = this.getSettings();
    const max = Math.max(1, Number(st.maxSessions) || 8);
    // priority(owner) → true for a priority profile: their conversions are the last to be stopped when the server is full.
    const pri = (x) => !!(priority && x.owner && priority(x.owner));
    const mine = !!(priority && owner && priority(owner));
    while (this._runs([...this.sessions.values()]) >= max) {
      const all = [...this.sessions.values()].sort((a, b) => (pri(a) - pri(b)) || (a.lastAccess - b.lastAccess));
      this.stopSession(all[0].id);
    }
    const transcode = !audioOnly && video !== 'copy';
    if (transcode && Number(st.maxTranscodes) > 0 && this.activeTranscodes() >= Number(st.maxTranscodes) && mine) {
      // A priority viewer: stop the most recently started conversion of someone on a standard profile.
      const std = [...this.sessions.values()].filter((x) => x.transcode && !x.exited && !pri(x) && ![...this.sessions.values()].some((y) => y.dir === x.dir && pri(y))).sort((a, b) => b.startedAt - a.startedAt)[0];
      if (std) { log(`Stopping a conversion for a standard profile to make room for a priority viewer.`); for (const x of [...this.sessions.values()]) if (x.dir === std.dir) this.stopSession(x.id); }
    }
    if (transcode && Number(st.maxTranscodes) > 0 && this.activeTranscodes() >= Number(st.maxTranscodes)) {
      throw new HttpError(503, 'The server is already converting as many videos as it’s allowed to. Try again in a moment.');
    }
    const hw = transcode ? this.hw : '';
    let useHw = hw, useHdr = hdr;
    for (let tries = 0; ; tries++) {
      // (signal: the viewer who asked has gone — nothing is started, or started again, for nobody: see _start.)
      if (signal && signal.aborted) throw new HttpError(503, 'Not wanted any more');
      try {
        return await this._start({ input, headers, live, seek, transcode, audioOnly, audioTrack, height, label, owner, ip, key, hw: useHw, noSideOutputs, fmp4: fmp4 && !transcode && !audioOnly, hdr: useHdr, interlaced, noAudio, vcodec, keyed, own, signal, ahead, copySound: copySound && !fmp4 && !transcode && !audioOnly });
      } catch (e) {
        if (tries >= 2) throw e;
        // (Sound that can't be copied after all must never cost the film.)
        if (copySound && e.status !== 504 && !providerFailed(e.stderr) && !(signal && signal.aborted)) { copySound = false; continue; }
        // The HDR step must never cost the film: if ffmpeg stops on it (its own words; not the provider, not a slow
        // start), the conversion starts once more without — the colours as before rather than no film.
        if (transcode && useHdr && this.canTonemap && e.status !== 504 && !providerFailed(e.stderr) && /Parsed_(zscale|tonemap|setparams)|no path between colorspaces/i.test(String(e.stderr || ''))) {
          log(`Bringing HDR down to ordinary colours failed for ${label || 'a video'} (${scrub(e.message || '').slice(0, 160)}); converting without it.`);
          useHdr = false;
          continue;
        }
        // Only a hardware problem switches to software — not a provider refusing the connection or a slow start
        // (retrying those would just open a second connection to the provider). ffmpeg's own words only: the
        // friendly message for a 401/403 mentions "another device".
        if (useHw && hwEncoderFailed(e.stderr)) {
          log(`Hardware encoder ${useHw} failed (${scrub(e.message)}); using software encoding from now on.`);
          this.hwFailed = true;
          this.hwCheck = { want: useHw, ok: false, why: `It failed while converting: ${String(e.message || '').slice(0, 200)}`, at: Date.now() };
          useHw = '';
          continue;
        }
        throw e;
      }
    }
  }

  async _start({ input, headers, live, seek, transcode, audioOnly, audioTrack, height, label, owner, ip = '', hw, noSideOutputs = false, fmp4 = false, hdr = false, interlaced = false, noAudio = false, vcodec = '', keyed = false, noKey = false, own = false, signal = null, ahead = 1, copySound = false, key = '' }) {
    const st = this.getSettings();
    const id = uid();
    const dir = path.join(this.tmpDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const args = this._inputArgs(input, { headers, live, seek, readrate: st.remuxReadrate, hw });
    // A copy started part-way keeps the file's own clock (-copyts, counted from zero): its picture begins at the key
    // frame before the point asked for, and that frame's time is then there to read off the first piece (_keyTime).
    // (Only for a player that asked for it — `keyed`: hls.js and Apple's; a TV's or console's own player gets its
    // copies exactly as it always has.)
    keyed = !!keyed && !live && !transcode && !audioOnly && seek > 0;
    if (keyed) args.push('-copyts', '-start_at_zero');
    // The sound from the picture's key frame too, not only from the point asked for: ffmpeg copies the picture from the
    // key frame before that point but cut the sound to the point, so the first piece (or two) of a film resumed or
    // jumped in had a picture and no sound — up to ten seconds of it. A TV's or console's own player plays that part
    // (it starts at the copy's beginning): silence after every jump, or a player waiting for sound that isn't there
    // until its time to start ran out; everywhere else, going back a few seconds just after a jump was silent. (3.0.9)
    const fromKey = !live && !transcode && !audioOnly && seek > 0;
    if (fromKey) args.splice(args.indexOf('-ss'), 0, '-noaccurate_seek');
    // (The first track as a fallback only when another was chosen: mapped twice, track 0 was encoded twice.)
    if (audioOnly) args.push('-map', `0:a:${audioTrack}?`, ...(audioTrack ? ['-map', '0:a:0?'] : []), '-vn');
    else args.push('-map', '0:v:0?', ...(noAudio ? [] : ['-map', `0:a:${audioTrack}?`]));
    if (!audioOnly) {
      if (!transcode) {
        args.push('-c:v', 'copy');
        // (Apple's players only take HEVC in MP4 pieces when it's marked "hvc1".)
        if (fmp4 && /^(hevc|h265)$/.test(vcodec)) args.push('-tag:v', 'hvc1');
      } else {
        const maxH = height || Number(st.transcodeMaxHeight) || 1080;
        const kbps = videoRate(maxH);
        // (A film: the first eight seconds in pieces of 2 s, then 4 s. Re-encoding is the slow way to start — a 4K film
        // often goes at half the speed it plays — and nothing can be shown before the first piece is whole. 3.0.9)
        const gop = ['-force_key_frames', live ? 'expr:gte(t,if(lt(n_forced,5),n_forced,(n_forced-2)*2))' : 'expr:gte(t,if(lt(n_forced,5),n_forced*2,(n_forced-2)*4))'];
        // Before encoding: interlaced pictures (broadcast TV, DVDs) are deinterlaced — only frames marked interlaced,
        // so ordinary video passes untouched — and HDR is brought down to ordinary colours; left as it is, a film
        // comes out grey and washed-out on a screen that isn't showing HDR. Scaled down first: less to work on.
        const chain = (...f) => f.filter(Boolean).join(',');
        const { deint, scale, tone } = this._picture(maxH, hdr, interlaced);
        if (hw === 'vaapi') args.push('-vf', chain(deint, tone && scale, tone, 'format=nv12', 'hwupload', tone ? '' : `scale_vaapi=w=-2:h='min(${maxH},ih)'`), '-c:v', 'h264_vaapi', '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, ...gop);
        else if (hw) {
          args.push('-vf', chain(deint, scale, tone, 'format=yuv420p'), ...hwVideo(hw, kbps), ...gop);
          if (hw === 'nvenc') args.push('-preset', 'p4');
        } else {
          args.push('-vf', chain(deint, scale, tone), '-c:v', 'libx264', '-preset', st.transcodePreset || 'veryfast', '-crf', String(st.transcodeCrf || 22),
            '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`, '-pix_fmt', 'yuv420p', '-profile:v', 'high', ...gop);
        }
        if (tone) args.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
      }
    }
    if (noAudio && !audioOnly) args.push('-an', '-sn', '-dn');
    else if (copySound) args.push('-c:a', 'copy', '-sn', '-dn');
    else args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-sn', '-dn');
    // Live: 2-second pieces (a TV's or phone's own player waits for about three before it starts — 6 s, not 12), the
    // last 48 s kept as before. Films: 4 s (they arrive faster than they play anyway).
    // (Re-encoded ones are cut where the key frames were put: gop above. A channel comes no faster than it plays, and a
    // device's own player — `own` — starts at three pieces, however short: of 1 s where the channel's key frames allow
    // it, and at the start of a re-encoded one, 3 s instead of 6. The list is that much longer, for the same 48 s. 3.0.9)
    const short = live && !audioOnly && (own || transcode);
    args.push('-f', 'hls', '-hls_time', short ? '1' : live || transcode ? '2' : '4',
      '-hls_list_size', live ? (short ? (transcode ? '32' : '48') : '24') : '0',
      '-hls_flags', live ? 'delete_segments+independent_segments' : 'independent_segments',
      ...(live ? [] : ['-hls_playlist_type', 'event']),
      // (MP4 pieces: what AV1 and VP9 need, and HEVC for Apple's own player; MPEG-TS for everything else.)
      ...(fmp4 ? ['-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', path.join(dir, 'seg%05d.m4s')] : ['-hls_segment_filename', path.join(dir, 'seg%05d.ts')]),
      path.join(dir, 'index.m3u8'));
    // Where the picture really starts is written aside by the same ffmpeg, in one line: the first picture's time, from
    // the point asked for (below zero) — or in the film, when it's on the file's own clock. For a TV's or console's own
    // player too: the position on the screen, and every subtitle, ran up to ten seconds ahead of the picture there.
    // (Read off the first piece by a program of its own before: a sixth of a second more on every jump. 3.0.9)
    const keyFile = fromKey && !noKey ? path.join(dir, 'key.txt') : '';
    if (keyFile) args.push('-map', '0:v:0?', '-c', 'copy', '-frames:v', '1', '-avoid_negative_ts', 'disabled', '-flush_packets', '1', '-f', 'framecrc', keyFile);
    // More outputs of the same conversion (live subtitles copied aside: lib/routes-p6.js). Copies only: no extra work.
    let side = 0;
    if (live && !audioOnly && !noSideOutputs && this.sessionOutputs && !(this._noSide && this._noSide.has(input))) { try { const more = await this.sessionOutputs({ input, headers, dir }); side = more.length; args.push(...more); } catch {} }

    const proc = spawn(this.ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const s = { id, dir, proc, live, offset: seek, lastAccess: Date.now(), stderr: '', exited: false, code: null, label, owner, ip, transcode, hw, height, startedAt: Date.now(), seg: fmp4 ? 'fmp4' : 'ts', tone: !!(transcode && hdr && this.canTonemap), noAudio: !!(noAudio && !audioOnly), key, of: live ? input + '|' + JSON.stringify(headers || {}) : '', isReady: false, ready: null };
    proc.stderr.on('data', (d) => { s.stderr = (s.stderr + d).slice(-4000); });
    proc.on('exit', (code) => {
      s.exited = true; s.code = code;
      // Killed or crashed (out of memory, a signal) without finishing its playlist: the session is dead, though its
      // folder is still there — said so to the player (server.js: playlist and ping), instead of a playlist that never
      // grows and a player waiting for ever. (A conversion that finished — "#EXT-X-ENDLIST" written — stays playable.)
      if (code !== 0) fs.readFile(path.join(dir, 'index.m3u8'), 'utf8', (err, text) => { if (err || !/#EXT-X-ENDLIST/.test(text)) s.dead = true; });
      // Ended with an error while copying subtitles aside: leave them out for this stream from now on.
      if (side && code) { (this._noSide || (this._noSide = new Set())).add(input); if (this._noSide.size > 200) this._noSide.delete(this._noSide.values().next().value); }
    });
    proc.on('error', (e) => { s.exited = true; s.stderr += e.message; });
    this.sessions.set(id, s);
    log(`Session ${id} started (${transcode ? `transcode${hw ? ' ' + hw : ''}${height ? ' ' + height + 'p' : ''}` : audioOnly ? 'audio' : 'remux'}${seek ? ` from ${Math.round(seek)}s` : ''}) ${label}`);
    // (3.0.9: the viewer who asked has gone — zapped on: stopped now, not once it's ready. A channel that took 5 seconds
    // to start, or 45 to not start at all, held its provider connection that long, and the next channel was refused.)
    const gone = () => this.stopSession(id);
    if (signal) { if (signal.aborted) gone(); else signal.addEventListener('abort', gone, { once: true }); }
    try {
      s.ready = this._waitReady(s, ahead); s.ready.catch(() => {}); // (others may be waiting for it too: _join)
      await s.ready;
      s.isReady = true;
    } catch (e) {
      // (Stopped while starting — the viewer left, or room was made for another: not started again for nobody.)
      const stopped = this.sessions.get(id) !== s;
      this.stopSession(id);
      // (A film with sound only, the look inside not having said so: no first picture to note — started without that.)
      if (keyFile && !stopped && /does not contain any stream/i.test(s.stderr)) return this._start({ input, headers, live, seek, transcode, audioOnly, audioTrack, height, label, owner, ip, hw, noSideOutputs, fmp4, hdr, interlaced, noAudio, vcodec, keyed, noKey: true, own, signal, ahead, copySound, key });
      // The subtitles copied aside must never cost the picture: start again without them.
      // (Not when the provider refused or didn't answer: that would be a second connection straight after a "no".)
      if (side && !stopped && e.status !== 504 && !providerFailed(e.stderr)) {
        log(`Session ${id}: failed with the subtitle copy (${scrub(e.message).slice(0, 120)}) — starting again without it`);
        return this._start({ input, headers, live, seek, transcode, audioOnly, audioTrack, height, label, owner, ip, hw, noSideOutputs: true, fmp4, hdr, interlaced, noAudio, vcodec, keyed, noKey, own, signal, ahead, copySound, key });
      }
      throw e;
    } finally { if (signal) signal.removeEventListener('abort', gone); }
    // A copy started part-way begins at the picture's key frame before that point. Where that is, is what the player
    // counts from (and it moves up to the point asked for): so the position shown, resuming, and subtitles fetched separately are right, rather than up to a key-frame
    // interval out — ten seconds, in many films.
    if (keyFile) {
      let line = '';
      try { line = await fs.promises.readFile(keyFile, 'utf8'); } catch {}
      const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(line), at = /^0,\s*-?\d+,\s*(-?\d+),/m.exec(line);
      const key = tb && at ? (keyed ? 0 : seek) + Number(at[1]) * Number(tb[1]) / Number(tb[2]) : keyed ? await this._keyTime(s, fmp4) : null;
      if (key !== null && key < seek - 0.05 && key > seek - 90) s.offset = Math.max(0, Math.round(key * 1000) / 1000);
    }
    // (Counted idle from now, not from when ffmpeg was spawned: a slow provider can take up to 45 s to give the first
    // piece, and the reaper — 45 s idle — then stopped it before the player had even been told its address.)
    s.lastAccess = Date.now();
    return s;
  }

  /**
   * The time, in the film, of the first picture of a copy made with the file's own clock (see _start): read off its
   * first piece. MPEG-TS pieces carry everything 1.4 s late (ffmpeg's muxer: twice its 0.7 s -muxdelay), MP4 pieces
   * as it is. null when it can't be told.
   */
  _keyTime(s, fmp4) {
    return new Promise((resolve) => {
      // (3.0.9: the first piece itself, not the playlist: that's still growing, and when the first piece has no sound
      // in it yet — the sound starts at the point asked for, the picture up to a key-frame interval earlier — ffprobe
      // waited for the next one, looking for it only every 4 seconds, until its time was up: the film started 4 s
      // later than it could, and still without knowing where its picture begins.)
      const first = this._firstPiece(s, fmp4);
      execFile(this.ffprobeBin, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-read_intervals', '%+#1', '-of', 'csv=p=0', first], { timeout: 4000, maxBuffer: 1 << 20 }, (err, out) => {
        const t = err ? NaN : parseFloat(String(out).split(/[\r\n,]/).find((x) => x.trim() !== ''));
        resolve(Number.isFinite(t) ? t - (fmp4 ? 0 : 1.4) : null);
      });
    });
  }

  /**
   * ahead: how many pieces there should be (a TV's or console's own player: 3). It takes the list as it first finds it
   * and looks at it again only after a piece's length or more: with one 2-second piece in it, it showed the first
   * picture and stood still, the page took that for a stream that had stopped, and started it again — and again (3.0.9).
   * No more than 4 seconds for those after the first.
   */
  async _waitReady(s, ahead = 1) {
    let first = 0;
    const file = path.join(s.dir, 'index.m3u8');
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try {
        const txt = fs.readFileSync(file, 'utf8');
        const n = txt.split('#EXTINF').length - 1;
        if (n && !first) first = Date.now();
        if (n >= ahead || (n && (s.exited || Date.now() - first > 4000))) return;
      } catch {}
      if (s.exited && s.code !== 0) {
        // (A 404/403 from the provider is passed on, so the page doesn't try other routes to a dead stream.)
        const err = new HttpError(sessionStatus(s.stderr), friendlyFfmpegError(s.stderr, s.code));
        err.stderr = s.stderr;
        throw err;
      }
      // (Finished between the read above and now: read once more. A playlist with no piece in it — ffmpeg ends an
      // empty stream with one that has only its end mark — is no better than none: the player had nothing to play.)
      if (s.exited && s.code === 0) { let txt = ''; try { txt = fs.readFileSync(file, 'utf8'); } catch {} if (txt.includes('#EXTINF')) return; }
      // (Finished without writing anything — an empty stream: nothing more will come, so said now rather than after
      // the viewer has waited the full 45 seconds.)
      if (s.exited && s.code === 0) throw new HttpError(502, friendlyFfmpegError(s.stderr, 0));
      await new Promise((r) => setTimeout(r, 50)); // (one small file on the server's own disk: 200 ms was a tenth of a second lost on each start)
    }
    throw new HttpError(504, 'Timed out waiting for the stream to start');
  }

  touch(id) {
    const s = this.sessions.get(id);
    if (s) s.lastAccess = Date.now();
    return s;
  }

  stopSession(id) {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    if (s.key) { this._leftAt.set(s.key + '|' + s.owner, Date.now()); if (this._leftAt.size > 500) this._leftAt.delete(this._leftAt.keys().next().value); }
    if (this.sharedWith(s)) return; // (another viewer goes on with it)
    try { s.proc.kill('SIGKILL'); } catch {}
    setTimeout(() => fs.rm(s.dir, { recursive: true, force: true }, () => {}), 500);
  }

  /**
   * How long a conversion nobody asks for is kept. A film on a Chromecast longer: it fetches nothing while it's paused,
   * and no page need be open to say it's still wanted, so a minute's pause ended the film (3.0.9). An hour once it's all
   * converted (it only takes room then), 5 minutes while it still reads from the provider.
   * A film paused in a tab that's behind others (3.0.10): after 5 minutes there the browser lets a page's clock go off
   * once a minute only, so the page's word that it's still wanted, every 15 seconds, came too late, and coming back to
   * the film meant waiting for it to be made again.
   */
  _idleFor(s) { if (!s.cast && !s.live && s.pinged && Date.now() - s.startedAt > 300e3) return 80e3; return s.cast && !s.live ? (s.exited && !s.dead ? 3600e3 : 300e3) : IDLE_MS; }
  _reap() {
    const now = Date.now();
    for (const s of this.sessions.values()) if (now - s.lastAccess > this._idleFor(s)) this.stopSession(s.id);
  }

  /** Bytes free where conversions write (Infinity: it can't be told). */
  async room() { try { const s = await fs.promises.statfs(this.tmpDir); return s.blocks > 0 ? s.bavail * s.bsize : Infinity; } catch { return Infinity; } }

  /** With little room left, films wait for whoever watches them; with next to none, what was watched minutes ago goes (see LOW). */
  async _keepRoom() {
    const films = [...this.sessions.values()].filter((s) => !s.live && !s.exited);
    if (!films.length) return;
    const free = await this.room();
    for (const s of films) {
      if (free >= LOW && !s.held) continue;
      const pieces = (await fs.promises.readdir(s.dir).catch(() => [])).filter((f) => /^seg\d+\./.test(f)).map((f) => [parseInt(f.slice(3), 10), f]);
      const at = s.at || 0, ahead = pieces.reduce((n, [i]) => Math.max(n, i), 0) - at;
      const hold = free < LOW && ahead > (s.held ? GO_ON : HOLD);
      if (hold !== !!s.held) {
        let did = false;
        try { did = s.proc.kill(hold ? 'SIGSTOP' : 'SIGCONT'); } catch {} // (Windows has neither)
        if (did) { s.held = hold; log(`Session ${s.id}: ${hold ? 'waiting for its viewer, the disk is nearly full' : 'going on'}`); }
      }
      if (free < NONE) for (const [i, f] of pieces) if (i > 0 && i < at - 75) fs.unlink(path.join(s.dir, f), () => {});
    }
  }

  stopAll() { for (const id of [...this.sessions.keys()]) this.stopSession(id); this.textSubs.stopAll(); }

  /** What's done to a picture before it's encoded (for watching and, since 3.0.10, for downloads: see _start). */
  _picture(maxH, hdr, interlaced) {
    // (A stream that says it's interlaced: every frame; otherwise only frames marked so — a channel that switches,
    // or one the look inside didn't get to.)
    const deint = this.filters.has('yadif') ? `yadif=mode=send_frame:deint=${interlaced ? 'all' : 'interlaced'}` : '';
    // (Rounded down to an even height: a picture with an odd one — 1280x533 — stopped libx264 at the start.)
    const scale = `scale=-2:'trunc(min(${maxH},ih)/2)*2'`;
    // (The colours are stated first — BT.2020 with the film's own curve: a file that marks only part of that
    // would otherwise stop the conversion, "no path between colorspaces".)
    const tone = hdr && this.canTonemap ? `setparams=color_primaries=bt2020:color_trc=${hdr === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084'}:colorspace=bt2020nc,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p` : '';
    return { deint, scale, tone };
  }

  /** Continuous MPEG-TS for other apps (VLC, Plex, Jellyfin). */
  pipeTS(input, { headers }, req, res) {
    this.requireFfmpeg();
    const args = [...this._inputArgs(input, { headers, live: true }), '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-f', 'mpegts', 'pipe:1'];
    const proc = spawn(this.ffmpegBin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store' });
    proc.stdout.pipe(res);
    this._endWith(proc, res, () => res.end());
  }

  /**
   * Stops ffmpeg when the viewer goes — also when they had already gone before it started (the route awaited a look
   * inside first, and the 'close' that came then is never sent again: ffmpeg used to run to the end of the film, a
   * provider connection held for nobody). A failure to start (no such program, too many processes) ends the answer
   * instead of reaching the process as an unhandled 'error'.
   */
  _endWith(proc, res, onClose) {
    const kill = () => { try { proc.kill('SIGKILL'); } catch {} };
    if (res.destroyed || res.closed) kill();
    else res.on('close', kill);
    proc.on('error', (e) => { log(`ffmpeg couldn’t start: ${e.message}`); res.destroy(); });
    // 'exit' can come before the last bytes of stdout and stderr. Wait for both pipes to close.
    proc.once('close', (code, sig) => { res.off('close', kill); onClose(code, sig); });
  }

  /**
   * A browser-playable MP4 (H.264/AAC) streamed as it's made — for downloads. Copies the video when it can.
   * Quick Sync uses the same rates as playback. Only retry before any of the MP4 has gone out.
   */
  mp4(input, { headers, transcode, height = 0, audioTrack = 0, noAudio = false, hdr = '', interlaced = false, copySound = false }, req, res, filename) {
    this.requireFfmpeg();
    const st = this.getSettings();
    const args = [...this._inputArgs(input, { headers, live: false }), '-map', '0:v:0?', ...(noAudio ? [] : ['-map', `0:a:${audioTrack}?`])];
    const video = (qsv) => {
      if (!transcode) return ['-c:v', 'copy'];
      const h = height || Number(st.transcodeMaxHeight) || 1080;
      // (3.0.10: as when it's watched: a download of a DVD or a broadcast recording was full of comb lines, and of an HDR
      // film grey and washed-out.)
      const { deint, scale, tone } = this._picture(h, hdr, interlaced);
      const filters = [deint, scale, tone, qsv && 'format=nv12'].filter(Boolean).join(',');
      const enc = qsv ? hwVideo('qsv', videoRate(h)) : ['-c:v', 'libx264', '-preset', st.transcodePreset || 'veryfast', '-crf', String(st.transcodeCrf || 22), '-pix_fmt', 'yuv420p'];
      return ['-vf', filters, ...enc, ...(tone ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : [])];
    };
    // (delay_moov, not empty_moov: the file's beginning, written after its first pictures, then says where each track
    // starts. Without that the sound came before the picture by as much as its pictures are out of order — a tenth of a
    // second in many films. 3.0.10)
    const output = [...(noAudio ? ['-an'] : copySound ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2']), '-sn', '-dn', '-movflags', 'frag_keyframe+delay_moov+default_base_moof', '-f', 'mp4', 'pipe:1'];
    const head = {
      'Content-Type': 'video/mp4', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename || 'video.mp4')}`,
    };
    const run = (qsv) => {
      if (res.destroyed || res.closed) return;
      const proc = background(spawn(this.ffmpegBin, [...args, ...video(qsv), ...output], { stdio: ['ignore', 'pipe', 'pipe'] }));
      let err = '', sent = false;
      proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      proc.stdout.once('data', () => { sent = true; if (!res.destroyed && !res.closed) res.writeHead(200, head); });
      // stdout can end before a failed exit. A normal end then saves a cut-off file as a complete one.
      proc.stdout.pipe(res, { end: false });
      this._endWith(proc, res, (code, sig) => {
        if (res.destroyed || res.closed) return;
        if (code === 0 && !sig && sent) return res.end();
        if (qsv && !sent && code && !sig && hwEncoderFailed(err)) {
          log('Quick Sync could not start this download. Trying software encoding.');
          return run(false);
        }
        log(`Download conversion failed: ${scrub(err.trim().split('\n').pop())}`);
        res.destroy();
      });
    };
    run(transcode && this.hw === 'qsv');
  }

  /** One subtitle track as WebVTT (text subtitles only), when all of it has been read. Cached on disk (lib/textsubs.js). */
  subtitles(input, track, { headers, hold } = {}) {
    this.requireFfmpeg();
    return this.textSubs.all(input, track, { headers, hold });
  }

  /** A small JPEG frame at time t (seconds), for seek-bar previews and artwork. Cached on disk. */
  /** One picture from a video at t seconds: a small JPEG (thumbnails), or — png — full size (the player's screenshot). */
  // signal: the request that wants it went away (the seek-bar preview moved on): ffmpeg is stopped once nobody waits.
  // group/max: no more than max pictures taken at once for this group (a provider list) — each is a provider
  // connection; past that it fails at once with a 503 marked busy, rather than taking a connection a viewer needs.
  // hold: asked before one is taken, with how to stop it: it throws when there's no room beside whoever is watching, and
  // gives what lets go of it once it's taken (lib/held.js).
  frame(input, t, { headers, width = 320, png = false, signal, group, max = 0, hold } = {}) {
    if (!this.available) return Promise.reject(new HttpError(501, 'ffmpeg not available'));
    const out = path.join(this.cacheDir, 'thumbs', crypto.createHash('sha1').update(`${input}@${t}@${width}@${png}`).digest('hex') + (png ? '.png' : '.jpg'));
    if (fs.existsSync(out)) { const d = new Date(); fs.utimes(out, d, d, () => {}); return Promise.resolve(out); } // (used: kept longest by _pruneThumbs)
    if (signal && signal.aborted) return Promise.reject(new HttpError(503, 'Not wanted any more'));
    let job = this._frames.get(out);
    if (!job) {
      if (group && max > 0 && (this._frameGroups.get(group) || 0) >= max) { const e = new HttpError(503, 'Busy taking other pictures'); e.busy = true; return Promise.reject(e); }
      // (Its own name for the part being written: one stopped and one started again for the same picture don't share it.)
      const part = `${out}.${process.pid}-${++this._partN}.part`;
      const args = [...this._netArgs(input, { headers }), '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', String(Math.max(0, t)), '-i', input,
        '-frames:v', '1', ...(png ? [] : ['-vf', `scale=${width}:-2`, '-q:v', '6']), '-y', '-f', 'image2', '-c:v', png ? 'png' : 'mjpeg', part];
      if (isUrl(input)) args.splice(args.indexOf('-i'), 0, '-rw_timeout', '15000000');
      job = { proc: null, waiters: 0, keep: false, promise: null };
      let free = null;
      if (hold) { try { free = hold(() => { job.gaveWay = true; try { job.proc.kill('SIGKILL'); } catch {} }); } catch (e) { return Promise.reject(e); } }
      if (group) this._frameGroups.set(group, (this._frameGroups.get(group) || 0) + 1);
      // (Written beside it and renamed when whole: a picture cut short by the time limit was kept and shown for good.)
      job.promise = new Promise((resolve, reject) => {
        job.proc = execFile(this.ffmpegBin, args, { timeout: 30000 }, (err) => {
          if (this._frames.get(out) === job) this._frames.delete(out);
          if (free) free();
          if (group) { const n = (this._frameGroups.get(group) || 1) - 1; if (n > 0) this._frameGroups.set(group, n); else this._frameGroups.delete(group); }
          if (err || !fs.existsSync(part)) { fs.unlink(part, () => {}); return reject(job.gaveWay ? Object.assign(new HttpError(503, 'Busy taking other pictures'), { busy: true }) : new HttpError(404, 'No picture there')); }
          fs.rename(part, out, (e2) => (e2 && !fs.existsSync(out) ? reject(new HttpError(404, 'No picture there')) : resolve(out)));
        });
        if (!png) background(job.proc); // (png: the viewer's own screenshot, waited for)
      });
      job.promise.catch(() => {}); // (every waiter gets it through its own promise below)
      this._frames.set(out, job);
    }
    if (!signal) { job.keep = true; return job.promise; }
    job.waiters++;
    return new Promise((resolve, reject) => {
      const gone = () => {
        reject(new HttpError(503, 'Not wanted any more'));
        if (--job.waiters <= 0 && !job.keep && this._frames.get(out) === job) {
          this._frames.delete(out); // (asked for again after this: a fresh start)
          try { job.proc.kill('SIGKILL'); } catch {}
        }
      };
      signal.addEventListener('abort', gone, { once: true });
      job.promise.then((v) => { signal.removeEventListener('abort', gone); resolve(v); }, (e) => { signal.removeEventListener('abort', gone); reject(e); });
    });
  }

  thumbnail(file, out, at) {
    if (!this.available) return Promise.reject(new Error('ffmpeg not available'));
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', String(Math.max(0, at)), '-i', file,
      '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', '-y', out];
    return new Promise((resolve, reject) => {
      background(execFile(this.ffmpegBin, args, { timeout: 30000 }, (err) => (err || !fs.existsSync(out) ? reject(err || new Error('no frame')) : resolve(out))));
    });
  }
}

module.exports = { Media, LADDER, friendlyFfmpegError, ffmpegHttpStatus, providerFailed, hwEncoderFailed, sessionStatus, convTmpDir };
