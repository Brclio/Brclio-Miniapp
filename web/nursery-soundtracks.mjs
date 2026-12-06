import sizes from './nursery-soundtrack-sizes.json' with { type: 'json' };
import { rangeOf } from './nursery-faststart.mjs';
import { streamInterval } from './nursery-media.mjs';

const origin = 'https://nursery-soundtracks-v1.brclio-miniapp-wechat.pages.dev';
const chunkBytes = 1024 * 1024;

function reject(request, status, error, extra) {
  const options = { status, headers: { 'Cache-Control': 'no-store', ...extra } };
  return request.method === 'HEAD' ? new Response(null, options) : Response.json({ error }, options);
}

async function openChunk(id, size, position, last, signal) {
  const index = Math.floor(position / chunkBytes);
  const offset = index * chunkBytes;
  const chunkSize = Math.min(chunkBytes, size - offset);
  const start = position - offset;
  const end = Math.min(chunkSize - 1, last - offset);
  const length = end - start + 1;
  const headers = { 'Accept-Encoding': 'identity' };
  if (length !== chunkSize) headers.Range = 'bytes=' + start + '-' + end;
  const source = await fetch(origin + '/chunks/' + id + '/' + index + '.bin', {
    headers, redirect: 'manual', signal,
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 86400, '206': 0, '300-599': 0 } }
  });
  const type = (source.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const whole = source.status === 200 && !source.headers.has('Content-Range') && source.headers.get('Content-Length') === String(chunkSize);
  const part = headers.Range && source.status === 206 && source.headers.get('Content-Length') === String(length) &&
    source.headers.get('Content-Range') === 'bytes ' + start + '-' + end + '/' + chunkSize;
  if (!source.body || type !== 'application/octet-stream' || (source.headers.get('Content-Encoding') || 'identity').toLowerCase() !== 'identity' ||
      (!whole && !part)) {
    await source.body?.cancel();
    throw new Error('Incorrect soundtrack chunk');
  }
  // Static origins can ignore Range. Discard only the prefix inside this 1 MiB chunk.
  const body = whole && length !== chunkSize ? streamInterval(source.body, start, length) : source.body;
  return { reader: body.getReader(), remaining: length, next: offset + end + 1 };
}

export async function nurserySoundtrack(request, path) {
  const id = /^\/nursery-soundtracks\/v1\/([\w-]{11})\.m4a$/.exec(path)?.[1];
  if (!id || !Object.hasOwn(sizes, id)) return reject(request, 404, 'not_found');
  if (request.method !== 'GET' && request.method !== 'HEAD') return reject(request, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
  const size = sizes[id];
  const raw = request.headers.get('Range');
  const range = raw === null ? { start: 0, end: size - 1 } : rangeOf(raw, size);
  if (!range) return reject(request, 416, 'range_not_satisfiable', { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' });
  const length = range.end - range.start + 1;
  const headers = {
    'Content-Type': 'audio/mp4', 'Content-Length': String(length), 'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=86400, no-transform', 'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length'
  };
  if (raw !== null) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + size;
  const options = { status: raw === null ? 200 : 206, headers };
  if (request.method === 'HEAD') return new Response(null, options);

  const cancel = new AbortController();
  const signal = AbortSignal.any([request.signal, cancel.signal]);
  let chunk;
  try {
    chunk = await openChunk(id, size, range.start, range.end, signal);
  } catch {
    return reject(request, 502, 'nursery_soundtrack_unavailable');
  }
  // Forward each read immediately. The next upstream file is opened only after this one
  // ends, and a truncated chunk must never be followed by bytes from the next file.
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await chunk.reader.read();
          if (!done) {
            chunk.remaining -= value.byteLength;
            if (chunk.remaining < 0) throw new Error('Oversized soundtrack chunk');
            controller.enqueue(value);
            return;
          }
          if (chunk.remaining !== 0) throw new Error('Truncated soundtrack chunk');
          if (chunk.next > range.end) { controller.close(); return; }
          chunk = await openChunk(id, size, chunk.next, range.end, signal);
        }
      } catch (error) {
        cancel.abort(error);
        await chunk.reader.cancel(error).catch(() => {});
        throw error;
      }
    },
    cancel(reason) {
      cancel.abort(reason);
      return chunk.reader.cancel(reason);
    }
  }, { highWaterMark: 0 });
  if (typeof FixedLengthStream === 'undefined') return new Response(stream, options);
  // workerd sets the actual HTTP Content-Length from a fixed-length body.
  const fixed = new FixedLengthStream(length);
  stream.pipeTo(fixed.writable).catch(() => {});
  return new Response(fixed.readable, options);
}
