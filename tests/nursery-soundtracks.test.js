const test = require('node:test');
const assert = require('node:assert/strict');
const sizes = require('../web/nursery-soundtrack-sizes.json');
const compatibleSizes = require('../web/nursery-compatible-files.json');
const worker = import('../web/pages-worker.mjs').then(module => module.createPagesWorker());
const id = 'VNRNAloCb5Y', size = sizes[id], chunkSize = 1024 * 1024;
const path = '/nursery-soundtracks/v1/' + id + '.m4a';
const origin = 'https://nursery-soundtracks-v1.brclio-miniapp-wechat.pages.dev/chunks/' + id + '/';

async function request(range, method = 'GET', pathname = path) {
  const headers = { Authorization: 'private', Cookie: 'private' };
  if (range !== null) headers.Range = range;
  return (await worker).fetch(new Request('https://pocket.bornforthis.cn' + pathname + '?url=https://untrusted.example', { method, headers }), {});
}

function file(bytes, headers = {}, options = {}) {
  return new Response(bytes, { ...options, headers: { 'Content-Type': 'application/octet-stream', ...headers } });
}

test('the full work list has a local length for HEAD, suffix ranges and accurate 416 responses', async t => {
  assert.deepEqual(Object.keys(sizes).sort(), Object.keys(compatibleSizes).sort());
  assert.ok(Object.values(sizes).every(value => Number.isSafeInteger(value) && value > 0));
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upstream request'));
  const head = await request(null, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'audio/mp4');
  assert.equal(head.headers.get('Content-Length'), String(size));
  const suffix = await request('bytes=-3', 'HEAD');
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('Content-Range'), 'bytes ' + (size - 3) + '-' + (size - 1) + '/' + size);
  assert.equal(await suffix.text(), '');
  for (const range of ['bytes=' + size + '-', 'bytes=4-1', 'bytes=-0', 'bytes=1-3,9-10', 'broken']) {
    const invalid = await request(range, 'GET');
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('Content-Range'), 'bytes */' + size);
  }
  assert.equal((await request(null, 'POST')).headers.get('Allow'), 'GET, HEAD');
  assert.equal((await request(null, 'GET', path.replace(id, 'UnknownWork'))).status, 404);
});

test('one public range spans two origin files with native and ignored Range support', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect, 'manual');
    assert.deepEqual(Object.keys(opts.headers).sort(), ['Accept-Encoding', 'Range']);
    if (url === origin + '0.bin') {
      assert.equal(opts.headers.Range, 'bytes=1048574-1048575');
      return file(Uint8Array.of(4, 5), { 'Content-Length': '2', 'Content-Range': 'bytes 1048574-1048575/1048576' }, { status: 206 });
    }
    assert.equal(url, origin + '1.bin');
    assert.equal(opts.headers.Range, 'bytes=0-1');
    const chunk = new Uint8Array(size - chunkSize);
    chunk.set([6, 7]);
    return file(chunk, { 'Content-Length': String(chunk.length) });
  });
  const res = await request('bytes=1048574-1048577');
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('Content-Length'), '4');
  assert.equal(res.headers.get('Content-Range'), 'bytes 1048574-1048577/' + size);
  assert.deepEqual(calls, [origin + '0.bin']);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [4, 5, 6, 7]);
  assert.deepEqual(calls, [origin + '0.bin', origin + '1.bin']);
});

test('full downloads and open-ended seeks read only the necessary chunks; disconnect stops reading', async t => {
  const calls = [];
  let activeSignal;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const len = url.endsWith('/0.bin') ? chunkSize : size - chunkSize;
    calls.push(url);
    activeSignal = opts.signal;
    return file(new Uint8Array(len), { 'Content-Length': String(len) });
  });
  const full = await request(null);
  assert.equal(full.status, 200);
  assert.equal((await full.arrayBuffer()).byteLength, size);
  assert.deepEqual(calls.splice(0), [origin + '0.bin', origin + '1.bin']);
  const tail = await request('bytes=' + chunkSize + '-');
  assert.equal((await tail.arrayBuffer()).byteLength, size - chunkSize);
  assert.deepEqual(calls.splice(0), [origin + '1.bin']);
  const aborted = await request(null);
  const reader = aborted.body.getReader();
  await reader.read();
  await reader.cancel('stopped');
  assert.ok(activeSignal.aborted);
  assert.deepEqual(calls, [origin + '0.bin']);
});

test('invalid origin metadata is rejected and short or oversized bodies fail during transfer', async t => {
  const invalid = [
    () => Response.redirect('https://other.example/', 302),
    () => file('x', { 'Content-Type': 'text/html', 'Content-Length': '1' }),
    () => file('x', { 'Content-Encoding': 'gzip', 'Content-Length': '1' }),
    () => file('x', { 'Content-Length': '1', 'Content-Range': 'bytes 1-1/1048576' }, { status: 206 })
  ];
  let reply;
  t.mock.method(globalThis, 'fetch', () => reply());
  for (reply of invalid) assert.equal((await request('bytes=0-0')).status, 502);
  for (const data of [new Uint8Array(0), Uint8Array.of(1, 2)]) {
    reply = () => file(data, { 'Content-Length': '1', 'Content-Range': 'bytes 0-0/1048576' }, { status: 206 });
    const response = await request('bytes=0-0');
    await assert.rejects(response.arrayBuffer(), /soundtrack chunk/);
  }
});
