"""Public Monochrome Tracks catalog. IDs stay strings to preserve snowflake precision."""
from __future__ import annotations
import difflib
import unicodedata
import random
import re
import threading
from datetime import date
import json
import os
from pathlib import Path
import tempfile
import time
from urllib.parse import urlencode

import requests

API = 'https://apiv2.monochrome.st'
BASE = API + '/default'
IDENTIFIER = re.compile(r'[0-9]{17,20}\Z')
_match_worker = threading.local()


def initialize_match_worker():
    # Each import worker owns its connection pool; other catalog callers keep
    # their ordinary one-off requests.
    _match_worker.session = requests.Session()


def identifier(value, kind):
    value = str(value or '').removeprefix(f'mono:{kind}:')
    if not IDENTIFIER.fullmatch(value):
        raise ValueError('This item uses the previous catalog. Search for it again in Monochrome.')
    return value


def request(path, **params):
    try:
        client = getattr(_match_worker, 'session', requests)
        if client is not requests:
            # Reuse the transport without carrying cookies between catalog queries.
            client.cookies.clear()
        response = client.get(BASE + path, params=params, timeout=(3, 5) if path == "/search" else (6, 22))
        if response.status_code in {401, 403}:
            raise ValueError('Monochrome is restricting this request. Please try again later.')
        if response.status_code == 429:
            raise ValueError('Monochrome is busy. Wait a moment and try again.')
        response.raise_for_status()
        return response.json()
    except requests.RequestException as error:
        raise ValueError('Couldn’t reach Monochrome. Check your connection and try again.') from error


def unique(items):
    result = {}
    for item in items:
        if item and item['id'] not in result:
            result[item['id']] = item
    return list(result.values())


def people(item, fallback=None):
    raw = item.get('artists') or []
    if not raw and item.get('artistIds'):
        names = item.get('artistNames') or []
        raw = [{'id': ident, 'name': names[i] if i < len(names) else 'Unknown artist'} for i, ident in enumerate(item['artistIds'])]
    if not raw:
        return fallback or []
    return [{'id': 'mono:artist:' + str(p.get('artistId') or p.get('id')), 'name': str(p.get('displayName') or p.get('name') or 'Unknown artist')} for p in raw if p.get('artistId') or p.get('id')]


def artist_card(item):
    ident = str(item.get('artistId') or item.get('id') or '')
    if not IDENTIFIER.fullmatch(ident):
        return None
    return {'id': 'mono:artist:' + ident, 'name': str(item.get('displayName') or item.get('name') or 'Artist'), 'artwork': item.get('avatar') or item.get('picture') or '', 'banner': item.get('banner') or ''}


def release(item, fallback=None):
    ident = str(item.get('releaseId') or item.get('id') or '')
    if not IDENTIFIER.fullmatch(ident):
        return None
    credits = people(item, fallback)
    kind = str(item.get('releaseType') or 'ALBUM').upper()
    return {'id': 'mono:album:' + ident, 'genre': genre_label(item), 'title': str(item.get('title') or 'Untitled'), 'artists': credits, 'artist': ', '.join(a['name'] for a in credits), 'artwork': item.get('artwork') or '', 'coverTracks': [{'title': str(t.get('title') or ''), 'artwork': t.get('artwork') or ''} for t in item.get('tracks', [])[:4]], 'releaseDate': item.get('releaseDate') or '', 'year': str(item.get('releaseDate') or '')[:4], 'type': {'SINGLE': 'Single', 'EP': 'EP', 'ALBUM': 'Album'}.get(kind, 'Album'), 'explicit': bool(item.get('explicit'))}


def genre_label(item):
    values = item.get('genres') or item.get('genre') or []
    if not isinstance(values, list):
        values = [values]
    names = [v.get('name') if isinstance(v, dict) else v for v in values]
    return ', '.join(name.strip() for name in names if isinstance(name, str) and name.strip())[:160]


def track(item, fallback=None, album=None):
    ident = str(item.get('trackId') or item.get('id') or '')
    if not IDENTIFIER.fullmatch(ident) or item.get('playable') is False or not item.get('title'):
        return None
    credits = people(item, fallback)
    duration = float(item.get('duration') or 0)
    album_id = str(item.get('releaseId') or '')
    album_data = album or ({'id': 'mono:album:' + album_id, 'title': item.get('albumTitle') or item.get('releaseTitle') or ''} if album_id else {})
    recording_id = str(item.get('recordingId') or '')
    return {
        'id': 'monochrome:' + ident, 'remoteId': ident, 'source': 'monochrome', 'kind': 'song',
        **({'recordingId': recording_id} if IDENTIFIER.fullmatch(recording_id) else {}),
        'title': str(item['title']), 'artist': ', '.join(a['name'] for a in credits) or 'Unknown artist',
        'artists': credits, 'artwork': item.get('artwork') or (album or {}).get('artwork') or '',
        'duration': round(duration / 1000 if duration > 1000 else duration),
        'album': {'id': album_data.get('id') or '', 'title': album_data.get('title') or ''},
        'explicit': bool(item.get('explicit')), 'isrc': str(item.get('isrc') or ''),
        'year': str(item.get('releaseDate') or '')[:4], 'genre': genre_label(item) or (album or {}).get('genre', ''),
    }


