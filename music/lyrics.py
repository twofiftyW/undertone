"""Ordered karaoke, line-synced and plain lyrics with per-source offline caches."""
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
from urllib.parse import quote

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
        return normalized(stored) if isinstance(stored, dict) else None
    except (ValueError, TypeError, OSError):
        return None


def credential(args, root):
    path = root / 'lyrics-keys.json' if root else None
    token = ''
    if path and path.is_file():
        try:
            stored = json.loads(path.read_text())
            if isinstance(stored, dict) and isinstance(stored.get('genius'), str):
                token = stored['genius']
        except (OSError, ValueError):
            pass
    if args.get('saveKeys'):
        if not path:
            raise ValueError('Use the installed app to save a token.')
        token = str(args.get('genius', token)).strip()
        if token and (len(token) > 512 or not token.isascii() or not token.isprintable()):
            raise ValueError('Invalid API credential.')
        atomic_write(path, {'genius': token})
    return token or os.getenv('GENIUS_ACCESS_TOKEN')


def request(url, params=None, token=None):
    headers = {'User-Agent': USER_AGENT}
    if token and url == 'https://api.genius.com/search':
        headers['Authorization'] = 'Bearer ' + token
    with requests.get(url, params=params, headers=headers, allow_redirects=False,
                      timeout=(3, 5), stream=True) as response:
        if response.status_code != 200:
            return response.status_code, b''
        data = bytearray()
        for block in response.iter_content(64 * 1024):
            data.extend(block)
            if len(data) > MAX_RESPONSE:
                raise ValueError('Genius response too large')
        return 200, data


def words(value):
    return ''.join(c for c in unicodedata.normalize('NFKC', value).casefold() if c.isalnum())


def match_song(hits, title, artist):
    # Ignore featured credits and remaster labels, but keep live/remix versions distinct.
    title = re.sub(r'\s*[\[(](?:feat\.?|ft\.?|remaster(?:ed)?)[^)\]]*[\])]\s*$', '', title, flags=re.I)
    artists = {words(artist), words(re.split(r', | & | feat\.? | ft\.? ', artist, flags=re.I)[0])}
    artists.discard('')
    for hit in hits:
        if not isinstance(hit, dict) or hit.get('type') != 'song':
            continue
        song = hit.get('result')
        if not isinstance(song, dict):
            continue
        primary = song.get('primary_artist') or {}
        url = str(song.get('url') or '')
        candidate = str(song.get('title') or '')
        # Some non-Latin titles include a parenthesized romanization.
        short = re.sub(r'\s+\([A-Za-z -]+\)$', '', candidate) if not title.isascii() else candidate
        if (words(title) and words(title) in (words(candidate), words(short))
                and isinstance(primary, dict) and words(str(primary.get('name') or '')) in artists
                and re.fullmatch(r'https://genius\.com/[\w%.-]+-lyrics', url)):
            return url


class GeniusLyrics(HTMLParser):
    """Read only lyric blocks. Ignore headings, advertisements and annotation UI."""
    void = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
            'meta', 'param', 'source', 'track', 'wbr'}

    def __init__(self):
        super().__init__()
        self.parts = []
        self.stack = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if not self.stack:
            if tag != 'div' or attrs.get('data-lyrics-container') != 'true':
                return
            self.parts.append('\n')
        skip = (bool(self.stack and self.stack[-1][1]) or tag in {'script', 'style', 'button', 'svg', 'noscript'}
                or 'data-exclude-from-selection' in attrs or attrs.get('aria-hidden') == 'true')
        if tag == 'br' and not skip:
            self.parts.append('\n')
        if tag not in self.void:
            self.stack.append((tag, skip))

    def handle_endtag(self, tag):
        if self.stack and self.stack[-1][0] == tag:
            self.stack.pop()

    def handle_data(self, data):
        if self.stack and not self.stack[-1][1]:
            self.parts.append(data)

    def text(self):
        text = '\n'.join(line.strip() for line in ''.join(self.parts).splitlines())
        return re.sub(r'\n{3,}', '\n\n', text).strip()


def seconds(value):
    parts = value.rstrip('s').split(':')
    if not re.fullmatch(r'(?:\d{1,3}:){0,2}\d{1,5}(?:\.\d+)?s?', value):
        raise ValueError('Bad time')
    return round(sum(float(v) * 60**i for i, v in enumerate(reversed(parts))), 3)


