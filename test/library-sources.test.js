'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const librarySources = require('../lib/library-sources');

function fixture() {
  const lists = [
    { id: 'net', type: 'xtream', name: 'Online', server: 'hidden' },
    { id: 'one', type: 'folder', name: 'Films', folders: ['private'] },
    { id: 'two', type: 'folder', name: 'Series' },
    { id: 'off', type: 'folder', enabled: false },
    { id: 'private', type: 'folder', name: 'Restricted' },
  ];
  const items = [
    { k: 'film', t: 'movie', src: 'net', alts: [{ l: 'one' }, { l: 'one' }] },
    { k: 'unavailable', t: 'movie', src: 'net', alts: [{ l: 'one', hidden: true }] },
    { k: 'other', t: 'movie', src: 'two' },
    { k: 'locked', t: 'movie', src: 'private', locked: true },
    { k: 'disabled', t: 'movie', src: 'off' },
    { k: 'both', t: 'show', src: 'net', xt: { l: 'net' } },
    { k: 'only', t: 'show', src: 'net', xts: [{ l: 'net' }] },
    { k: 'first', t: 'episode', src: 'net', alts: [{ l: 'two' }] },
    { k: 'second', t: 'episode', src: 'net' },
    { k: 'third', t: 'episode', src: 'two', locked: true },
  ];
  const catalog = { items, get: (k) => items.find((it) => it.k === k), shows: new Map([['both', ['first', 'second', 'third']]]) };
  const filter = librarySources({
    lists, catalog, visible: (it) => !it.locked,
    copies: (it) => [-1, ...(it.alts || []).map((a, i) => i).filter((i) => !it.alts[i].hidden)],
    listOf: (it, alt) => alt < 0 ? it.src : it.alts[alt].l,
  });
  return { filter, catalog };
}

test('library filter counts a matching backup once, respects hidden copies and returns no list settings', async () => {
  const { filter } = fixture();
  const result = await filter.browse('movie', 'one');
  assert.deepEqual(result.keys, ['film']);
  assert.deepEqual(result.lists, [
    { id: 'net', name: 'Online', local: false },
    { id: 'one', name: 'Films', local: true },
    { id: 'two', name: 'Series', local: true },
  ]);
  assert.deepEqual((await filter.browse('movie', '@local')).keys, ['film', 'other']);
  assert.deepEqual((await filter.browse('movie', 'missing')).keys, []);
  assert.deepEqual((await filter.browse('movie', 'net')).keys, ['film', 'unavailable']);
});

test('a provider series with just one local episode appears in that folder, without fetching the other seasons', async () => {
  const { filter, catalog } = fixture();
  assert.deepEqual((await filter.browse('show', 'two')).keys, ['both']);
  assert.deepEqual((await filter.browse('show', 'net')).keys, ['both', 'only']);
  assert.deepEqual((await filter.browse('show', 'one')).keys, []);
  const episodes = filter.episodes(catalog.get('both')).filter((ep) => filter.includes(ep, 'two'));
  assert.deepEqual(episodes.map((e) => e.k), ['first']);
});

test('filtered movie grid, category links, source escaping and leaving a filtered title', async () => {
  const view = {}, location = { hash: '#/movies?source=one' };
  const el = { addEventListener() {} };
  let shown;
  const V = {
    route() {}, on() {}, t: (s) => s, icon: () => '', plural: String, esc: (s) => String(s).replace(/</g, '&lt;'),
    ls: { get: (k, fallback) => fallback, set() {} }, groupList: () => [], entry: () => null,
    continueWatching: () => [], grid: (_, items) => { shown = items.map((it) => it.k).join(); },
    $: (q) => q === '[data-cat-find]' ? null : el, $$: () => [],
    api: async () => ({ lists: [{ id: 'one', name: '<custom>', local: true }], keys: ['a'] }),
  };
  const S = { movies: [{ k: 'a', t: 'movie' }, { k: 'b', t: 'movie' }], data: { hidden: [] }, genres: new Map(), settings: {}, catalogStamp: 1 };
  const ctx = { V, S, location, URLSearchParams };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/js/browse.js'), 'utf8'), ctx);
  ctx.vodPage(view, { q: new URLSearchParams('source=one'), name: 'movies' }, 'movie', 'Movies');
  await new Promise((ok) => setImmediate(ok));
  assert.equal(shown, 'a');
  assert.match(view.innerHTML, /&lt;custom>/);
  assert.match(view.innerHTML, /source=one&all=1/);
  location.hash = '#/title/show?source=%40local';
  assert.equal(V.librarySource({ k: 'e1', sk: 'show' }), '@local');
  assert.equal(V.librarySource({ k: 'unrelated' }), '');
  location.hash = '#/movies?all=1';
  ctx.vodPage(view, { q: new URLSearchParams('all=1'), name: 'movies' }, 'movie', 'Movies');
  assert.equal(shown, 'a,b');
});