def search(query):
    raw = request('/search', q=query)
    albums = unique(release(r) for r in raw.get('releases', []))
    by_id = {a['id']: a for a in albums}
    songs = []
    for item in raw.get('tracks', []):
        album_id = 'mono:album:' + str(item.get('releaseId') or '')
        songs.append(track(item, album=by_id.get(album_id)))
    return {'tracks': unique(songs), 'artists': unique(artist_card(a) for a in raw.get('artists', [])), 'albums': albums}


def artist(ident, extended=True):
    raw = request('/artists/' + identifier(ident, 'artist'))
    profile = artist_card(raw)
    if not profile:
        raise ValueError('This artist is unavailable on Monochrome.')
    credits = [{'id': profile['id'], 'name': profile['name']}]
    raw_releases = [*raw.get('releases', []), *raw.get('albums', []), *raw.get('singles', []), *raw.get('compilations', [])]
    # Artist profiles contain only short shelves. Release search also includes
    # older albums such as Echoes of Childhood, absent from those shelves.
    if extended:
        other_releases = request('/search/releases', q=profile['name'], limit=100)
        raw_releases.extend(r for r in other_releases.get('releases', []) if profile['id'].removeprefix('mono:artist:') in [str(a) for a in r.get('artistIds', [])])
    releases = unique(release(r, credits) for r in raw_releases)
    songs = [track(t, credits) for t in raw.get('topTracks', [])]
    for r in raw_releases:
        album = release(r, credits)
        if album:
            songs.extend(track(t, credits, album) for t in r.get('tracks', []))
    related = unique(artist_card(a) for a in [*raw.get('relatedArtists', []), *raw.get('similarArtists', [])])
    return {**profile, 'genre': genre_label(raw), 'description': str(raw.get('biography') or raw.get('bio') or ''), 'monthlyListeners': '', 'subscribers': '', 'tracks': unique(songs), 'albums': [r for r in releases if r['type'] == 'Album'], 'singles': [r for r in releases if r['type'] != 'Album'], 'related': related}


def album(ident):
    raw = request('/releases/' + identifier(ident, 'album'))
    result = release(raw)
    if not result:
        raise ValueError('This release is unavailable on Monochrome.')
    result['tracks'] = unique(track(t, result['artists'], result) for t in raw.get('tracks', []))
    result['duration'] = sum(t['duration'] for t in result['tracks'])
    result['description'] = ''
    return result


def find_recording(seed):
    if seed.get('source') == 'monochrome':
        return seed
    exact = match_recording(seed)['track']
    if not exact:
        raise ValueError('This saved recording could not be matched on Monochrome. Try finding it in Search.')
    return exact


def recommendations(seed):
    seed = find_recording(seed)
    credits = [a for a in seed.get('artists', []) if a.get('id', '').startswith('mono:artist:')]
    if not credits:
        raise ValueError('Open this song from Search to find its artist mix.')
    profile = artist(credits[0]['id'])
    songs = [t for t in profile['tracks'] if t['id'] != seed['id']]
    # The public Tracks API has no similarity endpoint. Offer artist deep cuts
    # honestly instead of presenting title-search results as related artists.
    random.Random(seed['id'] + date.today().isoformat()).shuffle(songs)
    return {'seed': seed['remoteId'], 'tracks': songs[:40], 'mode': 'artist', 'artist': profile['name']}


def home_artist(seed):
    ident, name = seed['id'], seed['name']
    if not ident:
        results = search(name)
        matched = next((a for a in results['artists'] if a['name'].casefold() == name.casefold()), None)
        if not matched:
            return {'name': name, 'tracks': [t for t in results['tracks'] if any(a['name'].casefold() == name.casefold() for a in t['artists'])], 'related': []}
        ident = matched['id']
    return artist(ident, extended=False)


# Treat featured credits as credits, not part of the song name. Keep version
# labels (live, remix, slowed, etc.) in the title used for exact comparison.
_FEATURE = re.compile(r'\s*[\[(](?:feat\.?|ft\.?|featuring)\s+.*?[\])]', re.I)
_CREDIT = re.compile(r'\s*[,;]\s*|\s+(?:&|feat\.?|ft\.?|featuring)\s+', re.I)


def _key(value):
    value = unicodedata.normalize('NFKC', str(value or '')).casefold()
    return ' '.join(re.findall(r'\w+', value)) or value.strip()


def _credits(value):
    return [name for part in _CREDIT.split(value) if (name := _key(part))]


