"""Opt-in library transfers between a phone and PC over pinned TLS on the LAN."""
from __future__ import annotations
import copy
from collections import deque
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time

MAX_LIBRARY = 64 * 1024 * 1024
MAX_AUDIO = 512 * 1024 * 1024
LINK_PORT = 47832
PHONE_PORT = 47833
PHONE_SCAN_PORT = 47834
DISCOVERY_QUERY = b'UNDERTONE/1 FIND '
DISCOVERY_REPLY = b'UNDERTONE/1 PC '
PHONE_QUERY = b'UNDERTONE/1 FIND-PHONE '
PHONE_REPLY = b'UNDERTONE/1 PHONE '
PHONE_INVITE = b'UNDERTONE/1 INVITE '
PHONE_ACK = b'UNDERTONE/1 RECEIVED '
MAX_DISCOVERY_PACKET = 512
LOCAL_NAME = re.compile(r'[a-f0-9]{64}\.[a-z0-9]{1,10}\Z')
DOWNLOAD_NAME = re.compile(r'(?:\d{17,20}\.flac|nav-[A-Za-z0-9_-]{1,96}\.(?:flac|mp3|m4a|ogg|opus|webm|wav)|youtube-[A-Za-z0-9_-]{11}\.(?:m4a|webm|opus|mp3|ogg))\Z')


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def atomic_json(path, data):
    path = Path(path)
    temporary = path.with_suffix('.tmp')
    with temporary.open('w', encoding='utf-8') as out:
        os.chmod(temporary, 0o600)
        json.dump(data, out, ensure_ascii=False)
        out.flush()
        os.fsync(out.fileno())
    temporary.replace(path)


