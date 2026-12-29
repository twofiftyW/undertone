"""Fill missing tags in verified download staging files before publication."""
import base64
import filecmp
import json
import re
from pathlib import Path

import requests

MAX_COVER = 2 * 1024 * 1024
COVER_URL = re.compile(r'https://(?:tracks\.monochrome\.st/|apiv2\.monochrome\.st/default/)proxy/mi/[\w.-]+\.(?:jpg|jpeg|png)', re.ASCII)


def saved_tracks(root):
    # Queue creation follows an atomic library save. Snapshot once per job so
    # the worker can finish even if the UI closes or the track is removed.
    try:
        return json.loads((root / 'library.json').read_text(encoding='utf-8'))['tracks']
    except (OSError, ValueError, KeyError):
        return {}


VIDEO_COVER = re.compile(r'https://i\.ytimg\.com/vi/[a-zA-Z0-9_-]{11}/hqdefault\.jpg')


def mirror_artwork(path):
    # A home server can index the app's downloads without retaining the original
    # catalog ID. Match bytes, never just a title, duration or file size.
    for other in path.parent.glob('*' + path.suffix):
        video = re.fullmatch(r'youtube-([a-zA-Z0-9_-]{11})', other.stem)
        if not video and not re.fullmatch(r'[0-9]{17,20}', other.stem):
            continue
        try:
            if other.is_symlink() or not filecmp.cmp(path, other, shallow=False):
                continue
        except OSError:
            continue
        if video:
            return f'https://i.ytimg.com/vi/{video[1]}/hqdefault.jpg'
        original = saved_tracks(path.parent.parent).get('monochrome:' + other.stem) or {}
        return original.get('artwork')


def catalog_cover(url):
    # A synced library is untrusted. Never fetch arbitrary URLs or follow redirects.
    if not isinstance(url, str) or not (COVER_URL.fullmatch(url) or VIDEO_COVER.fullmatch(url)):
        return
    url = url.replace('https://tracks.monochrome.st/', 'https://apiv2.monochrome.st/default/')
    with requests.get(url, timeout=(3, 5), allow_redirects=False, stream=True) as response:
        if response.status_code != 200:
            return
        data = bytearray()
        for chunk in response.iter_content(65536):
            if len(data) + len(chunk) > MAX_COVER:
                return
            data.extend(chunk)
        return bytes(data)


def artwork(track, server_cover):
    try:
        if server_cover:
            uri = server_cover()
            data = base64.b64decode(uri.split(',', 1)[1], validate=True) if uri else None
        else:
            data = catalog_cover(track.get('artwork'))
        if data and len(data) <= MAX_COVER:
            if data.startswith(b'\xff\xd8\xff'):
                return 'image/jpeg', data
            if data.startswith(b'\x89PNG\r\n\x1a\n'):
                return 'image/png', data
    except (requests.RequestException, OSError, ValueError, IndexError):
        pass  # A missing cover should never prevent writing text tags.


def embed(path: Path, track, server_cover=None):
    if not track or not track.get('title'):
        return
    from mutagen import File, MutagenError
    from mutagen.flac import FLAC, Picture
    from mutagen.mp4 import MP4, MP4Cover
    from mutagen.mp3 import MP3
    from mutagen.wave import WAVE
    from mutagen.oggopus import OggOpus
    from mutagen.oggvorbis import OggVorbis
    from mutagen.id3 import APIC, TIT2, TPE1, TALB

    try:
        audio = File(path, options=[FLAC, MP4, MP3, WAVE, OggOpus, OggVorbis])
    except MutagenError:
        return
    if audio is None:
        return
    if audio.tags is None:
        audio.add_tags()
    tags = audio.tags
    mp4 = isinstance(audio, MP4)
    id3 = isinstance(audio, (MP3, WAVE))
    changed = False
    for name, atom, frame in [('title', '©nam', TIT2), ('artist', '©ART', TPE1), ('album', '©alb', TALB)]:
        value = track.get(name)
        if name == 'album' and isinstance(value, dict):
            value = value.get('title')
        if not isinstance(value, str) or not value.strip() or value in ('[Unknown Artist]', '[Unknown Album]'):
            continue
        key = atom if mp4 else frame.__name__ if id3 else name
        if not tags.get(key):
            value = value.strip()[:1024]
            tags[key] = frame(encoding=3, text=[value]) if id3 else [value]
            changed = True
    has_cover = (tags.get('covr') if mp4 else tags.getall('APIC') if id3 else
                 audio.pictures if isinstance(audio, FLAC) else tags.get('metadata_block_picture') or tags.get('coverart'))
    if not has_cover and (image := artwork(track, server_cover)):
        mime, data = image
        if mp4:
            fmt = MP4Cover.FORMAT_JPEG if mime == 'image/jpeg' else MP4Cover.FORMAT_PNG
            tags['covr'] = [MP4Cover(data, imageformat=fmt)]
        elif id3:
            tags.add(APIC(encoding=3, mime=mime, type=3, data=data))
        else:
            picture = Picture()
            picture.type, picture.mime, picture.data = 3, mime, data
            if isinstance(audio, FLAC):
                audio.add_picture(picture)
            else:
                tags['metadata_block_picture'] = [base64.b64encode(picture.write()).decode('ascii')]
        changed = True
    if changed:
        try:
            audio.save()
        except MutagenError as error:
            raise ValueError('Unable to save audio tags. Retry the download.') from error


def embedded_picture(path):
    from mutagen import File, MutagenError
    try:
        audio = File(path)
        if audio is None:
            return
        tags = audio.tags or {}
        pictures = getattr(audio, 'pictures', None)
        if pictures:
            data = pictures[0].data
        elif tags.get('covr'):
            data = bytes(tags['covr'][0])
        elif hasattr(tags, 'getall') and tags.getall('APIC'):
            data = tags.getall('APIC')[0].data
        elif tags.get('metadata_block_picture'):
            from mutagen.flac import Picture
            data = Picture(base64.b64decode(tags['metadata_block_picture'][0])).data
        else:
            return
        if len(data) <= MAX_COVER:
            return data
    except (MutagenError, OSError, ValueError, IndexError):
        return
