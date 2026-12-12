'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webOrigin } = require('../miniprogram/config');
const { SONGS } = require('../miniprogram/data/nursery-songs');
const { createNurseryAudio, STORAGE_KEY } = require('../miniprogram/lib/nursery-audio');

const pagePath = path.resolve(__dirname, '../miniprogram/nursery/pages/music-box');
const event = values => ({ currentTarget: { dataset: values } });
const input = value => ({ detail: { value } });
const plain = value => JSON.parse(JSON.stringify(value));
const soundtrack = song => webOrigin + '/nursery-soundtracks/v1/' + song.work_id + '.m4a';

function host(options = {}) {
  let definition, source = '', now = 0, nextTimer = 0, audioCreations = 0;
  const bindings = new Map(), tasks = new Map(), sources = [], calls = [], sheets = [], toasts = [], scrolls = [];
  const pendingPauses = [];
  const storage = new Map(options.saved ? [[STORAGE_KEY, options.saved]] : []);
  const manager = {
    currentTime: 0, duration: 0, paused: true,
    play() { calls.push('play'); this.paused = false; emit('Play'); },
    pause() {
      calls.push('pause');
      this.paused = true;
      if (options.deferPause) pendingPauses.push(bindings.get('Pause'));
      else emit('Pause');
    },
    stop() { calls.push('stop'); emit('Stop'); },
    seek(position) { calls.push(['seek', position]); this.currentTime = position; emit('Seeked'); }
  };
  Object.defineProperty(manager, 'src', {
    get() { return source; },
    set(value) {
      // The manager may also report a pause while replacing its own decoder.
      // In that case the notification can reach the listener for the new src.
      if (options.deferPause && source && source !== value) pendingPauses.push(() => emit('Pause'));
      source = value; sources.push(value); manager.currentTime = manager.startTime || 0;
      if (options.sourceAutoplays === true) { manager.paused = false; emit('Play'); }
      if (options.sourceAutoplays === false) manager.paused = true;
    }
  });
  for (const name of ['Play', 'Pause', 'Stop', 'Waiting', 'Canplay', 'TimeUpdate', 'Seeked', 'Ended', 'Error', 'Next', 'Prev']) {
    manager['on' + name] = callback => bindings.set(name, callback);
    manager['off' + name] = callback => { if (bindings.get(name) === callback) bindings.delete(name); };
  }
  function emit(name, value) {
    if (name === 'Stop') source = '';
    if (bindings.has(name)) bindings.get(name)(value);
  }
  const nextTicks = [];
  const api = {
    getBackgroundAudioManager() { audioCreations++; return manager; },
    getStorageSync(key) { if (options.failStorageReads) throw new Error('storage unavailable'); return storage.get(key); },
    setStorageSync(key, value) { if (options.failStorageWrites) throw new Error('storage full'); storage.set(key, value); },
    createVideoContext(id) { return { play() { calls.push(['video-play', id]); }, pause() { calls.push(['video-pause', id]); }, seek(t) { calls.push(['video-seek', id, t]); } }; },
    nextTick(callback) { if (options.deferRender) nextTicks.push(callback); else callback(); },
    showShareMenu() {}, showActionSheet: value => sheets.push(value),
    showToast: value => toasts.push(value), pageScrollTo: value => scrolls.push(value)
  };
  const audio = createNurseryAudio({
    wx: api, now: () => now,
    setTimeout(callback, delay) { const id = ++nextTimer; tasks.set(id, { callback, at: now + delay }); return id; },
    clearTimeout: id => tasks.delete(id), random: () => 0
  });
  vm.runInNewContext(fs.readFileSync(path.join(pagePath, 'index.js'), 'utf8'), {
    Page: value => { definition = value; }, wx: api,
    require(id) {
      if (id === '../../../data/nursery-songs') return { SONGS };
      if (id === '../../../lib/nursery-link') return require('../miniprogram/lib/nursery-link');
      if (id === '../../../lib/nursery-audio') return { getNurseryAudio: () => audio };
      if (id === '../../lyrics' && options.lyricLoader) return { ...require(path.resolve(pagePath, id)), loadLyrics: options.lyricLoader };
      return require(path.resolve(pagePath, id));
    }
  });
  const updates = [], renderCallbacks = [];
  const page = { ...definition, data: structuredClone(definition.data),
    setData(value, rendered) {
      updates.push(value);
      for (const [key, field] of Object.entries(value)) {
        const rowField = /^songs\[(\d+)\]\.(\w+)$/.exec(key);
        if (rowField) this.data.songs[rowField[1]][rowField[2]] = field;
        else this.data[key] = field;
      }
      if (!rendered) return;
      if (options.deferRender) renderCallbacks.push(rendered);
      else rendered();
    }
  };
  page.onLoad(options.query || {}); page.onShow();
  return { page, audio, manager, sources, calls, sheets, toasts, scrolls, updates, tasks, emit,
    flushLogicTick() { for (const callback of nextTicks.splice(0)) callback(); },
    render() { for (const callback of renderCallbacks.splice(0)) callback(); },
    get audioCreations() { return audioCreations; },
    deliverPauses() { for (const callback of pendingPauses.splice(0)) callback(); },
    play(id) {
      page.playSong(event({ id }));
      emit('Play');
      // A native decoder starts delivering clock samples before later progress or seeks.
      if (page.data.currentSong.work_id && page.data.mediaKind === 'audio') {
        for (const seconds of [0.2, 0.5]) {
          manager.currentTime = seconds;
          emit('TimeUpdate');
        }
      }
    },
    advance(milliseconds) {
      const deadline = now + milliseconds;
      for (;;) {
        const next = [...tasks.entries()].filter(([, task]) => task.at <= deadline).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        tasks.delete(next[0]); now = next[1].at; next[1].callback();
      }
      now = deadline;
    },
    cleanup() { page.onUnload(); audio.dispose(); }
  };
}

