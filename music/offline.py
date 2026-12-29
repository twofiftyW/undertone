"""Download a selected recording with verified ranges and an atomic final rename."""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import os
from pathlib import Path
import re
import shutil
import time
import uuid
import requests
import monochrome
import audio_tags

MAX_AUDIO = 512 * 1024 * 1024
RESERVE = 40 * 1024 * 1024
RANGE_SIZE = 4 * 1024 * 1024
DOWNLOAD_BATCH = 3
YOUTUBE_FORMATS = ('m4a', 'mp3', 'ogg', 'opus', 'webm')


def audio_name(name):
    return bool(re.fullmatch(r'(?:\d{17,20}\.flac|nav-[A-Za-z0-9_-]{1,96}\.(?:flac|mp3|m4a|ogg|opus|webm|wav)|youtube-[A-Za-z0-9_-]{11}\.(?:m4a|webm|opus|mp3|ogg))', name))


def valid_header(data, suffix):
    if suffix == '.wav':
        return data.startswith(b'RIFF') and data[8:12] == b'WAVE'
    if suffix == '.flac':
        return data.startswith(b'fLaC')
    if suffix == '.m4a':
        return data[4:8] == b'ftyp'
    if suffix == '.webm':
        return data.startswith(b'\x1aE\xdf\xa3')
    if suffix in {'.ogg', '.opus'}:
        return data.startswith(b'OggS')
    return data.startswith(b'ID3') or data[:1] == b'\xff'


def completed_audio(path):
    if not audio_name(path.name):
        return None
    try:
        if not path.is_file():
            return None
        with path.open('rb') as stream:
            size = os.fstat(stream.fileno()).st_size
            if size > 8 and valid_header(stream.read(16), path.suffix):
                return {'nativePath': str(path), 'bytes': size}
    except OSError:
        # A download can be removed while its metadata is being read.
        pass
    return None


def find_download(root, ident, source):
    if source == 'monochrome' and monochrome.IDENTIFIER.fullmatch(ident):
        return completed_audio(root / (ident + '.flac'))
    if source == 'navidrome':
        import navidrome
        if navidrome.ID.fullmatch(ident):
            for extension in navidrome.FORMATS:
                if entry := completed_audio(root / f'nav-{ident}.{extension}'):
                    return entry
        return None
    if source == 'youtube' and re.fullmatch(r'[A-Za-z0-9_-]{11}', ident):
        for extension in YOUTUBE_FORMATS:
            if entry := completed_audio(root / f'youtube-{ident}.{extension}'):
                return entry
    return None


@lru_cache(maxsize=32)
def album_tracks(album_id):
    album = monochrome.album(album_id)
    if album['id'] != album_id:
        return {}
    return {track['remoteId']: album['title'] for track in album['tracks']}


def download(ident, source='monochrome', metadata=None):
    if metadata is None and (directory := os.environ.get('UNDERTONE_DOWNLOAD_DIR')):
        metadata = audio_tags.saved_tracks(Path(directory).parent).get(f'{source}:{ident}')
    if source == 'navidrome':
        import navidrome
        config = navidrome.settings()
        if not config:
            raise ValueError('Connect Navidrome in Playback settings.')
        return navidrome.audio(config, ident, save=True, metadata=metadata)
    if source == 'monochrome':
        ident = monochrome.identifier(ident, 'track')
    elif source != 'youtube' or not re.fullmatch(r'[A-Za-z0-9_-]{11}', ident):
        raise ValueError('Choose a supported song to download.')
    directory = os.environ.get('UNDERTONE_DOWNLOAD_DIR')
    if not directory:
        raise ValueError('Downloads are available in the installed app.')
    root = Path(directory).resolve()
    root.mkdir(parents=True, exist_ok=True)
    if entry := find_download(root, ident, source):
        return entry
    if source == 'youtube':
        import youtube_audio
        recording = youtube_audio.resolve(ident)
        url = recording['url']
        filename = 'youtube-' + ident + '.' + recording['format']
    else:
        filename = ident + '.flac'
        url = monochrome.stream_url(ident)
    return transfer(root / filename, url, source, metadata)


