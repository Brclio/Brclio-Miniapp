#!/usr/bin/env python3
"""Regenerate the checked-in lyric subpackages from the same-work archive and timed LRCs.

Usage: python3 scripts/prepare-nursery-lyrics.py --archive PATH [--catalog PATH_TO_TRACKS_JSON]
The checked-in player snapshot selects the works. --catalog verifies that its
IDs match the paired production feed. --review accepts the single-song audit TSV.
Optional --lrc-cache DIR reuses NetEase API responses named SONG_ID.json.
The normal app build uses only the generated modules.
"""
import argparse
import bisect
from itertools import groupby, pairwise
import csv
import html
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'miniprogram'
OVERRIDES = Path(__file__).parent / 'nursery-lyrics-overrides'
TIMING = re.compile(r'^(\d+:\d\d:\d\d[.,]\d+) --> (\d+:\d\d:\d\d[.,]\d+)')
SOUND_ONLY = re.compile(r'^(?:(?:\([^()]+\)|\[[^\[\]]+\]|♪|♫|[a-z]?\W*music\W*)\s*)+$', re.I)
NON_LYRIC = re.compile(
    r'https?://|www\.|\bsuper\s+simple\b|\b(?:youtube channel|subscribe to|link in the description|'
    r'thanks for watching|thank you for watching)\b|^(?:subtitle[s]?|make learning fun|merry noobs|'
    r'(?:\[\s*instrumental\s*\]\s*)?rain pouring|music and cheering|foreign|[a-z]-[a-z] review song \(lowercase\))[.! ]*$',
    re.I)
CLOSED_CAPTION = re.compile(
    r'\[[^\]]+\]|\([^)]*\b(?:music|clapping|quacking|cackles|whistling|hooting|'
    r'applause|gasping|thumping|continues|boings?|twinkles|grunting|cheering|clashing|'
    r'howls?|growls?|pat|clap|spring|pounding|softly|instruments|snapping|clacking|'
    r'female voice and male voice do a round|laughs?|giggles?|giggling|laughing|chuckling|'
    r'crows|hissing|chattering|ringing|gasp|honks?|thudding|tooting|clanging|'
    r'(?:fe)?male voice|(?:deep|high) voice|both)\b[^)]*\)[:：]?|'
    r'\*\s*(?:music (?:begins|continues)|melody|clapping|munches on the banana|school bell rings|'
    r'drums and cymbals playing|harp sound|animal noises|horse lets out a neigh|cow lets out a moo|'
    r'mouse laughs joyfully|rooster (?:caws|crows)|dog barks|bell\s*ring|water droplets|piano|'
    r'magical sounds|xylophone melody(?: transfer to piano)?|ticking sound|faster ticking|sounds)\s*\*', re.I)
PROMOTIONAL_OUTRO = {
    '0z5G7OXG6MY': 137200, 'WrziuyiLAK4': 137280, 'cAMbqRWqLXQ': 148020, 'nFxAiWkSePk': 180640
}
CREDITS = re.compile(r'^(?:作词|作曲|词|曲|编曲|演唱者?|(?:音乐)?制作人|指导老师|录音|混音|出品|监制|和声|制作统筹)\s*[:：]|未经许可')
LRC_TITLE_CARDS = {
    '2082153088': {'字母歌（ABC）'},
    '2079651205': {'公交车的轮子转啊转', '（The Wheels On The Bus）'},
    '2079653665': {'鲨鱼宝宝（鲨鱼一家）', 'Baby Shark'}
}


def clean(text):
    return ' '.join(html.unescape(re.sub(r'<[^>]+>', '', text)).split()).strip('♪♫- \u200b')


def key(text):
    return ' '.join(re.findall(r'\w+', text.lower().replace('’', "'")))


COUNT_WORDS = dict(zip(
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen '
    'sixteen seventeen eighteen nineteen'.split(), range(20)))