test('opening a shared song or bedtime scene selects content without starting native audio', () => {
  const song = SONGS.find(item => item.scene === 'sleep');
  const h = host({ query: { song: song.id, scene: 'sleep' } }), p = h.page;
  assert.equal(p.data.currentSong.id, song.id);
  assert.equal(p.data.scene, 'sleep');
  assert.ok(p.data.songs.length > 0);
  assert.ok(p.data.songs.every(item => SONGS.find(song => song.id === item.id).scene === 'sleep'));
  assert.equal(h.audioCreations, 0);
  assert.equal(h.sources.length, 0);
  assert.equal(p.data.isPlaying, false);
  assert.equal(p.data.isLoading, false);
  const share = p.onShareAppMessage(), timeline = p.onShareTimeline();
  assert.equal(share.path, '/nursery/pages/music-box/index?song=' + encodeURIComponent(song.id));
  assert.equal(timeline.query, 'song=' + encodeURIComponent(song.id));
  assert.ok(share.title.includes(song.title));
  assert.equal(share.imageUrl, song.cover);
  h.cleanup();
});

test('fresh entry aligns the visible song with native selection before previous, next or scene playback', () => {
  for (const [handler, expected] of [['previousSong', SONGS[SONGS.length - 1]], ['nextSong', SONGS[1]]]) {
    const h = host();
    assert.equal(h.page.data.currentSong.id, SONGS[0].id);
    assert.equal(h.audio.getState().currentSong.id, SONGS[0].id);
    assert.equal(h.audioCreations, 0);
    h.page[handler]();
    assert.equal(h.audio.getState().currentSong.id, expected.id);
    assert.deepEqual(h.sources, [expected.url]);
    h.cleanup();
  }
  for (const scene of ['sleep', 'active']) {
    const h = host({ query: { scene } });
    const songs = SONGS.filter(song => song.scene === scene);
    assert.equal(h.page.data.currentSong.id, songs[0].id);
    assert.equal(h.audio.getState().currentSong.id, songs[0].id);
    assert.deepEqual(h.audio.getState().queue, songs.map(song => song.id));
    assert.equal(h.audioCreations, 0);
    h.page.togglePlayback();
    assert.deepEqual(h.sources, [songs[0].url]);
    h.cleanup();
  }
});

test('restoring recent listening position and ignoring invalid entry parameters never autoplays', () => {
  const song = SONGS[1];
  const h = host({ query: { song: 'unknown', scene: 'unknown' },
    saved: { version: 1, favorites: [song.id], mode: 'shuffle', recent: { id: song.id, time: 47 } } });
  assert.equal(h.page.data.scene, 'all');
  assert.equal(h.page.data.currentSong.id, song.id);
  assert.equal(h.page.data.currentTimeText, '00:47');
  assert.equal(h.page.data.mode, 'shuffle');
  assert.equal(h.page.data.favorite, true);
  assert.equal(h.audioCreations, 0);
  h.page.togglePlayback();
  assert.equal(h.manager.startTime, 47);
  assert.deepEqual(h.sources, [song.url]);
  h.cleanup();
});

test('search intersects the selected scene and clear restores only that scene', () => {
  const h = host(), p = h.page;
  p.switchScene(event({ scene: 'sleep' }));
  const bedtime = plain(p.data.songs).map(song => song.id);
  p.searchSongs(input('  小  '));
  const expected = SONGS.filter(song => song.scene === 'sleep' && song.title.includes('小')).map(song => song.id);
  assert.deepEqual(plain(p.data.songs).map(song => song.id), expected);
  p.searchSongs(input('没有这首儿歌'));
  assert.equal(p.data.songs.length, 0);
  assert.match(p.data.emptyTitle, /还没找到/);
  p.clearSearch();
  assert.deepEqual(plain(p.data.songs).map(song => song.id), bedtime);
  p.switchScene(event({ scene: 'invalid' }));
  assert.equal(p.data.scene, 'sleep');
  assert.equal(h.audioCreations, 0);
  h.cleanup();
});

test('current-song and row favorite controls update the favorites view without playback', () => {
  const h = host(), p = h.page, first = p.data.currentSong.id, other = SONGS[1].id;
  p.switchScene(event({ scene: 'favorites' }));
  assert.equal(p.data.songs.length, 0);
  assert.match(p.data.emptyTitle, /喜欢/);
  p.toggleFavorite(event({}));
  p.toggleFavorite(event({ id: other }));
  assert.equal(p.data.favorite, true);
  assert.deepEqual(plain(p.data.songs).map(song => song.id), [first, other]);
  assert.ok(p.data.songs.every(song => song.favorite));
  p.toggleFavorite(event({ id: first }));
  assert.deepEqual(plain(p.data.songs).map(song => song.id), [other]);
  assert.equal(p.data.favorite, false);
  assert.equal(h.audioCreations, 0);
  h.cleanup();
});

