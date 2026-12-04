'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { SONGS } = require('../miniprogram/data/nursery-songs');
const snapshot = require('../miniprogram/data/sss-snapshot');

function playerLyrics() {
  const filename = path.resolve(__dirname, '../miniprogram/nursery/lyrics.js');
  const nativeRequire = createRequire(filename);
  const fetched = [];
  nativeRequire.async = async name => {
    fetched.push(name);
    return nativeRequire(name);
  };
  const output = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: nativeRequire, module: output });
  return { ...output.exports, fetched };
}

test('both puppet performances preserve the same sixteen responses and their instrumental break', async () => {
  const api = playerLyrics();
  const regular = await api.loadLyrics({ id: 'sss-dVkPWDixDhs' });
  const fast = await api.loadLyrics({ id: 'sss-dRYSYAnQTuA' });
  assert.equal(regular.partial, false);
  assert.equal(fast.partial, false);
  assert.equal(regular.lines.length, 16);
  assert.equal(fast.lines.length, regular.lines.length);
  for (let i = 0; i < regular.lines.length; i++) {
    const line = regular.lines[i], spedUp = fast.lines[i];
    assert.equal(spedUp.en, line.en);
    assert.equal(spedUp.zh, line.zh);
    for (const time of ['start', 'end']) {
      assert.ok(Math.abs(spedUp[time] * 2.10092 - 0.035813 - line[time]) < 0.002);
    }
  }
  assert.equal(api.activeLyricIndex(regular.lines, 60), -1);
  assert.equal(api.activeLyricIndex(fast.lines, 30), -1);
  const counting = await api.loadLyrics({ id: 'sss-FejjRyuOcYw' });
  const walking = await api.loadLyrics({ id: 'sss-nrrA9j51tQ0' });
  assert.ok(counting.partial && walking.partial);
  assert.equal(counting.lines.at(-1).en, 'Good job!');
  assert.equal(walking.lines.at(-1).en, 'Good job!');
});

test('all original recordings have local timed lyrics including the bilingual songs', async () => {
  const api = playerLyrics();
  for (const song of SONGS) {
    const { lines } = await api.loadLyrics(song);
    assert.ok(lines.length > 1, song.title);
    assert.ok(lines.every(line => line.zh && line.end > line.start && line.end <= song.duration + 0.001), song.title);
    assert.ok(lines.every(line => !/音乐制作人[：:]|^（The Wheels On The Bus）$|^Baby Shark$/.test(line.zh)), song.title);
    if (song.id === '2082153088' || song.id === '2082151352') assert.ok(lines.every(line => line.en));
  }
  assert.equal(api.fetched.length, 0);
});

test('each snapshot work resolves both lyric languages through one registered subpackage', async () => {
  const api = playerLyrics();
  const packages = require('../miniprogram/app.json').subPackages.map(p => p.root);
  for (const [id, , , , duration] of snapshot) {
    const { lines } = await api.loadLyrics({ id: 'sss-' + id, work_id: id });
    assert.ok(lines.length, id);
    let previousEnd = 0;
    for (const line of lines) {
      assert.ok(line.en && line.zh && line.start >= previousEnd && line.end > line.start, id);
      assert.ok(line.end <= duration + 1, id);
      assert.doesNotMatch(line.en, /super\s+simple|subscribe to|youtube channel|link in the description|^subtitles?[!. ]*$/i);
      assert.doesNotMatch(line.zh, /Wi,wo也|^号曰[.。]?$|鸡巴|阴茎|勃起|混蛋|法克|半天会议|吃屎|互联网档案馆|\\fn华文楷体|口交|交配|鸡鸡|杀人歌|杀人案|杀死五个金戒指|大毒窟|内阴蛛|内脏蜘蛛|唱畜生|弯曲的大麻|春色的处女|泡菜码头|\[音乐\]/i);
      assert.doesNotMatch(line.en, /\b(?:slay|slaying|six-ski|pickery|foreign)\b/i);
      assert.doesNotMatch(line.zh, /([^\d，。,.！、]{3,9})\1{7,}|(.)\2{15,}/);
      assert.doesNotMatch(line.zh, /直言不讳|伏特加|杜迪|口吐|滑动了一颗子弹|梨树上的子弹|欢呼[,，、 ]+欢呼[,，、 ]+欢呼/);
      if (/\b(?:t[oa]o[dt](?:al|il|i)?ly|dood(?:al|il)?ly|[to]odly)\b/i.test(line.en)) {
        assert.match(line.zh, /嘟哩|呜哩/, line.en);
        assert.doesNotMatch(line.zh, /狂欢|胡说八道|恶作剧|欢呼|喷洒|杜迪/);
      }
      previousEnd = line.end;
    }
  }
  assert.equal(api.fetched.length, snapshot.length);
  for (const name of new Set(api.fetched)) assert.ok(packages.includes(name.split('/')[1]));
  assert.deepEqual(Array.from((await api.loadLyrics({ id: 'sss-missing' })).lines), []);
});

