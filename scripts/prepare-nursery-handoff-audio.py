#!/usr/bin/env python3
"""Extract seekable audio-only M4As from the verified WeChat-compatible video collection."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from importlib import import_module
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

media = import_module('prepare-nursery-compatible')
CHUNK_SIZE = 1024 * 1024


def packet_fingerprint(path):
    # Includes codec configuration, timestamps, lengths, side data and SHA-256 of every AAC packet.
    output = media.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-map', '0:a:0',
                        '-c:a', 'copy', '-f', 'framehash', '-hash', 'sha256', '-'])
    lines = [line for line in output.splitlines() if not line.startswith(b'#software:')]
    count = sum(line.startswith(b'0,') for line in lines)
    if not count:
        raise ValueError(f'{path} has no AAC packets')
    return hashlib.sha256(b'\n'.join(lines)).hexdigest(), count


def extract(work, source_dir, output_dir):
    key = work['work_id']
    source = source_dir / 'media' / (key + '.mp4')
    if source.stat().st_size != work['bytes'] or media.sha256(source) != work['sha256']:
        raise ValueError(f'{key} source does not match the published compatible video')
    with TemporaryDirectory(dir=output_dir.parent.parent) as temp:
        target = Path(temp) / (key + '.m4a')
        media.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(source), '-map', '0:a:0',
                   '-c:a', 'copy', '-map_metadata', '-1', '-map_chapters', '-1',
                   '-fflags', '+bitexact', '-movflags', '+faststart', str(target)])
        streams = media.probe(target)['streams']
        if len(streams) != 1 or streams[0]['codec_type'] != 'audio' or streams[0]['codec_name'] != 'aac':
            raise ValueError(f'{key} output must contain exactly one AAC audio stream')
        duration = float(streams[0]['duration'])
        if not 0 < duration or abs(duration - work['duration']) > 0.12:
            raise ValueError(f'{key} audio duration differs from its paired video')
        boxes = media.atom_order(target)
        digest, packets = packet_fingerprint(target)
        if (digest, packets) != packet_fingerprint(source):
            raise ValueError(f'{key} AAC packets or timeline changed during remux')
        item = {'work_id': key, 'path': f'audio-v1/{target.name}', 'source_sha256': work['sha256'],
                'sha256': media.sha256(target), 'bytes': target.stat().st_size,
                'duration': duration, 'video_duration': work['duration'], 'boxes': boxes,
                'aac_packets': packets, 'packet_fingerprint': digest}
        target.replace(output_dir / target.name)
        return item


def prepare_chunks(output, items, catalog):
    edge = output / 'edge'
    sizes = {}
    for item in items:
        key = item['work_id']
        if key not in catalog or key in sizes or item['path'] != f'audio-v1/{key}.m4a':
            raise ValueError(f'Unexpected soundtrack identity: {key}')
        directory = edge / 'chunks' / key
        directory.mkdir(parents=True, exist_ok=True)
        names = set()
        digest = hashlib.sha256()
        size = 0
        with (output / 'staging' / item['path']).open('rb') as audio:
            while chunk := audio.read(CHUNK_SIZE):
                name = f'{len(names)}.bin'
                names.add(name)
                (directory / name).write_bytes(chunk)
                digest.update(chunk)
                size += len(chunk)
        if set(p.name for p in directory.iterdir()) != names or digest.hexdigest() != item['sha256'] or size != item['bytes']:
            raise ValueError(f'Incorrect soundtrack chunks for {key}')
        sizes[key] = size
    if set(sizes) != set(catalog) or set(p.name for p in (edge / 'chunks').iterdir()) != set(catalog):
        raise ValueError('Incomplete soundtrack chunk catalog')
    (edge / '_headers').write_text('/chunks/*\n  Content-Type: application/octet-stream\n  Cache-Control: public, max-age=31536000, immutable, no-transform\n')
    media.write_json(media.ROOT / 'web/nursery-soundtrack-sizes.json', dict(sorted(sizes.items())))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=media.ROOT / 'artifacts/nursery-compatible')
    parser.add_argument('--output', type=Path, default=media.ROOT / 'artifacts/nursery-handoff-audio-v1')
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--chunks-only', action='store_true', help='Rebuild the edge chunks from the verified M4As')
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error('--jobs must be positive')
    works = json.loads((args.source / 'wechat-playback.json').read_text())['works']
    sizes = json.loads((media.ROOT / 'web/nursery-compatible-files.json').read_text())
    if len(works) != 431 or len(sizes) != 431 or {w['work_id']: w['bytes'] for w in works} != sizes:
        raise ValueError('Expected the complete catalog of 431 paired works')
    if not all(re.fullmatch(r'[A-Za-z0-9_-]{11}', key) for key in sizes):
        raise ValueError('Invalid work ID in the media catalog')
    if args.chunks_only:
        prepare_chunks(args.output, json.loads((args.output / 'manifest.json').read_text())['items'], sizes)
        return
    directory = args.output / 'staging/audio-v1'
    directory.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        jobs = [pool.submit(extract, work, args.source, directory) for work in works]
        items = []
        for index, job in enumerate(jobs, 1):
            items.append(job.result())
            if index % 50 == 0:
                print(f'{index}/{len(works)} verified', flush=True)
    if {file.name for file in directory.iterdir()} != {key + '.m4a' for key in sizes}:
        raise ValueError(f'Unexpected files in {directory}')
    largest = max(items, key=lambda item: item['bytes'])
    report = {'schema_version': 1, 'count': len(items), 'total_bytes': sum(i['bytes'] for i in items),
              'largest_work_id': largest['work_id'], 'largest_bytes': largest['bytes'], 'items': items}
    media.write_json(args.output / 'manifest.json', report)
    prepare_chunks(args.output, items, sizes)
    print(f"Verified {report['count']} M4As, {report['total_bytes']} bytes. Largest {largest['work_id']} ({largest['bytes']} bytes).")


if __name__ == '__main__':
    main()
