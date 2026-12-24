// 3.0.10: what's between the provider and the player on the server's side — a full disk, recordings, conversions.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const { JsonFile, ShardedJson } = require('../lib/store');

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'n310s-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(20); } return false; };
const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

/** A disk with no room, in a folder that refuses renames for the moment (a Windows folder shared into Docker): what copying over a file does there. */
function fullDisk(dir, { renames = false } = {}) {
  const was = { c: fs.copyFileSync, r: fs.renameSync, pc: fs.promises.copyFile, pr: fs.promises.rename };
  const mine = (f) => String(f).startsWith(dir);
  const no = () => Object.assign(new Error('EPERM'), { code: 'EPERM' });
  fs.copyFileSync = (a, b) => { if (!mine(b)) return was.c(a, b); fs.writeFileSync(b, fs.readFileSync(a).subarray(0, 3)); throw full(); };
  fs.promises.copyFile = async (a, b) => fs.copyFileSync(a, b);
  if (!renames) {
    fs.renameSync = (a, b) => { if (mine(b) && fs.existsSync(b) && !/\.bak$/.test(b)) throw no(); return was.r(a, b); };
    fs.promises.rename = async (a, b) => fs.renameSync(a, b);
  }
  return () => { fs.copyFileSync = was.c; fs.renameSync = was.r; fs.promises.copyFile = was.pc; fs.promises.rename = was.pr; };
}

test('a full disk never leaves accounts or settings empty: neither the file nor its spare', async () => {
  for (const how of ['at once', 'in the background']) {
    const dir = tmp(), file = path.join(dir, 'accounts.json');
    fs.writeFileSync(file, JSON.stringify({ v: 1 }));
    const f = new JsonFile(file, {}, { delay: 1e6 });
    const save = async (v) => { f.data.v = v; if (how === 'at once') f.flush(true); else await f.written(); clearTimeout(f._timer); f._timer = null; };
    await save(2);
    let back = fullDisk(dir, { renames: true });
    try { await save(3); } finally { back(); }
    assert.ok(JSON.parse(fs.readFileSync(file + '.bak', 'utf8')).v, how + ': the spare isn’t emptied');
    back = fullDisk(dir);
    try { await save(4); await save(5); await save(6); } finally { back(); }
    const saw = console.warn; console.warn = () => {};
    let again;
    try { again = new JsonFile(file, {}); } finally { console.warn = saw; }
    assert.ok(again.data.v >= 1, how + ': a restart now still has it');
    assert.deepStrictEqual(JsonFile.unsaved().map((x) => path.basename(x.file)), ['accounts.json']);
    await save(7);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).v, 7, 'with room again it’s whole');
    assert.deepStrictEqual(JsonFile.unsaved(), []);
    await save(8);
    assert.strictEqual(JSON.parse(fs.readFileSync(file + '.bak', 'utf8')).v, 7);
    assert.deepStrictEqual(fs.readdirSync(dir).filter((x) => /tmp/.test(x)), []);
    JsonFile.all.delete(f); JsonFile.all.delete(again);
  }
});

test('a full disk doesn’t lose a piece of the titles’ details either', async () => {
  const dir = path.join(tmp(), 'meta');
  const s = new ShardedJson(dir, { delay: 1e6 });
  s.data.m.a = { t: 'one' };
  s.flushNow();
  const back = fullDisk(dir), saw = [console.warn, console.error];
  console.warn = console.error = () => {};
  try {
    s.data.m.a = { t: 'two' };
    s.flushNow();
    assert.strictEqual(new ShardedJson(dir).data.m.a.t, 'two');
    s.data.m.a = { t: 'three' };
    await s.flush();
    assert.strictEqual(new ShardedJson(dir).data.m.a.t, 'three');
  } finally { back(); [console.warn, console.error] = saw; }
  s.dirty.clear();
});

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => ok(n)); }); });
/** The app, on its own data folder. */
async function server(dataDir, env = {}) {
  const port = await freePort();
  const app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, NO_RESPAWN: '1', SITE_PASSWORD: 'pw-test', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const me = { out: '', cookie: '', app, port };
  for (const s of [app.stdout, app.stderr]) s.on('data', (d) => { me.out += d; });
  me.raw = (method, p, body, headers = {}) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'X-App': '1', Cookie: me.cookie, ...headers }, body, redirect: 'manual' });
  me.req = async (method, p, body) => {
    const r = await me.raw(method, p, body !== undefined ? JSON.stringify(body) : undefined, body !== undefined ? { 'Content-Type': 'application/json' } : {});
    const sc = r.headers.get('set-cookie');
    if (sc) me.cookie = sc.split(';')[0];
    let j = null; try { j = await r.json(); } catch {}
    return { status: r.status, json: j };
  };
  me.stop = () => { try { app.kill('SIGKILL'); } catch {} };
  assert.ok(await until(() => (/Ready/.test(me.out) && /Answering/.test(me.out)) || app.exitCode !== null, 90000) && /Answering/.test(me.out), me.out.slice(-600));
  return me;
}

