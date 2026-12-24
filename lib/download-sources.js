'use strict';
const crypto = require('crypto');
const { HttpError } = require('./util');

// An alternate's index is only valid for a single catalogue build. Never let a queued or resumed
// download silently switch lists when a source disappears or the provider changes its order.
function reference(it, alt) {
  const copy = alt < 0 ? it : it.alts[alt];
  const id = alt < 0 ? it.src : copy.l;
  return crypto.createHash('sha256').update(JSON.stringify([it.k, id, copy.u])).digest('hex').slice(0, 32);
}

function resolve(it, allowed, ref, requested) {
  const alt = ref ? allowed.find((n) => reference(it, n) === ref) :
    requested == null ? allowed[0] : allowed.find((n) => String(n) === String(requested));
  if (alt === undefined) throw new HttpError(409, 'That download source is no longer available. Choose a source again.');
  return alt;
}

// One selector per film or episode. For a season, choose a list once, pin a copy for each episode
// and tell the viewer how many are on that list. Never probe files while filling the menu.
function choices(items, lists, allowed, batch) {
  const byId = new Map(lists.map((l) => [l.id, l]));
  const rows = new Map();
  for (const it of items) {
    for (const alt of allowed(it)) {
      const copy = alt < 0 ? it : it.alts[alt];
      const id = (alt < 0 ? it.src : copy.l) || '';
      const list = byId.get(id);
      const ref = reference(it, alt);
      const key = batch ? id : ref;
      if (!rows.has(key)) rows.set(key, { id, name: list && list.name || '', local: !!(list && list.type === 'folder'), refs: Object.create(null) });
      const row = rows.get(key);
      if (!row.refs[it.k]) row.refs[it.k] = ref;
    }
  }
  return [...rows.values()];
}

module.exports = { reference, resolve, choices };
