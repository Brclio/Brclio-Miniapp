#!/usr/bin/env python3
"""Make seekable H.264/AAC copies of the 431 catalogued originals without changing them."""
import argparse
from array import array
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
from datetime import datetime, timezone
import fcntl
from fractions import Fraction
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1]
PROFILE = 'wechat-playback-v1'
PRESETS = ('h264_videotoolbox', 'libx264')


def run(args):
    result = subprocess.run(args, capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors='replace')[-2000:] or f'{args[0]} failed')
    return result.stdout


def probe(path):
    return json.loads(run(['ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', str(path)]))


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as temp:
        json.dump(data, temp, ensure_ascii=False, indent=2)
        temp.write('\n')
    try:
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def catalogued_files(source_root, catalog):
    data = json.loads(catalog.read_text())
    works = data['works']
    if data['count'] != 431 or len(works) != 431 or len({w['work_id'] for w in works}) != 431:
        raise ValueError('Expected 431 unique work IDs')
    paths = {}
    with (source_root / '部署清单' / '音视频链接.csv').open(encoding='utf-8-sig') as index:
        for row in csv.DictReader(index):
            if row['媒体类型'] == '视频':
                query = parse_qs(urlsplit(row['对应作品的官方 YouTube 页面']).query)
                if query.get('v'):
                    paths[query['v'][0]] = source_root / row['本地相对路径']
    for w in works:
        key, item = w['work_id'], w['video']
        if not re.fullmatch(r'[\w-]{11}', key, re.ASCII) or not re.fullmatch('[a-f0-9]{64}', item['sha256']):
            raise ValueError('Invalid media identity')
        if paths[key].stat().st_size != item['bytes']:
            raise ValueError(f'{key} source length differs from the catalog')
    return works, paths


def streams(meta):
    return (next(s for s in meta['streams'] if s['codec_type'] == kind) for kind in ('video', 'audio'))


def encoding_settings(meta, size):
    video, audio = streams(meta)
    fps = min(30.0, float(Fraction(video['avg_frame_rate'] or video['r_frame_rate'])))
    width, height = video['width'], video['height']
    ratio = min(1.0, 1280 / width, 720 / height)
    pixels = width * height * ratio ** 2
    duration = float(meta['format']['duration'])
    source_rate = float(video.get('bit_rate') or (8 * size / duration - float(audio.get('bit_rate') or 128000)))
    estimate = source_rate * ratio ** 1.1 * (1.65 if video['codec_name'] in ('av1', 'vp9') else 1.1)
    rate = int(min(1450000, max(190000, min(max(estimate, pixels * .68), max(350000, pixels * 1.75)))) / 1000)
    return fps, rate, duration


def encode(source, dest, meta, rate, fps, encoder):
    video, audio = streams(meta)
    scale = ("scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:"
             "force_divisible_by=2:reset_sar=1:flags=bicubic")
    if video.get('color_transfer') in ('smpte2084', 'arib-std-b67'):
        raise ValueError('HDR source requires an explicit SDR color transform')
    filters = [scale]
    if float(Fraction(video['avg_frame_rate'])) > 30:
        filters.append('fps=30')
    video_opts = ['-c:v', encoder, '-b:v', f'{rate}k', '-maxrate', f'{round(rate*1.55)}k',
                  '-bufsize', f'{rate*3}k', '-pix_fmt', 'yuv420p', '-profile:v', 'main',
                  '-g', str(max(1, round(2 * fps)))]
    if encoder == 'h264_videotoolbox':
        video_opts += ['-allow_sw', '0']
    else:
        video_opts += ['-preset', 'veryfast', '-threads:v', '3']
    channels = min(2, audio['channels'])
    run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-threads', '3', '-i', str(source),
         '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-filter_threads', '2',
         '-vf', ','.join(filters), *video_opts, '-tag:v', 'avc1', '-c:a', 'aac', '-profile:a', 'aac_low',
         '-b:a', '128k' if channels == 2 else '96k', '-ar', '48000', '-ac', str(channels),
         '-max_interleave_delta', '250000', '-movflags', '+faststart', '-f', 'mp4', str(dest)])