def transfer(destination, url, source, metadata, *, timeout=540):
    root = destination.parent
    ident = destination.stem.removeprefix('youtube-')
    partial = root / (ident + f'.{uuid.uuid4().hex}.part')
    written = 0
    total = None
    validator = None
    failures = 0
    deadline = time.monotonic() + timeout
    try:
        with partial.open('xb') as output, requests.Session() as session:
            while total is None or written < total:
                if time.monotonic() > deadline:
                    raise ValueError('The download took too long. Try again.')
                end = min(written + RANGE_SIZE - 1, total - 1 if total else MAX_AUDIO - 1)
                headers = {'Range': f'bytes={written}-{end}', 'Accept-Encoding': 'identity'}
                if validator:
                    headers['If-Range'] = validator
                start = written
                try:
                    if source == 'youtube':
                        import youtube_audio
                        request = youtube_audio.open_range(session, url, headers, (6, 15))
                    else:
                        request = session.get(url, headers=headers, stream=True, timeout=(6, 30), allow_redirects=True)
                    with request as response:
                        if source == 'monochrome' and response.status_code == 401:
                            raise ValueError('Monochrome verification expired. Retry downloads to verify again.')
                        if response.status_code in {401, 403, 429}:
                            raise ValueError('This recording is not currently available to download. Please retry later.')
                        response.raise_for_status()
                        expected = int(response.headers.get('Content-Length') or 0)
                        if response.status_code == 206:
                            match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', response.headers.get('Content-Range', ''))
                            if not match or int(match[1]) != start or not start <= int(match[2]) <= end or int(match[2]) >= int(match[3]):
                                raise ValueError('The provider returned an invalid download range. Please retry.')
                            size = int(match[3])
                            expected = int(match[2]) - start + 1
                        elif response.status_code == 200 and start == 0 and expected:
                            size = expected
                        else:
                            raise ValueError('This server did not support continuing the download safely.')
                        if total is not None and total != size:
                            raise ValueError('The recording changed during download. Please retry.')
                        total = size
                        if total > MAX_AUDIO:
                            raise ValueError('This recording is larger than the 512 MB download limit.')
                        if shutil.disk_usage(root).free < total - written + RESERVE:
                            raise ValueError('There isn’t enough free space for this download.')
                        marker = response.headers.get('ETag') or response.headers.get('Last-Modified')
                        if marker and not marker.startswith('W/'):
                            if validator and validator != marker:
                                raise ValueError('The recording changed during download. Please retry.')
                            validator = marker
                        for chunk in response.iter_content(128 * 1024):
                            if not chunk:
                                continue
                            if written == 0 and not valid_header(chunk, destination.suffix):
                                raise ValueError('The provider did not return a supported audio file.')
                            if written + len(chunk) > min(total, start + expected, MAX_AUDIO):
                                raise ValueError('The provider returned an incorrect audio size.')
                            if time.monotonic() > deadline:
                                raise ValueError("The download took too long. Try again.")
                            output.write(chunk)
                            written += len(chunk)
                        if written - start != expected:
                            raise requests.exceptions.ChunkedEncodingError('Incomplete audio range')
                except requests.RequestException:
                    failures += 1
                    if failures > 5:
                        raise ValueError('Couldn’t finish downloading this song. Check your connection and retry.')
                    # Resume at the first byte not already written; never append a
                    # response unless its Content-Range confirms that offset.
                    continue
            output.flush()
            os.fsync(output.fileno())
        if written <= 4 or written != total:
            raise ValueError('The download was interrupted. Please retry.')
        album = (metadata or {}).get('album')
        if isinstance(album, dict) and album.get('id') and not album.get('title'):
            try:
                # Artist shelves can omit album titles. Check both IDs before filling one.
                title = album_tracks(album['id']).get(ident)
                if title:
                    metadata = dict(metadata, album=title)
            except (ValueError, KeyError, TypeError, AttributeError):
                pass
        audio_tags.embed(partial, metadata)
        written = partial.stat().st_size
        if written > MAX_AUDIO:
            raise ValueError('This recording is larger than the 512 MB download limit.')
        partial.replace(destination)
        return {'nativePath': str(destination), 'bytes': written}
    finally:
        partial.unlink(missing_ok=True)


def download_batch(seeds):
    def fetch(seed):
        try:
            return {'file': download(seed['id'], seed['source'], seed.get('metadata'))}
        except (ValueError, OSError) as error:
            return {'reason': str(error)}

    with ThreadPoolExecutor(max_workers=DOWNLOAD_BATCH) as pool:
        return list(pool.map(fetch, seeds))
