"""Artist photo lookups must never choose a nearby name or download discographies."""
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend

artist = {'artistId': '152942198986379264', 'name': 'Ann', 'avatar': 'https://example.org/ann.jpg'}
query = {'portraitOnly': True, 'name': 'Ann'}
with tempfile.TemporaryDirectory() as tmp, patch.object(backend, 'CACHE', Path(tmp)), \
        patch.object(backend.monochrome, 'request') as fetch:
    fetch.return_value = {'artists': [dict(artist, name='Anna', artistId='152942198986379265'), artist]}
    assert backend.dispatch('artist', query)['artwork'] == artist['avatar']
    fetch.return_value = {'artists': [artist, dict(artist, artistId='152942198986379265')]}
    assert backend.dispatch('artist', dict(query, force=True)) is None
    fetch.reset_mock()
    fetch.return_value = artist
    by_id = {'portraitOnly': True, 'id': 'mono:artist:' + artist['artistId']}
    assert backend.dispatch('artist', by_id)['artwork'] == artist['avatar']
    assert backend.dispatch('artist', by_id)['id'] == by_id['id']
    fetch.assert_called_once_with('/artists/' + artist['artistId'])
