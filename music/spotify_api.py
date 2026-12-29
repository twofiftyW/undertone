"""Optional Spotify Web API metadata for a user's own developer application.

Authorization stays in the native engine. No client secret, playback scopes,
private playlists or library permissions are needed for public metadata.
"""
from contextlib import closing, contextmanager
import base64
import hashlib
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import time
from urllib.parse import parse_qs, urlencode, urlsplit

import requests

from spotify_import import recording, MAX_TRACKS

HOST = '127.0.0.1'
PORT = 43821
REDIRECT = f'http://{HOST}:{PORT}/callback'
TOKEN_URL = 'https://accounts.spotify.com/api/token'
API = 'https://api.spotify.com/v1/'
FAILURE = 'Spotify authorization failed. Check your Client ID and redirect URI, then try again.'


def _path():
    root = os.environ.get('UNDERTONE_DOWNLOAD_DIR')
    return Path(root).parent / 'spotify-metadata.sqlite3' if root else None


@contextmanager
def _session(write=False):
    path = _path()
    if not path:
        raise ValueError('Spotify sign-in requires the installed app.')
    path.parent.mkdir(parents=True, exist_ok=True)
    os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))
    with closing(sqlite3.connect(path, timeout=8)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA secure_delete=ON')
        if write:
            db.execute('BEGIN IMMEDIATE')
        db.execute('''CREATE TABLE IF NOT EXISTS session (
            id INTEGER PRIMARY KEY, client TEXT, token TEXT, refresh TEXT, expires REAL, retry REAL)''')
        yield db


def _open_browser(url):
    if hasattr(sys, 'getandroidapilevel'):
        from android.content import Intent
        from android.net import Uri
        from com.chaquo.python import Python
        app = Python.getPlatform().getApplication()
        app.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    elif os.name == 'nt':
        os.startfile(url)
    else:
        import subprocess
        subprocess.Popen(['xdg-open', url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _authorize(client):
    from http.server import BaseHTTPRequestHandler, HTTPServer
    verifier = secrets.token_urlsafe(64)
    state = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    url = 'https://accounts.spotify.com/authorize?' + urlencode({
        'response_type': 'code', 'client_id': client, 'redirect_uri': REDIRECT, 'state': state,
        'code_challenge': challenge, 'code_challenge_method': 'S256', 'show_dialog': 'true'})

    class Callback(BaseHTTPRequestHandler):
        timeout = 3

        def log_message(self, *args):
            pass  # never log the authorization code

        def do_GET(self):
            request = urlsplit(self.path)
            query = parse_qs(request.query)
            if (self.headers.get('Host') != f'{HOST}:{PORT}' or request.path != '/callback'
                    or query.get('state') != [state]):
                self.send_error(400)
                return
            self.server.code = query.get('code', [''])[0]
            self.send_response(200)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(b'Return to Undertone to finish connecting Spotify. You can close this tab.')

    try:
        with HTTPServer((HOST, PORT), Callback) as server:
            server.timeout = 1
            server.code = None
            _open_browser(url)
            deadline = time.monotonic() + 120
            while server.code is None and time.monotonic() < deadline:
                server.handle_request()
    except OSError as error:
        raise ValueError('Could not start Spotify sign-in. Close any other sign-in window and retry.') from error
    if not server.code:
        raise ValueError('Spotify sign-in was cancelled or timed out.')
    return _exchange(client, grant_type='authorization_code', code=server.code,
                     redirect_uri=REDIRECT, code_verifier=verifier)


def _exchange(client, **grant):
    try:
        response = requests.post(TOKEN_URL, data={'client_id': client, **grant}, timeout=(3, 5), allow_redirects=False)
        if response.status_code != 200:
            raise ValueError(FAILURE)
        data = response.json()
        refresh = data.get('refresh_token') or grant.get('refresh_token')
        token = data['access_token']
        if not isinstance(token, str) or not token or not isinstance(refresh, str) or not refresh:
            raise ValueError(FAILURE)
        return (client, token, refresh, time.time() + int(data['expires_in']))
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError, OverflowError) as error:
        raise ValueError(FAILURE) from error


def _save(db, session):
    db.execute('INSERT OR REPLACE INTO session VALUES (1, ?, ?, ?, ?, 0)', session)


def configure(args):
    action = args.get('action', 'status')
    if action == 'connect':
        if not _path():
            raise ValueError('Spotify sign-in requires the installed app.')
        client = str(args.get('clientId') or '').strip()
        if not re.fullmatch('[a-zA-Z0-9]{32}', client):
            raise ValueError('Enter your 32-character Spotify Client ID.')
        session = _authorize(client)
        with _session(write=True) as db:
            _save(db, session)
    elif action == 'disconnect':
        with _session(write=True) as db:
            db.execute('DELETE FROM session')
    elif action != 'status':
        raise ValueError('Unknown Spotify settings action.')
    path = _path()
    if path and path.is_file():
        with _session() as db:
            row = db.execute('SELECT client FROM session WHERE id=1').fetchone()
            if row:
                return {'connected': True, 'clientId': row['client'], 'redirect': REDIRECT}
    return {'connected': False, 'redirect': REDIRECT}


def _access(rejected=None):
    # Serialized refresh also covers desktop background imports in a second process.
    with _session(write=True) as db:
        row = db.execute('SELECT * FROM session WHERE id=1').fetchone()
        if not row or row['retry'] > time.time():
            return None
        if row['token'] != rejected and row['expires'] > time.time() + 60:
            return row['token']
        try:
            updated = _exchange(row['client'], grant_type='refresh_token', refresh_token=row['refresh'])
        except ValueError:
            db.execute('UPDATE session SET retry=?', (time.time() + 60,))
            return None
        _save(db, updated)
        return updated[1]


def _get(endpoint, **params):
    try:
        token = None
        for attempt in range(2):
            token = _access(token)
            if not token:
                return None
            response = requests.get(API + endpoint, params=params, headers={'Authorization': 'Bearer ' + token},
                                    timeout=(2, 4), allow_redirects=False)
            if response.status_code == 200:
                data = response.json()
                return data if isinstance(data, dict) else None
            if response.status_code == 401 and not attempt:
                continue
            if response.status_code == 429 or response.status_code >= 500:
                retry = response.headers.get('Retry-After', '')
                delay = max(1, int(retry)) if retry.isdigit() else 30
                with _session(write=True) as db:
                    db.execute('UPDATE session SET retry=max(retry, ?) WHERE token=?', (time.time() + delay, token))
            return None
    except (requests.RequestException, ValueError, OSError, sqlite3.Error):
        return None


def enabled():
    try:
        return configure({})['connected']
    except (sqlite3.Error, OSError):
        return False


def _track(ident):
    data = _get('tracks/' + ident)
    if not data or data.get('type') != 'track' or data.get('id') != ident or data.get('is_local'):
        return {'error': True}
    song = recording(data)
    if not song or song['uri'] != 'spotify:track:' + ident:
        return {'error': True}
    return song


def enrich(seed, cached):
    """Use the Spotify ID, never a fuzzy Spotify search or a playlist position."""
    match = re.fullmatch(r'spotify:track:([a-zA-Z0-9]{22})', str(seed.get('uri') or ''))
    if not match or not enabled():
        return seed
    ident = match[1]
    try:
        data = cached('spotify-track-v1', ident, lambda: _track(ident), 86400)
    except (ValueError, TypeError, OSError):
        return seed
    if not isinstance(data, dict) or data.get('uri') != seed['uri'] or not data.get('title') or not data.get('artist'):
        return seed
    return {**seed, **{key: value for key, value in data.items() if value}}


def playlist(ident, cached=None):
    """Use only fixed Web API paths, never a response's next URL with our bearer token."""
    if not enabled() or not re.fullmatch('[a-zA-Z0-9]{22}', ident):
        return None
    info = _get('playlists/' + ident, fields='name,public')
    if not info or info.get('public') is not True:
        return None
    songs, offset, ignored = [], 0, 0
    seen = set()
    # Keep interactive link imports within the native bridge deadline.
    deadline = time.monotonic() + 90
    while offset < MAX_TRACKS and time.monotonic() < deadline:
        page = _get(f'playlists/{ident}/items', offset=offset, limit=50)
        if not page or not isinstance(page.get('items'), list):
            return None
        for item in page['items']:
            raw = (item.get('item') or item.get('track')) if isinstance(item, dict) else None
            song = recording(raw) if isinstance(raw, dict) and raw.get('type') == 'track' and not raw.get('is_local') else None
            if song and song['uri'] and song['uri'] == 'spotify:track:' + str(raw.get('id')):
                songs.append(song)
                # Avoid one more network request per song when the native worker
                # later matches a playlist with complete Web API metadata.
                if cached and song['uri'] not in seen and song['duration'] and song['isrc']:
                    seen.add(song['uri'])
                    try:
                        cached('spotify-track-v1', raw['id'], lambda: song, 86400, force=True)
                    except OSError:
                        pass
            else:
                ignored += 1
        if not page.get('next'):
            if songs and len(songs) <= MAX_TRACKS:
                return {'name': str(info.get('name') or 'Spotify playlist')[:160], 'kind': 'playlist',
                        'tracks': songs, 'ignored': ignored, 'sourceUrl': 'https://open.spotify.com/playlist/' + ident}
            return None
        if not page['items']:
            return None
        offset += len(page['items'])
    return None