test('a disk that fills up while a backup is put back, a photo or a playlist is replaced: nothing is half replaced, and it’s said why', { timeout: 240000 }, async () => {
  const dir = tmp(), data = path.join(dir, 'data'), flag = path.join(dir, 'full'), pre = path.join(dir, 'pre.js');
  // (The app's own disk "fills up" for the files named in the flag file: a few bytes go in, then there's no room.)
  fs.writeFileSync(pre, `const fs = require('fs'), was = fs.writeFileSync;
fs.writeFileSync = (f, d, o) => { let re = ''; try { re = fs.readFileSync(${JSON.stringify(flag)}, 'utf8'); } catch {} if (re && new RegExp(re).test(String(f))) { was(f, 'cut'); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); } return was(f, d, o); };
const wasP = fs.promises.writeFile; fs.promises.writeFile = async (f, d, o) => { let re = ''; try { re = fs.readFileSync(${JSON.stringify(flag)}, 'utf8'); } catch {} if (re && new RegExp(re).test(String(f))) fs.writeFileSync(f, d, o); return wasP(f, d, o); };`);
  const a = await server(data, { NODE_OPTIONS: `--require ${pre}` });
  try {
    await a.req('POST', '/api/login', { password: 'pw-test' });
    await a.req('POST', '/api/profiles', { name: 'Alex', pin: '4821', avatar: 3 });
    const me = (await a.req('GET', '/api/boot')).json.profiles[0];
    await a.req('POST', `/api/profiles/${me.id}/select`, { pin: '4821' });
    const m3u = '#EXTM3U\n#EXTINF:-1,Channel One\nhttp://198.51.100.7/one.m3u8\n';
    const up = await a.raw('POST', '/api/admin/lists/upload?name=Mine&fileName=mine.m3u', Buffer.from(m3u));
    const list = await up.json();
    assert.strictEqual(up.status, 200, JSON.stringify(list));
    const jpg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 1, 2, 3]).toString('base64');
    assert.strictEqual((await a.req('PUT', '/api/me/avatar', { image: jpg })).status, 200);
    const backup = Buffer.from(await (await a.raw('GET', '/api/admin/backup')).arrayBuffer());
    const names = Object.keys(JSON.parse(zlib.gunzipSync(backup)).files);
    const all = () => names.map((n) => { const f = path.join(data, n); return n + ':' + (fs.existsSync(f) ? fs.statSync(f).size : -1); });
    await wait(600); // (what's waiting to be saved)
    const before = all();
    assert.ok(names.length > 3);
    const pin = { 'X-Admin-Pin': '4821' };
    fs.writeFileSync(flag, names[names.length - 1].replace(/[^\w/]/g, '.')); // (room for all of it but the last)
    let r = await a.raw('POST', '/api/admin/restore', backup, pin);
    assert.strictEqual(r.status, 507);
    assert.match((await r.json()).error, /enough room on the server’s disk/);
    assert.deepStrictEqual(all(), before, 'nothing was touched');
    fs.writeFileSync(flag, 'avatars|raw');
    r = await a.req('PUT', '/api/me/avatar', { image: jpg });
    assert.strictEqual(r.status, 507);
    r = await a.raw('PUT', `/api/admin/lists/${list.id}/file`, Buffer.from(m3u.replace('One', 'Two')));
    assert.strictEqual(r.status, 507);
    assert.deepStrictEqual(all(), before, 'the photo and the playlist are still there');
    assert.deepStrictEqual(fs.readdirSync(path.join(data, 'avatars')).filter((x) => /tmp/.test(x)), []);
  } finally { a.stop(); }
});

const { Dvr } = require('../lib/dvr');
const { Media } = require('../lib/media');
/** A recorder that writes a little and goes on until it's stopped. */
function fakeRecorder(dir, body = 'head -c 5000 /dev/zero >> "$last"\nexec sleep 30') {
  const bin = path.join(dir, 'fake-ffmpeg.sh');
  fs.writeFileSync(bin, `#!/bin/sh\nfor a; do last="$a"; done\n${body}\n`);
  fs.chmodSync(bin, 0o755);
  return bin;
}
const newDvr = (dir, deps = {}) => new Dvr(dir, { ffmpeg: () => ({ available: false }), source: () => ({ input: 'x', headers: {} }), programmes: () => [], allowed: () => true, connFree: () => true, ...deps }, { tick: 1e9 });

