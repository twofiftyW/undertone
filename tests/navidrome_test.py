"""Provider isolation and offline copies for a local OpenSubsonic server."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend
import navidrome
import offline
import spotify_job


class ServerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'downloads'
        env = patch.dict(os.environ, UNDERTONE_DOWNLOAD_DIR=str(self.root))
        env.start()
        self.addCleanup(env.stop)
        self.config = dict(server='https://music.example.org', key='private-test-key')
        self.track = dict(title='Blue', artist='Moon', duration=80, isrc='XY123', explicit=True)
        self.song = dict(self.track, id='xyz', isrc=['XY123'], explicitStatus='explicit')

    def test_optional_match_has_a_deadline(self):
        from threading import Event
        slow = Event()
        with patch.object(navidrome, 'settings', return_value=self.config), \
                patch.object(navidrome, 'resolve', side_effect=lambda track: slow.wait(2)):
            try:
                self.assertIsNone(navidrome.prefer(self.track, budget=0.01))
            finally:
                slow.set()
        with patch.object(navidrome, 'settings', return_value=self.config), \
                patch.object(navidrome, 'resolve', return_value={'url': 'local'}):
            self.assertEqual(navidrome.prefer(self.track), {'url': 'local'})

    def test_device_key_never_in_search_results(self):
        with patch('requests.post') as post:
            response = post.return_value.__enter__.return_value
            response.status_code = 200
            response.iter_content.return_value = [json.dumps({'subsonic-response': {
                'status': 'ok', 'searchResult3': {'song': [self.song]}}}).encode()]
            result = navidrome.configure(dict(self.config, connect=True))
            self.assertEqual(result, {'server': self.config['server']})
            self.assertEqual((self.root.parent / 'navidrome.json').stat().st_mode & 0o077, 0)
            track = backend.dispatch('navidrome', {'search': True, 'query':'Blue'})['tracks'][0]
            self.assertEqual(track['id'], 'navidrome:xyz')
            self.assertNotIn(self.config['key'], json.dumps(track))
            self.assertNotIn(self.config['key'], post.call_args.args[0])
            self.assertFalse(post.call_args.kwargs['allow_redirects'])
            self.assertEqual(navidrome.configure({'disconnect':True}), {'server': ''})
            self.assertIsNone(navidrome.settings())

    def test_account_connection_is_volatile_and_manual_servers_never_receive_session(self):
        token = 'b' * 64
        self.addCleanup(navidrome.set_account_session, '')
        self.assertTrue(navidrome.set_account_session(token))
        account = navidrome.settings()
        self.assertEqual(navidrome.configure({}), {'server': ''})
        self.assertFalse((self.root.parent / 'navidrome.json').exists())
        with patch('requests.post') as post:
            response = post.return_value.__enter__.return_value
            response.status_code = 200
            response.headers = {}
            response.iter_content.return_value = [json.dumps({'subsonic-response': {
                'status': 'ok', 'searchResult3': {'song': [self.song]}}}).encode()]
            result = backend.dispatch('navidrome', {'search': True, 'query': 'Blue'})
            self.assertEqual(result['tracks'][0]['title'], 'Blue')
            self.assertNotIn(token, json.dumps(result))
            self.assertEqual(post.call_args.args[0], navidrome.ACCOUNT_API + 'search3')
            self.assertEqual(post.call_args.kwargs['headers']['Authorization'], 'Bearer ' + token)
            self.assertFalse(post.call_args.kwargs['allow_redirects'])
            self.assertNotIn(token, str(post.call_args.kwargs['data']))
            navidrome.configure(dict(self.config, connect=True))
            self.assertEqual(navidrome.settings(), self.config)
            self.assertNotIn(token, str(post.call_args))
            self.assertNotIn(token, (self.root.parent / 'navidrome.json').read_text())
            navidrome.configure({'disconnect': True})
            self.assertIs(navidrome.settings(), account)
            response.iter_content.return_value = [b'fLaC' + bytes(64)]
            navidrome.audio(account, 'xyz')
            self.assertEqual(post.call_args.args[0], navidrome.ACCOUNT_API + 'stream')
            navidrome.audio(account, 'xyz', save=True)
            self.assertEqual(post.call_args.args[0], navidrome.ACCOUNT_API + 'download')
            navidrome.set_account_session('')
            self.assertIsNone(navidrome.settings())
            with self.assertRaises(ValueError):
                navidrome.post(account, 'ping')

    def test_matching(self):
        with patch('navidrome.songs', return_value=[self.track]):
            self.assertIs(navidrome.match(self.config, self.track), self.track)
            for change in [dict(isrc='OTHER'), dict(isrc='', title='Blue (live)'), dict(isrc='', duration=50)]:
                self.assertIsNone(navidrome.match(self.config, dict(self.track, **change)))

    def test_stream_and_download_are_separate(self):
        data = b'fLaC' + bytes(64)
        with patch('requests.post') as post, patch('navidrome.settings', return_value=self.config):
            response = post.return_value.__enter__.return_value
            response.status_code = 200
            response.headers = {'Content-Length': str(len(data))}
            response.iter_content.return_value = [data]
            cache = navidrome.audio(self.config, 'xyz')
            self.assertIsNone(offline.find_download(self.root,'xyz','navidrome'))
            self.assertEqual(Path(cache['nativePath']).read_bytes(),data)
            entries = list(spotify_job.download_entries([dict(source='navidrome', id='xyz')]))
            result = offline.download_batch([entries[0][1]])[0]['file']
            self.assertEqual(offline.find_download(self.root,'xyz','navidrome'),result)
            self.assertEqual(Path(result['nativePath']).read_bytes(),data)
            self.assertEqual(navidrome.audio(self.config, 'xyz'),result)
            self.assertEqual(post.call_count,2)
            response.iter_content.return_value = [b'<html>error</html>']
            with self.assertRaises(ValueError):
                navidrome.audio(self.config,'bad',save=True)
            self.assertIsNone(offline.find_download(self.root,'bad','navidrome'))

    def test_unsafe_config_and_ids(self):
        with patch('requests.post', side_effect=AssertionError('unexpected network')):
            for url in ('http://music.example.org', 'https://user:pw@example.org', 'file:///tmp'):
                with self.assertRaises(ValueError):
                    navidrome.configure(dict(self.config, connect=True, server=url))
            with self.assertRaises(ValueError):
                navidrome.audio(self.config,'../bad')
            self.assertIsNone(navidrome.resolve(self.track))


if __name__ == '__main__':
    unittest.main()
