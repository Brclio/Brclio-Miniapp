const test = require('node:test');
const assert = require('node:assert/strict');

const load = import('../web/nursery-faststart.mjs');
const id = 'wtX9hMdLuew';
const path = '/api/nursery/compatible/' + id + '/video.mp4';
const origin = 'https://pocket.example';
const release = 'https://github.com/BrclioData/brclio-sss-singles-431/releases/download/wechat-playback-v1/' + id + '.mp4';
const signed = 'https://release-assets.githubusercontent.com/github-production-release-asset/1483412507/b59b386e-f41a-4e7e-a981-738a05dd070b?sig=generated-by-upstream';
const size = 320000;
function request(route = path, method = 'GET', range) {
  const headers = { Authorization: 'Bearer caller', Cookie: 'private=1' };
  if (range !== undefined) headers.Range = range;
  return new Request(origin + route + '?url=https://untrusted.example/file', { method, headers });
}
function sample(start, end) {
  return Uint8Array.from({ length: end - start + 1 }, (_, i) => (start + i) % 251);
}
function upstream(start, end, total = size) {
  const data = sample(start, end);
  return new Response(data, { status: 206, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length), 'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
    'Set-Cookie': 'upstream=private', Location: 'https://private.example'
  } });
}

test('only catalogued, published renditions are addressable and HEAD describes the verified object locally', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size, notListedId: 32, '0lS9btv3GVk': -1 });
  t.mock.method(globalThis, 'fetch', () => assert.fail('HEAD, forbidden and unsatisfiable requests must not reach the origin'));
  for (const route of [path.replace(id, 'notListedId'), path.replace(id, '0lS9btv3GVk'), path.replace(id, 'Po32PQoPcMI'),
    path.replace('video.mp4', 'audio.m4a'), path.replace(id, '../' + id), path + '/extra']) {
    assert.equal((await handler(request(route), route)).status, 404);
  }
  assert.equal((await handler(request(path, 'POST'), path)).headers.get('Allow'), 'GET, HEAD');
  for (const raw of ['bytes=1-2,4-6', 'bytes=320000-', 'bytes=3-1', 'bytes=-0', 'bytes=-', 'hello']) {
    const r = await handler(request(path, 'GET', raw), path);
    assert.equal(r.status, 416);
    assert.equal(r.headers.get('Content-Range'), 'bytes */320000');
  }
  for (const [raw, status, count, span] of [[undefined, 200, size, null], ['bytes=7-9', 206, 3, 'bytes 7-9/320000'],
    ['bytes=-100', 206, 100, 'bytes 319900-319999/320000'], ['bytes=319999-', 206, 1, 'bytes 319999-319999/320000']]) {
    const r = await handler(request(path, 'HEAD', raw), path);
    assert.equal(r.status, status);
    assert.equal(r.headers.get('Content-Length'), String(count));
    assert.equal(r.headers.get('Content-Range'), span);
    assert.equal(r.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(await r.text(), '');
  }
});

test('range requests forward only approved release addresses and verify the exact signed object slice', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(options.headers, { 'Accept-Encoding': 'identity', Range: 'bytes=700-709' });
    return url === release ? Response.redirect(signed, 302) : upstream(700, 709);
  });
  const r = await handler(request(path, 'GET', 'bytes=700-709'), path);
  assert.deepEqual(calls, [release, signed]);
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('Content-Type'), 'video/mp4');
  assert.equal(r.headers.get('Content-Length'), '10');
  assert.equal(r.headers.get('Content-Range'), 'bytes 700-709/320000');
  assert.equal(r.headers.get('Set-Cookie'), null);
  assert.equal(r.headers.get('Location'), null);
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), sample(700, 709));
});

test('the media endpoint rejects foreign redirects, partial ranges served as full, and files of an unexpected size or type', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  const replies = [
    () => Response.redirect('https://unexpected.example/file', 302),
    () => Response.redirect(signed.replace('1483412507', '7654321'), 302),
    () => Response.redirect(signed.replace('b59b386e', 'broken'), 302),
    () => Response.redirect(signed.replace('https://', 'https://user@'), 302),
    () => new Response('busy', { status: 429 }),
    () => new Response(sample(0, 5), { headers: { 'Content-Length': '6', 'Content-Type': 'video/mp4' } }),
    () => upstream(11, 14), () => upstream(10, 13, size + 1),
    () => { const r = upstream(10, 13); r.headers.set('Content-Type', 'text/html'); return r; },
    () => { const r = upstream(10, 13); r.headers.set('Content-Encoding', 'gzip'); return r; },
    () => { const r = upstream(10, 13); r.headers.delete('Content-Length'); return r; }
  ];
  t.mock.method(globalThis, 'fetch', async url => { assert.equal(url, release); return replies.shift()(); });
  while (replies.length) {
    const r = await handler(request(path, 'GET', 'bytes=10-13'), path);
    assert.equal(r.status, 502);
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
  }
});

