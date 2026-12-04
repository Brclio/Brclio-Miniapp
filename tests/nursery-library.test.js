'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const libraryPath = require.resolve('../miniprogram/lib/nursery-library');
const snapshot = require('../miniprogram/data/sss-snapshot');
const origin = 'https://media.bornforthis.cn';
const proxy = require('../miniprogram/config').webOrigin + '/api/nursery/tracks.json';

function fresh() {
  delete require.cache[libraryPath];
  return require(libraryPath);
}
function feed() {
  const works = snapshot.map(([id, title, category, , , audio, video]) => ({
    work_id: id, title, category,
    audio: { format: audio[1], playback_url: audio[0] },
    video: { format: video[1], playback_url: video[0] }
  }));
  return { schema_version: 1, count: works.length, base_url: origin + '/', works };
}

test('offline library contains exactly the paired original files on the singles host', () => {
  const l = fresh(), audio = l.listSongs('sss-audio'), video = l.listSongs('sss-video');
  assert.equal(audio.length, 431);
  assert.deepEqual(audio.map(s => s.id), video.map(s => s.id));
  assert.equal(new Set(audio.map(s => s.id)).size, 431);
  for (const s of audio) {
    assert.equal(s.audio.url, origin + '/originals/' + s.work_id + '/audio.' + s.audio.format);
    assert.equal(s.video.url, origin + '/originals/' + s.work_id + '/video.mp4');
    assert.equal(s.songType, 'single');
    assert.ok(s.duration > 0 && s.displayTitle && !s.displayTitle.includes('@'));
  }
  assert.equal(audio.filter(s => s.audio.format === 'm4a').length, 4);
  assert.equal(l.getSong('sss-cFwWLLbHC1g'), null);
  assert.equal(l.listSongs('original').length, 47);
  assert.deepEqual(l.ALBUMS.map(a => a.title), ['童谣点唱机', '唱游电台', '跟唱小剧场']);
});

test('refresh shares one paired request, retains durations and persists a validated result for offline use', async () => {
  const l = fresh(), cache = new Map(), pending = [];
  const api = { getStorageSync: k => cache.get(k), setStorageSync: (k, v) => cache.set(k, v), request: o => pending.push(o) };
  const id = snapshot[0][0], duration = l.getSong('sss-' + id).duration;
  const request = l.loadLibrary(api);
  assert.equal(l.loadLibrary(api), request);
  assert.deepEqual(pending.map(o => o.url), [proxy]);
  pending[0].success({ statusCode: 200, data: feed() });
  assert.equal(await request, true);
  assert.equal(cache.size, 1);
  const offline = fresh();
  await offline.loadLibrary({ getStorageSync: api.getStorageSync });
  assert.equal(offline.listSongs('sss-audio').length, 431);
  assert.equal(offline.listSongs('sss-video')[0].duration, duration);
});

test('the previous release cache cannot reintroduce compilations or numbered hosts', async () => {
  const l = fresh(), keys = [];
  const stale = [['cFwWLLbHC1g','Retired','','compilation',100,['https://20.media.bornforthis.cn/a/old','hls'],null]];
  await l.loadLibrary({ getStorageSync(k) { keys.push(k); return stale; } });
  assert.ok(!keys.includes('brclio.sss-library.v1'));
  assert.equal(l.listSongs('sss-audio').length, 431);
  assert.equal(l.getSong('sss-cFwWLLbHC1g'), null);
});

test('invalid proxy response retries the official paired feed and commits both media together', async () => {
  const l = fresh(), urls = [], id = snapshot[0][0];
  const api = { request(o) {
    urls.push(o.url);
    o.success({ statusCode: 200, data: o.url === proxy ? '<html>not a feed</html>' : feed() });
  }};
  assert.equal(await l.loadLibrary(api), true);
  assert.deepEqual(urls, [proxy, origin + '/tracks.json']);
  assert.equal(l.listSongs('sss-video')[0].work_id, id);
});

test('malformed pairs, empty catalogs, external targets and player-page URLs cannot replace the snapshot', async () => {
  const id = snapshot[0][0], l = fresh();
  for (const change of [
    x => x.count++, x => x.schema_version++, x => { x.works=[]; x.count=0; },
    x => { x.works.pop(); x.count--; },
    x => { x.works[1] = x.works[0]; }, x => { x.works[1].video = null; },
    x => { x.works[1].audio.format = 'hls'; }, x => { x.works[1].audio.playback_url = origin + '/?song=' + id + '&play=audio'; },
    x => { x.works[1].video.playback_url = 'https://foreign.example/video.mp4'; }
  ]) {
    const data = feed(); change(data);
    const writes = [];
    await assert.rejects(l.loadLibrary({ request: o => o.success({ statusCode: 200, data }), setStorageSync: (...v) => writes.push(v) }));
    assert.equal(writes.length, 0);
    assert.equal(l.listSongs('sss-video').length, 431);
  }
});
