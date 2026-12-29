"""Opt-in YouTube lookups. Persist video IDs, never temporary media URLs."""
import os
from pathlib import Path
import re
from urllib.parse import urlsplit

VIDEO = re.compile(r'[A-Za-z0-9_-]{11}')


class Quiet:
    # stdout is the desktop engine's JSON transport. Avoid logging signed URLs.
    def debug(self, message): pass
    def warning(self, message): pass
    def error(self, message): pass


def _extract(value, *, flat):
    try:
        import yt_dlp
    except ImportError as error:
        raise ValueError('YouTube support is missing. Reinstall Undertone.') from error
    options = dict(quiet=True, logger=Quiet(), cachedir=False, socket_timeout=10,
                   retries=0, extractor_retries=0, extract_flat=flat, skip_download=True,
                   noplaylist=True, format='bestaudio[protocol=https][ext=m4a]/bestaudio[protocol=https][ext=webm]')
    runtime = Path(__file__).with_name('python') / 'deno.exe'
    if os.name == 'nt' and runtime.is_file():
        options['js_runtimes'] = {'deno': {'path': str(runtime)}}
    try:
        with yt_dlp.YoutubeDL(options) as client:
            info = client.extract_info(value, download=False)
            if not info:
                raise ValueError('No result')
            if flat:
                return list(info.get('entries') or [])
            return info
    except Exception as error:
        if flat:
            raise ValueError('YouTube search failed. Check your connection and try again.') from error
        if 'sign in' in str(error).lower():
            raise ValueError('YouTube requires sign-in for this recording. Choose another result.') from error
        raise ValueError('YouTube couldn’t open this recording. Try another result.') from error


def search(query):
    tracks = {}
    for item in _extract('ytsearch15:' + query, flat=True):
        if not item or item.get('live_status') in ('is_live', 'is_upcoming'):
            continue
        ident = str(item.get('id') or '')
        title = str(item.get('title') or '').strip()
        if not VIDEO.fullmatch(ident) or not title or ident in tracks:
            continue
        artist = str(item.get('channel') or item.get('uploader') or 'YouTube').removesuffix(' - Topic')
        # Never infer the artist from the query or replace a title with a catalog guess.
        prefix = artist + ' - '
        if title.casefold().startswith(prefix.casefold()) and title[len(prefix):].strip():
            title = title[len(prefix):].strip()
        tracks[ident] = {
            'id': 'youtube:' + ident, 'remoteId': ident, 'source': 'youtube', 'kind': 'song',
            'title': title, 'artist': artist, 'artists': [{'id': '', 'name': artist}],
            'duration': round(item.get('duration') or 0), 'album': {'id': '', 'title': ''},
            'artwork': f'https://i.ytimg.com/vi/{ident}/hqdefault.jpg',
        }
    return {'tracks': list(tracks.values()), 'artists': [], 'albums': []}


def resolve(ident):
    if not VIDEO.fullmatch(ident):
        raise ValueError('Invalid YouTube video ID.')
    info = _extract('https://www.youtube.com/watch?v=' + ident, flat=False)
    url = info.get('url') or ''
    parsed = urlsplit(url)
    if (info.get('id') != ident or info.get('is_live') or info.get('ext') not in ('m4a', 'webm')
            or parsed.scheme != 'https' or not re.fullmatch(r'(?:[a-z0-9-]+\.)*googlevideo\.com', parsed.netloc)):
        raise ValueError('YouTube did not return a supported audio stream.')
    return {'url': url, 'format': info['ext'], 'duration': round(info.get('duration') or 0)}
