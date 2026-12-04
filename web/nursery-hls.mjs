import streamIds from '../miniprogram/data/sss-streams.js';
import { streamInterval } from './nursery-media.mjs';
import { rangeOf } from './nursery-faststart.mjs';

const origin = 'https://nursery-streams-v1.brclio-miniapp-wechat.pages.dev';
const eligible = new Set(streamIds);
const playlistType = 'application/vnd.apple.mpegurl';
const segmentType = 'video/mp2t';

function reject(request, status, error, extra) {
  const init = { status, headers: { 'Cache-Control': 'no-store', ...extra } };
  return request.method === 'HEAD' ? new Response(null, init) : Response.json({ error }, init);
}

function validPlaylist(text, count) {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length !== count * 2 + 6 || lines[0] !== '#EXTM3U' || lines[1] !== '#EXT-X-VERSION:3' ||
      !/^#EXT-X-TARGETDURATION:[1-9]\d*$/.test(lines[2]) || lines[3] !== '#EXT-X-MEDIA-SEQUENCE:0' ||
      lines[4] !== '#EXT-X-PLAYLIST-TYPE:VOD' || lines.at(-1) !== '#EXT-X-ENDLIST') return false;
  for (let i = 0; i < count; i++) {
    if (!/^#EXTINF:\d+(\.\d+)?,\s*$/.test(lines[5 + 2 * i]) || lines[6 + 2 * i] !== String(i).padStart(5, '0') + '.ts') return false;
  }
  return true;
}

export function createNurseryHls(segmentSizes) {
  return async function nurseryHls(request, path) {
    const match = /^\/api\/nursery\/compatible\/([\w-]{11})\/(index\.m3u8|(\d{5})\.ts)$/.exec(path);
    const id = match && match[1];
    const sizes = eligible.has(id) && Object.hasOwn(segmentSizes, id) && segmentSizes[id];
    if (!Array.isArray(sizes) || !sizes.length) return reject(request, 404, 'not_found');
    const isPlaylist = !match[3];
    const size = isPlaylist ? 0 : sizes[Number(match[3])];
    if (!isPlaylist && (!Number.isSafeInteger(size) || size <= 0 || size >= 25 * 1024 * 1024)) return reject(request, 404, 'not_found');
    if (request.method !== 'GET' && request.method !== 'HEAD') return reject(request, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });

    const raw = isPlaylist ? null : request.headers.get('Range');
    const range = raw === null ? null : rangeOf(raw, size);
    if (raw !== null && !range) return reject(request, 416, 'range_not_satisfiable', { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes */' + size });
    const headers = { 'Content-Type': isPlaylist ? playlistType : segmentType, 'Cache-Control': 'public, max-age=' + (isPlaylist ? 300 : 86400),
      'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length' };
    const status = range ? 206 : 200;
    if (!isPlaylist) {
      headers['Accept-Ranges'] = 'bytes';
      headers['Content-Length'] = String(range ? range.end - range.start + 1 : size);
      if (range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + size;
      if (request.method === 'HEAD') return new Response(null, { status, headers });
    }
    let source;
    try {
      // Pages serves these immutable, independently decodable segments as static assets.
      const outbound = { 'Accept-Encoding': 'identity' };
      if (range) outbound.Range = 'bytes=' + range.start + '-' + range.end;
      source = await fetch(origin + '/' + id + '/' + match[2], {
        headers: outbound, signal: request.signal, redirect: 'manual',
        cf: { cacheEverything: true, cacheTtlByStatus: { '200': 86400, '206': 0, '300-599': 0 } }
      });
      const type = (source.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      if (type !== headers['Content-Type'] || !source.body) throw new Error('Incorrect asset');
      if (isPlaylist) {
        if (source.status !== 200 || Number(source.headers.get('Content-Length')) > 65536) throw new Error('Invalid playlist');
        const text = await source.text();
        if (text.length > 65536 || !validPlaylist(text, sizes.length)) throw new Error('Invalid playlist');
        headers['Content-Length'] = String(new TextEncoder().encode(text).length);
        return new Response(request.method === 'HEAD' ? null : text, { headers });
      }
      if ((source.headers.get('Content-Encoding') || 'identity').toLowerCase() !== 'identity') throw new Error('Encoded segment');
      let body = source.body;
      if (range && source.status === 206 && source.headers.get('Content-Range') === headers['Content-Range'] &&
          source.headers.get('Content-Length') === headers['Content-Length']) return new Response(body, { status, headers });
      if (source.status !== 200 || source.headers.has('Content-Range') || source.headers.get('Content-Length') !== String(size)) {
        throw new Error('Invalid segment');
      }
      if (range) body = streamInterval(body, range.start, range.end - range.start + 1);
      return new Response(body, { status, headers });
    } catch {
      await source?.body?.cancel().catch(() => {});
      return reject(request, 502, 'nursery_stream_unavailable');
    }
  };
}