test('unavailable local storage leaves favorites usable and exposes truthful persistence feedback', () => {
  const h = host({ failStorageReads: true, failStorageWrites: true }), p = h.page;
  assert.match(p.data.storageNotice, /无法读取|暂未保存/);
  p.toggleFavorite(event({ id: SONGS[0].id }));
  assert.equal(p.data.favorite, true);
  assert.match(p.data.storageNotice, /暂未保存/);
  const wxml = fs.readFileSync(path.join(pagePath, 'index.wxml'), 'utf8');
  assert.match(wxml, /\{\{storageNotice\}\}/);
  h.cleanup();
});

test('choosing from filtered results creates a playback queue that wraps inside those results', () => {
  const h = host(), p = h.page;
  p.switchScene(event({ scene: 'sleep' }));
  const visible = p.data.songs.map(song => song.id);
  assert.ok(visible.length > 1);
  h.play(visible[visible.length - 1]);
  assert.deepEqual(h.audio.getState().queue, plain(visible));
  h.emit('Ended');
  assert.equal(p.data.currentSong.id, visible[0]);
  p.previousSong();
  assert.equal(p.data.currentSong.id, visible[visible.length - 1]);
  p.searchSongs(input('没有这首歌'));
  assert.equal(p.data.songs.length, 0);
  p.nextSong();
  assert.equal(p.data.currentSong.id, visible[0], 'editing search must not silently replace the active queue');
  h.cleanup();
});

test('tapping a playing or loading row pauses it; resume keeps the native source', () => {
  const h = host(), p = h.page, id = SONGS[0].id;
  p.playSong(event({ id }));
  assert.equal(p.data.isLoading, true);
  p.playSong(event({ id }));
  assert.equal(p.data.status, 'paused');
  assert.equal(h.calls.at(-1), 'pause');
  p.playSong(event({ id }));
  assert.equal(p.data.isPlaying, true);
  assert.equal(h.sources.length, 1);
  p.playSong(event({ id }));
  assert.equal(p.data.isPlaying, false);
  p.playSong(event({ id: 'unknown' }));
  assert.equal(h.sources.length, 1);
  h.cleanup();
});

test('one tap on an SSS row, next or previous starts the target despite a delayed native pause', () => {
  const h = host({ deferPause: true, sourceAutoplays: true });
  const p = h.page;
  p.switchAlbum(event({ album: 'sss-audio' }));
  const [first, second, third] = p.data.songs;
  p.playSong(event({ id: first.id }));
  for (const [target, tap] of [
    [second, () => p.playSong(event({ id: second.id }))],
    [third, () => p.nextSong()],
    [second, () => p.previousSong()]
  ]) {
    tap();
    h.deliverPauses();
    h.manager.currentTime = 0.5;
    h.emit('TimeUpdate');
    assert.equal(p.data.currentSong.id, target.id);
    assert.equal(p.data.isPlaying, true);
    assert.equal(p.data.currentTime, 0.5);
    assert.equal(h.sources.at(-1), soundtrack(p.data.currentSong));
  }
  h.cleanup();
});

test('a rapid SSS selection starts the final song on canplay and respects a subsequent pause during loading', () => {
  const h = host({ deferPause: true, sourceAutoplays: false });
  const p = h.page;
  p.switchAlbum(event({ album: 'sss-audio' }));
  const [first, second, third] = p.data.songs;
  p.playSong(event({ id: first.id }));
  p.playSong(event({ id: second.id }));
  p.playSong(event({ id: third.id }));
  h.deliverPauses();
  h.emit('Canplay');
  assert.equal(p.data.currentSong.id, third.id);
  assert.equal(h.sources.at(-1), soundtrack(p.data.currentSong));
  assert.equal(h.manager.paused, false);
  h.manager.currentTime = 1;
  h.emit('TimeUpdate');
  assert.equal(p.data.isPlaying, true);

  p.previousSong();
  assert.equal(p.data.currentSong.id, second.id);
  p.togglePlayback();
  h.deliverPauses();
  h.emit('Canplay');
  h.advance(10000);
  assert.equal(h.manager.paused, true);
  assert.equal(p.data.status, 'paused');
  assert.equal(h.sources.at(-1), soundtrack(p.data.currentSong));
  h.cleanup();
});

test('one tap starts an SSS audio queue and a native pause or stop before ended still starts the next song', () => {
  for (const terminal of ['Pause', 'Stop']) {
    const h = host({ sourceAutoplays: false }), p = h.page;
    p.switchAlbum(event({ album: 'sss-audio' }));
    const [first, second] = p.data.songs;
    p.playSong(event({ id: first.id }));
    assert.equal(h.sources[0], soundtrack(p.data.currentSong));
    h.emit('Canplay');
    h.manager.duration = 10;
    for (const time of [0.2, 0.5, 9.85]) {
      h.manager.currentTime = time;
      h.emit('TimeUpdate');
    }
    assert.equal(p.data.isPlaying, true);
    h.manager.currentTime = 10;
    h.manager.paused = true;
    h.emit(terminal);
    h.emit('Ended');
    h.emit('Canplay');
    for (const time of [0.2, 0.5]) {
      h.manager.currentTime = time;
      h.emit('TimeUpdate');
    }
    assert.equal(p.data.currentSong.id, second.id);
    assert.equal(p.data.isPlaying, true);
    assert.equal(h.sources.length, 2);
    assert.equal(h.sources[1], soundtrack(p.data.currentSong));
    h.cleanup();
  }
});