test('the complete playback response streams without materializing the movie and propagates a disconnect', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.headers.Range, undefined);
    return new Response(new ReadableStream({ pull(c) { c.enqueue(Uint8Array.of(42)); }, cancel() { cancelled = true; } }), {
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) }
    });
  });
  const res = await handler(request(), path);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Length'), String(size));
  const reader = res.body.getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(42));
  await reader.cancel();
  assert.equal(cancelled, true);
});

test('short probes reuse an aligned immutable block while large and cross-block ranges stream directly', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  const stored = new Map(), ranges = [];
  let unavailable = false;
  const cache = {
    async match(key) { if (unavailable) throw new Error('offline'); return stored.get(key.url)?.clone(); },
    async put(key, value) {
      if (unavailable) throw new Error('quota');
      assert.equal(new URL(key.url).search, '');
      assert.equal(key.headers.has('Authorization') || key.headers.has('Cookie') || key.headers.has('Range'), false);
      assert.equal(value.status, 200);
      stored.set(key.url, value);
    }
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, release);
    ranges.push(options.headers.Range);
    const [start, end] = options.headers.Range.slice(6).split('-').map(Number);
    return upstream(start, end);
  });
  for (const [start, end, state] of [[1, 12, 'MISS'], [7, 48, 'HIT'], [131070, 131074, null], [10, 240000, null]]) {
    const r = await handler(request(path, 'GET', 'bytes=' + start + '-' + end), path);
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('X-Nursery-Compatible-Cache'), state);
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), sample(start, end));
  }
  assert.deepEqual(ranges, ['bytes=0-131071', 'bytes=131070-131074', 'bytes=10-240000']);
  unavailable = true;
  const tail = await handler(request(path, 'GET', 'bytes=-20'), path);
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), sample(size - 20, size - 1));
  assert.equal(ranges.at(-1), 'bytes=262144-319999');
});

test('an expired signed asset refreshes the fixed release locator once without allowing caller-supplied query strings', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  const calls = [];
  let expiredAgain = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    if (url === release) return Response.redirect(signed, 302);
    if (url === signed) return new Response('signed URL expired', { status: 403 });
    if (url === signed.replace('upstream', 'github')) return expiredAgain ? new Response('expired', { status: 403 }) : upstream(9, 12);
    assert.equal(url.split('?')[0], release);
    assert.match(new URL(url).search, /^\?refresh=\d+$/);
    assert.equal(options.cache, 'no-store');
    return Response.redirect(signed.replace('upstream', 'github'), 302);
  });
  assert.equal((await handler(request(path, 'GET', 'bytes=9-12'), path)).status, 206);
  assert.equal(calls.length, 4);
  expiredAgain = true;
  assert.equal((await handler(request(path, 'GET', 'bytes=9-12'), path)).status, 502);
  assert.equal(calls.length, 8);
});

test('a stalled origin header is bounded; a full stream outlives the header timeout and still sees the client cancellation', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  let alarm;
  t.mock.method(globalThis, 'setTimeout', callback => { alarm = callback; return 123; });
  t.mock.method(globalThis, 'clearTimeout', () => { alarm = null; });
  let hang = true, transferSignal;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    transferSignal = options.signal;
    if (hang) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    return new Response(new ReadableStream({}), { headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) } });
  });
  const pending = handler(request(), path);
  alarm();
  assert.equal((await pending).status, 502);
  hang = false;
  const client = new AbortController();
  const good = await handler(new Request(origin + path, {signal:client.signal}), path);
  assert.equal(good.status, 200);
  assert.equal(alarm, null);
  assert.equal(transferSignal.aborted, false);
  client.abort();
  assert.equal(transferSignal.aborted, true);
  await good.body.cancel();
});

test('an explicit rate limit from the release asset does not trigger another signed URL request', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return url === release ? Response.redirect(signed, 302) : new Response('busy', { status: 403, headers: { 'Retry-After': '30' } });
  });
  assert.equal((await handler(request(), path)).status, 502);
  assert.deepEqual(urls, [release, signed]);
});

test('concurrent cold range probes remain independent if one client disconnects before the block is filled', async t => {
  const handler = (await load).createNurseryCompatibleMedia({ [id]: size });
  const stored = new Map();
  const cache = {
    async match(key) { return stored.get(key.url)?.clone(); },
    async put(key, value) { stored.set(key.url, value); }
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  let pending, count = 0;
  const firstStarted = new Promise(resolve => { pending = resolve; });
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    count++;
    if (count === 1) {
      pending();
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('client left')), { once: true }));
    }
    return upstream(0, 131071);
  });
  const client = new AbortController();
  const first = handler(new Request(origin + path, { signal: client.signal, headers: { Range: 'bytes=1-2' } }), path);
  await firstStarted;
  const second = handler(request(path, 'GET', 'bytes=13-16'), path);
  client.abort();
  assert.equal((await first).status, 502);
  const good = await second;
  assert.deepEqual(new Uint8Array(await good.arrayBuffer()), sample(13, 16));
  const warm = await handler(request(path, 'GET', 'bytes=6-9'), path);
  assert.equal(warm.headers.get('X-Nursery-Compatible-Cache'), 'HIT');
  assert.equal(count, 2);
});
