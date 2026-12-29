"""Private OpenSubsonic client. Only the native engine handles the server key."""
import base64
from concurrent.futures import ThreadPoolExecutor, TimeoutError
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
from urllib.parse import urlsplit

import requests

import offline

ID = re.compile(r'[A-Za-z0-9_-]{1,96}\Z')
FORMATS = ('flac', 'mp3', 'm4a', 'ogg', 'opus', 'webm', 'wav')
CONNECTION = 'Could not reach Navidrome. Check the server address and API key.'


def root():
    return Path(os.environ['UNDERTONE_DOWNLOAD_DIR'])


# Only the Android bridge can set this process-local session. Never write it
# into navidrome.json or send it to a user-configured Subsonic host.
ACCOUNT_API = 'https://undertone-accounts.skyblock-native-250w.workers.dev/v1/navidrome/'
_account = None


def set_account_session(token):
    global _account
    _account = {'session': token} if re.fullmatch('[a-f0-9]{64}', token) else None
    return _account is not None


def manual_settings():
    directory = os.environ.get('UNDERTONE_DOWNLOAD_DIR')
    if not directory:
        return None
    try:
        config = json.loads((root().parent / 'navidrome.json').read_text())
        if config.get('server') and config.get('key'):
            return {'server': config['server'], 'key': config['key']}
    except (OSError, ValueError, AttributeError):
        pass


def settings():
    return manual_settings() or _account


def post(config, method, timeout=(3, 5), **params):
    if 'session' in config:
        if config is not _account:
            raise ValueError(CONNECTION)
        return requests.post(ACCOUNT_API + method, headers={'Authorization': 'Bearer ' + config['session']},
                             data=params, stream=True, timeout=timeout, allow_redirects=False)
    return requests.post(config['server'] + '/rest/' + method + '.view',
                         data=dict(params, apiKey=config['key'], v='1.16.1', c='Undertone', f='json'),
                         stream=True, timeout=timeout, allow_redirects=False)


def call(config, method, **params):
    # Form POST keeps the key out of artwork, stream URLs, queues and logs.
    try:
        with post(config, method, **params) as response:
            if response.status_code != 200:
                raise ValueError(CONNECTION)
            body = bytearray()
            for chunk in response.iter_content(65536):
                body.extend(chunk)
                if len(body) > 4 * 1024 * 1024:
                    raise ValueError(CONNECTION)
            result = json.loads(body)['subsonic-response']
            if result.get('status') == 'ok':
                return result
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
        pass
    raise ValueError(CONNECTION)


def configure(args):
    path = root().parent / 'navidrome.json'
    if args.get('disconnect'):
        path.unlink(missing_ok=True)
    if args.get('connect'):
        server = str(args.get('server') or '').strip().rstrip('/')
        parsed = urlsplit(server)
        if (not parsed.hostname or parsed.query or parsed.fragment or parsed.username is not None
                or '\\' in server or len(server) > 500 or
                not (parsed.scheme == 'https' or parsed.scheme == 'http'
                     and parsed.hostname in ('localhost', '127.0.0.1', '::1'))):
            raise ValueError('Use an HTTPS server URL or localhost.')
        config = {'server': server, 'key': str(args.get('key') or '').strip()}
        if not config['key'] or len(config['key']) > 256:
            raise ValueError(CONNECTION)
        call(config, 'ping')
        from lyrics import atomic_write
        atomic_write(path, config)
    config = manual_settings()
    return {'server': config['server'] if config else ''}


def songs(config, query):
    data = call(config, 'search3', query=query, artistCount=0, albumCount=0, songCount=60)
    for row in (data.get('searchResult3') or {}).get('song') or []:
        ident = str(row.get('id') or '')
        if not ID.fullmatch(ident) or not row.get('title') or row.get('isDir'):
            continue
        artist = row.get('artist') or 'Unknown artist'
        isrc = row.get('isrc') or ''
        yield dict(id='navidrome:' + ident, source='navidrome', kind='song', remoteId=ident,
                   title=row['title'], artist=artist, artists=[dict(id='', name=artist)],
                   album=dict(id='', title=row.get('album') or ''), artwork='',
                   explicit=row.get('explicitStatus') == 'explicit',
                   duration=int(row.get('duration') or 0), isrc=isrc[0] if isinstance(isrc, list) else isrc)


def normalized(text):
    return ' '.join(re.findall(r'\w+', str(text).casefold()))


