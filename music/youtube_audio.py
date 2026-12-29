"""YouTube search and recording matching. Persist video IDs, never temporary media URLs."""
import math
import os
from pathlib import Path
import re
from urllib.parse import urljoin, urlsplit

import monochrome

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
                   retries=0, extractor_retries=0 if flat else 1, extract_flat=flat, skip_download=True,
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
        channel = str(item.get('channel') or item.get('uploader') or 'YouTube').strip()
        artist = channel.removesuffix(' - Topic')
        # Never infer the artist from the query or replace a title with a catalog guess.
        prefix = artist + ' - '
        if title.casefold().startswith(prefix.casefold()) and title[len(prefix):].strip():
            title = title[len(prefix):].strip()
        tracks[ident] = {
            'id': 'youtube:' + ident, 'remoteId': ident, 'source': 'youtube', 'kind': 'song',
            'topic': channel.endswith(' - Topic'),
            'title': title, 'artist': artist, 'artists': [{'id': '', 'name': artist}],
            'duration': round(item.get('duration') or 0), 'album': {'id': '', 'title': ''},
            'artwork': f'https://i.ytimg.com/vi/{ident}/hqdefault.jpg',
        }
    return {'tracks': list(tracks.values()), 'artists': [], 'albums': []}


# Remove presentation labels only. Versions like live, remix, slowed, clean
# and acoustic remain part of the title and have to match the import.
_PRESENTATION = re.compile(r'\s*[\[(](?:official (?:audio|music video|video|visualizer)|audio|music video|visualizer)[\])]\s*$', re.I)
_FEATURED = re.compile(r'[\[(](?:feat\.?|ft\.?|featuring)\s+([^\])]+)[\])]', re.I)


def _names(text):
    return monochrome._credits(re.sub(r'\s+[x×]\s+', ', ', text, flags=re.I))


def _credits(artist, title):
    names = _names(artist)
    for feature in _FEATURED.findall(title):
        names.extend(_names(feature))
    return names


def choose_recording(seed, tracks):
    """Require independent evidence of both song and artist, not search rank."""
    title, artist = seed['title'], seed['artist']
    wanted = _credits(artist, title)
    try:
        duration = float(seed.get('duration') or 0)
    except (TypeError, ValueError):
        return None
    if not wanted or not math.isfinite(duration) or duration < 0:
        return None
    key = monochrome._key(monochrome._FEATURE.sub('', title))
    ranked = []
    for track in tracks:
        channel = track['artist']
        vevo = channel.casefold().endswith('vevo')
        if vevo:
            channel = channel[:-4].strip()
        names = _names(channel)
        if not names or names[0] != wanted[0] or not set(names) <= set(wanted):
            continue
        raw = track['title']
        name = _PRESENTATION.sub('', raw).strip()
        credit = channel
        # A channel can be the lead artist, with collaborators named only in
        # the video title. Never treat a different uploader as the lead.
        if monochrome._key(monochrome._FEATURE.sub('', name)) != key:
            parts = re.split(r'\s+[-–—]\s+', name, maxsplit=1)
            if len(parts) != 2 or monochrome._key(monochrome._FEATURE.sub('', parts[1])) != key:
                continue
            credit, name = parts
        actual = _credits(credit, name)
        if not actual or actual[0] != wanted[0] or set(actual) != set(wanted):
            continue
        seconds = track.get('duration') or 0
        if seconds <= 0 or (duration and abs(seconds - duration) > 5):
            continue
        topic = bool(track.get('topic'))
        if not duration and not (topic or vevo or _PRESENTATION.search(raw)):
            continue
        score = (topic, -abs(seconds - duration) if duration else 0, bool(_PRESENTATION.search(raw)))
        ranked.append((score, track))
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    if not ranked or (len(ranked) > 1 and ranked[0][0] == ranked[1][0]):
        return None
    # Keep verified import credits and version labels rather than the uploader's branding.
    return dict(ranked[0][1], title=title, artist=artist, artists=[{'id': '', 'name': artist}])


def _media_url(url):
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or not re.fullmatch(r'(?:[a-z0-9-]+\.)*googlevideo\.com', parsed.netloc):
        raise ValueError('YouTube did not return a supported audio stream.')
    return url


def open_range(session, url, headers, timeout):
    # The first CDN host can redirect several times. Check every hop before
    # sending a request, and keep the range intact across redirects.
    for _ in range(5):
        response = session.get(_media_url(url), headers=headers, stream=True,
                               timeout=timeout, allow_redirects=False)
        if response.status_code not in (301, 302, 303, 307, 308):
            return response
        with response:
            location = response.headers.get('Location')
            if not location:
                break
            url = urljoin(url, location)
    raise ValueError('YouTube did not return a supported audio stream.')


def resolve(ident, *, probe=False):
    if not VIDEO.fullmatch(ident):
        raise ValueError('Invalid YouTube video ID.')
    info = _extract('https://www.youtube.com/watch?v=' + ident, flat=False)
    if info.get('id') != ident or info.get('is_live') or info.get('ext') not in ('m4a', 'webm'):
        raise ValueError('YouTube did not return a supported audio stream.')
    url = _media_url(info.get('url') or '')
    result = {'url': url, 'format': info['ext'], 'duration': round(info.get('duration') or 0)}
    if not probe:
        return result
    # Give native players the final media URL, not a redirect or an HTML error.
    # If the selected encoding fails, try one other audio-only format for this ID.
    import offline
    import requests
    headers = {'Range': 'bytes=0-2047', 'Accept-Encoding': 'identity'}
    other = 'webm' if info['ext'] == 'm4a' else 'm4a'
    alternate = next((f for f in reversed(info.get('formats') or []) if f.get('ext') == other
                      and f.get('vcodec') == 'none' and f.get('protocol') == 'https' and not f.get('has_drm')), None)
    with requests.Session() as session:
        for candidate in (info, alternate):
            if not candidate:
                continue
            try:
                with open_range(session, candidate.get('url') or '', headers, (4, 6)) as response:
                    if response.status_code not in (200, 206):
                        continue
                    if offline.valid_header(next(iter(response.iter_content(16)), b''), '.' + candidate['ext']):
                        return dict(result, url=_media_url(response.url), format=candidate['ext'])
            except requests.RequestException:
                continue
    raise ValueError('YouTube couldn’t open this recording. Try another result.')


def playback(ident, buffered=False):
    directory = os.environ.get('UNDERTONE_DOWNLOAD_DIR')
    # The download can finish between queue preparation and a playback retry.
    # Never probe a signed URL or reuse a temporary stream over a saved copy.
    import offline
    if directory and (saved := offline.find_download(Path(directory), ident, 'youtube')):
        return {'url': saved['nativePath'], 'offline': True}
    if not directory or not buffered:
        return resolve(ident, probe=True)
    # Some native decoders cannot open signed HTTPS streams directly. Stage a
    # complete, seekable file on retry only. Never list or sync it as a download.
    cache = Path(directory) / '.youtube-cache'
    cache.mkdir(parents=True, exist_ok=True)
    saved = offline.find_download(cache, ident, 'youtube')
    if not saved:
        stream = resolve(ident)
        path = cache / f"youtube-{ident}.{stream['format']}"
        saved = offline.transfer(path, stream['url'], 'youtube', None, timeout=90)
    try:
        files = sorted(cache.glob('youtube-*'), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in files[3:]:
            if str(stale) != saved['nativePath']:
                stale.unlink(missing_ok=True)
    except OSError:
        pass  # Another player can still be using an older file.
    return {'url': saved['nativePath'], 'offline': True}
