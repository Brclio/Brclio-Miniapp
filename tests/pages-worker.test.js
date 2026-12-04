const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = import('../web/pages-worker.mjs');

function pairedFeed() {
  const works = require('../miniprogram/data/sss-snapshot').map(([work_id, title, category, , , audio, video]) => {
    const work = { work_id, title, category };
    for (const [kind, [playback_url, format]] of [['audio', audio], ['video', video]]) {
      work[kind] = { playback_url, format, path: new URL(playback_url).pathname.slice(1), mime_type: format === 'm4a' ? 'audio/mp4' : kind + '/' + format };
    }
    return work;
  });
  return { schema_version: 1, base_url: 'https://media.bornforthis.cn/', count: works.length, works };
}

test('every selected single has a published compatibility file and each streaming work has segments', () => {
  const singles = require('../miniprogram/data/sss-snapshot').map(row => row[0]).sort();
  const files = require('../web/nursery-compatible-files.json');
  const streamIds = require('../miniprogram/data/sss-streams');
  const streams = require('../web/nursery-hls-files.json');
  assert.deepEqual(Object.keys(files).sort(), singles);
  assert.ok(Object.values(files).every(size => Number.isSafeInteger(size) && size > 0));
  assert.equal(streamIds.length, 22);
  assert.deepEqual(Object.keys(streams).sort(), [...streamIds].sort());
  for (const id of streamIds) {
    assert.ok(files[id]);
    assert.ok(streams[id].length && streams[id].every(size => Number.isSafeInteger(size) && size > 0));
  }
});

test('paired and legacy nursery feeds read the same complete public catalog without forwarding caller inputs', async t => {
  const worker = (await load).createPagesWorker();
  const calls = [];
  const supplied = pairedFeed();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return Response.json(supplied, {
      headers: { 'Set-Cookie': 'upstream=private', 'X-Private': 'upstream' }
    });
  });
  for (const kind of ['tracks', 'audio', 'video']) {
    const endpoint = 'https://pocket.example/api/nursery/' + (kind === 'tracks' ? kind : 'songs-' + kind) + '.json';
    const response = await worker.fetch(new Request(endpoint + '?url=https://example.org/file&token=secret', {
      headers: { Authorization: 'Bearer secret', Cookie: 'test=private', Range: 'bytes=1-8' }
    }), {});
    assert.equal(response.status, 200);
    const feed = await response.json();
    if (kind === 'tracks') assert.deepEqual(feed, supplied);
    else {
      assert.equal(feed.media_type, kind);
      assert.equal(feed.count, 431);
      assert.equal(feed.single_count, feed.count);
      assert.equal(feed.compilation_count, 0);
      assert.deepEqual(feed.items.map(item => item.work_id), supplied.works.map(work => work.work_id));
      assert.deepEqual(feed.items.map(item => item.original_playback_url), supplied.works.map(work => work[kind].playback_url));
      for (const item of feed.items) {
        const route = kind === 'video' ? 'compatible' : 'media';
        assert.equal(item.playback_url, 'https://pocket.bornforthis.cn/api/nursery/' + route + '/' + item.work_id + '/' + kind + '.' + item.format + '?v=1');
        assert.equal(item.media_type, kind);
        assert.equal(item.song_type, 'single');
        assert.equal(item.id, kind === 'audio' ? 'a/' + item.work_id + '-' + item.format : 'v/' + item.work_id);
      }
    }
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=300');
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(response.headers.get('X-Private'), null);
    const call = calls.at(-1);
    assert.equal(call.url, 'https://media.bornforthis.cn/tracks.json');
    assert.deepEqual(call.options.headers, { Accept: 'application/json' });
    assert.equal(call.options.redirect, 'manual');
    const denied = await worker.fetch(new Request(endpoint, { method: 'POST' }), {});
    assert.equal(denied.status, 405);
    assert.equal(denied.headers.get('Allow'), 'GET');
  }
  const unknown = await worker.fetch(new Request('https://pocket.example/api/nursery/songs-extra.json'), {});
  assert.equal(unknown.status, 404);
  assert.equal(calls.length, 3);
});