TENS = dict(zip('twenty thirty forty fifty sixty seventy eighty ninety'.split(), range(20, 100, 10)))
DIGITS = '零一二三四五六七八九'
SCAT_WORDS = {
    'tootily': 'toodly', 'tootally': 'toodly', 'toodily': 'toodly', 'dootily': 'toodly',
    'doodily': 'doodly', 'doodally': 'doodly', 'doodley': 'doodly',
    'ootily': 'oodly', 'oodally': 'oodly', 'oodily': 'oodly', 'hoodly': 'oodly',
    'toodly': 'toodly', 'doodly': 'doodly', 'oodly': 'oodly'
}
SONG_SOUNDS = {
    'toodly': '嘟哩', 'doodly': '嘟哩', 'oodly': '呜哩', 'doo': '嘟',
    'splash': '哗啦', 'squeak': '吱', 'jiggle': '晃', 'bawk': '咯', 'boing': '蹦',
    'choo': '呜', 'whee': '咻', 'buzz': '嗡', 'dribble': '拍球', 'knock': '咚',
    'stomp': '跺脚', 'stop': '停', 'vroom': '轰', 'boo': '哇', 'yum': '真好吃',
    'flap': '扑扇', 'flicker': '闪', 'eee': '咿', 'hee': '嘻', 'ah': '啊', 'ooo': '呜',
    'boop': '啵', 'mwah': '啵', 'psst': '嘶'
}


def scat_lyric(english, chinese):
    # The refrain also appears after a splash or before a chain of animal sounds.
    # Interpret the entire cue only when every word has a meaning in the song.
    words = key(english).split()
    if not any(w in SCAT_WORDS for w in words):
        return english, chinese
    sounds = {'do': 'doo', 'doop': 'doo', 'pss': 'psst', 'wee': 'whee', 'room': 'vroom',
              'wuh': 'bawk', 'bzzz': 'buzz', 'bwok': 'bawk'}
    words = [SCAT_WORDS.get(w) or sounds.get(w, w) for w in words]
    if not all(w in SONG_SOUNDS for w in words):
        return english, chinese
    groups = []
    for word, repeated in groupby(words):
        groups.append(SONG_SOUNDS[word] * sum(1 for _ in repeated))
    return ' '.join(words).capitalize() + '.', '，'.join(groups) + '。'


def chinese_number(n):
    if n < 10:
        return DIGITS[n]
    if n == 100:
        return '一百'
    tens, ones = divmod(n, 10)
    return (DIGITS[tens] if tens > 1 else '') + '十' + (DIGITS[ones] if ones else '')


def count_translation(text):
    # Preserve the actual count order, repeats, and composite numbers. Punctuation
    # separates counts (e.g. “twenty, one”), as distinct from “twenty-one”.
    parts = re.findall(r"[a-z]+|[0-9]+|[,;.!?]", text.lower())
    if not parts:
        return ''
    values = []
    i = 0
    while i < len(parts):
        token = parts[i]
        i += 1
        if token in ',;.!?':
            continue
        if token.isdigit() and len(token) <= 3 and int(token) <= 100:
            value = int(token)
        elif token in TENS:
            value = TENS[token]
            if i < len(parts) and parts[i] in COUNT_WORDS and 0 < COUNT_WORDS[parts[i]] < 10:
                value += COUNT_WORDS[parts[i]]
                i += 1
        elif token in COUNT_WORDS:
            value = COUNT_WORDS[token]
        else:
            return ''
        values.append(chinese_number(value))
    return '、'.join(values) + '。' if values else ''


def millis(stamp):
    hours, minutes, seconds = stamp.replace(',', '.').split(':')
    return round((int(hours) * 3600 + int(minutes) * 60 + float(seconds)) * 1000)


