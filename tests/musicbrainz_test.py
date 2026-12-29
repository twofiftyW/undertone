"""Exercise the full matching path without contacting any external service."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend
import musicbrainz as mb


CODE = 'USABC2300001'
SEED = {'title': 'Lumiere', 'artist': 'Luna', 'duration': 183, 'uri': 'spotify:track:private'}
ROW = {'id': 'example', 'title': 'Lumière', 'length': 183100, 'isrcs': [CODE],
       'artist-credit': [{'name': 'Luna', 'artist': {'name': 'Luna North'}}]}
SONG = {'title': 'Lumière', 'artist': 'Luna North', 'source': 'monochrome', 'id': 'monochrome:one',
        'duration': 183, 'album': {'title': 'Album'}, 'isrc': CODE}
WRONG = {**SONG, 'id': 'monochrome:two', 'artist': 'Another Artist'}


def response(rows):
    result = Mock(status_code=200)
    result.json.return_value = {'recordings': rows}
    return result


class MusicBrainzTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.start_patch('backend.CACHE', self.root)
        self.start_patch('youtube_audio.search', return_value={'tracks': []})
        self.http = self.start_patch('musicbrainz.requests.get', return_value=response([ROW]))
        self.search = self.start_patch('monochrome.search', return_value={'tracks': [WRONG]})

    def start_patch(self, *args, **kwargs):
        obj = patch(*args, **kwargs)
        self.addCleanup(obj.stop)
        return obj.start()

    def match(self, seed=SEED, **extra):
        return backend.dispatch('match', {'tracks': [seed], **extra})['matches'][0]

    def test_exact_and_offline_bypass_extra_requests(self):
        self.search.return_value = {'tracks': [SONG]}
        self.assertEqual(self.match(SONG)['track'], SONG)
        self.search.side_effect = ValueError('offline')
        self.assertTrue(self.match()['error'])
        self.http.assert_not_called()

    def test_canonical_title_and_credit_retry_and_cache(self):
        self.search.side_effect = lambda text: {'tracks': [SONG if text == 'Lumière Luna North' else WRONG]}
        result = self.match()
        self.assertEqual(result['track'], SONG)
        self.assertEqual(result['musicbrainz']['title'], ROW['title'])
        self.assertEqual(result['candidates'], [SONG, WRONG])
        kwargs = self.http.call_args.kwargs
        self.assertEqual(kwargs['params']['query'], 'recording:"Lumiere" AND artist:"Luna"')
        self.assertIn('github.com/twofiftyW/undertone', kwargs['headers']['User-Agent'])
        self.assertNotIn(SEED['uri'], str(kwargs))
        self.assertEqual(self.match(force=True, includeCandidates=False), {'track': SONG, 'reason': '', 'error': False})
        self.assertEqual(self.http.call_count, 1)

    def test_conflicting_versions_and_codes_are_never_promoted(self):
        for change in [{'artist': 'Other'}, {'title': 'Lumière (live)'}, {'duration': 249}, {'isrc': 'USABC2300002'}]:
            with self.subTest(change=change):
                self.search.return_value = {'tracks': [{**SONG, **change}]}
                result = self.match(force=True)
                self.assertIsNone(result['track'])
                self.assertIn('musicbrainz', result)
        self.assertIsNone(mb.identify(SEED, [ROW, {**ROW, 'id': 'alternate'}]))
        self.assertIsNone(mb.identify(SEED, [{**ROW, 'disambiguation': 'live'}]))
        self.assertIsNone(mb.identify(SEED, [{}, {'artist-credit': [None]}]))
        self.assertIsNone(mb.identify({**SEED, 'artist': 'Luna, Different'}, [ROW]))

    def test_isrc_lookup_can_break_a_catalog_tie_but_not_erase_a_conflict(self):
        seed = {**SEED, 'isrc': 'us-abc-23-00001'}
        self.assertEqual(mb.query(seed), 'isrc:' + CODE)
        self.assertIsNone(mb.identify(seed, [{**ROW, 'isrcs': ['USABC2300002']}]))
        self.search.return_value = {'tracks': [{**SONG, 'id': 'other', 'isrc': ''}, SONG]}
        self.assertEqual(self.match(seed)['track'], SONG)
        self.search.return_value = {'tracks': [{**SONG, 'id': 'other'}, SONG]}
        self.assertIsNone(self.match(seed, force=True)['track'])

    def test_musicbrainz_is_not_a_playable_result(self):
        self.search.return_value = {'tracks': []}
        result = self.match()
        self.assertEqual(result['candidates'], [])
        self.assertIsNone(result['track'])
        self.assertEqual(result['musicbrainz']['id'], ROW['id'])
        self.assertEqual(mb.query({'title': 'Test "Song" (feat. B)', 'artist': 'A, B'}),
                         r'recording:"Test \"Song\"" AND artist:"A"')

    def test_service_busy_keeps_suggestions_and_retries_after_cooldown(self):
        self.http.side_effect = [Mock(status_code=503, headers={'Retry-After': '60'}), response([ROW])]
        with patch('musicbrainz.time.time', return_value=1000) as clock:
            self.assertEqual(self.match()['candidates'], [WRONG])
            clock.return_value = 1030
            self.assertEqual(self.match(includeCandidates=False)['error'], False)
            self.assertEqual(self.http.call_count, 1)
            clock.return_value = 1062
            self.assertEqual(self.match()['musicbrainz']['id'], ROW['id'])
            self.assertEqual(self.http.call_count, 2)

    def test_shared_rate_limit_across_connections(self):
        with patch('musicbrainz.time.time', return_value=1234), patch('musicbrainz.time.sleep') as wait:
            mb.fetch(self.root, 'one')
            mb.fetch(self.root, 'two')
            self.assertGreaterEqual(wait.call_args.args[0], 1)
        self.assertEqual(self.http.call_count, 2)


if __name__ == '__main__':
    unittest.main()
