'use strict';
/**
 * A server download writes directly into a folder library the admin opted into. The queue remembers catalogue
 * keys, never provider addresses or headers. Each job is resolved again as its owner when its turn comes.
 */
const fs = require('fs');
const path = require('path');
const { finished } = require('stream/promises');
const { HttpError, safeFilename, uid } = require('./util');
const { JsonFile } = require('./store');

const waiting = (j) => j.state === 'queued' || j.state === 'waiting';
const pending = (j) => waiting(j) || j.state === 'running';
const unavailable = () => new HttpError(409, 'Choose an enabled, writable media folder.');
const denied = () => new HttpError(403, 'This profile cannot save videos to the server.');
const invalid = () => new HttpError(400, 'Choose movies or episodes, a destination and a download quality.');
const failure = () => new HttpError(502, 'The video could not be saved. Check the source and available space.');

// Do not silently write to the system disk when a library volume goes away, or follow a replaced symlink.
async function folder(list) {
  if (!list || list.type !== 'folder' || list.enabled === false || !list.folders || !list.folders[0]) throw unavailable();
  try {
    const dir = await fs.promises.realpath(list.folders[0]);
    const st = await fs.promises.stat(dir, { bigint: true });
    if (!st.isDirectory()) throw unavailable();
    await fs.promises.access(dir, fs.constants.W_OK | fs.constants.X_OK);
    return { dir, key: [dir, String(st.dev), String(st.ino)] };
  } catch { throw unavailable(); }
}

function nameOf(s) {
  // A playlist can use the URL as the title. Don't put it in job history or filenames.
  if (/(:\/\/|[?&](?:user(?:name)?|pass(?:word)?|token)=)/i.test(s)) return 'Untitled';
  let name = safeFilename(s).replace(/^[. ]+|[. ]+$/g, '') || 'Untitled';
  while (Buffer.byteLength(name) > 160) name = name.slice(0, -1);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = '_' + name;
  return name;
}

function relativeFile(it) {
  if (it.t === 'episode') {
    const show = nameOf(it.show || it.n.split(/ S\d+E\d+/i)[0]);
    const s = Number(it.s) || 0, e = Number(it.e) || 0;
    return ['shows', show, 'Season ' + s, show + ' S' + String(s).padStart(2, '0') + 'E' + String(e).padStart(2, '0') + '.mp4'];
  }
  const name = nameOf(it.n);
  const year = /^\d{4}$/.test(it.y) && !name.includes('(' + it.y + ')') ? ' (' + it.y + ')' : '';
  return ['movies', name + year + '.mp4'];
}