def read_track(path, bilingual=False):
    if path.suffix == '.json3':
        entries = json.loads(path.read_bytes())['events']
        return [(e['tStartMs'], e['tStartMs'] + e['dDurationMs'],
                 clean(''.join(s.get('utf8', '') for s in e['segs'])))
                for e in entries if e.get('segs') and e.get('dDurationMs')]
    result = []
    for block in re.split(r'\n\s*\n', path.read_text(encoding='utf-8-sig').strip()):
        lines = block.splitlines()
        for n, line in enumerate(lines):
            match = TIMING.match(line)
            if match:
                contents = lines[n + 1:]
                words = list(map(clean, contents)) if bilingual else [clean(' '.join(contents))]
                if len(words) != (2 if bilingual else 1):
                    raise ValueError(f'Unexpected subtitle payload in {path} at {line}')
                if words[0]:
                    result.append((*map(millis, match.groups()), *words))
                break
    return result


def is_lyric(text):
    return bool(text and re.search(r'\w', text) and not SOUND_ONLY.fullmatch(text)
                and not NON_LYRIC.search(text))


def lyric_text(rows, id, english_edits):
    for a, b, e, z in rows:
        if a >= PROMOTIONAL_OUTRO.get(id, float('inf')) or not is_lyric(e):
            continue
        if CLOSED_CAPTION.search(e):
            e = clean(CLOSED_CAPTION.sub('', e))
            z = clean(re.sub(r'\[[^\]]+\]|【[^】]+】|\([^)]*\)|（[^）]*）', '', z))
            if not is_lyric(e):
                continue
        e = re.sub(r'\bgo back to their high\b', 'go back to their hive', e, flags=re.I)
        if re.search(r'sitting on the party|to the party and i sit|sitting on the potty', e, re.I):
            e = re.sub(r'\bparty\b', 'potty', e, flags=re.I)
            e = re.sub(r'twee(?:dl|t)[\w -]*(?:dee|deed|ed|leady|le-dee|le dee)', 'Tweedly dee', e, flags=re.I)
        if re.search(r'\b(?:vosses|little bosses|count some bosses|ten bosses)\b', e, re.I):
            e = re.sub(r'\b(?:vosses|bosses)\b', 'buses', e, flags=re.I)
        if re.match(r'^I like to oof, oof, oof,', e, re.I):
            e = 'I like to oot, oot, oot, oopples and ba-noo-noos.'
        e = re.sub(r'^Seven, forty-eight, forty-nine', 'Forty-seven, forty-eight, forty-nine', e)
        e = re.sub(r'^41, 42, 43, 44, 45, 46, 46[, .]*$', '41, 42, 43, 44, 45, 46.', e)
        if 'ten boards leaping' in e or 'six quiesce laying' in e or 'maids of milking' in e:
            e = (e.replace('ten boards leaping', 'ten lords a-leaping')
                 .replace('eight maids of milking', 'eight maids a-milking')
                 .replace('seven swans of swimming', 'seven swans a-swimming')
                 .replace('six quiesce laying', 'six geese a-laying'))
        e = e.replace('The ensko marching six by six', 'The ants go marching six by six')
        e = english_edits.get(key(e), e)
        yield a, b, e, z


def split_timed_lines(rows, breaks):
    for a, b, en, zh in rows:
        split = breaks.get(str(a))
        # Edits to the underlying lyric must invalidate old word alignments.
        if split and key(en) == key(' '.join(s[1] for s in split)):
            starts = [s[0] for s in split]
            if starts[0] == a and all(x < y for x, y in pairwise([*starts, b])):
                for (start, english, chinese), end in zip(split, [*starts[1:], b]):
                    yield start, end, english, chinese
                continue
        yield a, b, en, zh


def first_track(paths, duration=None):
    for path in paths:
        if path.is_file():
            lines = read_track(path)
            if lines and (not duration or max(row[1] for row in lines) <= duration + 3500):
                return lines
    return []


