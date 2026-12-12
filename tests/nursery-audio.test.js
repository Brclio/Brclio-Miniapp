'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNurseryAudio, STORAGE_KEY } = require('../miniprogram/lib/nursery-audio');
const { SONGS, SOURCE, getSongById } = require('../miniprogram/data/nursery-songs');

const songs = [
  { id: 'a', title: '第一首', artist: '儿歌多多', url: 'https://example.test/a.mp3', coverUrl: 'https://example.test/a.jpg', duration: 120 },
  { id: 'b', title: '第二首', artist: '儿歌多多', url: 'https://example.test/b.mp3', coverUrl: 'https://example.test/b.jpg', duration: 180 },
  { id: 'c', title: '第三首', artist: '儿歌多多', url: 'https://example.test/c.mp3', coverUrl: 'https://example.test/c.jpg', duration: 90 }
];

function host(settings) {
  const opts = settings || {};
  const events = new Map(), writes = [], timers = new Map();
  const calls = { create: 0, inner: 0, play: 0, pause: 0, stop: 0, seek: [], destroy: 0, sources: [], notices: [] };
  let timestamp = 10000, nextTimer = 0, show = null, source = '';
  const resetsSeek = () => opts.resetsWebm && source.endsWith('.webm') && !source.includes('/api/nursery/media/');
  const player = {
    duration: 120, currentTime: 0, paused: true,
    play() { calls.play++; },
    pause() { calls.pause++; this.paused = true; fire('Pause'); },
    stop() { calls.stop++; fire('Stop'); },
    seek(value) { calls.seek.push(value); this.currentTime = resetsSeek() ? 0 : value; },
    destroy() { calls.destroy++; }
  };
  Object.defineProperty(player, 'src', {
    get() { return source; },
    set(value) {
      assert.ok(this.title, 'native metadata must be assigned before the auto-playing src');
      if (opts.rejectSource && opts.rejectSource(value)) throw new Error('native source was not replaced');
      const sameSource = source === value;
      source = value; calls.sources.push(value);
      if (opts.sourceThrows) throw new Error('native source rejected');
      if (opts.ignoreSameSource && sameSource) return;
      this.currentTime = resetsSeek() ? 0 : this.startTime || 0;
    }
  });
  function fire(event, data) {
    if (event === 'Play') player.paused = false;
    if (event === 'Stop') source = '';
    Array.from(events.get(event) || []).forEach(handler => handler(data));
  }
  ['Play', 'Pause', 'Stop', 'Waiting', 'Canplay', 'TimeUpdate', 'Seeked', 'Ended', 'Error', 'Next', 'Prev'].forEach(event => {
    player['on' + event] = handler => {
      if (!events.has(event)) events.set(event, new Set());
      events.get(event).add(handler);
    };
    player['off' + event] = handler => events.get(event).delete(handler);
  });
  const api = {
    showToast({ title }) { calls.notices.push(title); },
    getBackgroundAudioManager() { calls.create++; if (opts.backgroundFails) throw new Error('unsupported'); return player; },
    createInnerAudioContext() { calls.inner++; return player; },
    getStorageSync() { if (opts.readFails) throw new Error('unreadable'); return opts.saved; },
    setStorageSync(key, value) { if (opts.writeFails) throw new Error('quota exceeded'); writes.push({ key, value: structuredClone(value) }); },
    onAppShow(callback) { show = callback; },
    offAppShow(callback) { if (show === callback) show = null; }
  };
  const audio = createNurseryAudio({
    wx: api, songs: opts.songs || songs, library: opts.library, random: () => 0, now: () => timestamp,
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: timestamp + delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  return {
    audio, player, calls, fire, writes, events, timers,
    advance(milliseconds, runTimers) {
      timestamp += milliseconds;
      if (runTimers !== false) {
        const due = Array.from(timers.entries()).filter(entry => entry[1].at <= timestamp);
        due.forEach(([id, timer]) => { timers.delete(id); timer.callback(); });
      }
    },
    show() { if (show) show(); }
  };
}

test('the frozen source includes exactly the 47 available MP3s with encoded direct URLs and authentic metadata', () => {
  assert.equal(SOURCE.commit, '7de01bfb01e4893bff1299701861bf124f20957c');
  assert.equal(SONGS.length, 47);
  assert.equal(new Set(SONGS.map(song => song.id)).size, 47);
  assert.equal(SONGS.filter(song => song.scene === 'sleep').length, 4);
  for (const song of SONGS) {
    assert.equal(new URL(song.url).origin, SOURCE.origin);
    assert.equal(decodeURIComponent(new URL(song.url).pathname.slice(1)), song.filename);
    assert.match(song.sha256, /^[a-f0-9]{64}$/);
    assert.match(song.blobSha, /^[a-f0-9]{40}$/);
    assert.ok(song.duration > 0 && song.bytes > 0);
    assert.equal(getSongById(song.id), song);
  }
  assert.equal(getSongById('2079653666'), null, 'missing source files must not appear playable');
  assert.equal(SONGS.find(song => song.order === 20).url.includes('%2B'), true, 'plus signs must not be interpreted as spaces');
});

test('selecting a share or restored song never creates audio or assigns auto-playing src', () => {
  const h = host({ saved: { version: 1, recent: { id: 'b', time: 42 }, mode: 'shuffle', favorites: ['b', 'missing', 'b'] } });
  assert.equal(h.audio.getState().status, 'idle');
  assert.equal(h.audio.getState().currentSong.id, 'b');
  assert.equal(h.audio.getState().currentTime, 42);
  assert.deepEqual(h.audio.getState().favorites, ['b']);
  h.audio.select('c', { queue: ['c', 'bad', 'c'] });
  assert.equal(h.calls.create, 0);
  assert.deepEqual(h.calls.sources, []);
  assert.deepEqual(h.audio.getState().queue, ['c']);
  assert.equal(h.audio.getState().currentTime, 0);
  assert.equal(h.audio.select('missing'), false);
  h.audio.dispose();
});

test('native callbacks own loading, progress, paused, replay and error state; listeners can detach', () => {
  const h = host(), updates = [];
  const unsubscribe = h.audio.subscribe(state => updates.push(state));
  assert.equal(h.audio.play('a'), true);
  assert.equal(h.audio.getState().status, 'loading');
  assert.equal(h.calls.create, 1);
  assert.equal(h.calls.play, 0, 'background src auto-plays once');
  h.fire('Play'); assert.equal(h.audio.getState().status, 'playing');
  h.player.currentTime = 15; h.player.duration = 121; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().currentTime, 15);
  assert.equal(h.audio.getState().duration, 121);
  h.fire('Waiting'); assert.equal(h.audio.getState().status, 'loading');
  h.fire('Play'); h.audio.pause(); assert.equal(h.audio.getState().status, 'paused');
  h.audio.toggle(); assert.equal(h.calls.play, 1); h.fire('Play');
  h.fire('Error', { errCode: 10002 });
  assert.equal(h.audio.getState().status, 'error');
  assert.match(h.audio.getState().error, /10002/);
  h.audio.play();
  assert.equal(h.calls.sources.length, 2, 'retry must reload a failed source');
  h.fire('Play'); assert.equal(h.audio.getState().error, '');
  unsubscribe(); const count = updates.length;
  h.fire('TimeUpdate'); assert.equal(updates.length, count);
  h.audio.dispose();
  assert.ok(Array.from(h.events.values()).every(handlers => handlers.size === 0));
});

test('selecting another song pauses old audio and ignores old-source callbacks', () => {
  const h = host();
  h.audio.play('a'); h.fire('Play');
  h.audio.select('b');
  h.fire('TimeUpdate'); h.fire('Pause'); h.fire('Error', { errCode: 10001 });
  assert.equal(h.audio.getState().currentSong.id, 'b');
  assert.equal(h.audio.getState().status, 'idle');
  assert.equal(h.calls.sources.length, 1);
  h.audio.dispose();
});

test('queued native events from a previous song cannot stop, skip or replace the current track', () => {
  const h = host();
  h.audio.play('a');
  h.fire('Play');
  const queued = ['Play', 'Stop', 'Ended', 'Error'].map(event => [...h.events.get(event)][0]);
  h.audio.play('b');
  h.fire('Play');
  h.player.currentTime = 4;
  h.fire('TimeUpdate');
  for (const notify of queued) notify();
  assert.equal(h.audio.getState().currentSong.id, 'b');
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.audio.getState().currentTime, 4);
  assert.deepEqual(h.calls.sources, [songs[0].url, songs[1].url]);
  h.audio.dispose();
});

test('failed source or metadata assignment silences the old song only while the player still owns it', () => {
  for (const field of ['src', 'title']) {
    for (const external of [false, true]) {
      const [first, next, unrelated] = songs;
      const h = host({ rejectSource: url => field === 'src' && url === next.url });
      h.audio.play(first.id);
      h.fire('Play');
      if (external && field === 'src') h.player.src = unrelated.url;
      if (field === 'title') {
        Object.defineProperty(h.player, 'title', {
          get: () => first.title,
          set() {
            if (external) h.player.src = unrelated.url;
            throw new Error('metadata rejected');
          }
        });
      }
      assert.equal(h.audio.play(next.id), false);
      assert.equal(h.audio.getState().status, 'error');
      assert.equal(h.audio.getState().currentSong.id, next.id);
      assert.equal(h.player.src, external ? unrelated.url : first.url);
      assert.equal(h.player.paused, !external);
      h.audio.dispose();
    }
  }
});