def lan_address(value):
    try:
        address = ipaddress.ip_address(value)
        return address.version == 4 and (address.is_loopback or any(address in ipaddress.ip_network(block) for block in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16')))
    except ValueError:
        return False


class DiscoveryHandler(socketserver.BaseRequestHandler):
    def handle(self):
        packet, sock = self.request
        if len(packet) <= MAX_DISCOVERY_PACKET and lan_address(self.client_address[0]):
            reply = self.server.response(packet, self.client_address[0])
            if reply is not None:
                sock.sendto(reply, self.client_address)


def display_name(value, fallback):
    return ''.join(c for c in value if c.isprintable()).strip()[:80] or fallback


def read_name(raw):
    try:
        name = raw.decode('utf-8').strip()
    except UnicodeError:
        return None
    return name if 0 < len(name) <= 80 and name.isprintable() else None


class DiscoveryServer(socketserver.UDPServer):
    max_packet_size = MAX_DISCOVERY_PACKET + 1
    query = DISCOVERY_QUERY
    reply = DISCOVERY_REPLY

    def __init__(self, address, name=None):
        self.name = display_name(socket.gethostname(), 'Undertone PC') if name is None else name
        self.instance = secrets.token_hex(8).encode()
        self.announcement = self.instance + b' ' + self.name.encode('utf-8')
        super().__init__(address, DiscoveryHandler)

    def response(self, packet, ip):
        if packet.startswith(self.query):
            nonce = packet[len(self.query):]
            if re.fullmatch(b'[0-9a-f]{32}', nonce):
                return self.reply + nonce + b' ' + self.announcement


class PhonePresence(DiscoveryServer):
    """Announce this phone only while its foreground connection dialog is open."""
    query = PHONE_QUERY
    reply = PHONE_REPLY

    def __init__(self, name, host='0.0.0.0', port=PHONE_PORT):
        super().__init__((host, port), display_name(name, 'Android phone'))
        self.pending = deque(maxlen=8)
        self.recent = deque(maxlen=64)
        self.lock = threading.Lock()
        threading.Thread(target=self.serve_forever, args=(0.1,), daemon=True).start()

    def response(self, packet, ip):
        if not packet.startswith(PHONE_INVITE):
            return super().response(packet, ip)
        fields = packet[len(PHONE_INVITE):].split(b' ', 2)
        if len(fields) != 3:
            return None
        target_id, nonce, raw_name = fields
        name = read_name(raw_name)
        if target_id != self.instance or not re.fullmatch(b'[0-9a-f]{32}', nonce) or not name:
            return None
        with self.lock:
            if (ip, nonce) not in self.recent:
                self.recent.append((ip, nonce))
                self.pending.append((time.monotonic(), {'name': name, 'address': f'{ip}:{LINK_PORT}'}))
        return PHONE_ACK + target_id + b' ' + nonce

    def take_invitation(self):
        with self.lock:
            while self.pending:
                timestamp, invitation = self.pending.popleft()
                if time.monotonic() - timestamp < 30:
                    return invitation
        return None

    def close(self):
        self.shutdown()
        self.server_close()
        with self.lock:
            self.pending.clear()


def probe_replies(packet, targets, timeout, listen_port=0):
    ports = {port for _, port in targets}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        if listen_port:
            try:
                sock.bind(('', listen_port))
            except OSError as error:
                raise ValueError('Phone search needs UDP port 47834. Try again when the port is free.') from error
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        start = time.monotonic()
        for attempt in range(1, 4):
            for target in targets:
                try:
                    sock.sendto(packet, target)
                except OSError:
                    continue  # A network interface may have gone away during discovery.
            deadline = start + timeout * attempt / 3
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                sock.settimeout(remaining)
                try:
                    reply, (ip, port) = sock.recvfrom(MAX_DISCOVERY_PACKET + 1)
                except TimeoutError:
                    break
                except ConnectionResetError:
                    continue  # Windows reports an unreachable UDP peer through recvfrom.
                except OSError as error:
                    if getattr(error, 'winerror', None) == 10040:  # oversized datagram
                        continue
                    raise
                if port in ports and lan_address(ip) and len(reply) <= MAX_DISCOVERY_PACKET:
                    yield reply, (ip, port)


def find_devices(targets, timeout, phones, listen_port=0):
    targets = tuple(targets)
    nonce = secrets.token_hex(16).encode()
    query = (PHONE_QUERY if phones else DISCOVERY_QUERY) + nonce
    prefix = (PHONE_REPLY if phones else DISCOVERY_REPLY) + nonce + b' '
    devices = {}
    instances = set()
    for packet, (ip, port) in probe_replies(query, targets, timeout, listen_port):
        if not packet.startswith(prefix):
            continue
        instance, _, raw_name = packet[len(prefix):].partition(b' ')
        address = f'{ip}:{port}'
        if not re.fullmatch(b'[0-9a-f]{16}', instance) or instance in instances or address in devices:
            continue
        name = read_name(raw_name)
        if name:
            devices[address] = {'name': name, 'address': address}
            if phones:
                devices[address]['id'] = instance.decode('ascii')
            instances.add(instance)
            if len(devices) == 64:
                break
    return sorted(devices.values(), key=lambda device: (device['name'].casefold(), device['address']))


def discover(targets=None, timeout=2.4):
    """Find enabled Undertone PCs. Only the UDP sender supplies the TLS endpoint."""
    if targets is None:
        targets = [('255.255.255.255', LINK_PORT)]
    return find_devices(targets, timeout, phones=False)


def desktop_broadcasts():
    addresses = {'255.255.255.255'}
    try:
        if os.name == 'nt':
            # Read interface masks through the Windows .NET API, independent of system language.
            script = """foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
              if ($nic.OperationalStatus -ne 'Up') { continue }
              foreach ($entry in $nic.GetIPProperties().UnicastAddresses) {
                if ($entry.Address.AddressFamily -eq 'InterNetwork') {
                  $entry.Address.IPAddressToString + '/' + $entry.IPv4Mask.IPAddressToString
                }
              }
            }"""
            result = subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script],
                                             timeout=3, creationflags=subprocess.CREATE_NO_WINDOW, stderr=subprocess.DEVNULL)
            interfaces = result.decode('ascii').splitlines()
        else:
            rows = json.loads(subprocess.check_output(['ip', '-j', '-4', 'addr', 'show', 'up'], timeout=3))
            interfaces = [f"{row['local']}/{row['prefixlen']}" for nic in rows for row in nic.get('addr_info', [])]
        for interface in interfaces:
            network = ipaddress.IPv4Interface(interface)
            if lan_address(str(network.ip)) and not network.ip.is_loopback and network.network.prefixlen < 31:
                addresses.add(str(network.network.broadcast_address))
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return sorted(addresses)


