'use strict';

const { SONGS } = require('../data/nursery-songs');
const { getSssCover } = require('../data/nursery-covers');
const config = require('../config');

const ALBUMS = [
  { id: 'original', title: '童谣点唱机', subtitle: '儿歌多多', medium: '经典儿歌' },
  { id: 'sss-audio', title: '唱游电台', subtitle: 'Super Simple Songs', medium: '听儿歌' },
  { id: 'sss-video', title: '跟唱小剧场', subtitle: 'Super Simple Songs', medium: '看动画' }
];
const FEED_ORIGIN = 'https://59.media.bornforthis.cn';
const CACHE_KEY = 'brclio.sss-library.v1';
const formats = { audio: ['hls', 'webm', 'm4a'], video: ['hls', 'mp4'] };
const mimeTypes = { hls: 'application/vnd.apple.mpegurl', webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'video/mp4' };
const originals = new Map(SONGS.map(song => [song.id, song]));
let catalog;
let request;
let checkedCache = false;

function validateMedia(kind, url, format) {
  if (typeof url !== 'string' || !/^https:\/\/[^/\s]+\/\S+$/i.test(url) || !formats[kind].includes(format)) {
    throw new Error('儿歌媒体地址或格式异常');
  }
}

function pairFeeds(audio, video) {
  const works = new Map(), ids = new Set();
  for (const [kind, feed] of [['audio', audio], ['video', video]]) {
    if (!feed || feed.schema_version !== 1 || feed.media_type !== kind || !Array.isArray(feed.items) || feed.count !== feed.items.length) {
      throw new Error('儿歌清单结构异常');
    }
    for (const item of feed.items) {
      if (!item || typeof item.work_id !== 'string' || !item.work_id || typeof item.id !== 'string' || !item.id ||
          item.media_type !== kind || typeof item.title !== 'string' || !item.title || ids.has(item.id)) {
        throw new Error('儿歌清单条目异常');
      }
      validateMedia(kind, item.playback_url, item.format);
      const work = works.get(item.work_id) || [item.work_id, item.title, item.category || '', item.song_type || '', 0, null, null];
      const index = kind === 'audio' ? 5 : 6;
      if (work[index]) throw new Error('同一作品的媒体重复');
      work[index] = [item.playback_url, item.format];
      ids.add(item.id);
      works.set(item.work_id, work);
    }
  }
  return Array.from(works.values());
}

function media(kind, entry) {
  if (entry === null) return null;
  validateMedia(kind, entry[0], entry[1]);
  return { url: entry[0], format: entry[1], mimeType: mimeTypes[entry[1]] };
}

function displayTitle(rawTitle) {
  const parts = rawTitle.split(/\s*\|\s*/).filter(Boolean);
  const lead = parts[0] === 'Super Simple Songs' && parts[1] ? parts[1] : parts[0] || rawTitle;
  return lead
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^['’]?@TreetopFamily\b/i, 'Treetop Family')
    .replace(/\s+(?:-\s*)?(?:featuring|with)\s+@.*$/i, '')
    .replace(/\s*🚽\s*The Wiggles x @SuperSimpleSongs.*$/i, '')
    .replace(/\s+#[a-z][\w-]*\b/ig, '')
    .replace(/\s+/g, ' ').trim() || rawTitle;
}

function install(rows) {
  const works = new Map(), audioSongs = [], videoSongs = [];
  for (const row of rows) {
    const [workId, title, category, songType, duration, a, v] = row;
    if (typeof workId !== 'string' || !workId || typeof title !== 'string' || !title || (!a && !v)) throw new Error('曲库记录无效');
    const id = 'sss-' + workId;
    if (works.has(id)) throw new Error('曲库作品重复');
    const audio = media('audio', a), video = media('video', v);
    const song = Object.assign({
      id, work_id: workId, title, displayTitle: displayTitle(title), category, songType, scene: songType, artist: 'Super Simple Songs',
      duration: Number(duration) || 0, audio, video, url: audio ? audio.url : ''
    }, getSssCover(title, category, workId));
    works.set(id, song);
    if (audio) audioSongs.push(song);
    if (video) videoSongs.push(song);
  }
  // Both lists use the same works. Prefer individual songs to hour-long compilations on first entry.
  const byType = (left, right) => Number(left.songType !== 'single') - Number(right.songType !== 'single');
  catalog = { works, audioSongs: audioSongs.sort(byType), videoSongs: videoSongs.sort(byType) };
}

function ready() {
  if (!catalog) install(require('../data/sss-snapshot'));
  return catalog;
}

function listSongs(albumId) {
  if (albumId === 'sss-audio') return ready().audioSongs;
  if (albumId === 'sss-video') return ready().videoSongs;
  return SONGS;
}

function getSong(id) {
  return originals.get(id) || (typeof id === 'string' && id.startsWith('sss-') && ready().works.get(id)) || null;
}

function fetchFeed(platform, base, kind) {
  return new Promise((resolve, reject) => {
    platform.request({
      url: base + '/songs-' + kind + '.json', method: 'GET', timeout: 15000,
      success: response => response.statusCode === 200 ? resolve(response.data) : reject(new Error('HTTP ' + response.statusCode)),
      fail: reject
    });
  });
}

function fetchBothFeeds(platform) {
  const fetchPair = base => Promise.all(['audio', 'video'].map(kind => fetchFeed(platform, base, kind)))
    .then(([audio, video]) => pairFeeds(audio, video));
  if (!config.webOrigin) return fetchPair(FEED_ORIGIN);
  const proxyBase = config.webOrigin.replace(/\/$/, '') + '/api/nursery';
  return fetchPair(proxyBase).catch(() => fetchPair(FEED_ORIGIN));
}

function loadLibrary(platform) {
  ready();
  if (!checkedCache && platform && platform.getStorageSync) {
    checkedCache = true;
    try {
      const cached = platform.getStorageSync(CACHE_KEY);
      if (Array.isArray(cached)) install(cached);
    } catch (_) { /* The bundled catalog remains available. */ }
  }
  if (!platform || !platform.request) return Promise.resolve(false);
  if (request) return request;
  request = fetchBothFeeds(platform).then(rows => {
    for (const row of rows) {
      const previous = getSong('sss-' + row[0]);
      row[4] = previous ? previous.duration : 0;
    }
    install(rows);
    try { platform.setStorageSync(CACHE_KEY, rows); } catch (_) { /* A cache write failure need not prevent playback. */ }
    return true;
  }).finally(() => { request = null; });
  return request;
}

module.exports = { ALBUMS, getSong, listSongs, loadLibrary, pairFeeds };
