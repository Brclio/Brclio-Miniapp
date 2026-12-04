'use strict';

const original = require('./original-lyrics');

// Literal module paths let the WeChat compiler discover the cross-subpackage dependencies.
const packs = [
  () => require.async('../nursery-lyrics-a/data.js'),
  () => require.async('../nursery-lyrics-b/data.js'),
  () => require.async('../nursery-lyrics-c/data.js'),
  () => require.async('../nursery-lyrics-d/data.js')
];

function expand(pack, id) {
  const timeline = Object.prototype.hasOwnProperty.call(pack.tracks, id) && pack.tracks[id];
  if (!timeline) return { lines: [], partial: false };
  const lines = [];
  for (let i = 0; i < timeline.length; i += 3) {
    const [en, zh] = pack.phrases[timeline[i + 2]];
    lines.push({ start: timeline[i] / 1000, end: timeline[i + 1] / 1000, en, zh });
  }
  return { lines, partial: pack.partial.indexOf(id) >= 0 };
}

async function loadLyrics(song) {
  if (!song) return { lines: [], partial: false };
  const workId = song.work_id || (String(song.id).startsWith('sss-') ? song.id.slice(4) : '');
  if (!workId) return expand(original, String(song.id));
  let sum = 0;
  for (let i = 0; i < workId.length; i++) sum += workId.charCodeAt(i);
  return expand(await packs[sum % packs.length](), workId);
}

// A seek or media switch may move backwards. Gaps include intros and instrumental breaks.
function activeLyricIndex(lines, seconds) {
  let left = 0;
  let right = lines.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (lines[middle].start <= seconds) left = middle + 1;
    else right = middle;
  }
  const index = left - 1;
  return index >= 0 && seconds < lines[index].end ? index : -1;
}

module.exports = { loadLyrics, activeLyricIndex };