test('a recording never takes the last of the disk: it stops with room left, says so, and goes on once there’s room', async () => {
  const dir = tmp(), notes = [], bin = fakeRecorder(dir);
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin, available: true, netArgs: () => [] }), notify: (pid, r, what) => notes.push(what) });
  let room = 5e9;
  dvr.room = () => room;
  try {
    const r = dvr.add('p1', { k: 'c1', s: Date.now() - 60e3, e: Date.now() + 3600e3, t: 'Long one' });
    assert.ok(await until(() => r.state === 'recording'));
    const p = dvr.procs.get(r.id).proc;
    room = 700e6;
    await dvr.tick();
    assert.strictEqual(r.state, 'recording', 'not before it has to');
    room = 400e6;
    await dvr.tick();
    assert.ok(await until(() => r.state === 'waiting'), r.state);
    assert.ok(p.signalCode || p.exitCode !== null, 'its recorder has ended');
    assert.match(r.err, /disk is full/);
    assert.strictEqual(dvr.view(r).full, true);
    assert.strictEqual(r.drops, 0, 'the stream didn’t drop');
    r.retry = 0; room = 700e6;
    await dvr.tick(); await dvr.tick();
    assert.strictEqual(r.state, 'waiting', 'not started and stopped over and over at the edge');
    assert.deepStrictEqual(notes, ['started', 'full'], 'told once');
    room = 5e9;
    await dvr.tick();
    assert.strictEqual(r.state, 'recording');
    assert.strictEqual(r.parts, 2);
    // Another that never had room says why, rather than that no connection was free.
    room = 1e6;
    const b = dvr.add('p1', { k: 'c2', s: Date.now() - 60e3, e: Date.now() + 3600e3, t: 'Never' });
    assert.ok(await until(() => b.state === 'waiting'));
    b.e = Date.now() - 1; b.post = 0;
    await dvr.tick();
    assert.strictEqual(b.state, 'failed');
    assert.match(b.err, /disk was full/);
  } finally { dvr.stop(); }
});

test('a recording whose disk fills up before anyone looks isn’t asked of the provider again and again', async () => {
  const dir = tmp(), bin = fakeRecorder(dir, 'head -c 5000 /dev/zero > "$last"\necho "Error writing trailer: No space left on device" >&2\nexit 1');
  let asked = 0;
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin, available: true, netArgs: () => { asked++; return []; } }) });
  dvr.room = () => (asked ? 0 : 5e9);
  try {
    const r = dvr.add('p1', { k: 'c1', s: Date.now() - 60e3, e: Date.now() + 3600e3, t: 'Long one' });
    assert.ok(await until(() => r.state === 'waiting'));
    assert.match(r.err, /disk is full/);
    r.retry = 0;
    await dvr.tick(); await dvr.tick();
    assert.strictEqual(asked, 1);
    assert.strictEqual(r.drops, 0);
  } finally { dvr.stop(); }
});

test('putting a recording’s pieces together never takes the last of the disk either', async () => {
  const dir = tmp(), bin = fakeRecorder(dir, 'head -c 5000 /dev/zero > "$last"');
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin, available: true }) });
  let room = 1e6;
  dvr.room = () => room;
  const made = (n) => {
    const r = dvr.add('p1', { k: 'c' + n, s: Date.now() + 3600e3, e: Date.now() + 7200e3, t: 'Made' });
    r.dir = path.join(dir, 'recordings'); r.parts = n; r.state = 'saving';
    fs.mkdirSync(r.dir, { recursive: true });
    for (let i = 0; i < n; i++) fs.writeFileSync(path.join(r.dir, `${r.id}.${i}.ts`), Buffer.alloc(3000, i + 1));
    return r;
  };
  try {
    const one = made(1), two = made(2);
    await dvr._finish(one);
    assert.strictEqual(one.state, 'done');
    assert.match(one.file, /\.ts$/, 'kept as it was recorded: no room for a second copy');
    await dvr._finish(two);
    assert.strictEqual(two.state, 'failed');
    assert.match(two.err, /disk is full/);
    assert.strictEqual(fs.readdirSync(two.dir).filter((f) => f.startsWith(two.id)).length, 2, 'its pieces are there');
    room = 5e9; two.saveAt = 1;
    await dvr.tick();
    assert.ok(await until(() => two.state === 'done'));
    assert.match(two.file, /\.mp4$/);
  } finally { dvr.stop(); }
});

