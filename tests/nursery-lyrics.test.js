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
});

test('classroom captions follow the six-child countdown, action changes and overlapping calls', async () => {
  const api = playerLyrics();
  const counting = await api.loadLyrics({ id: 'sss-FejjRyuOcYw' });
  const walking = await api.loadLyrics({ id: 'sss-nrrA9j51tQ0' });
  assert.equal(counting.partial, false);
  assert.equal(walking.partial, false);
  for (const [recording, seconds, english, chinese] of [
    [counting, 8.5, /one fell out/i, /掉下/],
    [counting, 11.6, /^six!/i, /六/],
    [counting, 70, /two in the bed/i, /两|二/],
    [counting, 79.7, /one fell out/i, /掉下/],
    [counting, 104.5, /good job/i, /好/],
    [walking, 68, /tiptoe/i, /踮/],
    [walking, 86, /swimming/i, /游/],
    [walking, 100.5, /ready to go fast\?.*wake up!\s*wake up!/i, /加速.*醒醒！醒醒！/],
    [walking, 120, /tired/i, /累/],
    [walking, 121.8, /good job/i, /好/]
  ]) {
    const cue = recording.lines[api.activeLyricIndex(recording.lines, seconds)];
    assert.ok(cue, 'Missing active caption at ' + seconds);
    assert.match(cue.en, english);
    assert.match(cue.zh, chinese);
  }
  assert.equal(counting.lines.at(-1).en, 'Good job!');
  assert.equal(walking.lines.at(-1).en, 'Good job!');
  assert.equal(api.activeLyricIndex(counting.lines, 107), -1);
  assert.equal(api.activeLyricIndex(walking.lines, 39), -1);
  assert.equal(api.activeLyricIndex(walking.lines, 125), -1);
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
      assert.doesNotMatch(line.zh, /[\uE000-\uF8FF]|腾讯|微博|蜘蛛鱼|直言不讳|伏特加|杜迪|口吐|滑动了一颗子弹|梨树上的子弹|欢呼[,，、 ]+欢呼[,，、 ]+欢呼/);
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

test('the four offline lyric packages contain exactly the 431 current singles', async () => {
  const api = playerLyrics();
  const packages = [...'abcd'].map(suffix => require('../miniprogram/nursery-lyrics-' + suffix + '/data.js'));
  const shipped = packages.flatMap(pkg => Object.keys(pkg.tracks)).sort();
  assert.equal(shipped.length, 431);
  assert.deepEqual(shipped, snapshot.map(row => row[0]).sort());
  assert.deepEqual(packages.flatMap(pkg => pkg.partial), []);
  for (const retired of ['cFwWLLbHC1g', '0m73sAV-I2c', '_K_7yDfi5og']) {
    assert.equal((await api.loadLyrics({ id: 'sss-' + retired })).lines.length, 0);
  }
});

test('publisher lyrics keep sung syllables and distinguish sleighs and pirates from ASR homophones', async () => {
  const api = playerLyrics();
  const cases = [
    ['BcxMAA32nbM', 20.921, /toodly doodly doo/i, /嘟哩/],
    ['4YBGRGBj7_w', 26.179, /sleighing song/i, /雪橇歌/],
    ['QYyhDvuq8_Y', 15.1, /partridge in a pear/i, /鹧鸪/],
    ['HGgsklW-mtg', 6.889, /Hickory dickory dock/i, /钟儿响/],
    ['SZLXLjKHb1M', 107.279, /arr matey/i, /啊哈，伙计/]
  ];
  for (const [id, start, english, chinese] of cases) {
    const { lines } = await api.loadLyrics({ id: 'sss-' + id });
    const line = lines.find(row => row.start === start);
    assert.ok(line, id);
    assert.match(line.en, english);
    assert.match(line.zh, chinese);
  }
});

test('the extended versions retain every timed repetition of the same song', async () => {
  const api = playerLyrics();
  for (const [id, size, repeats] of [['RlG-QEwnLD8', 52, 11], ['frDB0McZYmc', 19, 13]]) {
    const { lines, partial } = await api.loadLyrics({ id: 'sss-' + id });
    assert.equal(partial, false);
    assert.equal(lines.length, size * repeats);
    for (let i = size; i < lines.length; i++) {
      assert.equal(lines[i].en, lines[i % size].en);
      assert.equal(lines[i].zh, lines[i % size].zh);
    }
  }
});

test('a compound subtitle in the walking ants single follows the original word times', async () => {
  const { lines } = await playerLyrics().loadLyrics({ id: 'sss-2S__fbCGwOM' });
  const verse = lines.filter(line => line.start >= 64.94 && line.start < 75.46);
  assert.deepEqual(Array.from(verse, line => [line.start, line.en, line.zh]), [
    [64.94, 'The little one stops to climb a tree', '最小的那只停下来爬树。'],
    [67.28, 'And they all go marching down to the ground', '它们排着队，一路钻进地下。'],
    [71.58, 'To get out of the rain, boom, boom, boom', '快去躲雨，咚咚咚！']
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