test('queue order, native track controls, single repeat and shuffle history are deterministic', () => {
  const h = host();
  h.audio.play('a', { queue: ['a', 'c'] }); h.fire('Play');
  h.fire('Ended'); assert.equal(h.audio.getState().currentSong.id, 'c');
  h.fire('Next'); assert.equal(h.audio.getState().currentSong.id, 'a');
  h.fire('Prev'); assert.equal(h.audio.getState().currentSong.id, 'c');
  h.audio.setMode('repeat-one'); h.fire('Ended');
  assert.equal(h.audio.getState().currentSong.id, 'c');
  assert.equal(h.audio.getState().currentTime, 0);
  h.audio.next(); assert.equal(h.audio.getState().currentSong.id, 'a', 'manual next escapes a single-song loop');
  h.audio.play('a', { queue: ['a', 'b', 'c'] }); h.audio.setMode('shuffle');
  h.audio.next(); assert.equal(h.audio.getState().currentSong.id, 'b');
  h.audio.next(); assert.equal(h.audio.getState().currentSong.id, 'a');
  h.audio.previous(); assert.equal(h.audio.getState().currentSong.id, 'b');
  assert.equal(h.audio.setMode('bad'), false);
  h.audio.dispose();
});

test('single repeat restarts sound at zero when the manager ignores assignment of the same URL', () => {
  const h = host({ ignoreSameSource: true });
  h.audio.setMode('repeat-one');
  h.audio.play('a');
  h.fire('Play');
  h.player.currentTime = h.player.duration;
  h.fire('TimeUpdate');
  h.player.paused = true;
  h.fire('Ended');
  assert.equal(h.player.currentTime, 0);
  assert.equal(h.calls.play, 1);
  h.fire('Play');
  assert.equal(h.audio.getState().currentSong.id, 'a');
  assert.equal(h.audio.getState().status, 'playing');
  h.audio.dispose();
});

test('my favorites is a live queue across playback, restart, removal and switching back to an album', () => {
  const h = host();
  h.audio.toggleFavorite('b');
  h.audio.toggleFavorite('a');
  h.audio.play('b', { queueSource: 'favorites' });
  h.fire('Next');
  assert.equal(h.audio.getState().queueSource, 'favorites');
  assert.equal(h.audio.getState().currentSong.id, 'a');
  const resumed = host({ saved: h.writes.at(-1).value });
  assert.deepEqual(resumed.audio.getState().queue, ['b', 'a']);
  assert.equal(resumed.audio.getState().status, 'idle');
  h.audio.toggleFavorite('b');
  h.audio.toggleFavorite('a');
  assert.deepEqual(h.audio.getState().queue, []);
  h.audio.setMode('repeat-one');
  h.fire('Ended');
  assert.equal(h.audio.getState().status, 'paused');
  h.audio.toggleFavorite('c');
  h.audio.next();
  assert.equal(h.audio.getState().currentSong.id, 'c');
  h.audio.play('a', { queue: ['a', 'b'] });
  h.audio.toggleFavorite('b');
  assert.equal(h.audio.getState().queueSource, '');
  assert.deepEqual(h.audio.getState().queue, ['a', 'b']);
});

test('previous before a song is selected starts the final queue item', () => {
  const h = host();
  h.audio.previous(); assert.equal(h.audio.getState().currentSong.id, 'c');
  h.audio.dispose();
});

test('seek clamps to duration, saved progress resumes only after play, and Stop reloads its source', () => {
  const h = host({ saved: { version: 1, recent: { id: 'a', time: 25 } } });
  h.audio.play();
  assert.equal(h.player.startTime, 25);
  h.audio.seek(30);
  assert.deepEqual(h.calls.seek, [], 'a seek during loading waits for the native canplay event');
  h.fire('Canplay'); assert.deepEqual(h.calls.seek, [30]);
  assert.equal(h.audio.getState().currentTime, 30);
  h.audio.seek(1000); assert.equal(h.audio.getState().currentTime, 120);
  h.audio.seek(-5); assert.equal(h.audio.getState().currentTime, 0);
  assert.equal(h.audio.seek('nan'), false);
  h.fire('Stop'); assert.equal(h.audio.getState().status, 'paused');
  h.audio.play(); assert.equal(h.calls.sources.length, 2);
  h.audio.dispose();
});

test('sleep timer uses elapsed wall time, expires after suspension, cancels cleanly, and survives unsubscribe', () => {
  const h = host();
  h.audio.play('a'); h.fire('Play');
  const unsubscribe = h.audio.subscribe(() => {});
  h.audio.setSleepTimer(15); assert.equal(h.audio.getState().sleepRemaining, 900);
  unsubscribe();
  h.advance(1000); assert.equal(h.audio.getState().sleepRemaining, 899);
  h.audio.setSleepTimer(30); assert.equal(h.timers.size, 1);
  h.advance(1800001, false); h.show();
  assert.equal(h.audio.getState().sleepRemaining, 0);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.timers.size, 0);
  h.audio.setSleepTimer(60); h.audio.setSleepTimer(0);
  const pauses = h.calls.pause;
  h.advance(3600001); assert.equal(h.calls.pause, pauses);
  assert.equal(h.audio.setSleepTimer(-1), false);
  assert.equal(h.audio.setSleepTimer(241), false);
  h.audio.dispose();
});

test('expired timer checked by native progress pauses without waiting for a JavaScript timeout', () => {
  const h = host();
  h.audio.play('a'); h.fire('Play'); h.audio.setSleepTimer(15);
  h.advance(900001, false); h.fire('TimeUpdate');
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().sleepMinutes, 0);
  h.audio.dispose();
});

test('favorites, mode and recent time persist; invalid persisted input and quota errors remain recoverable', () => {
  const h = host();
  h.audio.toggleFavorite('b'); h.audio.setMode('repeat-one'); h.audio.play('a');
  h.player.currentTime = 44; h.advance(6000); h.fire('TimeUpdate');
  assert.equal(h.writes.at(-1).key, STORAGE_KEY);
  assert.deepEqual(h.writes.at(-1).value, { version: 1, favorites: ['b'], mode: 'repeat-one', recent: { id: 'a', time: 44 } });
  h.audio.toggleFavorite('b'); assert.deepEqual(h.audio.getState().favorites, []);
  h.audio.dispose();
  const bad = host({ readFails: true, writeFails: true });
  assert.match(bad.audio.getState().storageNotice, /无法读取/);
  assert.doesNotThrow(() => bad.audio.play('b'));
  bad.fire('Play'); assert.equal(bad.audio.getState().status, 'playing');
  bad.audio.toggleFavorite('b'); assert.deepEqual(bad.audio.getState().favorites, ['b']);
  assert.match(bad.audio.getState().storageNotice, /暂未保存/);
  bad.audio.dispose();
  const malformed = host({ saved: { version: 1, recent: { id: 'bad', time: -5 }, favorites: 'bad', mode: 'bad' } });
  assert.equal(malformed.audio.getState().currentSong, null);
  assert.equal(malformed.audio.getState().mode, 'sequence');
  malformed.audio.dispose();
});

test('inner-audio fallback plays once and destroys its own context; unsupported hosts show recoverable errors', () => {
  const h = host({ backgroundFails: true });
  h.audio.play('a');
  assert.equal(h.audio.getState().audioBackend, 'inner');
  assert.equal(h.calls.inner, 1); assert.equal(h.calls.play, 1);
  assert.equal(h.player.autoplay, false);
  h.audio.dispose(); h.audio.dispose(); assert.equal(h.calls.destroy, 1);
  const unsupported = createNurseryAudio({ wx: {}, songs });
  assert.equal(unsupported.play('a'), false);
  assert.equal(unsupported.getState().status, 'error');
  unsupported.dispose();
});

test('system audio artwork follows the chosen song before its automatic playback source is set', () => {
  const h = host();
  h.audio.play('a'); assert.equal(h.player.coverImgUrl, songs[0].coverUrl);
  h.fire('Play'); h.audio.next(); assert.equal(h.player.coverImgUrl, songs[1].coverUrl);
  h.audio.previous(); assert.equal(h.player.coverImgUrl, songs[0].coverUrl);
  h.audio.dispose();
});