def match(config, track):
    title = normalized(track.get('title') or '')
    artist = normalized(track.get('artist') or '')
    if not title or not artist:
        return
    for song in songs(config, track['title'][:240]):
        if song['isrc'] and track.get('isrc'):
            if song['isrc'].casefold() == track['isrc'].casefold():
                return song
            continue
        if (normalized(song['title']) == title and normalized(song['artist']) == artist
                and song['duration'] and track.get('duration')
                and abs(song['duration'] - float(track['duration'])) <= 2
                and (not track.get('explicit') or song['explicit'])):
            return song


def audio(config, ident, save=False, metadata=None):
    if not ID.fullmatch(ident):
        raise ValueError('Invalid Navidrome track.')
    if existing := offline.find_download(root(), ident, 'navidrome'):
        return existing
    # Stage authenticated audio privately for native seeking and playback. Only
    # explicit downloads go into the offline library. Keep a small playback cache.
    identity = config['session'] if 'session' in config else config['server'] + config['key']
    scope = hashlib.sha256(identity.encode()).hexdigest()[:20]
    cache = root() / '.server-cache' / scope
    cache.mkdir(parents=True, exist_ok=True)
    if not save:
        if cached := offline.find_download(cache, ident, 'navidrome'):
            return cached
    directory = root() if save else cache
    method = 'download' if save else 'stream'
    partial = None
    try:
        with post(config, method, timeout=(4, 20), id=ident, format='raw') as response:
            if response.status_code != 200:
                raise ValueError(CONNECTION)
            limit = min(offline.MAX_AUDIO, shutil.disk_usage(directory).free - offline.RESERVE)
            expected = int(response.headers.get('Content-Length') or 0)
            if expected > limit:
                raise ValueError('Not enough space or track too large.')
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
                partial = Path(out.name)
                for chunk in response.iter_content(131072):
                    if out.tell() + len(chunk) > limit:
                        raise ValueError('Not enough space or track too large.')
                    out.write(chunk)
                size = out.tell()
            if size < 9 or (expected and size != expected):
                raise ValueError(CONNECTION)
            with partial.open('rb') as stream:
                header = stream.read(16)
            ext = next((ext for ext in FORMATS if offline.valid_header(header, '.' + ext)), None)
            if not ext:
                raise ValueError('Unsupported Navidrome audio format.')
            dest = directory / ('nav-' + ident + '.' + ext)
            if save and metadata:
                from audio_tags import embed
                embed(partial, metadata, lambda: cover(ident, config))
                size = partial.stat().st_size
                if size > limit:
                    raise ValueError('Not enough space or track too large.')
            partial.replace(dest)
        if not save:
            # Concurrent playback and preloading can both finish in this directory.
            try:
                stale = sorted(cache.glob('nav-*'), key=lambda p: p.stat().st_mtime, reverse=True)[4:]
            except OSError:
                stale = []
            for old in stale:
                try:
                    old.unlink(missing_ok=True)
                except OSError:
                    pass
        return {'nativePath': str(dest), 'bytes': size}
    except (requests.RequestException, OSError):
        raise ValueError(CONNECTION) from None
    finally:
        if partial:
            partial.unlink(missing_ok=True)


def cover(ident, config=None):
    config = config or settings()
    if not config or not ID.fullmatch(ident):
        return None
    with post(config, 'getCoverArt', id=ident, size=480) as response:
        mime = response.headers.get('Content-Type', '').split(';')[0]
        if response.status_code == 200 and mime in ('image/jpeg', 'image/png', 'image/webp'):
            data = response.raw.read(384001)
            if len(data) <= 384000:
                return 'data:' + mime + ';base64,' + base64.b64encode(data).decode('ascii')


# Bound optional catalog matches without interrupting explicit server playback.
# Limit concurrent staging; never leave an unbounded queue of skipped tracks.
_preferences = ThreadPoolExecutor(max_workers=2, thread_name_prefix='server-match')


def prefer(track, budget=1.2):
    if not settings():
        return None
    job = _preferences.submit(resolve, track)
    try:
        return job.result(timeout=budget)
    except TimeoutError:
        job.cancel()
        return None


def resolve(track):
    config = settings()
    direct = track.get('source') == 'navidrome'
    if config:
        try:
            song = track if direct else match(config, track)
            if song:
                file = audio(config, song['remoteId'])
                return dict(url=file['nativePath'], offline=True, duration=song.get('duration'))
        except (ValueError, KeyError, TypeError, AttributeError, OSError):
            if direct:
                raise ValueError(CONNECTION) from None
    if direct:
        raise ValueError('Connect Navidrome in Playback settings.')
    return None