def atom_order(path):
    size = path.stat().st_size
    found = {}
    with path.open('rb') as f:
        offset = 0
        while offset + 8 <= size:
            f.seek(offset)
            length, kind = struct.unpack('>I4s', f.read(8))
            if length == 1:
                length = struct.unpack('>Q', f.read(8))[0]
            if length == 0:
                length = size - offset
            if length < 8 or offset + length > size:
                raise ValueError('Invalid MP4 box length')
            found.setdefault(kind.decode('ascii'), offset)
            offset += length
    if not (found['ftyp'] == 0 and found['moov'] < found['mdat']):
        raise ValueError('Missing faststart metadata')
    return {k: found[k] for k in ('ftyp', 'moov', 'mdat')}


def pcm(path, at):
    raw = run(['ffmpeg', '-nostdin', '-v', 'error', '-ss', f'{at:.3f}', '-i', str(path), '-t', '2.3',
               '-map', '0:a:0', '-vn', '-af', 'lowpass=f=430', '-ac', '1', '-ar', '2000', '-f', 'f32le', '-'])
    samples = array('f')
    samples.frombytes(raw)
    if sys.byteorder != 'little':
        samples.byteswap()
    return samples


def audio_quality(source, dest, duration):
    for fraction in (.43, .68, .23):
        at = max(0, duration * fraction - 1)
        original, output = pcm(source, at), pcm(dest, at)
        n = min(len(original), len(output))
        margin = min(120, n // 8)
        ref = original[margin:n - margin:2]
        energy = sum(x*x for x in ref)
        if not ref or energy / len(ref) < .00001:
            continue
        scores = []
        for shift in range(-margin, margin + 1):
            sample = output[margin + shift:n - margin + shift:2]
            other_energy = sum(y*y for y in sample)
            if other_energy:
                corr = sum(x*y for x, y in zip(ref, sample)) / math.sqrt(energy * other_energy)
                scores.append((corr, shift, math.sqrt(other_energy / energy)))
        if not scores:
            raise ValueError('Encoded audio is silent')
        correlation, shift, gain = max(scores)
        if correlation < .73 or not .60 <= gain <= 1.6:
            raise ValueError(f'Audio differs near {at:.1f}s (correlation={correlation:.3f}, gain={gain:.3f})')
        return {'checkedAt': round(at, 3), 'correlation': round(correlation, 4),
                'offsetMs': shift * .5, 'gainRatio': round(gain, 4)}
    raise ValueError('Could not locate a non-silent audio sample')


def validate(source, dest, original):
    result = probe(dest)
    video, audio = streams(result)
    src_video, _ = streams(original)
    if (len(result['streams']) != 2 or video['codec_name'] != 'h264' or video['pix_fmt'] != 'yuv420p'
            or audio['codec_name'] != 'aac' or audio['profile'] != 'LC'
            or video['width'] > min(1280, src_video['width']) or video['height'] > min(720, src_video['height'])):
        raise ValueError('Unexpected output tracks, color format or dimensions')
    duration = float(result['format']['duration'])
    difference = duration - float(original['format']['duration'])
    av_delta = abs(float(video['duration']) - float(audio['duration']))
    input_video, input_audio = streams(original)
    source_av = abs(float(input_video.get('duration') or duration) - float(input_audio.get('duration') or duration))
    if abs(difference) > .20 or av_delta > max(.20, source_av + .10):
        raise ValueError(f'Output duration mismatch: total {difference:.3f}s, A/V {av_delta:.3f}s')
    positions = atom_order(dest)
    sample = json.loads(run(['ffprobe', '-v', 'error', '-read_intervals', '%+#160', '-show_packets',
                             '-show_entries', 'packet=stream_index,flags', '-of', 'json', str(dest)]))['packets']
    ids = [v['stream_index'] for v in sample]
    vfirst = next(v for v in sample if v['stream_index'] == video['index'])
    if 'K' not in vfirst.get('flags', '') or sum(x != y for x, y in zip(ids, ids[1:])) < 3:
        raise ValueError('First video keyframe or interleaved audio/video packets missing')
    run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(dest), '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'])
    quality = audio_quality(source, dest, duration)
    return {'duration': duration, 'sourceDuration': float(original['format']['duration']), 'durationDelta': round(difference, 5),
            'avDurationDelta': round(av_delta, 5), 'width': video['width'], 'height': video['height'],
            'videoCodec': 'h264', 'pixelFormat': video['pix_fmt'], 'audioCodec': 'aac', 'audioChannels': audio['channels'],
            'audioSampleRate': int(audio['sample_rate']), 'fps': video['avg_frame_rate'], 'boxes': positions,
            'firstFrameDecoded': True, 'interleavedPackets': True, 'audioSample': quality}