const paired = {
  id: 'sss-0lS9btv3GVk', title: '10 Apples On My Head', artist: 'Super Simple Songs',
  url: 'https://example.test/apples.webm', duration: 0,
  audio: { url: 'https://example.test/apples.webm', format: 'webm' },
  video: { url: 'https://example.test/apples.m3u8', format: 'hls' }
};
const videoOnly = { id: 'sss-cFwWLLbHC1g', title: 'Collection', video: { url: 'https://example.test/collection.mp4', format: 'mp4' } };
const shortSong = {
  ...paired, id: 'sss-2QkhX7R7K7U', work_id: '2QkhX7R7K7U',
  url: 'https://media.bornforthis.cn/originals/2QkhX7R7K7U/audio.webm',
  audio: { url: 'https://media.bornforthis.cn/originals/2QkhX7R7K7U/audio.webm', format: 'webm' },
  video: { url: 'https://media.bornforthis.cn/originals/2QkhX7R7K7U/video.mp4', format: 'mp4' }
};
const shortM4a = 'https://pocket.bornforthis.cn/nursery-soundtracks/v1/2QkhX7R7K7U.m4a';
const shortCompatible = 'https://pocket.bornforthis.cn/api/nursery/compatible/2QkhX7R7K7U/video.mp4';
const shortRange = 'https://pocket.bornforthis.cn/api/nursery/media/2QkhX7R7K7U/';

function playShortOriginal(h) {
  h.audio.play(shortSong.id);
  assert.equal(h.player.src, shortM4a);
  h.fire('Error', { src: shortM4a, errCode: 10002 });
  assert.equal(h.player.src, shortSong.audio.url);
}

function videoHost(h) {
  const actions = [];
  const detach = h.audio.attachVideoDriver({
    play: token => actions.push(['play', token]),
    pause: token => actions.push(['pause', token]),
    seek: (position, token) => actions.push(['seek', position, token])
  });
  return { actions, detach };
}

test('a synchronous failure to replace the active track releases it before foreground recovery', () => {
  const first = songs[0];
  const h = host({ songs: [first, shortSong], rejectSource: url => url !== first.url });
  const { actions } = videoHost(h);
  h.audio.play(first.id);
  h.fire('Play');
  assert.equal(h.audio.play(shortSong.id), true);
  const state = h.audio.getState();
  assert.equal(state.foregroundAudio, true);
  assert.deepEqual(actions.at(-1), ['play', state.videoToken]);
  assert.equal(h.player.src, first.url);
  assert.equal(h.player.paused, true);
  h.audio.dispose();
});

test('a delayed end after the sleep timer paused a playing song never starts another track', () => {
  for (const mediaKind of ['audio', 'video']) {
    const h = host({ songs: [shortSong, paired] });
    videoHost(h);
    h.audio.play(shortSong.id, { mediaKind });
    const token = h.audio.getState().videoToken;
    if (mediaKind === 'audio') {
      h.fire('Play');
      h.player.currentTime = 2;
      h.fire('TimeUpdate');
    } else {
      h.audio.videoEvent(token, 'play');
      h.audio.videoEvent(token, 'timeupdate', { currentTime: 2, duration: 120 });
    }
    h.audio.setSleepTimer(15);
    h.advance(900000);
    assert.equal(h.audio.getState().status, 'paused');
    if (mediaKind === 'audio') h.fire('Ended');
    else h.audio.videoEvent(token, 'ended');
    assert.equal(h.audio.getState().currentSong.id, shortSong.id);
    assert.equal(h.audio.getState().status, 'paused');
    h.audio.dispose();
  }
});

test('a released background source can end after the final clock sample, unless its queue was canceled', () => {
  for (const cancel of ['none', 'pause', 'seek', 'stop', 'other-source']) {
    const h = host({ songs: [shortSong, songs[0]] });
    h.audio.play(shortSong.id); h.fire('Play');
    h.player.currentTime = 0.4; h.fire('TimeUpdate');
    // TimeUpdate can stop when the page is hidden and the native handle can
    // already be empty by the time its terminal events reach JavaScript.
    h.player.currentTime = 0; h.player.paused = true; h.fire('Stop');
    if (cancel === 'other-source') h.player.src = songs[1].url;
    else if (cancel === 'seek') h.audio.seek(10);
    else if (cancel !== 'none') h.audio[cancel]();
    h.fire('Ended');
    assert.equal(h.audio.getState().currentSong.id, cancel === 'none' ? songs[0].id : shortSong.id, cancel);
    h.audio.dispose();
  }
});

test('late unlabelled stop and ended callbacks from the replaced source do not cancel an active SSS start', () => {
  const h = host({ songs: [songs[0], shortSong] });
  h.audio.play(songs[0].id); h.fire('Play');
  h.audio.next();
  const source = h.player.src;
  // Some native managers dispatch the old Stop through the current listener
  // while src already points at the newly requested song.
  for (const stop of h.events.get('Stop')) stop();
  h.fire('Ended');
  assert.equal(h.player.src, source, 'the next song should still be opening its audio-only source');
  h.fire('Canplay'); h.fire('Play');
  h.player.currentTime = 0.4; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.player.src, source);
  h.audio.dispose();
});

test('audio and video hand off at the same position, ignore released events and preserve paused intent', () => {
  const h = host({ songs: [paired, videoOnly] });
  const { actions } = videoHost(h);
  const state = () => h.audio.getState();
  h.audio.play(paired.id); h.fire('Play');
  h.player.currentTime = 24.5; h.fire('TimeUpdate');
  h.audio.setMediaKind('video');
  const token = state().videoToken;
  assert.equal(state().videoStartTime, 24.5);
  assert.deepEqual(actions, [['play', token]]);
  assert.equal(state().status, 'loading');
  h.fire('Ended'); h.fire('Next'); h.fire('Error');
  assert.equal(state().currentSong.id, paired.id);
  h.audio.videoEvent(token, 'play');
  h.audio.videoEvent(token, 'waiting');
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 32, duration: 129 });
  assert.equal(state().status, 'playing');
  h.audio.pause();
  assert.deepEqual(actions.at(-1), ['pause', token]);
  h.audio.setMediaKind('audio');
  assert.deepEqual(h.calls.sources, [paired.url]);
  h.audio.videoEvent(token, 'ended');
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 95 });
  assert.equal(state().currentTime, 32);
  h.audio.play();
  assert.equal(h.player.startTime, 32);
  assert.deepEqual(h.calls.sources, [paired.url, paired.url]);
  h.fire('Canplay'); h.fire('Play'); h.advance(2000); h.fire('TimeUpdate');
  assert.equal(state().currentTime, 32);
  assert.equal(state().foregroundAudio, false);
  h.audio.dispose();
});

test('video can start without native audio; timer, retry, loops, queue and detach respect the video element lifetime', () => {
  const h = host({ songs: [paired, videoOnly] });
  const { actions, detach } = videoHost(h);
  h.audio.select(paired.id, { mediaKind: 'video' });
  assert.deepEqual(actions, []);
  assert.equal(h.calls.create, 0);
  h.audio.play(); let token = h.audio.getState().videoToken;
  assert.deepEqual(actions.at(-1), ['play', token]);
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 58.4, duration: 125 });
  h.audio.videoEvent(token, 'error');
  h.audio.play();
  assert.equal(h.audio.getState().videoStartTime, 58.4);
  assert.notEqual(h.audio.getState().videoToken, token);
  token = h.audio.getState().videoToken;
  h.audio.setMode('repeat-one'); h.audio.videoEvent(token, 'ended');
  assert.equal(h.audio.getState().videoStartTime, 0);
  const repeatToken = h.audio.getState().videoToken;
  assert.notEqual(token, repeatToken);
  h.audio.setMode('sequence'); h.audio.videoEvent(repeatToken, 'ended');
  const next = h.audio.getState();
  assert.equal(next.currentSong.id, videoOnly.id);
  assert.equal(next.mediaKind, 'video');
  assert.equal(h.audio.setMediaKind('audio'), false);
  h.audio.seek(24);
  assert.deepEqual(actions.at(-1), ['seek', 24, next.videoToken]);
  h.audio.setSleepTimer(15); h.advance(900050);
  assert.deepEqual(actions.at(-1), ['pause', next.videoToken]);
  assert.deepEqual(h.calls.sources, []);
  detach();
  h.audio.videoEvent(next.videoToken, 'ended');
  assert.equal(h.audio.getState().status, 'paused');
  h.audio.dispose();
});

test('a WebM failure falls back once to the matching video soundtrack and an explicit retry keeps the position', () => {
  const h = host({ songs: [paired] });
  h.audio.play(paired.id); h.fire('Play');
  h.player.currentTime = 24; h.fire('TimeUpdate');
  h.fire('Error');
  assert.deepEqual(h.calls.sources, [paired.audio.url, paired.video.url]);
  assert.equal(h.audio.getState().mediaKind, 'audio');
  assert.equal(h.player.startTime, 24);
  h.fire('Error');
  assert.equal(h.audio.getState().status, 'error');
  h.audio.play();
  assert.equal(h.calls.sources.at(-1), paired.audio.url);
  assert.equal(h.player.startTime, 24);
  h.audio.dispose();
});