test('nursery proxy rejects upstream failures and incorrect JSON without caching them', async t => {
  const worker = (await load).createPagesWorker();
  const feed = pairedFeed();
  const damage = change => () => {
    const bad = structuredClone(feed);
    change(bad);
    return Response.json(bad);
  };
  const replies = [
    () => { throw new Error('offline'); },
    () => new Response('maintenance', { status: 503 }),
    () => Response.redirect('https://example.org/unlisted-feed'),
    () => new Response('<html>'),
    () => Response.json({ schema_version: 1, media_type: 'video', count: 0, items: [] }),
    damage(v => { v.works.pop(); v.count--; }),
    damage(v => { v.works[1] = v.works[0]; }),
    damage(v => { v.works[0].video = null; }),
    damage(v => { v.works[0].video.playback_url = v.works[1].video.playback_url; }),
    damage(v => { v.works[0].audio.playback_url = 'https://other.example/originals/0lS9btv3GVk/audio.webm'; })
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift()());
  while (replies.length) {
    const res = await worker.fetch(new Request('https://pocket.example/api/nursery/songs-audio.json'), {});
    assert.equal(res.status, 502);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await res.json(), { error: 'nursery_feed_unavailable' });
  }
});

test('retired blog APIs reject all methods before reaching storage or static assets', async () => {
  const { createPagesWorker } = await load;
  const worker = createPagesWorker();
  for (const path of ['/api/blog', '/api/blog/me', '/api/blog/posts', '/api/blog/admin/posts', '/api/blog/posts/123/like']) {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      const response = await worker.fetch(new Request('https://pocket.example' + path, { method }), {});
      assert.equal(response.status, 404, method + ' ' + path);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      if (method !== 'HEAD') assert.deepEqual(await response.json(), { error: 'not_found' });
    }
  }
});

test('retired blog pages, scripts and schema bypass cached assets and the portal fallback', async () => {
  const { createPagesWorker } = await load;
  const worker = createPagesWorker();
  const env = { ASSETS: { fetch: () => assert.fail('retired asset reached the static binding') } };
  for (const path of ['/blog', '/blog/', '/blog/?view=admin', '/blog/index.html', '/blog/main.js', '/blog/style.css', '/blog/content.js', '/blog/cache.js', '/bl%6fg/', '/blog%2Fmain.js', '/schemas/blog-storage-v1.json']) {
    const response = await worker.fetch(new Request('https://pocket.example' + path), env);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(await response.text(), 'Not found');
  }
});

test('single-project health identifies the release and storage remains disabled', async () => {
  const { createPagesWorker } = await load;
  const worker = createPagesWorker({ activeProjectIds: ['firstsight'], version: '0.1.1' });
  const response = await worker.fetch(new Request('https://pocket.example/api/health'), {});
  assert.deepEqual(await response.json(), { ok: true, service: 'brclio-pocket', version: '0.1.1', syncAvailable: false });
  for (const method of ['POST', 'GET', 'DELETE', 'OPTIONS']) {
    const closed = await worker.fetch(new Request('https://pocket.example/api/v1/history', { method }), {});
    assert.equal(closed.status, 503);
    assert.deepEqual(await closed.json(), { error: 'sync_unavailable' });
  }
});

test('inactive project paths cannot reach cached or static modules', async () => {
  const { createPagesWorker } = await load;
  let calls = 0;
  const env = { ASSETS: { fetch() { calls += 1; return new Response('asset'); } } };
  const worker = createPagesWorker({ activeProjectIds: ['firstsight'] });
  for (const path of ['/projects/retired/', '/projects/retired/main.js', '/projects/firstsight%2fretired/', '/projects/constructor/', '/projects/', '/projects/firstsight/media/garden.jpg', '/projects/firstsight/media/coast.jpg']) {
    const response = await worker.fetch(new Request('https://pocket.example' + path), env);
    assert.equal(response.status, 404, path);
  }
  assert.equal(calls, 0);
  assert.equal((await worker.fetch(new Request('https://pocket.example/projects/firstsight/main.js'), env)).status, 200);
  assert.equal(calls, 1);
});

test('portal assets pass through while unknown APIs never proxy private storage', async () => {
  const { createPagesWorker } = await load;
  const paths = [];
  const env = { ASSETS: { fetch(request) { paths.push(new URL(request.url).pathname); return new Response('portal'); } } };
  const worker = createPagesWorker();
  for (const path of ['/', '/projects.json', '/jBK3p5zOBn.txt']) assert.equal((await worker.fetch(new Request('https://pocket.example' + path), env)).status, 200);
  assert.deepEqual(paths, ['/', '/projects.json', '/jBK3p5zOBn.txt']);
  assert.equal((await worker.fetch(new Request('https://pocket.example/api/anything'), env)).status, 404);
  assert.equal(paths.length, 3);
});