test('a single SSS video row tap advances to the next rendered video when native pause precedes ended', () => {
  const h = host({ query: { album: 'sss-video' } }), p = h.page;
  const [first, second] = p.data.songs;
  p.playSong(event({ id: first.id }));
  const firstNode = p.data.videoNodes[0];
  const send = (token, type, detail = {}) => p.onVideoEvent({ type, detail, currentTarget: { dataset: { token } } });
  send(firstNode.token, 'play');
  send(firstNode.token, 'timeupdate', { currentTime: 0.5, duration: 10 });
  send(firstNode.token, 'timeupdate', { currentTime: 9.9, duration: 10 });
  send(firstNode.token, 'pause');
  send(firstNode.token, 'ended');
  const nextNode = p.data.videoNodes[0];
  assert.equal(p.data.currentSong.id, second.id);
  assert.notEqual(nextNode.token, firstNode.token);
  send(firstNode.token, 'ended');
  send(nextNode.token, 'play');
  send(nextNode.token, 'timeupdate', { currentTime: 0.5, duration: 15 });
  assert.equal(p.data.isPlaying, true);
  assert.equal(p.data.currentSong.id, second.id);
  h.cleanup();
});

test('pausing the last second of an SSS track from the page keeps the selected song even if native ended arrives', () => {
  const h = host({ sourceAutoplays: true }), p = h.page;
  p.switchAlbum(event({ album: 'sss-audio' }));
  const first = p.data.songs[0];
  p.playSong(event({ id: first.id }));
  h.manager.duration = 10;
  for (const time of [0.2, 0.5, 9.9]) {
    h.manager.currentTime = time;
    h.emit('TimeUpdate');
  }
  p.togglePlayback();
  h.emit('Ended');
  assert.equal(p.data.currentSong.id, first.id);
  assert.equal(p.data.status, 'paused');
  assert.equal(h.sources.length, 1);
  h.cleanup();
});

test('an SSS audio stream that stops delivering data mid-song resumes at its last position without another tap', () => {
  const h = host({ sourceAutoplays: true }), p = h.page;
  p.switchAlbum(event({ album: 'sss-audio' }));
  const selected = p.data.songs[0];
  h.play(selected.id);
  h.manager.currentTime = 12;
  h.emit('TimeUpdate');
  h.emit('Waiting');
  h.advance(4000);
  h.emit('Waiting');
  h.advance(2000);
  assert.equal(h.sources.length, 2, 'repeated buffering events share the first recovery deadline');
  assert.notEqual(h.sources[1], h.sources[0]);
  assert.equal(h.manager.startTime, 12);
  h.emit('Canplay');
  for (const time of [12.2, 12.5]) {
    h.manager.currentTime = time;
    h.emit('TimeUpdate');
  }
  assert.equal(p.data.currentSong.id, selected.id);
  assert.equal(p.data.currentTime, 12.5);
  assert.equal(p.data.isPlaying, true);
  h.cleanup();
});

test('progress updates cannot pull the slider away from an active drag and release seeks once', () => {
  const h = host(), p = h.page;
  h.play(SONGS[0].id);
  h.manager.duration = 172; h.manager.currentTime = 12; h.emit('TimeUpdate');
  p.previewSeek(input(65));
  h.manager.currentTime = 13; h.emit('TimeUpdate');
  assert.equal(p.data.currentTime, 65);
  assert.equal(p.data.currentTimeText, '01:05');
  assert.equal(h.calls.filter(call => Array.isArray(call) && call[0] === 'seek').length, 0);
  p.seekSong(input(70));
  assert.deepEqual(h.calls.at(-1), ['seek', 70]);
  assert.equal(p.data.currentTimeText, '01:10');
  h.manager.currentTime = 71; h.emit('TimeUpdate');
  assert.equal(p.data.currentTime, 71);
  h.cleanup();
});

test('changing songs during a slider drag drops the old preview instead of showing the old position', () => {
  const h = host(), p = h.page;
  h.play(SONGS[0].id); p.previewSeek(input(120));
  p.nextSong();
  assert.equal(p.data.currentSong.id, SONGS[1].id);
  assert.equal(p.data.currentTime, 0);
  assert.equal(p.data.currentTimeText, '00:00');
  p.previewSeek(input(121));
  assert.equal(p.data.currentTime, 0, 'the interrupted gesture may still deliver a changing event');
  p.seekSong(input(120));
  assert.equal(h.audio.getState().currentTime, 0, 'a late release from the old song must not seek the new song');
  assert.equal(h.calls.filter(call => Array.isArray(call) && call[0] === 'seek').length, 0);
  p.beginSeek(); p.previewSeek(input(15)); p.seekSong(input(15));
  assert.equal(h.audio.getState().currentTime, 15);
  h.cleanup();
});

test('frequent native progress and timer ticks keep the playlist stable while real row changes refresh it', () => {
  const h = host(), p = h.page;
  h.play(SONGS[0].id);
  const songs = p.data.songs;
  h.audio.setSleepTimer(15);
  for (let seconds = 1; seconds <= 5; seconds++) {
    h.manager.currentTime = seconds; h.emit('TimeUpdate'); h.advance(1000);
  }
  assert.equal(p.data.currentTime, 5);
  assert.equal(p.data.sleepText, '14:55 后停止');
  assert.equal(p.data.songs, songs, 'unchanged rows must not be transferred on every native time update');
  p.toggleFavorite(event({ id: SONGS[0].id }));
  assert.notEqual(p.data.songs, songs);
  assert.equal(p.data.songs[0].favorite, true);
  p.togglePlayback();
  assert.equal(p.data.songs[0].playing, false);
  h.cleanup();
});