test('with the disk nearly full, a film’s conversion waits for its viewer instead of filling it, and none is started on a full one', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 240000 }, async () => {
  const dir = tmp(), film = path.join(dir, 'f.ts');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:rate=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '600', '-g', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', film]);
  // (The provider sends it over some seconds. ffmpeg's own -readrate did that, but ffmpeg 8 reads such a film — one picture
  // a second — no faster than it plays.)
  const all = fs.readFileSync(film), srv = require('http').createServer(async (req, res) => {
    const from = +(/bytes=(\d+)-/.exec(req.headers.range || '') || [0, 0])[1];
    res.writeHead(from ? 206 : 200, { 'Content-Type': 'video/mp2t', 'Accept-Ranges': 'bytes', 'Content-Length': all.length - from, ...(from ? { 'Content-Range': `bytes ${from}-${all.length - 1}/${all.length}` } : {}) });
    const step = Math.ceil(all.length / 150);
    for (let i = from; i < all.length && !res.destroyed; i += step) { res.write(all.subarray(i, i + step)); await wait(30); }
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const input = `http://127.0.0.1:${srv.address().port}/f.ts`;
  const m = new Media({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }, dir, () => ({ userAgent: 'x' }));
  await m.detect();
  let room = 1e9;
  m.room = async () => room;
  const pieces = (s) => fs.readdirSync(s.dir).filter((f) => /^seg/.test(f)).length;
  try {
    const s = await m.startSession({ input, live: false, label: 'film' });
    const look = async (fn) => until(async () => { await m._keepRoom(); return fn(); }, 25000);
    assert.ok(await look(() => s.held), 'held');
    const n = pieces(s);
    assert.ok(n > 45 && n < 140, String(n));
    await wait(400);
    assert.ok(pieces(s) <= n + 1, 'nothing more is made');
    s.at = n - 5; // (watched on)
    assert.ok(await look(() => !s.held), 'goes on for its viewer');
    // Next to nothing left: what was watched long ago goes, not what's near.
    room = 1e6; s.at = 90;
    assert.ok(await look(() => pieces(s) && !fs.existsSync(path.join(s.dir, 'seg00010.ts'))));
    assert.ok(fs.existsSync(path.join(s.dir, 'seg00020.ts')) && fs.existsSync(path.join(s.dir, 'seg00000.ts')));
    await assert.rejects(m.startSession({ input, live: false }), (e) => e.status === 503 && /disk is full/.test(e.message));
    room = 5e9; s.at = 0;
    assert.ok(await look(() => !s.held && s.exited), 'with room again, all of it');
    assert.strictEqual(s.code, 0);
  } finally { srv.closeAllConnections(); srv.close(); m.stopAll(); clearInterval(m._reaper); clearInterval(m._roomer); }
});

test('a programme set to record follows the guide when its time moves, and one that runs over is recorded to its end', async () => {
  const dir = tmp(), bin = fakeRecorder(dir), H = 3600e3, now = Date.now();
  let guide = [];
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin, available: true, netArgs: () => [] }), programmes: (k, a, b) => guide.filter((x) => x.k === k && x.s < b && x.e > a) });
  dvr.room = () => 5e9;
  const P = (k, t, s, e, more) => ({ k, t, s: now + s * H, e: now + e * H, ...more });
  const at = (r) => [(r.s - now) / H, (r.e - now) / H];
  try {
    const film = dvr.add('p1', P('c1', 'The Film', 2, 4));
    const news1 = dvr.add('p1', P('c2', 'News', 2, 2.5)), news2 = dvr.add('p1', P('c2', 'News', 2.5, 3));
    const other = dvr.add('p1', P('c3', 'Series', 2, 3, { st: 'One' }));
    const gone = dvr.add('p1', P('c4', 'Gone', 2, 3));
    const match = dvr.add('p1', P('c5', 'The Match', -1, 1));
    const rule = dvr.addRule('p1', { k: 'c6', t: 'Show' });
    guide = [P('c6', 'Show', 5, 6, { st: 'A' })];
    dvr.scan(rule);
    const show = dvr.of('p1').find((x) => x.rule);
    assert.ok(await until(() => match.state === 'recording'));
    guide = [P('c1', 'A Match', 1, 2.75), P('c1', 'The Film', 2.75, 4.75), P('c1', 'The Film', 7, 9),
      P('c2', 'News', 2.25, 2.75), P('c2', 'News', 2.75, 3.25),
      P('c3', 'Series', 2.25, 3.25, { st: 'Two' }),
      P('c4', 'Something else', 2, 3),
      P('c5', 'The Match', -1, 1.5), P('c6', 'Show', 5, 6.5, { st: 'A' })];
    dvr.scan();
    assert.deepStrictEqual(at(film), [2.75, 4.75]);
    assert.deepStrictEqual([at(news1), at(news2)], [[2.25, 2.75], [2.75, 3.25]]);
    assert.deepStrictEqual(at(other), [2, 3], 'not another episode');
    assert.deepStrictEqual(at(gone), [2, 3], 'nor another programme');
    assert.deepStrictEqual(at(match), [-1, 1.5], 'the one running goes on');
    assert.deepStrictEqual(at(show), [5, 6.5]);
    guide = [P('c5', 'The Match', -1, 0.5)];
    dvr.scan();
    assert.deepStrictEqual(at(match), [-1, 1.5], 'and isn’t cut short');
    assert.strictEqual(dvr.of('p1').length, 7);
  } finally { dvr.stop(); }
});

test('a recording of an HEVC channel is marked as Apple’s players need it', { skip: !(hasFfmpeg && /libx265/.test(String(spawnSync('ffmpeg', ['-v', 'error', '-encoders']).stdout))) && 'no ffmpeg with HEVC', timeout: 240000 }, async () => {
  const dir = tmp();
  const m = new Media({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }, dir, () => ({ userAgent: 'x' }));
  await m.detect();
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin: 'ffmpeg', available: true }), vcodec: async (f) => ((await m.probe(f)) || {}).vcodec });
  try {
    for (const [enc, tag] of [['libx265', 'hvc1'], ['libx264', 'avc1']]) {
      const r = dvr.add('p1', { k: enc, s: Date.now() + 3600e3, e: Date.now() + 7200e3, t: 'Made' });
      r.dir = dir; r.parts = 1; r.state = 'saving';
      spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=10', '-t', '2', '-c:v', enc, '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-f', 'mpegts', path.join(dir, `${r.id}.0.ts`)]);
      await dvr._finish(r);
      assert.match(r.file, /\.mp4$/);
      assert.match(String(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_tag_string', '-of', 'csv=p=0', r.file]).stdout), new RegExp(tag));
    }
  } finally { dvr.stop(); m.stopAll(); clearInterval(m._reaper); }
});

