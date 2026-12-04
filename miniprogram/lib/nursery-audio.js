'use strict';

const { toStoredFavorite, fromStoredFavorite, validSssId } = require('./nursery-id');
const { SONGS } = require('../data/nursery-songs');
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
  let errorPlaybackUrl = '';
  let sourceErrorHandler = null;
  let pendingRecent = null;
  let loadedSongId = '';
  let shouldPlay = false;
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

  function retrySingleSource(song, source, error) {
    const videoOnly = state.mediaKind === 'video';
    let foreground = state.foregroundAudio;
    const pairedVideo = isSingleSource(song, 'video') ? song.video.url : '';
    const proxyVideo = pairedVideo && rangeUrl(song, 'video');
    let nextUrl = '';
    if (videoOnly || foreground) {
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
    releaseCurrent();
    errorPlaybackUrl = nextUrl;
    state.videoStartTime = state.currentTime;
    if (videoOnly) state.videoPlaybackUrl = nextUrl;
    else if (foreground) {
      state.foregroundAudio = true;
      state.foregroundUrl = nextUrl;
      state.videoToken++;
    } else fallbackAudio = nextUrl === pairedVideo || nextUrl === proxyVideo;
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
    releaseCurrent();
    state.currentTime = 0;
    state.videoStartTime = 0;
    if (platform.showToast) platform.showToast({ title: '暂时无法跳转，已回到开头', icon: 'none' });
    if (resume) return startSong(state.currentSong, true);
    state.status = 'paused'; persist(); emit();
    return true;
  }

  function useSeekFallback() {
    const target = seekCheck.target;
    const kind = state.mediaKind;
    const source = kind === 'video' ? state.videoPlaybackUrl : loadedUrl;
    const song = state.currentSong;
    if (source && source === rangeUrl(song, kind)) return resumeDirectFromStart();
    failedSeekUrls.add(song[kind].url);
    releaseCurrent();
    state.currentTime = target;
    state.videoStartTime = target;
    return startSong(song, false);
  }

  // WeChat may acknowledge a seek for a direct file and then play from zero.
  // Give the native decoder time to show its actual clock before changing source.
  function watchNativeSeek(target, delay, clockMoving) {
    clearSeekCheck();
    const source = state.mediaKind === 'video' ? state.videoPlaybackUrl : loadedUrl;
    // A cold byte-range response may wait for its upstream file. Only start the
    // short position check once the decoder is actually delivering moving frames.
    const awaitingClock = !clockMoving && !!source && source === rangeUrl(state.currentSong, state.mediaKind);
    const check = { target, started: now(), awaitingClock, lastPosition: null, timer: null };
    seekCheck = check;
    check.timer = schedule(() => {
      if (seekCheck !== check) return;
      if (checkSleep() || !shouldPlay) return clearSeekCheck();
      if (state.mediaKind === 'audio' && !ownsAudio()) {
        // Another feature may have claimed WeChat's single background manager.
        clearSeekCheck(); loadedSongId = ''; shouldPlay = false; state.status = 'paused'; persist(); emit();
        return;
      }
      const position = state.mediaKind === 'video' ? nativeVideoTime : context.currentTime;
      if (!reachedSeekTarget(check, position)) return useSeekFallback();
      clearSeekCheck();
      readProgress(); persist(); emit();
    }, awaitingClock ? 90000 : delay);
  }

  function observeSeekClock(position) {
    if (!seekCheck || !Number.isFinite(position)) return;
    if (position > seekCheck.target + 0.05 && reachedSeekTarget(seekCheck, position)) return clearSeekCheck();
    if (seekCheck.awaitingClock) {
      if (seekCheck.lastPosition !== null && position > seekCheck.lastPosition + 0.05) {
        watchNativeSeek(seekCheck.target, 4000, true);
      } else seekCheck.lastPosition = position;
    }
  }

  function readProgress() {
    if (!ownsAudio()) return;
    state.duration = finiteNumber(context.duration, 0) || finiteNumber(state.currentSong.duration, 0);
    if (pendingSeek === null && !seekCheck) {
      state.currentTime = Math.min(finiteNumber(context.currentTime, state.currentTime), state.duration || Infinity);
    }
  }

  function applyPendingSeek() {
    if (pendingSeek === null || typeof context.seek !== 'function') return;
    const target = pendingSeek;
    pendingSeek = null;
    try {
      if (seekCheck && !seekCheck.awaitingClock) watchNativeSeek(target, 1800);
      state.currentTime = Math.min(target, state.duration || Infinity);
      context.seek(target);
    } catch (_) {
      if (seekCheck) useSeekFallback();
      else pendingSeek = target;
    }
  }

  function fail(message) {
    clearSeekCheck();
    shouldPlay = false;
    if (isSingleSource(state.currentSong, state.mediaKind)) loadedSongId = '';
    state.status = 'error';
    state.error = message;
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
      if (!errorPlaybackUrl && loadedUrl === rangeUrl(song, 'audio')) return resumeDirectFromStart();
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
    const on = context['on' + event];
    if (typeof on === 'function') {
      on.call(context, handler);
      bindings.push({ event, handler });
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
      if (!ownsAudio()) return;
      if (checkSleep()) return;
      shouldPlay = true;
      state.status = 'playing'; state.error = '';
      readProgress(); applyPendingSeek(); persist(); emit();
    });
    bind('Pause', () => {
      if (!ownsAudio()) return;
      shouldPlay = false;
      if (seekCheck) { clearSeekCheck(); loadedSongId = ''; }
      readProgress(); state.status = 'paused'; persist(); emit();
    });
    bind('Stop', () => {
      if (!ownsAudio(true)) return;
      clearSeekCheck();
      shouldPlay = false;
      state.status = 'paused'; state.currentTime = 0;
      // WeChat releases the background source after Stop; assigning src is needed to replay.
      loadedSongId = ''; persist(); emit();
    });
    bind('Waiting', () => {
      if (ownsAudio() && shouldPlay) { state.status = 'loading'; emit(); }
    });
    bind('Canplay', () => {
      if (!ownsAudio()) return;
      readProgress();
      applyPendingSeek();
      emit();
    });
    bind('TimeUpdate', () => {
      if (!ownsAudio()) return;
      const previousTime = state.currentTime;
      observeSeekClock(context.currentTime);
      readProgress();
      if (shouldPlay && state.currentTime > previousTime && state.status === 'loading') state.status = 'playing';
      if (checkSleep()) return;
      if (now() - lastSavedTime >= 5000) persist();
      emit();
    });
    bind('Seeked', () => { if (ownsAudio()) { readProgress(); persist(); emit(); } });
    bind('Ended', () => {
      if (!ownsAudio(true)) return;
      if (seekCheck && state.duration > seekCheck.target + 2) return useSeekFallback();
      clearSeekCheck();
      shouldPlay = false;
      state.currentTime = 0;
      if (checkSleep()) return;
      onEnded();
    });
    if (typeof context.offError !== 'function') bind('Error', audioError);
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

  function releaseCurrent() {
    clearSeekCheck();
    shouldPlay = false;
    loadedSongId = '';
    loadedUrl = '';
    pendingSeek = null;
    fallbackAudio = false;
    errorPlaybackUrl = '';
    if (usesVideoDriver()) {
      const token = state.videoToken++;
      if (videoDriver) videoDriver.pause(token);
    } else if (context && typeof context.pause === 'function') {
      try { context.pause(); } catch (_) { /* selection remains usable when native audio fails */ }
    }
    state.foregroundAudio = false; state.foregroundUrl = ''; state.videoPlaybackUrl = '';
    nativeVideoTime = null;
  }

  // Selection alone never assigns a native audio src or starts a video.
  function select(songId, settings) {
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
      releaseCurrent();
      state.currentSong = song;
      state.mediaKind = kind;
      if (changed) state.currentTime = 0;
      state.duration = finiteNumber(song.duration, 0) || (changed ? 0 : state.duration);
      state.videoStartTime = state.currentTime;
      if (kind === 'video') state.videoToken++;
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
      if (state.mediaKind === 'video' && state.videoToken !== videoStartedToken) {
        if (!errorPlaybackUrl && state.currentTime > 0 && failedSeekUrls.has(song.video.url)) state.videoPlaybackUrl = rangeUrl(song, 'video');
        nativeVideoTime = null;
        if (state.currentTime > 0 && canVerifySeek(song, 'video')) watchNativeSeek(state.currentTime, 8000);
        videoStartedToken = state.videoToken;
      }
      state.status = 'loading'; emit();
      videoDriver.play(state.videoToken);
      return true;
    }
    if (!ensureContext()) return false;
    const reuseDirect = !reload && song.audio && ownsAudio() && loadedUrl === song.audio.url;
    const needsAlternative = !reuseDirect && !restart && state.currentTime > 0 && song.audio && failedSeekUrls.has(song.audio.url);
    if (needsAlternative && hasSeekableSoundtrack(song)) fallbackAudio = true;
    const track = fallbackAudio ? song.video : song.audio;
    let targetUrl = errorPlaybackUrl || (track ? track.url : song.url);
    if (!errorPlaybackUrl && !fallbackAudio && needsAlternative) targetUrl = rangeUrl(song, 'audio') || targetUrl;
    const sameSource = ownsAudio() && loadedUrl === targetUrl;
    shouldPlay = true;
    state.status = 'loading'; state.error = '';
    if (restart) state.currentTime = 0;
    emit();
    try {
      if (sameSource && !restart && !reload) context.play();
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
        if (pendingSeek !== null && !fallbackAudio && canVerifySeek(song, 'audio')) watchNativeSeek(pendingSeek, 8000);
        if (state.audioBackend === 'background' && 'protocol' in context) context.protocol = track && track.format === 'hls' ? 'hls' : 'http';
        const reusesUrl = context.src === loadedUrl;
        if (typeof context.onError === 'function' && typeof context.offError === 'function') {
          if (sourceErrorHandler) context.offError(sourceErrorHandler);
          const handler = error => { if (handler === sourceErrorHandler) audioError(error); };
          sourceErrorHandler = handler;
          context.onError(handler);
        }
        context.src = loadedUrl;
        // Returning from video may reuse a paused native resource. Some engines
        // skip canplay for that URL and resume the old position unless seek is explicit.
        if (reusesUrl) applyPendingSeek();
        if (state.audioBackend === 'inner') context.play();
      }
      persist();
      return true;
    } catch (_) {
      if (isSingleSource(song, 'audio')) {
        if (!errorPlaybackUrl && targetUrl === rangeUrl(song, 'audio')) return resumeDirectFromStart();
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
      if (!select(songId, settings)) return false;
    } else if (settings && (settings.queue || settings.queueSource)) setQueue(settings, state.currentSong && String(state.currentSong.id));
    if (!state.currentSong && state.queueSource === 'favorites' && !state.queue.length) return false;
    if (!state.currentSong && !select(state.queue[0] || (songs[0] && songs[0].id))) return false;
    // After an error, reassigning src forces WeChat to retry a failed network load.
    const reload = state.status === 'error';
    if (reload && isSingleSource(state.currentSong, state.mediaKind)) releaseCurrent();
    else if (reload) fallbackAudio = false;
    return startSong(state.currentSong, state.currentTime >= state.duration && state.duration > 0, reload);
  }

  function pause() {
    if (disposed) return false;
    shouldPlay = false;
    readProgress();
    const token = state.videoToken;
    if (seekCheck || errorPlaybackUrl && state.status === 'loading') {
      clearSeekCheck(); loadedSongId = '';
      if (usesVideoDriver()) {
        state.videoToken++; state.videoStartTime = state.currentTime;
      }
    }
    if (usesVideoDriver()) {
      if (videoDriver) videoDriver.pause(token);
    } else {
      try { if (context && typeof context.pause === 'function') context.pause(); } catch (_) { /* update UI even if the native callback is unavailable */ }
    }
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
    if (!select(id, { mediaKind: state.mediaKind })) return false;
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
    clearSeekCheck();
    state.currentTime = position;
    try {
      if (usesVideoDriver()) {
        state.videoStartTime = position;
        if (state.mediaKind === 'video' && position > 0 && canVerifySeek(state.currentSong, 'video')) {
          nativeVideoTime = null;
          if (!shouldPlay) state.videoToken++;
          else {
            watchNativeSeek(position, 1800);
            if (videoDriver) videoDriver.seek(position, state.videoToken);
          }
        } else if (videoDriver) videoDriver.seek(position, state.videoToken);
      } else if (position > 0 && !fallbackAudio && canVerifySeek(state.currentSong, 'audio') && ownsAudio()) {
        if (shouldPlay) {
          watchNativeSeek(position, 8000);
          pendingSeek = position;
          if (state.status !== 'loading') applyPendingSeek();
        } else {
          // Assigning a background src would autoplay. Only resume on explicit play.
          releaseCurrent();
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
    clearSeekCheck();
    shouldPlay = false;
    loadedSongId = '';
    if (usesVideoDriver()) {
      releaseCurrent(); state.videoStartTime = 0;
    }
    try { if (context && typeof context.stop === 'function') context.stop(); } catch (_) { /* retain controls */ }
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
    if (videoDriver && videoDriver !== driver && usesVideoDriver()) {
      pause(); state.videoStartTime = state.currentTime; state.videoToken++;
    }
    videoDriver = driver;
    return () => {
      if (videoDriver !== driver) return;
      if (usesVideoDriver()) { pause(); state.videoStartTime = state.currentTime; state.videoToken++; }
      videoDriver = null;
    };
  }

  function videoEvent(token, type, detail) {
    if (disposed || !videoDriver || !usesVideoDriver() || token !== state.videoToken) return;
    if (state.status === 'error' && !shouldPlay && isSingleSource(state.currentSong, state.mediaKind)) return;
    const data = detail || {};
    if (type === 'seekcomplete') {
      // The video's own (also full-screen) progress control bypasses our slider.
      if (seekCheck || state.mediaKind !== 'video' || !canVerifySeek(state.currentSong, 'video')) return;
      const device = platform.getDeviceInfo ? platform.getDeviceInfo() : {};
      const reported = Number(data.position);
      const position = device.platform === 'android' || state.duration && reported > state.duration + 1 ? reported / 1000 : reported;
      if (!Number.isFinite(position) || position <= 0 || Math.abs(state.currentTime - position) < 1) return;
      state.currentTime = position; state.videoStartTime = position; nativeVideoTime = null;
      if (shouldPlay) watchNativeSeek(position, 1800);
      else state.videoToken++;
      persist();
    } else if (type === 'timeupdate' || type === 'loadedmetadata') {
      state.duration = finiteNumber(data.duration, 0) || state.duration;
      if (type === 'timeupdate') {
        const position = finiteNumber(data.currentTime, state.currentTime);
        if (state.mediaKind === 'video') {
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
      if (state.mediaKind === 'video' && token !== videoStartedToken) {
        videoStartedToken = token;
        if (state.currentTime > 0 && canVerifySeek(state.currentSong, 'video')) watchNativeSeek(state.currentTime, 8000);
      }
      shouldPlay = true; state.status = 'playing'; state.error = '';
    } else if (type === 'pause') {
      if (seekCheck && state.mediaKind === 'video') {
        clearSeekCheck(); state.videoStartTime = state.currentTime; state.videoToken++;
      }
      shouldPlay = false; state.status = 'paused'; persist();
    } else if (type === 'waiting') {
      if (!shouldPlay) return;
      state.status = 'loading';
    } else if (type === 'ended') {
      if (seekCheck && state.duration > seekCheck.target + 2) return useSeekFallback();
      clearSeekCheck();
      shouldPlay = false;
      if (checkSleep()) return;
      onEnded();
      return;
    } else if (type === 'error') {
      const song = state.currentSong, video = song.video;
      if (isSingleSource(song, state.mediaKind)) {
        if (!shouldPlay || checkSleep()) return;
        if (!errorPlaybackUrl && state.videoPlaybackUrl) return resumeDirectFromStart();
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
        if (typeof off === 'function') off.call(context, binding.handler);
      });
      if (sourceErrorHandler) context.offError(sourceErrorHandler);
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
