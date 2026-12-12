const { ALBUMS, getSong, listSongs, loadLibrary } = require('../../../lib/nursery-library');
const { getAlbumCover } = require('../../../data/nursery-covers');
const { getNurseryAudio } = require('../../../lib/nursery-audio');
const { PLAYER_PATH } = require('../../../lib/nursery-link');
const { loadLyrics, activeLyricIndex } = require('../../lyrics');

const MODES = { sequence: '顺序播放', shuffle: '随机播放', 'repeat-one': '单曲循环' };
const LANGUAGES = [{ id: 'both', title: '中英文' }, { id: 'zh', title: '仅中文' }, { id: 'en', title: '仅英文' }];
const LANG_KEY = 'brclio.nursery.lyric-language.v1';
const ALL = { id: 'all', title: '全部' }, FAVORITES = { id: 'favorites', title: '已收藏' };
const ORIGINAL_SCENES = [ALL, { id: 'active', title: '蹦跳时光' }, { id: 'sleep', title: '睡前轻听' }, FAVORITES];
const SSS_SCENES = [ALL, FAVORITES];
const PAGE_SIZE = 50;
const PICKER_PAGE_SIZE = 25;
const LYRIC_PAGE_SIZE = 100;
const firstSong = listSongs('original')[0];

function clock(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor(value / 60) % 60;
  return (hours ? hours + ':' : '') + String(minutes).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0');
}
function scenesFor(album) { return album === 'original' ? ORIGINAL_SCENES : SSS_SCENES; }
function albumFor(song, mediaKind) { return song && song.work_id ? 'sss-' + (mediaKind === 'video' ? 'video' : 'audio') : 'original'; }
function albums() {
  return ALBUMS.map(album => Object.assign({}, album, { count: listSongs(album.id).length, cover: getAlbumCover(album.id).cover }));
}
function titleFor(song) { return song.displayTitle || song.title; }
function playbackFlags(selected, playing, loading) {
  return { selected, playing: selected && playing, canPause: selected && (playing || loading) };
}
function searchText(value) {
  return value.toLowerCase().replace(/['’]/g, '').replace(/[\s\-_,.，。!?！？|]+/g, ' ').trim();
}

Page({
  data: {
    albums: [], album: 'original', scenes: ORIGINAL_SCENES, scene: 'all', query: '', songs: [],
    picker: '', pickerQuery: '', pickerRows: [], pickerPage: 1, pickerPages: 1, pickerCount: 0, pickerAnchor: '',
    pageNumber: 1, pages: 1, resultCount: 0, refreshing: false,
    currentSong: firstSong, nowTitle: firstSong.title, status: 'idle', isPlaying: false, isLoading: false,
    currentTime: 0, duration: 0, currentTimeText: '00:00', durationText: '00:00',
    mode: 'sequence', modeText: MODES.sequence, favorite: false, favorites: [],
    sleepText: '定时关闭', currentSleepClock: '', sleepActive: false, storageNotice: '', error: '', compact: false, statusText: '待播放',
    coverFailures: {}, listTitle: ALBUMS[0].title, emptyTitle: '', emptyCopy: '', audioBackend: '',
    mediaKind: 'audio', foregroundAudio: false, videoNodes: [], languages: LANGUAGES, language: 'both', bilingual: false,
    lyricsOpen: false, browsingLyrics: false, displayLyric: null, hasEarlierLines: false, hasLaterLines: false,
    lyricRows: [], lyricIndex: -1, lyricAnchor: '', lyricMessage: '', lyricPartial: false, lyricFailed: false
  },

  onLoad(options = {}) {
    this._alive = true;
    const loading = this.refreshLibrary();
    this._audio = getNurseryAudio();
    const shared = getSong(options.song);
    const state = this._audio.getState();
    this._followPickerQueue = !shared && !options.album && state.queueSource === 'favorites';
    const album = ALBUMS.some(entry => entry.id === options.album) ? options.album : albumFor(shared || state.currentSong, shared ? 'audio' : state.mediaKind);
    const scenes = scenesFor(album);
    const scene = scenes.some(item => item.id === options.scene) ? options.scene : 'all';
    let language = 'both';
    try {
      const saved = wx.getStorageSync(LANG_KEY);
      if (LANGUAGES.some(option => option.id === saved)) language = saved;
    } catch (_) {}
    this.setData({ album, albums: albums(), scenes, scene, language });
    const choose = (song, targetAlbum, targetScene) => {
      const queue = listSongs(targetAlbum).filter(item => targetScene === 'all' || (targetScene === 'favorites' ? state.favorites.includes(item.id) : item.scene === targetScene));
      const mediaKind = targetAlbum === 'sss-video' ? 'video' : 'audio';
      if (song || queue[0]) this._audio.select((song || queue[0]).id, { mediaKind, queue: queue.map(item => item.id) });
    };
    if (shared) choose(shared, albumFor(shared, album === 'sss-video' ? 'video' : 'audio'), scene);
    else if (!state.currentSong && !state.pendingSongId) choose(null, album, scene);
    // A shared work may have been added after the packaged catalog was produced.
    if (options.song && !shared) {
      const initialId = (this._audio.getState().currentSong || {}).id;
      loading.then(() => {
        if (!this._alive || this._touched || (this._audio.getState().currentSong || {}).id !== initialId) return;
        const fetched = getSong(options.song);
        if (fetched) {
          const target = albumFor(fetched, options.album === 'sss-video' ? 'video' : 'audio');
          this.setData({ album: target, scenes: scenesFor(target), scene: 'all' });
          choose(fetched, target, 'all');
        } else if (/^sss-[A-Za-z0-9_-]{11}$/.test(options.song)) {
          wx.showToast({ title: '这首歌已不在精选曲库中', icon: 'none' });
        }
      });
    }
    if (state.pendingSongId) {
      loading.then(() => {
        if (this._alive && !this._touched && !this._audio.getState().currentSong) choose(null, album, scene);
      });
    }
    this._unsubscribe = this._audio.subscribe(next => this.applyAudioState(next));
    this._videoDriver = {
      play: token => {
        this._pendingVideoPlay = token;
        this.flushVideoCommands(token);
      },
      pause: token => {
        if (this._pendingVideoPlay === token) this._pendingVideoPlay = null;
        if (this._unconfirmedVideoPlay === token) this._unconfirmedVideoPlay = null;
        if (this._alive && token === this._renderedVideoToken) this.videoContext(token).pause();
      },
      seek: (seconds, token) => {
        this._pendingVideoSeek = { seconds, token };
        this.flushVideoCommands(token);
      }
    };
    if (wx.showShareMenu) wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
  },
  refreshLibrary(event) {
    const manual = !!event;
    this.setData({ refreshing: true });
    return loadLibrary(wx).then(updated => {
      if (!this._alive) return;
      this._searchEntries = null;
      this._audio.refreshLibrary();
      this.setData({ albums: albums(), refreshing: false });
      this.updateList();
      this.updatePicker();
      if (manual) wx.showToast({ title: updated ? '曲库已更新' : '暂用本地曲库', icon: 'none' });
    }, () => {
      if (this._alive) {
        this.setData({ albums: albums(), refreshing: false });
        this.updateList();
        this.updatePicker();
        if (manual) wx.showToast({ title: '未能刷新，仍可选歌', icon: 'none' });
      }
    });
  },
  onShow() {
    if (this._audio) {
      this._visible = true;
      if (!this._detachVideo) this._detachVideo = this._audio.attachVideoDriver(this._videoDriver);
      this.applyAudioState(this._audio.getState());
      this._audio.onPageShow();
    }
  },
  onReady() {
    if (!wx.createIntersectionObserver) return;
    this._playerObserver = wx.createIntersectionObserver(this, { thresholds: [0, 0.01] });
    this._playerObserver.relativeToViewport().observe('#music-player', entry => {
      if (!this._alive || !entry.boundingClientRect) return;
      const compact = entry.boundingClientRect.bottom <= 1;
      if (compact !== this.data.compact) this.setData({ compact });
    });
  },
  onHide() {
    if (this._visible === false) return;
    this.cancelSeekPreview();
    this._visible = false;
    if (this._detachVideo) { this._detachVideo(); this._detachVideo = null; }
    if (this._audio) this._audio.onPageHide();
  },
  onUnload() {
    this.onHide();
    if (this._playerObserver) this._playerObserver.disconnect();
    this._alive = false;
    if (this._unsubscribe) this._unsubscribe();
  },
  onPageScroll(event) {
    if (this._playerObserver) return;
    const compact = event.scrollTop > 450;
    if (compact !== this.data.compact) this.setData({ compact });
  },
  videoContext(token) { return wx.createVideoContext('song-video-' + token, this); },
  flushVideoCommands(token) {
    if (token !== this._renderedVideoToken || !this._alive || !this._visible) return;
    if (this._pendingVideoSeek && this._pendingVideoSeek.token === token) {
      const { seconds } = this._pendingVideoSeek;
      this._pendingVideoSeek = null;
      this.videoContext(token).seek(seconds);
    }
    if (this._pendingVideoPlay === token && this.data.status === 'loading') {
      this._pendingVideoPlay = null;
      this._unconfirmedVideoPlay = token;
      this.videoContext(token).play();
    }
  },
  onVideoEvent(event) {
    const token = Number(event.currentTarget.dataset.token);
    this._audio.videoEvent(token, event.type, event.detail || {});
    if (this._unconfirmedVideoPlay !== token) return;
    if (event.type === 'loadedmetadata' && this._alive && this._visible &&
        this._renderedVideoToken === token && this.data.isLoading) {
      // Some native players ignore play() between mounting and opening the media.
      this._unconfirmedVideoPlay = null;
      this.videoContext(token).play();
    } else if (['play', 'pause', 'ended', 'error'].includes(event.type) || this.data.isPlaying) {
      this._unconfirmedVideoPlay = null;
    }
  },
  applyAudioState(state) {
    if (!this._alive || this._visible === false) return;
    const song = state.currentSong || firstSong;
    const songChanged = this._renderedId !== song.id;
    if (this.data.currentSong.id !== song.id || this.data.mediaKind !== state.mediaKind) this.cancelSeekPreview();
    const duration = state.duration || song.duration || 0;
    const playing = state.status === 'playing', loading = state.status === 'loading';
    const time = this._seeking ? this.data.currentTime : state.currentTime;
    const mediaKind = state.mediaKind || 'audio';
    const patch = {
      status: state.status, isPlaying: playing, isLoading: loading,
      currentTime: time, currentTimeText: clock(time), duration, durationText: clock(duration),
      mode: state.mode, modeText: MODES[state.mode] || MODES.sequence,
      favorite: state.favorites.indexOf(song.id) !== -1, sleepActive: state.sleepRemaining > 0,
      currentSleepClock: state.sleepRemaining > 0 ? clock(state.sleepRemaining) : '',
      sleepText: state.sleepRemaining > 0 ? clock(state.sleepRemaining) + ' 后停止' : '定时关闭',
      error: state.error || '', storageNotice: state.storageNotice || '', audioBackend: state.audioBackend, mediaKind, foregroundAudio: !!state.foregroundAudio,
      statusText: loading ? '正在加载…' : playing ? '正在播放' : state.status === 'error' ? '暂时无法播放' : state.status === 'paused' ? '已暂停' : '待播放'
    };
    const playingAlbum = albumFor(song, mediaKind);
    if (this._followPickerQueue && song.id !== this._renderedId && playingAlbum !== this.data.album) {
      Object.assign(patch, { album: playingAlbum, scenes: scenesFor(playingAlbum), scene: 'all', query: '', pageNumber: 1 });
    }
    if (song.id !== this._renderedId || mediaKind !== this.data.mediaKind || this.data.nowTitle !== titleFor(song) || song.video && this.data.currentSong.video && song.video.url !== this.data.currentSong.video.url) {
      this._renderedId = song.id;
      Object.assign(patch, { currentSong: song, nowTitle: titleFor(song) });
    }
    const nativeUrl = state.foregroundAudio ? state.foregroundUrl : mediaKind === 'video' && song.video && (state.videoPlaybackUrl || song.video.url);
    if (nativeUrl && state.videoToken && state.status !== 'idle') {
      if (!this.data.videoNodes.some(item => item.token === state.videoToken)) {
        patch.videoNodes = [{ token: state.videoToken, url: nativeUrl, start: state.videoStartTime || 0, audioOnly: !!state.foregroundAudio }];
      }
    } else if (this.data.videoNodes.length) patch.videoNodes = [];
    const favoritesChanged = this.data.favorites.join() !== state.favorites.join();
    if (favoritesChanged) patch.favorites = state.favorites;
    const rebuildList = !this._visibleIds || !!patch.album || favoritesChanged;
    if (!rebuildList && (songChanged || mediaKind !== this.data.mediaKind || state.status !== this.data.status)) {
      const sameMedium = (this.data.album === 'sss-video') === (mediaKind === 'video');
      this.data.songs.forEach((row, index) => {
        const selected = row.id === song.id && sameMedium;
        if (!selected && !row.selected) return;
        const flags = playbackFlags(selected, playing, loading);
        for (const key of Object.keys(flags)) {
          if (row[key] !== flags[key]) patch['songs[' + index + '].' + key] = flags[key];
        }
      });
    }
    if (patch.videoNodes) this._renderedVideoToken = null;
    const mounting = patch.videoNodes && patch.videoNodes[0];
    this.setData(patch, mounting ? () => {
      if (!this._alive || !this.data.videoNodes.some(node => node.token === mounting.token)) return;
      this._renderedVideoToken = mounting.token;
      this.flushVideoCommands(mounting.token);
    } : undefined);
    if (this._lyricSong !== song.id) this.readLyrics(song);
    else this.syncLyrics(time);
    if (rebuildList) this.updateList();
    if (rebuildList || songChanged) this.updatePicker();
  },
  readLyrics(song) {
    this._lyricSong = song.id;
    const version = this._lyricVersion = (this._lyricVersion || 0) + 1;
    this._lines = [];
    this._windowStart = -1;
    this._previewLine = undefined;
    this.setData({ lyricRows: [], displayLyric: null, browsingLyrics: false, lyricIndex: -1, lyricAnchor: '', lyricMessage: '正在读取歌词…', bilingual: false, lyricPartial: false, lyricFailed: false });
    loadLyrics(song).then(result => {
      if (!this._alive || this._lyricVersion !== version) return;
      this._lines = result.lines;
      const bilingual = result.lines.some(line => line.en) && result.lines.some(line => line.zh);
      this.setData({ bilingual, lyricPartial: !!result.partial, lyricMessage: result.lines.length ? '' : '这首作品还没有同步歌词' });
      this.syncLyrics(this.data.currentTime);
    }, () => {
      if (this._alive && this._lyricVersion === version) this.setData({ lyricMessage: '歌词暂时无法读取', lyricFailed: true });
    });
  },
  retryLyrics() { this.readLyrics(this.data.currentSong); },
  syncLyrics(seconds) {
    if (!this._lines || !this._lines.length) return;
    const index = activeLyricIndex(this._lines, seconds);
    let focus = index;
    if (focus < 0) {
      // Position the viewport near the next line during intros and instrumental gaps.
      let low = 0, high = this._lines.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (this._lines[middle].start < seconds) low = middle + 1;
        else high = middle;
      }
      focus = Math.min(low, this._lines.length - 1);
    }
    const patch = {};
    const inGap = index < 0 && this.data.status !== 'idle' && Math.abs(this._lines[focus].start - seconds) > 5;
    const preview = inGap ? -1 : focus;
    if (preview !== this._previewLine) {
      this._previewLine = preview;
      patch.displayLyric = inGap ? null : this._lines[focus];
      patch.lyricMessage = inGap ? '此处暂无同步歌词' : '';
    }
    if (index !== this.data.lyricIndex) patch.lyricIndex = index;
    if (this.data.lyricsOpen && !this.data.browsingLyrics) {
      if (this._windowStart < 0 || focus < this._windowStart || focus >= this._windowStart + LYRIC_PAGE_SIZE) {
        Object.assign(patch, this.lyricPage(focus));
      }
      // Keep one short line of context above the active verse on the expanded page.
      const prior = this._lines[focus - 1];
      const anchorIndex = focus > this._windowStart && prior && String(prior.en || prior.zh).length < 75 ? focus - 1 : focus;
      const anchor = 'line-' + anchorIndex;
      if (anchor !== this.data.lyricAnchor) patch.lyricAnchor = anchor;
    }
    if (Object.keys(patch).length) this.setData(patch);
  },
  lyricPage(index) {
    const start = Math.max(0, Math.floor(index / LYRIC_PAGE_SIZE) * LYRIC_PAGE_SIZE);
    this._windowStart = start;
    return {
      lyricRows: this._lines.slice(start, start + LYRIC_PAGE_SIZE).map((line, offset) => ({
        index: start + offset, start: line.start, en: line.en, zh: line.zh
      })),
      hasEarlierLines: start > 0, hasLaterLines: start + LYRIC_PAGE_SIZE < this._lines.length
    };
  },
  setLyricsNavigation(expanded) {
    if (wx.setNavigationBarColor) wx.setNavigationBarColor({
      frontColor: expanded ? '#ffffff' : '#000000', backgroundColor: expanded ? '#192d41' : '#fefcf6'
    });
  },
  openLyrics() {
    this.setLyricsNavigation(true);
    this._windowStart = -1;
    this.setData({ lyricsOpen: true, browsingLyrics: false, lyricAnchor: '' });
    this.syncLyrics(this.data.currentTime);
  },
  closeLyrics() {
    if (!this.data.lyricsOpen) return;
    this.setLyricsNavigation(false);
    this.setData({ lyricsOpen: false, browsingLyrics: false, lyricRows: [], lyricAnchor: '' });
  },
  browseLyrics() {
    if (!this.data.browsingLyrics) this.setData({ browsingLyrics: true });
  },
  followLyrics() {
    this.setData({ browsingLyrics: false, lyricAnchor: '' });
    this.syncLyrics(this.data.currentTime);
  },
  pageLyrics(event) {
    const direction = Number(event.currentTarget.dataset.direction);
    const start = this._windowStart + direction * LYRIC_PAGE_SIZE;
    if (Math.abs(direction) !== 1 || start < 0 || start >= this._lines.length) return;
    this.setData(Object.assign(this.lyricPage(start), { browsingLyrics: true, lyricAnchor: 'line-' + start }));
  },
  changeLanguage(event) {
    const language = event.currentTarget.dataset.language;
    if (!LANGUAGES.some(option => option.id === language)) return;
    this.setData({ language });
    try { wx.setStorageSync(LANG_KEY, language); } catch (_) {}
  },
  seekLyric(event) {
    this.setData({ browsingLyrics: false });
    this._audio.seek(Number(event.currentTarget.dataset.start));
  },
  updateList() {
    const { album, scene, favorites, query, currentSong, isPlaying, isLoading, mediaKind } = this.data;
    const search = query.trim().toLowerCase(), saved = new Set(favorites);
    const matches = listSongs(album).filter(song => {
      const inScene = scene === 'all' || (scene === 'favorites' ? saved.has(song.id) : song.scene === scene);
      return inScene && (!search || titleFor(song).toLowerCase().includes(search) || song.title.toLowerCase().includes(search));
    });
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    const pageNumber = Math.min(pages, this.data.pageNumber);
    const offset = (pageNumber - 1) * PAGE_SIZE;
    const songs = matches.slice(offset, offset + PAGE_SIZE).map(song => {
      const selected = currentSong.id === song.id && (album === 'sss-video') === (mediaKind === 'video');
      return { id: song.id, title: titleFor(song), cover: song.cover, sceneLabel: song.category || (song.scene === 'sleep' ? '睡前轻听' : '蹦跳儿歌'),
        durationText: song.duration ? clock(song.duration) : '', favorite: saved.has(song.id),
        ...playbackFlags(selected, isPlaying, isLoading) };
    });
    this._visibleIds = matches.map(song => song.id);
    this.setData({ songs, pages, pageNumber, resultCount: matches.length, listTitle: ALBUMS.find(item => item.id === album).title,
      emptyTitle: search ? '还没找到这首歌' : scene === 'favorites' ? '把喜欢的儿歌留下来' : '暂无曲目',
      emptyCopy: search ? '换个歌名试试，或清空搜索。' : scene === 'favorites' ? '点击歌曲旁的爱心，就能在这里找到。' : ''
    });
  },
  switchAlbum(event) {
    const album = event.currentTarget.dataset.album;
    if (!ALBUMS.some(item => item.id === album) || album === this.data.album) return;
    this._touched = true;
    this._followPickerQueue = false;
    this.setData({ album, scenes: scenesFor(album), scene: 'all', query: '', pageNumber: 1 });
    this.updateList();
    if (this.data.status === 'idle' && !this.data.currentTime && this._visibleIds.length) {
      const id = this._visibleIds.includes(this.data.currentSong.id) ? this.data.currentSong.id : this._visibleIds[0];
      this._audio.select(id, { mediaKind: album === 'sss-video' ? 'video' : 'audio', queue: this._visibleIds });
    }
  },
  switchMedium() {
    const song = this.data.currentSong;
    if (!song.audio || !song.video) return;
    this._touched = true;
    const kind = this.data.mediaKind === 'audio' ? 'video' : 'audio';
    const album = albumFor(song, kind);
    this.setData({ album, scenes: scenesFor(album), scene: 'all', query: '', pageNumber: 1 });
    this._audio.setMediaKind(kind, { autoplay: this.data.status !== 'paused' });
    this.updateList();
  },
  pageList(event) {
    const n = this.data.pageNumber + Number(event.currentTarget.dataset.delta);
    if (n >= 1 && n <= this.data.pages) { this.setData({ pageNumber: n }); this.updateList(); wx.pageScrollTo({ selector: '#playlist', duration: 180 }); }
  },
  onCoverError(event) {
    const id = event.currentTarget.dataset.id;
    if (getSong(id) && !this.data.coverFailures[id]) this.setData({ coverFailures: Object.assign({}, this.data.coverFailures, { [id]: true }) });
  },
  switchScene(event) {
    const scene = event.currentTarget.dataset.scene;
    if (this.data.scenes.some(item => item.id === scene)) { this.setData({ scene, pageNumber: 1 }); this.updateList(); }
  },
  searchSongs(event) { this.setData({ query: event.detail.value || '', pageNumber: 1 }); this.updateList(); },
  clearSearch() { this.setData({ query: '', pageNumber: 1 }); this.updateList(); },
  openPicker(event) {
    const picker = event.currentTarget.dataset.picker;
    if (picker !== 'search' && picker !== 'favorites') return;
    this.setData({ picker, pickerQuery: '', pickerPage: 1 });
    this.updatePicker();
  },
  closePicker() {
    if (!this.data.picker) return;
    this.setData({ picker: '', pickerRows: [], pickerQuery: '', pickerAnchor: '' });
    this._pickerIds = [];
  },
  closeOverlay() {
    if (this.data.picker) this.closePicker();
    else this.closeLyrics();
  },
  searchLibrary(event) {
    this.setData({ pickerQuery: event.detail.value || '', pickerPage: 1 });
    this.updatePicker();
  },
  clearLibrarySearch() { this.searchLibrary({ detail: { value: '' } }); },
  searchEntries() {
    if (this._searchEntries) return this._searchEntries;
    const entries = new Map();
    for (const album of ALBUMS) {
      for (const song of listSongs(album.id)) {
        if (entries.has(song.id)) continue;
        const title = searchText(titleFor(song));
        const text = searchText([title, song.title, song.artist, song.work_id ? 'SSS' : '', song.category || ''].join(' '));
        entries.set(song.id, { song, title, text });
      }
    }
    this._searchEntries = Array.from(entries.values());
    return this._searchEntries;
  },
  updatePicker() {
    const { picker, pickerQuery, currentSong, favorites } = this.data;
    if (!picker) return;
    let matches;
    const saved = new Set(favorites);
    if (picker === 'favorites') {
      matches = favorites.map(getSong).filter(Boolean);
    } else {
      const query = searchText(pickerQuery);
      const words = query.split(' ').filter(Boolean);
      const groups = [[], [], [], []];
      for (const entry of this.searchEntries()) {
        if (!words.every(word => entry.text.includes(word))) continue;
        let rank = 3;
        if (!query || entry.title === query) rank = 0;
        else if (entry.title.startsWith(query)) rank = 1;
        else if (words.every(word => entry.title.includes(word))) rank = 2;
        groups[rank].push(entry.song);
      }
      matches = [].concat(...groups);
    }
    const pages = Math.max(1, Math.ceil(matches.length / PICKER_PAGE_SIZE));
    const page = Math.min(this.data.pickerPage, pages);
    const start = (page - 1) * PICKER_PAGE_SIZE;
    const rows = matches.slice(start, start + PICKER_PAGE_SIZE).map(song => ({
      id: song.id, title: titleFor(song), cover: song.cover, artist: song.artist, time: song.duration ? clock(song.duration) : '',
      audio: !!song.url, video: !!song.video, favorite: saved.has(song.id), current: currentSong.id === song.id
    }));
    this._pickerIds = matches.map(song => song.id);
    this.setData({ pickerRows: rows, pickerPage: page, pickerPages: pages, pickerCount: matches.length,
      pickerAnchor: rows.length ? 'pick-' + rows[0].id : '' });
  },
  turnPickerPage(event) {
    const page = this.data.pickerPage + Number(event.currentTarget.dataset.delta);
    if (page < 1 || page > this.data.pickerPages) return;
    this.setData({ pickerPage: page });
    this.updatePicker();
  },
  playFromPicker(event) {
    const { id, kind } = event.currentTarget.dataset;
    const song = getSong(id);
    if (!this.data.picker || !this._pickerIds.includes(id) || !song ||
        (kind === 'audio' ? !song.url : kind !== 'video' || !song.video)) return;
    const queueSource = this.data.picker;
    const queue = this._pickerIds;
    this._touched = true;
    this._followPickerQueue = true;
    this.closePicker();
    const album = albumFor(song, kind);
    this.setData({ album, scenes: scenesFor(album), scene: 'all', query: '', pageNumber: 1 });
    this._audio.play(id, { queue, queueSource, mediaKind: kind });
    this.updateList();
    this.scrollToPlayer();
  },
  playSong(event) {
    const id = event.currentTarget.dataset.id, kind = this.data.album === 'sss-video' ? 'video' : 'audio';
    if (!getSong(id)) return;
    this._touched = true;
    this._followPickerQueue = false;
    if (this.data.currentSong.id === id && this.data.mediaKind === kind && (this.data.isPlaying || this.data.isLoading)) this._audio.pause();
    else this._audio.play(id, { queue: this._visibleIds, mediaKind: kind });
  },
  togglePlayback() { this._touched = true; this._audio.toggle(); },
  previousSong() { this._touched = true; this._audio.previous(); },
  nextSong() { this._touched = true; this._audio.next(); },
  changeMode() {
    this._audio.cycleMode();
    wx.showToast({ title: MODES[this._audio.getState().mode], icon: 'none' });
  },
  toggleFavorite(event) {
    const id = event.currentTarget.dataset.id || this.data.currentSong.id;
    this._audio.toggleFavorite(id);
  },
  beginSeek() { this._discardSeekRelease = false; },
  cancelSeekPreview() {
    if (this._seeking) {
      this._seeking = false;
      this._discardSeekRelease = true;
    }
  },
  previewSeek(event) {
    if (this._discardSeekRelease) return;
    this._seeking = true;
    this.setData({ currentTime: event.detail.value, currentTimeText: clock(event.detail.value) });
    this.syncLyrics(event.detail.value);
  },
  seekSong(event) {
    this._seeking = false;
    if (!this._discardSeekRelease) this._audio.seek(event.detail.value);
    this._discardSeekRelease = false;
    this.applyAudioState(this._audio.getState());
  },
  chooseSleepTimer() {
    const minutes = [0, 15, 30, 60];
    wx.showActionSheet({
      alertText: '定时停止请保持小程序在前台；锁屏或切到后台可能受微信限制。',
      itemList: ['关闭定时', '15 分钟后停止（前台）', '30 分钟后停止（前台）', '60 分钟后停止（前台）'],
      success: result => {
        if (!this._alive || !Number.isInteger(result.tapIndex) || result.tapIndex < 0 || result.tapIndex >= minutes.length) return;
        const value = minutes[result.tapIndex];
        this._audio.setSleepTimer(value);
        wx.showToast({ title: value ? value + ' 分钟后停止播放' : '已关闭定时', icon: 'none' });
      }
    });
  },
  retryPlayback() { this._audio.play(this.data.currentSong.id); },
  showSongTitle() { wx.showModal({ title: this.data.currentSong.artist, content: titleFor(this.data.currentSong), showCancel: false, confirmText: '关闭' }); },
  scrollToPlayer() { wx.pageScrollTo({ scrollTop: 0, duration: 220 }); },
  shareQuery() {
    const song = this.data.currentSong;
    return 'song=' + encodeURIComponent(song.id) + (song.work_id ? '&album=' + albumFor(song, this.data.mediaKind) : '');
  },
  onShareAppMessage() {
    const song = this.data.currentSong;
    return { title: '一起听《' + titleFor(song) + '》 · Brclio 儿歌陪伴', path: PLAYER_PATH + '?' + this.shareQuery(), imageUrl: song.cover };
  },
  onShareTimeline() { return { title: '一起听《' + this.data.nowTitle + '》 · Brclio 儿歌陪伴', query: this.shareQuery() }; }
});