test('a download of an interlaced film has no comb lines, and of an HDR one ordinary colours', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 240000 }, async () => {
  const dir = tmp(), film = path.join(dir, 'dvd.mpg'), { Writable } = require('stream');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=50', '-t', '3', '-vf', 'tinterlace=mode=interleave_top,setfield=tff', '-c:v', 'mpeg2video', '-flags', '+ildct+ilme', '-q:v', '2', film]);
  const m = new Media({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }, dir, () => ({ userAgent: 'x', transcodePreset: 'ultrafast' }));
  await m.detect();
  const download = (input, o) => new Promise((ok, no) => {
    const out = [], res = new Writable({ write(c, e, cb) { out.push(c); cb(); } });
    res.writeHead = () => {};
    res.on('finish', () => { const f = path.join(dir, 'out.mp4'); fs.writeFileSync(f, Buffer.concat(out)); ok(f); }).on('error', no);
    m.mp4(input, { transcode: true, ...o }, {}, res, 'x.mp4');
  });
  try {
    const pr = await m.probe(film);
    assert.ok(pr.field, 'it says it’s interlaced');
    const f = await download(film, { interlaced: !!pr.field });
    const said = String(spawnSync('ffmpeg', ['-hide_banner', '-i', f, '-vf', 'idet', '-an', '-f', 'null', '-']).stderr);
    const n = [...said.matchAll(/Multi frame detection: TFF:\s*(\d+) BFF:\s*(\d+) Progressive:\s*(\d+)/g)].pop();
    assert.ok(n && +n[3] > 60 && +n[1] + +n[2] < 10, n && n[0]);
    if (m.canTonemap) {
      const hdr = path.join(dir, 'hdr.mkv');
      spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10', '-t', '1', '-vf', 'format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc', '-c:v', 'libx264', hdr]);
      const p = await m.probe(await download(hdr, { hdr: m.hdrKind(await m.probe(hdr)) }));
      assert.strictEqual(p.transfer, 'bt709');
    }
  } finally { m.stopAll(); clearInterval(m._reaper); }
});

test('a recording under way when the server restarts goes on after it, however long the channels take to be read', async () => {
  const dir = tmp(), bin = fakeRecorder(dir);
  fs.writeFileSync(path.join(dir, 'dvr.json'), JSON.stringify({ recs: ['recording', 'scheduled'].map((state, i) => ({ id: 'r' + i, pid: 'p1', k: 'c' + i, t: 'On now', s: Date.now() - 60e3, e: Date.now() + 3600e3, pre: 1, post: 2, state, started: 1, parts: i ? 0 : 1, drops: 0 })) }));
  let channels = false;
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin, available: true, netArgs: () => [] }), ready: () => channels, source: () => (channels ? { input: 'x', headers: {} } : null) });
  dvr.room = () => 5e9;
  try {
    await dvr.tick();
    channels = true;
    await dvr.tick();
    assert.deepStrictEqual(dvr.of('p1').map((r) => [r.state, r.parts, r.err]), [['recording', 2, ''], ['recording', 1, '']]);
  } finally { dvr.stop(); }
});

test('a film’s AAC sound goes out as it is when the picture is only copied; sound that can’t is still made into AAC', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 240000 }, async () => {
  const dir = tmp(), F = (n) => path.join(dir, n);
  const V = ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:rate=10', '-f', 'lavfi', '-i', 'sine=440:sample_rate=48000', '-t', '20', '-g', '20', '-c:v', 'libx264', '-preset', 'ultrafast'];
  spawnSync('ffmpeg', [...V, '-ac', '2', '-c:a', 'aac', F('a.mkv')]);
  spawnSync('ffmpeg', [...V, '-ac', '6', '-c:a', 'aac', F('six.mkv')]);
  spawnSync('ffmpeg', [...V, '-ac', '2', '-c:a', 'flac', F('b.mkv')]);
  const m = new Media({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }, dir, () => ({ userAgent: 'x' }));
  await m.detect();
  const sound = async (f) => (await m.probe(F(f))).audio[0];
  // (The sound's packets, as they are in a file: the same ones when it was copied.)
  const packets = (args) => String(spawnSync('ffmpeg', ['-v', 'error', ...args, '-map', '0:a', '-c', 'copy', '-bsf:a', 'noise=drop=0', '-f', 'framemd5', '-'], { maxBuffer: 1 << 26 }).stdout).split('\n').filter((l) => /^0,/.test(l)).map((l) => l.split(',').pop().trim());
  try {
    assert.ok(m.soundCopies(await sound('a.mkv')));
    assert.ok(!m.soundCopies(await sound('six.mkv')), 'more than two channels: brought down to two, as before');
    assert.ok(!m.soundCopies(await sound('b.mkv')) && !m.soundCopies(null) && !m.soundCopies({ codec: 'aac', channels: 2, prof: 'xHE-AAC' }));
    for (const seek of [0, 9]) {
      const s = await m.startSession({ input: F('a.mkv'), live: false, seek, keyed: true, copySound: true, vcodec: 'h264' });
      assert.ok(await until(() => s.exited));
      assert.strictEqual(s.code, 0);
      const joined = F('j.ts');
      fs.writeFileSync(joined, Buffer.concat(fs.readdirSync(s.dir).filter((f) => /^seg/.test(f)).sort().map((f) => fs.readFileSync(path.join(s.dir, f)))));
      spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', joined, '-map', '0:a', '-c', 'copy', F('j.mkv')]);
      // (ffmpeg 8.1 may end the very last piece a little differently.)
      const was = new Set(packets(['-i', F('a.mkv')])), now = packets(['-i', F('j.mkv')]);
      assert.ok(now.length > 400 && now.filter((x) => !was.has(x)).length <= 1, `from ${seek}: the very same sound (${now.filter((x) => was.has(x)).length} of ${now.length})`);
      if (seek) assert.ok(s.offset <= 9 && s.offset > 6, String(s.offset));
    }
    // (Refused by ffmpeg after all: started again, making AAC of it.)
    const start = m._start, asked = [];
    m._start = async (o) => { asked.push(o.copySound); if (o.copySound) throw Object.assign(new Error('x'), { status: 502, stderr: 'MPEG-4 AOT 42 is not allowed in ADTS' }); return start.call(m, o); };
    await m.startSession({ input: F('a.mkv'), live: false, copySound: true, vcodec: 'h264' });
    assert.deepStrictEqual(asked, [true, false]);
  } finally { m.stopAll(); clearInterval(m._reaper); }
});