test('a WebM that acknowledges a seek but restarts from zero falls back from the requested position', () => {
  const h = host({ songs: [paired], resetsWebm: true });
  const { actions } = videoHost(h);
  h.audio.play(paired.id); h.fire('Play');
  assert.deepEqual(h.calls.sources, [paired.audio.url]);
  h.audio.seek(23);
  assert.deepEqual(h.calls.seek, [23]);
  assert.deepEqual(h.calls.sources, [paired.audio.url]);
  h.fire('Seeked'); h.player.currentTime = 1; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().currentTime, 23, 'the native reset cannot overwrite the requested progress');
  h.advance(2000);
  assert.deepEqual(h.calls.sources, [paired.audio.url, paired.video.url]);
  assert.equal(h.player.startTime, 23);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.fire('Error', { errCode: 10001 });
  const state = h.audio.getState();
  assert.equal(state.mediaKind, 'audio');
  assert.equal(state.foregroundUrl, paired.video.url);
  assert.equal(state.videoStartTime, 23);
  assert.deepEqual(actions.at(-1), ['play', state.videoToken]);
  h.audio.dispose();
});

test('paused WebM drag only records the new time until another explicit play, including after restart', () => {
  const settings = { songs: [{ ...paired, duration: 217 }], resetsWebm: true };
  const h = host(settings);
  h.audio.play(paired.id); h.player.duration = 217; h.fire('Play'); h.audio.pause();
  h.audio.seek(145);
  h.player.currentTime = 0; h.fire('TimeUpdate'); h.fire('Seeked');
  assert.deepEqual(h.calls.sources, [paired.audio.url]);
  assert.deepEqual(h.calls.seek, []);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().currentTime, 145);
  const reopened = host({ ...settings, saved: h.writes.at(-1).value });
  assert.deepEqual(reopened.calls.sources, []);
  for (const player of [h, reopened]) {
    player.audio.play();
    assert.equal(player.calls.sources.at(-1), paired.audio.url);
    player.fire('Canplay'); player.fire('Play'); player.advance(2000);
    assert.equal(player.calls.sources.at(-1), paired.video.url);
    assert.equal(player.player.startTime, 145);
    player.audio.dispose();
  }
});

test('pause and continue without a seek reuses the direct WebM and keeps native background playback', () => {
  const h = host({ songs: [paired] });
  h.audio.play(paired.id); h.fire('Play');
  h.player.currentTime = 12; h.fire('TimeUpdate');
  h.audio.pause(); h.audio.play();
  assert.deepEqual(h.calls.sources, [paired.audio.url]);
  assert.deepEqual(h.calls.seek, []);
  assert.equal(h.calls.play, 1);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.fire('Play'); h.audio.seek(24); h.fire('Seeked');
  h.player.currentTime = 24.5; h.fire('TimeUpdate'); h.advance(2200);
  h.audio.pause(); h.audio.play();
  assert.deepEqual(h.calls.sources, [paired.audio.url]);
  assert.equal(h.audio.getState().currentTime, 24.5);
  assert.equal(h.calls.play, 2);
  h.audio.dispose();
});

test('an abandoned WebM seek cannot switch sources after pause, a later drag, or another selection', () => {
  const h = host({ songs: [paired, songs[0]], resetsWebm: true });
  h.audio.play(paired.id); h.fire('Play'); h.audio.seek(23); h.audio.pause();
  h.advance(9000); h.fire('TimeUpdate');
  assert.equal(h.audio.getState().currentTime, 23);
  assert.equal(h.audio.getState().status, 'paused');
  assert.deepEqual(h.calls.sources, [paired.audio.url]);
  h.audio.play(); h.fire('Play'); h.audio.seek(51); h.advance(1000);
  h.audio.seek(77); h.advance(1000);
  assert.equal(h.audio.getState().currentTime, 77);
  assert.equal(h.calls.sources.at(-1), paired.audio.url);
  h.audio.play('a'); h.advance(8000);
  assert.equal(h.calls.sources.at(-1), songs[0].url);
  h.audio.dispose();
});

test('a confirmed WebM seek failure reuses the paired source when returning from video', () => {
  const h = host({ songs: [paired], resetsWebm: true });
  videoHost(h);
  h.audio.play(paired.id); h.fire('Play'); h.audio.seek(23); h.advance(2000);
  h.fire('Canplay'); h.fire('Play'); h.audio.setMediaKind('video');
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 57, duration: 120 });
  h.audio.setMediaKind('audio');
  assert.deepEqual(h.calls.sources, [paired.audio.url, paired.video.url, paired.video.url]);
  assert.equal(h.player.startTime, 57);
  h.audio.dispose();
});

test('a failed direct WebM seek switches to the same audio via the range endpoint and stays in background', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  playShortOriginal(h); h.fire('Play'); h.audio.seek(23); h.advance(1900);
  assert.deepEqual(h.calls.sources, [shortM4a, shortSong.audio.url, shortRange + 'audio.webm']);
  assert.equal(h.player.startTime, 23);
  h.fire('Play'); h.player.currentTime = 23.4; h.fire('TimeUpdate'); h.advance(2000);
  assert.equal(h.audio.getState().currentTime, 23.4);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.audio.pause(); h.audio.play();
  assert.equal(h.calls.sources.length, 3);
  h.audio.dispose();
});

test('an unavailable audio range route switches to the compatible AAC soundtrack at the requested position', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  playShortOriginal(h); h.fire('Play'); h.audio.seek(23); h.advance(1900);
  h.fire('Error', { errCode: 10004 });
  assert.deepEqual(h.calls.sources, [shortM4a, shortSong.audio.url, shortRange + 'audio.webm', shortCompatible]);
  assert.equal(h.player.startTime, 23);
  h.fire('Play'); h.player.currentTime = 23.6; h.fire('TimeUpdate');
  h.audio.pause(); h.audio.play();
  h.player.currentTime = 23.9; h.fire('TimeUpdate'); h.advance(95000);
  assert.equal(h.audio.getState().currentTime, 23.9);
  assert.equal(h.calls.sources.length, 4);
  assert.deepEqual(h.calls.notices, []);
  h.audio.dispose();
});

test('a seek watchdog never reclaims the shared background manager after another feature starts playing', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  h.audio.play(shortSong.id); h.fire('Play'); h.audio.seek(23);
  h.player.src = songs[0].url;
  h.advance(6000);
  assert.deepEqual(h.calls.sources, [shortM4a, songs[0].url]);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().currentTime, 23);
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('nursery controls and teardown leave audio that another feature now owns playing', () => {
  for (const action of ['pause', 'stop', 'select', 'dispose']) {
    const h = host();
    h.audio.play('a');
    h.fire('Play');
    const otherUrl = 'https://example.test/another-feature.mp3';
    h.player.src = otherUrl;
    const pauses = h.calls.pause, stops = h.calls.stop;
    if (action === 'select') h.audio.select('b');
    else h.audio[action]();
    assert.equal(h.calls.pause, pauses, action + ' paused another feature');
    assert.equal(h.calls.stop, stops, action + ' stopped another feature');
    assert.equal(h.player.src, otherUrl);
    h.audio.dispose();
  }
});

test('stopping or switching media cancels outstanding checks and retired callbacks never restart the track', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  videoHost(h);
  playShortOriginal(h); h.fire('Play'); h.audio.seek(23); h.advance(2000);
  assert.equal(h.calls.sources.at(-1), shortRange + 'audio.webm');
  h.audio.setMediaKind('video'); h.fire('Error');
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 23.3, duration: 48 });
  h.audio.seek(31); h.audio.stop(); h.audio.videoEvent(token, 'ended'); h.advance(15000);
  assert.equal(h.timers.size, 0);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().currentTime, 0);
  assert.deepEqual(h.calls.notices, []);
  h.audio.dispose();
});

test('an MP4 that resumes at zero switches to the same visible video and ignores retired frames', () => {
  const h = host({ songs: [shortSong] });
  const { actions } = videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const first = h.audio.getState().videoToken;
  h.audio.videoEvent(first, 'play'); h.audio.seek(24);
  h.audio.videoEvent(first, 'timeupdate', { currentTime: 0.6 }); h.advance(14900);
  assert.equal(h.audio.getState().videoToken, first);
  h.advance(101);
  const state = h.audio.getState(), token = state.videoToken;
  assert.equal(state.videoPlaybackUrl, shortSong.video.url);
  assert.equal(state.mediaKind, 'video');
  assert.equal(state.videoStartTime, 24);
  assert.deepEqual(actions.at(-1), ['play', token]);
  h.audio.videoEvent(first, 'ended');
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 24.6 }); h.advance(9000);
  assert.equal(h.audio.getState().currentTime, 24.6);
  assert.deepEqual(h.calls.sources, []);
  h.audio.videoEvent(token, 'error');
  assert.equal(h.audio.getState().videoPlaybackUrl, shortRange + 'video.mp4');
  assert.equal(h.audio.getState().videoStartTime, 24.6);
  assert.deepEqual(h.calls.notices, []);
  h.audio.dispose();
});

test('a paused MP4 drag preserves its requested time without starting the native video', () => {
  const h = host({ songs: [shortSong] });
  const { actions } = videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const first = h.audio.getState().videoToken;
  h.audio.videoEvent(first, 'play'); h.audio.pause();
  const before = actions.length;
  h.audio.seek(24);
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(first, 'timeupdate', { currentTime: 2 }); h.audio.videoEvent(token, 'timeupdate', { currentTime: 0 });
  h.advance(12000);
  assert.equal(actions.length, before);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().currentTime, 24);
  h.audio.play(); h.audio.videoEvent(token, 'timeupdate', { currentTime: 24.3 }); h.advance(9000);
  assert.equal(h.audio.getState().currentTime, 24.3);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortCompatible);
  h.audio.dispose();
});

