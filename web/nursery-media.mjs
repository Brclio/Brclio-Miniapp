// The native snapshot is the allowlist. Live feed changes cannot introduce new proxy targets.
import catalog from '../miniprogram/data/sss-snapshot.js';

export const nurseryOrigin = 'https://media.bornforthis.cn';
const files = new Map();
const maxCachedVideoBytes = 25 * 1024 * 1024;
for (const [id, , , songType, , audio, video] of catalog) {
  if (songType !== 'single' || !/^[\w-]{11}$/.test(id)) continue;
  for (const [kind, item] of [['audio', audio], ['video', video]]) {
    if (!item) continue;
    const [url, format] = item;
    if (kind === 'audio' ? !['webm', 'm4a'].includes(format) : format !== 'mp4') continue;
    if (url !== nurseryOrigin + '/originals/' + id + '/' + kind + '.' + format) continue;
    const type = format === 'm4a' ? 'audio/mp4' : kind + '/' + format;
    files.set('/api/nursery/media/' + id + '/' + kind + '.' + format, { id, url, type });
  }
}

export function validNurseryTracks(data) {
  if (data?.schema_version !== 1 || data.base_url !== nurseryOrigin + '/' || !Array.isArray(data.works) ||
      !data.count || data.count !== data.works.length || data.count !== catalog.length) return false;
  const ids = new Set();
  for (const work of data.works) {
    if (typeof work?.work_id !== 'string' || ids.has(work.work_id) || typeof work.title !== 'string' || !work.title.trim() || typeof work.category !== 'string') return false;
    ids.add(work.work_id);
    for (const kind of ['audio', 'video']) {
      const item = work[kind];
      const file = files.get('/api/nursery/media/' + work.work_id + '/' + kind + '.' + item?.format);
      if (!file || item.playback_url !== file.url || item.mime_type !== file.type ||
          item.path !== 'originals/' + work.work_id + '/' + kind + '.' + item.format) return false;
    }
  }
  return true;
}

async function fetchMediaFile(file, options) {
  const first = await fetch(file.url, options);
  if (first.status !== 307) return first;
  await first.body?.cancel();
  // Large MP4s on the official site have a per-work release URL, followed by GitHub's signed asset URL.
  const release = 'https://github.com/BrclioData/brclio-sss-singles-431/releases/download/originals-v1/' + file.id + '.mp4';
  if (file.type !== 'video/mp4' || first.headers.get('Location') !== release) throw new Error('invalid media redirect');
  const second = await fetch(release, options);
  if (second.status !== 302) return second;
  await second.body?.cancel();
  const target = new URL(second.headers.get('Location'));
  if (target.origin !== 'https://release-assets.githubusercontent.com' || target.username || target.password || target.hash ||
      !/^\/github-production-release-asset\/1483412507\/[a-f0-9-]{36}$/.test(target.pathname)) throw new Error('invalid release asset redirect');
  return fetch(target.href, options);
}

function errorResponse(request, status, message, headers = {}) {
  const options = { status, headers: { 'Cache-Control': 'no-store', ...headers } };
  return request.method === 'HEAD' ? new Response(null, options) : Response.json({ error: message }, options);
}

