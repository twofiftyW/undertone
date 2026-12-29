"""Local catalog checks without external network or private library access."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import threading
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
from backend import cached, dispatch
from monochrome import track, release, artist_card, identifier, request, unique

person = {'id': 'mono:artist:152942198986379264', 'name': 'DVRST'}
album = release({'releaseId': '304193265622626304', 'title': 'Echoes of Childhood II', 'releaseType': 'ALBUM', 'releaseDate': '2026-04-17T00:00:00.000Z'}, [person])
song = {'trackId': '304193265622626305', 'title': 'Game Over', 'duration': 127000, 'playable': True}
normalized = track(song, [person], album)
assert normalized['id'] == 'monochrome:304193265622626305'
assert 'recordingId' not in normalized
for recording_id in ('198091630517948416', 198091630517948416):
    assert track({**song, 'recordingId': recording_id})['recordingId'] == '198091630517948416'
for invalid in (None, '123', '１２３４５６７８９０１２３４５６７８', '../../track/198091630517948416'):
    assert 'recordingId' not in track({**song, 'recordingId': invalid})
assert normalized['duration'] == 127
assert normalized['artists'] == [person]
assert normalized['album']['id'] == album['id']
assert album['year'] == '2026' and album['type'] == 'Album'
assert track({**song, 'playable': False}) is None
assert track({**song, 'trackId': '../../private'}) is None
assert identifier('mono:artist:152942198986379264', 'artist') == '152942198986379264'
assert artist_card({'artistId': '152942198986379264', 'displayName': 'DVRST'})['id'] == person['id']
assert len(unique([normalized, normalized, None])) == 1
assert dispatch('search', {'query': ''}) == {'tracks': [], 'artists': [], 'albums': []}
for operation, args in [('resolve', {'id': '--exec'}), ('artist', {'id': '../../etc/passwd'}), ('album', {'id': 'UCnotanalbum'}), ('videos', {}), ('fallback', {}), ('resolve', {'source':'youtube','id':'../invalid'}), ('not-an-operation', {})]:
    try:
        dispatch(operation, args)
        raise AssertionError('Invalid request was accepted')
    except ValueError:
        pass
print('Monochrome metadata, string IDs, inherited album credits, and input checks passed.')

from tempfile import TemporaryDirectory
from unittest.mock import patch

with TemporaryDirectory() as directory, patch('backend.CACHE', Path(directory)), patch('backend.monochrome.home_artist') as lookup:
    lookup.side_effect = lambda seed: {'name': seed['name'], 'tracks': [{'id': 'heard'}, {'id': seed['name']}], 'related': []}
    assert dispatch('home', {}) == {'sections': []}
    assert lookup.call_count == 0
    home = dispatch('home', {'artists': [{'name': 'Sade'}, {'name': 'Björk'}], 'recent': ['heard']})
    assert [section['artist'] for section in home['sections']] == ['Sade', 'Björk']
    assert [song['id'] for section in home['sections'] for song in section['tracks']] == ['Sade', 'Björk']
    assert lookup.call_count == 2
print('Home uses the supplied listening artists and removes already heard tracks.')

seed = {'title': normalized['title'], 'artist': normalized['artist']}
def match_import():
    return dispatch('match', {'tracks': [seed]})['matches'][0]

# The old cache could contain a false miss. A plain retry after reconnection must
# find the song even after upgrading with that old cache entry still on disk.
with TemporaryDirectory() as directory, patch('backend.CACHE', Path(directory)), \
     patch('youtube_audio.search', return_value={'tracks': []}):
    cached('recording-match-v2', seed, lambda: {'track': None, 'candidates': []})
    with patch('backend.monochrome.search', side_effect=[ValueError('offline'), {'tracks': [normalized]}]) as primary:
        assert match_import()['error'] is True
        assert match_import()['track'] == normalized
        assert match_import()['track'] == normalized
        assert primary.call_count == 2

# Keep partial candidates available after a complete miss.
other = {**normalized, 'title': 'An alternative recording'}
with TemporaryDirectory() as directory, patch('backend.CACHE', Path(directory)), \
     patch('youtube_audio.search', return_value={'tracks': []}), \
     patch('backend.musicbrainz.fetch', return_value={'recordings': []}), \
     patch('backend.monochrome.search', return_value={'tracks': [other]}) as primary:
    complete = match_import()
    assert not complete.get('error') and complete['candidates'] == [other] and complete['track'] is None
    assert match_import() == complete
    assert primary.call_count == 2

print('Spotify retries incomplete catalog lookups and caches completed matches and misses.')

# Bulk calls preserve positional results and avoid sending unused candidate
# metadata across the Android bridge. The manual lookup still gets the list.
with TemporaryDirectory() as directory, patch('backend.CACHE', Path(directory)), \
     patch('backend.match_recording', return_value={'track': normalized, 'candidates': [normalized]}) as lookup:
    bulk = dispatch('match', {'tracks': [seed, seed], 'includeCandidates': False})['matches']
    assert bulk == [{'track': normalized, 'reason': '', 'error': False}] * 2 and lookup.call_count == 1
    for i in range(230):
        dispatch('match', {'tracks': [{'title': 'Other ' + str(i), 'artist': 'Test'}]})
    assert match_import()['candidates'] == [normalized] and lookup.call_count == 231


# Cold matches in consecutive batches reuse at most two catalog connections.
# The catalog sets a cookie on every response. Later queries must never send it.
class CatalogHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def do_GET(self):
        self.server.received.append((self.client_address[1], self.headers.get('Cookie')))
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.send_header('Set-Cookie', 'catalog=abc; Path=/')
        self.end_headers()
        self.wfile.write(b'{}')

    def log_message(self, *args):
        pass

def lookup_local(seed):
    request('/search', q=seed['title'])
    return {'track': {'title': seed['title']}}

with ThreadingHTTPServer(('127.0.0.1', 0), CatalogHandler) as server:
    server.received = []
    serving = threading.Thread(target=server.serve_forever)
    serving.start()
    try:
        with TemporaryDirectory() as directory, patch('backend.CACHE', Path(directory)), \
             patch('backend.monochrome.BASE', f'http://127.0.0.1:{server.server_port}'), \
             patch.dict('os.environ', {'NO_PROXY': '127.0.0.1'}), \
             patch('backend.match_recording', side_effect=lookup_local):
            for i in range(3):
                inputs = [{'title': str(index)} for index in range(4 * i, 4 * i + 4)]
                assert [r['track'] for r in dispatch('match', {'tracks': inputs})['matches']] == inputs
        assert len(server.received) == 12
        assert len({port for port, _ in server.received}) <= 4
        assert all(cookie is None for _, cookie in server.received)
    finally:
        server.shutdown()
        serving.join()

with TemporaryDirectory() as folder, patch('backend.CACHE', Path(folder)), \
     patch('youtube_audio.search', return_value={'tracks': []}):
    first = {'id': 'first-candidate'}
    second = {'id': 'second-candidate'}
    with patch('backend.match_recording', return_value={'track': None, 'candidates': [first, second]}):
        seed = {'title': 'Test title', 'artist': 'Test artist'}
        manual = dispatch('match', {'tracks': [seed]})['matches'][0]
        automatic = dispatch('match', {'tracks': [seed], 'includeCandidates': False})['matches'][0]
        assert manual['track'] is None and manual['candidates'][0] == first
        assert automatic['track'] is None and 'candidates' not in automatic

# Title collisions and related songs by the same artist must stay unresolved.
from monochrome import match_recording, choose_recording

def song_for(ident, title, artists, **extra):
    return {**normalized, 'id': ident, 'title': title, 'artist': ', '.join(artists),
            'artists': [{'name': name} for name in artists], **extra}

for seed, wrong in [
    ({'title': 'Say No Mo', 'artist': 'VOLT VISION, Beneath My Shade'},
     song_for('wrong', 'Say No Mo', ['Gucci Mane'])),
    ({'title': 'BARKING AT THE COPS (feat. DJ XBOX360, GROWMANE & MASKFACE CRICK)', 'artist': 'Towa'},
     song_for('wrong', 'warm it up', ['Sadfriendd', 'Towa', 'Lowx', 'Lord Distortion']))
]:
    title = seed['title'].split(' (feat.')[0]
    names = seed['artist'].split(', ')
    right = song_for('right', title.lower(), names)
    assert choose_recording(seed, [wrong])['track'] is None
    with patch('monochrome.search', side_effect=[{'tracks': [wrong]}, {'tracks': [wrong, right]}]) as search:
        result = match_recording(seed)
        assert result['track'] == right and result['candidates'] == [right, wrong]
        assert [c.args[0] for c in search.call_args_list] == [title, title + ' ' + names[0]]
    for bad in [song_for('other', title, ['Other'] + names), {**right, 'title': title + ' (live)'},
                {**right, 'title': names[0]}, {**right, 'title': 'Another song'}]:
        assert choose_recording(seed, [bad])['track'] is None
    assert not choose_recording({**seed, 'isrc': 'NEW'}, [{**right, 'isrc': 'OLD'}])['track']
    assert not choose_recording(seed, [right, {**right, 'id': 'alt', 'duration': 260}])['track']
    assert not choose_recording({**seed, 'duration': 260}, [right])['track']