test('timer choices map to off, 15, 30 and 60 minutes and canceled or stale sheets do nothing', () => {
  const h = host(), p = h.page;
  for (const [index, minutes] of [0, 15, 30, 60].entries()) {
    p.chooseSleepTimer();
    const sheet = h.sheets.at(-1);
    assert.equal(sheet.itemList.length, 4);
    sheet.success({ tapIndex: index });
    assert.equal(h.audio.getState().sleepMinutes, minutes);
  }
  p.chooseSleepTimer(); h.sheets.at(-1).success({ tapIndex: -1 });
  assert.equal(h.audio.getState().sleepMinutes, 60);
  const pending = h.sheets.at(-1);
  p.onUnload(); pending.success({ tapIndex: 0 });
  assert.equal(h.audio.getState().sleepMinutes, 60);
  h.audio.dispose();
});

test('leaving the page unsubscribes rendering while background audio and its sleep timer survive', () => {
  const h = host(), p = h.page;
  h.play(SONGS[0].id); h.audio.setSleepTimer(15);
  const calls = h.calls.length;
  p.onUnload();
  const updates = h.updates.length;
  h.manager.currentTime = 10; h.emit('TimeUpdate'); h.advance(1000);
  assert.equal(h.updates.length, updates);
  assert.equal(h.calls.length, calls);
  assert.equal(h.audio.getState().status, 'playing');
  assert.equal(h.audio.getState().sleepRemaining, 899);
  h.audio.dispose();
});

test('native audio failures display a retry that reloads the selected song and clears after playing', () => {
  const h = host(), p = h.page;
  h.play(SONGS[1].id);
  h.emit('Error', { errCode: 10002 });
  assert.equal(p.data.status, 'error');
  assert.equal(p.data.isPlaying, false);
  assert.match(p.data.error, /重试/);
  p.retryPlayback();
  assert.deepEqual(h.sources, [SONGS[1].url, SONGS[1].url]);
  h.emit('Play');
  assert.equal(p.data.error, '');
  assert.equal(p.data.status, 'playing');
  h.cleanup();
});

test('playback mode, compact controls and scroll back use the same persistent player', () => {
  const h = host(), p = h.page;
  h.play(SONGS[0].id); p.changeMode();
  assert.equal(p.data.mode, 'shuffle');
  assert.equal(p.data.modeText, '随机播放');
  assert.equal(h.toasts.at(-1).title, '随机播放');
  p.onPageScroll({ scrollTop: 451 }); assert.equal(p.data.compact, true);
  const updates = h.updates.length;
  p.onPageScroll({ scrollTop: 600 }); assert.equal(h.updates.length, updates);
  p.togglePlayback(); assert.equal(p.data.status, 'paused');
  p.scrollToPlayer(); assert.deepEqual(h.scrolls.map(plain), [{ scrollTop: 0, duration: 220 }]);
  p.onPageScroll({ scrollTop: 0 }); assert.equal(p.data.compact, false);
  h.cleanup();
});

test('native template binds real handlers and labels its symbol-only playback controls', () => {
  const h = host();
  const wxml = fs.readFileSync(path.join(pagePath, 'index.wxml'), 'utf8');
  for (const match of wxml.matchAll(/(?:bind|catch)(?:tap|input|confirm|change|changing|error|touchmove)="([^"]+)"/g)) {
    assert.equal(typeof h.page[match[1]], 'function', match[1]);
  }
  for (const className of ['main-play-button', 'favorite-button', 'compact-toggle', 'compact-next', 'clear-search']) {
    const button = [...wxml.matchAll(/<button\b[^>]*>/g)].find(match => match[0].includes('class="' + className));
    assert.ok(button, className);
    assert.match(button[0], /aria-label="[^"]+"/, className);
  }
  assert.doesNotMatch(wxml, /<web-view\b/);
  h.cleanup();
});

test('a failed bundled image falls back without changing playback or losing list artwork mappings', () => {
  const h = host(), song = SONGS[0];
  h.play(song.id);
  assert.equal(h.page.data.songs[0].cover, song.cover);
  h.page.onCoverError(event({ id: song.id }));
  assert.equal(h.page.data.coverFailures[song.id], true);
  assert.equal(h.page.data.isPlaying, true);
  assert.equal(h.sources.length, 1);
  h.page.onCoverError(event({ id: 'https://attacker.test/file' }));
  assert.deepEqual(Object.keys(h.page.data.coverFailures), [song.id]);
  h.cleanup();
});