test('a recorder that runs but gets nothing any more is started again', async () => {
  const dir = tmp(), bin = fakeRecorder(dir);
  const dvr = newDvr(dir, { ffmpeg: () => ({ bin, available: true, netArgs: () => [] }) });
  dvr.room = () => 5e9;
  let now = Date.now();
  dvr.now = () => now;
  try {
    const r = dvr.add('p1', { k: 'c1', s: now - 60e3, e: now + 3600e3, t: 'Stuck' });
    const part = () => path.join(dvr.dirOf(r), `${r.id}.0.ts`);
    assert.ok(await until(() => r.state === 'recording' && fs.existsSync(part()) && fs.statSync(part()).size));
    for (let i = 0; i < 12; i++) { now += 10e3; fs.appendFileSync(part(), 'x'); await dvr.tick(); }
    assert.strictEqual(r.state, 'recording', 'left alone while it grows');
    for (let i = 0; i < 5; i++) { now += 10e3; await dvr.tick(); }
    assert.strictEqual(r.state, 'recording', 'a pause is no reason');
    now += 20e3; await dvr.tick();
    assert.ok(await until(() => r.state === 'waiting'));
    now += 10e3; await dvr.tick();
    assert.deepStrictEqual([r.state, r.parts, r.drops], ['recording', 2, 1]);
  } finally { dvr.stop(); }
});

test('a film paused in a tab in the background keeps its conversion, though the browser lets it speak only once a minute', async () => {
  const dir = tmp(), m = new Media({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }, dir, () => ({}));
  clearInterval(m._reaper);
  const now = Date.now(), proc = { kill() {} };
  const add = (id, o) => m.sessions.set(id, { id, dir: path.join(dir, id), proc, live: false, startedAt: now - 400e3, lastAccess: now - 62e3, pinged: true, ...o });
  add('paused', {}); add('left', { lastAccess: now - 90e3 }); add('new', { startedAt: now - 100e3 }); add('channel', { live: true }); add('other', { pinged: false });
  m._reap();
  assert.deepStrictEqual([...m.sessions.keys()], ['paused']);
});

test('a file that couldn’t be written whole isn’t left behind, taking the last of a full disk', async () => {
  const dir = tmp(), was = [fs.writeFileSync, fs.promises.writeFile], saw = [console.error, console.warn];
  const f = new JsonFile(path.join(dir, 'big.json'), {}, { delay: 1e6 }), s = new ShardedJson(path.join(dir, 'meta'), { delay: 1e6 });
  fs.writeFileSync = (p, d, o) => { was[0](p, String(d).slice(0, 5), o); throw full(); };
  fs.promises.writeFile = async (p, d) => fs.writeFileSync(p, d);
  console.error = console.warn = () => {};
  const left = () => [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, 'meta'))].filter((x) => /tmp/.test(x));
  try {
    f.data.x = 1; f.flush(true); assert.deepStrictEqual(left(), []);
    await f.written(); assert.deepStrictEqual(left(), []);
    s.data.m.a = 1; s.flushNow(); assert.deepStrictEqual(left(), []);
    await s.flush(); assert.deepStrictEqual(left(), []);
  } finally { [fs.writeFileSync, fs.promises.writeFile] = was; [console.error, console.warn] = saw; clearTimeout(f._timer); clearTimeout(s._timer); f._fails = 0; JsonFile.all.delete(f); s.dirty.clear(); }
});

