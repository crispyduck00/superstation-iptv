'use strict';

// A source is a list, not the category a title happened to inherit from its first copy.
// A folder can also contribute episodes to a series supplied by another list.
function librarySources({ lists, catalog, copies, listOf, visible, admin }) {
  const sources = lists.filter((l) => l.enabled !== false).map((l) => ({
    id: l.id, name: l.name && !l.name.includes('://') ? l.name : l.type, local: l.type === 'folder',
  }));
  const known = new Map(sources.map((l) => [l.id, l]));
  const isLocal = (id) => id === '@local' || !!known.get(id)?.local;
  const matches = (id, source) => known.has(id) && (source === '@local' ? isLocal(id) : id === source);
  const hasCopy = (it, source) => {
    // Avoid inspecting metadata for thousands of other lists' copies to find a handful of local files.
    if (!matches(it.src, source) && !(it.alts || []).some((a) => matches(a.l, source))) return false;
    return copies(it).some((alt) => matches(listOf(it, alt), source));
  };
  const episodes = (it) => (catalog.shows.get(it.k) || []).map((k) => catalog.get(k)).filter((ep) => ep && visible(ep));
  function includes(it, source) {
    if (!visible(it)) return false;
    if (it.t !== 'show') return hasCopy(it, source);
    // Xtream episodes are fetched on demand. Browsing the grid never contacts a provider.
    if ((it.xts || (it.xt ? [it.xt] : [])).some((x) => matches(x.l, source))) return true;
    return episodes(it).some((ep) => hasCopy(ep, source));
  }
  async function browse(type, source) {
    if (!source && admin) return { lists: sources };
    // A non-admin sees only lists contributing something they can browse.
    const seen = new Set();
    const note = (it) => {
      if (seen.has(it.src) && !(it.alts || []).some((a) => !seen.has(a.l))) return;
      for (const alt of copies(it)) seen.add(listOf(it, alt));
    };
    const keys = [];
    let n = 0;
    for (const it of catalog.items) {
      if (++n % 2500 === 0) await new Promise((ok) => setImmediate(ok));
      if (source && it.t === type && includes(it, source)) keys.push(it.k);
      if (!admin && seen.size < sources.length && (it.t === 'show' || it.t === 'movie') && visible(it)) {
        if (it.t === 'movie') note(it);
        else {
          for (const x of it.xts || (it.xt ? [it.xt] : [])) seen.add(x.l);
          episodes(it).forEach(note);
        }
      }
    }
    return { lists: admin ? sources : sources.filter((s) => seen.has(s.id)), keys: source ? keys : undefined };
  }
  return { browse, isLocal, episodes, includes, name: (id) => known.get(id)?.name };
}

module.exports = librarySources;
