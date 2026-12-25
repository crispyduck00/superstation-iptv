'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Lists } = require('../lib/lists');
const { Catalog } = require('../lib/catalog');

async function scan(t, movies) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'movie-ids-'));
  const root = path.join(tmp, 'movies');
  const getSettings = () => ({});
  const lists = new Lists({ dir: path.join(tmp, 'data'), media: {}, getSettings });
  t.after(() => {
    lists.store.flush(true);
    for (const lib of lists.libraries.values()) lib.store.flush(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  for (const [title, tag] of movies) {
    const name = title + ' (2021)';
    const folder = path.join(root, tag ? name + ' [tmdbid-' + tag + ']' : name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, name + '.mp4'), 'movie');
  }
  const { id } = await lists.add({ type: 'folder', folder: root });
  const catalog = new Catalog({ lists, epg: {}, getSettings });
  catalog.build();
  return { catalog, lists, id };
}

test('Jellyfin movie folders with different TMDB IDs stay separate even when the titles normalize to the same name', async (t) => {
  const { catalog, lists, id } = await scan(t, [['Harbor', 123], ['The Harbor', 456]]);
  const check = () => {
    assert.equal(catalog.items.length, 2);
    const keys = [];
    for (const [name, tmdb] of [['Harbor', '123'], ['The Harbor', '456']]) {
      const movie = catalog.items.find((it) => it.n === name);
      assert.ok(movie, name);
      assert.equal(movie.tmdb, tmdb);
      assert.equal(movie.y, 2021);
      assert.equal((movie.alts || []).length, 0);
      assert.equal(catalog.get(movie.k), movie);
      assert.equal(path.basename(lists.libraryItem(id, movie.loc.id).path), name + ' (2021).mp4');
      keys.push(movie.k);
    }
    const visible = catalog._payloadItems(catalog.filterFor({ restrictions: {} }));
    assert.deepEqual(new Set(visible.map((it) => it.k)), new Set(keys));
    return keys;
  };
  const keys = check();
  await lists.refresh(id);
  lists.parsed.get(id).items.reverse();
  catalog.build();
  assert.deepEqual(check(), keys);
});

test('a stale shared match cannot fold different movie IDs back into a single card', async (t) => {
  const { catalog } = await scan(t, [['Harbor', 123], ['Harbor', 456]]);
  catalog.tmdbOf = () => ({ id: '123' });
  catalog.foldId = () => 'movie:123';
  catalog.build();
  assert.equal(catalog.items.length, 2);
  assert.deepEqual(catalog.pendingSameTmdb(), []);
  assert.equal(catalog._payloadItems(catalog.filterFor({ restrictions: {} })).length, 2);
});

test('a missing folder does not transfer a different film’s key or history to the remaining copy', async (t) => {
  const { catalog, lists, id } = await scan(t, [['Harbor', 123], ['The Harbor', 456]]);
  const key = (n) => catalog.items.find((it) => it.tmdb === n).k;
  const first = key('123'), second = key('456');
  const source = lists.parsed.get(id);
  const both = source.items;
  source.items = both.filter((it) => it.tmdb === '456');
  for (let i = 0; i < 2; i++) {
    catalog.build();
    assert.equal(key('456'), second);
    assert.ok(!catalog.renamed.has(first));
  }
  source.items = both.slice().reverse();
  catalog.build();
  assert.equal(key('123'), first);
  assert.equal(key('456'), second);
});

test('two copies with the same movie ID still share one card', async (t) => {
  const { catalog } = await scan(t, [['Harbor', 123], ['The Harbor', 123]]);
  assert.equal(catalog.items.length, 1);
  assert.equal(catalog.items[0].tmdb, '123');
  assert.equal(catalog.items[0].alts.length, 1);
});

test('missing or invalid folder IDs leave the usual name and year match alone', async (t) => {
  const { catalog } = await scan(t, [['Harbor'], ['The Harbor'], ['Harbor', '0'], ['Harbor', '123x']]);
  assert.equal(catalog.items.length, 1);
  assert.ok(!catalog.items[0].tmdb);
  assert.equal(catalog.items[0].alts.length, 3);
});

test('an untagged copy cannot join two different movie IDs together', async (t) => {
  const { catalog } = await scan(t, [['Harbor'], ['Harbor', 123], ['The Harbor', 456]]);
  assert.deepEqual(catalog.items.map((it) => it.tmdb).filter(Boolean).sort(), ['123', '456']);
  const copies = catalog.items.flatMap((it) => [it.u, ...(it.alts || []).map((a) => a.u)]);
  assert.equal(copies.length, 3);
  assert.equal(new Set(copies).size, 3);
});
