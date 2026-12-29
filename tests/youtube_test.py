"""Exercise opt-in searches and queued downloads using local fixtures only."""
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch, MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'music'))
import backend, android_bridge, offline, spotify_job, youtube_audio

ident = 'abcd-E_0123'
row = {'id': ident, 'source': 'youtube'}
track_id = 'youtube:' + ident
hit = {'id': ident, 'channel': 'Example - Topic', 'title': 'Example - Demo', 'duration': 60.2}
media = {'id': ident, 'url': 'https://r1.googlevideo.com/videoplayback', 'ext': 'm4a'}


def rejected(fn, *args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError('Invalid input accepted')


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    android_bridge.configure(folder, str(root / 'cache'))
    backend.CACHE = root / 'cache'
    args = {'query': 'example', 'source': 'youtube'}
    with patch.object(youtube_audio, '_extract', return_value=[hit, hit, None, dict(hit, id='../bad'),
                     dict(hit, id='12345678901', live_status='is_live')]) as lookup:
        result = android_bridge.dispatch('music', {'operation': 'search', 'args': args})
        track, = result['tracks']
        assert (track['id'], track['artist'], track['title'], track['duration']) == (track_id, 'Example', 'Demo', 60)
        assert backend.dispatch('search', args) == result
        lookup.assert_called_once_with('ytsearch15:example', flat=True)
        with patch.object(backend.monochrome, 'search', return_value={'tracks': []}):
            assert not backend.dispatch('search', {'query': 'example', 'catalogOnly': True})['tracks']
            assert lookup.call_count == 1
    bad = dict(row, id='../bad')
    with patch.object(youtube_audio, '_extract', side_effect=AssertionError('unexpected network request')):
        rejected(backend.dispatch, 'resolve', bad)
        rejected(offline.download, bad['id'], 'youtube')
        rejected(list, spotify_job.download_entries([bad]))
    for invalid in [dict(media, url='https://notgooglevideo.com/a'), dict(media, url='http://googlevideo.com/a'),
                    dict(media, id='12345678901'), dict(media, ext='../m4a')]:
        with patch.object(youtube_audio, '_extract', return_value=invalid):
            rejected(backend.dispatch, 'resolve', row)
    assert list(spotify_job.download_entries([row])) == [(track_id, row)]
    data = b'\x00\x00\x00\x18ftyp' + b'x' * 100
    response = MagicMock(status_code=206, headers={'Content-Range': f'bytes 0-{len(data)-1}/{len(data)}'})
    response.__enter__.return_value = response
    response.iter_content.return_value = [data]
    with patch.object(youtube_audio, '_extract', return_value=media), patch.object(offline.requests.Session, 'get', return_value=response):
        assert android_bridge.dispatch('resolve_track', {'track': track})['url'] == media['url']
        saved = offline.download_batch([row])[0]['file']
        assert Path(saved['nativePath']).read_bytes() == data
    with patch.object(youtube_audio, '_extract', side_effect=AssertionError('offline cache miss')):
        assert offline.download(ident, 'youtube') == saved
        assert android_bridge.dispatch('resolve_track', {'track': track})['offline']
        android_bridge.dispatch('remove_download', row)
        assert not android_bridge.dispatch('offline_file', row)
    response.iter_content.return_value = [b'<html>' + b'x' * 102]
    with patch.object(youtube_audio, '_extract', return_value=media), patch.object(offline.requests.Session, 'get', return_value=response):
        rejected(offline.download, ident, 'youtube')
        assert not list((root / 'downloads').iterdir())
print('YouTube search isolation, metadata, stream validation and offline saves passed.')