def discover_phones(targets=None, timeout=2.4):
    if targets is None:
        targets = [(broadcast, PHONE_PORT) for broadcast in desktop_broadcasts()]
        # Broadcast replies arrive as unicast, so a firewall rule needs a known destination port.
        return find_devices(targets, timeout, phones=True, listen_port=PHONE_SCAN_PORT)
    return find_devices(targets, timeout, phones=True)


def invite_phone(address, phone_id, timeout=1.2):
    match = re.fullmatch(r'(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})', str(address))
    if not match or not lan_address(match[1]) or not 1 <= int(match[2]) <= 65535 or not re.fullmatch('[0-9a-f]{16}', str(phone_id)):
        raise ValueError('Choose an available phone.')
    target = (match[1], int(match[2]))
    nonce = secrets.token_hex(16).encode()
    invitation = phone_id.encode() + b' ' + nonce
    name = display_name(socket.gethostname(), 'Undertone PC').encode('utf-8')
    for reply, peer in probe_replies(PHONE_INVITE + invitation + b' ' + name, [target], timeout):
        if peer == target and reply == PHONE_ACK + invitation:
            return True
    raise ValueError('The phone did not respond. Open Connect PC on the phone and search again.')


def audio_names(track):
    folder = 'audio' if track.get('source') == 'local' else 'downloads'
    if folder == 'audio':
        name = str(track.get('fileId') or '')
        names = [name] if LOCAL_NAME.fullmatch(name) else []
    elif track.get('source') == 'monochrome' and re.fullmatch(r'\d{17,20}', str(track.get('remoteId') or '')):
        names = [str(track['remoteId']) + '.flac']
    elif track.get('source') == 'navidrome' and re.fullmatch(r'[A-Za-z0-9_-]{1,96}', str(track.get('remoteId') or '')):
        names = ['nav-' + track['remoteId'] + '.' + ext for ext in ('flac','mp3','m4a','ogg','opus','webm','wav')]
    elif track.get('source') == 'youtube' and re.fullmatch(r'[A-Za-z0-9_-]{11}', str(track.get('remoteId') or '')):
        names = ['youtube-' + track['remoteId'] + '.' + ext for ext in ('m4a', 'webm', 'opus', 'mp3', 'ogg')]
    else:
        names = []
    return [(folder, name) for name in names]


def manifest(root, device_id, include_audio=True):
    root = Path(root).resolve()
    library_path = root / 'library.json'
    if library_path.stat().st_size > MAX_LIBRARY:
        raise ValueError('The PC library is too large to copy.')
    library = json.loads(library_path.read_text(encoding='utf-8'))
    if library.get('version') != 1 or not isinstance(library.get('tracks'), dict):
        raise ValueError('The PC library could not be read.')
    library = copy.deepcopy(library)
    files = []
    library['downloads'] = {}
    library.pop('cloud', None)
    for track_id, track in library['tracks'].items():
        track.pop('nativePath', None)
        track.pop('uri', None)
        if not include_audio:
            continue
        for folder, name in audio_names(track):
            path = root / folder / name
            if not path.is_file() or path.is_symlink() or path.resolve().parent != root / folder or not 0 < path.stat().st_size <= MAX_AUDIO:
                continue
            key = hashlib.sha256((folder + '/' + name).encode()).hexdigest()
            files.append({'key': key, 'folder': folder, 'name': name, 'trackId': track_id, 'bytes': path.stat().st_size, 'sha256': digest(path)})
            break
    library.pop('pcLink', None)
    return {'version': 1, 'deviceId': device_id, 'library': library, 'files': files, 'bytes': sum(f['bytes'] for f in files)}


def phone_manifest(root, include_audio):
    identity = root / 'link-identity.json'
    if not identity.exists():
        atomic_json(identity, secrets.token_hex(16))
    data = manifest(root, json.loads(identity.read_text()), include_audio)
    return data