def take_sources(folder, duration):
    archive = folder / '原始附件'
    bilingual = folder / '中英双语.en-zh-Hans.vtt'
    local = read_track(bilingual, bilingual=True) if bilingual.exists() else []
    en = first_track([archive / x for x in ('人工.en.vtt', '人工.en.json3', '人工.en.srt', '人工.en-US.vtt')]
                     + sorted(archive.glob('人工.en-*.vtt'))
                     + [folder / x for x in ('来源字幕.manual.en.vtt', '人工字幕.en.vtt')], duration)
    zh = first_track([archive / x for x in ('人工.zh-Hans.vtt', '人工.zh-CN.vtt', '人工.zh.vtt',
                                            '人工.zh-Hans.json3', '人工.zh.json3', '人工.zh-TW.vtt', '人工.zh-TW.json3',
                                            '人工.zh-HK.vtt', '人工.zh-HK.json3')]
                     + [folder / x for x in ('来源字幕.manual.zh-Hans.vtt', '来源字幕.manual.zh.vtt',
                                             '来源字幕.manual.zh-TW.vtt')], duration)
    # Some short, user-submitted English tracks contain only "(music)" or a foreign subtitle.
    en = [(a, b, e) for a, b, e in en if e and b > a and is_lyric(e)]
    # This publisher-labelled English file contains an unrelated advertising transcript.
    if folder.name.endswith('[IbkSoGMpZVg]'):
        en = []
    if not any(re.search(r'[a-zA-Z]{2,}\s+[a-zA-Z]{2,}', e) for _, _, e in en):
        en = []
    return local, en, {(a, b): text for a, b, text in zh}


def translate(archive, texts):
    if not texts:
        return {}
    work = archive / '.工作区'
    command = [work / '字幕环境/bin/python', archive / '工具/local_captions.py', '--translate']
    request = dict(model=str(work / '字幕模型/translate-en_zh-1_9'), texts=texts)
    result = json.loads(subprocess.check_output(command, input=json.dumps(request).encode()))
    if len(result) != len(texts) or not all(result):
        raise ValueError('Offline translation returned missing lines')
    return dict(zip(texts, result))


def active_singles(catalog, review):
    source = "console.log(JSON.stringify(require('./miniprogram/data/sss-snapshot')))"
    snapshot = json.loads(subprocess.check_output(['node', '-e', source], cwd=ROOT))
    ids = {r[0] for r in snapshot if r[3] == 'single'}
    if not ids or len(ids) != len(snapshot):
        raise ValueError('Player snapshot must contain unique singles only')
    if catalog:
        feed = json.loads(catalog.read_text())
        works = feed['works']
        if feed['schema_version'] != 1 or feed['count'] != len(works) or len(works) != len(ids) or {w['work_id'] for w in works} != ids:
            raise ValueError('Paired production catalog differs from player snapshot')
    if review:
        with review.open(encoding='utf-8-sig') as source:
            singles = {r['work_id'] for r in csv.DictReader(source, delimiter='\t') if r['song_type'] == 'single'}
        if ids != singles:
            raise ValueError('Single-song audit differs from player snapshot')
    return ids