def xml_root(text):
    if not isinstance(text, str) or '<!DOCTYPE' in text or '<!ENTITY' in text:
        raise ValueError('Invalid lyrics document')
    return ET.fromstring(text)


def line_at(start, end, pieces):
    # Keep punctuation, syllable boundaries and spaces as supplied by the recording.
    parts = []
    for begin, finish, text in pieces:
        if not text:
            continue
        if not text.strip():
            if parts:
                parts[-1][2] += ' '
        elif finish > begin >= 0:
            parts.append([begin, finish, text])
    if parts:
        parts[-1][2] = parts[-1][2].rstrip()
        return dict(time=start, end=end, text=''.join(p[2] for p in parts), words=parts)


def ttml_lines(payload, duration):
    tree = xml_root(payload.get('ttml'))
    body = tree.find('.//{*}body')
    if body is None:
        return
    if duration and body.get('dur') and abs(seconds(body.get('dur')) - duration) > 5:
        return
    for p in body.iterfind('.//{*}p'):
        if 'begin' not in p.attrib or 'end' not in p.attrib:
            continue
        pieces = []
        for span in p.iterfind('.//{*}span'):
            if 'begin' in span.attrib and 'end' in span.attrib and not len(span):
                pieces.append((seconds(span.get('begin')), seconds(span.get('end')),
                               (span.text or '') + (span.tail or '')))
        yield line_at(seconds(p.get('begin')), seconds(p.get('end')), pieces)


def qq_lines(payload, duration):
    tree = xml_root(payload.get('lyrics'))
    content = next((el.get('LyricContent') for el in tree.iter() if el.get('LyricContent')), '')
    for match in re.finditer(r'\[(\d+),(\d+)\]([^\[]+)', content):
        start, length = int(match[1]), int(match[2])
        pieces = [(int(t)/1000, (int(t)+int(d))/1000, text)
                  for text, t, d in re.findall(r'([^()]+)\((\d+),(\d+)\)', match[3])]
        yield line_at(start/1000, (start+length)/1000, pieces)


PROVIDERS = ('karaoke', 'lrclib', 'genius')


def synced(provider, title, artist, album, duration):
    if provider == 'lrclib':
        return lrclib(title, artist, album, duration)
    params = {'s': title, 'a': artist, 'al': album, 'd': duration}
    for path, credit, parser in (('getLyrics', 'Better Lyrics', ttml_lines),
                                 ('qq/getLyrics', 'QQ Music · Better Lyrics', qq_lines)):
        try:
            status, body = request('https://api.betterlyrics.org/' + path, params)
            if status != 200:
                continue
            rows = sorted(filter(None, parser(json.loads(body), duration)), key=lambda row: row['time'])
            if not rows or len(rows) > 1200 or (duration and rows[-1]['time'] > duration+5):
                continue
            if len(json.dumps(rows, ensure_ascii=False).encode()) < MAX_BRIDGE_BYTES - 1024:
                return dict(provider=credit, timedLines=rows)
        except (requests.RequestException, ValueError, TypeError, KeyError, ET.ParseError,
                RuntimeError, AttributeError, OverflowError):
            continue


def lrclib(title, artist, album, duration):
    try:
        # Keep the album in the exact lookup. Search also handles tracks with incomplete tags.
        query = {'artist_name': artist, 'track_name': title}
        for path in (['get', 'search'] if album and duration else ['search']):
            params = dict(query, album_name=album, duration=duration) if path == 'get' else query
            status, body = request('https://lrclib.net/api/' + path, params)
            if status == 429:
                break
            if status != 200:
                continue
            records = [json.loads(body)] if path == 'get' else json.loads(body)
            candidates = []
            for row in records:
                if not isinstance(row, dict) or not has_timing(row.get('syncedLyrics')):
                    continue
                if path == 'search' and (words(row.get('trackName') or '') != words(title)
                        or words(row.get('artistName') or '') != words(artist)):
                    continue
                delta = abs(float(row.get('duration') or 0) - duration) if duration else 0
                if delta <= 4:
                    candidates.append((delta, row['syncedLyrics']))
            if candidates:
                rec = normalized(dict(instrumental=False, syncedLyrics=min(candidates)[1]))
                if rec:
                    return dict(rec, provider='LRCLIB')
    except (requests.RequestException, TypeError, ValueError, KeyError, AttributeError):
        pass


def store_record(path, record):
    if path:
        try:
            atomic_write(path, record)
        except OSError:
            return dict(record, storageFailed=True)
    return record


