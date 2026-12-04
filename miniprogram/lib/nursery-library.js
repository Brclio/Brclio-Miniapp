'use strict';

const { SONGS } = require('../data/nursery-songs');
const { getSssCover } = require('../data/nursery-covers');
const config = require('../config');

const ALBUMS = [
  { id: 'original', title: '童谣点唱机', subtitle: '儿歌多多', medium: '经典儿歌' },
  { id: 'sss-audio', title: '唱游电台', subtitle: 'Super Simple Songs', medium: '听儿歌' },
  { id: 'sss-video', title: '跟唱小剧场', subtitle: 'Super Simple Songs', medium: '看动画' }
];
const MEDIA_ORIGIN = 'https://media.bornforthis.cn';
const CACHE_KEY = 'brclio.sss-singles.v2';
const formats = { audio: ['webm', 'm4a'], video: ['mp4'] };
const mimeTypes = { webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'video/mp4' };
const snapshot = require('../data/sss-snapshot');
const singleIds = new Set(snapshot.map(row => row[0]));
const originals = new Map(SONGS.map(song => [song.id, song]));
let catalog;
let request;
let checkedCache = false;

function media(workId, kind, entry) {
  if (!Array.isArray(entry) || !formats[kind].includes(entry[1])) throw new Error('儿歌媒体格式异常');
  const [url, format] = entry;
  if (url !== MEDIA_ORIGIN + '/originals/' + workId + '/' + kind + '.' + format) throw new Error('儿歌媒体地址异常');
  return { url, format, mimeType: mimeTypes[format] };
}

function pairedRows(feed) {
  if (!feed || feed.schema_version !== 1 || feed.base_url !== MEDIA_ORIGIN + '/' || !Array.isArray(feed.works) ||
      feed.count !== singleIds.size || feed.count !== feed.works.length) throw new Error('儿歌清单结构异常');
  return feed.works.map(work => {
    if (!work || !work.audio || !work.video) throw new Error('儿歌配对记录异常');
    const previous = getSong('sss-' + work.work_id);
    return [work.work_id, work.title, work.category || '', 'single', previous ? previous.duration : 0,
      [work.audio.playback_url, work.audio.format], [work.video.playback_url, work.video.format]];
  });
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
  if (rows.length !== singleIds.size) throw new Error('曲库不完整');
  const works = new Map(), songs = [];
  for (const row of rows) {
    const [workId, title, category, songType, duration, a, v] = row;
    if (!singleIds.has(workId) || typeof title !== 'string' || !title || songType !== 'single') throw new Error('曲库记录无效');
    const id = 'sss-' + workId;
    if (works.has(id)) throw new Error('曲库作品重复');
    const audio = media(workId, 'audio', a), video = media(workId, 'video', v);
    const song = Object.assign({
      id, work_id: workId, title, displayTitle: displayTitle(title), category, songType, scene: songType, artist: 'Super Simple Songs',
      duration: Number(duration) || 0, audio, video, url: audio.url
    }, getSssCover(title, category, workId));
    works.set(id, song);
    songs.push(song);
  }
  catalog = { works, songs };
}

function ready() {
  if (!catalog) install(snapshot);
  return catalog;
}

function listSongs(albumId) {
  if (albumId === 'sss-audio' || albumId === 'sss-video') return ready().songs;
  return SONGS;
}

function getSong(id) {
  return originals.get(id) || (typeof id === 'string' && id.startsWith('sss-') && ready().works.get(id)) || null;
}

function fetchCatalog(platform, url) {
  return new Promise((resolve, reject) => {
    platform.request({
      url, method: 'GET', timeout: 15000,
      success: response => response.statusCode === 200 ? resolve(response.data) : reject(new Error('HTTP ' + response.statusCode)),
      fail: reject
    });
  }).then(feed => {
    const rows = pairedRows(feed);
    install(rows);
    return rows;
  });
}

function loadLibrary(platform) {
  ready();
  if (!checkedCache && platform && platform.getStorageSync) {
    checkedCache = true;
    try {
      const cached = platform.getStorageSync(CACHE_KEY);
      if (Array.isArray(cached) && cached.length) install(cached);
    } catch (_) { /* The bundled catalog remains available. */ }
  }
  if (!platform || !platform.request) return Promise.resolve(false);
  if (request) return request;
  const direct = () => fetchCatalog(platform, MEDIA_ORIGIN + '/tracks.json');
  const source = config.webOrigin ? fetchCatalog(platform, config.webOrigin.replace(/\/$/, '') + '/api/nursery/tracks.json').catch(direct) : direct();
  request = source.then(rows => {
    try { platform.setStorageSync(CACHE_KEY, rows); } catch (_) { /* A cache write failure need not prevent playback. */ }
    return true;
  }).finally(() => { request = null; });
  return request;
}

module.exports = { ALBUMS, getSong, listSongs, loadLibrary };
