// MP4 downloads: simulate ffmpeg's two pipes and its exit separately, without needing an Intel GPU.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const cp = require('node:child_process');

const calls = [];
const spawn = cp.spawn;
cp.spawn = (bin, args) => {
  const proc = Object.assign(new EventEmitter(), {
    args, stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { this.killed = true; },
    async output(bytes, error) {
      const read = once(this.stdout, 'end');
      this.stderr.end(error);
      this.stdout.end(bytes);
      await read;
    },
    exit(code, signal = null) { this.emit('exit', code, signal); this.emit('close', code, signal); },
  });
  calls.push(proc);
  return proc;
};
const { Media } = require('../lib/media');
cp.spawn = spawn;

function download(opts = {}, changes = {}) {
  calls.length = 0;
  const m = Object.assign(Object.create(Media.prototype), {
    available: true, cfg: { hwaccel: 'qsv' }, getSettings: () => ({ transcodeCrf: 19 }),
    encoders: new Set(['h264_qsv']), filters: new Set(['yadif', 'setparams', 'tonemap', 'zscale']),
    hwCheck: { want: 'qsv', ok: true },
  }, changes);
  const res = new Writable({ write(chunk, enc, done) { this.bytes += String(chunk); done(); } });
  res.bytes = '';
  res.heads = 0;
  res.writeHead = (status, head) => { res.heads++; assert.equal(status, 200); assert.equal(head['Content-Type'], 'video/mp4'); };
  m.mp4('film.mkv', { transcode: true, height: 480, audioTrack: 1, ...opts }, {}, res, 'film.mp4');
  return res;
}

test('a Quick Sync MP4 uses playback rates, scales without enlarging and keeps the selected sound and picture filters', async () => {
  const res = download({ hdr: 'smpte2084', interlaced: true, copySound: true });
  const p = calls[0];
  assert.match(p.args.join(' '), /-map 0:a:1\? .*yadif=.*deint=all,scale=.*min\(480,ih\).*tonemap=.*format=nv12 -c:v h264_qsv -b:v 1400k .* -colorspace bt709 -c:a copy /);
  assert.ok(!p.args.includes('-crf'));
  p.emit('exit', 0);
  await p.output('movie');
  assert.ok(!res.writableEnded);
  p.emit('close', 0);
  assert.equal(res.bytes, 'movie');
  assert.equal(res.heads, 1);
  assert.ok(res.writableEnded);
});

test('MP4 stream copy is unchanged and unavailable or disabled Quick Sync uses software', async () => {
  for (const [opts, changes, enc] of [
    [{ transcode: false }, {}, 'copy'], [{}, { encoders: new Set() }, 'libx264'],
    [{}, { hwCheck: { want: 'qsv', ok: false } }, 'libx264'], [{}, { cfg: {} }, 'libx264'],
  ]) {
    const res = download(opts, changes), p = calls[0];
    assert.equal(p.args[p.args.indexOf('-c:v') + 1], enc);
    assert.equal(p.args.includes('-vf'), enc !== 'copy');
    await p.output('ok');
    p.exit(0);
    assert.ok(res.writableEnded);
  }
});

test('Quick Sync failing to open retries once after the first process closes, before sending any bytes', async () => {
  const res = download();
  await calls[0].output('', '[h264_qsv] Error initializing an MFX session');
  assert.equal(calls.length, 1);
  assert.equal(res.heads, 0);
  assert.ok(!res.writableEnded);
  calls[0].exit(1);
  assert.equal(calls.length, 2);
  assert.match(calls[1].args.join(' '), /-map 0:a:1\? .* -c:v libx264 .* -crf 19 /);
  await calls[1].output('complete');
  calls[1].exit(0);
  assert.equal(res.heads, 1);
  assert.equal(res.bytes, 'complete');
  assert.ok(res.writableEnded);
});

test('a refused, stopped or partial download never opens another connection or reports success', async () => {
  for (const [bytes, error, signal] of [
    ['', 'HTTP error 403 (h264_qsv)'], ['', 'Invalid data found'], ['partial', '[h264_qsv] failed'], ['', '[h264_qsv] failed', 'SIGKILL'],
  ]) {
    const res = download();
    await calls[0].output(bytes, error);
    calls[0].exit(signal ? null : 1, signal);
    assert.equal(calls.length, 1);
    assert.ok(res.destroyed && !res.writableFinished);
  }
  const res = download();
  res.destroy();
  await once(res, 'close');
  assert.ok(calls[0].killed);
  calls[0].exit(1);
  assert.equal(calls.length, 1);
});
