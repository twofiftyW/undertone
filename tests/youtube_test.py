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
    response = MagicMock(status_code=206, url=media['url'], headers={'Content-Range': f'bytes 0-{len(data)-1}/{len(data)}'})
    response.__enter__.return_value = response
    response.iter_content.return_value = [data]
    with patch.object(youtube_audio, '_extract', return_value=media), patch.object(offline.requests.Session, 'get', return_value=response):
        assert android_bridge.dispatch('resolve_track', {'track': track})['url'] == media['url']
        saved = offline.download_batch([row])[0]['file']
        assert Path(saved['nativePath']).read_bytes() == data
    with patch.object(youtube_audio, '_extract', side_effect=AssertionError('offline cache miss')):
        assert offline.download(ident, 'youtube') == saved
        for retry in (False, True):
            args = dict(row, force=retry, buffered=retry)
            assert backend.dispatch('resolve', args) == {'url': saved['nativePath'], 'offline': True}
            assert android_bridge.dispatch('resolve_track', {'track': track, 'buffered': retry})['url'] == saved['nativePath']
        assert android_bridge.dispatch('resolve_track', {'track': track})['offline']
        android_bridge.dispatch('remove_download', row)
        assert not android_bridge.dispatch('offline_file', row)
    response.iter_content.return_value = [b'<html>' + b'x' * 102]
    with patch.object(youtube_audio, '_extract', return_value=media), patch.object(offline.requests.Session, 'get', return_value=response):
        rejected(offline.download, ident, 'youtube')
        assert not list((root / 'downloads').iterdir())
    response.iter_content.return_value = [data]
    redirect = MagicMock(status_code=302, headers={'Location': 'https://r2.googlevideo.com/videoplayback'})
    final = MagicMock(status_code=206, url=redirect.headers['Location'], headers=response.headers)
    final.__enter__.return_value = final
    final.iter_content.return_value = [data]
    with patch.object(youtube_audio, '_extract', return_value=media), patch.object(offline.requests.Session, 'get', side_effect=[redirect, final, redirect, final]) as get:
        assert backend.dispatch('resolve', row)['url'] == final.url
        staged = android_bridge.dispatch('resolve_track', {'track': track, 'buffered': True})
        assert staged['offline'] and Path(staged['url']).read_bytes() == data
        assert not android_bridge.dispatch('list_downloads', {})
        assert not android_bridge.dispatch('offline_file', row)
        assert all(not c.kwargs['allow_redirects'] for c in get.call_args_list)
        assert get.call_args_list[0].kwargs['headers'] == get.call_args_list[1].kwargs['headers']
        assert get.call_count == 4
    redirect.headers['Location'] = 'https://notgooglevideo.com/videoplayback'
    with patch.object(youtube_audio, '_extract', return_value=media), patch.object(offline.requests.Session, 'get', return_value=redirect) as get:
        rejected(backend.dispatch, 'resolve', row)
        assert get.call_count == 1
    alternative = dict(media, url='https://r3.googlevideo.com/videoplayback', ext='webm', protocol='https', vcodec='none')
    final.url = alternative['url']
    final.iter_content.return_value = [b'\x1aE\xdf\xa3'+b'x'*12]
    with patch.object(youtube_audio, '_extract', return_value=dict(media, formats=[alternative])), patch.object(offline.requests.Session, 'get', side_effect=[MagicMock(status_code=403), final]):
        result = backend.dispatch('resolve', row)
        assert result['format'] == 'webm' and result['url'] == alternative['url']
print('YouTube search isolation, metadata, stream validation and offline saves passed.')