test('a seek from the native video control also keeps the target when actual MP4 playback resets', () => {
  const h = host({ songs: [shortSong] });
  videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(token, 'play'); h.audio.videoEvent(token, 'timeupdate', { currentTime: 6, duration: 48 });
  h.audio.videoEvent(token, 'seekcomplete', { position: 24000 });
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 0.6 }); h.advance(15000);
  assert.equal(h.audio.getState().videoStartTime, 24);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortSong.video.url);
  h.audio.dispose();
});

test('cold MP4 range requests can wait for data and stationary frames without losing the requested position', () => {
  const h = host({ songs: [shortSong] });
  videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const compatible = h.audio.getState().videoToken;
  h.audio.videoEvent(compatible, 'play'); h.audio.seek(12);
  h.audio.videoEvent(compatible, 'timeupdate', { currentTime: 0.4 }); h.advance(15000);
  const original = h.audio.getState();
  assert.equal(original.videoPlaybackUrl, shortSong.video.url);
  h.audio.videoEvent(original.videoToken, 'error');
  const routed = h.audio.getState().videoToken;
  h.advance(9000);
  h.audio.videoEvent(routed, 'loadedmetadata', { duration: 48 });
  h.audio.videoEvent(routed, 'timeupdate', { currentTime: 0 });
  h.advance(5500); h.audio.videoEvent(routed, 'timeupdate', { currentTime: 0 });
  assert.equal(h.audio.getState().videoToken, routed);
  assert.equal(h.audio.getState().currentTime, 12);
  h.audio.videoEvent(routed, 'timeupdate', { currentTime: 12.4 }); h.advance(90000);
  assert.equal(h.audio.getState().currentTime, 12.4);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortRange + 'video.mp4');
  assert.deepEqual(h.calls.notices, []);
  h.audio.dispose();
});

test('a cold audio range route checks genuine native progress after buffering and keeps the requested time on the compatible recording if the original resets', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  playShortOriginal(h); h.fire('Play'); h.audio.seek(23); h.advance(2000);
  h.fire('Canplay'); h.player.currentTime = 0; h.fire('TimeUpdate'); h.advance(12000);
  assert.equal(h.calls.sources.at(-1), shortRange + 'audio.webm');
  h.player.currentTime = 0.3; h.fire('TimeUpdate'); h.advance(1000);
  h.player.currentTime = 1.3; h.fire('TimeUpdate'); h.advance(4000);
  assert.equal(h.calls.sources.at(-1), shortCompatible);
  assert.equal(h.player.startTime, 23);
  h.fire('Play'); h.player.currentTime = 23.5; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().currentTime, 23.5);
  assert.equal(h.calls.notices.length, 0);
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('the seek workaround leaves ordinary range-capable audio and WebM without a paired HLS source alone', () => {
  for (const track of [
    { ...paired, audio: { url: 'https://example.test/a.m4a', format: 'm4a' } },
    { ...paired, video: videoOnly.video },
    { ...paired, video: null }
  ]) {
    const h = host({ songs: [track] });
    h.audio.play(track.id); h.fire('Play'); h.audio.seek(23);
    assert.deepEqual(h.calls.sources, [track.audio.url]);
    assert.deepEqual(h.calls.seek, [23]);
    h.audio.dispose();
  }
});

test('catalog hydration restores a saved SSS video without autoplay or overriding a later explicit choice', () => {
  let ready = false;
  const library = {
    getSong: id => ready && id === paired.id ? paired : null,
    listSongs: () => ready ? [paired] : []
  };
  const settings = { library, saved: { version: 1, recent: { id: paired.id, time: 72, mediaKind: 'video' } } };
  const h = host(settings), second = host(settings);
  assert.equal(h.audio.getState().pendingSongId, paired.id);
  second.audio.select('b');
  ready = true;
  h.audio.refreshLibrary(); second.audio.refreshLibrary();
  const state = h.audio.getState();
  assert.equal(state.currentSong.id, paired.id);
  assert.equal(state.mediaKind, 'video');
  assert.equal(state.currentTime, 72);
  assert.deepEqual(state.queue, [paired.id]);
  assert.equal(h.calls.create, 0);
  assert.equal(second.audio.getState().currentSong.id, 'b');
  h.audio.dispose(); second.audio.dispose();
});


test('refreshing the catalog uses the new media URL on replay and removes retired works from the queue', () => {
  const direct = { ...paired, video: videoOnly.video };
  const works = new Map([[direct.id, direct], [videoOnly.id, videoOnly]]);
  const lib = { getSong: id => works.get(id), listSongs: () => Array.from(works.values()) };
  const h = host({ songs: [], library: lib });
  h.audio.play(paired.id, { queue: [paired.id, videoOnly.id] });
  h.fire('Play'); h.player.currentTime = 12; h.fire('TimeUpdate');
  const replacement = { ...direct, url: 'https://example.test/renewed.webm', audio: { ...direct.audio, url: 'https://example.test/renewed.webm' } };
  works.set(paired.id, replacement); works.delete(videoOnly.id);
  h.audio.refreshLibrary();
  assert.deepEqual(h.calls.sources, [paired.url]);
  assert.deepEqual(h.audio.getState().queue, [paired.id]);
  h.audio.pause(); h.audio.play();
  assert.equal(h.calls.sources.at(-1), replacement.url);
  assert.equal(h.player.startTime, 12);
  works.delete(paired.id); h.audio.refreshLibrary();
  h.fire('Ended');
  assert.equal(h.audio.getState().status, 'paused');
  h.audio.dispose();
});


test('an HLS background decoder error hands off to the on-page audio stream and can still switch to video', () => {
  const track = { ...paired, url: 'https://example.test/sound.m3u8', audio: { url: 'https://example.test/sound.m3u8', format: 'hls' } };
  const h = host({ songs: [track] }), { actions } = videoHost(h);
  h.audio.play(track.id); h.fire('Error', { errCode: 10001 });
  const state = h.audio.getState();
  assert.equal(state.mediaKind, 'audio');
  assert.equal(state.foregroundAudio, true);
  assert.equal(state.foregroundUrl, track.url);
  assert.deepEqual(actions.at(-1), ['play', state.videoToken]);
  h.audio.videoEvent(state.videoToken, 'timeupdate', { currentTime: 3, duration: 125 });
  assert.equal(h.audio.getState().status, 'playing');
  h.audio.setMediaKind('video');
  assert.equal(h.audio.getState().videoStartTime, 3);
  assert.equal(h.audio.getState().foregroundAudio, false);
  assert.equal(h.audio.getState().mediaKind, 'video');
  h.audio.dispose();
});

