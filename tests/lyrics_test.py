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
                         GENIUS_ACCESS_TOKEN='')
        env.start()
        self.addCleanup(env.stop)
        self.args = dict(key='abc', artist='Night Shift', title='Lights', duration=87)

    def lookup(self, **kw):
        return backend.dispatch('lyrics', {**self.args, **kw})

    def test_device_token_and_genius(self):
        self.assertEqual(self.lookup(saveKeys=True, genius='test'), {'genius': True})
        self.assertEqual((self.root / 'lyrics-keys.json').stat().st_mode & 0o077, 0)
        hit = dict(title='Lights', primary_artist={'name': 'Night Shift'}, url='https://genius.com/Night-shift-lights-lyrics')
        response = {'response': {'hits': [{'type': 'song', 'result': hit}]}}
        page = b'<div data-lyrics-container="true">First<br>Second<span data-exclude-from-selection>UI</span></div>'
        with patch('lyrics.request', side_effect=[(404,b'')]*3 + [(200,json.dumps(response)), (200,page)]) as get:
            result = self.lookup()
            self.assertEqual(result['plainLyrics'], 'First\nSecond')
            self.assertEqual(result['provider'], 'Genius')
            self.assertEqual(get.call_args_list[-2].args[0], 'https://api.genius.com/search')
            self.assertEqual(get.call_args.args, (hit['url'],))
        hit['url'] = 'https://example.org/song-lyrics'
        self.assertIsNone(lyrics.match_song(response['response']['hits'],'Lights','Night Shift'))
        self.assertFalse(self.lookup(saveKeys=True, genius='')['genius'])

    def test_account_genius_search_is_validated_and_cached_without_a_device_token(self):
        hit = dict(title='Lights', primary_artist={'name': 'Night Shift'}, url='https://genius.com/Night-shift-lights-lyrics')
        hits = [dict(type='song', result=hit)]
        with patch('lyrics.request', return_value=(200, b'<div data-lyrics-container="true">Verse</div>')) as req:
            self.assertEqual(self.lookup(geniusHits=hits)['plainLyrics'], 'Verse')
            self.assertEqual(self.lookup(cacheOnly=True)['plainLyrics'], 'Verse')
            req.assert_called_once_with(hit['url'])
            self.assertFalse((self.root / 'lyrics-keys.json').exists())
            hit['url'] = 'https://example.com/song-lyrics'
            self.assertFalse(self.lookup(key='other', geniusHits=hits)['matched'])
            self.assertEqual(req.call_count, 1)

    def test_ttml_offline_and_no_token(self):
        doc = '<tt xmlns="urn:tt"><body dur="1:27.0"><div><p begin="1.5" end="4"><span begin="1.5" end="2">Two</span> <span begin="2" end="4">words</span></p></div></body></tt>'
        with patch('lyrics.request', return_value=(200,json.dumps(dict(ttml=doc)))) as get:
            result = self.lookup()
            self.assertEqual(result['timedLines'][0]['words'], [[1.5,2,'Two '],[2,4,'words']])
            self.assertEqual(self.lookup(cacheOnly=True), result)
            self.assertEqual(self.lookup(), result)
            get.assert_called_once()

    def test_qq_fallback(self):
        doc = '<QrcInfos><Lyric_1 LyricContent="[2350,800]One(2350,200) (2550,100)two(2650,500)"/></QrcInfos>'
        with patch('lyrics.request', side_effect=[(401,b''),(200,json.dumps({'lyrics':doc}))]) as get:
            row = self.lookup()['timedLines'][0]
            self.assertEqual(row['text'],'One two')
            self.assertEqual(row['words'][-1], [2.65,3.15,'two'])
            self.assertIn('/qq/getLyrics',get.call_args.args[0])

    def test_lrc_fallback_exact_duration(self):
        song = dict(artistName='Night Shift', trackName='Lights',duration=87,syncedLyrics='[00:02.03]First')
        doc = [dict(song, duration=224, syncedLyrics='[00:02]Wrong mix'), song]
        with patch('lyrics.request', side_effect=[lyrics.requests.Timeout(),(200,b'{}'),(200,json.dumps(doc))]):
            self.assertEqual(self.lookup()['syncedLyrics'], song['syncedLyrics'])

    def test_manual_genius_offline(self):
        with patch('lyrics.request', side_effect=AssertionError('unexpected network')):
            self.lookup(confirmedText='Manually selected')
            self.assertEqual(self.lookup(cacheOnly=True)['plainLyrics'], 'Manually selected')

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