def incoming_library(root, data):
    """Validate metadata independently of the phone. Rebuild paths on the PC."""
    library = data['library']
    tracks = library['tracks']
    files = data['files']
    if (data.get('version') != 1 or library.get('version') != 1 or not isinstance(tracks, dict)
            or not re.fullmatch('[a-f0-9]{32}', data['deviceId'])
            or not isinstance(files, list) or len(files) > 20000):
        raise ValueError('Unsupported phone library.')
    for key in ('liked', 'imports', 'playlists', 'followedArtists'):
        if not isinstance(library.get(key, []), list):
            raise ValueError('Invalid phone library.')
    def check_ids(ids):
        if not isinstance(ids, list) or any(not isinstance(i, str) or i not in tracks for i in ids):
            raise ValueError('Invalid song list.')
    check_ids(library['liked'])
    check_ids(library['imports'])
    for playlist in library['playlists']:
        if not isinstance(playlist['name'], str) or not isinstance(playlist['id'], str):
            raise ValueError('Invalid playlist.')
        check_ids(playlist['trackIds'])
    if any(not isinstance(artist, dict) or not isinstance(artist.get('name'), str) for artist in library.get('followedArtists', [])):
        raise ValueError('Invalid artist list.')
    library['downloads'] = {}
    library.pop('cloud', None)
    for ident, track in tracks.items():
        if (ident in ('__proto__', 'constructor', 'prototype') or track['id'] != ident
                or not isinstance(track.get('title'), str)):
            raise ValueError('Invalid song.')
        track.pop('nativePath', None)
        track.pop('uri', None)
        if 'fileId' in track and not LOCAL_NAME.fullmatch(str(track['fileId'])):
            track.pop('fileId')
    missing = {}
    for entry in files:
        name, folder, size = entry['name'], entry['folder'], entry['bytes']
        track = tracks[entry['trackId']]
        key = hashlib.sha256((folder + '/' + name).encode()).hexdigest()
        if (key != entry['key'] or not isinstance(size, int) or not 0 < size <= MAX_AUDIO
                or not re.fullmatch('[a-f0-9]{64}', entry['sha256'])
                or (folder, name) not in audio_names(track)):
            raise ValueError('Invalid phone audio information.')
        directory = root / folder
        directory.mkdir(exist_ok=True)
        dest = directory / name
        if directory.resolve() != directory or dest.is_symlink():
            raise ValueError('Invalid audio destination.')
        if folder == 'audio':
            if name.split('.')[0] != entry['sha256'] or dest.suffix not in LOCAL_EXTENSIONS:
                raise ValueError('Invalid local recording.')
            track['nativePath'] = str(dest)
        else:
            library['downloads'][entry['trackId']] = {'nativePath': str(dest), 'bytes': size}
        if dest.exists():
            if dest.stat().st_size != size or digest(dest) != entry['sha256']:
                raise ValueError('A different recording already exists on the PC. Retry without saved audio.')
        else:
            missing[key] = (dest, size, entry['sha256'])
    if sum(item[1] for item in missing.values()) + 40 * 1024 * 1024 > shutil.disk_usage(root).free:
        raise ValueError('The PC needs more free space. Retry without saved audio.')
    return missing


LOCAL_EXTENSIONS = {'.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.webm', '.aac', '.mp4', '.oga', '.aiff', '.aif', '.wma', '.audio'}


def receive_audio(stream, dest, length, expected):
    import tempfile
    partial = None
    try:
        with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as out:
            partial = Path(out.name)
            hasher = hashlib.sha256()
            remaining = length
            while remaining:
                chunk = stream.read(min(128 * 1024, remaining))
                if not chunk:
                    raise ValueError('Audio transfer interrupted.')
                out.write(chunk)
                hasher.update(chunk)
                remaining -= len(chunk)
            out.flush()
            os.fsync(out.fileno())
        if hasher.hexdigest() != expected:
            raise ValueError('The audio checksum did not match.')
        # Publish only a complete file and never replace a concurrent PC download.
        os.link(partial, dest)
    finally:
        if partial:
            partial.unlink(missing_ok=True)


def push(root, include_audio=True, progress=None):
    root = Path(root).resolve()
    link = json.loads((root / 'pc-link.json').read_text())
    def post(path, body):
        client, response, _ = connection(link['address'], link['fingerprint'], link['token'], path, body)
        try:
            return json.loads(response.read(2 * 1024 * 1024))
        finally:
            client.close()
    data = phone_manifest(root, include_audio)
    try:
        plan = post('/push', data)
    except ValueError as error:
        if str(error) == 'Not found':
            raise ValueError('Update Undertone on the PC to receive songs.') from error
        raise
    batch = plan['id']
    if not re.fullmatch('[a-f0-9]{32}', batch):
        raise ValueError('Invalid PC transfer ID.')
    wanted = set(plan['missing'])
    copied = 0
    for entry in data['files']:
        key = entry['key']
        if key not in wanted:
            continue
        if progress:
            progress(copied, len(plan['missing']), entry['name'])
        directory = root / entry['folder']
        path = directory / entry['name']
        if path.is_symlink() or path.resolve().parent != directory or path.stat().st_size != entry['bytes']:
            raise ValueError('This recording changed during transfer.')
        with path.open('rb') as audio:
            post('/push/' + batch + '/' + key, audio)
        wanted.remove(key)
        copied += 1
    post('/push/' + batch + '/finish', {})
    return {'copied': copied, 'playlists': len(data['library']['playlists'])}



