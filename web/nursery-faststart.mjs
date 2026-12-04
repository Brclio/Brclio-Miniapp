// Compatibility renditions are separate H.264/AAC assets. Only published singles are eligible.
import singles from '../miniprogram/data/sss-snapshot.js';

const songIds = new Set(singles.map(row => row[0]));
const tag = 'wechat-playback-v1';
const release = 'https://github.com/BrclioData/brclio-sss-singles-431/releases/download/' + tag + '/';
const blockBytes = 128 * 1024;

function rangeOf(raw, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(raw.trim());
  if (!match || !(match[1] || match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

function responseHeaders(size, range) {
  const headers = {
    'Content-Type': 'video/mp4', 'Content-Length': String(range ? range.end - range.start + 1 : size),
    'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff'
  };
  if (range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + size;
  return headers;
}

function error(request, status, message, extra) {
  const options = { status, headers: { 'Cache-Control': 'no-store', ...extra } };
  return request.method === 'HEAD' ? new Response(null, options) : Response.json({ error: message }, options);
}

async function fetchVideo(id, size, range, signal) {
  const headers = { 'Accept-Encoding': 'identity' };
  if (range) headers.Range = 'bytes=' + range.start + '-' + range.end;
  const options = { headers, redirect: 'manual', signal };
  let upstream = await fetch(release + id + '.mp4', options);
  if (upstream.status === 302) {
    await upstream.body?.cancel();
    const target = new URL(upstream.headers.get('Location'));
    if (target.origin !== 'https://release-assets.githubusercontent.com' || target.username || target.password || target.hash ||
        !/^\/github-production-release-asset\/1483412507\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(target.pathname)) {
      throw new Error('Invalid release redirect');
    }
    upstream = await fetch(target.href, options);
  }
  const length = range ? range.end - range.start + 1 : size;
  const full = upstream.status === 200 && length === size && !upstream.headers.has('Content-Range');
  const sliced = range && upstream.status === 206 && upstream.headers.get('Content-Range') === 'bytes ' + range.start + '-' + range.end + '/' + size;
  const type = (upstream.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (upstream.body && (full || sliced) && upstream.headers.get('Content-Length') === String(length) &&
      (upstream.headers.get('Content-Encoding') || 'identity').toLowerCase() === 'identity' && ['video/mp4', 'application/octet-stream'].includes(type)) {
    return upstream;
  }
  await upstream.body?.cancel();
  throw new Error('Invalid media response');
}

// Native metadata probes often request adjacent short ranges. Cache a fixed-size block so caller-chosen
// offsets cannot generate unbounded cache keys, and large playback requests can stream immediately.
async function readBlock(cache, key, id, size, block, signal) {
  const length = block.end - block.start + 1;
  try {
    const hit = await cache.match(key);
    if (hit?.status === 200 && hit.headers.get('Content-Length') === String(length)) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (bytes.length === length) return { bytes, state: 'HIT' };
    } else await hit?.body?.cancel();
  } catch { /* A cache outage still permits direct media delivery. */ }
  const upstream = await fetchVideo(id, size, block, signal);
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (bytes.length !== length) throw new Error('Incomplete media block');
  try {
    await cache.put(key, new Response(bytes, { headers: {
      'Content-Type': 'video/mp4', 'Content-Length': String(length), 'Cache-Control': 'public, max-age=86400'
    } }));
  } catch { /* The requested bytes are already available. */ }
  return { bytes, state: 'MISS' };
}

export function createNurseryCompatibleMedia(fileSizes) {
  return async function nurseryCompatibleMedia(request, path) {
    const match = /^\/api\/nursery\/compatible\/([\w-]{11})\/video\.mp4$/.exec(path);
    const id = match && match[1];
    const size = id && Object.hasOwn(fileSizes, id) && fileSizes[id];
    if (!songIds.has(id) || !Number.isSafeInteger(size) || size <= 0) return error(request, 404, 'not_found');
    if (request.method !== 'GET' && request.method !== 'HEAD') return error(request, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
    const raw = request.headers.get('Range');
    const range = raw === null ? null : rangeOf(raw, size);
    if (raw !== null && !range) return error(request, 416, 'range_not_satisfiable', { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes */' + size });
    const status = range ? 206 : 200;
    const headers = responseHeaders(size, range);
    if (request.method === 'HEAD') return new Response(null, { status, headers });
    try {
      const cache = globalThis.caches?.default;
      if (cache && range && Math.floor(range.start / blockBytes) === Math.floor(range.end / blockBytes)) {
        const start = Math.floor(range.start / blockBytes) * blockBytes;
        const key = new Request(new URL('/.nursery-compatible/' + tag + '/' + id + '/' + size + '/' + start, request.url));
        const block = await readBlock(cache, key, id, size, { start, end: Math.min(size, start + blockBytes) - 1 }, request.signal);
        headers['X-Nursery-Compatible-Cache'] = block.state;
        return new Response(block.bytes.subarray(range.start - start, range.end - start + 1), { status, headers });
      }
      const upstream = await fetchVideo(id, size, range, request.signal);
      return new Response(upstream.body, { status, headers });
    } catch {
      return error(request, 502, 'compatible_media_unavailable');
    }
  };
}
