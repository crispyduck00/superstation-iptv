'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buffer } = require('stream/consumers');
const { PassThrough, Readable } = require('stream');
const { originalExt, openOriginal, sendOriginal } = require('../lib/original-file');

const film = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(80000, 0x55)]);
const src = { input: 'https://example.invalid/video.mkv?edition=2' };
const proxy = { headers: () => ({}) };
const options = (data, headers = {}, status = 200) => ({
  proxy, signal: new AbortController().signal,
  fetchAny: async () => new Response(data, { status, headers: { 'Content-Length': String(data.length), ...headers } }),
});

test('a folder download keeps the entire file without a provider request or conversion', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'original-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'Film.MKV');
  fs.writeFileSync(input, film);
  const f = await openOriginal({ input, local: true }, { signal: new AbortController().signal });
  assert.equal(f.ext, '.mkv');
  assert.equal(f.size, film.length);
  assert.deepEqual(await buffer(f.stream), film);
});

test('an original file uses one request and sends an attachment with the extension of the selected copy', async () => {
  const response = new PassThrough();
  const body = buffer(response);
  let headers, calls = 0;
  response.writeHead = (status, h) => { assert.equal(status, 200); headers = h; };
  await sendOriginal(src, { method: 'GET' }, response, 'The Film', {
    proxy,
    fetchAny: async (url, opts) => {
      calls++;
      assert.equal(url, src.input);
      assert.equal(opts.headers['Accept-Encoding'], 'identity');
      const body = Readable.toWeb(Readable.from([film.subarray(0, 3), film.subarray(3, 244), film.subarray(244)]));
      return new Response(body, { headers: { 'Content-Length': film.length, 'Content-Disposition': 'inline' } });
    },
  });
  assert.equal(calls, 1);
  assert.equal(headers['Content-Length'], film.length);
  assert.equal(headers['Content-Disposition'], "attachment; filename*=UTF-8''The%20Film.mkv");
  assert.deepEqual(await body, film);
});

test('manifest, unsupported protocol, error page, partial, unlimited and truncated responses fail closed', async () => {
  for (const input of ['https://example.invalid/stream.m3u8', 'https://example.invalid/movie.mpd', 'ftp://example.invalid/f.mp4', 'file:///movie.mkv', 'https://example.invalid/test.exe']) {
    assert.throws(() => originalExt({ input }), { status: 415 });
  }
  await assert.rejects(openOriginal(src, options('#EXTM3U\n#EXTINF:2\nfilm.ts')), { status: 415 });
  await assert.rejects(openOriginal(src, options(film, { 'Content-Type': 'text/html' })), { status: 415 });
  await assert.rejects(openOriginal(src, options(film, {}, 206)), { status: 502 });
  await assert.rejects(openOriginal(src, { ...options(film), fetchAny: async () => new Response(film) }), { status: 415 });
  const f = await openOriginal(src, options(film, { 'Content-Length': String(film.length + 1) }));
  await assert.rejects(buffer(f.stream), { status: 502 });
});

test('checking an attachment by HEAD and cancelling before transfer do not open a provider connection', async () => {
  const response = new PassThrough();
  response.writeHead = (status) => assert.equal(status, 200);
  let calls = 0;
  const opts = { proxy, fetchAny: () => { calls++; } };
  await sendOriginal(src, { method: 'HEAD' }, response, 'Title', opts);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(openOriginal(src, { ...opts, signal: stop.signal }));
  assert.equal(calls, 0);
});
