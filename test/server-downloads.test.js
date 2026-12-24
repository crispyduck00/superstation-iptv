'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ServerDownloads, install } = require('../lib/server-downloads');
const { Held } = require('../lib/held');
const { JsonFile } = require('../lib/store');

const admin = { id: 'alice', admin: true }, viewer = { id: 'bob' };
const request = { destination: 'dest', keys: ['a'], height: 480, audioLang: 'de' };

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-downloads-'));
  const dir = path.join(root, 'videos');
  fs.mkdirSync(dir);
  const list = { id: 'dest', type: 'folder', name: 'Videos', folders: [dir] };
  const catalogue = {
    a: { k: 'a', t: 'movie', n: 'Trees', y: 2020 },
    b: { k: 'b', t: 'episode', show: 'Birds', n: 'Birds S01E02', sk: 's', s: 1, e: 2 },
    c: { k: 'c', t: 'episode', show: 'Birds', n: 'Birds S01E03', sk: 's', s: 1, e: 3 },
    d: { k: 'd', t: 'live', n: 'News' },
  };
  const state = { used: 0, refreshed: [], converted: [] };
  const item = (ctx, k) => {
    assert.ok(ctx.profile);
    if (!catalogue[k] || catalogue[k].locked) throw new Error('Unavailable');
    return catalogue[k];
  };
  const deps = {
    D: root, changed() {}, settings: () => ({}), accounts: { realProfile: (id) => [admin, viewer].find((p) => p.id === id) },
    lists: { all: () => [list], refresh: async (id) => state.refreshed.push(id) },
    L: {}, item, itemAsync: async (ctx, k) => item(ctx, k), copiesFor: () => [-1],
    inputOf: (it) => ({ input: 'https://example.invalid/' + it.k, headers: { authorization: 'private' } }),
    dlSpot: () => ({ lid: 'provider', limit: 1 }), held: new Held({ used: () => state.used }),
    media: {
      canDecode: () => true, soundCopies: () => true, hdrKind: () => '',
      probe: async (p) => ({
        height: 720, duration: p.endsWith('.part') && state.short ? 10 : 120, vcodec: 'h264', acodec: 'aac',
        audio: (p.endsWith('/c') ? ['deu', 'eng'] : ['eng', 'deu']).map((lang, i) => ({ i, lang, codec: 'aac' })),
      }),
      mp4(input, opts, req, out) { state.converted.push(opts); out.end('video'); },
    },
  };
  const open = () => {
    const queue = new ServerDownloads(deps);
    queue.wake = () => {}; // advance one job explicitly
    return queue;
  };
  t.after(() => {
    JsonFile.flushAll();
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('server-downloads-')) {
      fs.rmSync(root, { force: true, recursive: true });
    }
  });
  const queue = open(), enable = (access = 'admin') => queue.configure({ destinations: [list.id], access });
  return { root, dir, list, state, deps, catalogue, queue, open, enable };
}

test('only an admin opts in, guests are excluded and each profile sees its own jobs', async (t) => {
  const { deps, dir } = setup(t);
  const routes = new Map();
  const q = install({
    ...deps, route(method, url, fn) { routes.set(method + ' ' + url, fn); },
    requireProfile: (ctx) => ctx.profile,
    requireAdmin(ctx) { if (!ctx.profile.admin) throw new Error('Admin required'); },
    readObj: async (req) => req.body,
  });
  q.wake = () => {};
  const call = async (method, profile, body, id) => routes.get(method)({ body }, null, { id }, null, { profile });
  const adminPath = '/api/admin/server-downloads', userPath = '/api/server-downloads';
  const allow = { destinations: ['dest'], access: 'everyone' };
  await assert.rejects(call('PUT ' + adminPath, viewer, allow), /Admin required/);
  await assert.rejects(call('GET ' + userPath, { guest: true }), { status: 403 });
  assert.deepEqual((await call('GET ' + userPath, viewer)).destinations, []);
  await call('PUT ' + adminPath, admin, allow);
  const a = await call('POST ' + userPath, admin, request);
  assert.equal(a.jobs.length, 1);
  const b = await call('GET ' + userPath, viewer);
  assert.deepEqual(b.destinations, [{ id: 'dest', name: 'Videos' }]);
  assert.equal(b.jobs.length, 0);
  assert.equal(JSON.stringify(a).includes(dir), false);
  await call('DELETE ' + userPath + '/:id', admin, {}, a.jobs[0].id);
  assert.equal(q.data.jobs[0].state, 'cancelled');
  await call('PUT ' + adminPath, admin, { ...allow, destinations: [] });
  assert.equal(q.enabled(), false);
});