function interval(range, size) {
  if (!range || (!range[1] && !range[2])) return null;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

function byteCount(value) {
  if (!value || !/^\d+$/.test(value)) return null;
  const size = Number(value);
  return Number.isSafeInteger(size) ? size : null;
}

async function cachedVideoRange(lookup, range, state) {
  let hit;
  try {
    hit = await lookup.cache.match(lookup.rangeKey);
    if (!hit) return null;
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(hit.headers.get('Content-Range') || '');
    const size = match && byteCount(match[3]);
    const wanted = size && interval(range, size);
    if (hit.status === 206 && hit.body && wanted && Number(match[1]) === wanted.start && Number(match[2]) === wanted.end &&
        hit.headers.get('Content-Type') === 'video/mp4' && byteCount(hit.headers.get('Content-Length')) === wanted.end - wanted.start + 1) {
      const headers = {
        'Content-Type': 'video/mp4', 'Content-Range': match[0], 'Content-Length': String(wanted.end - wanted.start + 1),
        'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Nursery-Media-Cache': state
      };
      return new Response(hit.body, { status: 206, headers });
    }
    await hit.body?.cancel();
  } catch { /* Cache failure leaves the original streaming route available. */ }
  return null;
}

// Drop the prefix incrementally, stop reading as soon as the requested bytes are delivered,
// and propagate a client disconnect even while an ignored Range is still skipping its prefix.
export function streamInterval(body, skip, remaining) {
  const reader = body.getReader();
  const length = remaining;
  const slice = new ReadableStream({
    async pull(controller) {
      while (remaining > 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Incomplete upstream media');
        const start = Math.min(skip, value.byteLength);
        skip -= start;
        if (start === value.byteLength) continue;
        const count = Math.min(remaining, value.byteLength - start);
        controller.enqueue(value.subarray(start, start + count));
        remaining -= count;
        if (remaining === 0) {
          controller.close();
          reader.cancel().catch(() => {});
        }
        return;
      }
    },
    cancel(reason) { return reader.cancel(reason); }
  });
  if (typeof FixedLengthStream === 'undefined') return slice;
  // workerd derives Content-Length from the body for GET responses.
  const fixed = new FixedLengthStream(length);
  slice.pipeTo(fixed.writable).catch(() => {});
  return fixed.readable;
}

export async function nurseryMedia(request, path) {
  const file = files.get(path);
  if (!file) return errorResponse(request, 404, 'not_found');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorResponse(request, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
  }

  const raw = request.headers.get('Range');
  const range = raw === null ? null : /^bytes=(\d*)-(\d*)$/i.exec(raw.trim());
  let lookup;
  if (request.method === 'GET' && file.type === 'video/mp4' && range && (range[1] || range[2]) && globalThis.caches?.default) {
    // A private key namespace ties the entry to its approved source, independent of client queries or credentials.
    const source = new URL(file.url);
    const key = new Request(new URL('/.nursery-cache/v1/' + source.host + source.pathname, request.url));
    lookup = { cache: globalThis.caches.default, key, rangeKey: new Request(key, { headers: { Range: raw.trim() } }) };
    const hit = await cachedVideoRange(lookup, range, 'HIT');
    if (hit) return hit;
  }
  return streamMedia(request, file, raw, range, lookup);
}

async function streamMedia(request, file, raw, range, lookup) {
  // A malformed range still gets the accurate object size in its 416 response.
  const method = raw !== null && (!range || (!range[1] && !range[2])) ? 'HEAD' : request.method;
  const headers = { 'Accept-Encoding': 'identity' };
  if (range && method === 'GET') headers.Range = 'bytes=' + range[1] + '-' + range[2];
  let upstream;
  try {
    upstream = await fetchMediaFile(file, { method, headers, redirect: 'manual', signal: request.signal });
    let sizeProbe = false;
    if (method === 'HEAD' && upstream.status === 200 && byteCount(upstream.headers.get('Content-Length')) === null) {
      // These hosts may omit the representation length on HEAD but provide it on GET.
      await upstream.body?.cancel();
      upstream = await fetchMediaFile(file, { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' }, redirect: 'manual', signal: request.signal });
      sizeProbe = true;
    }
    const contentRange = upstream.headers.get('Content-Range') || '';
    const partial = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange);
    const unsatisfied = /^bytes \*\/(\d+)$/i.exec(contentRange);
    const length = byteCount(upstream.headers.get('Content-Length'));
    if (upstream.status === 416 && range && unsatisfied && !interval(range, Number(unsatisfied[1]))) {
      await upstream.body?.cancel();
      return errorResponse(request, 416, 'range_not_satisfiable', { 'Content-Range': 'bytes */' + unsatisfied[1], 'Accept-Ranges': 'bytes' });
    }
    if (upstream.status !== 200 && !(upstream.status === 206 && (range || sizeProbe) && partial)) throw new Error('unexpected status');
    if (sizeProbe && upstream.status === 206 && (partial[1] !== '0' || partial[2] !== '0')) throw new Error('invalid size probe');
    const type = (upstream.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    const encoding = (upstream.headers.get('Content-Encoding') || 'identity').toLowerCase();
    if (encoding !== 'identity' || (type !== file.type && type !== 'application/octet-stream')) throw new Error('invalid media representation');

    const size = upstream.status === 206 ? byteCount(partial[3]) : length;
    const responseHeaders = { 'Content-Type': file.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
    let body = upstream.body;
    if (method === 'HEAD') {
      await body?.cancel();
      body = null;
    }
    if (raw === null) {
      if (size !== null) responseHeaders['Content-Length'] = String(size);
      return new Response(body, { headers: responseHeaders });
    }
    if (size === null) throw new Error('missing media size');
    const wanted = interval(range, size);
    if (!wanted) {
      await body?.cancel();
      return errorResponse(request, 416, 'range_not_satisfiable', { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' });
    }
    if (lookup && upstream.status === 200 && !contentRange && size <= maxCachedVideoBytes) {
      // Only a full identity response with a known length can serve native Range hits.
      // Await storage in this request, since a cold transfer can outlive waitUntil's grace period.
      const cacheHeaders = { ...responseHeaders, 'Content-Length': String(size), 'Cache-Control': 'public, max-age=86400' };
      try {
        await lookup.cache.put(lookup.key, new Response(body, { headers: cacheHeaders }));
        const filled = await cachedVideoRange(lookup, range, 'FILL');
        if (filled) return filled;
      } catch { /* Cache storage is best effort. */ }
      await body?.cancel().catch(() => {});
      if (request.signal.aborted) throw new Error('aborted');
      // cache.put may have consumed the stream even when the entry is unavailable.
      return streamMedia(request, file, raw, range);
    }
    const count = wanted.end - wanted.start + 1;
    if (upstream.status === 206 && !sizeProbe && (Number(partial[1]) !== wanted.start || Number(partial[2]) !== wanted.end || (length !== null && length !== count))) {
      throw new Error('mismatched upstream range');
    }
    responseHeaders['Content-Range'] = 'bytes ' + wanted.start + '-' + wanted.end + '/' + size;
    responseHeaders['Content-Length'] = String(count);
    if (request.method === 'HEAD') body = null;
    else body = streamInterval(body, upstream.status === 206 ? 0 : wanted.start, count);
    return new Response(body, { status: 206, headers: responseHeaders });
  } catch {
    await upstream?.body?.cancel().catch(() => {});
    return errorResponse(request, 502, 'nursery_media_unavailable');
  }
}