test('a single retries its network-failed WebM on the same-origin route before using the compatible AAC soundtrack in the background', () => {
  const h = host({ songs: [shortSong, songs[0]] });
  videoHost(h);
  playShortOriginal(h);
  h.fire('Play'); h.player.currentTime = 9; h.fire('TimeUpdate');
  const originalError = [...h.events.get('Error')][0];
  h.fire('Error', { errCode: 10002 });
  assert.equal(h.calls.sources.at(-1), shortRange + 'audio.webm');
  assert.equal(h.player.startTime, 9);
  originalError({ errCode: 10002 });
  h.fire('Error', { errCode: 10002, src: shortSong.audio.url });
  assert.equal(h.calls.sources.length, 3);
  h.fire('Error', { errCode: 10004 });
  assert.equal(h.calls.sources.at(-1), shortCompatible);
  assert.equal(h.player.startTime, 9);
  assert.equal(h.audio.getState().foregroundAudio, false);

  h.fire('Play'); h.player.currentTime = 10.2; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().mediaKind, 'audio');
  assert.equal(h.audio.getState().currentTime, 10.2);
  h.advance(95000);
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('a WebM format error tries the paired MP4 soundtrack and exhausts foreground decoders once', () => {
  const h = host({ songs: [shortSong] });
  const { actions } = videoHost(h);
  playShortOriginal(h);
  h.fire('Error', { errCode: 10004 });
  assert.equal(h.calls.sources.at(-1), shortCompatible);
  h.fire('Error');
  assert.deepEqual(h.calls.sources, [shortM4a, shortSong.audio.url, shortCompatible]);
  const first = h.audio.getState();
  assert.equal(first.mediaKind, 'audio');
  assert.equal(first.foregroundAudio, true);
  assert.equal(first.foregroundUrl, shortCompatible);
  h.audio.videoEvent(first.videoToken, 'error');
  const proxy = h.audio.getState();
  assert.equal(proxy.foregroundUrl, shortRange + 'video.mp4');
  h.audio.videoEvent(first.videoToken, 'ended');
  h.audio.videoEvent(proxy.videoToken, 'error');
  const length = actions.length;
  for (const event of ['play', 'timeupdate', 'ended', 'error']) h.audio.videoEvent(proxy.videoToken, event);
  h.advance(95000);
  assert.equal(h.audio.getState().status, 'error');
  assert.equal(h.timers.size, 0);
  assert.equal(actions.length, length);
  h.audio.play();
  assert.equal(h.calls.sources.at(-1), shortM4a);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.audio.dispose();
});

test('a visible MP4 start error stays in video and can retry the compatible file after all three URLs fail', () => {
  const h = host({ songs: [shortSong, songs[0]] });
  const { actions } = videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const firstToken = h.audio.getState().videoToken;
  h.audio.videoEvent(firstToken, 'error');
  const state = h.audio.getState();
  assert.equal(state.videoPlaybackUrl, shortSong.video.url);
  assert.equal(state.foregroundAudio, false);
  assert.equal(state.mediaKind, 'video');
  assert.notEqual(state.videoToken, firstToken);
  assert.deepEqual(actions.at(-1), ['play', state.videoToken]);
  h.audio.videoEvent(firstToken, 'error');
  h.audio.videoEvent(state.videoToken, 'error');
  const last = h.audio.getState();
  assert.equal(last.videoPlaybackUrl, shortRange + 'video.mp4');
  h.audio.videoEvent(last.videoToken, 'error');
  assert.equal(h.audio.getState().status, 'error');
  h.audio.videoEvent(state.videoToken, 'ended');
  assert.equal(h.audio.getState().status, 'error');
  h.audio.play();
  assert.equal(h.audio.getState().videoPlaybackUrl, shortCompatible);
  assert.notEqual(h.audio.getState().videoToken, state.videoToken);
  assert.deepEqual(h.calls.sources, []);
  h.audio.dispose();
});

test('pausing or changing songs cancels pending single recovery and ignores released source callbacks', () => {
  const h = host({ songs: [shortSong, songs[0]] });
  videoHost(h);
  h.audio.play(shortSong.id);
  h.fire('Error', { errCode: 10002 });
  const audioError = [...h.events.get('Error')][0];
  const calls = h.calls.sources.length;
  h.audio.pause(); audioError({ errCode: 10004 }); h.fire('Play'); h.advance(95000);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.calls.sources.length, calls);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  h.audio.videoEvent(h.audio.getState().videoToken, 'error');
  const token = h.audio.getState().videoToken;
  h.audio.pause();
  for (const event of ['error', 'play', 'ended']) h.audio.videoEvent(token, event);
  assert.equal(h.audio.getState().status, 'paused');
  h.audio.play('a'); audioError({ errCode: 10002 }); h.audio.videoEvent(token, 'ended');
  assert.equal(h.calls.sources.at(-1), songs[0].url);
  assert.equal(h.audio.getState().currentSong.id, 'a');
  h.audio.dispose();
});

test('an M4A error also recovers using compatible AAC audio and keeps the audio interface', () => {
  const id = 'PIWYVP6hBEM', url = 'https://media.bornforthis.cn/originals/' + id + '/audio.m4a';
  const song = { ...shortSong, id: 'sss-' + id, work_id: id, url, audio: { format: 'm4a', url },
    video: { format: 'mp4', url: 'https://media.bornforthis.cn/originals/' + id + '/video.mp4' } };
  const h = host({ songs: [song] });
  videoHost(h); h.audio.play(song.id);
  const prepared = 'https://pocket.bornforthis.cn/nursery-soundtracks/v1/' + id + '.m4a';
  assert.equal(h.player.src, prepared);
  h.fire('Error', { errCode: 10002, src: prepared });
  h.fire('Error', { errCode: 10002 }); h.fire('Error', { errCode: 10002 }); h.fire('Error', { errCode: 10004 });
  const compatible = 'https://pocket.bornforthis.cn/api/nursery/compatible/' + id + '/video.mp4';
  assert.deepEqual(h.calls.sources, [prepared, url, 'https://pocket.bornforthis.cn/api/nursery/media/' + id + '/audio.m4a', compatible]);
  const state = h.audio.getState();
  assert.equal(state.mediaKind, 'audio');
  assert.equal(state.foregroundUrl, compatible);
  h.audio.videoEvent(state.videoToken, 'timeupdate', { currentTime: 0.7 });
  assert.equal(h.audio.getState().status, 'playing');
  h.audio.dispose();
});

test('synchronous source failures exhaust background alternatives without recursively replaying from zero', () => {
  const h = host({ songs: [shortSong], sourceThrows: true });
  assert.equal(h.audio.play(shortSong.id), false);
  assert.deepEqual(h.calls.sources, [shortM4a, shortSong.audio.url, shortRange + 'audio.webm', shortCompatible, shortRange + 'video.mp4']);
  assert.equal(h.audio.getState().status, 'error');
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('metadata, play and waiting without a first frame switch the visible video after fifteen seconds, including from zero', () => {
  const h = host({ songs: [shortSong] });
  videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const original = h.audio.getState().videoToken;
  h.audio.videoEvent(original, 'loadedmetadata', { duration: 48 });
  h.audio.videoEvent(original, 'play'); h.audio.videoEvent(original, 'waiting');
  h.audio.videoEvent(original, 'timeupdate', { currentTime: 0 });
  h.advance(14999);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortCompatible);
  h.advance(1);
  const replacement = h.audio.getState();
  assert.equal(replacement.videoPlaybackUrl, shortSong.video.url);
  assert.equal(replacement.videoStartTime, 0);
  assert.equal(replacement.mediaKind, 'video');
  assert.equal(replacement.status, 'loading');
  h.audio.videoEvent(original, 'timeupdate', { currentTime: 23 });
  h.audio.videoEvent(original, 'ended');
  h.audio.videoEvent(replacement.videoToken, 'loadedmetadata', { duration: 48 });
  h.advance(7500);
  assert.equal(h.audio.getState().videoToken, replacement.videoToken);
  h.audio.videoEvent(replacement.videoToken, 'timeupdate', { currentTime: 0.32 });
  h.advance(90000);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortSong.video.url);
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('a silent audio decoder moves through the original to the compatible soundtrack, while healthy playback stays on the preferred sources', () => {
  const h = host({ songs: [shortSong] });
  videoHost(h);
  h.audio.play(shortSong.id);
  h.advance(6000);
  assert.equal(h.player.src, shortSong.audio.url);
  h.advance(8000);
  assert.deepEqual(h.calls.sources, [shortM4a, shortSong.audio.url, shortCompatible]);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.player.currentTime = 0.32; h.fire('TimeUpdate'); h.advance(90000);
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.timers.size, 0);
  h.audio.dispose();

  const dropped = host({ songs: [shortSong] });
  dropped.audio.play(shortSong.id);
  // Some native decoders drop the rejected handle without an Error or Stop event.
  dropped.player.src = '';
  dropped.advance(6000);
  assert.equal(dropped.calls.sources.at(-1), shortSong.audio.url);
  dropped.audio.dispose();

  const good = host({ songs: [shortSong] });
  videoHost(good);
  good.audio.play(shortSong.id); good.fire('Play');
  good.player.currentTime = 0.24; good.fire('TimeUpdate'); good.advance(8000);
  assert.deepEqual(good.calls.sources, [shortM4a]);
  good.audio.setMediaKind('video');
  const token = good.audio.getState().videoToken;
  good.audio.videoEvent(token, 'timeupdate', { currentTime: 0.65 }); good.advance(90000);
  assert.equal(good.audio.getState().videoPlaybackUrl, shortCompatible);
  assert.equal(good.timers.size, 0);
  good.audio.dispose();
});

test('stationary video clocks cannot confirm a seek and all cold decoder failures preserve the time until explicit retry', () => {
  const h = host({ songs: [shortSong] });
  const { actions } = videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const first = h.audio.getState().videoToken;
  h.audio.videoEvent(first, 'timeupdate', { currentTime: 1.4 });
  h.audio.seek(23);
  h.audio.videoEvent(first, 'timeupdate', { currentTime: 23 });
  h.advance(15000);
  const replacement = h.audio.getState().videoToken;
  assert.equal(h.audio.getState().videoPlaybackUrl, shortSong.video.url);
  h.audio.videoEvent(replacement, 'loadedmetadata', { duration: 48 }); h.advance(8000);
  const proxy = h.audio.getState().videoToken;
  assert.equal(h.audio.getState().videoPlaybackUrl, shortRange + 'video.mp4');
  h.advance(15000);
  assert.equal(h.audio.getState().status, 'error');
  assert.deepEqual(actions.at(-1), ['pause', proxy]);
  h.audio.videoEvent(proxy, 'timeupdate', { currentTime: 0.2 });
  h.audio.videoEvent(proxy, 'ended'); h.advance(95000);
  assert.equal(h.audio.getState().currentTime, 23);
  assert.equal(h.timers.size, 0);
  h.audio.play();
  assert.equal(h.audio.getState().videoPlaybackUrl, shortCompatible);
  assert.equal(h.audio.getState().videoStartTime, 23);
  h.audio.dispose();
});

const singlesLibrary = require('../miniprogram/lib/nursery-library');
const tenApples = singlesLibrary.getSong('sss-0lS9btv3GVk');
const applesM4a = 'https://pocket.bornforthis.cn/nursery-soundtracks/v1/0lS9btv3GVk.m4a';
const applesSoundtrack = 'https://pocket.bornforthis.cn/api/nursery/compatible/0lS9btv3GVk/video.mp4';

test('paused video defers background audio until play and reuses the prepared M4A after another visit to video', () => {
  const h = host({ songs: [tenApples], ignoreSameSource: true });
  const { detach } = videoHost(h);
  h.audio.play(tenApples.id, { mediaKind: 'video' });
  h.audio.videoEvent(h.audio.getState().videoToken, 'timeupdate', { currentTime: 21 });
  h.audio.pause();
  h.audio.setMediaKind('audio');
  assert.deepEqual(h.calls.sources, []);
  assert.equal(h.audio.getState().status, 'paused');
  h.audio.play();
  h.fire('Canplay'); h.fire('Play');
  h.player.currentTime = 21.4; h.fire('TimeUpdate');
  assert.deepEqual(h.calls.sources, [applesM4a]);
  assert.deepEqual(h.calls.seek, []);
  h.audio.setMediaKind('video');
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 21.7 });
  h.audio.seek(32); h.audio.videoEvent(token, 'timeupdate', { currentTime: 32.4 });
  // This is also the entry used by an album row, favorites or search.
  h.audio.play(tenApples.id, { mediaKind: 'audio' });
  assert.deepEqual(h.calls.sources, [applesM4a], 'the native handle keeps the prepared audio');
  assert.deepEqual(h.calls.seek, [32.4]);
  assert.equal(h.player.startTime, 32.4);
  h.fire('Play'); h.player.currentTime = 32.7; h.fire('TimeUpdate');
  const pauses = h.calls.pause;
  detach(); h.audio.videoEvent(token, 'pause');
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.calls.pause, pauses, 'detaching the video component must not stop real background audio');
  h.audio.dispose();
});