test('SSS albums page and search the complete catalog; switching a paired work uses its retained position', () => {
  const h = host(), p = h.page;
  assert.deepEqual(plain(p.data.albums).map(a => [a.id, a.count]), [['original', 47], ['sss-audio', 431], ['sss-video', 431]]);
  p.switchAlbum(event({ album: 'sss-audio' }));
  assert.equal(p.data.songs.length, 50);
  p.pageList(event({ delta: 1 }));
  assert.equal(p.data.pageNumber, 2);
  p.searchSongs(input('10 Apples On My Head'));
  assert.equal(p.data.pageNumber, 1);
  const id = 'sss-0lS9btv3GVk';
  h.play(id);
  h.manager.currentTime = 17; h.emit('TimeUpdate');
  p.switchMedium();
  assert.equal(p.data.mediaKind, 'video');
  const video = p.data.videoNodes[0];
  assert.equal(video.start, 17);
  assert.equal(video.url, 'https://pocket.bornforthis.cn/api/nursery/compatible/0lS9btv3GVk/video.mp4');
  assert.deepEqual(h.calls.at(-1), ['video-play', 'song-video-' + video.token]);
  const fireVideo = (type, detail) => p.onVideoEvent({ type, detail, currentTarget: { dataset: { token: video.token } } });
  fireVideo('play', {});
  fireVideo('timeupdate', { currentTime: 17.25, duration: 326 });
  h.advance(4800);
  fireVideo('timeupdate', { currentTime: 22, duration: 326 });
  assert.match(p.onShareAppMessage().path, /song=sss-0lS9btv3GVk&album=sss-video$/);
  p.switchMedium();
  assert.equal(h.manager.startTime, 22);
  assert.equal(p.data.videoNodes.length, 0);
  fireVideo('ended', {});
  assert.equal(p.data.currentSong.id, id);
  h.cleanup();
});

test('a shared video opens in its own album and waits for the listener', () => {
  const h = host({ query: { album: 'sss-video', song: 'sss-BcxMAA32nbM' } });
  assert.equal(h.page.data.currentSong.work_id, 'BcxMAA32nbM');
  assert.equal(h.page.data.album, 'sss-video');
  assert.equal(h.page.data.mediaKind, 'video');
  assert.equal(h.page.data.videoNodes.length, 0);
  assert.equal(h.sources.length, 0);
  h.page.togglePlayback();
  assert.equal(h.page.data.videoNodes[0].url, 'https://pocket.bornforthis.cn/api/nursery/compatible/BcxMAA32nbM/video.mp4');
  h.cleanup();
});

test('a single video selection plays the latest rendered node and honors pause or hide before rendering', () => {
  const h = host({ query: { album: 'sss-video' }, deferRender: true }), p = h.page;
  const videosPlayed = () => h.calls.filter(call => call[0] === 'video-play');
  p.playSong(event({ id: p.data.songs[0].id }));
  p.playSong(event({ id: p.data.songs[1].id }));
  const current = p.data.videoNodes[0];
  h.flushLogicTick();
  assert.deepEqual(videosPlayed(), [], 'await the native component render before issuing play');
  h.render();
  assert.deepEqual(videosPlayed(), [['video-play', 'song-video-' + current.token]]);
  p.playSong(event({ id: p.data.songs[2].id }));
  p.togglePlayback();
  h.render();
  assert.equal(videosPlayed().length, 1);
  p.togglePlayback();
  p.playSong(event({ id: p.data.songs[3].id }));
  const beforeHide = videosPlayed().length;
  p.onHide();
  h.render();
  assert.equal(videosPlayed().length, beforeHide);
  p.onShow(); p.togglePlayback(); h.render();
  assert.deepEqual(videosPlayed().at(-1), ['video-play', 'song-video-' + p.data.videoNodes[0].token]);
  h.cleanup();
});

test('a seek before the native video mounts runs on the selected element when it is ready', () => {
  const h = host({ query: { album: 'sss-video' }, deferRender: true }), p = h.page;
  p.playSong(event({ id: p.data.songs[0].id }));
  p.seekSong(input(4));
  p.seekSong(input(9));
  const seeks = () => h.calls.filter(call => call[0] === 'video-seek');
  const current = p.data.videoNodes[0];
  assert.deepEqual(seeks(), []);
  h.render();
  assert.deepEqual(seeks(), [['video-seek', 'song-video-' + current.token, 9]]);
  h.cleanup();
});

test('hiding and reopening an unplayed shared video preserves the selection without loading it', () => {
  const h = host({ query: { album: 'sss-video', song: 'sss-BcxMAA32nbM' } }), p = h.page;
  p.onHide(); p.onShow();
  assert.equal(p.data.status, 'idle');
  assert.equal(p.data.videoNodes.length, 0);
  p.onUnload();
  assert.equal(h.audio.getState().status, 'idle');
  h.audio.dispose();
});

test('an audio drag released after switching to the same work’s video preserves its playback time', () => {
  const id = 'sss-0lS9btv3GVk', h = host({ query: { song: id } }), p = h.page;
  h.play(id); h.manager.currentTime = 12; h.emit('TimeUpdate');
  p.previewSeek(input(75)); p.switchMedium(); p.seekSong(input(75));
  assert.equal(p.data.mediaKind, 'video');
  assert.equal(h.audio.getState().currentTime, 12);
  h.cleanup();
});

test('a drag interrupted by leaving the page gives the slider back to the playing clock', () => {
  const h = host(), p = h.page;
  h.play(SONGS[0].id);
  p.previewSeek(input(75));
  p.onHide(); h.manager.currentTime = 13; h.emit('TimeUpdate'); p.onShow();
  assert.equal(p.data.currentTime, 13);
  p.seekSong(input(75));
  assert.equal(p.data.currentTime, 13);
  h.cleanup();
});

test('a loading row shows the pause action throughout buffering', () => {
  const h = host(), p = h.page, id = p.data.songs[0].id;
  p.playSong(event({ id }));
  assert.equal(p.data.isLoading, true);
  assert.equal(p.data.songs[0].canPause, true);
  p.playSong(event({ id }));
  assert.equal(p.data.status, 'paused');
  assert.equal(p.data.songs[0].canPause, false);
  const template = fs.readFileSync(path.join(pagePath, 'index.wxml'), 'utf8');
  assert.match(template, /aria-label="{{item.canPause \? '暂停' : '播放'}}{{item.title}}"/);
  assert.match(template, /<view wx:if="{{item.canPause}}" class="small-pause"/);
  h.cleanup();
});

