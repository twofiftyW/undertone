"""Shared catalog for Monochrome, Navidrome and YouTube."""
from __future__ import annotations
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

engine_directory = Path(__file__).resolve().parent
sys.path[:0] = [str(engine_directory / "vendor"), str(engine_directory)]
import monochrome
import musicbrainz

CACHE = Path(os.environ.get("UNDERTONE_CACHE_DIR", Path.home() / ".cache/undertone/catalog"))
MATCH_BATCH = 8
MATCH_WORKERS = concurrent.futures.ThreadPoolExecutor(max_workers=4, initializer=monochrome.initialize_match_worker)


def cached(kind, args, fetch, ttl=3600, force=False):
    key = hashlib.sha256(json.dumps([kind, args], sort_keys=True).encode()).hexdigest()
    directory = CACHE
    limit = 200
    if kind == 'mirror-cover':
        directory = CACHE / kind
    elif kind in ('recording-match-v6', 'musicbrainz-v1', 'spotify-track-v1', 'youtube-match-v1'):
        # A single supported Spotify export can contain 20,000 distinct recordings.
        # Keep their results apart from the small browse cache and prune one bucket at a time.
        directory = CACHE / ('recordings' if kind == 'recording-match-v6' else kind) / key[:2]
        limit = 100
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / (key + ".json")
    if not force:
        # Reuse unexpired match entries written by older versions in the root cache.
        candidates = (path,) if directory == CACHE else (path, CACHE / path.name)
        for candidate in candidates:
            try:
                if time.time() - candidate.stat().st_mtime < ttl:
                    return json.loads(candidate.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                pass
    if fetch is None:
        return None
    result = fetch()
    if isinstance(result, dict) and (result.get('error') or result.get('incomplete')):
        return result
    with tempfile.NamedTemporaryFile(mode='w', dir=directory, suffix='.tmp', delete=False, encoding='utf-8') as output:
        temporary = Path(output.name)
        output.write(json.dumps(result, ensure_ascii=False))
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    files = [file for file in directory.glob("*.json") if file.name != "playback-session.json"]
    if len(files) > limit + 20:
        dated = []
        for item in files:
            try:
                dated.append((item.stat().st_mtime, item))
            except OSError:
                pass
        for _, old in sorted(dated)[:-limit]:
            old.unlink(missing_ok=True)
    return result


def dispatch(operation, args):
    if not isinstance(args, dict):
        raise ValueError("Invalid music request")
    query = str(args.get("query") or "").strip()[:300]
    ident = str(args.get("id") or args.get("seed") or "")
    force = bool(args.get("force"))
    if operation == 'spotify_metadata':
        import spotify_api
        return spotify_api.configure(args)
    if operation == 'playback_session':
        return monochrome.playback_session(args.get('token'))
    if operation == 'navidrome':
        import navidrome
        if args.get('cover'):
            return navidrome.cover(args['cover'], cover_id=args.get('coverId'))
        if args.get('prefer'):
            return navidrome.prefer(args['track'])
        if args.get('search'):
            config = navidrome.settings()
            if not config:
                raise ValueError('Connect Navidrome in Playback settings.')
            return {'tracks': list(navidrome.songs(config, query)), 'artists': [], 'albums': []}
        return navidrome.configure(args)
    if operation == 'lyrics':
        import lyrics
        return lyrics.lookup(args)
    if operation in ('link_discover_phones', 'link_invite_phone'):
        import device_sync
        if operation == 'link_discover_phones':
            return device_sync.discover_phones()
        return device_sync.invite_phone(args.get('address'), ident)
    if operation == "download":
        import offline
        return offline.download(ident, str(args.get('source') or 'monochrome'))
    if operation in ('spotify_parse', 'spotify_parse_pages'):
        import spotify_import
        from urllib.parse import unquote
        try:
            path = Path(str(args.get("path") or ""))
            filename = unquote(str(args.get("filename") or ""))
            if filename.startswith('yandex:'):
                import yandex_import
                result = yandex_import.parse(path, filename[7:])
            else:
                result = spotify_import.parse(path, filename)
            return spotify_import.write_pages(result, path.parent) if operation == 'spotify_parse_pages' else result
        except (json.JSONDecodeError, UnicodeError, spotify_import.zipfile.BadZipFile, spotify_import.csv.Error) as error:
            raise ValueError("Couldn’t read this export. Choose a Spotify account-data JSON/ZIP or a playlist CSV file.") from error
    if operation == "yandex_url":
        import yandex_import
        return yandex_import.public_playlist(str(args.get('url') or ''))
    if operation == "spotify_url":
        import spotify_import
        return spotify_import.from_url(str(args.get("url") or ""), cached=cached)
    if operation == "match":
        seeds = args.get("tracks") or []
        if not isinstance(seeds, list) or len(seeds) > MATCH_BATCH:
            raise ValueError("Match up to eight recordings at a time")
        def find(seed):
            if not isinstance(seed, dict):
                return {"track": None, "candidates": [], "reason": "Invalid recording metadata"}
            try:
                import spotify_api
                reference = spotify_api.enrich(seed, cached)
                if args.get('rematch'):
                    result = match_recording(reference, deep=True)
                else:
                    result = cached("recording-match-v6", reference, lambda: match_recording(reference), 43200, force)
                    # Server metadata stays outside the public catalog cache.
                    if not result.get('track'):
                        result = server_match(reference, result)
                if not result.get('track') and not args.get('catalogOnly'):
                    result = youtube_match(reference, result, force=force or bool(args.get('rematch')))
                if reference is not seed:
                    return {**result, 'spotify': {'title': reference['title'], 'artist': reference['artist']}}
                return result
            except ValueError as error:
                return {"track": None, "candidates": [], "reason": str(error), "error": True}
        unique = {json.dumps(seed, sort_keys=True): seed for seed in seeds}
        by_seed = dict(zip(unique, MATCH_WORKERS.map(find, unique.values())))
        matches = [by_seed[json.dumps(seed, sort_keys=True)] for seed in seeds]
        if args.get('includeCandidates') is False:
            # The compact response must never promote a suggestion to a match.
            automatic = []
            for result in matches:
                track = result.get('track')
                automatic.append({'track': track, 'reason': '' if track else result.get('reason', ''),
                                  'error': bool(not track and result.get('error'))})
            matches = automatic
        return {"matches": matches}
    if operation == "search":
        if not query:
            return {"tracks": [], "artists": [], "albums": []}
        if args.get('source') == 'youtube':
            import youtube_audio
            return cached('youtube-audio-v1', query, lambda: youtube_audio.search(query), 1800, force)
        def lookup():
            try:
                result = monochrome.search(query)
            except ValueError as error:
                result = {'tracks': [], 'artists': [], 'albums': [], 'notice': str(error)}
            return result
        if args.get('catalogOnly'):
            return cached('catalog-search-v2', query, lookup, 1800, force)
        import navidrome
        config = navidrome.settings()
        if not config:
            return cached("song-search-v4", query, lookup, 1800, force)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            private = pool.submit(lambda: list(navidrome.songs(config, query)))
            try:
                result = cached("song-search-v4", query, lookup, 1800, force)
            except ValueError:
                result = {'tracks': [], 'artists': [], 'albums': []}
            try:
                return dict(result, tracks=private.result() + result['tracks'])
            except (ValueError, KeyError, TypeError, AttributeError):
                return dict(result, notice='Navidrome unavailable. Showing catalog results.')
    if operation == 'artist' and args.get('portraitOnly'):
        if ident:
            artist_id = monochrome.identifier(ident, 'artist')
            profile = None if force else cached('mono-artist-v2', ident, None, 21600)
            if profile and profile.get('artwork'):
                return {key: profile.get(key) for key in ('id', 'name', 'artwork')}
            return cached('artist-portrait-v1', ident,
                          lambda: monochrome.artist_card(monochrome.request('/artists/' + artist_id)), 21600, force)
        # A name-only server credit must not pick the first fuzzy search hit.
        name = str(args.get('name') or '').strip()[:300]
        if not name:
            return None
        def find_artist():
            results = monochrome.request('/search', q=name)
            artists = monochrome.unique(monochrome.artist_card(a) for a in results.get('artists', []))
            exact = [a for a in artists if a['name'].strip().casefold() == name.casefold()]
            return exact[0] if len(exact) == 1 else None
        return cached('artist-portrait-name-v1', name, find_artist, 21600, force)
    if operation == "artist":
        if not ident.startswith("mono:") and args.get("name"):
            matches = dispatch("search", {"query": args["name"]})["artists"]
            if not matches:
                raise ValueError("This artist could not be found on Monochrome")
            ident = matches[0]["id"]
        monochrome.identifier(ident, "artist")
        return cached("mono-artist-v2", ident, lambda: monochrome.artist(ident), 21600, force)
    if operation == "discography":
        profile = dispatch("artist", args)
        return {"artistId": profile["id"], "releases": monochrome.unique([*profile["albums"], *profile["singles"]])}
    if operation == "album":
        monochrome.identifier(ident, "album")
        return cached("mono-album-v1", ident, lambda: monochrome.album(ident), 21600, force)
    if operation == "recommendations":
        seed = args.get("track") or {}
        if not seed.get("id"):
            raise ValueError("Choose a recording to start an artist mix")
        return cached("mono-mix-v1", seed["id"], lambda: monochrome.recommendations(seed), 1800, force)
    if operation == "resolve":
        if args.get('source') == 'youtube':
            import youtube_audio
            return youtube_audio.playback(ident, buffered=args.get('buffered') is True)
        recording = args.get("track") or {}
        if args.get("source") == "navidrome":
            import navidrome
            return navidrome.resolve(dict(recording, source="navidrome", remoteId=ident))
        if args.get('source') not in (None, 'monochrome'):
            raise ValueError('Choose another recording.')
        ident = monochrome.identifier(ident, "track")
        return {"url": monochrome.stream_url(ident), "format": "flac", "duration": recording.get("duration") or 0}
    if operation == "home":
        return personalized_home(args, force)
    raise ValueError("Unknown music operation")


def personalized_home(args, force):
    raw = args.get('artists') or []
    if not isinstance(raw, list):
        raise ValueError('Invalid listening history')
    seeds = []
    for seed in raw[:4]:
        if not isinstance(seed, dict) or not isinstance(seed.get('name'), str):
            continue
        name = seed['name'].strip()[:160]
        ident = str(seed.get('id') or '')
        if name:
            seeds.append({'name': name, 'id': ident if re.fullmatch(r'mono:artist:\d{17,20}', ident) else ''})
    if not seeds:
        return {'sections': []}

    def lookup(seed):
        try:
            return cached('home-artist-v2', seed, lambda: monochrome.home_artist(seed), 3600, force)
        except ValueError as error:
            return error

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        profiles = list(pool.map(lookup, seeds))
    if all(isinstance(profile, ValueError) for profile in profiles):
        raise profiles[0]
    if args.get('mix'):
        # Related lists can be empty. Collaborators and artists from the same
        # playlists are a stronger signal than a title search for a genre.
        names = {seed['name'].casefold() for seed in seeds}
        candidates = []

        def suggest(credit):
            if not isinstance(credit, dict) or not isinstance(credit.get('name'), str):
                return
            name = credit['name'].strip()[:160]
            if not name or name.casefold() in names:
                return
            names.add(name.casefold())
            ident = str(credit.get('id') or '')
            candidates.append({'name': name, 'id': ident if re.fullmatch(r'mono:artist:\d{17,20}', ident) else ''})

        for profile in profiles:
            if isinstance(profile, ValueError):
                continue
            for artist in (profile.get('related') or [])[:1]:
                suggest(artist)
            for track in profile['tracks']:
                guests = [a for a in track.get('artists', []) if a.get('name', '').casefold() not in names]
                if guests:
                    suggest(guests[0])
                    break
        if isinstance(args.get('similar'), list):
            for artist in args['similar'][:2]:
                suggest(artist)
        if candidates:
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                profiles.extend(pool.map(lookup, candidates[:4]))
    genres = args.get('genres')
    tags = [g.casefold() for g in genres[:3] if isinstance(g, str)] if isinstance(genres, list) else []

    def relevance(track):
        labels = {g.strip().casefold() for g in re.split('[,;|]', track.get('genre') or '')}
        return next((i for i, g in enumerate(tags) if g in labels), len(tags))

    recent = args.get('recent') or []
    seen = {track for track in recent[:20] if isinstance(track, str)} if isinstance(recent, list) else set()
    sections = []
    related = []
    for profile in profiles:
        if isinstance(profile, ValueError):
            continue
        songs = [track if track.get('genre') or not profile.get('genre') else dict(track, genre=profile['genre'])
                 for track in profile['tracks'] if track['id'] not in seen]
        if tags:
            songs.sort(key=relevance)
        songs = songs[:48 if args.get('mix') else 12]
        if songs:
            seen.update(track['id'] for track in songs)
            sections.append({'artist': profile['name'], 'tracks': songs})
        related.extend(profile.get('related') or [])
    heard_artists = {seed['name'].casefold() for seed in seeds}
    related = [a for a in monochrome.unique(related) if a['name'].casefold() not in heard_artists][:6]
    if related:
        sections.append({'kind': 'related', 'artists': related})
    return {'sections': sections}


def match_recording(seed, *, deep=False):
    try:
        result = monochrome.match_recording(seed, on_miss=rematch_miss if deep else musicbrainz_match)
    except ValueError as error:
        result = {'track': None, 'candidates': [], 'reason': str(error), 'error': True}
    # Even a failed public search should not prevent a server match.
    return server_match(seed, result) if deep and result.get('error') else result


def youtube_match(seed, result, *, force=False):
    """Try YouTube only after the public and personal catalogs miss."""
    import youtube_audio
    title = monochrome._FEATURE.sub('', str(seed.get('title') or '')[:500]).strip()
    artist = str(seed.get('artist') or '')[:500].strip()
    if not title or not artist or not isinstance(seed.get('title'), str) or not isinstance(seed.get('artist'), str):
        return result
    query = f'{title[:180]} {artist[:119]}'
    try:
        hits = cached('youtube-match-v1', query, lambda: youtube_audio.search(query), 1800, force)
        track = youtube_audio.choose_recording(seed, hits['tracks'])
    except (OSError, ValueError):
        # Do not pause a whole import or cache a failed provider lookup as a miss.
        return result
    if not track:
        return result
    return {**result, 'track': track, 'reason': '', 'error': False,
            'candidates': [track, *result.get('candidates', [])[:5]]}


def server_match(seed, result):
    """Use the same personal metadata source as manual search, never audio."""
    import navidrome
    title = monochrome._FEATURE.sub('', str(seed.get('title') or '')[:500]).strip()
    config = navidrome.settings()
    if not config or not title or not seed.get('artist'):
        return result
    try:
        private = list(navidrome.songs(config, title[:240]))
    except (ValueError, KeyError, TypeError, AttributeError):
        return result
    if not private:
        return result
    # Do not let a truncated public shortlist break a tie in either catalog.
    server = monochrome.choose_recording(seed, private)
    if not server['track']:
        return result
    return {**result, **server, 'error': False,
            'candidates': monochrome.unique(server['candidates'] + result.get('candidates', []))[:6]}


def rematch_miss(seed, result, candidates):
    result = server_match(seed, result)
    if result.get('track'):
        return result
    # Artist-first queries surface songs missing from the catalog's mixed search.
    # Include the collaborator, but still verify the complete original credit.
    title = monochrome._FEATURE.sub('', str(seed['title'])[:500]).strip()
    credits = monochrome._CREDIT.split(str(seed['artist'])[:500].strip())
    for artist in dict.fromkeys(credits[:2]):
        if not artist:
            continue
        try:
            more = monochrome.search(f'{artist} {title}')['tracks']
        except ValueError:
            continue
        candidates = monochrome.unique(candidates + more)
        result = monochrome.choose_recording(seed, candidates)
        if result['track']:
            return result
    return musicbrainz_match(seed, result, candidates)


def musicbrainz_match(seed, result, candidates):
    text = musicbrainz.query(seed)
    if not text:
        return result
    # Busy or unavailable metadata services should neither pause an import
    # nor leave a twelve-hour negative entry in the recording cache.
    try:
        data = cached('musicbrainz-v1', text, lambda: musicbrainz.fetch(CACHE, text), 86400)
    except OSError:
        return {**result, 'incomplete': True}
    if data.get('error'):
        return {**result, 'incomplete': True}
    recording = musicbrainz.identify(seed, data['recordings'])
    return musicbrainz.refine(seed, result, candidates, recording) if recording else result


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == '--sync-server':
            import device_sync
            device_sync.serve(sys.argv[2])
            sys.exit(0)
        request = json.loads(sys.stdin.read(65536))
        result = dispatch(str(request.get("operation") or ""), request.get("args") or {})
        print(json.dumps({"data": result}, ensure_ascii=False))
    except Exception as error:
        message = str(error) if isinstance(error, ValueError) else "The music service couldn’t complete that request. Check your connection and try again."
        print(json.dumps({"error": message}, ensure_ascii=False))
        sys.exit(1)