def isrc_key(value):
    code = re.sub(r'[-\s]', '', str(value or '')).upper()
    return code if re.fullmatch(r'[A-Z]{2}[A-Z0-9]{3}[0-9]{7}', code) else ''


def match_recording(seed, *, on_miss=None):
    """Search the title, then disambiguate a miss with the lead artist."""
    title = _FEATURE.sub('', str(seed.get('title') or '')[:500]).strip()
    artist = str(seed.get('artist') or '')[:500].strip()
    if not title or not artist:
        return {'track': None, 'candidates': [], 'reason': 'Song title and artist are required.'}
    candidates = search(title)['tracks']
    result = choose_recording(seed, candidates)
    if result['track']:
        return result
    lead = _CREDIT.split(artist, maxsplit=1)[0]
    try:
        more = search(f'{title} {lead}')['tracks']
    except ValueError as error:
        # Show available suggestions but don't cache a partial lookup as a miss.
        return {**result, 'error': True, 'reason': str(error)}
    candidates = unique(candidates + more)
    result = choose_recording(seed, candidates)
    if not result['track'] and on_miss:
        return on_miss(seed, result, candidates)
    return result


def choose_recording(seed, candidates):
    title = _key(_FEATURE.sub('', str(seed.get('title') or '')[:500]))
    artist = str(seed.get('artist') or '')[:500]
    wanted = _credits(artist)
    if not title or not wanted:
        return {'track': None, 'candidates': [], 'reason': 'Song title and artist are required.'}
    try:
        duration = float(seed.get('duration') or 0)
    except (TypeError, ValueError):
        duration = 0
    album = _key(seed.get('album'))
    isrc = isrc_key(seed.get('isrc')) or str(seed.get('isrc') or '').strip().upper()
    ranked = []
    for candidate in candidates:
        other_title = _key(_FEATURE.sub('', candidate['title']))
        names = [a['name'] for a in candidate.get('artists') or []] or [candidate['artist']]
        credits = [name for credit in names for name in _credits(credit)]
        # A featured credit alone (or a substring of an artist) is not a match.
        artist_matches = bool(credits and credits[0] == wanted[0] and set(wanted) <= set(credits))
        other_isrc = isrc_key(candidate.get('isrc')) or str(candidate.get('isrc') or '').strip().upper()
        identified = bool(isrc and other_isrc)
        delta = abs(candidate['duration'] - duration) if duration else 0
        same_title = title == other_title
        clear = same_title and artist_matches and (isrc == other_isrc if identified else delta <= 5)
        # Suggestions are for review only. Never let a high fuzzy score outrank
        # a verified match, even if the wrong song has the same album or artist.
        score = (clear, identified and isrc == other_isrc, same_title, artist_matches,
                 bool(album and album == _key(candidate['album']['title'])),
                 credits == wanted, -delta, difflib.SequenceMatcher(None, title, other_title).ratio())
        ranked.append((score, candidate))
    ranked.sort(key=lambda item: item[0], reverse=True)
    match = ranked[0][1] if ranked and ranked[0][0][0] else None
    if match:
        # Equally plausible but distinct recordings need a human decision.
        for score, other in ranked[1:]:
            if score != ranked[0][0]:
                break
            if ((match.get('isrc') and other.get('isrc') and match['isrc'] != other['isrc'])
                    or abs(match['duration'] - other['duration']) > 5
                    or match.get('explicit') != other.get('explicit')):
                match = None
                break
    return {'track': match, 'candidates': [item[1] for item in ranked[:6]],
            'reason': '' if match else 'No clear recording match.'}


def playback_session(token=None):
    """Only share the short-lived session with local playback and download workers."""
    cache = Path(os.environ.get('UNDERTONE_CACHE_DIR', Path.home() / '.cache/undertone/catalog'))
    path = cache / 'playback-session.json'
    if token is None:
        try:
            data = json.loads(path.read_text())
            if float(data['expires']) > time.time() + 60 and isinstance(data['session'], str):
                return data
        except (OSError, KeyError, ValueError, TypeError):
            pass
        return None
    if not isinstance(token, str) or not 1 <= len(token) <= 4096:
        raise ValueError('Invalid playback check.')
    try:
        response = requests.post(API + '/session', json={'token': token}, timeout=(6, 15), allow_redirects=False)
        response.raise_for_status()
        data = response.json()
        session = data['session']
        expires = int(data['expires']) if session else int(time.time()) + 600
        if not isinstance(session, str) or expires <= time.time():
            raise ValueError()
    except (requests.RequestException, KeyError, TypeError, ValueError) as error:
        raise ValueError('Monochrome could not verify playback. Please try again.') from error
    result = {'session': session, 'expires': expires}
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=cache, delete=False) as out:
        json.dump(result, out)
    os.replace(out.name, path)
    return result


def stream_url(ident):
    url = BASE + '/track/' + identifier(ident, 'track')
    session = (playback_session() or {}).get('session')
    return url + '?' + urlencode({'s': session}) if session else url
