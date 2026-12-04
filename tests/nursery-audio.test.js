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
      source = value; calls.sources.push(value);
      if (opts.sourceThrows) throw new Error('native source rejected');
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
const shortRange = 'https://pocket.bornforthis.cn/api/nursery/media/2QkhX7R7K7U/';

function videoHost(h) {
  const actions = [];
  const detach = h.audio.attachVideoDriver({
    play: token => actions.push(['play', token]),
    pause: token => actions.push(['pause', token]),
    seek: (position, token) => actions.push(['seek', position, token])
  });
  return { actions, detach };
}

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
  h.audio.play(shortSong.id); h.fire('Play'); h.audio.seek(23); h.advance(1900);
  assert.deepEqual(h.calls.sources, [shortSong.audio.url, shortRange + 'audio.webm']);
  assert.equal(h.player.startTime, 23);
  h.fire('Play'); h.player.currentTime = 23.4; h.fire('TimeUpdate'); h.advance(2000);
  assert.equal(h.audio.getState().currentTime, 23.4);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.audio.pause(); h.audio.play();
  assert.equal(h.calls.sources.length, 2);
  h.audio.dispose();
});

test('a missing range endpoint leaves the original track playable and reports the lost seek', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  h.audio.play(shortSong.id); h.fire('Play'); h.audio.seek(23); h.advance(1900);
  h.fire('Error', { errCode: 10004 });
  assert.deepEqual(h.calls.sources, [shortSong.audio.url, shortRange + 'audio.webm', shortSong.audio.url]);
  assert.equal(h.player.startTime, 0);
  assert.match(h.calls.notices.at(-1), /无法跳转/);
  h.fire('Play'); h.player.currentTime = 5; h.fire('TimeUpdate');
  h.audio.pause(); h.audio.play(); h.advance(9000);
  assert.equal(h.calls.sources.length, 3);
  h.fire('Play'); h.audio.seek(17); h.advance(2000);
  assert.equal(h.calls.sources.at(-1), shortRange + 'audio.webm', 'another deliberate seek may retry after an outage');
  h.fire('Play'); h.player.currentTime = 17.6; h.fire('TimeUpdate'); h.advance(12000);
  assert.equal(h.calls.sources.length, 4);
  assert.equal(h.audio.getState().currentTime, 17.6);
  assert.equal(h.calls.notices.length, 1);
  h.audio.dispose();
});

test('a seek watchdog never reclaims the shared background manager after another feature starts playing', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  h.audio.play(shortSong.id); h.fire('Play'); h.audio.seek(23);
  h.player.src = songs[0].url;
  h.advance(2000);
  assert.deepEqual(h.calls.sources, [shortSong.audio.url, songs[0].url]);
  assert.equal(h.audio.getState().status, 'paused');
  assert.equal(h.audio.getState().currentTime, 23);
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});

test('stopping or switching media cancels outstanding checks and retired callbacks never restart the track', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  videoHost(h);
  h.audio.play(shortSong.id); h.fire('Play'); h.audio.seek(23); h.advance(2000);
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
  h.audio.videoEvent(first, 'timeupdate', { currentTime: 0.6 }); h.advance(2000);
  const state = h.audio.getState(), token = state.videoToken;
  assert.equal(state.videoPlaybackUrl, shortRange + 'video.mp4');
  assert.equal(state.mediaKind, 'video');
  assert.equal(state.videoStartTime, 24);
  assert.deepEqual(actions.at(-1), ['play', token]);
  h.audio.videoEvent(first, 'ended');
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 24.6 }); h.advance(9000);
  assert.equal(h.audio.getState().currentTime, 24.6);
  assert.deepEqual(h.calls.sources, []);
  h.audio.videoEvent(token, 'error');
  assert.equal(h.audio.getState().videoPlaybackUrl, '');
  assert.equal(h.audio.getState().videoStartTime, 0);
  assert.match(h.calls.notices.at(-1), /无法跳转/);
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
  assert.equal(h.audio.getState().videoPlaybackUrl, '');
  h.audio.dispose();
});

test('a seek from the native video control also keeps the target when actual MP4 playback resets', () => {
  const h = host({ songs: [shortSong] });
  videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const token = h.audio.getState().videoToken;
  h.audio.videoEvent(token, 'play'); h.audio.videoEvent(token, 'timeupdate', { currentTime: 6, duration: 48 });
  h.audio.videoEvent(token, 'seekcomplete', { position: 24000 });
  h.audio.videoEvent(token, 'timeupdate', { currentTime: 0.6 }); h.advance(1900);
  assert.equal(h.audio.getState().videoStartTime, 24);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortRange + 'video.mp4');
  h.audio.dispose();
});

test('cold MP4 range requests can wait for data and stationary frames without losing the requested position', () => {
  const h = host({ songs: [shortSong] });
  videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const direct = h.audio.getState().videoToken;
  h.audio.videoEvent(direct, 'play'); h.audio.seek(12);
  h.audio.videoEvent(direct, 'timeupdate', { currentTime: 0.4 }); h.advance(2000);
  const routed = h.audio.getState().videoToken;
  h.advance(15000);
  h.audio.videoEvent(routed, 'loadedmetadata', { duration: 48 });
  h.audio.videoEvent(routed, 'timeupdate', { currentTime: 0 });
  h.advance(10000); h.audio.videoEvent(routed, 'timeupdate', { currentTime: 0 });
  assert.equal(h.audio.getState().videoToken, routed);
  assert.equal(h.audio.getState().currentTime, 12);
  h.audio.videoEvent(routed, 'timeupdate', { currentTime: 12.4 }); h.advance(90000);
  assert.equal(h.audio.getState().currentTime, 12.4);
  assert.equal(h.audio.getState().videoPlaybackUrl, shortRange + 'video.mp4');
  assert.deepEqual(h.calls.notices, []);
  h.audio.dispose();
});