test('an unavailable shared compilation shows an explanation and selects the first single without autoplay', async () => {
  const h = host({ query: { album: 'sss-video', song: 'sss-cFwWLLbHC1g' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.toasts.at(-1).title, '这首歌已不在精选曲库中');
  assert.equal(h.page.data.currentSong.songType, 'single');
  assert.equal(h.page.data.mediaKind, 'video');
  assert.equal(h.sources.length, 0);
  h.cleanup();
});

test('long bilingual lyrics follow the media clock, preserve language and ignore a superseded lyric load', async () => {
  let finishOld;
  const cues = Array.from({ length: 500 }, (_, i) => ({ start: i * 2, end: i * 2 + 1.9, en: 'E' + i, zh: '中' + i }));
  const h = host({ lyricLoader: song => song.work_id ? Promise.resolve({ lines: cues }) : new Promise(resolve => { finishOld = resolve; }) });
  const p = h.page;
  p.switchAlbum(event({ album: 'sss-audio' })); h.play('sss-0lS9btv3GVk');
  await Promise.resolve();
  assert.equal(p.data.bilingual, true);
  assert.equal(p.data.lyricRows.length, 0);
  assert.equal(p.data.displayLyric.en, 'E0');
  p.openLyrics();
  h.manager.duration = 1000; h.manager.currentTime = 900; h.emit('TimeUpdate');
  assert.equal(p.data.lyricIndex, 450);
  assert.ok(p.data.lyricRows.length <= 100);
  assert.ok(p.data.lyricRows.some(row => row.index === 450));
  p.changeLanguage(event({ language: 'zh' }));
  assert.equal(p.data.language, 'zh');
  h.manager.currentTime = 0; h.emit('TimeUpdate');
  assert.equal(p.data.lyricIndex, 0);
  finishOld({ lines: [] });
  await Promise.resolve();
  assert.equal(p.data.bilingual, true);
  assert.equal(p.data.lyricRows[0].en, 'E0');
  p.pageLyrics(event({ direction: 1 }));
  assert.equal(p.data.lyricRows[0].index, 100);
  h.manager.currentTime = 2; h.emit('TimeUpdate');
  assert.equal(p.data.lyricRows[0].index, 100);
  p.followLyrics();
  assert.equal(p.data.lyricRows[0].index, 0);
  p.closeLyrics();
  assert.equal(p.data.displayLyric.zh, '中1');
  assert.equal(p.data.lyricRows.length, 0);
  h.manager.duration = 1030; h.manager.currentTime = 1020; h.emit('TimeUpdate');
  assert.equal(p.data.displayLyric, null);
  assert.equal(p.data.lyricMessage, '此处暂无同步歌词');
  h.manager.currentTime = 998; h.emit('TimeUpdate');
  assert.equal(p.data.displayLyric.en, 'E499');
  h.cleanup();
});

test('the player precedes the albums; full lyrics and language controls live in the expanded panel', () => {
  const template = fs.readFileSync(path.join(pagePath, 'index.wxml'), 'utf8');
  const player = template.indexOf('id="music-player"');
  const lyrics = template.indexOf('class="lyric-preview ');
  const controls = template.indexOf('class="playback-controls"');
  const albums = template.indexOf('class="album-tabs"');
  const overlay = template.indexOf('<page-container show="{{lyricsOpen || !!picker}}"');
  assert.ok(player >= 0 && player < lyrics && lyrics < controls && controls < albums && albums < overlay);
  assert.match(template.slice(lyrics, controls), /bindtap="openLyrics"/);
  assert.doesNotMatch(template.slice(0, overlay), /lyricRows|class="language-tabs"/);
  assert.match(template.slice(overlay), /class="lyrics-scroll"/);
  assert.match(template.slice(overlay), /bindtap="closeLyrics"/);
});

test('manual catalog refresh belongs to the album header and background refresh stays quiet', async () => {
  const template = fs.readFileSync(path.join(pagePath, 'index.wxml'), 'utf8');
  const header = template.slice(template.indexOf('class="nursery-heading"'), template.indexOf('class="album-tabs"'));
  assert.match(header, /bindtap="refreshLibrary"/);
  assert.equal((template.match(/bindtap="refreshLibrary"/g) || []).length, 1);
  const h = host();
  await Promise.resolve();
  assert.equal(h.toasts.length, 0);
  await h.page.refreshLibrary({ type: 'tap' });
  assert.equal(h.toasts.at(-1).title, '暂用本地曲库');
  assert.equal(h.page.data.albums.length, 3);
  assert.equal(h.page.data.refreshing, false);
  h.cleanup();
});

test('player search deduplicates paired works across albums and selects a format without changing the queue while browsing', () => {
  const h = host(), p = h.page;
  const originalQueue = h.audio.getState().queue.slice();
  const template = fs.readFileSync(path.join(pagePath, 'index.wxml'), 'utf8');
  for (const mode of ['search', 'favorites']) {
    assert.match(template.slice(0, template.indexOf('class="media-display"')), new RegExp('data-picker="' + mode + '" bindtap="openPicker"'));
  }
  p.openPicker(event({ picker: 'search' }));
  assert.equal(p.data.pickerCount, 47 + 431);
  assert.equal(p.data.pickerPage, 1);
  assert.equal(p.data.pickerRows.length, 25);
  p.turnPickerPage(event({ delta: 1 }));
  assert.equal(p.data.pickerPage, 2);
  p.searchLibrary(input('Five Little'));
  assert.ok(p.data.pickerCount > 2);
  assert.ok(p.data.pickerRows.slice(0, 2).every(item => item.title.startsWith('Five Little')));
  p.searchLibrary(input('  aPpLes 10  '));
  assert.equal(p.data.pickerPage, 1);
  const match = p.data.pickerRows.find(item => item.id === 'sss-0lS9btv3GVk');
  assert.ok(match.audio && match.video);
  assert.equal(match.favorite, false);
  const matches = plain(p._pickerIds);
  assert.equal(matches.filter(id => id === match.id).length, 1);
  p.toggleFavorite(event({ id: match.id }));
  assert.equal(p.data.pickerRows.find(item => item.id === match.id).favorite, true);
  assert.deepEqual(h.audio.getState().queue, originalQueue);
  p.playFromPicker(event({ id: match.id, kind: 'video' }));
  assert.equal(p.data.currentSong.id, match.id);
  assert.equal(p.data.mediaKind, 'video');
  assert.equal(p.data.album, 'sss-video');
  assert.equal(p.data.picker, '');
  assert.deepEqual(h.audio.getState().queue, matches);
  p.openPicker(event({ picker: 'search' }));
  p.searchLibrary(input('不存在的歌名abcxyz'));
  assert.equal(p.data.pickerCount, 0);
  assert.deepEqual(h.audio.getState().queue, matches);
  p.clearLibrarySearch();
  assert.equal(p.data.pickerCount, 478);
  p.closeOverlay();
  assert.equal(p.data.currentSong.id, match.id);
  h.cleanup();
});

test('my favorites is a single ordered queue across legacy audio and paired SSS, with live removals', () => {
  const h = host(), p = h.page;
  const original = SONGS[0].id, another = SONGS[1].id, sss = 'sss-0lS9btv3GVk';
  p.openPicker(event({ picker: 'favorites' }));
  assert.equal(p.data.pickerCount, 0);
  for (const id of [sss, original, another]) p.toggleFavorite(event({ id }));
  assert.deepEqual(plain(p.data.pickerRows.map(item => item.id)), [sss, original, another]);
  assert.deepEqual(plain(p.data.pickerRows.map(item => [item.audio, item.video])), [[true, true], [true, false], [true, false]]);
  p.playFromPicker(event({ id: sss, kind: 'video' }));
  assert.equal(p.data.mediaKind, 'video');
  p.nextSong();
  assert.equal(p.data.currentSong.id, original);
  assert.equal(p.data.mediaKind, 'audio');
  assert.equal(p.data.album, 'original');
  p.previousSong();
  assert.equal(p.data.currentSong.id, sss);
  assert.equal(p.data.album, 'sss-audio');
  p.openPicker(event({ picker: 'favorites' }));
  p.toggleFavorite(event({ id: original }));
  assert.deepEqual(plain(p.data.pickerRows.map(item => item.id)), [sss, another]);
  assert.deepEqual(h.audio.getState().queue, [sss, another]);
  p.closePicker(); p.nextSong();
  assert.equal(p.data.currentSong.id, another);
  h.cleanup();
});

test('a video that ignores the first play while mounting gets one more command when ready', () => {
  const h = host({ query: { album: 'sss-video' }, deferRender: true }), p = h.page;
  const videosPlayed = () => h.calls.filter(call => call[0] === 'video-play');
  const fire = (token, type) => p.onVideoEvent({ type, currentTarget: { dataset: { token } } });
  p.playSong(event({ id: p.data.songs[0].id }));
  h.render();
  const first = p.data.videoNodes[0].token;
  assert.equal(videosPlayed().length, 1);
  fire(first, 'loadedmetadata');
  fire(first, 'loadedmetadata');
  assert.equal(videosPlayed().length, 2);
  fire(first, 'play');
  p.nextSong(); h.render();
  const next = p.data.videoNodes[0].token;
  fire(first, 'loadedmetadata');
  fire(next, 'play');
  fire(next, 'loadedmetadata');
  assert.equal(videosPlayed().length, 3);
  p.nextSong(); h.render();
  const paused = p.data.videoNodes[0].token;
  p.togglePlayback();
  fire(paused, 'loadedmetadata');
  assert.equal(videosPlayed().length, 4);
  assert.equal(p.data.status, 'paused');
  h.cleanup();
});

test('one-tap SSS song changes update the two visible playback indicators without transferring the playlist', () => {
  const h = host({ query: { album: 'sss-audio' } }), p = h.page;
  const [first, second] = p.data.songs;
  p.playSong(event({ id: first.id }));
  h.emit('Play');
  const start = h.updates.length;
  p.playSong(event({ id: second.id }));
  h.emit('Play');
  h.manager.currentTime = 0.5; h.emit('TimeUpdate');
  h.manager.currentTime = 1; h.emit('TimeUpdate');
  const updates = h.updates.slice(start);
  assert.ok(updates.some(update => update['songs[0].selected'] === false));
  assert.ok(updates.some(update => update['songs[1].playing'] === true));
  assert.ok(updates.every(update => !Object.hasOwn(update, 'songs')));
  assert.equal(p.data.currentSong.id, second.id);
  assert.equal(p.data.songs[1].playing, true);
  h.cleanup();
});