def prepare_sss(archive, ids):
    folders = {folder.name[-12:-1]: folder for folder in (archive / '资料/作品').glob('*/*')
               if folder.name[-12:-1] in ids}
    if set(folders) != ids:
        raise ValueError(f'Missing work directories: {sorted(ids - set(folders))}')
    catalog_js = (archive / 'catalog.js').read_text()
    catalog = json.loads(catalog_js[catalog_js.index('{'):catalog_js.rindex('}') + 1])
    flagged = {i['id'] for i in catalog['items'] if i.get('captionCoverage', {}).get('partial')}
    durations = {i['id']: round(i['duration'] * 1000) for i in catalog['items'] if i.get('duration')}
    # An opening or closing instrumental is common. Spare the tracks whose complete
    # sung text was independently matched against a same-recording publisher source.
    confirmed = {'BIxxw06YhlE', 'GzrjwOQpAl0', 'KOVSMgY5MCg', '1pCFfkqmU2A',
                 'Fotkt0dPra0', '3noL0nBOD4M', '3zm5JMGIsRU', '8I9gz-5_h60', '7RtvvSyHd_8',
                 'On7awTERpuI', 'ddDN30evKPc', '7jS9ObvOrZQ', 'OKbpLQp509Y',
                 'OWip7yvXukI', 'c3v0rJqyCTM', '6916kVhbEZw', '7vPzg7VLUsY',
                 'vD98OvvDNEs', 'yCjJyiqpAuU', 'Po32PQoPcMI', 'ug1pI-Ephns',
                 'FSZ9Wy0o4ww', 'Dj4W819wIIE', 'veZlIX6d63Y', 'loINl3Ln6Ck',
                 'RlG-QEwnLD8', 'frDB0McZYmc', '3PcmHSPVlKY', '_K_7yDfi5og',
                 'QZC5x0_EXYM', 'XaJSlYMFHyQ', 'e-N0De24Hms', 'VNzRAjbs204',
                 'OacrlJurTNg', '3kDsNuPpK_g', 'dVkPWDixDhs', 'dRYSYAnQTuA'}
    # These complete classroom recordings have reviewed song and spoken cues.
    classroom_edits = {'FejjRyuOcYw', 'nrrA9j51tQ0'}
    confirmed.update(classroom_edits)
    confirmed.update(PROMOTIONAL_OUTRO)
    singles = archive / '网易云音乐发布材料/431首歌曲与歌词填写清单.csv'
    if singles.is_file():
        with singles.open(encoding='utf-8-sig') as source:
            confirmed.update(r['作品ID'] for r in csv.DictReader(source)
                             if '全轨人工字幕与官网全文词序及重复次数一致' in r['与本版录音的核对说明'])
    reviewed_zh = json.loads((OVERRIDES.parent / 'nursery-lyrics-zh.json').read_text())
    editorial = OVERRIDES.parent / 'nursery-reviewed-phrases.json'
    reviewed_zh.update({key(e): z for e, z in json.loads(editorial.read_text()).items()})
    english_edits = json.loads((OVERRIDES.parent / 'nursery-lyrics-en.json').read_text())
    fallback = json.loads((OVERRIDES.parent / 'nursery-lyrics-unpaired-translations.json').read_text())
    breaks = json.loads((OVERRIDES.parent / 'nursery-lyrics-word-breaks.json').read_text())
    work = {i: take_sources(folders[i], durations.get(i)) for i in sorted(ids)}
    # Only reuse a translation for the same English words. Prefer the same recording.
    memory = {key(e): z for local, _, _ in work.values() for _, _, e, z in local if e and z}
    missing = sorted({e for _, published, zh in work.values() for a, b, e in published
                      if (a, b) not in zh and key(e) not in memory and key(e) not in reviewed_zh and e not in fallback})
    translations = translate(archive, missing)
    tracks = {}
    partial = set()
    used_publisher = 0
    for id, (local, published, zh) in work.items():
        if published:
            same_recording = {key(e): z for _, _, e, z in local}
            verified = [(a, b, e, zh.get((a, b)) or same_recording.get(key(e)) or
                         memory.get(key(e)) or reviewed_zh.get(key(e)) or fallback.get(e) or translations[e])
                        for a, b, e in published]
            # Long compilations sometimes have official lyrics for the first song only.
            # Keep archive cues for genuinely uncovered regions, never overlap two transcripts.
            official = sorted(verified)
            starts = [row[0] for row in official]
            supplementary = []
            for a, b, e, z in local:
                previous = bisect.bisect_left(starts, b) - 1
                if previous < 0 or official[previous][1] <= a:
                    if is_lyric(e):
                        supplementary.append((a, b, e, z))
            rows = official + supplementary
            used_publisher += 1
        else:
            rows = [line for line in local if is_lyric(line[2])]
        edits = OVERRIDES / (id + '.json')
        if id in classroom_edits or edits.is_file():
            rows = json.loads(edits.read_text())
        additions = OVERRIDES / (id + '.additional.json')
        if additions.is_file():
            # Cross-recording additions have been aligned against this exact recording.
            # Keep its original language and timing wherever it already has a cue.
            for a, b, e, z in json.loads(additions.read_text()):
                if all(b <= start or end <= a for start, end, *_ in rows):
                    rows.append((a, b, e, z))
        if id in classroom_edits or id in {'cFwWLLbHC1g', 'BIxxw06YhlE', 'frDB0McZYmc', 'RlG-QEwnLD8',
                  'BcxMAA32nbM', 'H5uQuQ06SVM', 'mOZiy3EnH8Y', 'dVkPWDixDhs', 'dRYSYAnQTuA'}:
            # These complete tracks were timed and translated for this performance.
            rows = [row for row in rows if is_lyric(row[2])]
        else:
            rows = [(a, b, *scat_lyric(e, count_translation(e) or reviewed_zh.get(key(e), z)))
                    for a, b, e, z in lyric_text(split_timed_lines(rows, breaks.get(id, {})), id, english_edits)]
        duration = durations.get(id)
        if duration:
            rows = [(a, min(b, duration), e, z) for a, b, e, z in rows if a < duration]
        tracks[id] = normalize(rows)
        for previous, line, following in zip(tracks[id], tracks[id][1:], tracks[id][2:]):
            # The isolated "I" in "I / love / you" is a pronoun. In an alphabet
            # or BINGO spelling sequence, two neighboring letter cues identify it.
            if line[2] == 'I' and all(re.fullmatch(r'[A-Z]|Boo', r[2].strip('.,!?'))
                                      for r in (previous, following)):
                line[3] = '字母 I。'
        # The archive calls out recordings with only confirmed excerpts. Sparse puppet
        # and classroom transcripts also cover only fragments of the actual singing.
        lines = tracks[id]
        if not lines:
            raise ValueError(f'{id} has no lyric timeline')
        duration = durations.get(id, lines[-1][1])
        # Expose appreciable uncaptioned sections even when the archive supplied
        # an otherwise healthy subtitle file for a multi-song recording.
        gap_limit = max(75000, min(180000, duration * 0.2))
        long_gap = (lines[0][0] > max(40000, duration * 0.16)
                    or duration - lines[-1][1] > max(30000, min(120000, duration * 0.16))
                    or any(b[0] - a[1] > gap_limit for a, b in pairwise(lines)))
        if id not in confirmed and (long_gap or (id in flagged and (not published or id == '7jS9ObvOrZQ'))):
            partial.add(id)
    print(f'{len(tracks)} SSS works, {used_publisher} with publisher English, {len(partial)} partial')
    return tracks, partial