def prepare(work, source, output, encoder):
    key, item = work['work_id'], work['video']
    dest = output / 'media' / (key + '.mp4')
    receipt = output / 'records' / (key + '.json')
    with (output / 'locks' / (key + '.lock')).open('a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if receipt.exists() and dest.exists():
            old = json.loads(receipt.read_text())
            if (old['profile'] == PROFILE and old['sourceSha256'] == item['sha256']
                    and old['bytes'] == dest.stat().st_size and old['sha256'] == sha256(dest)):
                return old, True
        if sha256(source) != item['sha256']:
            raise ValueError(f'{key} source SHA-256 differs from the catalog')
        meta = probe(source)
        fps, rate, duration = encoding_settings(meta, item['bytes'])
        if shutil.disk_usage(dest.parent).free < duration * (rate * 1.55 + 128) * 125:
            raise OSError('Insufficient free space for the target bitrate and duration')
        started = time.monotonic()
        with tempfile.NamedTemporaryFile(suffix='.mp4', prefix=f'.{key}-', dir=dest.parent, delete=False) as f:
            temp = Path(f.name)
        try:
            encode(source, temp, meta, rate, fps, encoder)
            quality = validate(source, temp, meta)
            row = {'work_id': key, 'profile': PROFILE, 'file': 'media/' + dest.name, 'sourceSha256': item['sha256'],
                   'sourceBytes': item['bytes'], 'sha256': sha256(temp), 'bytes': temp.stat().st_size, 'encoder': encoder,
                   'targetVideoKbps': rate, **quality, 'elapsedSeconds': round(time.monotonic() - started, 2),
                   'createdUtc': datetime.now(timezone.utc).isoformat(timespec='seconds')}
            os.replace(temp, dest)
            write_json(receipt, row)
            return row, False
        finally:
            temp.unlink(missing_ok=True)


def manifest(output, works):
    with (output / 'locks' / 'manifest.lock').open('a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        entries = []
        for work in works:
            path = output / 'records' / (work['work_id'] + '.json')
            if path.is_file():
                row = json.loads(path.read_text())
                if row['sourceSha256'] == work['video']['sha256'] and (output / row['file']).is_file():
                    entries.append(row)
        write_json(output / 'manifest.json', {'profile': PROFILE, 'expected': len(works), 'count': len(entries), 'items': entries})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root', type=Path, default=ROOT.parent / 'Super Simple Songs')
    parser.add_argument('--catalog', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT / 'artifacts' / 'nursery-compatible')
    parser.add_argument('--encoder', choices=PRESETS, default='h264_videotoolbox' if sys.platform=='darwin' else 'libx264')
    parser.add_argument('--jobs', type=int, default=2)
    parser.add_argument('--redirects', action='store_true', help='Only the 22 source files delivered by release redirects')
    parser.add_argument('--id', action='append', default=[], help='Process one work (repeatable)')
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error('--jobs must be positive')
    works, sources = catalogued_files(args.source_root, args.catalog or args.source_root / '部署清单/单域名精选儿歌/tracks.json')
    by_id = {work['work_id']: work for work in works}
    if set(args.id) - set(by_id):
        parser.error('An --id is not present in the catalog')
    selected = [by_id[key] for key in dict.fromkeys(args.id)] if args.id else list(works)
    if args.redirects:
        selected = [w for w in selected if w['video']['delivery'] == 'github_release_redirect']
    else:
        selected.sort(key=lambda w: w['video']['delivery'] != 'github_release_redirect')
    for directory in ['media', 'records', 'locks']:
        (args.output / directory).mkdir(parents=True, exist_ok=True)
    failed = []
    with ThreadPoolExecutor(args.jobs) as pool:
        runs = {pool.submit(prepare, work, sources[work['work_id']], args.output, args.encoder): work for work in selected}
        for future in as_completed(runs):
            key = runs[future]['work_id']
            try:
                row, skipped = future.result()
                print(f"{key} {'verified existing' if skipped else 'encoded'} {row['width']}x{row['height']} "
                      f"{row['bytes']} bytes in {row['elapsedSeconds']}s", flush=True)
                if not skipped:
                    manifest(args.output, works)
            except Exception as error:
                failed.append(key)
                print(f'FAILED {key}: {error}', file=sys.stderr, flush=True)
    manifest(args.output, works)
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main())