test('only the imported FirstSight photos reach ASSETS even when it retains retired files', async () => {
  const { createPagesWorker } = await load;
  const source = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../web/projects/firstsight/original-data.json'), 'utf8'));
  const imported = source.assets.filter(function (asset) { return asset.available; }).map(function (asset) { return asset.url; });
  assert.equal(imported.length, 169);
  const calls = [];
  const env = { ASSETS: { fetch(request) { calls.push(new URL(request.url).pathname); return new Response('cached image'); } } };
  const worker = createPagesWorker({ activeProjectIds: ['firstsight'], firstsightAssetPaths: imported });
  for (const image of imported) {
    assert.equal((await worker.fetch(new Request('https://pocket.example' + image), env)).status, 200, image);
  }
  assert.deepEqual(calls, imported);
  const retired = '/projects/firstsight/assets/original/3d7f0d7e15610cd67b4c.jpg';
  for (const image of [retired, '/projects/firstsight/assets/original/00000000000000000000.webp', imported[0].replace(/\.webp$/, '.jpg'), retired.replace('/original/', '/%6friginal/'), retired.replace('/assets/', '/%61ssets/')]) {
    const response = await worker.fetch(new Request('https://pocket.example' + image), env);
    assert.equal(response.status, 404, image);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal(calls.length, imported.length, 'Retired and undeclared images must be rejected before ASSETS');
});

test('FirstSight photo access fails closed when its build allowlist is absent', async () => {
  const { createPagesWorker } = await load;
  const worker = createPagesWorker({ activeProjectIds: ['firstsight'] });
  let calls = 0;
  const env = { ASSETS: { fetch() { calls += 1; return new Response('old photo'); } } };
  const response = await worker.fetch(new Request('https://pocket.example/projects/firstsight/assets/original/a6cea33d9101838313d3.webp'), env);
  assert.equal(response.status, 404);
  assert.equal(calls, 0);
  assert.equal((await worker.fetch(new Request('https://pocket.example/projects/firstsight/main.js'), env)).status, 200);
  assert.equal(calls, 1);
});

test('nursery media only forwards the exact identity-free URL for a registered direct file', async t => {
  const worker = (await load).createPagesWorker();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return new Response(options.method === 'HEAD' ? null : 'abcd', {
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '4', 'Set-Cookie': 'server=1' }
    });
  });
  for (const [id, name, url, type] of [
    ['0lS9btv3GVk', 'audio.webm', 'https://media.bornforthis.cn/originals/0lS9btv3GVk/audio.webm', 'audio/webm'],
    ['Po32PQoPcMI', 'video.mp4', 'https://media.bornforthis.cn/originals/Po32PQoPcMI/video.mp4', 'video/mp4'],
    ['PIWYVP6hBEM', 'audio.m4a', 'https://media.bornforthis.cn/originals/PIWYVP6hBEM/audio.m4a', 'audio/mp4']
  ]) {
    const endpoint = 'https://pocket.example/api/nursery/media/' + id + '/' + name + '?url=https://other.example';
    for (const method of ['GET', 'HEAD']) {
      const res = await worker.fetch(new Request(endpoint, { method, headers: { Cookie: 'one', Authorization: 'Bearer two' } }), {});
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('Content-Type'), type);
      assert.equal(res.headers.get('Content-Length'), '4');
      assert.equal(res.headers.get('Set-Cookie'), null);
      assert.equal(await res.text(), method === 'GET' ? 'abcd' : '');
      const call = calls.at(-1);
      assert.equal(call.url, url);
      assert.equal(call.options.redirect, 'manual');
      assert.deepEqual(call.options.headers, { 'Accept-Encoding': 'identity' });
    }
  }
  for (const bad of ['cFwWLLbHC1g/video.mp4', '0lS9btv3GVk/audio.m4a', 'unknown/audio.webm', '0ls9btv3gvk/audio.webm']) {
    assert.equal((await worker.fetch(new Request('https://pocket.example/api/nursery/media/' + bad), {})).status, 404);
  }
  const badMethod = await worker.fetch(new Request('https://pocket.example/api/nursery/media/0lS9btv3GVk/audio.webm', { method: 'POST' }), {});
  assert.equal(badMethod.status, 405);
  assert.equal(calls.length, 6);
});

