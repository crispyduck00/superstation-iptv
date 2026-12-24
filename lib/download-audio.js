'use strict';

const { code } = require('./langs');

/**
 * An exact track belongs to one file. A language travels with a series instead:
 * match it again for every episode, even when the tracks are in a different order.
 * Avoid commentaries and descriptions unless picked explicitly or the only sound.
 */
function downloadAudio(tracks, { audio, audioLang }, canDecode) {
  const playable = (t) => canDecode(t.codec);
  const main = (t) => !t.side && playable(t);
  const lang = code(audioLang);
  const exact = Number.isInteger(audio) && tracks.find((t) => t.i === audio);
  const pick = (exact && playable(exact) && exact)
    || (lang && tracks.find((t) => main(t) && code(t.lang) === lang))
    || (audioLang && tracks.find(main))
    || tracks.find(playable);
  return { audioTrack: pick ? pick.i : 0, noAudio: !!tracks.length && !pick };
}

module.exports = { downloadAudio };
