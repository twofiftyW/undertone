"""Exercise the shipped provider order and the existing per-device cache."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend
import lyrics
import monochrome


class ProviderTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        env = patch.dict(os.environ, UNDERTONE_DOWNLOAD_DIR=str(self.root / 'downloads'),
                         UNDERTONE_CACHE_DIR=str(self.root / 'cache'),
                         MUSIXMATCH_API_KEY='', GENIUS_ACCESS_TOKEN='')
        env.start()
        self.addCleanup(env.stop)
        self.args = dict(key='abc', artist='Night Shift', title='Lights', duration=87)

    def lookup(self, **kw):
        return backend.dispatch('lyrics', {**self.args, **kw})

    def test_device_keys_and_timing(self):
        self.assertEqual(self.lookup(saveKeys=True, musixmatch='test', genius='test'),
                         {'musixmatch': True, 'genius': True})
        self.assertEqual((self.root / 'lyrics-keys.json').stat().st_mode & 0o077, 0)
        record = {'message': {'header': {'status_code': 200},
                              'body': {'subtitle': {'subtitle_body': '[00:02.03]First'}}}}
        with patch('lyrics.request', return_value=record) as get:
            self.assertEqual(self.lookup()['syncedLyrics'], '[00:02.03]First')
            get.assert_called_once()
            self.assertTrue(get.call_args.args[0].endswith('matcher.subtitle.get'))
        self.assertFalse(self.lookup(saveKeys=True, musixmatch='', genius='')['musixmatch'])

    def test_plain_fallback(self):
        record = {'message': {'header': {'status_code': 200}, 'body': {'lyrics': {'lyrics_body': 'First'}}}}
        with patch.dict(os.environ, MUSIXMATCH_API_KEY='test'), patch('lyrics.request', side_effect=[{}, record]):
            self.assertEqual(self.lookup()['plainLyrics'], 'First')

    def test_genius_fallback_and_url_validation(self):
        hit = dict(title='Lights', primary_artist={'name': 'Night Shift'}, url='https://genius.com/Night-shift-lights-lyrics')
        response = {'response': {'hits': [{'type': 'song', 'result': hit}]}}
        with patch.dict(os.environ, MUSIXMATCH_API_KEY='test', GENIUS_ACCESS_TOKEN='demo'), patch(
                'lyrics.request', side_effect=[lyrics.requests.Timeout(), {}, response]) as get:
            self.assertEqual(self.lookup()['geniusURL'], hit['url'])
            self.assertEqual(get.call_args.args[0], 'https://api.genius.com/search')
        hit['url'] = 'https://example.org/song'
        with patch.dict(os.environ, GENIUS_ACCESS_TOKEN='demo'), patch('lyrics.request', return_value=response):
            self.assertFalse(self.lookup()['matched'])

    def test_preserve_offline_cache(self):
        import hashlib
        path = self.root / 'lyrics' / (hashlib.sha256(b'abc').hexdigest() + '.synced.json')
        with patch('lyrics.request', side_effect=AssertionError('unexpected network')):
            self.assertIsNone(self.lookup(cacheOnly=True))
            lyrics.atomic_write(path, dict(instrumental=False, syncedLyrics='[00:02.03]First'))
            self.assertEqual(self.lookup()['provider'], 'Offline')
            self.assertEqual(self.lookup(cacheOnly=True)['syncedLyrics'], '[00:02.03]First')

    def test_playback_session_shared_with_offline_worker(self):
        with patch('monochrome.time.time', return_value=100), patch('monochrome.requests.post') as post:
            post.return_value.json.return_value = {'session': 'a+b', 'expires': 900}
            backend.dispatch('playback_session', {'token': 'challenge'})
            self.assertEqual(post.call_args.args[0], 'https://apiv2.monochrome.st/session')
            track = '159277913216937984'
            source = backend.dispatch('resolve', {'id': track, 'source': 'monochrome'})
            self.assertEqual(source['url'], monochrome.stream_url(track))
            self.assertTrue(source['url'].endswith('/' + track + '?s=a%2Bb'))
        self.assertIsNone(monochrome.playback_session())


if __name__ == '__main__':
    unittest.main()