def certificate(root):
    directory = Path(root) / 'link'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = directory / 'server.key'
    cert = directory / 'server.crt'
    if not key.is_file() or not cert.is_file():
        if os.name == 'nt':
            from datetime import datetime, timedelta, timezone
            from cryptography import x509
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import ec
            private_key = ec.generate_private_key(ec.SECP256R1())
            name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'Undertone PC')])
            now = datetime.now(timezone.utc)
            certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                           .public_key(private_key.public_key()).serial_number(x509.random_serial_number())
                           .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=3650))
                           .sign(private_key, hashes.SHA256()))
            key.write_bytes(private_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            cert.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
        else:
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', str(key), '-out', str(cert), '-days', '3650', '-subj', '/CN=Undertone PC'], check=True, capture_output=True, timeout=15)
        key.chmod(0o600)
    fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
    return key, cert, fingerprint


class LibraryServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    allow_reuse_address = True

    def __init__(self, root, host='0.0.0.0', port=0):
        self.discovery = None
        self.root = Path(root).resolve()
        key, cert, self.fingerprint = certificate(self.root)
        self.state_path = self.root / 'link' / 'devices.json'
        try:
            self.devices = json.loads(self.state_path.read_text())
        except (OSError, ValueError):
            self.devices = {'deviceId': secrets.token_hex(16), 'tokens': []}
        self.lock = threading.Lock()
        self.pairing_path = self.root / 'link' / 'pairing-requests.json'
        self.pairings = {}
        self.publish_pairings()
        self.allowed_files = {}
        self.transfer_lock = threading.Lock()
        self.transfer = None
        self.last_client = ''
        super().__init__((host, port), Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(cert, key)
        self.socket = context.wrap_socket(self.socket, server_side=True)
        try:
            self.discovery = DiscoveryServer((host, self.server_port))
        except OSError:
            pass  # Manual pairing still works when UDP is unavailable.
        else:
            threading.Thread(target=self.discovery.serve_forever, args=(0.1,), daemon=True).start()

    def server_close(self):
        if self.discovery is not None:
            self.discovery.shutdown()
            self.discovery.server_close()
            self.discovery = None
        super().server_close()

    def details(self):
        addresses = []
        networks = []
        try:
            if os.name == 'nt':
                addresses = list(dict.fromkeys(entry[4][0] for entry in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET) if lan_address(entry[4][0]) and not entry[4][0].startswith('127.')))
            else:
                raw = subprocess.check_output(['ip', '-j', '-4', 'addr', 'show', 'up'], timeout=3)
                for interface in json.loads(raw):
                    for address in interface.get('addr_info', []):
                        if address.get('scope') == 'global' and lan_address(address['local']):
                            addresses.append(address['local'])
                            networks.append(str(ipaddress.ip_network(f"{address['local']}/{address['prefixlen']}", strict=False)))
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
        try:
            firewall = 'ENABLED=yes' in Path('/etc/ufw/ufw.conf').read_text()
        except OSError:
            firewall = False
        return {'running': True, 'discoveryAvailable': self.discovery is not None,
                'discoveryName': self.discovery.name if self.discovery else '',
                'addresses': [f'{a}:{self.server_port}' for a in addresses], 'networks': networks,
                'firewall': firewall, 'pairingRequests': [], 'pairedDevices': len(self.devices['tokens'])}


    def decision_path(self, ident):
        return self.pairing_path.with_name(f'pair-decision-{ident}')

    def publish_pairings(self):
        active = []
        for ident, request in list(self.pairings.items()):
            if request['expires'] <= time.time():
                self.pairings.pop(ident)
                self.decision_path(ident).unlink(missing_ok=True)
            elif not request.get('reply') and not self.decision_path(ident).exists():
                active.append({'id': ident, 'name': request['name'], 'address': request['address'],
                               'expires': int(request['expires'] * 1000)})
        atomic_json(self.pairing_path, active)

    def pairing_request(self, address, name):
        self.publish_pairings()
        if len(self.pairings) >= 12 or any(r['address'] == address and not r.get('reply') for r in self.pairings.values()):
            raise ValueError('A pairing request is already waiting. Try again shortly.')
        ident = secrets.token_hex(16)
        secret = secrets.token_urlsafe(32)
        self.pairings[ident] = {'secret': secret, 'name': display_name(name, 'Phone'),
                                'address': address, 'expires': time.time() + 90}
        self.publish_pairings()
        return {'id': ident, 'secret': secret}

    def pairing_result(self, address, request):
        ident = str(request.get('id') or '')
        self.publish_pairings()
        entry = self.pairings.get(ident)
        if not entry or entry['address'] != address or not hmac.compare_digest(entry['secret'], str(request.get('secret') or '')):
            raise ValueError('The pairing request expired. Try connecting again.')
        if 'reply' in entry:
            return entry['reply']
        path = self.decision_path(ident)
        try:
            answer = path.read_text(encoding='ascii')
        except FileNotFoundError:
            return {'pending': True}
        if answer == 'decline':
            raise ValueError('The PC declined the pairing request.')
        if answer != 'confirm':
            raise ValueError('The PC has not approved this pairing.')
        token = secrets.token_urlsafe(32)
        saved = {'hash': hashlib.sha256(token.encode()).hexdigest(), 'name': entry['name']}
        devices = {**self.devices, 'tokens': [*self.devices['tokens'], saved][-8:]}
        atomic_json(self.state_path, devices)
        self.devices = devices
        entry['reply'] = {'token': token, 'fingerprint': self.fingerprint, 'deviceId': devices['deviceId']}
        self.publish_pairings()
        return entry['reply']


class Handler(BaseHTTPRequestHandler):
    server: LibraryServer
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args): pass

    def handle(self):
        try:
            super().handle()
        except (OSError, ssl.SSLError):
            self.close_connection = True

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def reply(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def authorized(self):
        token = self.headers.get('Authorization', '').removeprefix('Bearer ')
        hashed = hashlib.sha256(token.encode()).hexdigest()
        return lan_address(self.client_address[0]) and any(hmac.compare_digest(hashed, item['hash']) for item in self.server.devices['tokens'])

    def upload(self):
        if not self.authorized():
            self.reply(401, {'error': 'Pair this phone with Undertone on your PC first.'})
            return
        try:
            with self.server.transfer_lock:
                result = self.accept_upload()
            self.reply(200, result)
        except (ValueError, KeyError, TypeError, AttributeError, OSError) as exc:
            self.reply(400, {'error': str(exc) if isinstance(exc, ValueError) else 'Could not receive the phone library.'})

    def accept_upload(self):
        server = self.server
        inbox = server.root / 'link' / 'incoming.json'
        if inbox.exists():
            raise ValueError('Open Devices on the PC to finish the previous copy.')
        owner = hashlib.sha256(self.headers['Authorization'].encode()).digest()
        length = int(self.headers.get('Content-Length', 0))
        batch = server.transfer
        if self.path == '/push':
            if not 0 < length <= MAX_LIBRARY:
                raise ValueError('Invalid phone library size.')
            if batch and batch['owner'] != owner and batch['expires'] > time.monotonic():
                raise ValueError('Another phone is copying songs.')
            data = json.loads(self.rfile.read(length))
            missing = incoming_library(server.root, data)
            ident = secrets.token_hex(16)
            server.transfer = dict(id=ident, owner=owner, missing=missing, expires=time.monotonic()+300,
                                   payload=dict(id=ident, library=data['library'], deviceId=data['deviceId'],
                                                copied=len(missing), recipient=server.devices['deviceId']))
            return {'id': ident, 'missing': list(missing)}
        if not batch or batch['owner'] != owner or not self.path.startswith('/push/' + batch['id'] + '/'):
            raise ValueError('Start the copy again.')
        key = self.path.rsplit('/', 1)[-1]
        if key == 'finish':
            if batch['missing'] or length != 2 or self.rfile.read(2) != b'{}':
                raise ValueError('Incomplete phone transfer.')
            atomic_json(inbox, batch['payload'])
            server.transfer = None
        else:
            dest, size, expected = batch['missing'][key]
            if length != size:
                raise ValueError('Unexpected audio size.')
            receive_audio(self.rfile, dest, length, expected)
            del batch['missing'][key]
            batch['expires'] = time.monotonic() + 300
        return {'ok': True}

    def do_POST(self):
        if self.path == '/push' or self.path.startswith('/push/'):
            self.upload()
            return
        if self.path not in ('/pair/request', '/pair/result') or not lan_address(self.client_address[0]):
            self.reply(404, {'error': 'Not found'})
            return
        try:
            length = int(self.headers.get('Content-Length') or '0')
            if not 0 < length <= 1024:
                raise ValueError('Invalid pairing request.')
            request = json.loads(self.rfile.read(length))
            if not isinstance(request, dict):
                raise ValueError('Invalid pairing request.')
            address = self.client_address[0]
            with self.server.lock:
                result = (self.server.pairing_request(address, str(request.get('name') or 'Phone'))
                          if self.path == '/pair/request' else self.server.pairing_result(address, request))
            self.reply(200, result)
        except (ValueError, OSError) as error:
            self.reply(400, {'error': str(error) if isinstance(error, ValueError) else 'The pairing request failed.'})

    def do_GET(self):
        if not self.authorized():
            self.reply(401, {'error': 'Pair this phone with Undertone on your PC first.'})
            return
        try:
            if self.path == '/library':
                data = manifest(self.server.root, self.server.devices['deviceId'])
                self.server.allowed_files = {f['key']: f for f in data['files']}
                self.reply(200, data)
            elif self.path.startswith('/audio/'):
                key = self.path.removeprefix('/audio/')
                entry = self.server.allowed_files.get(key)
                if not entry:
                    self.reply(404, {'error': 'Refresh the PC library first.'})
                    return
                path = self.server.root / entry['folder'] / entry['name']
                if path.is_symlink() or path.resolve().parent != self.server.root / entry['folder'] or path.stat().st_size != entry['bytes']:
                    raise ValueError('This file changed. Refresh the PC library.')
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Length', str(entry['bytes']))
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Connection', 'close')
                self.end_headers()
                with path.open('rb') as source:
                    shutil.copyfileobj(source, self.wfile, 128 * 1024)
                self.close_connection = True
            else:
                self.reply(404, {'error': 'Not found'})
        except (OSError, ValueError) as error:
            self.reply(409, {'error': str(error)})


def connection(address, pin=None, token='', path='/library', body=None):
    """Pin the PC certificate before polling for approval or sending a saved token."""
    match = re.fullmatch(r'(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})', str(address).strip())
    if not match or not lan_address(match[1]) or not 1 <= int(match[2]) <= 65535 or (pin is None and (token or path != '/pair/request')) or (pin is not None and not re.fullmatch(r'[a-f0-9]{64}', pin)):
        raise ValueError('Enter the local PC address shown in Undertone.')
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE  # Identity is pinned below, before HTTP.
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    client = http.client.HTTPSConnection(match[1], int(match[2]), context=context, timeout=30)
    try:
        client.connect()
        fingerprint = hashlib.sha256(client.sock.getpeercert(binary_form=True)).hexdigest()
        if pin is not None and not hmac.compare_digest(fingerprint, pin):
            raise ValueError('The PC identity changed. Select the PC again.')
        if hasattr(body, 'read'):
            payload = body
            headers = {'Content-Type': 'application/octet-stream', 'Content-Length': str(os.fstat(body.fileno()).st_size)}
        else:
            payload = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
            headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        client.request('POST' if body is not None else 'GET', path, payload, headers)
        response = client.getresponse()
        if response.status != 200:
            data = json.loads(response.read(4096))
            raise ValueError(data.get('error') or 'The PC could not complete this request.')
        return client, response, fingerprint
    except Exception:
        client.close()
        raise


def pair(root, address, name='Phone'):
    client, response, fingerprint = connection(address, path='/pair/request', body={'name': name})
    try:
        pending = json.loads(response.read(4096))
    finally:
        client.close()
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        client, response, _ = connection(address, fingerprint, path='/pair/result', body=pending)
        try:
            data = json.loads(response.read(4096))
        finally:
            client.close()
        if data.get('pending'):
            time.sleep(1)
            continue
        if data.get('fingerprint') != fingerprint or not data.get('token'):
            raise ValueError('The PC identity changed during pairing.')
        data['address'] = str(address).strip()
        atomic_json(Path(root) / 'pc-link.json', data)
        return {'paired': True, 'address': data['address']}
    raise ValueError('The PC did not confirm in time. Try again.')


def pull(root, include_audio=True, progress=None):
    root = Path(root).resolve()
    try:
        link = json.loads((root / 'pc-link.json').read_text())
    except (OSError, ValueError) as error:
        raise ValueError('Pair this phone with your PC first.') from error
    client, response, _ = connection(link['address'], link['fingerprint'], link['token'])
    try:
        raw = response.read(MAX_LIBRARY + 1)
        if len(raw) > MAX_LIBRARY:
            raise ValueError('The PC library is too large to copy.')
        data = json.loads(raw)
    finally:
        client.close()
    if data.get('version') != 1 or data.get('deviceId') != link['deviceId'] or not isinstance(data.get('files'), list) or len(data['files']) > 20000:
        raise ValueError('The PC returned an unsupported library.')
    library = data['library']
    copied = 0
    for index, entry in enumerate(data['files']):
        folder, name = entry.get('folder'), str(entry.get('name') or '')
        if not ((folder == 'audio' and LOCAL_NAME.fullmatch(name)) or (folder == 'downloads' and DOWNLOAD_NAME.fullmatch(name))):
            raise ValueError('The PC returned an invalid audio filename.')
        if not isinstance(entry.get('bytes'), int) or not 0 < entry['bytes'] <= MAX_AUDIO or not re.fullmatch(r'[a-f0-9]{64}', str(entry.get('sha256') or '')) or not re.fullmatch(r'[a-f0-9]{64}', str(entry.get('key') or '')):
            raise ValueError('The PC returned invalid audio information.')
        directory = root / folder
        directory.mkdir(exist_ok=True)
        destination = directory / name
        present = destination.is_file() and destination.stat().st_size == entry['bytes'] and digest(destination) == entry['sha256']
        if include_audio and not present:
            if shutil.disk_usage(root).free < entry['bytes'] + 40 * 1024 * 1024:
                raise ValueError('The phone needs more free space to copy these songs. Try copying playlists only.')
            if progress:
                progress(index, len(data['files']), name)
            temporary = destination.with_suffix(destination.suffix + '.part')
            client, response, _ = connection(link['address'], link['fingerprint'], link['token'], '/audio/' + entry['key'])
            try:
                written = 0
                hasher = hashlib.sha256()
                with temporary.open('wb') as out:
                    while chunk := response.read(128 * 1024):
                        written += len(chunk)
                        if written > entry['bytes']:
                            raise ValueError('The PC returned an incorrect audio size.')
                        hasher.update(chunk)
                        out.write(chunk)
                    out.flush()
                    os.fsync(out.fileno())
                if written != entry['bytes'] or hasher.hexdigest() != entry['sha256']:
                    raise ValueError('This audio copy was interrupted. Tap Copy from PC to retry.')
                temporary.replace(destination)
                copied += 1
                present = True
            finally:
                temporary.unlink(missing_ok=True)
                client.close()
        track = library['tracks'].get(entry['trackId'])
        if present and track:
            if folder == 'audio':
                track['nativePath'] = str(destination)
            else:
                library['downloads'][entry['trackId']] = {'nativePath': str(destination), 'bytes': entry['bytes']}
    identity = root / 'link-identity.json'
    recipient = json.loads(identity.read_text()) if identity.exists() else None
    return {'library': library, 'deviceId': data['deviceId'], 'recipient': recipient, 'copied': copied, 'files': len(data['files'])}


def serve(root):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    # Fixed port keeps a paired phone usable when Undertone is reopened.
    server = LibraryServer(root, port=LINK_PORT)
    print(json.dumps({'data': server.details()}), flush=True)
    def watch_parent():
        sys.stdin.read(1)  # The app holds this pipe open for the lifetime of the connection.
        server.shutdown()
    threading.Thread(target=watch_parent, daemon=True).start()
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()
