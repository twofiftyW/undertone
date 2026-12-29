"""Offline Spotify API integration tests; only the authorization callback uses loopback."""
import base64
import hashlib
from http.client import HTTPConnection
from pathlib import Path
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend
import spotify_api as api
import spotify_import

CLIENT = 'a' * 32
ID = '1234567890123456789012'
URI = 'spotify:track:' + ID
OLD = {'title': 'Incorrect title', 'artist': 'Other', 'uri': URI, 'isrc': 'USABC2200001'}
RAW = {'type': 'track', 'id': ID, 'uri': URI, 'name': 'Say No Mo', 'duration_ms': 148900,
       'artists': [{'name': 'VOLT VISION'}, {'name': 'Beneath My Shade'}], 'album': {'name': 'Single'},
       'external_ids': {'isrc': 'USABC2300001'}}
SONG = {'title': 'Say No Mo', 'artist': 'VOLT VISION, Beneath My Shade', 'duration': 149,
        'album': 'Single', 'uri': URI, 'isrc': 'USABC2300001'}


def reply(data=None, code=200, **headers):
    response = Mock(status_code=code, headers=headers)
    response.json.return_value = data
    return response


class SpotifyApiTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.start(patch.dict(os.environ, UNDERTONE_DOWNLOAD_DIR=str(self.root / 'downloads')))
        self.start(patch.object(backend, 'CACHE', self.root / 'cache'))
        self.http = self.start(patch.object(api.requests, 'get', return_value=reply(RAW)))
        self.token = self.start(patch.object(api.requests, 'post', return_value=reply({
            'access_token': 'token-new', 'refresh_token': 'refresh-new', 'expires_in': 3600})))

    def start(self, obj):
        self.addCleanup(obj.stop)
        return obj.start()

    def connect(self):
        with patch.object(api, '_authorize', return_value=(CLIENT, 'token-old', 'refresh-old', time.time()+3600)):
            backend.dispatch('spotify_metadata', {'action': 'connect', 'clientId': CLIENT})

    def test_pkce_callback_state_and_disconnect(self):
        calls, status = [], []
        worker_done = threading.Event()
        def browser(url):
            fields = parse_qs(urlsplit(url).query)
            self.assertEqual(fields['redirect_uri'], [api.REDIRECT])
            self.assertEqual(fields['code_challenge_method'], ['S256'])
            self.assertNotIn('scope', fields)
            calls.append(fields['code_challenge'][0])
            def redirect():
                for state in ['invalid', fields['state'][0]]:
                    client = HTTPConnection(api.HOST, api.PORT, timeout=3)
                    client.request('GET', '/callback?code=example&state=' + state)
                    response = client.getresponse()
                    status.append(response.status)
                    response.read()
                    client.close()
                worker_done.set()
            worker = threading.Thread(target=redirect)
            worker.start()
            self.addCleanup(worker.join)
        with patch.object(api, '_open_browser', side_effect=browser), patch.object(api, 'PORT', 0):
            from http.server import HTTPServer
            def local_server(*args):
                server = HTTPServer(*args)
                api.PORT = server.server_port
                return server
            with patch('http.server.HTTPServer', side_effect=local_server):
                result = backend.dispatch('spotify_metadata', {'action': 'connect', 'clientId': CLIENT})
        worker_done.wait(2)
        self.assertEqual(status, [400, 200])
        self.assertEqual(result, {'redirect': api.REDIRECT, 'clientId': CLIENT, 'connected': True})
        grant = self.token.call_args.kwargs['data']
        self.assertNotIn('client_secret', grant)
        self.assertEqual(grant['code'], 'example')
        digest = hashlib.sha256(grant['code_verifier'].encode()).digest()
        self.assertEqual(calls, [base64.urlsafe_b64encode(digest).decode().rstrip('=')])
        if os.name == 'posix':
            self.assertEqual(api._path().stat().st_mode & 0o077, 0)
        self.assertFalse(api.configure({'action': 'disconnect'})['connected'])
        self.assertFalse(api.enabled())

    def test_import_ids_and_no_spotify_request_without_identity(self):
        for field in [{'Spotify Track ID': ID}, {'Track URL': 'https://open.spotify.com/intl-de/track/'+ID+'?si=test'}]:
            self.assertEqual(spotify_import.recording({'title': 'Song', 'artist': 'A', **field})['uri'], URI)
        self.assertIs(api.enrich(OLD, backend.cached), OLD)
        self.connect()
        for uri in ['', 'spotify:track:bad', 'yandex:track:' + ID, URI + '/other']:
            seed = {**OLD, 'uri': uri}
            self.assertIs(api.enrich(seed, backend.cached), seed)
        self.http.assert_not_called()

    def test_exact_metadata_in_picker_and_background_rematch(self):
        self.connect()
        good = {**SONG, 'id': 'mono:1', 'album': {'title': 'Single'}}
        wrong = {**good, 'id': 'mono:2', 'artist': 'Gucci Mane'}
        with patch('monochrome.search', return_value={'tracks': [wrong, good]}) as search:
            result = backend.dispatch('match', {'tracks': [OLD]})['matches'][0]
            self.assertEqual(result['spotify'], {'title': SONG['title'], 'artist': SONG['artist']})
            self.assertEqual(result['track'], good)
            search.assert_called_once_with(SONG['title'])
            compact = backend.dispatch('match', {'tracks': [OLD], 'force': True, 'includeCandidates': False})
            self.assertEqual(compact['matches'][0]['track'], good)
            self.assertEqual(search.call_count, 2)
        self.assertEqual(OLD['title'], 'Incorrect title')
        self.http.assert_called_once_with(api.API + 'tracks/' + ID, params={}, headers={'Authorization': 'Bearer token-old'},
                                          timeout=(2, 4), allow_redirects=False)
        self.assertEqual(api.enrich(OLD, backend.cached), SONG)
        api.configure({'action': 'disconnect'})
        self.assertIs(api.enrich(OLD, backend.cached), OLD)

    def test_refresh_and_rotated_credentials(self):
        self.connect()
        self.http.side_effect = [reply(code=401), reply(RAW)]
        self.assertEqual(api.enrich(OLD, backend.cached), SONG)
        self.assertEqual(self.token.call_args.kwargs['data']['refresh_token'], 'refresh-old')
        self.assertEqual(self.http.call_args.kwargs['headers']['Authorization'], 'Bearer token-new')
        self.assertEqual(api._access(), 'token-new')
        self.token.assert_called_once()

    def test_rate_limit_fallback_and_recovery(self):
        self.connect()
        self.http.side_effect = [reply(code=429, **{'Retry-After': '60'}), reply(RAW)]
        now = time.time()
        with patch.object(api.time, 'time', return_value=now) as clock:
            self.assertIs(api.enrich(OLD, backend.cached), OLD)
            clock.return_value += 55
            self.assertIs(api.enrich(OLD, backend.cached), OLD)
            self.http.assert_called_once()
            clock.return_value += 6
            self.assertEqual(api.enrich(OLD, backend.cached), SONG)

    def test_unavailable_relinked_and_partial_metadata(self):
        self.connect()
        self.http.side_effect = [api.requests.Timeout(), reply(code=403), reply({**RAW, 'id': 'different'}),
                                 reply({**RAW, 'uri': 'spotify:track:other'}), reply({**RAW, 'external_ids': {}})]
        for _ in range(4):
            self.assertIs(api.enrich(OLD, backend.cached), OLD)
        self.assertEqual(api.enrich(OLD, backend.cached), {**SONG, 'isrc': OLD['isrc']})

    def test_link_import_pages_keep_duplicates_and_skip_episodes(self):
        self.connect()
        self.http.side_effect = [reply({'name': 'Mix', 'public': True}),
                                 reply({'items': [{'item': RAW}, {'item': {'type': 'episode'}}], 'next': 'https://example.org'}),
                                 reply({'items': [{'track': RAW}], 'next': None})]
        preview = backend.dispatch('spotify_url', {'url': 'https://open.spotify.com/playlist/' + ID})
        self.assertTrue(preview['webApi'])
        self.assertEqual(preview['collections'][0]['tracks'], [SONG, SONG])
        self.assertEqual(preview['collections'][0]['ignored'], 1)
        self.assertEqual(self.http.call_args.kwargs['params']['offset'], 2)
        self.assertEqual(api.enrich(OLD, backend.cached), SONG)
        self.assertEqual(self.http.call_count, 3)
        self.assertTrue(all(call.args[0].startswith(api.API) for call in self.http.call_args_list))


if __name__ == '__main__':
    unittest.main()
