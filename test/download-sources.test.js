'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { reference, choices, resolve } = require('../lib/download-sources');
const film = { k: 'title', src: 'network', u: 'https://example.invalid/example.mp4',
  alts: [{ l: 'disk', u: 'local:disk:a' }, { l: 'disk', u: 'local:disk:b' }] };
const lists = [{ id: 'disk', type: 'folder', name: 'On disk' }, { id: 'network', type: 'xtream', name: 'Online' }];

test('the chosen file survives reordering and never falls back to the main copy', () => {
  const sources = choices([film], lists, () => [-1, 0, 1], false);
  assert.deepEqual(sources.map((x) => x.name), ['Online', 'On disk', 'On disk']);
  assert.ok(!JSON.stringify(sources).includes(film.u));
  const ref = sources[1].refs.title;
  assert.equal(resolve(film, [-1, 0, 1], ref), 0);
  assert.equal(resolve({ ...film, alts: film.alts.slice().reverse() }, [-1, 0, 1], ref), 1);
  assert.throws(() => resolve(film, [-1, 1], ref), { status: 409 });
  assert.throws(() => resolve({ ...film, k: 'different' }, [-1, 0, 1], ref), { status: 409 });
  assert.equal(resolve(film, [1], '', null), 1);
  assert.throws(() => resolve(film, [1], '', '0'), { status: 409 });
  assert.throws(() => resolve(film, [-1], '', '100'), { status: 409 });
});

test('a season offers a list once, only for the episodes the profile can use', () => {
  const eps = [film, { ...film, k: 'second' }, { ...film, k: 'third' }];
  const a = choices(eps, lists, (it) => it.k === 'second' ? [-1] : it.k === 'third' ? [] : [-1, 1], true);
  assert.equal(a.length, 2);
  assert.equal(a[1].local, true);
  assert.deepEqual(Object.keys(a[0].refs), ['title', 'second']);
  assert.deepEqual(Object.keys(a[1].refs), ['title']);
  assert.equal(a[1].refs.title, reference(film, 1));
});
