"""Musixmatch subtitles and lyrics, with Genius song matching."""
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time
import unicodedata

import requests


USER_AGENT = 'Undertone-Lyrics/1.0 (https://github.com/twofiftyW/undertone)'
MAX_RESPONSE = 2 * 1024 * 1024
MAX_BRIDGE_BYTES = 256 * 1024
STAMP = r'\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?'
LINE_STAMPS = re.compile(r'^(?:[ \t]*\[' + STAMP + r'\])+')
WORD_STAMP = re.compile('<' + STAMP + '>')
LRC_METADATA = re.compile(r'\[(?:ar|al|by|ti|offset|length|re|ve):[^\]]*\]', re.IGNORECASE)


def has_timing(source):
    if not isinstance(source, str):
        return False
    for line in source.lstrip('\ufeff').splitlines():
        timestamps = LINE_STAMPS.match(line)
        if timestamps:
            words = WORD_STAMP.sub('', line[timestamps.end():]).strip()
            if words and not LRC_METADATA.fullmatch(words):
                return True
    return False


def atomic_write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', encoding='utf-8', delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(value, stream, ensure_ascii=False)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def normalized(record):
    if not isinstance(record, dict) or not isinstance(record.get('instrumental'), bool):
        raise ValueError('The lyrics provider returned an unreadable response.')
    result = {'instrumental': record['instrumental']}
    for field in ('syncedLyrics', 'plainLyrics'):
        value = record.get(field)
        text = value.strip() if isinstance(value, str) else ''
        result[field] = text or None
    if result['syncedLyrics'] and not has_timing(result['syncedLyrics']):
        result['syncedLyrics'] = None
    # Android sends the normalized record back in one WebView bridge message.
    if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > MAX_BRIDGE_BYTES:
        raise ValueError('The lyrics provider returned too much data for this recording.')
    return result if any(result.values()) else None


def read_cached(path):
    try:
        with path.open('rb') as stream:
            stored = json.loads(stream.read(MAX_RESPONSE + 1))
        return normalized(stored), float(stored.get('nextSyncCheck', 0))
    except (ValueError, TypeError, OSError):
        return None, 0


def credentials(args):
    directory = os.environ.get('UNDERTONE_DOWNLOAD_DIR')
    path = Path(directory).parent / 'lyrics-keys.json' if directory else None
    keys = {}
    if path and path.is_file():
        try:
            keys = json.loads(path.read_text())
        except (OSError, ValueError):
            pass
    if args.get('saveKeys'):
        if not path:
            raise ValueError('Use the installed app to save keys.')
        for name in ('musixmatch', 'genius'):
            if name in args:
                key = str(args[name]).strip()
                if len(key) > 512 or not key.isascii() or not key.isprintable():
                    raise ValueError('Invalid API credential.')
                keys[name] = key
        atomic_write(path, keys)
    return (keys.get('musixmatch') or os.getenv('MUSIXMATCH_API_KEY'),
            keys.get('genius') or os.getenv('GENIUS_ACCESS_TOKEN'))


def request(url, params, token=None):
    headers = {'User-Agent': USER_AGENT}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    with requests.get(url, params=params, headers=headers, allow_redirects=False,
                      timeout=(4, 8), stream=True) as response:
        if response.status_code != 200:
            return {}
        data = bytearray()
        for block in response.iter_content(65536):
            data.extend(block)
            if len(data) > MAX_RESPONSE:
                return {}
        return json.loads(data)


def musixmatch(query, key):
    params = dict(query, apikey=key, format='json')
    for kind in ('subtitle', 'lyrics'):
        try:
            data = request('https://api.musixmatch.com/ws/1.1/matcher.' + kind + '.get',
                           dict(params, subtitle_format='lrc') if kind == 'subtitle' else params)
            message = data['message']
            code = message['header']['status_code']
            if code == 401:
                break
            if code != 200:
                continue
            record = message['body'][kind]
            if record.get('restricted'):
                continue
            body = record.get(kind + '_body')
            result = normalized({'instrumental': bool(record.get('instrumental')),
                                 'syncedLyrics' if kind == 'subtitle' else 'plainLyrics': body})
            if result:
                return dict(result, provider='Musixmatch', copyright=str(record.get('lyrics_copyright') or '')[:500])
        except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
            continue


def words(value):
    return ''.join(c for c in unicodedata.normalize('NFKC', value).casefold() if c.isalnum())


def genius(title, artist, token):
    try:
        data = request('https://api.genius.com/search', {'q': artist + ' ' + title}, token)
        for hit in data['response']['hits']:
            song = hit['result']
            if (hit.get('type') == 'song' and words(song['title']) == words(title)
                    and words(song['primary_artist']['name']) in words(artist)
                    and re.fullmatch(r'https://genius\.com/[\w%-]+', song['url'])):
                return song['url']
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
        pass


def lookup(args):
    from urllib.parse import quote
    mx, access = credentials(args)
    if args.get('saveKeys') or args.get('keyStatus'):
        return {'musixmatch': bool(mx), 'genius': bool(access)}
    title, artist = (str(args.get(k) or '').strip()[:350] for k in ('title', 'artist'))
    if not title or not artist:
        return None
    # Keep previously saved lyrics readable with no new requests to their provider.
    key = args.get('key') or json.dumps([args.get(k) for k in ('artist', 'title', 'album', 'duration')])
    name = hashlib.sha256(key.encode('utf-8', errors='surrogatepass')).hexdigest()
    directory = os.getenv('UNDERTONE_DOWNLOAD_DIR')
    if directory:
        for ext in ('.synced.json', '.json'):
            saved, _ = read_cached(Path(directory).parent / 'lyrics' / (name + ext))
            if saved:
                return dict(saved, provider='Offline')
    if args.get('cacheOnly'):
        return None
    if mx:
        query = {'q_track': title, 'q_artist': artist}
        if args.get('duration'):
            query['f_subtitle_length'] = args['duration']
            query['f_subtitle_length_max_deviation'] = 5
        result = musixmatch(query, mx)
        if result:
            return result
    # The Genius API supplies the canonical song page, not licensed lyric text.
    match = genius(title, artist, access) if access else None
    return {'geniusURL': match or 'https://genius.com/search?q=' + quote(artist + ' ' + title, safe=''),
            'matched': bool(match), 'needsKey': not mx}
