'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const libraryPath = require.resolve('../miniprogram/lib/nursery-library');

function fresh() {
  delete require.cache[libraryPath];
  return require(libraryPath);
}
function feed(kind, ids) {
  const items = ids.map(id => ({
    id: kind + ':' + id, work_id: id, media_type: kind, title: id, category: '', song_type: 'single',
    format: kind === 'audio' ? 'webm' : 'hls',
    playback_url: 'https://4.media.bornforthis.cn/' + id + (kind === 'audio' ? '/file.webm' : '/index.m3u8')
  }));
  return { schema_version: 1, media_type: kind, count: items.length, items };
}

test('bundled catalog preserves exact work IDs, media formats and independent media hosts', () => {
  const l = fresh(), audio = l.listSongs('sss-audio'), video = l.listSongs('sss-video');
  assert.equal(audio.length, 739);
  assert.equal(video.length, 739);
  assert.equal(audio.filter(s => s.songType === 'single').length, 431);
  assert.equal(new Set(audio.map(s => s.id)).size, 739);
  assert.ok(audio.every(s => s.audio && s.video && s.duration > 0));
  const song = l.getSong('sss-cFwWLLbHC1g');
  assert.equal(song.displayTitle, 'Treetop Family Song Collection');
  assert.ok(audio.every(s => s.displayTitle && !s.displayTitle.includes('@')));
  assert.deepEqual(l.ALBUMS.map(a => a.title), ['童谣点唱机', '唱游电台', '跟唱小剧场']);
  assert.equal(song.audio.url, 'https://20.media.bornforthis.cn/a/cFwWLLbHC1g-webm/index.m3u8');
  assert.equal(song.video.url, 'https://31.media.bornforthis.cn/v/cFwWLLbHC1g/index.m3u8');
  assert.equal(song.audio.format, 'hls');
  assert.equal(l.getSong('sss-CFWWLLBHC1G'), null);
  assert.equal(l.listSongs('original').length, 47);
});

test('catalog refresh preserves unpaired items, updates both lists atomically and caches only a valid result', async () => {
  const l = fresh(), cache = new Map(), pending = [];
  const api = {
    getStorageSync: k => cache.get(k), setStorageSync: (k, v) => cache.set(k, v),
    request(options) {
      pending.push(options);
      if (options.url.startsWith('https://59.')) options.fail(new Error('offline'));
    }
  };
  const r = l.loadLibrary(api);
  assert.equal(l.loadLibrary(api), r, 'in-flight refresh is shared');
  assert.equal(pending.length, 2);
  const proxy = require('../miniprogram/config').webOrigin + '/api/nursery/songs-';
  assert.deepEqual(pending.map(p => p.url), [proxy + 'audio.json', proxy + 'video.json']);
  pending[0].success({ statusCode: 200, data: feed('audio', ['a', 'AbC']) });
  pending[1].success({ statusCode: 200, data: feed('video', ['v', 'AbC']) });
  await r;
  assert.equal(cache.size, 1);
  assert.equal(l.getSong('sss-a').video, null);
  assert.equal(l.getSong('sss-v').audio, null);
  assert.ok(l.getSong('sss-AbC').audio && l.getSong('sss-AbC').video);
  const failed = l.loadLibrary(api);
  pending[2].success({ statusCode: 200, data: feed('audio', ['replacement']) });
  pending[3].fail(new Error('offline'));
  await assert.rejects(failed);
  assert.deepEqual(pending.slice(4).map(p => p.url), ['audio', 'video'].map(k => 'https://59.media.bornforthis.cn/songs-' + k + '.json'));
  assert.ok(l.getSong('sss-AbC'));
  assert.equal(l.getSong('sss-replacement'), null);
  const offline = fresh();
  await offline.loadLibrary({ getStorageSync: api.getStorageSync });
  assert.equal(offline.listSongs('sss-video').length, 2);
});

test('a missing proxy retries the whole pair and a malformed pair preserves the previous snapshot', async () => {
  const l = fresh(), urls = [], writes = [];
  let first = true;
  const api = {
    request(opts) {
      urls.push(opts.url);
      const kind = opts.url.endsWith('audio.json') ? 'audio' : 'video';
      const proxied = opts.url.includes('/api/nursery/');
      if (first && proxied && kind === 'video') return opts.success({ statusCode: 404 });
      const ids = first ? [proxied ? 'old' : 'fallback'] : ['duplicate', 'duplicate'];
      opts.success({ statusCode: 200, data: feed(kind, ids) });
    },
    setStorageSync: (_, rows) => writes.push(rows)
  };
  await l.loadLibrary(api);
  assert.equal(urls.length, 4);
  assert.equal(l.getSong('sss-old'), null);
  assert.ok(l.getSong('sss-fallback').audio && l.getSong('sss-fallback').video);
  first = false;
  await assert.rejects(l.loadLibrary(api), /异常/);
  assert.equal(urls.length, 8);
  assert.equal(writes.length, 1);
  assert.ok(l.getSong('sss-fallback'));
});

test('a proxy returning HTML with HTTP 200 also retries both original catalogs', async () => {
  const l = fresh(), urls = [];
  await l.loadLibrary({
    request(opts) {
      urls.push(opts.url);
      const kind = opts.url.endsWith('audio.json') ? 'audio' : 'video';
      const broken = opts.url.includes('/api/nursery/') && kind === 'video';
      opts.success({ statusCode: 200, data: broken ? '<html></html>' : feed(kind, ['fallback']) });
    }
  });
  assert.equal(urls.length, 4);
  assert.equal(l.listSongs('sss-video').length, 1);
  assert.ok(l.getSong('sss-fallback').audio && l.getSong('sss-fallback').video);
});

test('invalid feed schema, item count, duplicate IDs, wrong formats and incomplete URLs are rejected', () => {
  const l = fresh(), video = feed('video', []);
  for (const change of [
    x => { x.count++; }, x => { x.schema_version++; }, x => { x.media_type = 'video'; },
    x => { x.items[0].playback_url = '/index.m3u8'; }, x => { x.items[0].format = 'mp4'; },
    x => { x.items[1].work_id = 'a'; }, x => { x.items[1].id = x.items[0].id; }
  ]) {
    const audio = feed('audio', ['a', 'b']); change(audio);
    assert.throws(() => l.pairFeeds(audio, video));
  }
});