test('every phrase of Toodly Doodly Doo follows all six cumulative verses', async () => {
  const { lines } = await playerLyrics().loadLyrics({ id: 'sss-BcxMAA32nbM' });
  const clean = text => text.toLowerCase().match(/[a-z]+/g).join(' ');
  const animals = ['a giant puddle', 'a little mouse', 'a bowl of jelly', 'a dancing chicken', 'a kangaroo', 'a choo choo train'];
  const events = ['splash', 'squeak squeak', 'jiggle jiggle', 'bawk bawk', 'boing boing', 'choo choo'];
  const short = 'toodly doodly doo';
  const long = 'toodly doodly oodly toodly doo';
  const verses = animals.map((animal, verse) => {
    const chain = events.slice(0, verse + 1).reverse().join(' ');
    return ['one sunny day i went out to play i was skipping through a field when i saw', animal,
      events[verse], short, chain, short, chain, long, chain].join(' ');
  });
  assert.equal(lines.length, 69);
  assert.equal(clean(Array.from(lines, line => line.en).join(' ')), verses.join(' '));
  const soundWords = { splash: '哗啦', squeak: '吱', jiggle: '晃', bawk: '咯', boing: '蹦', choo: '呜',
    toodly: '嘟哩', doodly: '嘟哩', oodly: '呜哩', doo: '嘟' };
  for (const line of lines) {
    const words = clean(line.en).split(' ');
    if (!soundWords[words[0]]) continue;
    const sounds = words.map(word => {
      assert.ok(soundWords[word], word);
      return soundWords[word];
    }).join('').replaceAll('晃晃', '晃呀晃');
    assert.equal(line.zh.replace(/[，。！]/g, ''), sounds, line.en);
  }
  for (const [s, expected] of [[23.047, '哗啦，嘟哩，嘟哩，嘟。'], [26.037, '哗啦，嘟哩，嘟哩，呜哩，嘟哩，嘟。'],
    [74.817, '晃呀晃，嘟哩，嘟哩，嘟。'], [144.797, '蹦蹦，咯咯，晃呀晃。'], [182.691, '呜呜，蹦蹦，咯咯，晃呀晃。']]) {
    assert.equal(lines.find(row => row.start === s).zh, expected);
  }
});

test('each verified compilation section preserves its complete bilingual source recording', async () => {
  const api = playerLyrics();
  const sections = require('../scripts/nursery-lyrics-sections.json');
  for (const [target, portions] of Object.entries(sections)) {
    const { lines } = await api.loadLyrics({ id: 'sss-' + target });
    const byTime = new Map(Array.from(lines, row => [Math.round(row.start * 1000), row]));
    for (const [work, offset, rate] of portions) {
      const recording = await api.loadLyrics({ id: 'sss-' + work });
      for (const source of recording.lines) {
        const stamp = Math.round(Math.round(source.start * 1000) * rate + offset);
        const row = byTime.get(stamp);
        assert.ok(row && row.en === source.en && row.zh === source.zh, target + ' / ' + work + ' / ' + stamp);
      }
    }
  }
});

test('publisher lyrics keep sung syllables and distinguish sleighs and pirates from ASR homophones', async () => {
  const api = playerLyrics();
  const cases = [
    ['BcxMAA32nbM', 20.921, /toodly doodly doo/i, /嘟哩/],
    ['-uhOONQ3B84', 1633.54, /sleighing song/i, /雪橇歌/],
    ['dEO-AlXFJl8', 1216.28, /see a sleigh/i, /雪橇/],
    ['_K_7yDfi5og', 2764.3, /Hickory dickory dock/i, /钟儿响/],
    ['LLgTFZP3IQQ', 135.966, /animal alphabet/i, /动物字母歌/],
    ['y0G6yTVCs3s', 639.18, /arr, matey/i, /啊哈，伙计/]
  ];
  for (const [id, start, english, chinese] of cases) {
    const { lines } = await api.loadLyrics({ id: 'sss-' + id });
    const line = lines.find(row => row.start === start);
    assert.ok(line, id);
    assert.match(line.en, english);
    assert.match(line.zh, chinese);
  }
});

test('Treetop Family starts with two distinct sung phrases after the opening jingle', async () => {
  const { lines } = await playerLyrics().loadLyrics({ id: 'sss-cFwWLLbHC1g' });
  assert.equal(lines.length, 595);
  assert.equal(lines[0].start, 8.125);
  assert.equal(lines[0].zh, '爬上去，爬下来，四处爬一爬。');
  assert.equal(lines[1].start, 11.725);
  assert.equal(lines[1].zh, '来认识我的树梢大家庭吧！');
  assert.ok(lines.every(line => line.en.length < 86));
});

test('a compound subtitle scrolls through phrases at the original word timestamps', async () => {
  const { lines } = await playerLyrics().loadLyrics({ id: 'sss-0m73sAV-I2c' });
  const verse = lines.filter(line => line.start >= 2059.04 && line.start < 2069.22);
  assert.deepEqual(Array.from(verse, line => [line.start, line.en]), [
    [2059.04, 'This is my happy song.'],
    [2062.04, 'I like to sing it all day long.'],
    [2065.079, "I'll teach you the words, then you can sing along."]
  ]);
});

test('the linked apple recording has the entire apple count before the orange verse', async () => {
  const { lines } = await playerLyrics().loadLyrics({ id: 'sss-0lS9btv3GVk' });
  const tenApples = lines.find(line => /^Ten apples on my head/i.test(line.en));
  assert.ok(tenApples && tenApples.start > 65 && tenApples.start < 75);
  assert.match(tenApples.zh, /十个苹果/);
  const firstOrange = lines.findIndex(line => /one orange/i.test(line.en));
  assert.ok(firstOrange > lines.indexOf(tenApples));
  assert.ok(lines.filter(line => /wibbly/i.test(line.en)).every(line => /摇摇晃晃/.test(line.zh)));
});

test('highlight follows boundaries and backward seeks and clears during instrumentals', () => {
  const { activeLyricIndex } = playerLyrics();
  const lines = [{ start: 2, end: 5 }, { start: 5, end: 7 }, { start: 12, end: 13 }];
  for (const [time, index] of [[0, -1], [2, 0], [5, 1], [6.9, 1], [7, -1], [12, 2], [14, -1], [3, 0]]) {
    assert.equal(activeLyricIndex(lines, time), index);
  }
});