test('a failed video handoff tries the original source once, while a canceled handoff cannot restart after a late event', () => {
  for (const action of ['error', 'pause', 'next']) {
    const h = host({ songs: [tenApples, shortSong] });
    videoHost(h);
    h.audio.play(tenApples.id, { mediaKind: 'video' });
    h.audio.videoEvent(h.audio.getState().videoToken, 'timeupdate', { currentTime: 8.5 });
    h.audio.setMediaKind('audio');
    const lateError = [...h.events.get('Error')][0];
    if (action === 'error') {
      h.fire('Error', { src: applesM4a, errCode: 10004 });
      assert.deepEqual(h.calls.sources, [applesM4a, tenApples.url]);
      assert.equal(h.player.startTime, 8.5);
      lateError({ errCode: 10004 });
      h.fire('Error', { src: tenApples.url, errCode: 10004 });
      assert.deepEqual(h.calls.sources, [applesM4a, tenApples.url, applesSoundtrack]);
    } else if (action === 'pause') {
      h.audio.pause(); lateError({ errCode: 10004 }); h.fire('Canplay'); h.advance(10000);
      assert.deepEqual(h.calls.sources, [applesM4a]);
      assert.equal(h.audio.getState().status, 'paused');
    } else {
      h.audio.next(); lateError({ errCode: 10004 });
      h.fire('Play'); h.player.currentTime = 0.4; h.fire('TimeUpdate'); h.advance(10000);
      assert.deepEqual(h.calls.sources, [applesM4a, shortM4a]);
      assert.equal(h.audio.getState().status, 'playing');
    }
    h.audio.dispose();
  }
});

test('10 Apples resumes from video only when the background clock advances beyond 24.488237 seconds', () => {
  const h = host({ songs: [tenApples] });
  videoHost(h);
  const target = 24.488237;
  h.audio.play(tenApples.id, { mediaKind: 'video' });
  h.audio.videoEvent(h.audio.getState().videoToken, 'timeupdate', { currentTime: target });
  h.audio.setMediaKind('audio');
  assert.equal(h.player.src, applesM4a);
  assert.equal(h.player.startTime, target);
  assert.equal(h.player.currentTime, target);
  h.fire('Canplay'); h.fire('Play'); h.fire('TimeUpdate');
  assert.equal(h.audio.getState().status, 'loading', 'an acknowledged start time alone does not prove playback');
  assert.deepEqual(h.calls.seek, [], 'the native M4A already started at the requested time');
  h.advance(5999);
  assert.deepEqual(h.calls.sources, [applesM4a]);
  h.advance(1);
  assert.equal(h.player.src, tenApples.audio.url, 'an unresponsive M4A resumes ordinary audio recovery at the same time');
  h.advance(7000);
  h.fire('Canplay'); h.fire('Play'); h.fire('Waiting'); h.fire('Seeked'); h.fire('TimeUpdate');
  h.advance(999);
  assert.deepEqual(h.calls.sources, [applesM4a, tenApples.audio.url]);
  h.advance(1);
  assert.deepEqual(h.calls.sources, [applesM4a, tenApples.audio.url, applesSoundtrack]);
  assert.equal(h.player.startTime, target);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.player.currentTime = target + 0.32; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().currentTime, target + 0.32);
  assert.equal(h.audio.getState().status, 'playing');
  h.fire('Canplay');
  assert.equal(h.player.currentTime, target + 0.32, 'a late Canplay must not rewind successful native playback');
  h.audio.dispose();
});

test('a playing audio drag whose clock holds at its target recovers to the original audio, but a progressing or paused drag never changes sources', () => {
  for (const mode of ['stuck', 'progressing', 'paused']) {
    const h = host({ songs: [tenApples] });
    h.audio.play(tenApples.id); h.fire('Play'); h.player.currentTime = 1; h.fire('TimeUpdate');
    h.audio.seek(27); h.fire('Seeked');
    if (mode === 'paused') h.audio.pause();
    h.advance(5000);
    if (mode === 'progressing') { h.player.currentTime = 27.1; h.fire('TimeUpdate'); h.player.currentTime = 27.2; h.fire('TimeUpdate'); }
    h.advance(1000);
    assert.equal(h.player.src, mode === 'stuck' ? tenApples.url : applesM4a, mode);
    assert.equal(h.audio.getState().currentTime, mode === 'progressing' ? 27.2 : 27, mode);
    if (mode === 'paused') assert.equal(h.audio.getState().status, 'paused');
    h.audio.dispose();
  }
});

test('video handoff uses the audio-only recording even after the larger compatible MP4 worked for ordinary audio', () => {
  const h = host({ songs: [tenApples, shortSong] });
  videoHost(h); h.audio.play(tenApples.id); h.advance(6000); h.advance(8000);
  assert.equal(h.player.src, applesSoundtrack);
  h.player.currentTime = 1; h.fire('TimeUpdate');
  h.audio.setMediaKind('video');
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 1.4 });
  h.audio.seek(24); h.audio.videoEvent(token, 'timeupdate', { currentTime: 24.488237 });
  h.audio.setMediaKind('audio');
  assert.deepEqual(h.calls.sources, [applesM4a, tenApples.url, applesSoundtrack, applesM4a]);
  assert.equal(h.player.startTime, 24.488237);
  h.player.currentTime = 24.8; h.fire('TimeUpdate');
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.timers.size, 0);
  h.audio.videoEvent(token, 'ended');
  assert.equal(h.audio.getState().currentSong.id, tenApples.id);
  h.audio.play(shortSong.id);
  assert.equal(h.player.src, shortM4a);
  h.audio.dispose();
  const fresh = host({ songs: [tenApples] });
  fresh.audio.play(tenApples.id);
  assert.equal(fresh.player.src, applesM4a);
  fresh.audio.dispose();
});

test('a stationary paused resource is checked again on explicit resume or a drag to zero', () => {
  for (const target of [0, 12]) {
    const h = host({ songs: [tenApples] });
    h.audio.play(tenApples.id); h.fire('Play'); h.player.currentTime = 0.5; h.fire('TimeUpdate'); h.player.currentTime = 12; h.fire('TimeUpdate');
    h.audio.pause(); h.advance(9000);
    assert.equal(h.player.src, applesM4a);
    h.audio.play(); h.fire('Play');
    if (target === 0) h.audio.seek(0);
    h.player.currentTime = target + 0.03; h.fire('TimeUpdate'); h.advance(5999);
    assert.equal(h.player.src, applesM4a);
    h.advance(1);
    assert.equal(h.player.src, tenApples.url);
    assert.equal(h.player.startTime, target);
    h.audio.dispose();
  }
});

test('the player returns to the audio-only source after a background fallback decoder fails', () => {
  const h = host({ songs: [tenApples] });
  videoHost(h);
  h.audio.play(tenApples.id); h.advance(6000); h.advance(8000);
  h.player.currentTime = 1.4; h.fire('TimeUpdate');
  h.fire('Error', { errCode: 10004 });
  const foreground = h.audio.getState();
  assert.equal(foreground.foregroundUrl, applesSoundtrack);
  h.audio.videoEvent(foreground.videoToken, 'timeupdate', { currentTime: 1.8 });
  h.audio.setMediaKind('video');
  h.audio.videoEvent(h.audio.getState().videoToken, 'timeupdate', { currentTime: 2.1 });
  h.audio.setMediaKind('audio');
  assert.equal(h.player.src, applesM4a);
  h.fire('Error', { errCode: 10004, src: applesM4a });
  assert.equal(h.player.src, tenApples.url);
  h.audio.dispose();
});

