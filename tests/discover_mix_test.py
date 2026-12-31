"""Synthetic catalog, no network requests."""
from io import BytesIO
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend
from spotify_import import parse_file


entry, = parse_file(BytesIO(b'Track Name,Artist Name,Genres\nA,B,Indie'), 'echoes_of_chill.csv', 50)
assert entry['name'] == 'echoes of chill' and entry['fileLabel'] == 'echoes_of_chill'
assert entry['tracks'][0]['genre'] == 'Indie'
entry, = parse_file(BytesIO(b'{"name":"My_Title","tracks":[{"title":"A","artist":"B"}]}'), 'My_Title.json', 50)
assert entry['name'] == 'My_Title' and 'fileLabel' not in entry


def profile(seed):
    name = seed['name']
    if name != 'Seed':
        return {'name': name, 'tracks': [{'id': name}]}
    return {'name': name, 'tracks': [
        {'id': 'rock', 'genre': 'Rock', 'artists': [{'name': 'Seed'}, {'name': 'Guest'}]},
        {'id': 'pop', 'genre': 'Pop'}, {'id': 'old', 'genre': 'Pop'}
    ], 'related': [{'id': 'mono:artist:152942198986379264', 'name': 'Related'}]}


with patch.object(backend, 'cached', side_effect=lambda key, seed, *args: profile(seed)):
    data = backend.personalized_home({'artists': [{'name': 'Seed'}], 'mix': True, 'genres': ['pop'],
                                      'similar': [{'name': 'Playlist'}], 'recent': ['old']}, False)
    assert [t['id'] for t in data['sections'][0]['tracks']] == ['pop', 'rock']
    assert {s['artist'] for s in data['sections'] if 'artist' in s} == {'Seed', 'Guest', 'Related', 'Playlist'}
print('Discover personalization, genre ranking, related artists and filename imports passed.')
