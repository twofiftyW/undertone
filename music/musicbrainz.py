"""Optional MusicBrainz recording metadata. Playback always uses catalog IDs."""
from contextlib import closing
import math
import re
import sqlite3
import time
import unicodedata

import requests

import monochrome

URL = 'https://musicbrainz.org/ws/2/recording/'
AGENT = 'Undertone/0.1.9-beta ( https://github.com/twofiftyW/undertone )'


def query(seed):
    isrc = monochrome.isrc_key(seed.get('isrc'))
    if isrc:
        return 'isrc:' + isrc
    title = monochrome._FEATURE.sub('', str(seed.get('title') or '')[:500]).strip()
    lead = monochrome._CREDIT.split(str(seed.get('artist') or '')[:500], maxsplit=1)[0].strip()
    if not title or not lead:
        return ''

    def phrase(text):
        return '"' + re.sub(r'([\\"])', r'\\\1', ' '.join(text.split())) + '"'
    return f'recording:{phrase(title)} AND artist:{phrase(lead)}'


def fetch(cache, text):
    # Desktop launches separate processes for individual batches. A thread
    # lock alone would let imports, rematches and the picker exceed 1 req/s.
    try:
        with closing(sqlite3.connect(cache / 'musicbrainz.sqlite3', timeout=6)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('CREATE TABLE IF NOT EXISTS throttle (id INTEGER PRIMARY KEY, until REAL)')
            row = db.execute('SELECT until FROM throttle WHERE id=1').fetchone()
            wait = row[0] - time.time() if row else 0
            if wait > 1.1:
                return {'error': True}  # service cooldown; don't queue more requests
            if wait > 0:
                time.sleep(wait)
            started = time.time()
            cooldown = 30
            try:
                response = requests.get(URL, params={'query': text, 'fmt': 'json', 'limit': 10},
                                        headers={'User-Agent': AGENT}, timeout=(2, 4), allow_redirects=False)
                if response.status_code != 200:
                    retry = response.headers.get('Retry-After', '')
                    if retry.isdigit():
                        cooldown = max(cooldown, int(retry))
                    return {'error': True}
                data = response.json()
                if not isinstance(data, dict) or not isinstance(data.get('recordings'), list):
                    return {'error': True}
                cooldown = 0
                # Cache only the fields needed to compare recordings, not release lists.
                keys = ('id', 'title', 'length', 'artist-credit', 'isrcs', 'disambiguation')
                return {'recordings': [{key: item.get(key) for key in keys}
                                       for item in data['recordings'] if isinstance(item, dict)]}
            except (requests.RequestException, ValueError):
                return {'error': True}
            finally:
                until = max(started + 1.05, time.time() + cooldown)
                db.execute('INSERT OR REPLACE INTO throttle VALUES (1, ?)', (until,))
    except (OSError, sqlite3.Error):
        return {'error': True}


def _fold(text):
    # Accent differences are allowed only after an independent metadata lookup.
    return monochrome._key(''.join(c for c in unicodedata.normalize('NFD', text) if not unicodedata.combining(c)))


def _title(text):
    return _fold(monochrome._FEATURE.sub('', text))


def _seconds(value):
    try:
        n = float(value)
        return n if math.isfinite(n) and n > 0 else 0
    except (TypeError, ValueError, OverflowError):
        return 0


def _agrees(song, recording):
    code = monochrome.isrc_key(song.get('isrc'))
    if code and recording['codes'] and code not in recording['codes']:
        return False
    if _title(str(song.get('title') or '')) != _title(recording['title']):
        return False
    names = [_fold(s) for s in monochrome._credits(str(song.get('artist') or ''))]
    aliases = recording['aliases']
    if not names or names[0] not in aliases[0] or not all(any(n in group for group in aliases) for n in names):
        return False
    duration = _seconds(song.get('duration'))
    return not duration or not recording['duration'] or abs(duration - recording['duration']) <= 5


def identify(seed, rows):
    """Never infer identity from the search score or the first hit alone."""
    code = monochrome.isrc_key(seed.get('isrc'))
    eligible = {}
    for row in rows:
        try:
            credits = row['artist-credit']
            names = [c.get('name') or c['artist']['name'] for c in credits]
            aliases = [{_fold(name), _fold(c['artist']['name'])} for c, name in zip(credits, names)]
            codes = {val for raw in row.get('isrcs') or [] if (val := monochrome.isrc_key(raw))}
            if not names or not isinstance(row['title'], str) or not row['title'].strip() or not row['id']:
                continue
            if code and code not in codes:
                continue
            if row.get('disambiguation') and not code:
                continue  # e.g. a live version whose title omits the qualifier
            recording = {'id': row['id'], 'title': row['title'], 'artist': ', '.join(names),
                         'lead': credits[0]['artist']['name'], 'aliases': aliases, 'codes': codes,
                         'duration': _seconds(row.get('length')) / 1000}
            if _agrees(seed, recording):
                eligible[row['id']] = recording
        except (TypeError, AttributeError, KeyError, ValueError):
            continue
    return next(iter(eligible.values())) if len(eligible) == 1 else None


def refine(seed, result, candidates, recording):
    """Use MusicBrainz to re-rank playable songs, not as a streaming source."""
    title, lead = recording['title'], recording['lead']
    original = monochrome._FEATURE.sub('', str(seed['title'])).strip()
    previous = monochrome._CREDIT.split(str(seed['artist']), maxsplit=1)[0]
    # Retry a different spelling or the full credited artist string only once.
    terms = f'{title} {lead}'
    if terms.casefold() == f'{original} {previous}'.casefold():
        terms = f"{title} {recording['artist']}"
    if terms.casefold() == f'{original} {previous}'.casefold() and len(recording['codes']) == 1:
        # An exact identifier can find a recording buried under same-title hits.
        terms = next(iter(recording['codes']))
    if terms.casefold() != f'{original} {previous}'.casefold():
        try:
            candidates = monochrome.unique(candidates + monochrome.search(terms)['tracks'])
        except ValueError:
            # Still check existing hits even if the spelling retry fails.
            result = {**result, 'incomplete': True}
    code = monochrome.isrc_key(seed.get('isrc'))
    duration = _seconds(seed.get('duration'))
    matches = []
    for track in candidates:
        other = monochrome.isrc_key(track.get('isrc'))
        if not _agrees(track, recording) or (code and other and code != other):
            continue
        if duration and abs(track['duration'] - duration) > 5:
            continue
        # A shared lead alone is insufficient for a multi-artist recording.
        names = {_fold(n) for n in monochrome._credits(track['artist'])}
        if not all(names & group for group in recording['aliases']) and other not in recording['codes']:
            continue
        matches.append(track)
    exact = [t for t in matches if monochrome.isrc_key(t.get('isrc')) in recording['codes']]
    best = exact or matches
    track = best[0] if len(best) == 1 else None
    return {**result, 'track': track, 'reason': '' if track else result['reason'],
            'candidates': monochrome.unique(best + matches + candidates)[:6],
            'musicbrainz': {key: recording[key] for key in ('id', 'title', 'artist')}}