async function outputPath(dir, parts) {
  for (const component of parts.slice(0, -1)) {
    dir = path.join(dir, component);
    try { await fs.promises.mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // Never descend into a symlink, including one that happens to point inside the library.
    if (!(await fs.promises.lstat(dir)).isDirectory()) throw unavailable();
  }
  return path.join(dir, parts[parts.length - 1]);
}

function mp4Options(media, L, job, pr) {
  const available = (pr.audio || []).filter((a) => !a.side && media.canDecode(a.codec));
  const selected = available.find((a) => a.i === job.audio) || (job.audioLang && available.find((a) =>
    String(a.lang || '').toLowerCase().startsWith(job.audioLang) || (L.code && L.code(a.lang) === job.audioLang))) || available[0];
  if (!pr.vcodec || ((pr.audio || []).length && !selected)) throw failure();
  return {
    height: job.height, transcode: pr.vcodec !== 'h264' || /10le|12le|422|444/.test(pr.pixfmt || '') || !!(job.height && pr.height > job.height),
    audioTrack: selected ? selected.i : 0, noAudio: !selected, copySound: media.soundCopies(selected),
    hdr: media.hdrKind(pr), interlaced: !!pr.field,
  };
}

class ServerDownloads {
  constructor(deps) {
    this.deps = deps;
    this.store = new JsonFile(path.join(deps.D, 'server-downloads.json'), { access: 'admin', roots: {}, jobs: [] }, { sure: true });
    this.data = this.store.data;
    this.active = null;
  }

  enabled() { return Object.keys(this.data.roots).length > 0; }
  allowed(profile) {
    if (!profile || profile.guest) return false;
    return !!profile.admin || (this.deps.settings().allowDownloads !== false &&
      (this.data.access === 'everyone' || (this.data.access === 'priority' && !!profile.priority)));
  }
  folders() { return this.deps.lists.all().filter((l) => l.type === 'folder'); }
  async target(id) {
    const expected = this.data.roots[id];
    if (!Array.isArray(expected)) throw unavailable();
    const root = await folder(this.folders().find((l) => l.id === id));
    if (expected !== this.data.roots[id] || !root.key.every((v, i) => v === expected[i])) throw unavailable();
    return root.dir;
  }
  async configure(body) {
    const { destinations, access } = body;
    if (!Array.isArray(destinations) || !['admin', 'priority', 'everyone'].includes(access)) throw unavailable();
    const lists = this.folders();
    if (destinations.length > lists.length) throw unavailable();
    const roots = {};
    for (const id of new Set(destinations)) {
      const list = lists.find((l) => l.id === id);
      roots[id] = (await folder(list)).key;
    }
    Object.assign(this.data, { access, roots });
    this.store.save();
    if (this.active && !this.permitted(this.active.job)) this.active.ac.abort();
    this.deps.changed();
    this.wake();
  }
  async adminView() {
    const folders = await Promise.all(this.folders().map(async (l) => ({
      id: l.id, name: l.name, writable: await folder(l).then(() => true, () => false),
    })));
    return { folders, access: this.data.access, destinations: Object.keys(this.data.roots) };
  }
  async view(prof) {
    if (prof.guest) throw denied();
    const destinations = [];
    if (this.allowed(prof)) {
      for (const l of this.folders()) {
        if (await this.target(l.id).catch(() => null)) destinations.push({ id: l.id, name: l.name });
      }
    }
    const jobs = this.data.jobs.filter((j) => prof.admin || j.pid === prof.id).map((j) => {
      const { pid, sk, interrupted, ...publicJob } = j;
      if (this.active && this.active.job === j && this.active.out) publicJob.bytes = this.active.out.bytesWritten;
      return publicJob;
    });
    return { destinations, jobs, admin: !!prof.admin };
  }

  permitted(job) {
    const owner = this.deps.accounts.realProfile(job.pid);
    return this.allowed(owner) && Array.isArray(this.data.roots[job.destination]) ? owner : null;
  }
  async add(prof, body) {
    if (!this.allowed(prof)) throw denied();
    const { keys, destination, height = 720, audio, audioLang = '' } = body;
    if (!Array.isArray(keys) || !keys.length || keys.length > 500 || ![0, 480, 720, 1080].includes(height) ||
        typeof destination !== 'string' || typeof audioLang !== 'string' || !/^([a-z]{2,3})?$/.test(audioLang) ||
        (audio !== undefined && (keys.length !== 1 || !Number.isInteger(audio) || audio < 0 || audio > 64))) throw invalid();
    await this.target(destination);
    const jobs = [], pendingKeys = new Set(this.data.jobs.filter((j) => j.destination === destination && pending(j)).map((j) => j.k));
    for (const k of new Set(keys)) {
      if (typeof k !== 'string') throw invalid();
      // A folder is shared by the household. Never carry a session's temporary parental unlock into it.
      const it = this.deps.item({ profile: prof }, k);
      if (it.t !== 'movie' && it.t !== 'episode') throw invalid();
      if (pendingKeys.has(it.k)) continue;
      jobs.push({ id: uid(), pid: prof.id, k: it.k, sk: it.sk || '', title: nameOf(it.n), destination,
        height, audioLang, audio, state: 'queued', error: '', bytes: 0 });
    }
    if (!jobs.length) throw new HttpError(409, 'Already in the queue.');
    if (this.data.jobs.filter(pending).length + jobs.length > 500) throw new HttpError(409, 'The queue is full.');
    this.data.jobs.push(...jobs);
    this.store.save();
    this.wake();
  }
  change(prof, id, move) {
    const jobs = this.data.jobs;
    const mine = (j) => !prof.guest && (prof.admin || prof.id === j.pid);
    const j = jobs.find((x) => x.id === id && mine(x));
    if (!j) throw new HttpError(404, 'No such download.');
    const i = jobs.indexOf(j);
    if (move === 'cancel') {
      if (!pending(j)) jobs.splice(i, 1);
      else {
        j.state = 'cancelled';
        if (this.active && this.active.job === j) this.active.ac.abort();
      }
    } else if (move === 'retry' && ['failed', 'cancelled'].includes(j.state)) {
      if (!this.permitted(j)) throw denied();
      if (jobs.filter(pending).length >= 500) throw new HttpError(409, 'The queue is full.');
      if (jobs.some((x) => pending(x) && x.k === j.k && x.destination === j.destination)) throw new HttpError(409, 'Already in the queue.');
      jobs.splice(i, 1);
      jobs.push({ ...j, id: uid(), state: 'queued', error: '', bytes: 0 });
    } else if (['up', 'down'].includes(move) && waiting(j)) {
      const step = move === 'up' ? -1 : 1;
      for (let n = i + step; n >= 0 && n < jobs.length; n += step) {
        if (waiting(jobs[n]) && mine(jobs[n])) { [jobs[i], jobs[n]] = [jobs[n], j]; break; }
      }
    } else throw new HttpError(409, 'This download cannot be changed.');
    this.remember();
    this.wake();
  }

  remember() {
    let kept = 0;
    this.data.jobs = this.data.jobs.slice().reverse().filter((j) => pending(j) || ++kept <= 100).reverse();
    this.store.save();
  }
  start() {
    // A restart never assumes a partial conversion completed. Start from the source again.
    for (const j of this.data.jobs) if (j.state === 'running') { j.state = 'queued'; j.interrupted = true; }
    this.wake();
  }
  wake(delay = 0) {
    if (this.active) return;
    clearTimeout(this.timer);
    if (this.data.jobs.some(waiting)) this.timer = setTimeout(() => this.next(), delay).unref();
  }
  async next() {
    if (this.active) return;
    const job = this.data.jobs.find(waiting);
    if (!job) return;
    const run = this.active = { job, ac: new AbortController() };
    job.state = 'running';
    this.store.save();
    try {
      await this.save(run);
    } catch (e) {
      if (job.state !== 'cancelled') {
        job.state = run.busy ? 'waiting' : 'failed';
        // Never expose a filesystem path, provider URL or ffmpeg diagnostics.
        if (!run.busy) job.error = e.code === 'EEXIST' ? 'A file already exists at the destination.'
          : e.code === 'ENOSPC' ? 'The destination is full.'
          : e.status === 409 ? unavailable().message
          : e.status === 403 ? denied().message
          : e.status === 404 || e.status === 423 ? 'This title is no longer available to the profile.' : failure().message;
      }
    } finally {
      this.active = null;
      this.remember();
      this.wake(run.busy ? 10000 : 0);
    }
  }

  async save(run) {
    const { job, ac } = run, signal = ac.signal;
    const { media, held, lists } = this.deps;
    const owner = this.permitted(job);
    if (!owner) throw denied();
    const dir = await this.target(job.destination);
    if (!/^[a-f0-9]{12}$/.test(job.id)) throw invalid();
    const part = path.join(dir, '.download-' + job.id + '.part');
    if (job.interrupted) {
      await fs.promises.unlink(part).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      delete job.interrupted;
    }
    const it = await this.deps.itemAsync({ profile: owner }, job.k, job.sk);
    if (!['movie', 'episode'].includes(it.t)) throw invalid();
    const [alt] = this.deps.copiesFor(owner, it);
    if (alt === undefined) throw denied();
    const src = this.deps.inputOf(it, alt);
    if (!src) throw failure();
    const file = await outputPath(dir, relativeFile(it));
    if (fs.existsSync(file)) throw Object.assign(new Error(), { code: 'EEXIST' });
    signal.throwIfAborted();

    // Same connection accounting as the browser's download. Give way to a viewer or recording and try again later.
    const spot = this.deps.dlSpot(it, alt, src);
    if (spot && !held.claim(spot.lid, spot.limit, 'download')) { run.busy = true; throw failure(); }
    const release = spot && held.take({ list: spot.lid, kind: 'download', k: it.k, stop: () => { run.busy = true; ac.abort(); } });
    try {
      const pr = await media.probe(src.input, { headers: src.headers, signal });
      if (!pr) throw failure();
      const opts = mp4Options(media, this.deps.L, job, pr);
      signal.throwIfAborted();
      // Checkpoint the running job before creating its partial file, including for very short inputs.
      this.store.flush(true);
      const handle = await fs.promises.open(part, 'wx', 0o600);
      try {
        const out = run.out = handle.createWriteStream({ signal });
        // media.mp4 writes the same stream to an HTTP response or to our private temporary file.
        out.writeHead = () => {};
        const complete = finished(out);
        try { media.mp4(src.input, { ...opts, headers: src.headers }, null, out); }
        catch (e) { out.destroy(e); }
        await complete;
        if (!out.bytesWritten) throw failure();
        // ffmpeg may exit successfully after an upstream disconnect. Do not publish a visibly cut-short film.
        const check = await media.probe(part, { signal });
        if (!check || !check.vcodec || (!opts.noAudio && !check.acodec) ||
            (pr.duration > 0 && check.duration < pr.duration - Math.max(2, pr.duration * 0.01))) throw failure();
        if (dir !== await this.target(job.destination) || file !== await outputPath(dir, relativeFile(it))) throw unavailable();
        if (!this.permitted(job)) throw denied();
        signal.throwIfAborted();
        // link is atomic and refuses to replace an existing file, even one another application just saved.
        fs.linkSync(part, file);
        job.bytes = out.bytesWritten;
        job.state = 'done';
      } finally {
        await handle.close().catch(() => {});
        await fs.promises.unlink(part).catch(() => {});
      }
    } finally { if (release) release(); }
    // A refresh failure cannot invalidate the completed file. The next folder scan will see it.
    lists.refresh(job.destination, { again: true }).catch(() => {});
  }
}

function install(deps) {
  const { route, requireProfile, requireAdmin, readObj } = deps;
  const queue = new ServerDownloads(deps);
  route('GET', '/api/admin/server-downloads', (req, res, p, q, ctx) => {
    requireAdmin(ctx);
    return queue.adminView();
  });
  route('PUT', '/api/admin/server-downloads', async (req, res, p, q, ctx) => {
    requireAdmin(ctx);
    await queue.configure(await readObj(req));
    return queue.adminView();
  });
  route('GET', '/api/server-downloads', (req, res, p, q, ctx) => queue.view(requireProfile(ctx)));
  route('POST', '/api/server-downloads', async (req, res, p, q, ctx) => {
    const prof = requireProfile(ctx);
    await queue.add(prof, await readObj(req));
    return queue.view(prof);
  });
  route('PUT', '/api/server-downloads/:id', async (req, res, p, q, ctx) => {
    const prof = requireProfile(ctx);
    queue.change(prof, p.id, (await readObj(req)).move);
    return queue.view(prof);
  });
  route('DELETE', '/api/server-downloads/:id', (req, res, p, q, ctx) => {
    const prof = requireProfile(ctx);
    queue.change(prof, p.id, 'cancel');
    return queue.view(prof);
  });
  return queue;
}
module.exports = { ServerDownloads, install };
