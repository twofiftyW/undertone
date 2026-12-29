"""Rematch search sources, isolation and fallback, without external services."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend

SEED = {'title': 'Destination', 'artist': 'Lil Wretched, Jupiluxe', 'duration': 123}
RIGHT = {**SEED, 'id': 'mono:correct', 'source': 'monochrome', 'album': {'title': ''}}
WRONG = {**RIGHT, 'id': 'mono:other', 'title': 'Other song'}
PRIVATE = {**RIGHT, 'id': 'navidrome:one', 'source': 'navidrome'}


class RematchTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.cache = Path(temp.name)
        self.mock('backend.CACHE', self.cache)
        self.settings = self.mock('navidrome.settings', return_value={'server': 'mock'})
        self.server = self.mock('navidrome.songs', return_value=[PRIVATE])
        self.search = self.mock('monochrome.search', return_value={'tracks': [WRONG]})
        self.mb = self.mock('musicbrainz.fetch', return_value={'recordings': []})

    def mock(self, *args, **kwargs):
        obj = patch(*args, **kwargs)
        self.addCleanup(obj.stop)
        return obj.start()

    def match(self, deep=True):
        return backend.dispatch('match', {'tracks': [SEED], 'force': deep, 'rematch': deep,
                                         'includeCandidates': False})['matches'][0]

    def test_rematch_uses_personal_server_before_extra_searches(self):
        self.assertEqual(self.match()['track'], PRIVATE)
        self.server.assert_called_once_with({'server': 'mock'}, 'Destination')
        self.assertEqual(self.search.call_count, 2)
        self.mb.assert_not_called()

    def test_server_match_survives_public_failure_without_leaking_to_cache(self):
        self.search.side_effect = ValueError('offline')
        self.assertEqual(self.match(), {'track': PRIVATE, 'reason': '', 'error': False})
        self.search.side_effect = None
        self.assertEqual(self.match(deep=False)['track'], PRIVATE)
        self.settings.return_value = None
        self.assertIsNone(self.match(deep=False)['track'])
        self.assertFalse(any('navidrome:one' in p.read_text() for p in self.cache.rglob('*.json')))

    def test_artist_first_can_find_collaborator_without_accepting_other_song(self):
        self.server.side_effect = ValueError('unavailable')
        self.search.side_effect = lambda text: {'tracks': [RIGHT if text == 'Jupiluxe Destination' else WRONG]}
        self.assertEqual(self.match()['track'], RIGHT)
        self.assertEqual([x.args[0] for x in self.search.call_args_list], [
            'Destination', 'Destination Lil Wretched', 'Lil Wretched Destination', 'Jupiluxe Destination'])
        self.mb.assert_not_called()

    def test_wrong_version_duration_or_lead_cannot_be_promoted(self):
        self.server.return_value = [{**PRIVATE, 'duration': 200}, {**PRIVATE, 'artist': 'Jupiluxe'},
                                    {**PRIVATE, 'title': 'Destination (Slowed)'}]
        self.assertIsNone(self.match()['track'])
        self.mb.assert_called_once()

    def test_exact_public_hit_needs_no_additional_search(self):
        self.search.return_value = {'tracks': [RIGHT]}
        self.assertEqual(self.match()['track'], RIGHT)
        self.search.assert_called_once_with('Destination')
        self.server.assert_not_called()
        self.mb.assert_not_called()


if __name__ == '__main__':
    unittest.main()