test('download audio follows a language across episodes and avoids commentary unless specifically picked', () => {
  const { downloadAudio } = require('../lib/download-audio');
  const choose = (tracks, opts) => downloadAudio(tracks.map((t, i) => ({ i, ...t })), opts, (codec) => codec !== 'ac4');
  const de = { lang: 'deu' }, en = { lang: 'eng' }, side = { lang: 'ger', side: true }, pref = { audioLang: 'de' };
  assert.strictEqual(choose([en, de], pref).audioTrack, 1);
  assert.strictEqual(choose([{ lang: 'ger' }, en], pref).audioTrack, 0);
  assert.strictEqual(choose([side, en, de], pref).audioTrack, 2);
  assert.strictEqual(choose([side, en], pref).audioTrack, 1);
  assert.strictEqual(choose([side, en], { audio: 0 }).audioTrack, 0);
  assert.strictEqual(choose([en, { ...de, codec: 'ac4' }], pref).audioTrack, 0);
  assert.strictEqual(choose([en, de], {}).audioTrack, 0);
  assert.ok(choose([{ codec: 'ac4' }], pref).noAudio);
});

test('an original MP4 download keeps all tracks by default and just the chosen one on request', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120000 }, async () => {
  const dir = tmp(), library = path.join(dir, 'library'), film = path.join(library, 'A film (2019).mp4');
  fs.mkdirSync(library);
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440', '-f', 'lavfi', '-i', 'sine=frequency=660',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=deu', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', film]);
  assert.strictEqual(made.status, 0, String(made.stderr));
  const password = require('crypto').randomUUID(), pin = String(require('crypto').randomInt(100000, 1000000));
  const a = await server(path.join(dir, 'data'), { SITE_PASSWORD: password });
  try {
    await a.req('POST', '/api/login', { password });
    await a.req('POST', '/api/profiles', { name: 'Alex', pin });
    const me = (await a.req('GET', '/api/boot')).json.profiles[0];
    await a.req('POST', `/api/profiles/${me.id}/select`, { pin });
    await a.req('POST', '/api/admin/lists', { type: 'folder', folders: [library] });
    let k;
    assert.ok(await until(async () => { const c = (await a.req('GET', '/api/catalog')).json; k = c?.items?.[0]?.k; return k; }, 30000));
    const get = async (q) => {
      const r = await a.raw('GET', '/api/download/' + k + q);
      assert.strictEqual(r.status, 200);
      return Buffer.from(await r.arrayBuffer());
    };
    assert.ok((await get('')).equals(fs.readFileSync(film)));
    for (const [q, lang] of [['?audio=0', 'eng'], ['?audio=1', 'deu'], ['?height=480&audioLang=de', 'deu']]) {
      const input = await get(q);
      const pr = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name:stream_tags=language', '-of', 'json', 'pipe:0'], { input });
      assert.strictEqual(pr.status, 0, String(pr.stderr));
      const tracks = JSON.parse(pr.stdout).streams;
      assert.deepStrictEqual(tracks.map((t) => t.codec_name), ['h264', 'aac']);
      assert.strictEqual(tracks[1].tags.language, lang);
    }
  } finally { a.stop(); }
});

test('a download broken off goes on from where it was, when it’s still the same file', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 240000 }, async () => {
  const dir = tmp(), http = require('http'), film = path.join(dir, 'f.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=128x96:rate=10', '-f', 'lavfi', '-i', 'sine', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', film]);
  let buf = fs.readFileSync(film), ranges = true;
  const size = buf.length, asked = [];
  const prov = http.createServer((q, r) => {
    const m = ranges && /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), a = m ? +m[1] : 0, b = m && m[2] ? +m[2] : buf.length - 1;
    if (!/Lavf/.test(q.headers['user-agent'])) asked.push(q.headers.range || '');
    r.writeHead(m ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': b - a + 1, ...(ranges ? { 'Accept-Ranges': 'bytes' } : {}), ...(m ? { 'Content-Range': `bytes ${a}-${b}/${buf.length}` } : {}) });
    r.end(buf.subarray(a, b + 1));
  });
  await new Promise((ok) => prov.listen(0, '127.0.0.1', ok));
  const a = await server(path.join(dir, 'data'));
  try {
    await a.req('POST', '/api/login', { password: 'pw-test' });
    await a.req('POST', '/api/profiles', { name: 'Alex', pin: '4821', avatar: 3 });
    const me = (await a.req('GET', '/api/boot')).json.profiles[0];
    await a.req('POST', `/api/profiles/${me.id}/select`, { pin: '4821' });
    await a.raw('POST', '/api/admin/lists/upload?name=Mine&fileName=mine.m3u', Buffer.from(`#EXTM3U\n#EXTINF:-1 group-title="Films",A Film (2019)\nhttp://127.0.0.1:${prov.address().port}/movie/f.mp4\n`));
    let k = '';
    assert.ok(await until(async () => { const c = (await a.req('GET', '/api/catalog')).json; k = c && c.items && c.items[0] && c.items[0].k; return k; }, 60000));
    const get = async (h) => { const r = await a.raw('GET', `/api/download/${k}`, undefined, h); return { r, body: Buffer.from(await r.arrayBuffer()) }; };
    const all = await get({});
    assert.deepStrictEqual([all.r.status, all.r.headers.get('accept-ranges'), all.body.equals(buf)], [200, 'bytes', true]);
    const tag = all.r.headers.get('etag');
    assert.match(tag, /^"\w+"$/);
    const rest = await get({ Range: 'bytes=1000-', 'If-Range': tag });
    assert.deepStrictEqual([rest.r.status, rest.r.headers.get('content-range'), rest.r.headers.get('etag'), rest.body.equals(buf.subarray(1000))], [206, `bytes 1000-${size - 1}/${size}`, tag, true]);
    // Another file there now, or a provider that takes no ranges: all of it.
    const other = await get({ Range: 'bytes=1000-', 'If-Range': '"else"' });
    assert.deepStrictEqual([other.r.status, other.body.length], [200, size]);
    ranges = false;
    const whole = await get({ Range: 'bytes=1000-', 'If-Range': tag });
    assert.deepStrictEqual([whole.r.status, whole.body.length, whole.r.headers.get('etag')], [200, size, null]);
    assert.ok(asked.includes('bytes=1000-'));
  } finally { a.stop(); prov.close(); prov.closeAllConnections(); }
});

