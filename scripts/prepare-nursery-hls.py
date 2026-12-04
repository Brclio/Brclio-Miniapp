#!/usr/bin/env python3
"""Remux the 22 long-loading singles' verified compatibility MP4s to static HLS VOD."""
import argparse
import concurrent.futures
import fcntl
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

root = Path(__file__).resolve().parents[1]
assets = root / 'artifacts/nursery-compatible'
stage = assets / 'hls-production'
reports = assets / 'hls-records'
table = root / 'web/nursery-hls-files.json'


def sha(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def write_json(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    tmp.replace(path)


def stream_payloads(path):
    # Normalize container framing (Annex B and ADTS) to compare the actual encoded picture and sound.
    return subprocess.check_output([
        'ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy',
        '-bsf:v', 'h264_mp4toannexb,filter_units=remove_types=6|7|8|9', '-bsf:a', 'aac_adtstoasc',
        '-f', 'streamhash', '-hash', 'sha256', '-'
    ], text=True).strip()


def keyframe(path):
    first = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-map', '0:v:0',
                                     '-frames:v', '1', '-c', 'copy', '-f', 'h264', '-'])
    units = [match[1][0] & 31 for match in re.finditer(rb'\x00\x00\x01(.)', first, re.DOTALL)]
    first_picture = next((pos for pos, kind in enumerate(units) if 1 <= kind <= 5), None)
    return first_picture is not None and units[first_picture] == 5 and {7, 8}.issubset(units[:first_picture])


def prepare(work):
    record = json.loads((assets / 'records' / (work + '.json')).read_text())
    source = assets / 'media' / (work + '.mp4')
    if (record['work_id'] != work or record['videoCodec'] != 'h264' or record['audioCodec'] != 'aac' or
            source.stat().st_size != record['bytes'] or sha(source) != record['sha256']):
        raise ValueError(f'{work}: unverified compatibility MP4')
    final = stage / work
    receipt = reports / (work + '.json')
    if receipt.exists() and final.is_dir():
        prior = json.loads(receipt.read_text())
        if (prior['inputSha256'] == record['sha256'] and sha(final / 'index.m3u8') == prior['playlistSha256'] and
                all((final / f'{i:05}.ts').is_file() and sha(final / f'{i:05}.ts') == s['sha256']
                    for i, s in enumerate(prior['segments']))):
            return prior
    with tempfile.TemporaryDirectory(prefix='build-' + work + '-', dir=reports) as temp:
        build = Path(temp) / work
        build.mkdir()
        playlist = build / 'index.m3u8'
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(source), '-map', '0:v:0', '-map', '0:a:0',
                        '-c', 'copy', '-f', 'hls', '-hls_segment_type', 'mpegts', '-hls_time', '6',
                        '-hls_list_size', '0', '-hls_playlist_type', 'vod', '-hls_segment_filename',
                        str(build / '%05d.ts'), str(playlist)], check=True)
        lines = playlist.read_text().splitlines()
        times = [float(line.partition(':')[2].rstrip(',')) for line in lines if line.startswith('#EXTINF:')]
        files = [line for line in lines if line and not line.startswith('#')]
        if (not files or files != [f'{n:05}.ts' for n in range(len(files))] or len(times) != len(files) or
                '#EXT-X-VERSION:3' not in lines or lines[-1:] != ['#EXT-X-ENDLIST'] or
                abs(sum(times) - record['duration']) > .15):
            raise ValueError(f'{work}: incomplete HLS')
        segments = []
        for filename, duration in zip(files, times):
            f = build / filename
            if not 0 < f.stat().st_size < 25 * 1024 * 1024 or duration <= 0 or not keyframe(f):
                raise ValueError(f'{work}/{filename}: invalid size, duration or initial keyframe')
            segments.append({'bytes': f.stat().st_size, 'duration': duration, 'sha256': sha(f)})
        payloads = stream_payloads(source)
        if stream_payloads(playlist) != payloads:
            raise ValueError(f'{work}: audio or video packets changed during remux')
        result = {'id': work, 'inputSha256': record['sha256'], 'playlistSha256': sha(playlist),
                  'duration': sum(times), 'streamHashes': payloads.splitlines(), 'segments': segments}
        if final.exists():
            shutil.rmtree(final)
        build.replace(final)
        write_json(receipt, result)
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--wait', action='store_true', help='Wait for the compatibility encoder to publish missing source records')
    parser.add_argument('--deploy', action='store_true', help='Publish the fully verified static directory to the nursery-streams-v1 preview branch')
    parser.add_argument('--workers', type=int, default=2)
    args = parser.parse_args()
    ids = json.loads(subprocess.check_output(['node', '-p', "JSON.stringify(require('./miniprogram/data/sss-streams'))"], cwd=root))
    if len(ids) != len(set(ids)) or len(ids) != 22 or any(not re.fullmatch(r'[\w-]{11}', i, re.ASCII) for i in ids):
        raise ValueError('Expected the 22 nominated singles')
    reports.mkdir(parents=True, exist_ok=True)
    stage.mkdir(parents=True, exist_ok=True)
    results = {}
    while len(results) < len(ids):
        ready = [i for i in ids if i not in results and (assets / 'records' / (i + '.json')).is_file()]
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as workers:
            for result in workers.map(prepare, ready):
                results[result['id']] = result
                print(f"{len(results)}/{len(ids)} {result['id']} {len(result['segments'])} segments", flush=True)
        if len(results) < len(ids):
            if not args.wait:
                raise SystemExit('Pending verified compatibility MP4s: ' + ', '.join(i for i in ids if i not in results))
            time.sleep(8)
    if {x.name for x in stage.iterdir() if x.is_dir()} != set(ids):
        raise ValueError('Unexpected directory in HLS staging output')
    # Pages wildcard matching allows one splat. Each work gets its own compact MIME rules.
    headers = []
    for i in ids:
        headers.extend([f'/{i}/*', '  Access-Control-Allow-Origin: *', '  Cache-Control: public, max-age=86400',
                        '  X-Content-Type-Options: nosniff', f'/{i}/index.m3u8', '  Content-Type: application/vnd.apple.mpegurl',
                        f'/{i}/*.ts', '  Content-Type: video/mp2t'])
    (stage / '_headers').write_text('\n'.join(headers) + '\n')
    write_json(table, {i: [s['bytes'] for s in results[i]['segments']] for i in ids})
    print(f'Wrote {table} and {sum(len(v["segments"]) for v in results.values())} verified segments.', flush=True)
    if args.deploy:
        # A clean working directory prevents Wrangler from automatically importing the main site's Functions.
        with tempfile.TemporaryDirectory(prefix='nursery-streams-deploy-') as clean:
            subprocess.run([str(root / 'node_modules/.bin/wrangler'), 'pages', 'deploy', str(stage),
                            '--project-name', 'brclio-miniapp-wechat', '--branch', 'nursery-streams-v1',
                            '--commit-hash', subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip(),
                            '--commit-dirty=true'], cwd=clean, check=True)


if __name__ == '__main__':
    reports.mkdir(parents=True, exist_ok=True)
    with (reports / 'prepare.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        main()