def lookup(args):
    directory = os.getenv('UNDERTONE_DOWNLOAD_DIR')
    root = Path(directory).parent if directory else None
    token = credential(args, root)
    if args.get('saveKeys') or args.get('keyStatus'):
        return {'genius': bool(token)}
    title, artist = (str(args.get(k) or '').strip()[:350] for k in ('title', 'artist'))
    if not title or not artist:
        return None
    key = args.get('key') or json.dumps([args.get(k) for k in ('artist', 'title', 'album', 'duration')])
    name = hashlib.sha256(key.encode('utf-8', errors='surrogatepass')).hexdigest()

    def path(suffix):
        return root / 'lyrics' / (name + suffix) if root else None

    if args.get('confirmedText') and not args.get('cacheOnly'):
        record = normalized(dict(instrumental=False, plainLyrics=args['confirmedText']))
        if not record:
            return None
        return store_record(path('.genius.json'), dict(record, provider='Genius'))

    order = args.get('order')
    if not isinstance(order, list) or len(order) != len(PROVIDERS) or not all(p in order for p in PROVIDERS):
        order = list(PROVIDERS)
    cached = {}
    if root:
        # Keep the shared timed cache from older builds readable. New entries
        # are independent so switching providers never destroys offline lyrics.
        for suffix in ('.timed.json', '.karaoke.json', '.lrclib.json'):
            try:
                with path(suffix).open('rb') as stream:
                    record = json.loads(stream.read(MAX_BRIDGE_BYTES))
                if isinstance(record, dict) and (record.get('timedLines') or has_timing(record.get('syncedLyrics'))):
                    cached['lrclib' if record.get('provider') == 'LRCLIB' else 'karaoke'] = record
            except (ValueError, TypeError, OSError):
                pass
        saved = read_cached(path('.genius.json'))
        if saved:
            cached['genius'] = dict(saved, provider='Genius')
        legacy = read_cached(path('.synced.json')) or read_cached(path('.json'))
        if legacy:
            cached['Offline'] = dict(legacy, provider='Offline')
    previous = next((cached[p] for p in order if p in cached), cached.get('Offline'))
    if args.get('cacheOnly'):
        return previous
    if previous and not args.get('refreshSync'):
        if order[0] in cached:
            return previous
        # Show a saved fallback immediately while checking higher-priority providers.
        return dict(previous, refreshSync=True)

    hits = args.get('geniusHits')
    if isinstance(hits, list):
        # Resume at Genius without repeating failed sources or skipping later ones.
        order = order[order.index('genius'):]
    genius_result = None
    for provider in order:
        if provider in cached:
            return cached[provider]
        if provider == 'genius':
            if previous and provider == order[-1]:
                return previous
            genius_result = genius(title, artist, token, hits, path('.genius.json'))
            # Account matching runs in the app, not the native lyrics service.
            if genius_result.get('plainLyrics') or genius_result.get('reason') in ('token', 'invalid'):
                return genius_result
        else:
            result = synced(provider, title, artist, str(args.get('album') or '')[:350], int(args.get('duration') or 0))
            if result:
                return store_record(path('.' + provider + '.json'), result)
    return previous or genius_result


def genius(title, artist, token, hits, cache_path):
    query = artist + ' ' + title
    fallback = {'geniusURL': 'https://genius.com/search?q=' + quote(query, safe=''), 'matched': False}
    try:
        if not isinstance(hits, list):
            if not token:
                return dict(fallback, reason='token')
            status, body = request('https://api.genius.com/search', {'q': query}, token)
            if status in (401, 403):
                return dict(fallback, reason='invalid')
            if status != 200:
                return dict(fallback, reason='error')
            hits = json.loads(body)['response']['hits']
        url = match_song(hits, title, artist)
        if not url:
            return fallback
        # The search API returns metadata. Never send its token to the song page.
        fallback = {'geniusURL': url, 'matched': True, 'reason': 'page'}
        status, page = request(url)
        if status != 200:
            return fallback
        parser = GeniusLyrics()
        parser.feed(page.decode('utf-8'))
        parser.close()
        record = normalized({'instrumental': False, 'plainLyrics': parser.text()})
        if not record:
            return fallback
        return store_record(cache_path, dict(record, provider='Genius'))
    except (requests.RequestException, ValueError, KeyError, TypeError):
        return dict(fallback, reason='error')