const largeVideo = singlesLibrary.getSong('sss-wtX9hMdLuew');
const largeBase = 'https://pocket.bornforthis.cn/api/nursery/compatible/wtX9hMdLuew/';
const bufferStall = { errMsg: 'HLS error, type: mediaError, details: bufferStalledError, response: "none"' };

test('buffering after an MP4 first frame keeps one deadline, allows recovery, and honors a user pause', () => {
  for (const outcome of ['stalled', 'recovered', 'paused']) {
    const h = host({ songs: [shortSong] });
    videoHost(h);
    h.audio.play(shortSong.id, { mediaKind: 'video' });
    const token = h.audio.getState().videoToken;
    h.audio.videoEvent(token, 'timeupdate', { currentTime: 16.3 });
    h.audio.videoEvent(token, 'waiting'); h.advance(9000);
    h.audio.videoEvent(token, 'waiting'); h.advance(2999);
    assert.equal(h.audio.getState().videoToken, token);
    if (outcome === 'recovered') h.audio.videoEvent(token, 'timeupdate', { currentTime: 16.8 });
    if (outcome === 'paused') h.audio.pause();
    h.advance(1);
    const state = h.audio.getState();
    if (outcome === 'stalled') {
      assert.equal(state.videoPlaybackUrl, shortSong.video.url);
      assert.equal(state.videoStartTime, 16.3);
    } else {
      assert.equal(state.videoPlaybackUrl, shortCompatible);
      assert.equal(state.currentTime, outcome === 'paused' ? 16.3 : 16.8);
      assert.equal(state.status, outcome === 'paused' ? 'paused' : 'playing');
      assert.equal(h.timers.size, 0);
    }
    h.audio.dispose();
  }
});

test('all 431 singles start with audio-only AAC and the matching fast-start MP4 or one of the 22 HLS streams', () => {
  const streamIds = new Set(require('../miniprogram/data/sss-streams'));
  assert.equal(streamIds.size, 22);
  const expected = new Set(streamIds);
  const singles = singlesLibrary.listSongs('sss-video');
  assert.equal(singles.length, 431);
  for (const song of singles) {
    const h = host({ songs: [song] });
    videoHost(h);
    h.audio.play(song.id);
    assert.equal(h.calls.sources[0], 'https://pocket.bornforthis.cn/nursery-soundtracks/v1/' + song.work_id + '.m4a');
    h.fire('Error', { errCode: 10004 });
    assert.equal(h.calls.sources.at(-1), song.audio.url);
    h.fire('Error', { errCode: 10004 });
    const root = 'https://pocket.bornforthis.cn/api/nursery/compatible/' + song.work_id + '/';
    assert.equal(h.calls.sources.at(-1), root + 'video.mp4');
    h.audio.setMediaKind('video');
    const usesStream = streamIds.has(song.work_id);
    const preferred = h.audio.getState();
    assert.equal(preferred.videoPlaybackUrl, root + (usesStream ? 'index.m3u8' : 'video.mp4'));
    h.audio.videoEvent(preferred.videoToken, 'error');
    assert.equal(h.audio.getState().videoPlaybackUrl, usesStream ? root + 'video.mp4' : song.video.url);
    if (usesStream) expected.delete(song.work_id);
    h.audio.dispose();
  }
  assert.equal(expected.size, 0);
});

test('visible HLS can recover from a segment stall and honor the next full-screen seek without remounting', () => {
  const h = host({ songs: [largeVideo] });
  videoHost(h);
  h.audio.play(largeVideo.id, { mediaKind: 'video' });
  const token = h.audio.getState().videoToken;
  h.audio.seek(16.2);
  assert.equal(h.audio.getState().videoStartTime, 16.2);
  assert.equal(h.audio.getState().videoPlaybackUrl, largeBase + 'index.m3u8');
  h.advance(9500);
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 16.61 });
  h.audio.videoEvent(token, 'error', bufferStall);
  h.advance(6000);
  h.audio.videoEvent(token, 'waiting');
  h.advance(5500);
  assert.equal(h.audio.getState().videoToken, token);
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 16.9 });
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.timers.size, 0);
  h.audio.videoEvent(token, 'error', bufferStall);
  h.audio.videoEvent(token, 'seekcomplete', { position: 60000 });
  assert.equal(h.audio.getState().currentTime, 60);
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 60.4 });
  h.audio.seek(12); h.audio.videoEvent(token, 'timeupdate', { currentTime: 12.4 });
  h.audio.videoEvent(token, 'seekcomplete', { position: null });
  assert.equal(h.audio.getState().currentTime, 12.4);
  h.audio.videoEvent(token, 'seekcomplete', { position: 0 });
  assert.equal(h.audio.getState().currentTime, 0);
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 0.3 });
  h.advance(95000);
  assert.equal(h.audio.getState().videoToken, token);
  assert.equal(h.audio.getState().currentTime, 0.3);
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('repeated HLS stalls share a deadline, fall back to compatible MP4 and the original proxy once, and keep the last frame', () => {
  const h = host({ songs: [largeVideo] });
  videoHost(h);
  h.audio.play(largeVideo.id, { mediaKind: 'video' }); h.advance(8000);
  const hls = h.audio.getState().videoToken;
  h.audio.videoEvent(hls, 'timeupdate', { currentTime: 1.5 });
  h.audio.videoEvent(hls, 'waiting'); h.advance(10000);
  h.audio.videoEvent(hls, 'error', bufferStall); h.advance(1999);
  assert.equal(h.audio.getState().videoToken, hls);
  h.advance(1);
  const mp4 = h.audio.getState();
  assert.equal(mp4.videoPlaybackUrl, largeBase + 'video.mp4');
  assert.equal(mp4.videoStartTime, 1.5);
  h.audio.videoEvent(hls, 'timeupdate', { currentTime: 13 });
  h.audio.videoEvent(hls, 'error', bufferStall); h.audio.videoEvent(hls, 'ended');
  assert.equal(h.audio.getState().currentTime, 1.5);
  h.audio.videoEvent(mp4.videoToken, 'error');
  const proxy = h.audio.getState();
  assert.equal(proxy.videoPlaybackUrl, 'https://pocket.bornforthis.cn/api/nursery/media/wtX9hMdLuew/video.mp4');
  h.audio.videoEvent(proxy.videoToken, 'error');
  const last = h.audio.getState();
  assert.equal(last.videoPlaybackUrl, largeVideo.video.url);
  h.audio.videoEvent(last.videoToken, 'error');
  assert.equal(h.audio.getState().status, 'error');
  assert.equal(h.audio.getState().currentTime, 1.5);
  h.audio.dispose();
});

test('HLS cold starts and fatal errors are bounded and a paused or retired segment never restarts playback', () => {
  for (const fatal of [null, { ...bufferStall, fatal: true }, { errMsg: 'manifest load failed' }]) {
    const h = host({ songs: [largeVideo, shortSong] });
    videoHost(h);
    h.audio.play(largeVideo.id, { mediaKind: 'video' });
    const token = h.audio.getState().videoToken;
    if (fatal) h.audio.videoEvent(token, 'error', fatal);
    else {
      h.advance(19500); h.audio.videoEvent(token, 'error', bufferStall); h.advance(500);
    }
    assert.equal(h.audio.getState().videoPlaybackUrl, largeBase + 'video.mp4');
    h.audio.pause(); h.audio.videoEvent(token, 'play'); h.advance(95000);
    assert.equal(h.audio.getState().status, 'paused');
    h.audio.play(shortSong.id); h.audio.videoEvent(token, 'ended'); h.audio.videoEvent(token, 'error', bufferStall);
    assert.equal(h.audio.getState().currentSong.id, shortSong.id);
    h.audio.dispose();
  }
});

test('a pause during an HLS segment stall keeps the exact position until a new user play and cancels all old callbacks', () => {
  const h = host({ songs: [largeVideo] });
  const { actions } = videoHost(h);
  h.audio.play(largeVideo.id, { mediaKind: 'video' }); h.advance(8000);
  const first = h.audio.getState().videoToken;
  h.audio.videoEvent(first, 'timeupdate', { currentTime: 7 });
  h.audio.videoEvent(first, 'error', bufferStall); h.advance(6000); h.audio.pause();
  const paused = h.audio.getState();
  const count = actions.length;
  assert.notEqual(paused.videoToken, first);
  h.audio.videoEvent(first, 'play'); h.audio.videoEvent(first, 'timeupdate', { currentTime: 12 });
  h.audio.videoEvent(first, 'ended'); h.audio.videoEvent(first, 'error', bufferStall); h.advance(95000);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().currentTime, 7);
  assert.equal(h.audio.getState().videoPlaybackUrl, largeBase + 'index.m3u8');
  assert.equal(actions.length, count);
  assert.equal(h.timers.size, 0);
  h.audio.play();
  h.audio.videoEvent(paused.videoToken, 'timeupdate', { currentTime: 7.4 });
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.audio.getState().videoToken, paused.videoToken);
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});