test('large videos follow only their official release and its signed asset while preserving byte ranges', async t => {
  const worker = (await load).createPagesWorker();
  const id = 'wOVgRdravlo';
  const endpoint = 'https://pocket.example/api/nursery/media/' + id + '/video.mp4?url=https://other.example';
  const media = 'https://media.bornforthis.cn/originals/' + id + '/video.mp4';
  const release = 'https://github.com/BrclioData/brclio-sss-singles-431/releases/download/originals-v1/' + id + '.mp4';
  const asset = 'https://release-assets.githubusercontent.com/github-production-release-asset/1483412507/b59b386e-f41a-4e7e-a981-738a05dd070b?sig=upstream';
  let redirects, calls;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(options.headers, { 'Accept-Encoding': 'identity', Range: 'bytes=5-6' });
    if (redirects.length) return Response.redirect(...redirects.shift());
    return new Response('fg', { status: 206, headers: {
      'Content-Range': 'bytes 5-6/9', 'Content-Length': '2', 'Content-Type': 'application/octet-stream'
    } });
  });
  const play = () => worker.fetch(new Request(endpoint, { headers: { Range: 'bytes=5-6', Authorization: 'Bearer private', Cookie: 'session=private' } }), {});
  redirects = [[release, 307], [asset, 302]];
  calls = [];
  const res = await play();
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('Content-Type'), 'video/mp4');
  assert.equal(await res.text(), 'fg');
  assert.deepEqual(calls, [media, release, asset]);
  for (const [chain, expected] of [
    [[[release.replace(id, '0lS9btv3GVk'), 307]], [media]],
    [[[release.replace('BrclioData', 'other'), 307]], [media]],
    [[[release, 307], [asset.replace('1483412507', '1234'), 302]], [media, release]],
    [[[release, 307], ['https://private.example/file', 302]], [media, release]],
    [[[release, 307], [asset, 302], ['https://private.example/file', 302]], [media, release, asset]]
  ]) {
    calls = [];
    redirects = chain;
    assert.equal((await play()).status, 502);
    assert.deepEqual(calls, expected);
  }
});

test('nursery media synthesizes bounded, open-ended and suffix ranges and cancels an ignored Range', async t => {
  const worker = (await load).createPagesWorker();
  let bytesRead = 0, aborted = false;
  const request = (range, method = 'GET') => worker.fetch(new Request('https://pocket.example/api/nursery/media/0lS9btv3GVk/audio.webm', { method, headers: { Range: range } }), {});
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    bytesRead = 0;
    aborted = false;
    const body = new ReadableStream({
      pull(ctrl) {
        if (bytesRead === 18) { ctrl.close(); return; }
        ctrl.enqueue(Uint8Array.from([bytesRead++, bytesRead++, bytesRead++]));
      },
      cancel() { aborted = true; }
    }, { highWaterMark: 0 });
    return new Response(options.method === 'HEAD' ? null : body, { headers: { 'Content-Length': '18', 'Content-Type': 'audio/webm' } });
  });
  for (const [spec, start, end] of [['bytes=4-6', 4, 6], ['bytes=12-', 12, 17], ['bytes=-3', 15, 17], ['bytes=-25', 0, 17], ['bytes=15-999', 15, 17]]) {
    const r = await request(spec);
    assert.equal(r.status, 206, spec);
    assert.equal(r.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/18');
    assert.equal(r.headers.get('Content-Length'), String(end - start + 1));
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], Array.from({ length: end - start + 1 }, (_, i) => i + start));
    if (end < 17) { assert.ok(aborted); assert.ok(bytesRead < 18); }
  }
  const head = await request('bytes=2-5', 'HEAD');
  assert.equal(head.status, 206);
  assert.equal(head.headers.get('Content-Length'), '4');
  assert.equal(await head.text(), '');
  for (const spec of ['bytes=18-', 'bytes=9-2', 'bytes=-0', 'bytes=1-2,5-6', 'bytes=-', 'garbage']) {
    const r = await request(spec);
    assert.equal(r.status, 416, spec);
    assert.equal(r.headers.get('Content-Range'), 'bytes */18');
  }
});

test('nursery media checks native 206 boundaries, rejects incorrect upstream data and propagates disconnects', async t => {
  const worker = (await load).createPagesWorker();
  const headers = { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 2-4/9', 'Content-Length': '3' };
  const answers = [
    () => new Response(Uint8Array.from([2, 3, 4]), { status: 206, headers }),
    () => new Response('bad', { status: 206, headers: { ...headers, 'Content-Range': 'bytes 3-5/9' } }),
    () => Response.redirect('https://elsewhere.example'),
    () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
    () => new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */9' } })
  ];
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => answers.length ? answers.shift()() : new Response(new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array(2)); }, cancel() { cancelled = true; }
  }), { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '90' } }));
  const get = spec => worker.fetch(new Request('https://pocket.example/api/nursery/media/Po32PQoPcMI/video.mp4', { headers: { Range: spec } }), {});
  const pass = await get('bytes=2-4');
  assert.equal(pass.status, 206);
  assert.deepEqual([...new Uint8Array(await pass.arrayBuffer())], [2, 3, 4]);
  for (let i = 0; i < 3; i++) assert.equal((await get('bytes=2-4')).status, 502);
  assert.equal((await get('bytes=10-')).status, 416);
  const disconnect = await get('bytes=0-50');
  await disconnect.body.cancel();
  assert.ok(cancelled);
});

