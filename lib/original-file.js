'use strict';
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { HttpError } = require('./util');

const unavailable = () => new HttpError(415, 'This source does not offer a single supported video file.');
const interrupted = () => new HttpError(502, 'The original file could not be downloaded.');
const formats = {
  '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.mts': 'video/mp2t',
};

// Only catalogue inputs resolved on the server. Never name an attachment from response headers.
function originalExt(src) {
  if (!src.local && !/^https?:\/\//i.test(src.input)) throw unavailable();
  let file = src.input;
  if (!src.local) {
    try { file = new URL(src.raw || src.input).pathname; } catch { throw unavailable(); }
  }
  const ext = path.extname(file).toLowerCase();
  if (!Object.hasOwn(formats, ext)) throw unavailable();
  return ext;
}

// A provider may return an error page or a playlist even at a movie URL. Check the first
// bytes on the same connection being saved. Never follow references inside the response.
function videoHeader(ext, b) {
  const tag = (i) => b.toString('latin1', i, i + 4);
  switch (ext) {
    case '.mp4': case '.mov': case '.m4v': return ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(tag(4));
    case '.webm': case '.mkv': return b.readUInt32BE(0) === 0x1a45dfa3;
    case '.avi': return tag(0) === 'RIFF' && tag(8) === 'AVI ';
    default: return (b[0] === 0x47 && b[188] === 0x47) || (b[4] === 0x47 && b[196] === 0x47);
  }
}

async function openOriginal(src, { fetchAny, proxy, signal }) {
  const ext = originalExt(src);
  let input, size;
  try {
    signal.throwIfAborted();
    if (src.local) {
      const st = await fs.promises.stat(src.input);
      if (!st.isFile()) throw unavailable();
      size = st.size;
      input = fs.createReadStream(src.input, { signal });
    } else {
      const headers = { ...proxy.headers({ h: src.headers }), 'Accept-Encoding': 'identity' };
      const up = await fetchAny(src.input, { headers, signal, redirect: 'follow' });
      const body = up.body;
      if (!body) throw interrupted();
      input = Readable.fromWeb(body);
      if (up.status !== 200 || up.headers.get('content-range')) throw interrupted();
      if (up.headers.get('content-encoding') && up.headers.get('content-encoding') !== 'identity') throw unavailable();
      if (/mpegurl|dash\+xml|^text\/|html|json/i.test(up.headers.get('content-type') || '')) throw unavailable();
      size = Number(up.headers.get('content-length'));
    }
    if (!Number.isSafeInteger(size) || size < 12) throw unavailable();
    const chunks = input[Symbol.asyncIterator]();
    const first = [];
    let bytes = 0;
    while (bytes < Math.min(size, 197)) {
      const { value, done } = await chunks.next();
      if (done) throw interrupted();
      bytes += value.length;
      first.push(value);
    }
    if (bytes > size || !videoHeader(ext, Buffer.concat(first, Math.min(197, bytes)))) throw unavailable();
    async function* checked() {
      try {
        yield* first;
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > size) throw interrupted();
          yield chunk;
        }
        if (bytes !== size) throw interrupted();
      } finally { input.destroy(); }
    }
    const stream = Readable.from(checked(), { objectMode: false, signal });
    stream.once('close', () => input.destroy());
    return { ext, size, stream };
  } catch (e) {
    if (input) input.destroy();
    throw e instanceof HttpError ? e : interrupted();
  }
}

async function sendOriginal(src, req, res, name, { fetchAny, proxy }) {
  const ext = originalExt(src);
  const headers = {
    'Content-Type': formats[ext], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent((name + ext).toWellFormed()).replace(/'/g, '%27'),
  };
  if (req.method === 'HEAD') { res.writeHead(200, headers); res.end(); return; }
  const ac = new AbortController();
  res.once('close', () => ac.abort());
  if (res.destroyed || res.closed) return;
  const file = await openOriginal(src, { fetchAny, proxy, signal: ac.signal });
  if (res.destroyed || res.closed) { file.stream.destroy(); return; }
  res.writeHead(200, { ...headers, 'Content-Length': file.size });
  try { await pipeline(file.stream, res); } catch { res.destroy(); }
}

module.exports = { originalExt, openOriginal, sendOriginal };