test('a cold audio range route checks genuine native progress after buffering and falls back once if it still plays from zero', () => {
  const h = host({ songs: [shortSong], resetsWebm: true });
  h.audio.play(shortSong.id); h.fire('Play'); h.audio.seek(23); h.advance(2000);
  h.fire('Canplay'); h.player.currentTime = 0; h.fire('TimeUpdate'); h.advance(12000);
  assert.equal(h.calls.sources.at(-1), shortRange + 'audio.webm');
  h.player.currentTime = 0.3; h.fire('TimeUpdate'); h.advance(1000);
  h.player.currentTime = 1.3; h.fire('TimeUpdate'); h.advance(4000);
  assert.equal(h.calls.sources.at(-1), shortSong.audio.url);
  assert.equal(h.audio.getState().currentTime, 0);
  assert.equal(h.calls.notices.length, 1);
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

test('a single retries its network-failed WebM on the same-origin route before using the paired video soundtrack', () => {
  const h = host({ songs: [shortSong, songs[0]] });
  videoHost(h);
  h.audio.play(shortSong.id);
  h.fire('Play'); h.player.currentTime = 9; h.fire('TimeUpdate');
  const originalError = [...h.events.get('Error')][0];
  h.fire('Error', { errCode: 10002 });
  assert.equal(h.calls.sources.at(-1), shortRange + 'audio.webm');
  assert.equal(h.player.startTime, 9);
  originalError({ errCode: 10002 });
  h.fire('Error', { errCode: 10002, src: shortSong.audio.url });
  assert.equal(h.calls.sources.length, 2);
  h.fire('Error', { errCode: 10004 });
  assert.equal(h.calls.sources.at(-1), shortSong.video.url);
  assert.equal(h.player.startTime, 9);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.fire('Error', { errCode: 10002 });
  assert.equal(h.calls.sources.at(-1), shortRange + 'video.mp4');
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
  h.audio.play(shortSong.id);
  h.fire('Error', { errCode: 10004 });
  assert.equal(h.calls.sources.at(-1), shortSong.video.url);
  h.fire('Error'); h.fire('Error');
  assert.deepEqual(h.calls.sources, [shortSong.audio.url, shortSong.video.url, shortRange + 'video.mp4']);
  const first = h.audio.getState();
  assert.equal(first.mediaKind, 'audio');
  assert.equal(first.foregroundAudio, true);
  assert.equal(first.foregroundUrl, shortSong.video.url);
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
  assert.equal(h.calls.sources.at(-1), shortSong.audio.url);
  assert.equal(h.audio.getState().foregroundAudio, false);
  h.audio.dispose();
});

test('a visible MP4 start error stays in video and can retry from the direct source after both URLs fail', () => {
  const h = host({ songs: [shortSong, songs[0]] });
  const { actions } = videoHost(h);
  h.audio.play(shortSong.id, { mediaKind: 'video' });
  const directToken = h.audio.getState().videoToken;
  h.audio.videoEvent(directToken, 'error');
  const state = h.audio.getState();
  assert.equal(state.videoPlaybackUrl, shortRange + 'video.mp4');
  assert.equal(state.foregroundAudio, false);
  assert.equal(state.mediaKind, 'video');
  assert.notEqual(state.videoToken, directToken);
  assert.deepEqual(actions.at(-1), ['play', state.videoToken]);
  h.audio.videoEvent(directToken, 'error');
  h.audio.videoEvent(state.videoToken, 'error');
  assert.equal(h.audio.getState().status, 'error');
  h.audio.videoEvent(state.videoToken, 'ended');
  assert.equal(h.audio.getState().status, 'error');
  h.audio.play();
  assert.equal(h.audio.getState().videoPlaybackUrl, '');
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

test('a same-origin M4A error stops after one retry and does not switch to the video soundtrack', () => {
  const id = 'PIWYVP6hBEM', url = 'https://media.bornforthis.cn/originals/' + id + '/audio.m4a';
  const song = { ...shortSong, id: 'sss-' + id, work_id: id, url, audio: { format: 'm4a', url },
    video: { format: 'mp4', url: 'https://media.bornforthis.cn/originals/' + id + '/video.mp4' } };
  const h = host({ songs: [song] });
  videoHost(h); h.audio.play(song.id);
  h.fire('Error', { errCode: 10002 }); h.fire('Error', { errCode: 10002 }); h.fire('Error', { errCode: 10002 });
  assert.deepEqual(h.calls.sources, [url, 'https://pocket.bornforthis.cn/api/nursery/media/' + id + '/audio.m4a']);
  assert.equal(h.audio.getState().status, 'error');
  h.audio.dispose();
});

test('synchronous source failures exhaust background alternatives without recursively replaying from zero', () => {
  const h = host({ songs: [shortSong], sourceThrows: true });
  assert.equal(h.audio.play(shortSong.id), false);
  assert.deepEqual(h.calls.sources, [shortSong.audio.url, shortRange + 'audio.webm', shortSong.video.url, shortRange + 'video.mp4']);
  assert.equal(h.audio.getState().status, 'error');
  assert.equal(h.timers.size, 0);
  h.audio.dispose();
});