def normalize(rows):
    ordered = []
    for a, b, e, z in sorted(rows):
        if b <= a or a < 0 or not (e or z):
            continue
        if ordered and ordered[-1][0] == a:
            prior = ordered[-1]
            prior[1] = max(b, prior[1])
            if (e and key(e) == key(prior[2])) or (not e and key(z) == key(prior[3])):
                continue
            for i, text in ((2, e), (3, z)):
                if text and text != prior[i]:
                    prior[i] = ' / '.join(filter(None, [prior[i], text]))
        else:
            if ordered:
                ordered[-1][1] = min(ordered[-1][1], a)
            ordered.append([a, b, e, z])
    return ordered


def original_lyrics(cache):
    script = "process.stdout.write(JSON.stringify(require('./miniprogram/data/nursery-songs').SONGS))"
    songs = json.loads(subprocess.check_output(['node', '-e', script], cwd=ROOT))
    archived = json.loads((OVERRIDES.parent / 'nursery-lyrics-original-lrc.json').read_text())
    tracks = {}
    for song in songs:
        id = song['id']
        file = cache / (id + '.json')
        if file.is_file():
            lrc = json.loads(file.read_bytes())['lrc']['lyric']
        elif id in archived:
            lrc = archived[id]
        else:
            with urlopen(f'https://music.163.com/api/song/lyric?id={id}&lv=-1&tv=-1', timeout=25) as response:
                body = response.read()
                lrc = json.loads(body)['lrc']['lyric']
                file.write_bytes(body)
        rows = []
        boundaries = set()
        for line in lrc.splitlines():
            tags = re.findall(r'\[(\d+):(\d+(?:\.\d+)?)\]', line)
            text = re.sub(r'^\s*(?:\[[^]]+\])+', '', line).strip()
            stamps = [round((int(m) * 60 + float(s)) * 1000) for m, s in tags]
            boundaries.update(stamps)
            if not tags or not text or CREDITS.search(text):
                continue
            if text in LRC_TITLE_CARDS.get(id, ()):
                continue
            en, zh = '', text
            if id == '2082153088':
                en = text
                zh = {'Now you see': '现在你知道啦', 'I can say my ABC': '我会念英文字母啦'}.get(text, '字母 ' + text)
            elif id == '2082151352':
                en = ('Happy birthday to you' if text == '祝你生日快乐' else text)
                zh = '生日快乐，生日快乐' if text == 'Happy Birthday Happy Birthday' else '祝你生日快乐'
            for start in stamps:
                rows.append([start, round(song['duration'] * 1000), en, zh])
        ordered = sorted(boundaries)
        for row in rows:
            index = bisect.bisect_right(ordered, row[0])
            if index < len(ordered):
                row[1] = min(row[1], ordered[index])
        tracks[id] = normalize(rows)
        if len(tracks[id]) < 2:
            raise ValueError(f'Missing timed LRC for {id}')
    return tracks


