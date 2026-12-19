"""Paired Android-to-PC copies over real loopback TLS."""
import hashlib
import io
import json
from pathlib import Path
import tempfile
import threading
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "music"))
import android_bridge
import device_sync
from discovery_test import pair_with_decision


class PhoneTransfer(unittest.TestCase):
    def test_roundtrip(self):
        with tempfile.TemporaryDirectory() as folder:
            pc, phone = (Path(folder) / name for name in ('pc', 'phone'))
            pc.mkdir()
            phone.mkdir()
            server = device_sync.LibraryServer(pc, '127.0.0.1')
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            address = '127.0.0.1:' + str(server.server_port)
            with self.assertRaises(ValueError):
                device_sync.connection(address, server.fingerprint, path='/push', body={})
            pair_with_decision(phone, server)
            android_bridge.configure(str(phone), str(phone / 'cache'))
            payload = b'RIFF' + b'hello' * 80000
            digest = hashlib.sha256(payload).hexdigest()
            name = digest + '.wav'
            key = 'local:' + digest
            (phone / 'audio').mkdir()
            (phone / 'downloads').mkdir()
            (phone / 'audio' / name).write_bytes(payload)
            (phone / 'downloads' / 'nav-track.flac').write_bytes(b'fLaC' + payload)
            remote = 'navidrome:track'
            library = dict(version=1, liked=[key], imports=[key], cloud={'private': True},
                           playlists=[dict(id='mix', name='Mix', trackIds=[key, remote, key])],
                           tracks={key: dict(id=key, title='Tone', source='local', fileId=name, nativePath='/phone'),
                                   remote: dict(id=remote, title='Saved', source='navidrome', remoteId='track')})
            (phone / 'library.json').write_text(json.dumps(library))
            inbox = pc / 'link' / 'incoming.json'
            self.assertEqual(android_bridge.dispatch('link_push', {'audio': False})['copied'], 0)
            meta = json.loads(inbox.read_text())
            self.assertNotIn('cloud', meta['library'])
            self.assertNotIn('nativePath', meta['library']['tracks'][key])
            self.assertFalse((pc / 'audio' / name).exists())
            with self.assertRaises(ValueError):
                device_sync.push(phone)
            inbox.unlink()
            self.assertEqual(android_bridge.dispatch('link_push', {'audio': True})['copied'], 2)
            result = json.loads(inbox.read_text())
            self.assertEqual(result['deviceId'], meta['deviceId'])
            self.assertEqual(result['recipient'], server.devices['deviceId'])
            self.assertEqual(result['library']['playlists'], library['playlists'])
            self.assertEqual(Path(result['library']['tracks'][key]['nativePath']).read_bytes(), payload)
            self.assertEqual(Path(result['library']['downloads'][remote]['nativePath']).read_bytes(), b'fLaC' + payload)
            inbox.unlink()
            self.assertEqual(device_sync.push(phone)['copied'], 0)
            inbox.unlink()
            (pc / 'audio' / name).write_bytes(b'different')
            with self.assertRaisesRegex(ValueError, 'different recording'):
                device_sync.push(phone)
            self.assertFalse(inbox.exists())
            self.assertEqual((pc / 'audio' / name).read_bytes(), b'different')

    def test_truncated_or_corrupt_uploads_leave_no_file(self):
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / 'recording.wav'
            for size in (2, 4):
                with self.assertRaises(ValueError):
                    device_sync.receive_audio(io.BytesIO(b'ab'), dest, size, '0' * 64)
                self.assertEqual(list(dest.parent.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