test('HEAD recovers the length when the public host only includes it on GET', async t => {
  const worker = (await load).createPagesWorker();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(options);
    const mediaHeaders = { 'Content-Type': 'video/mp4' };
    return options.method === 'HEAD' ? new Response(null, { headers: mediaHeaders })
      : new Response(Uint8Array.of(0), { status: 206, headers: { ...mediaHeaders, 'Content-Range': 'bytes 0-0/100', 'Content-Length': '1' } });
  });
  const url = 'https://pocket.example/api/nursery/media/Po32PQoPcMI/video.mp4';
  for (const [range, status, length] of [[null, 200, '100'], ['bytes=-4', 206, '4'], ['bytes=200-', 416, null]]) {
    const res = await worker.fetch(new Request(url, { method: 'HEAD', headers: range ? { Range: range } : {} }), {});
    assert.equal(res.status, status);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('Content-Length'), length);
    assert.equal(calls.at(-1).headers.Range, 'bytes=0-0');
  }
});

test('MP4 range fills one bounded, identity-free object and reuses it on another range', async t => {
  const worker = (await load).createPagesWorker();
  const url = 'https://pocket.example/api/nursery/media/Po32PQoPcMI/video.mp4';
  const keys = [], origin = [];
  let stored, puts = 0;
  const cache = {
    async match(key) {
      keys.push(key);
      if (!stored) return undefined;
      const [start, end] = key.headers.get('Range').slice(6).split('-').map(Number);
      return new Response(stored.slice(start, end + 1), { status: 206, headers: {
        'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1), 'Content-Range': 'bytes ' + start + '-' + end + '/' + stored.length
      } });
    },
    async put(key, response) {
      puts++;
      keys.push(key);
      assert.equal(response.status, 200);
      assert.equal(key.headers.has('Range'), false);
      assert.equal(response.headers.get('Content-Length'), '12');
      assert.match(response.headers.get('Cache-Control'), /^public, max-age=/);
      assert.equal(response.headers.get('Set-Cookie'), null);
      stored = await response.text();
    }
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    origin.push(options);
    return new Response('abcdefghijkl', { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '12', 'Set-Cookie': 'ignored=value' } });
  });
  for (const [range, state, result] of [['bytes=8-9', 'FILL', 'ij'], ['bytes=2-5', 'HIT', 'cdef']]) {
    const res = await worker.fetch(new Request(url + '?random=' + range, { headers: { Range: range, Authorization: 'secret', Cookie: 'private=1' } }), {});
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('X-Nursery-Media-Cache'), state);
    assert.equal(res.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(await res.text(), result);
  }
  assert.equal(puts, 1);
  assert.equal(origin.length, 1);
  assert.equal(new Set(keys.map(key => key.url)).size, 1);
  for (const key of keys) {
    assert.equal(new URL(key.url).search, '');
    assert.equal(key.headers.has('Authorization') || key.headers.has('Cookie'), false);
  }
});

test('cache errors and silent eviction keep the MP4 streaming fallback, and oversized or true 206 responses bypass storage', async t => {
  const worker = (await load).createPagesWorker();
  const url = 'https://pocket.example/api/nursery/media/Po32PQoPcMI/video.mp4';
  let mode = 'throw', puts = 0, fetches = 0;
  const cache = {
    async match() { return undefined; },
    async put(_, response) {
      puts++;
      await response.arrayBuffer();
      if (mode === 'throw') throw new Error('Cache storage unavailable');
    }
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  t.mock.method(globalThis, 'fetch', async () => {
    fetches++;
    const headers = { 'Content-Type': 'video/mp4', 'Content-Length': mode === 'large' ? String(26 * 1024 * 1024) : '4' };
    return mode === 'partial' ? new Response('bc', { status: 206, headers: { ...headers, 'Content-Length': '2', 'Content-Range': 'bytes 1-2/4' } })
      : new Response('abcd', { headers });
  });
  for (mode of ['throw', 'evict', 'large', 'partial']) {
    const response = await worker.fetch(new Request(url, { headers: { Range: 'bytes=1-2' } }), {});
    assert.equal(response.status, 206);
    assert.equal(await response.text(), 'bc');
    assert.equal(response.headers.get('X-Nursery-Media-Cache'), null);
  }
  assert.equal(puts, 2);
  assert.equal(fetches, 6);
});