def write_pack(path, tracks, partial):
    phrases = {}
    timelines = {}
    for id, rows in sorted(tracks.items()):
        offsets = []
        for a, b, en, zh in rows:
            idx = phrases.setdefault((en, zh), len(phrases))
            offsets.extend((a, b, idx))
        timelines[id] = offsets
    def compact(value):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    # Break at phrase / work boundaries so the generated source stays inspectable.
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False, encoding='utf-8') as out:
        out.write('// Generated by scripts/prepare-nursery-lyrics.py. Times in milliseconds.\n')
        out.write('module.exports = {phrases:[\n')
        out.write(',\n'.join(compact(row) for row in phrases))
        out.write('\n],tracks:{\n')
        out.write(',\n'.join(compact(id) + ':' + compact(offsets) for id, offsets in timelines.items()))
        out.write('\n},partial:' + compact(sorted(set(tracks) & partial)) + '};\n')
    pending = Path(out.name)
    try:
        if pending.stat().st_size >= 2 * 1024 * 1024:
            raise ValueError(f'{path} exceeds subpackage size limit')
        pending.chmod(0o644)
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
    print(f'{path.parent.name}/{path.name}: {len(tracks)} tracks, {path.stat().st_size} bytes')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', required=True, type=Path)
    parser.add_argument('--catalog', type=Path)
    parser.add_argument('--review', type=Path)
    parser.add_argument('--lrc-cache', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        cache = args.lrc_cache or Path(tmp)
        cache.mkdir(parents=True, exist_ok=True)
        originals = original_lyrics(cache)
        sss, partial = prepare_sss(args.archive, active_singles(args.catalog, args.review))
        write_pack(APP / 'nursery/original-lyrics.js', originals, set())
        for k, suffix in enumerate('abcd'):
            shard = {id: rows for id, rows in sss.items() if sum(map(ord, id)) % 4 == k}
            write_pack(APP / f'nursery-lyrics-{suffix}/data.js', shard, partial)


if __name__ == '__main__':
    main()