test('disabled by default, opt-in and profile permissions are checked again on execution', async (t) => {
  const { queue, enable, deps, state } = setup(t);
  assert.equal(queue.enabled(), false);
  await assert.rejects(queue.add(admin, request), { status: 409 });
  await assert.rejects(queue.configure({ destinations: ['/tmp'], access: 'admin' }), { status: 409 });
  await enable();
  await assert.rejects(queue.add(viewer, request), { status: 403 });
  await enable('everyone');
  await assert.rejects(queue.add({ guest: true }, request), { status: 403 });
  await assert.rejects(queue.add(viewer, { ...request, keys: ['a', 'd'] }), { status: 400 });
  assert.equal(queue.data.jobs.length, 0);
  await queue.add(viewer, request);
  const id = queue.data.jobs[0].id;
  assert.throws(() => queue.change({ id: 'other' }, id, 'cancel'), { status: 404 });
  deps.settings = () => ({ allowDownloads: false });
  await queue.next();
  assert.equal(queue.data.jobs[0].state, 'failed');
  assert.equal(state.converted.length, 0);
});

test('serial queue survives restart, reorders, selects one track by language per episode and refreshes the destination', async (t) => {
  const { queue, open, dir, enable, state } = setup(t);
  await enable();
  await queue.add(admin, { ...request, keys: ['b', 'c'] });
  const [, second] = queue.data.jobs;
  queue.change(admin, second.id, 'up');
  queue.data.jobs[0].state = 'running';
  const temp = path.join(dir, '.download-' + second.id + '.part');
  fs.writeFileSync(temp, 'stale');
  JsonFile.flushAll();
  const next = open();
  next.start();
  await next.next();
  assert.deepEqual(next.data.jobs.map((j) => [j.k, j.state]), [['c', 'done'], ['b', 'queued']]);
  assert.equal(fs.existsSync(temp), false);
  await next.next();
  assert.deepEqual(state.refreshed, ['dest', 'dest']);
  assert.deepEqual(state.converted.map((o) => [o.height, o.transcode, o.audioTrack]), [[480, true, 0], [480, true, 1]]);
  assert.equal(fs.readFileSync(path.join(dir, 'shows', 'Birds', 'Season 1', 'Birds S01E02.mp4'), 'utf8'), 'video');
  assert.doesNotMatch(JSON.stringify(next.data.jobs), /example\.invalid|authorization/);
  assert.doesNotMatch(JSON.stringify(await next.view(admin)), /example\.invalid|authorization|alice/);
});

test('waits for the provider slot, gives way, cancels cleanly, retries without overwriting', async (t) => {
  const { queue, deps, state, dir, enable } = setup(t);
  await enable();
  state.used = 1;
  await queue.add(admin, request);
  await queue.next();
  const [job] = queue.data.jobs;
  assert.equal(job.state, 'waiting');
  assert.equal(state.converted.length, 0);
  state.used = 0;
  const convert = deps.media.mp4;
  deps.media.mp4 = (input, opts, req, out) => {
    out.write('some bytes');
    deps.held.giveWay('provider', 1, 1);
  };
  await queue.next();
  assert.equal(job.state, 'waiting');
  deps.held.gave.clear();
  deps.media.mp4 = (input, opts, req, out) => {
    out.write('some bytes');
    queue.change(admin, job.id, 'cancel');
  };
  await queue.next();
  assert.equal(job.state, 'cancelled');
  assert.equal(deps.held.count('provider'), 0);
  assert.deepEqual(fs.readdirSync(dir), ['movies']);
  queue.change(admin, job.id, 'retry');
  deps.media.mp4 = convert;
  await queue.next();
  assert.equal(queue.data.jobs[0].state, 'done');
  const file = path.join(dir, 'movies', 'Trees (2020).mp4');
  fs.writeFileSync(file, 'original');
  await queue.add(admin, request);
  await queue.next();
  assert.equal(queue.data.jobs[1].state, 'failed');
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
});

test('rejects a replaced mount, incomplete output and a symlinked destination', async (t) => {
  const { queue, enable, state, dir, root } = setup(t);
  await enable();
  await queue.add(admin, request);
  fs.renameSync(dir, path.join(root, 'previous'));
  fs.mkdirSync(dir);
  await queue.next();
  assert.equal(queue.data.jobs[0].state, 'failed');
  assert.deepEqual(fs.readdirSync(dir), []);
  await enable();
  state.short = true;
  await queue.add(admin, request);
  await queue.next();
  assert.equal(queue.data.jobs[1].state, 'failed');
  assert.deepEqual(fs.readdirSync(dir), ['movies']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'movies')), []);
  state.short = false;
  fs.symlinkSync(path.join(root, 'previous'), path.join(dir, 'shows'), 'junction');
  await queue.add(admin, { ...request, keys: ['b'] });
  await queue.next();
  assert.equal(queue.data.jobs[2].state, 'failed');
  assert.equal(fs.existsSync(path.join(root, 'previous', 'Birds')), false);
  assert.deepEqual(state.refreshed, []);
});
