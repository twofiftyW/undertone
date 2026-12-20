import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend
import yandex_import


class YandexImportTest(unittest.TestCase):
    def test_native_export_formats(self):
        song = {'track': {'title': 'Sky', 'artists': [{'name': 'Mira'}], 'durationMs': 205000, 'albums': [{'title': 'Glow'}]}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'export'
            for ext, text in [('json', json.dumps({'result': {'tracks': [song, song]}})),
                              ('txt', 'Mira – Sky\nMira - Sky'), ('csv', 'Исполнитель;Трек\nMira;Sky\nMira;Sky')]:
                path.write_text(text, encoding='utf-8-sig')
                args = {'path': str(path), 'filename': 'yandex%3AList.' + ext}
                result = backend.dispatch('spotify_parse', args)
                self.assertEqual(result['total'], 2)
                entry = result['collections'][0]
                self.assertEqual(entry['provider'], 'Yandex Music')
                self.assertEqual([r['title'] for r in entry['tracks']], ['Sky', 'Sky'])
                if ext == 'json':
                    self.assertEqual(entry['tracks'][0]['album'], 'Glow')
                    self.assertEqual(entry['tracks'][0]['duration'], 205)

    @patch('requests.get')
    def test_public_links(self, get):
        response = get.return_value.__enter__.return_value
        response.status_code = 200
        response.iter_content.return_value = [b'{"result":{"tracks":[{"title":"Test","artist":"Artist"}]}}']
        for path, target in [('/users/name/playlists/42', '/users/name/playlists/42'), ('/playlists/12345678', '/playlist/12345678')]:
            result = backend.dispatch('yandex_url', {'url': 'https://music.yandex.ru' + path + '?from=share'})
            self.assertEqual(get.call_args.args[0], 'https://api.music.yandex.net' + target)
            self.assertFalse(get.call_args.kwargs['allow_redirects'])
            self.assertEqual(result['total'], 1)
        get.reset_mock()
        for url in ['https://music.yandex.ru@localhost/playlists/12345678', 'https://music.yandex.ru/users/../playlists/1']:
            with self.assertRaises(ValueError):
                yandex_import.public_playlist(url)
        get.assert_not_called()


if __name__ == '__main__':
    unittest.main()
