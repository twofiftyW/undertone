"""Exercise the real download queue with synthetic audio and no network."""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend  # sets up the packaged dependencies
import android_bridge
import audio_tags
import mutagen
import spotify_job

IMAGE = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP+2O1ZHgAAAABJRU5ErkJggg==')
IDENT = '159277913216937984'
KEY = 'monochrome:' + IDENT
TRACK = dict(artist='Artist', title='Песня', album={'title': 'Record'}, artwork='https://tracks.monochrome.st/proxy/mi/22.jpg')


class AudioTagsTest(unittest.TestCase):
    def test_artwork_is_optional_and_restricted(self):
        with patch('requests.get') as fetch:
            for url in ('http://localhost/cover', 'https://other.invalid/img.jpg', 'file:///image.jpg'):
                self.assertIsNone(audio_tags.catalog_cover(url))
            fetch.assert_not_called()
            fetch.return_value.__enter__.return_value.status_code = 302
            self.assertIsNone(audio_tags.catalog_cover(TRACK['artwork']))
            self.assertFalse(fetch.call_args.kwargs['allow_redirects'])

    @unittest.skipUnless(shutil.which('ffmpeg'), 'fixture generator needs ffmpeg')
    def test_real_queue_embeds_tags_and_offline_notification_cover(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ):
            root = Path(folder)
            android_bridge.configure(root, root / 'cache')
            (root / 'library.json').write_text(json.dumps({'tracks': {KEY: TRACK}}))
            fixture = subprocess.check_output(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                'sine=duration=0.1', '-metadata', 'artist=Original', '-f', 'flac', '-'])
            job = spotify_job.start(root, {'tracks': [{'source': 'monochrome', 'id': IDENT}]}, 'download')
            with patch('monochrome.stream_url', return_value='https://music.invalid'), \
                    patch('requests.Session.get') as get, patch('audio_tags.catalog_cover', return_value=IMAGE):
                response = get.return_value.__enter__.return_value
                response.status_code = 200
                response.headers = {'Content-Length': str(len(fixture))}
                response.iter_content.return_value = [fixture]
                spotify_job.step(root, job['jobId'], 'download')
            result = spotify_job.dispatch(root, 'download_job_results', job)['items'][0]['file']
            file = Path(result['nativePath'])
            self.assertEqual(file.stat().st_size, result['bytes'])
            audio = mutagen.File(file)
            self.assertEqual(audio['artist'], ['Original'])
            self.assertEqual(audio['title'], [TRACK['title']])
            self.assertEqual(audio['album'], ['Record'])
            self.assertEqual(audio.pictures[0].data, IMAGE)
            with patch('requests.get', side_effect=AssertionError('unexpected network')):
                reply = android_bridge.dispatch('notification_art', {'track': dict(TRACK, remoteId=IDENT, source='monochrome')})
                self.assertEqual(base64.b64decode(reply['image']), IMAGE)


if __name__ == '__main__':
    unittest.main()
