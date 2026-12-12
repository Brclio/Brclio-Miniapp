'use strict';

const { toStoredFavorite, fromStoredFavorite, validSssId } = require('./nursery-id');
const { SONGS } = require('../data/nursery-songs');
const streamWorkIds = new Set(require('../data/sss-streams'));
const accountSync = require('./account-sync');
const { webOrigin } = require('../config');
const { NURSERY_LOCAL_KEY: STORAGE_KEY, NURSERY_FAVORITES_KEY: FAVORITES_KEY } = require('./account-sync-schema');

const MODES = Object.freeze(['sequence', 'shuffle', 'repeat-one']);

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function createNurseryAudio(options) {
  const opts = options || {};
  const platform = opts.wx || (typeof wx !== 'undefined' ? wx : {});
  const sync = opts.sync || null;
  const storage = sync ? sync.storage : platform;
  const songs = opts.songs || SONGS;
  const library = opts.library || (!opts.songs && require('./nursery-library'));
  const byId = new Map(songs.map(song => [String(song.id), song]));
  const findSong = id => library && library.getSong(String(id)) || byId.get(String(id));
  const now = opts.now || Date.now;
  const schedule = opts.setTimeout || setTimeout;
  const cancel = opts.clearTimeout || clearTimeout;
  const random = opts.random || Math.random;
  const listeners = new Set();
  const bindings = [];
  let context = null;
  let loadedUrl = '';
  let videoDriver = null;
  let fallbackAudio = false;
  let overrideUrl = '';
  let resumeOnCanplay = false;
  let pendingRecent = null;
  let loadedSongId = '';
  let shouldPlay = false;
  let awaitingNativeEnd = false;
  let disposed = false;
  let sleepDeadline = 0;
  let sleepTimer = null;
  let pendingSeek = null;
  let seekCheck = null;
  const failedSeekUrls = new Set();
  let videoStartedToken = -1;
  let nativeVideoTime = null;
  let lastSavedTime = 0;
  let scope = sync ? sync.getScope() : 'guest';
  let favoriteWriteFailed = false;
  let favoriteIds = [];
  const history = [];
  const state = {
    status: 'idle', error: '', currentSong: null, currentTime: 0, duration: 0,
    mediaKind: 'audio', foregroundAudio: false, foregroundUrl: '', videoPlaybackUrl: '', videoToken: 0, videoStartTime: 0, pendingSongId: '',
    mode: 'sequence', favorites: [], queueSource: '', queue: songs.map(song => String(song.id)),
    sleepRemaining: 0, sleepMinutes: 0, storageNotice: '',
    audioBackend: typeof platform.getBackgroundAudioManager === 'function' ? 'background'
      : typeof platform.createInnerAudioContext === 'function' ? 'inner' : 'unavailable'
  };

  function knownIds(ids) {
    return Array.isArray(ids) ? Array.from(new Set(ids.map(String).filter(id => findSong(id)))) : [];
  }

  function restore() {
    try {
      let saved = storage.getStorageSync ? storage.getStorageSync(STORAGE_KEY) : null;
      if (typeof saved === 'string' && saved) saved = JSON.parse(saved);
      if (saved && saved.version === 1) {
        state.queueSource = saved.queueSource === 'favorites' ? 'favorites' : '';
        if (!sync) state.favorites = knownIds(saved.favorites);
        if (MODES.includes(saved.mode)) state.mode = saved.mode;
        if (saved.recent) {
          pendingRecent = saved.recent;
          restoreRecent();
        }
      }
      if (sync) readFavorites(); else refreshFavoriteQueue();
    } catch (_) {
      state.storageNotice = '上次的收藏与进度暂时无法读取。';
    }
  }
  function restoreRecent() {
    if (!pendingRecent) return;
    const song = findSong(pendingRecent.id);
    if (!song) {
      state.pendingSongId = validSssId(pendingRecent.id) ? pendingRecent.id : '';
      if (!state.pendingSongId) pendingRecent = null;
      return;
    }
    state.currentSong = song;
    state.mediaKind = song.video && (pendingRecent.mediaKind === 'video' || !song.url) ? 'video' : 'audio';
    state.duration = finiteNumber(song.duration, 0);
    state.currentTime = Math.min(finiteNumber(pendingRecent.time, 0), state.duration || Infinity);
    state.videoStartTime = state.currentTime;
    if (state.mediaKind === 'video') state.videoToken++;
    if (state.queueSource === 'favorites') refreshFavoriteQueue();
    else if (validSssId(song.id) && library) state.queue = library.listSongs('sss-' + state.mediaKind).map(item => item.id);
    state.pendingSongId = '';
    pendingRecent = null;
  }

  function refreshLibrary() {
    if (disposed) return;
    restoreRecent();
    if (pendingRecent && !state.currentSong) {
      // A successful catalog load can also confirm that a saved work was removed.
      state.pendingSongId = '';
      pendingRecent = null;
    }
    state.queue = knownIds(state.queue);
    if (state.currentSong && state.status === 'idle') {
      const song = findSong(state.currentSong.id);
      if (song) state.currentSong = song;
    }
    if (sync && !favoriteWriteFailed) {
      try { readFavorites(); } catch (_) { state.storageNotice = '收藏暂时无法读取。'; }
    }
    emit();
  }

  function refreshFavoriteQueue() {
    if (state.queueSource === 'favorites') state.queue = state.favorites.slice();
  }

  function readFavorites() {
    const saved = storage.getStorageSync(FAVORITES_KEY);
    // Retain IDs from newer song catalogs when this client edits another song.
    favoriteIds = saved && Array.isArray(saved.favorites) ? [...new Set(saved.favorites.filter(id => typeof id === 'string' && /^\d{1,20}$/.test(id)))] : [];
    state.favorites = knownIds(favoriteIds.map(fromStoredFavorite));
    refreshFavoriteQueue();
  }
  restore();

  function snapshot() {
    return Object.assign({}, state, {
      currentSong: state.currentSong ? Object.assign({}, state.currentSong) : null,
      favorites: state.favorites.slice(), queue: state.queue.slice()
    });
  }

  function emit() {
    if (disposed) return;
    const value = snapshot();
    listeners.forEach(listener => {
      // A detached or failing page must not break native audio callbacks.
      try { listener(value); } catch (_) { /* subscriber owns its rendering errors */ }
    });
  }

  function persist() {
    if (typeof storage.setStorageSync !== 'function') return;
    lastSavedTime = now();
    try {
      storage.setStorageSync(STORAGE_KEY, {
        version: 1, ...(!sync ? { favorites: state.favorites.slice() } : {}), mode: state.mode,
        ...(state.queueSource ? { queueSource: state.queueSource } : {}),
        recent: state.currentSong ? { id: String(state.currentSong.id), time: state.currentTime,
          ...(state.mediaKind === 'video' ? { mediaKind: 'video' } : {}) } : pendingRecent
      });
      state.storageNotice = favoriteWriteFailed ? '收藏暂未保存，退出后可能丢失。' : '';
    } catch (_) {
      state.storageNotice = '收藏与进度暂未保存，退出后可能丢失。';
    }
  }

  function usesVideoDriver() {
    return state.mediaKind === 'video' || state.foregroundAudio;
  }

  function hasSeekableSoundtrack(song) {
    return song.audio && song.audio.format === 'webm' && song.video && song.video.format === 'hls' && song.video.url;
  }

  function rangeUrl(song, kind) {
    const track = song[kind];
    if (!webOrigin || !track || !validSssId(song.id) || song.work_id !== song.id.slice(4)) return '';
    if (kind === 'video' ? track.format !== 'mp4' : !['webm', 'm4a'].includes(track.format)) return '';
    return webOrigin + '/api/nursery/media/' + song.work_id + '/' + kind + '.' + track.format;
  }

  function isSingleSource(song, kind) {
    const track = song && song[kind];
    return !!(track && rangeUrl(song, kind) && track.url.split('?')[0] ===
      'https://media.bornforthis.cn/originals/' + song.work_id + '/' + kind + '.' + track.format);
  }

  function compatibleUrl(song, format) {
    if (!isSingleSource(song, 'video') || format === 'hls' && !streamWorkIds.has(song.work_id)) return '';
    return webOrigin + '/api/nursery/compatible/' + song.work_id + (format === 'hls' ? '/index.m3u8' : '/video.mp4');
  }

  function soundtrackUrl(song) {
    return isSingleSource(song, 'audio') ? webOrigin + '/nursery-soundtracks/v1/' + song.work_id + '.m4a' : '';
  }

  function retrySingleSource(song, source, error, stalledAudio) {
    const videoOnly = state.mediaKind === 'video';
    let foreground = state.foregroundAudio;
    const pairedVideo = isSingleSource(song, 'video') ? song.video.url : '';
    const proxyVideo = pairedVideo && rangeUrl(song, 'video');
    const compatible = compatibleUrl(song);
    const stream = videoOnly && compatibleUrl(song, 'hls');
    let nextUrl = '';
    if (videoOnly && compatible) {
      if (stream && source === stream) nextUrl = compatible;
      else if (source === compatible) nextUrl = stream ? proxyVideo : pairedVideo;
      else if (stream && source === proxyVideo) nextUrl = pairedVideo;
      else if (!stream && source === pairedVideo) nextUrl = proxyVideo;
    } else if (!foreground && source && source === soundtrackUrl(song)) {
      nextUrl = song.audio.url;
    } else if (compatible) {
      if (foreground) {
        if (source === pairedVideo) nextUrl = compatible;
        else if (source === compatible) nextUrl = proxyVideo;
      } else if (source === song.audio.url) {
        nextUrl = stalledAudio || Number(error && error.errCode) === 10004 ? compatible : rangeUrl(song, 'audio');
      } else if (source === rangeUrl(song, 'audio') || source === pairedVideo) {
        nextUrl = compatible;
      } else if (source === compatible) {
        foreground = !!videoDriver;
        nextUrl = foreground ? compatible : proxyVideo;
      }
    } else if (videoOnly || foreground) {
      if (source === pairedVideo) nextUrl = proxyVideo;
    } else if (source === song.audio.url) {
      // A format error on WebM can use the audio track of this song's MP4 directly.
      nextUrl = song.audio.format === 'webm' && Number(error && error.errCode) === 10004 && pairedVideo
        ? pairedVideo : rangeUrl(song, 'audio');
    } else if (source === rangeUrl(song, 'audio') && song.audio.format === 'webm') {
      nextUrl = pairedVideo;
    } else if (source === pairedVideo) {
      nextUrl = proxyVideo;
    } else if (source === proxyVideo && videoDriver) {
      // A video component has its own decoder. Keep its picture hidden in the audio album.
      foreground = true;
      nextUrl = pairedVideo;
    }
    if (!nextUrl) return null;
    releaseCurrent(!videoOnly && !foreground);
    overrideUrl = nextUrl;
    state.videoStartTime = state.currentTime;
    if (videoOnly) state.videoPlaybackUrl = nextUrl;
    else if (foreground) {
      state.foregroundAudio = true;
      state.foregroundUrl = nextUrl;
      state.videoToken++;
    } else fallbackAudio = nextUrl === pairedVideo || nextUrl === proxyVideo || nextUrl === compatible;
    return startSong(song, false);
  }

  function canVerifySeek(song, kind) {
    return kind === 'audio' && hasSeekableSoundtrack(song) || !!rangeUrl(song, kind);
  }

  function ownsAudio(allowReleasedSource) {
    return !usesVideoDriver() && context && state.currentSong && loadedSongId === String(state.currentSong.id)
      && (context.src === loadedUrl || allowReleasedSource && !context.src);
  }

  function clearSeekCheck() {
    if (seekCheck) cancel(seekCheck.timer);
    seekCheck = null;
  }

  function reachedSeekTarget(check, position) {
    const elapsed = check.awaitingClock ? 1 : (now() - check.started) / 1000;
    return Number.isFinite(position) && position >= check.target - Math.min(0.75, check.target / 4)
      && position <= check.target + elapsed + 1;
  }

  function resumeDirectFromStart() {
    const resume = shouldPlay;
    releaseCurrent(resume && state.mediaKind === 'audio');
    state.currentTime = 0;
    state.videoStartTime = 0;
    if (platform.showToast) platform.showToast({ title: '暂时无法跳转，已回到开头', icon: 'none' });
    if (resume) return startSong(state.currentSong, true);
    state.status = 'paused'; persist(); emit();
    return true;
  }

  function useSeekFallback(stalledAudio) {
    const target = seekCheck.target;
    const kind = state.mediaKind;
    const song = state.currentSong;
    const source = state.foregroundAudio ? state.foregroundUrl : kind === 'video' ? state.videoPlaybackUrl || song.video.url : loadedUrl;
    if (compatibleUrl(song)) {
      state.currentTime = target;
      const retried = retrySingleSource(song, source, null, seekCheck.firstFrame || stalledAudio);
      if (retried !== null) return retried;
      return fail('当前媒体暂时无法在这里播放，请稍后点击重试。');
    }
    if (source && source === rangeUrl(song, kind)) return resumeDirectFromStart();
    failedSeekUrls.add(song[kind].url);
    releaseCurrent(kind === 'audio');
    state.currentTime = target;
    state.videoStartTime = target;
    return startSong(song, false);
  }

  // WeChat may acknowledge a seek for a direct file and then play from zero.
  // Give the native decoder time to show its actual clock before changing source.
  function watchNativeSeek(target, delay, clockMoving, firstFrame) {
    const previous = seekCheck;
    clearSeekCheck();
    const source = state.foregroundAudio ? state.foregroundUrl : state.mediaKind === 'video' ? state.videoPlaybackUrl : loadedUrl;
    // A cold byte-range response may wait for its upstream file. Only start the
    // short position check once the decoder is actually delivering moving frames.
    const compatible = compatibleUrl(state.currentSong);
    const checkingCompatible = !!compatible && source === compatible;
    const checkingVideo = !!compatible && usesVideoDriver();
    const originalAudio = !!compatible && !usesVideoDriver() && source === state.currentSong.audio.url;
    const checkingStream = state.mediaKind === 'video' && !!source && source === compatibleUrl(state.currentSong, 'hls');
    const awaitingClock = !clockMoving && !!source && (checkingStream || checkingCompatible || source === rangeUrl(state.currentSong, usesVideoDriver() ? 'video' : 'audio'));
    let timeout = checkingVideo ? Math.max(8000, delay) : delay;
    // Allow for the first segment or MP4 metadata on a cold mobile connection.
    // Seek callbacks and metadata alone cannot confirm that a frame was shown.
    if (awaitingClock) timeout = checkingStream ? 20000 : 15000;
    else if (checkingStream) timeout = 12000;
    // Canplay may arrive late and issue the outstanding native seek. It must not
    // start a fresh eight-second deadline for the same original audio request.
    const started = originalAudio && previous && previous.target === target ? previous.started : now();
    if (originalAudio) timeout = Math.min(timeout, Math.max(0, started + 8000 - now()));
    const soundtrack = !usesVideoDriver() && !!source && source === soundtrackUrl(state.currentSong);
    if (soundtrack) timeout = 6000;
    const check = { target, firstFrame, started, awaitingClock, soundtrack,
      lastPosition: soundtrack && ownsAudio() ? context.currentTime : null, timer: null };
    seekCheck = check;
    function verify(finalSample = false) {
      if (seekCheck !== check) return;
      if (checkSleep() || !shouldPlay) return clearSeekCheck();
      if (!usesVideoDriver() && !ownsAudio(true)) {
        // Another feature may have claimed WeChat's single background manager.
        clearSeekCheck(); loadedSongId = ''; shouldPlay = false; state.status = 'paused'; persist(); emit();
        return;
      }
      const position = usesVideoDriver() ? nativeVideoTime : context.currentTime;
      // TimeUpdate is foreground-only on WeChat. If the app was hidden before
      // the first sample, verify that its native clock is still moving.
      const needsSecondSample = check.soundtrack && !reachedSeekTarget(check, check.lastPosition)
        && reachedSeekTarget(check, position) && position > check.target + 0.05;
      const arrived = check.soundtrack ? soundtrackAdvanced(check, position)
        : check.firstFrame ? position > 0.05 : reachedSeekTarget(check, position) && (!compatible || position > check.target + 0.05);
      if (!arrived) {
        if (needsSecondSample && !finalSample) {
          check.timer = schedule(() => verify(true), 350);
          return;
        }
        const heldAtTarget = originalAudio && (!Number.isFinite(position) || Math.abs(position - target) <= 0.05);
        const remaining = started + 8000 - now();
        if (heldAtTarget && remaining > 0) {
          check.timer = schedule(verify, remaining);
          return;
        }
        return useSeekFallback(heldAtTarget);
      }
      confirmSeek();
      readProgress(); persist(); emit();
    }
    check.timer = schedule(verify, timeout);
  }

  function confirmSeek() {
    if (!usesVideoDriver()) {
      if (pendingSeek === seekCheck.target) pendingSeek = null;
      if (shouldPlay && state.status === 'loading') state.status = 'playing';
    }
    clearSeekCheck();
  }

  function soundtrackAdvanced(check, position) {
    const previous = check.lastPosition;
    const nearTarget = reachedSeekTarget(check, position);
    if (!nearTarget || !Number.isFinite(previous) || position < previous || !reachedSeekTarget(check, previous)) {
      check.lastPosition = nearTarget ? position : null;
      return false;
    }
    return position > previous + 0.05 && position > check.target + 0.05;
  }

  function observeSeekClock(position) {
    if (!seekCheck || !Number.isFinite(position)) return;
    if (seekCheck.soundtrack) {
      if (soundtrackAdvanced(seekCheck, position)) confirmSeek();
      return;
    }
    if (seekCheck.firstFrame && position > 0.05) return confirmSeek();
    if (position > seekCheck.target + 0.05 && reachedSeekTarget(seekCheck, position)) return confirmSeek();
    if (seekCheck.awaitingClock) {
      if (seekCheck.lastPosition !== null && position > seekCheck.lastPosition + 0.05) {
        watchNativeSeek(seekCheck.target, 4000, true);
      } else seekCheck.lastPosition = position;
    }
  }

  function readProgress() {
    if (!ownsAudio()) return;
    state.duration = finiteNumber(context.duration, 0) || state.duration;
    if (pendingSeek === null && !seekCheck) {
      state.currentTime = Math.min(finiteNumber(context.currentTime, state.currentTime), state.duration || Infinity);
    }
  }

  function applyPendingSeek(allowStartTime) {
    if (pendingSeek === null || typeof context.seek !== 'function') return;
    const target = pendingSeek;
    pendingSeek = null;
    try {
      // A newly assigned M4A normally honors startTime. Seeking again on
      // Canplay/Play can restart the native range read that just completed.
      if (allowStartTime && seekCheck && seekCheck.soundtrack && Math.abs(context.currentTime - target) <= 0.15) return;
      if (seekCheck && !seekCheck.awaitingClock && (!overrideUrl || loadedUrl === state.currentSong.audio.url)) watchNativeSeek(target, 1800);
      state.currentTime = Math.min(target, state.duration || Infinity);
      context.seek(target);
      if (seekCheck && seekCheck.soundtrack) seekCheck.lastPosition = context.currentTime;
    } catch (_) {
      if (seekCheck) useSeekFallback();
      else pendingSeek = target;
    }
  }

  function fail(message) {
    clearSeekCheck();
    shouldPlay = false;
    awaitingNativeEnd = false;
    state.status = 'error';
    state.error = message;
    if (isSingleSource(state.currentSong, state.mediaKind)) {
      loadedSongId = '';
      // A timed-out decoder may still start playing later. Retire its callbacks
      // before pausing, and leave the requested position available for a retry.
      if (usesVideoDriver()) {
        const token = state.videoToken++;
        state.videoStartTime = state.currentTime;
        if (videoDriver) videoDriver.pause(token);
      } else if (context && loadedUrl && context.src === loadedUrl) {
        try { context.pause(); } catch (_) { /* preserve the recoverable error */ }
      }
    }
    persist();
    emit();
    return false;
  }

  function audioError(error) {
    if (!ownsAudio(true)) return;
    const song = state.currentSong;
    const code = Number(error && error.errCode);
    const details = code ? '（' + code + '）' : '';
    if (isSingleSource(song, 'audio')) {
      if (!shouldPlay || checkSleep() || error && error.src && error.src !== loadedUrl) return;
      if (!compatibleUrl(song) && !overrideUrl && loadedUrl === rangeUrl(song, 'audio')) return resumeDirectFromStart();
      const retried = retrySingleSource(song, loadedUrl, error);
      if (retried !== null) return retried;
      return fail('音乐暂时无法播放' + details + '，请检查网络后点击重试。');
    }
    if (shouldPlay && seekCheck) return useSeekFallback();
    if (loadedUrl && loadedUrl === rangeUrl(song, 'audio')) return resumeDirectFromStart();
    if (shouldPlay && !fallbackAudio && song.audio && song.audio.format === 'webm' && song.video && song.video.url) {
      // Some WeChat engines cannot decode WebM/Opus. Try the paired MP4/HLS
      // soundtrack once, from the same position, without opening the video UI.
      fallbackAudio = true;
      loadedSongId = '';
      startSong(song, false);
      return;
    }
    if (shouldPlay && videoDriver && song.audio && (song.audio.format === 'hls' || fallbackAudio)) {
      const foregroundUrl = fallbackAudio ? song.video.url : song.audio.url;
      releaseCurrent();
      state.foregroundAudio = true;
      state.foregroundUrl = foregroundUrl;
      state.videoStartTime = state.currentTime;
      state.videoToken++;
      return startSong(song, false);
    }
    fail('音乐暂时无法播放' + details + '，请检查网络后点击重试。');
  }

  function bind(event, handler) {
    if (typeof context['on' + event] === 'function') bindings.push({ event, handler });
  }

  function bindAudioSource() {
    for (const binding of bindings) {
      const off = context['off' + binding.event];
      if (binding.listener) {
        // Lock-screen track buttons address the active queue across source changes.
        // Some engines also expose only permanent listeners.
        if (binding.event === 'Next' || binding.event === 'Prev' || typeof off !== 'function') continue;
        off.call(context, binding.listener);
      }
      const listener = data => {
        if (disposed || binding.listener !== listener || data && data.src && data.src !== loadedUrl) return;
        binding.handler(data);
      };
      binding.listener = listener;
      context['on' + binding.event](listener);
    }
  }

  function checkSleep() {
    if (!sleepDeadline || disposed) return false;
    state.sleepRemaining = Math.max(0, Math.ceil((sleepDeadline - now()) / 1000));
    if (state.sleepRemaining > 0) return false;
    sleepDeadline = 0;
    state.sleepMinutes = 0;
    if (sleepTimer !== null) cancel(sleepTimer);
    sleepTimer = null;
    pause();
    return true;
  }

  // Some native players pause or release the source just before delivering Ended.
  function atNativeEnd() {
    const native = usesVideoDriver() ? null : context;
    const duration = (native && finiteNumber(native.duration, 0)) || state.duration;
    const position = Math.max(state.currentTime, finiteNumber(native ? native.currentTime : nativeVideoTime, 0));
    return duration > 0 && position > 0 && Math.abs(position - duration) <= 1;
  }

  function finishNativePlayback() {
    if (!shouldPlay && !awaitingNativeEnd) return;
    if (seekCheck && !awaitingNativeEnd && !atNativeEnd()) {
      // A shared audio manager can redeliver the outgoing Ended while the next
      // track is opening. Its first-frame watchdog already handles a real stall.
      const elapsed = (now() - seekCheck.started) / 1000;
      if (seekCheck.firstFrame && !usesVideoDriver() && context.src === loadedUrl && elapsed < 6) return;
      if (state.duration > seekCheck.target + elapsed + 2) return useSeekFallback();
    }
    clearSeekCheck();
    shouldPlay = false;
    awaitingNativeEnd = false;
    state.currentTime = 0;
    if (!checkSleep()) onEnded();
  }

  function rememberNativeAudioEnd() {
    // Background playback may finish without a final TimeUpdate. In that case
    // WeChat can clear the clock or source before Stop and Ended arrive.
    if (shouldPlay && (atNativeEnd() || !context.src || context.currentTime === 0 && state.currentTime > 0 && !seekCheck)) {
      awaitingNativeEnd = true;
    }
  }

  function ensureContext() {
    if (context) return true;
    if (disposed) return false;
    if (state.audioBackend === 'background') {
      try { context = platform.getBackgroundAudioManager(); } catch (_) { context = null; }
    }
    if (!context && typeof platform.createInnerAudioContext === 'function') {
      try {
        context = platform.createInnerAudioContext();
        state.audioBackend = 'inner';
        context.autoplay = false;
        context.obeyMuteSwitch = false;
      } catch (_) { context = null; }
    }
    if (!context) {
      state.audioBackend = 'unavailable';
      return fail('当前微信暂不支持音乐播放，请更新微信后重试。');
    }
    bind('Play', () => {
      if (!ownsAudio() || !shouldPlay && context.paused === true) return;
      if (checkSleep()) return;
      resumeOnCanplay = false;
      shouldPlay = true;
      state.status = seekCheck && seekCheck.soundtrack ? 'loading' : 'playing'; state.error = '';
      readProgress(); applyPendingSeek(true); persist(); emit();
    });
    bind('Pause', () => {
      if (!ownsAudio()) return;
      // src replacement can deliver the previous track's Pause through the
      // shared listener, even after the new source has started.
      if (shouldPlay && (resumeOnCanplay || context.paused === false)) return;
      rememberNativeAudioEnd();
      shouldPlay = false;
      if (seekCheck && !awaitingNativeEnd) loadedSongId = '';
      clearSeekCheck();
      readProgress(); state.status = 'paused'; persist(); emit();
    });
    bind('Stop', () => {
      if (!ownsAudio(true)) return;
      if (context.src && shouldPlay && !atNativeEnd() && (resumeOnCanplay || context.paused === false)) return;
      rememberNativeAudioEnd();
      clearSeekCheck();
      shouldPlay = false;
      state.status = 'paused'; state.currentTime = 0;
      // WeChat releases the background source after Stop; assigning src is needed to replay.
      loadedSongId = ''; persist(); emit();
    });
    bind('Waiting', () => {
      if (!ownsAudio() || !shouldPlay) return;
      if (!seekCheck && compatibleUrl(state.currentSong)) {
        readProgress();
        watchNativeSeek(state.currentTime, 12000, true);
      }
      state.status = 'loading'; emit();
    });
    bind('Canplay', () => {
      if (!ownsAudio() || checkSleep()) return;
      const readyUrl = loadedUrl;
      readProgress();
      applyPendingSeek(true);
      // Some background managers prepare a new src but leave it paused.
      if (resumeOnCanplay && shouldPlay && loadedUrl === readyUrl && ownsAudio() && context.paused === true) {
        resumeOnCanplay = false;
        try { context.play(); } catch (error) { return audioError(error); }
      }
      emit();
    });
    bind('TimeUpdate', () => {
      if (!ownsAudio()) return;
      const previousTime = state.currentTime;
      observeSeekClock(context.currentTime);
      readProgress();
      if (shouldPlay && state.currentTime > previousTime) {
        resumeOnCanplay = false;
        if (state.status === 'loading') state.status = 'playing';
      }
      if (checkSleep()) return;
      if (now() - lastSavedTime >= 5000) persist();
      emit();
    });
    bind('Seeked', () => { if (ownsAudio()) { readProgress(); persist(); emit(); } });
    bind('Ended', () => {
      if (ownsAudio(true) || awaitingNativeEnd && !usesVideoDriver() && (!context.src || context.src === loadedUrl)) finishNativePlayback();
    });
    bind('Error', audioError);
    bind('Next', () => { if (ownsAudio(true)) next(); });
    bind('Prev', () => { if (ownsAudio(true)) previous(); });
    return true;
  }

  function setQueue(settings, selectedId) {
    const queue = settings && settings.queue;
    if (settings && settings.queueSource === 'favorites') state.queueSource = 'favorites';
    else if (Array.isArray(queue)) state.queueSource = '';
    if (state.queueSource === 'favorites') return refreshFavoriteQueue();
    if (Array.isArray(queue)) state.queue = knownIds(queue);
    if (!state.queue.length) state.queue = selectedId ? [selectedId] : songs.map(song => String(song.id));
    if (selectedId && !state.queue.includes(selectedId)) state.queue.unshift(selectedId);
  }

  function availableKind(song, requested) {
    if (!song) return '';
    if (requested === 'video' && song.video && song.video.url) return 'video';
    if (song.url) return 'audio';
    return song.video && song.video.url ? 'video' : '';
  }

  function releaseCurrent(replacingAudio = false) {
    const ownedAudio = ownsAudio();
    clearSeekCheck();
    shouldPlay = false;
    awaitingNativeEnd = false;
    resumeOnCanplay = false;
    loadedSongId = '';
    // Keep the outgoing URL for the immediate handoff in case native rejects
    // the new metadata or src and continues playing our previous track.
    if (!replacingAudio || !ownedAudio) loadedUrl = '';
    pendingSeek = null;
    fallbackAudio = false;
    overrideUrl = '';
    if (usesVideoDriver()) {
      const token = state.videoToken++;
      if (videoDriver) videoDriver.pause(token);
    } else if (!replacingAudio && ownedAudio && typeof context.pause === 'function') {
      try { context.pause(); } catch (_) { /* selection remains usable when native audio fails */ }
    }
    state.foregroundAudio = false; state.foregroundUrl = ''; state.videoPlaybackUrl = '';
    nativeVideoTime = null;
  }

  // Selection alone never assigns a native audio src or starts a video.
  function select(songId, settings, playImmediately = false) {
    if (disposed) return false;
    const song = findSong(songId);
    if (!song) return false;
    const changed = !state.currentSong || String(state.currentSong.id) !== String(song.id);
    const kind = availableKind(song, settings && settings.mediaKind || (changed ? 'audio' : state.mediaKind));
    if (!kind) return false;
    setQueue(settings, String(song.id));
    pendingRecent = null;
    state.pendingSongId = '';
    if (changed || state.mediaKind !== kind) {
      readProgress();
      // Assigning the next audio src replaces the previous one. A separate
      // native pause can complete after that assignment and silence the new song.
      releaseCurrent(playImmediately && kind === 'audio');
      state.currentSong = song;
      state.mediaKind = kind;
      if (changed) state.currentTime = 0;
      state.duration = finiteNumber(song.duration, 0) || (changed ? 0 : state.duration);
      state.videoStartTime = state.currentTime;
      if (kind === 'video') {
        state.videoPlaybackUrl = compatibleUrl(song, 'hls') || compatibleUrl(song);
        state.videoToken++;
      }
      state.status = 'idle'; state.error = '';
      if (changed) history.length = 0;
    }
    persist(); emit();
    return true;
  }

  function setMediaKind(kind, settings) {
    const song = state.currentSong;
    if (disposed || !song || !['audio', 'video'].includes(kind) || availableKind(song, kind) !== kind) return false;
    if (kind === state.mediaKind) return true;
    const wasPaused = state.status === 'paused';
    const autoplay = settings && typeof settings.autoplay === 'boolean' ? settings.autoplay : shouldPlay;
    if (!select(song.id, { mediaKind: kind })) return false;
    if (autoplay) return startSong(song, false);
    if (wasPaused) { state.status = 'paused'; emit(); }
    return true;
  }

  function startSong(song, restart, reload) {
    if (!song) return false;
    awaitingNativeEnd = false;
    const fresh = findSong(song.id);
    if (fresh && availableKind(fresh, state.mediaKind) === state.mediaKind) {
      song = fresh; state.currentSong = fresh;
    }
    if (usesVideoDriver()) {
      if (!videoDriver) return fail('请回到儿歌播放器播放视频。');
      shouldPlay = true; state.error = '';
      if (restart || reload) {
        if (restart) state.currentTime = 0;
        state.videoStartTime = state.currentTime;
        state.videoToken++;
      }
      if (state.videoToken !== videoStartedToken && (state.mediaKind === 'video' || compatibleUrl(song))) {
        if (state.mediaKind === 'video' && !overrideUrl) {
          state.videoPlaybackUrl = compatibleUrl(song, 'hls') || compatibleUrl(song);
          if (!state.videoPlaybackUrl && state.currentTime > 0 && failedSeekUrls.has(song.video.url)) state.videoPlaybackUrl = rangeUrl(song, 'video');
        }
        nativeVideoTime = null;
        if (compatibleUrl(song) || state.currentTime > 0 && canVerifySeek(song, 'video')) {
          watchNativeSeek(state.currentTime, 8000, false, state.currentTime === 0);
        }
        videoStartedToken = state.videoToken;
      }
      state.status = 'loading'; emit();
      videoDriver.play(state.videoToken);
      return true;
    }
    if (!ensureContext()) return false;
    // Taps, queue advancement and video handoffs all use the same audio-only AAC.
    // An explicit fallback URL stays active when resuming that recording.
    if (!overrideUrl && !fallbackAudio) overrideUrl = soundtrackUrl(song);
    const reuseDirect = !reload && song.audio && ownsAudio() && loadedUrl === song.audio.url;
    const needsAlternative = !reuseDirect && !restart && state.currentTime > 0 && song.audio && failedSeekUrls.has(song.audio.url);
    if (needsAlternative && hasSeekableSoundtrack(song)) fallbackAudio = true;
    const track = fallbackAudio ? song.video : song.audio;
    let targetUrl = overrideUrl || (track ? track.url : song.url);
    if (!overrideUrl && !fallbackAudio && needsAlternative) targetUrl = rangeUrl(song, 'audio') || targetUrl;
    const sameSource = ownsAudio() && loadedUrl === targetUrl;
    const outgoingUrl = loadedUrl;
    shouldPlay = true;
    state.status = 'loading'; state.error = '';
    if (restart) state.currentTime = 0;
    emit();
    try {
      bindAudioSource();
      resumeOnCanplay = state.audioBackend === 'background';
      if (sameSource && !restart && !reload) {
        if (compatibleUrl(song)) watchNativeSeek(state.currentTime, 8000, true, state.currentTime === 0);
        context.play();
      }
      else {
        context.title = song.displayTitle || song.title;
        context.singer = song.artist || '儿歌多多';
        context.epname = song.audio ? 'Super Simple Songs' : 'Brclio · 育儿音乐';
        context.coverImgUrl = song.coverUrl || '';
        context.startTime = state.currentTime;
        pendingSeek = state.currentTime > 0 ? state.currentTime : null;
        loadedSongId = String(song.id);
        loadedUrl = targetUrl;
        clearSeekCheck();
        if (compatibleUrl(song) || pendingSeek !== null && !fallbackAudio && canVerifySeek(song, 'audio')) {
          watchNativeSeek(state.currentTime, 8000, false, state.currentTime === 0);
        }
        if (state.audioBackend === 'background' && 'protocol' in context) context.protocol = track && track.format === 'hls' ? 'hls' : 'http';
        const reusesUrl = context.src === loadedUrl;
        if (reusesUrl && restart) pendingSeek = 0;
        const reuseSoundtrack = !reload && reusesUrl && seekCheck && seekCheck.soundtrack;
        if (reuseSoundtrack) pendingSeek = state.currentTime;
        else context.src = loadedUrl;
        if (loadedUrl !== targetUrl || !shouldPlay) return state.status !== 'error';
        // Returning from video may reuse a paused native resource. Some engines
        // skip canplay for that URL and resume the old position unless seek is explicit.
        if (reusesUrl) applyPendingSeek(true);
        if (seekCheck && seekCheck.soundtrack) seekCheck.lastPosition = context.currentTime;
        if (state.audioBackend === 'inner' || reusesUrl && context.paused) context.play();
      }
      persist();
      return true;
    } catch (_) {
      if (outgoingUrl && context.src === outgoingUrl) {
        loadedSongId = ''; loadedUrl = '';
        try { context.pause(); } catch (_) { /* continue reporting or recovering the failed handoff */ }
      }
      if (isSingleSource(song, 'audio')) {
        if (!compatibleUrl(song) && !overrideUrl && targetUrl === rangeUrl(song, 'audio')) return resumeDirectFromStart();
        const retried = retrySingleSource(song, targetUrl);
        if (retried !== null) return retried;
        return fail('音乐暂时无法播放，请检查网络后点击重试。');
      }
      if (targetUrl && targetUrl === rangeUrl(song, 'audio')) return resumeDirectFromStart();
      return fail('音乐暂时无法播放，请检查网络后点击重试。');
    }
  }

  function play(songId, settings) {
    if (disposed) return false;
    if (songId !== undefined && songId !== null) {
      if (!select(songId, settings, true)) return false;
    } else if (settings && (settings.queue || settings.queueSource)) setQueue(settings, state.currentSong && String(state.currentSong.id));
    if (!state.currentSong && state.queueSource === 'favorites' && !state.queue.length) return false;
    if (!state.currentSong && !select(state.queue[0] || (songs[0] && songs[0].id))) return false;
    // After an error, reassigning src forces WeChat to retry a failed network load.
    const reload = state.status === 'error';
    if (reload && isSingleSource(state.currentSong, state.mediaKind)) releaseCurrent(state.mediaKind === 'audio');
    else if (reload) fallbackAudio = false;
    return startSong(state.currentSong, state.currentTime >= state.duration && state.duration > 0, reload);
  }

  function pause() {
    if (disposed) return false;
    const pauseAudio = ownsAudio();
    shouldPlay = false;
    awaitingNativeEnd = false;
    readProgress();
    const token = state.videoToken;
    if (seekCheck || overrideUrl && state.status === 'loading') {
      clearSeekCheck(); loadedSongId = '';
      if (usesVideoDriver()) {
        state.videoToken++; state.videoStartTime = state.currentTime;
      }
    }
    if (usesVideoDriver()) {
      if (videoDriver) videoDriver.pause(token);
    } else if (pauseAudio) {
      try { context.pause(); } catch (_) { /* update UI even if the native callback is unavailable */ }
    }
    resumeOnCanplay = false;
    state.status = state.currentSong ? 'paused' : 'idle';
    persist(); emit();
    return true;
  }

  function advance(direction) {
    if (disposed || !state.queue.length) return false;
    const currentId = state.currentSong && String(state.currentSong.id);
    let id;
    while (history.length && !state.queue.includes(history[history.length - 1])) history.pop();
    if (state.mode === 'shuffle' && direction < 0 && history.length) id = history.pop();
    else if (state.mode === 'shuffle' && state.queue.length > 1) {
      const choices = state.queue.filter(candidate => candidate !== currentId);
      const value = Math.min(0.999999999, Math.max(0, finiteNumber(random(), 0)));
      id = choices[Math.floor(value * choices.length)];
    } else {
      const currentIndex = state.queue.indexOf(currentId);
      id = currentIndex < 0 ? state.queue[direction < 0 ? state.queue.length - 1 : 0]
        : state.queue[(currentIndex + direction + state.queue.length) % state.queue.length];
    }
    const previousHistory = history.slice();
    if (currentId && direction > 0) previousHistory.push(currentId);
    if (!select(id, { mediaKind: state.mediaKind }, true)) return false;
    history.length = 0;
    history.push(...previousHistory.slice(-100));
    return startSong(state.currentSong, true);
  }

  function onEnded() {
    if (state.mode === 'repeat-one' && state.queue.includes(String(state.currentSong.id)) && findSong(state.currentSong.id)) return startSong(state.currentSong, true);
    if (state.queue.length) return advance(1);
    // The work and its entire queue may have been removed during playback.
    state.currentTime = 0; state.status = 'paused'; persist(); emit();
  }

  function next() { return advance(1); }
  function previous() { return advance(-1); }

  function seek(seconds) {
    if (disposed || !state.currentSong || !Number.isFinite(Number(seconds))) return false;
    const position = Math.max(0, Math.min(Number(seconds), state.duration || Infinity));
    awaitingNativeEnd = false;
    const single = !!compatibleUrl(state.currentSong);
    clearSeekCheck();
    state.currentTime = position;
    try {
      if (usesVideoDriver()) {
        state.videoStartTime = position;
        if (single || state.mediaKind === 'video' && position > 0 && canVerifySeek(state.currentSong, 'video')) {
          nativeVideoTime = null;
          if (!shouldPlay) state.videoToken++;
          else {
            watchNativeSeek(position, 1800);
            if (videoDriver) videoDriver.seek(position, state.videoToken);
          }
        } else if (videoDriver) videoDriver.seek(position, state.videoToken);
      } else if ((single || position > 0 && !fallbackAudio) && canVerifySeek(state.currentSong, 'audio') && ownsAudio()) {
        if (shouldPlay) {
          watchNativeSeek(position, 8000, state.status === 'playing', position === 0);
          pendingSeek = position;
          if (state.status !== 'loading') applyPendingSeek();
        } else {
          // Assigning a background src would autoplay. Only resume on explicit play.
          const soundtrack = loadedUrl === soundtrackUrl(state.currentSong) ? loadedUrl : '';
          releaseCurrent();
          if (soundtrack) overrideUrl = soundtrack;
        }
      } else if (ownsAudio() && state.status !== 'loading' && typeof context.seek === 'function') context.seek(position);
      else pendingSeek = position;
      persist(); emit();
      return true;
    } catch (_) { return fail('暂时无法跳转播放位置，请稍后重试。'); }
  }

  function setMode(mode) {
    if (disposed || !MODES.includes(mode)) return false;
    state.mode = mode; history.length = 0; persist(); emit(); return true;
  }

  function toggleFavorite(id) {
    if (disposed || !findSong(id)) return false;
    const key = String(id), index = state.favorites.indexOf(key);
    if (index < 0) state.favorites.push(key);
    else state.favorites.splice(index, 1);
    refreshFavoriteQueue();
    if (sync) {
      const ids = new Set(favoriteIds);
      const storedId = toStoredFavorite(key);
      if (index < 0) ids.add(storedId); else ids.delete(storedId);
      favoriteIds = [...ids];
      try {
        storage.setStorageSync(FAVORITES_KEY, { favorites: favoriteIds.slice() });
        favoriteWriteFailed = false;
      } catch (_) { favoriteWriteFailed = true; }
    }
    persist(); emit(); return index < 0;
  }

  function tickSleep() {
    sleepTimer = null;
    if (!sleepDeadline || disposed || checkSleep()) return;
    emit();
    sleepTimer = schedule(tickSleep, Math.min(1000, Math.max(1, sleepDeadline - now())));
  }

  function setSleepTimer(minutes) {
    if (disposed || !Number.isFinite(Number(minutes)) || Number(minutes) < 0 || Number(minutes) > 240) return false;
    if (sleepTimer !== null) cancel(sleepTimer);
    sleepTimer = null;
    state.sleepMinutes = Number(minutes);
    sleepDeadline = minutes > 0 ? now() + Number(minutes) * 60000 : 0;
    state.sleepRemaining = Math.ceil(Number(minutes) * 60);
    if (sleepDeadline) sleepTimer = schedule(tickSleep, Math.min(1000, Number(minutes) * 60000));
    emit(); return true;
  }

  function stop() {
    if (disposed) return false;
    const stopAudio = ownsAudio();
    clearSeekCheck();
    shouldPlay = false;
    awaitingNativeEnd = false;
    resumeOnCanplay = false;
    loadedSongId = '';
    if (usesVideoDriver()) {
      releaseCurrent(); state.videoStartTime = 0;
    }
    try { if (stopAudio && typeof context.stop === 'function') context.stop(); } catch (_) { /* retain controls */ }
    state.status = state.currentSong ? 'paused' : 'idle'; state.currentTime = 0;
    pendingSeek = null; setSleepTimer(0); persist(); emit(); return true;
  }

  function onAppShow() { checkSleep(); emit(); }
  if (typeof platform.onAppShow === 'function') platform.onAppShow(onAppShow);
  const unsubscribeSync = sync && sync.subscribe(() => {
    if (disposed) return;
    if (scope !== sync.getScope()) {
      scope = sync.getScope();
      // Release the previous account's native source before any callback can
      // persist its progress into the newly selected account.
      releaseCurrent(); pendingRecent = null;
      if (sleepTimer !== null) cancel(sleepTimer);
      sleepTimer = null; sleepDeadline = 0;
      history.length = 0; favoriteWriteFailed = false; favoriteIds = [];
      Object.assign(state, { status: 'idle', error: '', currentSong: null, currentTime: 0,
        duration: 0, mediaKind: 'audio', videoStartTime: 0, pendingSongId: '', mode: 'sequence', favorites: [], queueSource: '', queue: songs.map(song => String(song.id)),
        sleepMinutes: 0, sleepRemaining: 0, storageNotice: '' });
      restore();
    } else if (!favoriteWriteFailed) {
      try { readFavorites(); } catch (_) { state.storageNotice = '收藏暂时无法读取，本机记录已保留。'; }
    }
    emit();
  });

  function attachVideoDriver(driver) {
    function releaseDriver() {
      if (!usesVideoDriver()) return;
      if (shouldPlay) pause();
      state.videoStartTime = state.currentTime;
      state.videoToken++;
    }
    if (videoDriver && videoDriver !== driver) releaseDriver();
    videoDriver = driver;
    return () => {
      if (videoDriver !== driver) return;
      releaseDriver();
      videoDriver = null;
    };
  }

  function videoEvent(token, type, detail) {
    if (disposed || !videoDriver || !usesVideoDriver() || token !== state.videoToken) return;
    if (state.status === 'error' && !shouldPlay && isSingleSource(state.currentSong, state.mediaKind)) return;
    const data = detail || {};
    const streamBuffering = (type === 'waiting' || type === 'error') && state.mediaKind === 'video' && !!state.videoPlaybackUrl
      && state.videoPlaybackUrl === compatibleUrl(state.currentSong, 'hls')
      && (type === 'waiting' || data.fatal !== true && /\bmediaError,\s*details:\s*bufferStalledError\b/i.test(data.errMsg || '')
        && !/\bfatal\s*[:=]\s*true\b/i.test(data.errMsg || ''));
    if (type === 'seekcomplete') {
      // The video's own (also full-screen) progress control bypasses our slider.
      if (seekCheck && !seekCheck.buffering || state.mediaKind !== 'video' || !canVerifySeek(state.currentSong, 'video')) return;
      const device = platform.getDeviceInfo ? platform.getDeviceInfo() : {};
      const reported = data.position == null || data.position === '' ? NaN : Number(data.position);
      const position = device.platform === 'android' || state.duration && reported > state.duration + 1 ? reported / 1000 : reported;
      if (!Number.isFinite(position) || position < 0 || Math.abs(state.currentTime - position) < 1) return;
      state.currentTime = position; state.videoStartTime = position; nativeVideoTime = null;
      if (shouldPlay) watchNativeSeek(position, 1800);
      else state.videoToken++;
      persist();
    } else if (type === 'timeupdate' || type === 'loadedmetadata') {
      state.duration = finiteNumber(data.duration, 0) || state.duration;
      if (type === 'timeupdate') {
        const position = finiteNumber(data.currentTime, state.currentTime);
        if (state.mediaKind === 'video' || state.foregroundAudio && compatibleUrl(state.currentSong)) {
          if (!shouldPlay && state.status === 'paused') return;
          nativeVideoTime = position;
          observeSeekClock(position);
          if (seekCheck) return;
        }
        // The native video can resume after waiting without another play event.
        if (shouldPlay && position > state.currentTime && state.status === 'loading') state.status = 'playing';
        state.currentTime = position;
      }
      if (checkSleep()) return;
      if (now() - lastSavedTime >= 5000) persist();
    } else if (type === 'play') {
      if (checkSleep()) return;
      if (token !== videoStartedToken && (state.mediaKind === 'video' || compatibleUrl(state.currentSong))) {
        videoStartedToken = token;
        if (compatibleUrl(state.currentSong) || state.currentTime > 0 && canVerifySeek(state.currentSong, 'video')) {
          watchNativeSeek(state.currentTime, 8000, false, state.currentTime === 0);
        }
      }
      shouldPlay = true; state.status = seekCheck && seekCheck.firstFrame ? 'loading' : 'playing'; state.error = '';
    } else if (type === 'pause') {
      awaitingNativeEnd = awaitingNativeEnd || shouldPlay && atNativeEnd();
      if (seekCheck && usesVideoDriver()) {
        clearSeekCheck(); state.videoStartTime = state.currentTime;
        if (!awaitingNativeEnd) state.videoToken++;
      }
      shouldPlay = false; state.status = 'paused'; persist();
    } else if (type === 'waiting' || streamBuffering) {
      if (!shouldPlay) return;
      state.status = 'loading';
      // A download can stall after the first frame. Repeated waiting signals
      // share one deadline, which an advancing video clock cancels.
      if (state.mediaKind === 'video' && compatibleUrl(state.currentSong) && !seekCheck) {
        watchNativeSeek(state.currentTime, 12000, true);
        seekCheck.buffering = true;
      }
    } else if (type === 'ended') {
      return finishNativePlayback();
    } else if (type === 'error') {
      const song = state.currentSong, video = song.video;
      if (isSingleSource(song, state.mediaKind)) {
        if (!shouldPlay || checkSleep()) return;
        if (!compatibleUrl(song) && !overrideUrl && state.videoPlaybackUrl) return resumeDirectFromStart();
        const source = state.foregroundAudio ? state.foregroundUrl : state.videoPlaybackUrl || video.url;
        const retried = retrySingleSource(song, source, data);
        if (retried !== null) return retried;
        return fail(state.foregroundAudio ? '音频暂时无法播放，请检查网络后点击重试。' : '视频暂时无法播放，请检查网络后点击重试。');
      }
      if (state.videoPlaybackUrl) return resumeDirectFromStart();
      if (seekCheck && state.mediaKind === 'video' && shouldPlay) return useSeekFallback();
      if (state.foregroundAudio && video && video.url !== state.foregroundUrl && shouldPlay) {
        state.foregroundUrl = video.url;
        state.videoStartTime = state.currentTime;
        state.videoToken++; startSong(state.currentSong, false);
        return;
      }
      fail(state.foregroundAudio ? '音频暂时无法播放，请检查网络后点击重试。' : '视频暂时无法播放，请检查网络后点击重试。'); return;
    } else return;
    emit();
  }

  return {
    refreshLibrary, setMediaKind, attachVideoDriver, videoEvent,
    getState() { checkSleep(); return snapshot(); },
    subscribe(listener) {
      if (disposed || typeof listener !== 'function') return function () {};
      listeners.add(listener); listener(snapshot());
      return function () { listeners.delete(listener); };
    },
    select, play, pause, next, previous, seek, stop, setMode, toggleFavorite, setSleepTimer,
    onPageShow() { return sync ? sync.onShow({ pull: true }) : Promise.resolve(); },
    onPageHide() { return sync ? sync.onHide() : Promise.resolve(); },
    toggle() { return state.status === 'playing' || state.status === 'loading' ? pause() : play(); },
    cycleMode() { return setMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]); },
    // Page unload only unsubscribes. Dispose is for an app teardown or an isolated test.
    dispose() {
      if (disposed) return;
      if (unsubscribeSync) unsubscribeSync();
      stop(); disposed = true;
      if (typeof platform.offAppShow === 'function') platform.offAppShow(onAppShow);
      bindings.forEach(binding => {
        const off = context['off' + binding.event];
        if (typeof off === 'function' && binding.listener) off.call(context, binding.listener);
      });
      if (context && state.audioBackend === 'inner' && typeof context.destroy === 'function') context.destroy();
      listeners.clear();
    }
  };
}

let singleton = null;
function getNurseryAudio() {
  if (!singleton) singleton = createNurseryAudio({ sync: accountSync });
  return singleton;
}

module.exports = { STORAGE_KEY, FAVORITES_KEY, MODES, createNurseryAudio, getNurseryAudio };
