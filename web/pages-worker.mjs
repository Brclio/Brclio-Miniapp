// One Pages project serves the portal and its registered modules.
// Native miniapp accounts use their own private GitHub repositories.
import { proxyAccount } from './account-proxy.mjs';
import { pronounceWord } from './lingotiles-audio.mjs';
import miniProgramConfig from '../miniprogram/config.js';
import compatibleFiles from './nursery-compatible-files.json' with { type: 'json' };
import { createNurseryHls } from './nursery-hls.mjs';
import hlsFiles from './nursery-hls-files.json' with { type: 'json' };
import { createNurseryCompatibleMedia } from './nursery-faststart.mjs';
import { nurseryMedia, nurseryOrigin, validNurseryTracks } from './nursery-media.mjs';
import { nurserySoundtrack } from './nursery-soundtracks.mjs';

const nurseryCompatibleMedia = createNurseryCompatibleMedia(compatibleFiles);
const nurseryHls = createNurseryHls(hlsFiles);

function legacyPlaybackUrl(work, kind) {
  const base = miniProgramConfig.webOrigin + '/api/nursery/';
  if (kind === 'video' && Object.hasOwn(compatibleFiles, work.work_id)) return base + 'compatible/' + work.work_id + '/video.mp4?v=1';
  return base + 'media/' + work.work_id + '/' + kind + '.' + work[kind].format + '?v=1';
}

const nurseryFeeds = new Map([
  ['/api/nursery/tracks.json', 'tracks'],
  ['/api/nursery/songs-audio.json', 'audio'],
  ['/api/nursery/songs-video.json', 'video']
]);

async function nurseryFeed(method, kind) {
  if (method !== 'GET') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
  }
  try {
    const upstream = await fetch(nurseryOrigin + '/tracks.json', {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      cf: { cacheEverything: true, cacheTtlByStatus: { '200': 300, '300-599': 0 } }
    });
    if (upstream.status !== 200) throw new Error('upstream_status');
    const data = await upstream.json();
    if (!validNurseryTracks(data)) throw new Error('invalid_feed');
    // Older WeChat packages request separate v1 feeds and use the original media IDs.
    // The v1 player compares its source to the bare recovery URL after an error.
    const feed = kind === 'tracks' ? data : {
      schema_version: 1, media_type: kind, count: data.count, single_count: data.count, compilation_count: 0,
      items: data.works.map(work => ({
        ...work[kind], work_id: work.work_id, title: work.title, category: work.category, song_type: 'single', media_type: kind,
        original_playback_url: work[kind].playback_url,
        playback_url: legacyPlaybackUrl(work, kind),
        id: kind === 'audio' ? 'a/' + work.work_id + '-' + work.audio.format : 'v/' + work.work_id
      }))
    };
    return Response.json(feed, { headers: { 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
  } catch {
    return Response.json({ error: 'nursery_feed_unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}

export function createPagesWorker({ activeProjectIds = [], firstsightAssetPaths = [], version = 'unknown' } = {}) {
const active = new Set(activeProjectIds);
const firstsightAssets = new Set(firstsightAssetPaths);
return {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/nursery-soundtracks/v1/')) return nurserySoundtrack(request, path);
    if (path.startsWith('/api/nursery/compatible/')) {
      return path.endsWith('/video.mp4') ? nurseryCompatibleMedia(request, path) : nurseryHls(request, path);
    }
    if (path.startsWith('/api/nursery/media/')) return nurseryMedia(request, path);
    if (nurseryFeeds.has(path)) return nurseryFeed(request.method, nurseryFeeds.get(path));
    if (path === '/api/account' || path.startsWith('/api/account/')) return proxyAccount(request, env);
    if (path === '/api/lingotiles/pronounce' && active.has('lingotiles')) return pronounceWord(request);
    if (path === '/api/health' && request.method === 'GET') {
      return Response.json({ ok: true, service: 'brclio-pocket', version, syncAvailable: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (path.startsWith('/api/')) {
      return Response.json({ error: path.startsWith('/api/v1/') ? 'sync_unavailable' : 'not_found' }, { status: path.startsWith('/api/v1/') ? 503 : 404, headers: { 'Cache-Control': 'no-store' } });
    }
    let decodedPath;
    try { decodedPath = decodeURIComponent(path); } catch { return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } }); }
    // Old links and cached files must not reach the static asset binding.
    if (decodedPath === '/blog' || decodedPath.startsWith('/blog/') || decodedPath === '/schemas/blog-storage-v1.json') {
      return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    if (path.startsWith('/projects/')) {
      const match = path.match(/^\/projects\/([a-z][a-z0-9-]{0,47})\//);
      if (!match || !active.has(match[1])) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      // The former replacement-photo directory is retired, including stale CDN assets.
      if (path.startsWith('/projects/firstsight/media/')) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      // ASSETS can retain a formerly published image after its source is removed.
      // Only this build's imported photos may reach that binding.
      if (decodedPath.startsWith('/projects/firstsight/assets/original/') && !firstsightAssets.has(path)) {
        return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
}

export default createPagesWorker({
  activeProjectIds: typeof __BRCLIO_ACTIVE_PROJECTS__ === 'undefined' ? [] : __BRCLIO_ACTIVE_PROJECTS__,
  firstsightAssetPaths: typeof __BRCLIO_FIRSTSIGHT_ASSETS__ === 'undefined' ? [] : __BRCLIO_FIRSTSIGHT_ASSETS__,
  version: typeof __BRCLIO_VERSION__ === 'undefined' ? 'unknown' : __BRCLIO_VERSION__
});