test('a recording that waits to go on can be stopped and kept, and deleting it says what goes', async () => {
  const vm = require('vm'), said = [];
  const V = { t: (s) => s, tm: (s) => s, esc: String, icon: () => '', plural: () => '', fmtDay: () => '', fmtClock: () => '', fmtSize: () => '', entry: () => null, on() {}, emit() {}, pageHead: () => '', $: () => ({}), $$: () => [], adminExtraTabs: [], adminTabs: {}, confirm: (q) => { said.push(q); return Promise.resolve(false); }, route: (n, f) => { V.page = f; }, api: () => Promise.resolve({ can: true, ffmpeg: true, rules: [], recs: [] }), router: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'web/js/dvr.js'), 'utf8'), { V, S: { profile: { id: 'p1' } }, window: {}, document: { activeElement: null, addEventListener() {} }, setInterval() {}, clearInterval() {}, setTimeout, location: {} });
  const now = Date.now(), base = { id: 'r', k: 'c', t: 'Film', s: now - 60e3, e: now + 3600e3, state: 'waiting' };
  for (const [r, stop] of [[{ ...base, started: now - 50e3 }, true], [{ ...base, started: 0 }, false]]) {
    V.dvr.state = { can: true, ffmpeg: true, rules: [], recs: [r] };
    const acts = [0];
    V.dvr.progActions({ k: 'c', t: 'live' }, { s: r.s, e: r.e, t: 'Film' }, acts);
    assert.strictEqual(acts[1].label, stop ? 'Stop recording' : 'Don’t record');
    V.dvr.cancel(r);
    assert.match(said.pop(), stop ? /delete what’s been recorded/ : /^Don’t record/);
  }
});

test('the sound of a converted download is in step with its picture', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 240000 }, async () => {
  const dir = tmp(), film = path.join(dir, 'f.mkv'), { Writable } = require('stream');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10', '-f', 'lavfi', '-i', 'sine', '-t', '5', '-c:v', 'libx264', '-bf', '2', '-x264-params', 'b-adapt=0', '-c:a', 'aac', film]);
  const m = new Media({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }, dir, () => ({ userAgent: 'x' }));
  const starts = (f) => String(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,start_time', '-of', 'csv=p=0', f]).stdout).trim().split('\n').map((l) => Number(l.split(',')[1]));
  await m.detect();
  try {
    for (const copySound of [false, true]) {
      const f = path.join(dir, copySound + '.mp4');
      await new Promise((ok, no) => {
        const out = [], res = new Writable({ write(c, e, cb) { out.push(c); cb(); } });
        res.writeHead = () => {};
        res.on('finish', () => { fs.writeFileSync(f, Buffer.concat(out)); ok(); }).on('error', no);
        m.mp4(film, { transcode: false, copySound }, {}, res, 'x.mp4');
      });
      const [v, a] = starts(f);
      assert.ok(Math.abs(v - a) < 0.05, `${v} ${a}`); // (0.2 s: the two pictures out of order)
    }
  } finally { m.stopAll(); clearInterval(m._reaper); }
});

test('a recording or a media-folder file whose sound the browser can’t decode is converted, as a provider’s film is', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web/js/player.js'), 'utf8');
  const PP = {};
  new Function('PP', 'S', 'V', 'setTimeout', /PP\._checkSound = function[\s\S]*?\n\};\n/.exec(src)[0])(PP, { settings: { ffmpeg: true } }, { mbSupported: () => false, t: (s) => s }, (f) => { later = f; });
  let later = null;
  for (const [via, sound, want] of [['local', 0, 'remux'], ['local', 5000, undefined], ['direct', 0, 'remux'], ['session', 0, undefined]]) {
    let got; later = null;
    const v = { currentTime: 10, webkitAudioDecodedByteCount: sound };
    PP._checkSound.call({ attempt: { via, kind: 'native' }, video: v, token: 1, vod: true, it: {}, position: 14, osd() {}, load: (it, o) => { got = o.force; } });
    v.currentTime = 14;
    if (later) later();
    assert.strictEqual(got, want, via + ' ' + sound);
  }
});
