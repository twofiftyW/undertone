"""Import playlist metadata only. Never forward credentials or fetch user-chosen hosts."""
import csv
import io
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from spotify_import import collection, file_labels, MAX_FILE, MAX_TRACKS

LINK_ERROR = 'Use a public Yandex Music playlist link or choose an export file.'
FILE_ERROR = 'No songs found. Choose a Yandex Music JSON, CSV or Artist – Title text file.'


def public_playlist(value):
    import requests
    url = urlsplit(value.strip())
    if url.scheme != 'https' or url.netloc not in {'music.yandex.' + tld for tld in ('ru', 'com', 'by', 'kz', 'uz')}:
        raise ValueError(LINK_ERROR)
    path = url.path.rstrip('/')
    modern = re.fullmatch(r'/playlists/((?:lk\.)?[a-zA-Z0-9_-]{8,80})', path)
    if modern:
        endpoint = '/playlist/' + modern[1]
    elif re.fullmatch(r'/users/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,80}/playlists/[0-9]{1,16}', path):
        endpoint = path
    else:
        raise ValueError(LINK_ERROR)
    try:
        with requests.get('https://api.music.yandex.net' + endpoint, timeout=(6, 20),
                          stream=True, allow_redirects=False) as response:
            if response.status_code != 200:
                raise ValueError(LINK_ERROR)
            data = bytearray()
            for chunk in response.iter_content(65536):
                data.extend(chunk)
                if len(data) > MAX_FILE:
                    raise ValueError(LINK_ERROR)
        result = from_json(json.loads(data), 'Yandex Music')
    except (requests.RequestException, ValueError) as error:
        raise ValueError(LINK_ERROR) from error
    for playlist in result['collections']:
        playlist['sourceUrl'] = 'https://music.yandex.ru' + path
    return result


def from_json(data, name):
    if isinstance(data, dict):
        data = data.get('result', data)
    if isinstance(data, list):
        data = {'playlists': data} if data and all(isinstance(p, dict) and 'tracks' in p for p in data) else {'tracks': data}
    if not isinstance(data, dict):
        raise ValueError(FILE_ERROR)
    playlists = []
    remaining = MAX_TRACKS
    for raw in data.get('playlists') or [data]:
        if not isinstance(raw, dict):
            continue
        items = raw.get('tracks') or raw.get('items') or []
        if not isinstance(items, list):
            continue
        rows = []
        for item in items:
            if not isinstance(item, dict):
                continue
            row = item.get('track', item)
            if not isinstance(row, dict):
                row = item
            albums = row.get('albums')
            if isinstance(albums, list) and albums:
                row = dict(row, album=albums[0])
            rows.append(row)
        title = str(raw.get('title') or raw.get('name') or name)
        kind = 'liked' if title.lower() in ('мне нравится', 'liked songs', 'любимое') else 'playlist'
        entry = collection(title, rows, kind, remaining=remaining, provider='Yandex Music')
        if entry:
            entry['ignored'] = len(items) - len(entry['tracks'])
            entry['partial'] = isinstance(raw.get('trackCount'), int) and raw['trackCount'] > len(items)
            playlists.append(entry)
            remaining -= len(entry['tracks'])
    if not playlists:
        raise ValueError(FILE_ERROR)
    return {'collections': playlists, 'total': MAX_TRACKS - remaining}


def parse(path, filename):
    filename = Path(filename)
    if path.stat().st_size > MAX_FILE:
        raise ValueError(FILE_ERROR)
    try:
        text = path.read_text(encoding='utf-8-sig')
        if filename.suffix.lower() == '.json':
            raw = json.loads(text)
            result = from_json(raw, filename.stem)
            if isinstance(raw, list) or isinstance(raw, dict) and not any(k in raw for k in ('title', 'name', 'playlists')):
                file_labels(result['collections'], filename.stem)
            return result
        if filename.suffix.lower() == '.csv':
            header = text.partition('\n')[0]
            rows = csv.DictReader(io.StringIO(text), delimiter=max(',;\t', key=header.count))
            fields = {'название': 'title', 'трек': 'title', 'название трека': 'title', 'исполнитель': 'artist',
                      'исполнители': 'artists', 'артист': 'artist', 'альбом': 'album'}
            rows.fieldnames = [fields.get(k.strip().casefold(), k.strip()) for k in rows.fieldnames or []]
        else:
            rows = ({'artist': pair[0], 'title': pair[1]} for line in text.splitlines()
                    if len(pair := re.split(r'\s+[-–—]\s+', line, maxsplit=1)) == 2)
        tracks = []
        for row in rows:
            if len(tracks) >= MAX_TRACKS:
                raise ValueError('Import up to 20,000 songs at a time. Split this export into smaller files.')
            tracks.append(row)
        result = from_json(tracks, filename.stem)
        file_labels(result['collections'], filename.stem)
        return result
    except (UnicodeError, json.JSONDecodeError, csv.Error) as error:
        raise ValueError(FILE_ERROR) from error
