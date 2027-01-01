import { resumeSelection } from './resume.js';
import { historyRows, tasteProfile, mixes } from './discover.js';
import { rematchTargets, scanRecordings, rematchChanges } from './rematch.js';
import { desktopListening, pruneStats } from './listening.js';
import { statsPortraits } from './stats-portraits.js';
import { listeningView } from './listening-view.js';
import { playbackIndices, queueMarkup, queueSections } from './queue.js';
import { preferences, storePreferences, setScale } from './preferences.js';
import { formatTime, escapeHTML as h, fileMetadata, nextQueueIndex, shuffleQueueKeys, filterPlaylistTracks, removePlaylistEntry, matches, emptyLibrary, rankTracks, sortReleases, sortPlaylists, queueEntries, moveQueueEntry, playableSelection, insertUpNext } from "./core.js";
import { searchSources } from './search.js';
import { isFileDrag, searchTracks } from "./core.js";
import { nativeRuntime as native, musicRequest, parseSpotifyFile, spotifyJobRequest } from "./runtime.js";
import { spotifyJobClient } from "./spotify-job.js";
import { iconNames, appIconPath, restoreAppIcon, selectAppIcon } from './app-icon.js';
import { BrowserPlayer, LinuxPlayer, inPreloadWindow, isStreamingAudio } from "./player.js";
import { watchWaveform } from './waveform.js';
import { palette } from './palette.js';
import { equalizer } from './equalizer.js';
import { catalogSource, ensurePlaybackSession, warmPlaybackSession, sessionReady, serverPreference } from './playback-session.js';
import { WindowsCatalogPlayer } from './windows-catalog-player.js';
import { createLyricsLoader, createLyricsSession, lyricLead, lyricProviders, lyricsOrder, lyricsSettingsValue } from './lyrics.js';
import { showLyricsTrack } from './lyrics-layout.js';
import { createLyricsView } from './lyrics-view.js';
import { importSources, supportedRecording, canDownload, canDownloadInBulk, resolveCatalogAudio, appendSpotifyPreview, prepareSpotifyCollections, appendSpotifyToPlaylist, replaceLibraryTracks, mergePCLibrary, savedTrackMetadata, isDuplicateImport } from "./library.js";
import { playlistForm, bindPlaylistForm } from './playlist-editor.js';
import { playlistDetails, playlistImage } from './playlist-details.js';
import { coverCollage, serverCover } from './covers.js';
import { serverCovers } from './server-covers.js';
import { deviceLink } from './link.js';
import { TrackWindows } from './track-window.js';
import { appUpdates } from './updates.js';
import { accountSettings } from './accounts.js';
import { swipeToQueue, swipePlayer } from './swipe.js';
import { appLanguage, setLanguage, tr, countLabel, translateStatic } from './i18n.js';

const $ = (selector) => document.querySelector(selector);
const icon = (name, extra = "") => `<svg class="icon ${extra}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const nativeAudio = window.UndertoneAudio;
const listening = nativeAudio ? null : desktopListening(localStorage);
if (listening) pruneStats(localStorage);
await restoreAppIcon();
const platform = native ? await native.invoke('platform') : 'browser';
const trackWindows = native ? new TrackWindows() : null;
const linuxPlayback = platform === 'linux';
const desktop = linuxPlayback || platform === 'windows';
const mobileApp = platform === 'android' || platform === 'ios';
const deviceStorage = desktop || mobileApp;
const audioElement = $("#audio");
const audio = linuxPlayback ? new LinuxPlayer(native) : platform === 'windows'
  ? new WindowsCatalogPlayer(audioElement, () => current?.recordingId)
  : nativeAudio ? audioElement : new BrowserPlayer(audioElement);
setScale();
let colors = palette(desktop || platform === 'android');
async function applyBands(bands) {
  try {
    if (nativeAudio) nativeAudio.command('equalizer', JSON.stringify(bands));
    else await audio.setEqualizer(bands);
  } catch { toast(tr('Equalizer unavailable on this output.')); }
}
let eq = equalizer(applyBands);
if (eq.values || nativeAudio) applyBands(eq.values);
const view = $("#view");
const dialog = $("#dialog");
const lyricsView = createLyricsView({ dialog, openDialog, closeDialog, seekPlayback,
  mediaTime: audio instanceof BrowserPlayer ? () => audio.currentTime : null });
const lyricsSession = createLyricsSession(createLyricsLoader(async query => {
  const result = await musicRequest('lyrics', query);
  if (query.cacheOnly || !['token', 'invalid'].includes(result?.reason)) return result;
  let geniusHits;
  try { geniusHits = await account.geniusHits(query); }
  catch {
    if (query.order.at(-1) === 'genius') return { ...result, reason: 'error' };
    // Continue to timed sources even when account matching is offline.
    geniusHits = [];
  }
  return musicRequest('lyrics', { ...query, geniusHits });
}), lyricsView, query => musicRequest('lyrics', query));
let library = emptyLibrary();
let db;
let storageReady = false;
let existingLibrary = false;
let saveChain = Promise.resolve();
let page = "discover";
let searchCategory = "all";

let query = "";
const playlistSearchQueries = new Map();
let remoteTracks = [];
let remoteStatus = "loading";
let requestId = 0;
let sort = "added";
let queue = [];
let queueIndex = -1;
let current = null;
let shuffle = localStorage.getItem('undertone.shuffle') === 'true';
let shuffleOrder = [];
let repeat = preferences().repeat || 'off';
let playing = false;
let loading = false;
let playTicket = 0;
let objectURL;
let toastTimer;
let searchTimer;
let importing = false;
let pendingTrack;
let lastNativeError = "";
let lastNativeTrack = "";
let nativeLevel = 0;
let nativeUpcoming = -1;
let eqError = false;
let seeking = false;
const tracks = new Map();
const catalogCache = new Map();
const artists = new Map();
const fillStatsPortraits = statsPortraits(musicRequest, artists);
const albums = new Map();
const discographies = new Map();
const albumRequests = new Map();
let searchData = { tracks: [], artists: [], albums: [] };
let homeData = { sections: [] };
let rotation = 0;
let catalogError = "";
let artistSongLimit = 10;
let releaseFilter = "all";
let releaseSort = "date";
let releaseView = "list";
let releaseLimit = 8;
let artistReleaseTab = "all";
let navigationHistory = [];
let recentTimer;
let autoplay = localStorage.getItem('undertone.autoplay') === 'true';
let radioLoading = false;
let nextPreload = null;
let queueSession = '';
let restoredTime = null, resumeSeek = null;
let bookmarkId, bookmarkOwner, bookmarkWrite = 0;
function savePosition(force = false) {
  if (!current || bookmarkId !== current.id || bookmarkOwner !== library.cloud?.active || !bookmarkOwner ||
      loading || restoredTime !== null || resumeSeek !== null || (nativeAudio && !force)) return;
  if (!force && Date.now() - bookmarkWrite < 2000) return;
  const time = nativeAudio ? lyricsSession.position : audio.currentTime;
  if (!Number.isFinite(time)) return;
  bookmarkWrite = Date.now();
  try {
    localStorage.setItem('undertone.resume:' + bookmarkOwner, JSON.stringify({ id: current.id,
      playlistId: current.playlistId, duration: current.duration, time, updated: bookmarkWrite }));
  } catch { /* Optional, never block playback. */ }
}
function restorePlayer() {
  const owner = library.cloud?.active;
  if (!owner || current || account.locked) return;
  let bookmark;
  try {
    bookmark = JSON.parse(localStorage.getItem('undertone.resume:' + owner));
    const background = JSON.parse(nativeAudio?.bookmark?.(owner) || 'null');
    if (background?.updated > (bookmark?.updated || 0)) bookmark = background;
  } catch { /* Fall back to the last recent track. */ }
  const selection = resumeSelection(library, bookmark) || resumeSelection(library);
  if (!selection) return;
  queue = queueEntries(selection.tracks, selection.playlistId);
  queueIndex = selection.index;
  current = queue[queueIndex];
  current.duration = selection.duration;
  queueSession = '';
  restoredTime = selection.position;
  bookmarkId = current.id;
  bookmarkOwner = owner;
  updatePlayer();
  updateProgress(restoredTime, current.duration);
  mediaMetadata();
}
window.addEventListener('pagehide', () => savePosition(true));
window.addEventListener('beforeunload', () => savePosition(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(true); });
let queueAddMode = false;
let draggedQueueKey = '';
let earlier = false, editingQueue = false, queueLimit = 80;
let lastQueueKey, lastOrderRevision;
const downloadErrors = new Map();
let spotifyState = null;
const resolvedSpotifyTracks = new Map();
const spotifyJob = deviceStorage ? spotifyJobClient({
  request: spotifyJobRequest,
  save: saveLibrary,
  apply: applySpotifyJobResults,
  update: updateSpotifyJobPanel,
  onError: error => toast(tr(String(error.message || error)), 6500),
  visible: () => storageReady && !document.hidden
}) : null;

function pageId() { return page.slice(page.indexOf(":") + 1); }
function currentArtist() { return artists.get(pageId()); }
function followed(id) { return library.followedArtists.some((a) => a.id === id); }

function registerCatalog(data) {
  for (const t of [...(data.tracks || [])]) {
    tracks.set(t.id, t);
    for (const a of t.artists || []) if (a.id && !artists.has(a.id)) artists.set(a.id, a);
  }
  for (const a of [...(data.artists || []), ...(data.related || [])]) artists.set(a.id, { ...artists.get(a.id), ...a });
  for (const r of [...(data.albums || []), ...(data.singles || []), ...(data.releases || [])]) albums.set(r.id, { ...r, ...albums.get(r.id) });
  for (const section of data.sections || []) registerCatalog(section);
}

function artistLinks(track) {
  if (!track.artists?.length) return `<span>${h(track.artist)}</span>`;
  return track.artists.map((a) => a.id ? `<button class="artist-link" data-action="open-artist" data-id="${h(a.id)}">${h(a.name)}</button>` : `<span>${h(a.name)}</span>`).join('<span class="artist-comma">, </span>');
}

function artistCard(a) {
  return `<article class="artist-card"><button class="artist-picture art-placeholder" data-action="open-artist" data-id="${h(a.id)}" aria-label="${h(tr('Open {name}', { name: a.name }))}">${art(a)}</button><button class="entity-title" data-action="open-artist" data-id="${h(a.id)}">${h(a.name)}</button><p>${h(tr("Artist"))}</p></article>`;
}

function releaseCard(r) {
  return `<article class="release-card"><div class="release-picture art-placeholder"><button class="art-button" data-action="open-album" data-id="${h(r.id)}" aria-label="${h(tr('Open {name}', { name: r.title }))}">${art(r)}</button><button class="card-play" data-action="play-release" data-id="${h(r.id)}" aria-label="${h(tr('Play {title}', { title: r.title }))}">${icon("play")}</button></div><button class="entity-title" data-action="open-album" data-id="${h(r.id)}">${h(r.title)}</button><p>${h([r.year, tr(r.type)].filter(Boolean).join(" · "))}</p></article>`;
}

function catalogFailure() {
  return `<div class="error-state"><h3>${h(tr("Couldn’t load this music."))}</h3><p>${h(tr(catalogError || "Check your connection and try again."))}</p><button class="secondary-btn" data-action="retry">${h(tr("Try again"))}</button> <button class="secondary-btn" data-view="local">${h(tr("Your local files"))}</button></div>`;
}

function toast(message, timeout = 4500) {
  clearTimeout(toastTimer);
  $("#toast").textContent = tr(message);
  $("#toast").classList.remove("hidden");
  if (timeout) toastTimer = setTimeout(() => $("#toast").classList.add("hidden"), timeout);
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbWrite(store, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    if (value === undefined) tx.objectStore(store).delete(key);
    else tx.objectStore(store).put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error(tr("Storage was interrupted")));
  });
}

async function loadLibrary() {
  let saved;
  if (native) saved = await native.invoke("load_library");
  else {
    const request = indexedDB.open("undertone", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("library");
      request.result.createObjectStore("files");
    };
    db = await idbRequest(request);
    saved = await idbRequest(db.transaction("library").objectStore("library").get("state"));
  }
  if (saved) {
    existingLibrary = true;
    if (saved.version !== 1 || !saved.tracks || ![saved.liked, saved.imports, saved.playlists, saved.recent].every(Array.isArray)) throw new Error(tr("Library format could not be read"));
    library = { ...emptyLibrary(), ...saved };
    for (const [id, track] of Object.entries(library.tracks)) {
      library.tracks[id] = supportedRecording(track);
      tracks.set(id, library.tracks[id]);
    }
    library.followedArtists.forEach(a => artists.set(a.id, a));
  }
  if (deviceStorage) {
    const files = await native.invoke("list_downloads");
    const pending = Object.entries(library.downloads).filter(([, file]) => file.pending === 'job');
    library.downloads = Object.fromEntries([...pending, ...Object.entries(files).map(([id, file]) => [id, { ...file, downloadedAt: library.downloads[id]?.downloadedAt }])]);
  }
  storageReady = true;
  audio.volume = Math.max(0, Math.min(1, Number(library.volume) || 0));
  $("#volume").value = audio.volume * 100;
  setRange($("#volume"));
}

function saveLibrary({ cloud = true } = {}) {
  if (!storageReady) {
    toast(tr("Your library could not be opened. Restart the app before saving changes."));
    return Promise.reject(new Error(tr("Storage unavailable")));
  }
  const keep = new Set([...Object.values(library.recordingChoices || {}), ...library.liked, ...library.imports, ...library.recent, ...library.playlists.flatMap((p) => p.trackIds), ...Object.keys(library.downloads || {})]);
  for (const [id, track] of Object.entries(library.tracks)) {
    if (!keep.has(id) && !(track.source === 'local' && track.fileId)) delete library.tracks[id];
  }
  const snapshot = nativeAudio ? JSON.stringify(library) : structuredClone(library);
  const operation = saveChain.then(() => native ? native.invoke("save_library", { library: snapshot }) : idbWrite("library", "state", snapshot));
  saveChain = operation.catch(() => {});
  return operation.then(() => { if (cloud) account.changed(); }).catch((error) => {
    console.error(error);
    toast(tr("Couldn’t save your changes. Check that your device has free space."), 7000);
    throw error;
  });
}

function remember(track) {
  const saved = savedTrackMetadata(track, library.tracks[track.id]);
  tracks.set(saved.id, saved);
  library.tracks[saved.id] = saved;
}

function getTrack(id) {
  return tracks.get(id) || library.tracks[id];
}
function getTracks(ids) { return ids.map(getTrack).filter(Boolean); }
let likedSource;
let likedIds;
function isLiked(id) {
  // Library edits and sync replace the liked array, so one index serves every visible row.
  if (library.liked !== likedSource) {
    likedSource = library.liked;
    likedIds = new Set(likedSource);
  }
  return likedIds.has(id);
}

function playlistCover({ trackIds: ids, cover }) {
  if (playlistImage(cover)) return art({ artwork: cover });
  const coverTracks = [];
  for (const id of ids) {
    const track = tracks.get(id) || library.tracks[id];
    if (track) coverTracks.push(track);
    if (coverTracks.length === 4) break;
  }
  return art({ coverTracks });
}
function playlist() { return library.playlists.find((p) => `playlist:${p.id}` === page); }

function art(track, lazy = true) {
  const release = track?.id?.startsWith('mono:album:');
  if (release) track = albums.get(track.id) || track;
  const content = track?.artwork ? `<img class="cover" decoding="async" data-cover src="${h(track.artwork)}" alt="" ${lazy ? 'loading="lazy"' : ""}>` : serverCover(track, coverCollage(track));
  return release ? `<span class="album-cover" data-cover-album="${h(track.id)}">${content}</span>` : content;
}

function trackCard(track) {
  return `<article class="track-card ${current?.id === track.id ? "current" : ""}" data-track-id="${h(track.id)}">
    <div class="card-art art-placeholder"><button class="art-button art-placeholder" data-action="play" data-id="${h(track.id)}" aria-label="${h(tr("Play {title}", { title: track.title }))}">${art(track)}</button><button class="card-play" data-action="play" data-id="${h(track.id)}" aria-label="${h(tr("Play {title}", { title: track.title }))}">${icon("play")}</button></div>
    <button class="card-title" data-action="play" data-id="${h(track.id)}">${h(track.title)}</button><div class="card-artist">${artistLinks(track)}</div>
    <div class="card-genre">${track.source === "local" ? tr("YOUR FILES") : track.album?.title ? h(track.album.title) : tr("SONG")}</div>
    <button class="icon-btn more-card" data-action="track-menu" data-id="${h(track.id)}" aria-label="${h(tr('More options for {title}', { title: track.title }))}">${icon("more")}</button></article>`;
}

function trackRows(list, albumId = "", playlistPositions = null, trackPositions = null) {
  if (!list.length) return "";
  const windowed = trackWindows && list.length > (nativeAudio ? 36 : 80);
  const row = index => {
    const original = list[index];
    const position = trackPositions?.[index] ?? index;
    const resolved = original.source === 'unmatched' && resolvedSpotifyTracks.get(original.id);
    const track = resolved ? getTrack(resolved) || original : original;
    const liked = isLiked(track.id);
    return `
    <div class="track-row ${track.source === "unmatched" ? "unmatched-row" : ""} ${current?.id === track.id ? "current" : ""}" data-track-id="${h(track.id)}" data-track-position="${position}"${windowed ? ` role="listitem" aria-posinset="${index + 1}" aria-setsize="${list.length}"` : ""}${playlistPositions ? ` data-playlist-index="${playlistPositions[index]}"` : ""}>
      <button class="track-number" data-action="play" data-id="${h(track.id)}" data-album-id="${h(albumId)}" aria-label="${h(tr("Play {title}", { title: track.title }))}"><span>${position + 1}</span>${icon("play")}</button>
      <div class="row-song"><button class="thumb art-placeholder" data-action="play" data-id="${h(track.id)}" data-album-id="${h(albumId)}" aria-label="${h(tr("Play {title}", { title: track.title }))}">${art(track)}</button><div class="song-meta"><button class="song-title" data-action="play" data-id="${h(track.id)}" data-album-id="${h(albumId)}">${h(track.title)}</button><div class="row-artists">${track.source === "unmatched" ? `<button class="unmatched-badge" data-action="change-recording" data-id="${h(track.id)}">${h(tr("Choose recording"))}</button>` : ""}${canDownload(track) && library.downloads[track.id]?.nativePath ? `<span class="downloaded-badge">${h(tr("Offline"))}</span>` : ""}${track.explicit ? `<span class="explicit-badge" aria-label="${h(tr("Explicit"))}">E</span>` : ""}${artistLinks(track)}</div></div></div>
      <span class="row-source">${track.album?.id ? `<button class="album-link" data-action="open-album" data-id="${h(track.album.id)}">${h(track.album.title)}</button>` : track.source === "local" ? tr(track.fileId ? "Your files · Offline" : "Local file · Import to play") : track.source === "monochrome" ? "Monochrome" : track.source === "navidrome" ? "Navidrome" : track.source === "youtube" ? "YouTube" : tr("Choose recording")}</span>
      <span class="row-duration" data-duration-for="${h(track.id)}">${track.duration ? formatTime(track.duration) : "—"}</span><span class="row-actions"><button class="icon-btn add-queue-button" data-action="queue-add-track" data-id="${h(track.id)}" aria-label="${h(tr('Add {title} to queue', { title: track.title }))}" title="${h(tr("Add to queue"))}">${icon("plus")}</button><button class="icon-btn ${liked ? "liked" : ""}" data-action="like" data-id="${h(track.id)}" aria-label="${liked ? tr("Unlike") : tr("Like")} ${h(track.title)}" aria-pressed="${liked}">${icon("heart")}</button><button class="icon-btn" data-action="track-menu" data-id="${h(track.id)}" aria-label="${h(tr('More options for {title}', { title: track.title }))}">${icon("more")}</button></span>
    </div>`;
  };
  const rows = windowed ? trackWindows.placeholder(list.length, row)
    : `<div class="track-list">${list.map((_, index) => row(index)).join("")}</div>`;
  return `<div class="table-heading"><span>#</span><span>${h(tr("TITLE"))}</span><span>${h(tr("ALBUM"))}</span><span>${h(tr("TIME"))}</span><span></span></div>${rows}`;
}

function empty(iconName, title, message, action = "discover", label = tr("Find some music")) {
  return `<div class="empty-state"><div class="mini-cover">${icon(iconName)}</div><h2>${h(title)}</h2><p>${h(message)}</p><button class="primary-btn" data-action="${action}">${h(label)}${icon("arrow")}</button></div>`;
}

function skeleton() {
  return `<div class="track-grid">${Array.from({ length: 5 }, () => '<div><div class="skeleton-art"></div><div class="skeleton-line"></div><div class="skeleton-line short"></div></div>').join("")}</div>`;
}

function renderDiscover() {
  const recent = library.playlists.filter(p => p.lastPlayedAt > 0 && p.trackIds.length)
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt).slice(0, 6);
  const sections = homeData.sections;
  let content = `<div class="home-heading"><div><h1>${h(tr("Made for you"))}</h1><p>${h(tr("Recommendations from your listening, likes, and followed artists."))}</p></div><button class="secondary-btn" data-action="refresh">${icon("repeat")}${h(tr("Refresh"))}</button></div>`;
  if (recent.length) content += `<div class="recent-tiles" aria-label="${h(tr('Recently played playlists'))}">${recent.map(p => `<div class="recent-tile">
    <button class="recent-cover art-placeholder" data-view="playlist:${h(p.id)}" aria-label="${h(p.name)}">${playlistCover(p)}</button>
    <div><button class="entity-title" data-view="playlist:${h(p.id)}">${h(p.name)}</button><div class="card-artist">${h(countLabel(p.trackIds.length))}</div></div>
    <button class="icon-btn" data-action="play-playlist" data-id="${h(p.id)}" aria-label="${h(tr('Play {title}', { title: p.name }))}">${icon('play')}</button></div>`).join('')}</div>`;
  if (!sections.length && remoteStatus === "loading") content += `<div class="music-section">${skeleton()}</div>`;
  if (remoteStatus === "error") content += catalogFailure();
  for (const [index, section] of sections.entries()) {
    const title = section.kind === 'related' ? tr('Related artists') : section.kind === 'new' ? tr('New to you')
      : section.kind === 'genre' ? tr('More {genre}', { genre: section.genre }) : tr('Your artist mix');
    const body = section.tracks?.length ? `<div class="track-grid">${section.tracks.map(trackCard).join("")}</div>` : `<div class="artist-grid">${(section.artists || []).map(artistCard).join("")}</div>`;
    content += `<section class="music-section" data-context="home:${index}"><div class="section-heading"><h2>${h(title)}</h2></div>${body}</section>`;
  }
  if (remoteStatus === 'ready' && !sections.length) {
    const message = recommendationArtists().length ? 'No more recommendations for these artists.' : 'Play a song, like a track, or follow an artist to get recommendations.';
    content += empty('music', tr('Find music for your home screen'), tr(message), 'focus-search', tr('Search music'));
  }
  if (library.followedArtists.length) content += `<section class="music-section"><div class="section-heading"><h2>${h(tr("Your artists"))}</h2></div><div class="artist-grid">${library.followedArtists.slice(0, 6).map(artistCard).join("")}</div></section>`;
  return content;
}

function renderSearch() {
  if (!query && !(server && searchCategory === 'navidrome')) return (server ? `<button class="chip" data-action="browse-server">Navidrome</button>` : '') + `<div class="search-intro"><span class="eyebrow">${h(tr("LESS DIGGING. MORE LISTENING."))}</span><h1>${h(tr("Songs. Artists. Albums."))}</h1><p>${h(tr("Find a recording, explore an artist, or play an entire release."))}</p><div class="search-prompts">${recommendationArtists().map(({ name }) => `<button class="chip" data-action="search-name" data-name="${h(name)}">${icon("search")}${h(name)}</button>`).join("")}</div></div>${library.followedArtists.length ? `<section class="music-section"><div class="section-heading"><h2>${h(tr("Your artists"))}</h2></div><div class="artist-grid">${library.followedArtists.slice(0, 6).map(artistCard).join("")}</div></section>` : ""}`;
  const tabs = [["all", tr("All")], ["songs", tr("Songs")], ["youtube", "YouTube"], ["artists", tr("Artists")], ["albums", tr("Albums")]];
  if (server) tabs.splice(1, 0, ['navidrome', 'Navidrome']);
  const music = searchTracks(searchData, searchCategory);
  const exactArtist = searchData.artists?.find(a => a.name.normalize("NFKC").toLocaleLowerCase() === query.normalize("NFKC").toLocaleLowerCase());
  let output = `<div class="search-page-heading"><div><span class="eyebrow">${h(tr("FIND YOUR SOUND"))}</span><h1>${h(searchCategory === 'navidrome' && !query ? 'Navidrome' : tr('Results for “{query}”', { query }))}</h1></div><span class="search-status">${remoteStatus === "ready" ? countLabel(music.length, 'recording') : remoteStatus === 'loading' ? tr("Searching…") : ''}</span></div>`;
  output += `<div class="search-filters" aria-label="${h(tr("Search result types"))}">${tabs.map(([value, label]) => `<button class="chip ${searchCategory === value ? "active" : ""}" data-action="search-filter" data-filter="${value}" aria-pressed="${searchCategory === value}">${label}</button>`).join("")}</div>`;
  if (remoteStatus === "loading") {
    if (['all','songs'].includes(searchCategory) && query) {
      const hits = [];
      for (const track of Object.values(library.tracks)) {
        if (matches(track, query)) hits.push(track);
        if (hits.length === 8) break;
      }
      if (hits.length) { remoteTracks = hits; return output + `<section class="music-section" data-context="quick-search"><h2>${h(tr('Your library'))}</h2>${trackRows(hits)}</section>`; }
    }
    return output + skeleton();
  }
  if (remoteStatus === "error") return output + catalogFailure();
  if (searchCategory === 'youtube') return output + (music.length ? trackRows(music) : '<p class="catalog-empty">' + h(tr('No matches on YouTube.')) + '</p>');
  if (searchCategory === 'navidrome') return output + (music.length ? trackRows(music) : '<p class="catalog-empty">' + h(tr('No matches on Navidrome.')) + '</p>');
  const localMatches = getTracks(library.imports).filter(t => matches(t, query));
  if (searchData.notice) output += `<p class="catalog-notice">${h(tr(searchData.notice))}</p>`;
  if (!music.length && !searchData.artists?.length && !searchData.albums?.length && !localMatches.length) return output + empty("search", tr("No matches for this one."), tr("Try the artist’s name, a shorter title, or another spelling."), "focus-search", tr("Try another search"));
  if (searchCategory === "all") {
    const best = exactArtist || music[0] || searchData.artists?.[0];
    const top = best ? `<section class="top-result"><h2>${h(tr("Top result"))}</h2><article class="top-result-card ${best.name ? "is-artist" : ""}"><button class="top-result-art art-placeholder" data-action="${best.name ? "open-artist" : "play"}" data-id="${h(best.id)}" aria-label="${best.name ? tr("Open") : tr("Play")} ${h(best.name || best.title)}">${art(best)}</button><button class="top-result-name" data-action="${best.name ? "open-artist" : "play"}" data-id="${h(best.id)}">${h(best.name || best.title)}</button><div class="top-result-meta">${best.name ? `<span class="entity-badge">${h(tr("Artist"))}</span>` : `${artistLinks(best)}<span class="entity-badge">${tr("Song")}</span>`}</div><button class="top-result-action" data-action="${best.name ? "open-artist" : "play"}" data-id="${h(best.id)}" aria-label="${best.name ? tr("Open artist") : tr("Play top result")}">${icon(best.name ? "arrow" : "play")}</button></article></section>` : "";
    output += `<div class="search-overview">${top}<section class="search-top-songs"><div class="section-heading"><h2>${h(tr("Songs"))}</h2><button class="text-button" data-action="search-filter" data-filter="songs">${h(tr("Show all"))} ${icon("arrow")}</button></div>${trackRows(music.slice(0, 5))}</section></div>`;
    if (searchData.artists?.length) output += `<section class="music-section"><div class="section-heading"><h2>${h(tr("Artists"))}</h2><button class="text-button" data-action="search-filter" data-filter="artists">${h(tr("Show all"))} ${icon("arrow")}</button></div><div class="artist-grid">${searchData.artists.slice(0, 6).map(artistCard).join("")}</div></section>`;
    if (searchData.albums?.length) output += `<section class="music-section"><div class="section-heading"><h2>${h(tr("Albums & singles"))}</h2><button class="text-button" data-action="search-filter" data-filter="albums">${h(tr("Show all"))} ${icon("arrow")}</button></div><div class="release-grid">${searchData.albums.slice(0, 6).map(releaseCard).join("")}</div></section>`;
  } else if (searchCategory === "artists") output += searchData.artists.length ? `<div class="artist-grid">${searchData.artists.map(artistCard).join("")}</div>` : `<p class="catalog-empty">${h(tr("No artist matches. Try searching only the artist’s name."))}</p>`;
  else if (searchCategory === "albums") output += searchData.albums.length ? `<div class="release-grid">${searchData.albums.map(releaseCard).join("")}</div>` : `<p class="catalog-empty">${h(tr("No album matches for this search."))}</p>`;
  else {
    output += music.length ? trackRows(music) : `<p class="catalog-empty">${h(tr('No song matches for this search.'))}</p>`;
  }
  if (localMatches.length) output += `<section class="music-section" data-context="local-search"><div class="section-heading"><h2>${h(tr("From your files"))}</h2></div>${trackRows(localMatches)}</section>`;
  return output;
}

function renderArtist() {
  const a = currentArtist();
  if (!a?.tracks) return remoteStatus === "error" ? catalogFailure() : `<div class="artist-skeleton"></div>${skeleton()}`;
  const releases = artistReleaseTab === "albums" ? a.albums : artistReleaseTab === "singles" ? a.singles : [...a.albums, ...a.singles];
  return `<section class="artist-hero">${a.banner || a.artwork ? `<img class="artist-hero-image" src="${h(a.banner || a.artwork)}" alt="">` : ""}<div class="artist-hero-shade"></div><div class="artist-hero-text"><span class="artist-kicker">${h(tr("ARTIST"))}</span><h1>${h(a.name)}</h1><p>${a.monthlyListeners ? `<strong>${h(a.monthlyListeners)}</strong> ${h(tr("monthly listeners on Monochrome"))}` : tr("Music on Monochrome")}</p></div></section>
    <div class="artist-body"><div class="artist-controls"><button class="artist-play" data-action="play-all" aria-label="${h(tr('Play {title}', { title: a.name }))}">${icon("play")}</button><button class="secondary-btn follow-button ${followed(a.id) ? "is-following" : ""}" data-action="follow-artist" data-id="${h(a.id)}" aria-pressed="${followed(a.id)}">${followed(a.id) ? icon("check") + "Following" : tr("Follow")}</button><button class="secondary-btn" data-action="artist-radio">${icon("disc")}${h(tr("Artist mix"))}</button><button class="icon-btn" data-action="artist-about" aria-label="About ${h(a.name)}">${icon("more")}</button></div>
    <section class="artist-popular" data-context="artist"><div class="section-heading"><h2>${h(tr("Popular"))}</h2><span class="source-caption">${h(tr("On Monochrome"))}</span></div>${trackRows(a.tracks.slice(0, artistSongLimit))}${a.tracks.length > artistSongLimit ? `<button class="text-button see-more" data-action="more-artist-songs">${h(tr("Show more"))}</button>` : ""}</section>
    <section class="music-section"><div class="section-heading"><h2>${h(tr("Discography"))}</h2><button class="text-button" data-action="open-discography" data-id="${h(a.id)}">${h(tr("Show all"))} ${icon("arrow")}</button></div><div class="release-tabs">${[["all", tr("Popular releases")], ["albums", tr("Albums")], ["singles", tr("Singles and EPs")]].map(([value, label]) => `<button class="chip ${artistReleaseTab === value ? "active" : ""}" data-action="artist-release-filter" data-filter="${value}" aria-pressed="${artistReleaseTab === value}">${label}</button>`).join("")}</div><div class="release-grid">${releases.slice(0, 6).map(releaseCard).join("")}</div>${!releases.length ? `<p class="catalog-empty">${h(tr("No releases in this category are available from Monochrome."))}</p>` : ""}</section>
    ${a.related?.length ? `<section class="music-section"><div class="section-heading"><h2>${h(tr("Fans also like"))}</h2><span class="source-caption">${h(tr("Related artists on Monochrome"))}</span></div><div class="artist-grid">${a.related.slice(0, 6).map(artistCard).join("")}</div></section>` : ""}
    ${a.description ? `<section class="music-section artist-about-section"><div class="section-heading"><h2>${h(tr('About {name}', { name: a.name }))}</h2></div><p>${h(a.description.slice(0, 650))}${a.description.length > 650 ? "…" : ""}</p><button class="text-button see-more" data-action="artist-about">${h(tr("Read more"))}</button></section>` : ""}</div>`;
}

function filteredReleases() {
  const a = currentArtist();
  return sortReleases(discographies.get(pageId())?.releases || [...(a?.albums || []), ...(a?.singles || [])], releaseFilter, releaseSort);
}

function releaseBlock(r) {
  const full = albums.get(r.id);
  return `<section class="release-block" data-release-id="${h(r.id)}"><header class="release-block-header"><button class="release-block-art art-placeholder" data-action="open-album" data-id="${h(r.id)}" aria-label="${h(tr('Open {name}', { name: r.title }))}">${art(r)}</button><div><button class="release-block-title" data-action="open-album" data-id="${h(r.id)}">${h(r.title)}</button><p class="release-meta">${h([tr(r.type), r.year].filter(Boolean).join(" · "))}<span class="release-track-count">${full?.tracks ? ` · ${countLabel(full.tracks.length)}` : ""}</span></p><div class="release-block-actions"><button class="release-play" data-action="play-release" data-id="${h(r.id)}" aria-label="${h(tr('Play {title}', { title: r.title }))}">${icon("play")}</button><button class="icon-btn" data-action="release-queue" data-id="${h(r.id)}" aria-label="Add ${h(r.title)} to queue">${icon("plus")}</button><button class="icon-btn" data-action="download-release" data-id="${h(r.id)}" aria-label="Download ${h(r.title)}">${icon("download")}</button><button class="text-button" data-action="open-album" data-id="${h(r.id)}">${h(tr("Open release"))} ${icon("arrow")}</button></div></div></header><div class="release-tracks" data-album-tracks="${h(r.id)}">${full?.tracks ? trackRows(full.tracks, r.id) : `<div class="release-loading">${h(tr("Loading tracks…"))}</div>`}</div></section>`;
}

function renderDiscography() {
  const a = currentArtist();
  if (!a?.tracks) return remoteStatus === "error" ? catalogFailure() : skeleton();
  const list = filteredReleases();
  return `<div class="discography-heading"><div><button class="artist-back-link" data-action="open-artist" data-id="${h(a.id)}">${h(a.name)}</button><h1>${h(tr("Discography"))}</h1><p>${h(tr("Releases available on Monochrome."))}</p></div><div class="discography-options"><label><span class="sr-only">${h(tr("Release type"))}</span><select id="release-filter" aria-label="${h(tr("Release type"))}"><option value="all" ${releaseFilter === "all" ? "selected" : ""}>${h(tr("All releases"))}</option><option value="albums" ${releaseFilter === "albums" ? "selected" : ""}>${h(tr("Albums"))}</option><option value="singles" ${releaseFilter === "singles" ? "selected" : ""}>${h(tr("Singles and EPs"))}</option></select></label><label><span class="sr-only">${h(tr("Sort releases"))}</span><select id="release-sort" aria-label="${h(tr("Sort releases"))}"><option value="date" ${releaseSort === "date" ? "selected" : ""}>${h(tr("Newest first"))}</option><option value="name" ${releaseSort === "name" ? "selected" : ""}>${h(tr("Name"))}</option></select></label><div class="view-toggle"><button class="icon-btn ${releaseView === "list" ? "on" : ""}" data-action="release-view" data-mode="list" aria-label="${h(tr("List view"))}" aria-pressed="${releaseView === "list"}">${icon("list")}</button><button class="icon-btn ${releaseView === "grid" ? "on" : ""}" data-action="release-view" data-mode="grid" aria-label="${h(tr("Grid view"))}" aria-pressed="${releaseView === "grid"}">${icon("grid")}</button></div></div></div>${remoteStatus === "loading" && !discographies.has(a.id) ? `<div class="inline-loading">${h(tr("Loading the full discography…"))}</div>` : ""}${remoteStatus === "error" ? catalogFailure() : ""}${releaseView === "grid" ? `<div class="release-grid">${list.slice(0, releaseLimit * 2).map(releaseCard).join("")}</div>` : `<div class="discography-list">${list.slice(0, releaseLimit).map(releaseBlock).join("")}</div>`}${!list.length && remoteStatus !== "loading" ? `<p class="catalog-empty">${h(tr("No releases in this category."))}</p>` : ""}${list.length > (releaseView === "grid" ? releaseLimit * 2 : releaseLimit) ? `<button class="secondary-btn load-more" data-action="more-releases">${h(tr("More releases"))}</button>` : ""}`;
}

function renderAlbum() {
  const album = albums.get(pageId());
  if (!album?.tracks) return remoteStatus === "error" ? catalogFailure() : `<div class="album-skeleton"></div>${skeleton()}`;
  return `<section class="album-hero"><div class="album-hero-art art-placeholder">${art(album, false)}</div><div><span class="eyebrow">${h(tr(album.type).toUpperCase())}</span><h1>${h(album.title)}</h1><div class="album-credits">${album.artists.map(a => a.id ? `<button class="artist-link" data-action="open-artist" data-id="${h(a.id)}">${h(a.name)}</button>` : h(a.name)).join(", ")}<span> · ${h(album.year)} · ${countLabel(album.tracks.length)}${album.duration ? ` · ${tr('{minutes} min', { minutes: Math.floor(album.duration / 60) })}` : ""}</span></div></div></section><div class="album-body"><div class="artist-controls"><button class="artist-play" data-action="play-all" aria-label="${h(tr('Play {title}', { title: album.title }))}">${icon("play")}</button><button class="secondary-btn" data-action="shuffle-all">${icon("shuffle")}${h(tr("Shuffle"))}</button><button class="secondary-btn" data-action="release-queue" data-id="${h(album.id)}">${icon("queue")}${h(tr("Add to queue"))}</button><button class="secondary-btn" data-action="download-release" data-id="${h(album.id)}">${icon("download")}${h(tr("Download album"))}</button></div>${trackRows(album.tracks, album.id)}${album.description ? `<p class="album-description">${h(album.description.slice(0, 1000))}</p>` : ""}<p class="catalog-credit">${h(tr("Music and release information from Monochrome."))}</p></div>`;
}

async function ensureAlbum(id, force = false) {
  if (!force && albums.get(id)?.tracks) return albums.get(id);
  if (!force && albumRequests.has(id)) return albumRequests.get(id);
  const request = musicRequest("album", { id, force }).then(album => { albums.set(id, album); registerCatalog(album); return album; }).finally(() => albumRequests.delete(id));
  albumRequests.set(id, request);
  return request;
}

let releaseObserver;
let coverObserver;
function observeReleaseTracks() {
  coverObserver?.disconnect();
  coverObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const node = entry.target;
      coverObserver.unobserve(node);
      const id = node.dataset.coverAlbum;
      if (albums.get(id)?.artwork || albums.get(id)?.tracks) continue;
      ensureAlbum(id).then(album => { if (node.isConnected) node.innerHTML = album.artwork ? art(album).replace(/^<span[^>]*>|<\/span>$/g, '') : coverCollage(album); }).catch(() => {});
    }
  }, { rootMargin: '200px' });
  document.querySelectorAll('[data-cover-album]').forEach(node => coverObserver.observe(node));
  releaseObserver?.disconnect();
  if (!page.startsWith("discography:") || releaseView !== "list") return;
  releaseObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const node = entry.target;
      const id = node.dataset.albumTracks;
      releaseObserver.unobserve(node);
      if (albums.get(id)?.tracks) continue;
      ensureAlbum(id).then(album => {
        if (!node.isConnected) return;
        node.innerHTML = trackRows(album.tracks, id);
        trackWindows?.mount(node);
        const count = node.closest(".release-block").querySelector(".release-track-count");
        count.textContent = ` · ${countLabel(album.tracks.length)}`;
        const cover = node.closest('.release-block').querySelector('[data-cover-album]');
        if (cover && !album.artwork) cover.innerHTML = coverCollage(album);
        updatePlayIcons();
      }).catch(error => { if (node.isConnected) node.innerHTML = `<p class="release-loading">${h(tr(String(error.message || error)))} <button class="text-button" data-action="retry-release" data-id="${h(id)}">${h(tr("Retry"))}</button></p>`; });
    }
  }, { rootMargin: "300px" });
  document.querySelectorAll("[data-album-tracks]").forEach(node => releaseObserver.observe(node));
}

function sortedTracks(ids) {
  const list = getTracks(ids);
  if (sort === "title") list.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === "artist") list.sort((a, b) => a.artist.localeCompare(b.artist));
  return list;
}

function collectionTracks() {
  if (page === "liked") return sortedTracks(library.liked);
  if (page === "local") return sortedTracks(library.imports);
  if (page === "downloads") return sortedTracks(Object.keys(library.downloads).filter(id => library.downloads[id]?.nativePath));
  if (page.startsWith("playlist:")) return sortedTracks(playlist()?.trackIds || []);
  if (page === "search") {
    const results = searchTracks(searchData, searchCategory);
    return ['navidrome', 'youtube'].includes(searchCategory) ? results : [...getTracks(library.imports).filter(t => matches(t, query)), ...results];
  }
  if (page.startsWith("artist:")) return currentArtist()?.tracks || [];
  if (page.startsWith("album:")) return albums.get(pageId())?.tracks || [];
  if (page.startsWith("discography:")) return filteredReleases().flatMap(r => albums.get(r.id)?.tracks || []);
  return remoteTracks;
}

function renderPlaylistSearch(label) {
  const term = playlistSearchQueries.get(page) || '';
  return `<div class="search-box playlist-search" role="search" aria-label="${h(tr(label))}">
    ${icon('search')}
    <input id="playlist-search" type="search" value="${h(term)}" data-page="${h(page)}" aria-label="${h(tr(label))}" aria-controls="playlist-search-results" placeholder="${h(tr(label))}" maxlength="300" autocomplete="off" spellcheck="false">
    <button type="button" class="icon-btn ${term ? '' : 'hidden'}" data-action="clear-playlist-search" aria-label="${h(tr('Clear search'))}">${icon('close')}</button>
  </div>`;
}

function playlistSearchEmpty(message) {
  return `<p class="playlist-search-empty" role="status">${h(tr(message))}</p>`;
}

function renderPlaylistTrackResults(collection, list = collectionTracks()) {
  const term = playlistSearchQueries.get(page) || '';
  const results = filterPlaylistTracks(collection?.trackIds || list.map(t => t.id), list, term);
  if (results.tracks.length) return trackRows(results.tracks, '', collection ? results.playlistPositions : null, results.trackPositions);
  if (term.trim()) return playlistSearchEmpty('No songs match your search.');
  return empty('music', tr('Good playlists start with one song.'), tr('Find a track, open its menu, and add it to this playlist.'), 'discover', tr('Explore music'));
}

function renderCollection() {
  const local = page === "local";
  const liked = page === "liked";
  const downloaded = page === "downloads";
  const collection = playlist();
  if (!local && !liked && !downloaded && !collection) return empty("music", tr("This playlist is gone."), tr("There’s more music waiting for you."));
  const title = downloaded ? tr("Downloads") : liked ? tr("Liked songs") : local ? tr("Your music, here.") : collection.name;
  const list = collectionTracks();
  const subtitle = downloaded ? tr("Saved on this device. Playback uses these files before the internet.") : liked ? tr("All the songs that felt like a yes.") : local ? tr("Imported audio saved on this device.") : playlistDetails(collection).description || tr("A little collection, entirely your own.");
  const results = collection || ((liked || downloaded) && list.length > 0)
    ? `${renderPlaylistSearch(liked ? 'Search liked songs' : downloaded ? 'Search downloads' : 'Search this playlist')}<div id="playlist-search-results">${renderPlaylistTrackResults(collection, list)}</div>`
    : list.length ? trackRows(list)
    : downloaded ? empty("download", tr("Keep your music with you."), tr("Download a song, album, or playlist to play it from this device without streaming."), "discover", tr("Find music"))
    : empty(local ? "folder" : "heart", local ? tr("A home for your own music.") : tr("Your favorites start here."), local ? tr("Import MP3, FLAC, WAV, M4A, or other audio your device supports. Originals stay right where they are.") : tr("Tap the heart on anything you love. We’ll keep it here for you."), local ? "import" : "discover", local ? tr("Import") : tr("Explore music"));
  const cover = collection
    ? `<button class="collection-cover playlist-edit-cover" data-action="edit-playlist" aria-label="${h(tr('Edit playlist'))}" aria-haspopup="dialog">${playlistCover(collection)}<span>${icon('edit')}</span></button>`
    : `<div class="collection-cover ${liked ? 'heart-cover' : local ? 'folder-cover' : ''}">${icon(liked ? 'heart' : local ? 'folder' : 'music')}</div>`;
  return `<div class="page-heading"><div class="page-heading-row">${cover}<div class="collection-details"><span class="eyebrow">${local ? tr("ALWAYS WITH YOU") : tr("YOUR COLLECTION")}</span><h1>${h(title)}</h1><p>${h(subtitle)}<br>${countLabel(list.length)}</p></div></div></div><div class="page-toolbar${collection || liked ? ' playlist-toolbar' : ''}"><button class="primary-btn" data-action="play-all" ${!list.some(track => track.source !== "unmatched") ? "disabled" : ""}>${icon("play")}${h(tr("Play all"))}</button>${local ? `<button class="secondary-btn" data-action="import" aria-haspopup="dialog">${icon("import")}${h(tr("Import"))}</button>` : `<button class="secondary-btn" data-action="shuffle-all" ${!list.some(track => track.source !== "unmatched") ? "disabled" : ""}>${icon("shuffle")}${h(tr("Shuffle"))}</button>`}${!local && !downloaded && list.some(canDownloadInBulk) ? `<button class="secondary-btn" data-action="download-collection">${icon("download")}${h(tr("Download all"))}</button>` : ""}${(liked || collection) && list.some(track => track.importRecord) ? rematchButton() : ""}${liked && library.liked.length ? `<button class="secondary-btn" data-action="clear-likes" aria-haspopup="dialog">${icon("trash")}${h(tr("Clear likes"))}</button>` : ""}${downloaded ? `<button class="secondary-btn" data-action="download-status">${h(tr("Downloads"))}</button>` : ""}${collection ? `<button class="secondary-btn" data-action="import" aria-haspopup="dialog" data-id="${h(collection.id)}">${icon("import")}${h(tr("Import"))}</button><button class="secondary-btn ${collection.pinnedAt ? "on" : ""}" data-action="pin-playlist" data-id="${h(collection.id)}" aria-pressed="${!!collection.pinnedAt}">${icon("pin")}${collection.pinnedAt ? tr("Unpin") : tr("Pin playlist")}</button><button class="icon-btn" data-action="edit-playlist" title="${h(tr("Edit playlist"))}" aria-label="${h(tr("Edit playlist"))}" aria-haspopup="dialog">${icon("edit")}</button><button class="icon-btn" data-action="delete-playlist" aria-label="${h(tr("Delete playlist"))}">${icon("trash")}</button>` : ""}<select id="sort" aria-label="${h(tr("Sort tracks"))}"><option value="added" ${sort === "added" ? "selected" : ""}>${h(tr("Recently added"))}</option><option value="title" ${sort === "title" ? "selected" : ""}>${h(tr("Song title"))}</option><option value="artist" ${sort === "artist" ? "selected" : ""}>${h(tr("Artist"))}</option></select></div>${results}`;
}

function renderLibraryPlaylists() {
  const term = playlistSearchQueries.get('library') || '';
  const playlists = sortPlaylists(library.playlists, term);
  if (!playlists.length) {
    return term.trim() ? playlistSearchEmpty('No playlists match your search.')
      : empty("music", tr("Make a little collection."), tr("For late nights, long walks, or no reason at all."), "create-playlist", tr("Create a playlist"));
  }
  const cards = playlists.map(p => `<article class="playlist-card"><button class="playlist-open" data-view="playlist:${h(p.id)}"><span class="mini-cover">${playlistCover(p)}</span><span><strong>${h(p.name)}</strong><small>${p.pinnedAt ? 'Pinned · ' : ''}${countLabel(p.trackIds.length)}</small></span></button><button class="icon-btn playlist-pin ${p.pinnedAt ? 'on' : ''}" data-action="pin-playlist" data-id="${h(p.id)}" aria-label="${p.pinnedAt ? tr("Unpin") : tr("Pin")} ${h(p.name)}" aria-pressed="${!!p.pinnedAt}">${icon('pin')}</button></article>`).join('');
  return `<div class="playlist-cards">${cards}</div>`;
}

let rematch = null;

function rematchButton(inLibrary = false) {
  return `<button class="${inLibrary ? '' : 'secondary-btn'}" data-action="rematch" aria-haspopup="dialog">${icon('rematch')}${h(tr('Rematch songs'))}</button>`;
}

function rematchDialog() {
  if (rematch) {
    openDialog(`${dialogTop(tr('Rematching songs'))}
      <p class="dialog-description">${h(rematch.name)}</p>
      <p class="import-status" role="status"></p><progress class="import-progress" value="0" max="${rematch.total}"></progress>
      <div class="dialog-buttons"><button class="secondary-btn" data-action="cancel-rematch" ${rematch.saving ? 'disabled' : ''}>${h(tr('Cancel'))}</button>
      <button class="primary-btn" data-action="close-dialog">${h(tr('Hide'))}</button></div>`, 'rematch');
    rematchProgress(rematch.checked);
    return;
  }
  const scope = page;
  const name = playlist()?.name || tr(scope === 'liked' ? 'Liked songs' : 'Your library');
  const targets = rematchTargets(library, scope);
  openDialog(`${dialogTop(tr('Rematch songs'))}
    <p class="dialog-description"><strong>${h(name)} · ${h(countLabel(targets.size))}</strong></p>
    <p class="dialog-description">${h(tr(targets.size ? 'Check original titles and artists again. Try YouTube if no clear match is found. Clear matches update across your library. If several imports share a recording, only this selection changes. Manual picks are skipped.' : 'No imported songs to rematch here. Manual picks are skipped.'))}</p>
    <div class="dialog-buttons"><button class="secondary-btn" data-action="close-dialog">${h(tr(targets.size ? 'Cancel' : 'Close'))}</button>
    ${targets.size ? `<button class="primary-btn" id="start-rematch">${h(tr('Start rematch'))}</button>` : ''}</div>`, 'rematch-confirm');
  const start = dialog.querySelector('#start-rematch');
  if (start) start.onclick = () => runRematch(scope, name, targets);
}

function rematchProgress(checked) {
  rematch.checked = checked;
  if (!dialog.open || dialog.dataset.kind !== 'rematch') return;
  dialog.querySelector('progress').value = checked;
  dialog.querySelector('.import-status').textContent = tr('{done} / {total} recordings checked', { done: checked, total: rematch.total });
}

function cancelRematch() {
  rematch?.controller.abort();
  rematch = null;
}

function rematchReport(name, targets, result, count) {
  const lines = [tr('Updated: {count}', { count }), tr('Already matched: {count}', { count: result.unchanged })];
  if (result.unresolved.length) lines.push(tr('No clear match: {count}', { count: result.unresolved.length }));
  if (result.errors) lines.push(tr('Couldn’t check: {count}. Try again later.', { count: result.errors }));
  if (result.found.size > count) lines.push(tr('Skipped after library changes: {count}', { count: result.found.size - count }));
  const summary = lines.join(' · ');
  if (!dialog.open || dialog.dataset.kind !== 'rematch') return toast(summary, 9000);
  const rows = result.unresolved.filter(id => library.tracks[id]);
  openDialog(`${dialogTop(tr('Rematch complete'))}
    <p class="dialog-description"><strong>${h(name)} · ${h(countLabel(targets.size))}</strong></p>
    <p class="dialog-description" role="status">${h(summary)}</p>
    ${rows.length ? `<div class="import-errors"><h3>${h(tr('Review recordings'))}</h3>
      <p>${h(tr('No clear match was found. Your current recordings were kept. Select a song to choose another recording.'))}</p>
      <div id="rematch-review"></div></div>` : ''}
    <div class="dialog-buttons"><button class="primary-btn" data-action="close-dialog">${h(tr('Close'))}</button></div>`, 'rematch-results');
  const list = dialog.querySelector('#rematch-review');
  if (!list) return;
  let offset = 0;
  function more() {
    list.querySelector('[data-more]')?.remove();
    const group = rows.slice(offset, offset + 40);
    list.insertAdjacentHTML('beforeend', group.map(id => {
      const seed = targets.get(id);
      return `<button class="unmatched-import" data-action="change-recording" data-id="${h(id)}"><strong>${h(seed.title)}</strong><span>${h(seed.artist)}</span></button>`;
    }).join(''));
    offset += group.length;
    if (offset < rows.length) {
      list.insertAdjacentHTML('beforeend', `<button class="secondary-btn" data-more>${h(tr('Show more'))}</button>`);
      list.querySelector('[data-more]').onclick = more;
    }
  }
  more();
}

async function runRematch(scope, name, targets) {
  if (rematch) return;
  if (!storageReady) { toast(tr('Restart the app to reopen your library before making changes.')); return; }
  const job = rematch = { name, total: targets.size, checked: 0, controller: new AbortController() };
  rematchDialog();
  let message, report;
  try {
    const result = await scanRecordings(targets, musicRequest, job.controller.signal, rematchProgress);
    if (!result || job !== rematch) return;
    const apply = async () => {
      if (job !== rematch) return;
      const changes = rematchChanges(library, scope, targets, result.found);
      if (!changes.size) return 0;
      job.saving = true;
      const cancel = dialog.querySelector('[data-action="cancel-rematch"]');
      if (cancel) cancel.disabled = true;
      const replacements = useSpotifyRecordings(changes, { rematch: true, scope });
      await saveLibrary();
      return replacements.size;
    };
    const count = await (spotifyJob ? spotifyJob.withLibrary(apply) : apply());
    report = () => rematchReport(name, targets, result, count);
  } catch (error) {
    message = tr(String(error.message || error));
  } finally {
    if (rematch === job) {
      rematch = null;
      if (job.saving) render();
      if (report) report();
      else if (dialog.open && dialog.dataset.kind === 'rematch') closeDialog();
      if (message) toast(message, 7000);
    }
  }
}

function renderLibrary() {
  return `<div class="page-heading"><span class="eyebrow">${h(tr("ALL YOUR GOOD THINGS"))}</span><h1>${h(tr("Your library."))}</h1><p>${h(tr("Little collections. Endless possibilities."))}</p><div class="library-shortcuts"><button data-view="stats">${icon("stats")}${h(tr("Listening stats"))}</button><button data-view="liked">${icon("heart")}${h(tr("Liked songs"))} <span class="muted">${library.liked.length}</span></button><button data-view="local">${icon("folder")}${h(tr("Local files"))} <span class="muted">${library.imports.length}</span></button><button data-view="downloads">${icon("download")}${h(tr("Downloads"))} <span class="muted">${Object.values(library.downloads).filter(file => file?.nativePath).length}</span></button><button data-action="import" aria-haspopup="dialog">${icon("import")}${h(tr("Import"))}</button>${rematchButton(true)}</div></div>${library.followedArtists.length ? `<section class="library-artists"><div class="section-heading"><h2>${h(tr("Artists you follow"))}</h2></div><div class="artist-grid">${library.followedArtists.map(artistCard).join("")}</div></section>` : ""}<div class="section-heading"><div><h2>${h(tr("Your playlists"))}</h2><p>${h(tr("Pinned first · Recently played"))}</p></div><button class="secondary-btn" data-action="create-playlist">${icon("plus")}${h(tr("New playlist"))}</button></div>${renderPlaylistSearch('Search playlists')}<div id="playlist-search-results">${renderLibraryPlaylists()}</div>`;
}

function refreshPlaylistSearchResults() {
  const results = $('#playlist-search-results');
  if (!results) return;
  trackWindows?.clear();
  results.innerHTML = page === 'library' ? renderLibraryPlaylists() : renderPlaylistTrackResults(playlist());
  trackWindows?.mount(results);
}

function updatePlaylistSearch(input) {
  if (input.value) playlistSearchQueries.set(page, input.value);
  else playlistSearchQueries.delete(page);
  input.parentElement.querySelector('[data-action="clear-playlist-search"]').classList.toggle('hidden', !input.value);
  refreshPlaylistSearchResults();
}

function renderSidebar() {
  $("#liked-count").textContent = library.liked.length;
  $("#playlist-nav").innerHTML = sortPlaylists(library.playlists).map((p) => `<button title="${h(p.name)}" class="playlist-link ${page === `playlist:${p.id}` ? "active" : ""}" data-view="playlist:${h(p.id)}"><span class="mini-cover">${playlistCover(p)}</span>${p.pinnedAt ? icon('pin', 'sidebar-pin') : ''}<span>${h(p.name)}</span></button>`).join("");
  document.querySelectorAll("[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === page || button.classList.contains("nav-item") && button.dataset.view === "stats" && isStatsPage() || button.dataset.view === "library" && (page === "local" || page === "downloads" || page.startsWith("playlist:"))));
}

function isStatsPage() { return page === 'stats' || page.startsWith('stats:'); }
function renderStats() {
  listening?.flush();
  return listeningView({ page, owner: library.cloud?.active, nativeAudio, h, art, icon, getTrack });
}
function render() {
  const focused = document.activeElement;
  const restoreSearch = focused?.id === 'playlist-search' && focused.dataset.page === page;
  trackWindows?.clear();
  document.body.classList.toggle("artist-page", page.startsWith("artist:"));
  document.body.classList.toggle("album-page", page.startsWith("album:"));
  document.body.classList.toggle("discography-page", page.startsWith("discography:"));
  view.innerHTML = isStatsPage() ? renderStats() : page === "discover" ? renderDiscover() : page === "search" ? renderSearch() : page === "library" ? renderLibrary() : page.startsWith("artist:") ? renderArtist() : page.startsWith("discography:") ? renderDiscography() : page.startsWith("album:") ? renderAlbum() : renderCollection();
  if (isStatsPage()) fillStatsPortraits(view);
  if (queueAddMode) view.insertAdjacentHTML('afterbegin', `<div class="queue-add-banner"><span>${h(tr("Use"))} ${icon('plus')} ${h(tr("beside a song to add it to your queue."))}</span><button class="secondary-btn" data-action="queue-add-done">${h(tr("Done"))}</button></div>`);
  const catalogPage = ["discover", "search"].includes(page) || /^(artist|album|discography):/.test(page);
  view.setAttribute("aria-busy", catalogPage && remoteStatus === "loading" && (page !== "search" || !!query));
  document.body.classList.toggle("searching", page === "search");
  $("#clear-search").classList.toggle("hidden", !query);
  if ($("#navigate-back")) $("#navigate-back").disabled = !navigationHistory.length;
  renderSidebar();
  trackWindows?.mount(view);
  observeReleaseTracks();
  const field = restoreSearch && $('#playlist-search');
  if (field) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(focused.selectionStart, focused.selectionEnd, focused.selectionDirection);
  }
}

function recommendationArtists() {
  return tasteProfile(library, historyRows(library.cloud?.active, nativeAudio)).seeds;
}

async function loadCatalog(force = false) {
  const ticket = ++requestId;
  const target = page;
  const q = query;
  clearTimeout(searchTimer);
  catalogError = "";
  if (target === "search") { remoteTracks = []; searchData = catalogCache.get(q) || { tracks: [], albums: [], artists: [] }; }
  if (target === "search" && !q && !(server && searchCategory === 'navidrome')) { remoteStatus = "ready"; render(); return; }
  remoteStatus = "loading";
  render();
  try {
    if (target === "search") {
      if (searchCategory === 'youtube' || (server && searchCategory === 'navidrome')) {
        const result = searchCategory === 'youtube'
          ? await musicRequest('search', { source: 'youtube', query: q, force })
          : await musicRequest('navidrome', { search: true, query: q });
        if (ticket !== requestId) return;
        registerCatalog(result);
        searchData = result;
        remoteTracks = result.tracks;
        remoteStatus = 'ready';
        render();
        return;
      }
      const previous = catalogCache.get(q);
      searchData = previous || { tracks: [], artists: [], albums: [] };
      const valid = () => ticket === requestId && page === 'search' && query === q;
      const result = !force && previous?.musicLoaded ? previous :
        await searchSources(musicRequest, q, force, !!server, valid, partial => {
          if (!valid()) return;
          searchData = { ...searchData, ...partial };
          registerCatalog(searchData);
          remoteTracks = searchData.tracks;
          remoteStatus = 'ready';
          render();
        });
      if (ticket !== requestId) return;
      searchData = { ...result, musicLoaded: true };
      registerCatalog(searchData);
      remoteTracks = searchData.tracks;
      if (!result.transient) catalogCache.set(q, searchData);
      if (catalogCache.size > 80) catalogCache.delete(catalogCache.keys().next().value);
    } else if (target.startsWith("artist:")) {
      const id = target.slice(7);
      const result = !force && artists.get(id)?.tracks ? artists.get(id) : await musicRequest("artist", { id, name: artists.get(id)?.name, force });
      artists.set(id, { ...result, artwork: artists.get(id)?.artwork || result.artwork });
      registerCatalog(result);
      if (ticket !== requestId) return;
      remoteTracks = result.tracks;
    } else if (target.startsWith("discography:")) {
      const id = target.slice(12);
      if (!artists.get(id)?.tracks) {
        const a = await musicRequest("artist", { id, name: artists.get(id)?.name });
        artists.set(id, a);
        registerCatalog(a);
      }
      const result = !force && discographies.has(id) ? discographies.get(id) : await musicRequest("discography", { id, force });
      discographies.set(id, result);
      registerCatalog(result);
      if (ticket !== requestId) return;
    } else if (target.startsWith("album:")) {
      const album = await ensureAlbum(target.slice(6), force);
      if (ticket !== requestId) return;
      remoteTracks = album.tracks;
    } else if (target === "discover") {
      listening?.flush();
      const taste = tasteProfile(library, historyRows(library.cloud?.active, nativeAudio));
      let sections = [];
      try {
        if (taste.seeds.length) ({ sections } = await musicRequest('home', {
          artists: taste.seeds, similar: taste.similar, genres: taste.tags, recent: library.recent, force, mix: true
        }));
      } catch (error) {
        if (!taste.libraryPicks.length) throw error;
      }
      const home = mixes(sections, taste, force ? ++rotation : rotation);
      if (ticket !== requestId) return;
      registerCatalog(home);
      homeData = home;
      remoteTracks = home.sections.flatMap(s => s.tracks || []);
    } else { remoteStatus = "ready"; render(); return; }
    if (ticket !== requestId) return;
    remoteStatus = "ready";
    render();
  } catch (error) {
    if (ticket !== requestId) return;
    catalogError = String(error.message || error);
    remoteStatus = "error";
    render();
  }
}

function navigationSnapshot() {
  return { page, sort, query, searchCategory, artistReleaseTab, artistSongLimit, releaseFilter, releaseLimit, scroll: window.scrollY };
}

function transitionPage(back) {
  if (!view.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  view.getAnimations().forEach(animation => animation.cancel());
  const distance = (back ? -1 : 1) * (mobileApp ? 18 : 24);
  view.animate([
    { opacity: .35, transform: `translate3d(${distance}px, 0, 0)` },
    { opacity: 1, transform: 'translate3d(0, 0, 0)' },
  ], { duration: mobileApp ? 260 : 340, easing: 'cubic-bezier(.18,.78,.2,1)' });
}

function navigate(next, remember = true) {
  if (next !== page) transitionPage(false);
  if (remember && next !== page) navigationHistory.push(navigationSnapshot());
  ++requestId;
  clearTimeout(searchTimer);
  page = next;
  sort = "added";
  artistSongLimit = 10;
  artistReleaseTab = "all";
  releaseLimit = 8;
  if (!next.startsWith("discography:")) releaseFilter = "all";
  document.body.classList.remove("player-expanded");
  if (page !== "search") { query = ""; $("#search").value = ""; }
  remoteStatus = "ready";
  if (["discover", "search"].includes(page) || /^(artist|album|discography):/.test(page)) loadCatalog();
  else render();
  window.scrollTo({ top: 0 });
  trackWindows?.refresh();
  if (next === "search") requestAnimationFrame(() => $("#search").focus());
}

function goBack() {
  const previous = navigationHistory.pop();
  if (!previous) return;
  ++requestId;
  clearTimeout(searchTimer);
  transitionPage(true);
  page = previous.page;
  sort = previous.sort;
  query = previous.query;
  searchCategory = !server && previous.searchCategory === 'navidrome' ? 'all' : previous.searchCategory;
  artistReleaseTab = previous.artistReleaseTab;
  artistSongLimit = previous.artistSongLimit;
  releaseFilter = previous.releaseFilter;
  releaseLimit = previous.releaseLimit;
  $("#search").value = query;
  if (["discover", "search"].includes(page) || /^(artist|album|discography):/.test(page)) {
    const loaded = loadCatalog();
    const restoringRequest = requestId;
    loaded.then(() => {
      if (requestId === restoringRequest) {
        window.scrollTo({ top: previous.scroll });
        trackWindows?.refresh();
      }
    });
  } else {
    render();
    window.scrollTo({ top: previous.scroll });
    trackWindows?.refresh();
  }
}

if (platform === 'android') {
  window.undertoneBack = () => {
    if (dialog.open) closeDialog();
    else if (!$('#queue-panel').classList.contains('hidden')) actions.queue();
    else if (document.body.classList.contains('player-expanded')) document.body.classList.remove('player-expanded');
    else if (queueAddMode) actions['queue-add-done']();
    else goBack();
  };
}

function updatePlayIcons() {
  lyricsView.playback(playing, loading);
  $('#seek').disabled = !current || loading;
  $("#play-pause").innerHTML = icon(playing ? "pause" : "play");
  $("#play-pause").setAttribute("aria-label", playing ? tr("Pause") : tr("Play"));
  $("#play-pause").setAttribute("aria-busy", loading);
  const toggle = $('.q-toggle');
  if (toggle) {
    toggle.innerHTML = icon(playing ? 'pause' : 'play');
    toggle.setAttribute('aria-label', tr(playing ? 'Pause' : 'Play'));
  }
  document.querySelectorAll("[data-track-id]").forEach((element) => element.classList.toggle("current", element.dataset.trackId === current?.id));
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
}

const serverImages = serverCovers(async (cover, coverId) => {
  if (!server && !library.downloads['navidrome:' + cover]?.nativePath) return;
  return musicRequest('navidrome', { cover, coverId });
});
let serverArtwork = '';
function updateServerCover() {
  serverArtwork = '';
  if (current?.source !== 'navidrome') return;
  const track = current;
  serverImages.load(track.remoteId, track.coverId).then(image => {
    if (!image || current !== track) return;
    serverArtwork = image;
    mediaMetadata();
    if (lyricsView.isOpen()) showLyricsTrack(dialog, { ...current, artwork: image });
  });
}

function updatePlayer() {
  $("#now-title").textContent = current?.title || tr("Make yourself at home");
  $("#now-artist").textContent = current?.artist || tr("Pick a track and settle in");
  $("#now-artist").disabled = !current?.artists?.some(a => a.id);
  $("#now-art").innerHTML = current ? art(current, false) : icon("disc");
  $("#now-like").disabled = !current;
  lyricsSession.trackChanged(current);
  $("#lyrics-toggle").disabled = !current || lyricsSession.unavailable;
  updateServerCover();
  $("#now-like").classList.toggle("liked", !!current && isLiked(current.id));
  $("#now-like").setAttribute("aria-label", current && isLiked(current.id) ? tr("Unlike current song") : tr("Like current song"));
  ["#play-pause", "#previous", "#next"].forEach((selector) => $(selector).disabled = !current);
  $("#seek").disabled = !current;
  $("#duration").textContent = formatTime(current?.duration);
  updatePlayIcons();
  renderQueue();
}

function collectionId() {
  return playlist()?.id || (['liked', 'downloads', 'local'].includes(page) ? '@' + page : null);
}

function updateStageSource() {
  const tag = $('.album-tag');
  const id = current?.playlistId;
  const list = id && library.playlists.find(item => item.id === id);
  const preset = { '@liked': ['heart', 'Liked songs'], '@local': ['music', 'Local files'],
    '@downloads': ['download', 'Downloads'] }[id];
  const name = list?.name || (preset && tr(preset[1])) || current?.album?.title;
  tag.hidden = !name;
  if (!name) { tag.replaceChildren(); return; }
  const cover = list ? playlistCover(list) : icon(preset?.[0] || 'disc');
  tag.innerHTML = `<span class="source-art">${cover}</span><span dir="auto">${h(name)}</span>`;
}

function updateStage() {
  if (!lyricsView.isOpen()) return;
  updateStageSource();
  updateVolume();
  const like = $('.stage-like');
  like.classList.toggle('liked', isLiked(current?.id));
  like.setAttribute('aria-pressed', isLiked(current?.id));
  like.setAttribute('aria-label', $('#now-like').getAttribute('aria-label'));
  for (const action of ['shuffle','repeat']) {
    const control = dialog.querySelector('[data-action="' + action + '"]');
    control.setAttribute('aria-pressed', $('#' + action).getAttribute('aria-pressed'));
    control.setAttribute('aria-label', $('#' + action).getAttribute('aria-label'));
    control.classList.toggle('single', action === 'repeat' && repeat === 'one');
  }
  const i = nativeAudio && shuffle && !shuffleOrder.length ? nativeUpcoming :
    nextQueueIndex(queue, queueIndex, shuffle && shuffleOrder, { direction: 1, repeat, ended: false });
  const upcoming = queue[i];
  $('.stage-next div').innerHTML = upcoming ?
    `<span class="thumb art-placeholder">${art(upcoming)}</span><b>${h(upcoming.title)}</b><small>${h(upcoming.artist)}</small>`
    : `<b>${tr('View queue')}</b>`;
  $('.stage-next').dataset.index = i;
  watchWaveform(dialog, audio, nativeAudio, () => playing, () => nativeLevel);
}

function showTrackLyrics() {
  if (!current) return;
  const opened = lyricsSession.open(current);
  const volume = $('.stage-volume input');
  volume.oninput = () => {
    $('#volume').value = volume.value;
    $('#volume').dispatchEvent(new Event('input'));
  };
  volume.onchange = () => $('#volume').dispatchEvent(new Event('change'));
  if (current.source === 'navidrome' && serverArtwork)
    showLyricsTrack(dialog, { ...current, artwork: serverArtwork });
  updateStage();
  lyricsView.playback(playing, loading);
  lyricsView.progress(lyricsSession.position, current.duration || 0);
  return opened;
}

function updateProgress(position = audio.currentTime, duration = audio.duration, age = 0) {
  lyricsSession.sync(position, performance.now() - age);
  const length = Number.isFinite(duration) && duration > 0 ? duration : current?.duration || 0;
  lyricsView.progress(lyricsSession.position, length);
  if (!seeking) {
    $("#seek").value = length ? Math.min(1000, position / length * 1000) : 0;
    setRange($("#seek"));
  }
  const elapsed = formatTime(position), total = formatTime(length);
  if ($('#elapsed').textContent !== elapsed) $('#elapsed').textContent = elapsed;
  if ($('#duration').textContent !== total) $('#duration').textContent = total;
  if (!nativeAudio && length && "mediaSession" in navigator && navigator.mediaSession.setPositionState) {
    try { navigator.mediaSession.setPositionState({ duration: length, playbackRate: 1, position: Math.min(length, Math.max(0, position)) }); } catch {}
  }
}

function setRange(input) { input.style.setProperty("--fill", `${Number(input.value) / Number(input.max) * 100}%`); }

function seekPlayback(seconds) {
  if (!current || loading || !Number.isFinite(seconds)) return false;
  const length = nativeAudio ? current.duration : audio.duration || current.duration;
  if (!Number.isFinite(length) || length <= 0) return false;
  const time = Math.min(length, Math.max(0, seconds));
  if (restoredTime !== null) {
    restoredTime = time;
    try { localStorage.setItem('undertone.resume:' + bookmarkOwner, JSON.stringify({ id: current.id,
      playlistId: current.playlistId, duration: length, time, updated: Date.now() })); } catch {}
  } else if (nativeAudio) nativeAudio.command("seek", String(time));
  else { listening.reset(); audio.currentTime = time; }
  updateProgress(time, length);
  return true;
}

function mediaMetadata() {
  if (current && "mediaSession" in navigator && "MediaMetadata" in window) {
    const artwork = current.source === 'navidrome' ? serverArtwork || current.artwork : current.artwork;
    navigator.mediaSession.metadata = new MediaMetadata({ title: current.title, artist: current.artist, album: current.album?.title || (current.source === "local" ? tr("Your music") : current.source === "monochrome" ? "Monochrome" : current.source === "navidrome" ? "Navidrome" : "Undertone"), artwork: artwork ? [{ src: artwork }] : [] });
  }
}

function androidQueue() {
  return queue.map(track => ({ ...track, nativePath: track.source === 'local' ? track.nativePath : undefined }));
}

function markPlaylistPlayed(id, time = Date.now()) {
  const p = library.playlists.find(p => p.id === id);
  if (!p || time <= (p.lastPlayedAt || 0)) return false;
  p.lastPlayedAt = time;
  if (page === 'library') render(); else renderSidebar();
  return true;
}

function recordRecent(track, playedAt) {
  bookmarkId = track.id;
  bookmarkOwner = library.cloud?.active;
  bookmarkWrite = 0;
  remember(track);
  markPlaylistPlayed(track.playlistId, playedAt);
  library.recent = [track.id, ...library.recent.filter((id) => id !== track.id)].slice(0, 20);
  saveLibrary().catch(() => {});
  if (page === "discover") {
    clearTimeout(recentTimer);
    recentTimer = setTimeout(() => { if (page === "discover") loadCatalog(); }, 1800);
  }
}

async function resolvePlaybackSource(track, force = false, offlineOnly = false, preload = false) {
  if (track.source === 'local') {
    if (native && track.nativePath) return { url: linuxPlayback ? track.nativePath : native.convertFileSrc(track.nativePath) };
    const file = !native && track.fileId && await idbRequest(db.transaction('files').objectStore('files').get(track.fileId));
    if (!file) throw new Error(tr("That imported file is missing. Import it again."));
    const objectURL = URL.createObjectURL(file);
    return { url: objectURL, objectURL };
  }
  if (['monochrome', 'youtube', 'navidrome'].includes(track.source)) {
    const result = await resolveCatalogAudio(track, deviceStorage ? native : null,
      async (operation, args) => {
        const preferred = await preferServer(track);
        if (preferred) return preferred;
        if (preload && track.source === 'monochrome' && !sessionReady()) return null;
        if (track.source === 'youtube' && force && desktop) args.buffered = true;
        return catalogSource(operation, args);
      }, force, offlineOnly);
    if (!result) return null;
    return { url: result.offline && !linuxPlayback ? native.convertFileSrc(result.url) : result.url, duration: result.duration };
  }
  return null;
}

async function playAt(index, list = queue, force = false, playlistId = null, offset = 0) {
  if (!list[index]) return;
  const ticket = ++playTicket;
  const existingQueue = list === queue;
  const key = list[index].queueKey;
  let bufferedSource;
  if (!nativeAudio && existingQueue && !force && nextPreload && nextPreload.key === key) {
    const request = nextPreload;
    if (platform === 'windows') audio.pause();
    const staged = await request.task;
    if (ticket !== playTicket) return;
    if (staged && request === nextPreload && queue.some(track => track.queueKey === key)) {
      if (linuxPlayback) {
        if (await audio.advance(key) || ticket !== playTicket) return;
      } else if (audio.takePreloaded(key)) {
        bufferedSource = request.source;
        nextPreload = null;
      }
    }
    if (list !== queue) {
      list = queue;
      index = list.findIndex(track => track.queueKey === key);
      if (index < 0) return;
    }
  }
  const selected = playableSelection(list, index);
  list = selected.tracks;
  index = selected.index;
  if (!list.length) { toast(tr("These songs do not have playable recordings yet.")); return; }
  if (index < 0) index = 0;
  bookmarkId = null;
  restoredTime = resumeSeek = null;
  queue = queueEntries(existingQueue ? list : list.map(({ queueKey, manuallyQueued, ...track }) => track), playlistId);
  queueIndex = index;
  current = queue[index];
  if (shuffle && !nativeAudio && (!existingQueue || !shuffleOrder.length)) {
    shuffleOrder = shuffleQueueKeys(queue, current.queueKey, shuffleOrder);
  }
  clearPreload();
  queueSession = crypto.randomUUID();
  loading = true;
  if (!bufferedSource) {
    if (!linuxPlayback) audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  updatePlayer();
  updateProgress(offset, current.duration);
  if (nativeAudio) {
    let serverResult;
    if (current.source === 'monochrome' && !library.downloads[current.id]?.nativePath) {
      try {
        const preferred = await preferServer(current);
        if (ticket !== playTicket) return;
        if (!preferred) await ensurePlaybackSession(force);
        serverResult = preferred?.url || '';
      }
      catch (error) {
        if (ticket === playTicket) { loading = false; updatePlayIcons(); toast(String(error.message || error)); }
        return;
      }
      if (ticket !== playTicket) return;
    }
    nativeAudio.loadQueue(JSON.stringify({ serverResult, resumeMs: Math.round(offset * 1000), statsOwner: library.cloud?.active, bands: eq.values, tracks: androidQueue(), index, session: queueSession, language: appLanguage(), shuffle, repeat, volume: audio.muted ? 0 : Number($("#volume").value) / 100 }));
    return;
  }
  try {
    const recording = current;
    const source = bufferedSource ?? await resolvePlaybackSource(recording, force);
    if (ticket !== playTicket) { if (source.objectURL) URL.revokeObjectURL(source.objectURL); return; }
    const duration = bufferedSource && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : source.duration;
    if (duration) {
      recording.duration = duration;
      document.querySelectorAll('[data-duration-for]').forEach(node => { if (node.dataset.durationFor === recording.id) node.textContent = formatTime(duration); });
    }
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = source.objectURL;
    if (offset > 0) resumeSeek = offset;
    if (!bufferedSource) audio.setSource(source.url, recording.queueKey);
    mediaMetadata();
    try {
      await audio.play();
    } catch (error) {
      if (ticket !== playTicket || !desktop || recording.source !== 'youtube' || force ||
          !isStreamingAudio(source.url) || ['AbortError', 'NotAllowedError'].includes(error?.name)) throw error;
      const retry = await resolvePlaybackSource(recording, true);
      if (ticket !== playTicket) return;
      audio.setSource(retry.url, recording.queueKey);
      await audio.play();
    }
    if (ticket !== playTicket) return;
    recordRecent(current);
    primeNextTrack();
  } catch (error) {
    if (ticket !== playTicket) return;
    if (audio instanceof BrowserPlayer) {
      playing = false;
      clearPreload();
      if (error?.name === 'AbortError') return;
    }
    console.error(error);
    toast(playbackErrorMessage(error), 6500);
  } finally {
    if (ticket === playTicket) { loading = false; updatePlayIcons(); }
  }
}

function playbackErrorMessage(error) {
  if (error?.name === 'NotAllowedError') return tr('Tap play to start listening.');
  if (current?.source === 'local') return tr('This file couldn’t play. Try an MP3, or import the file again.');
  if (audio instanceof BrowserPlayer && (error?.name === 'NotSupportedError' || (error && error === audio.error))) {
    return current?.source === 'monochrome'
      ? tr('Couldn’t play this recording from the main catalog. Press Play to retry.')
      : tr('Couldn’t play this recording. Press Play to retry.');
  }
  return tr(String(error?.message || error || 'This recording is unavailable right now.'));
}

async function togglePlayback() {
  if (!current) return;
  if (restoredTime !== null) return playAt(queueIndex, queue, false, current.playlistId, restoredTime);
  if (nativeAudio) {
    const state = JSON.parse(nativeAudio.state());
    if (state.index < 0 || state.session !== queueSession || state.error) await playAt(queueIndex, queue, !!state.error);
    else nativeAudio.command("toggle", "");
    return;
  }
  if (loading) { ++playTicket; loading = false; audio.pause(); updatePlayIcons(); return; }
  if (current.source === 'monochrome' && (audio.entry !== current.queueKey || !audio.src)) { await playAt(queueIndex); return; }
  if (audio instanceof BrowserPlayer && audio.error) { await playAt(queueIndex, queue, true); return; }
  if (audio.paused) {
    if (linuxPlayback && audio.entry !== current.queueKey) { await playAt(queueIndex); return; }
    if (audio.error && ["monochrome", "youtube", "navidrome"].includes(current.source)) { await playAt(queueIndex, queue, true); return; }
    if (!audio.src) { await playAt(queueIndex); return; }
    const ticket = playTicket;
    try {
      await audio.play();
      if (ticket === playTicket && markPlaylistPlayed(current.playlistId)) saveLibrary().catch(() => {});
    } catch (error) {
      if (ticket !== playTicket || error?.name === 'AbortError') return;
      if (audio instanceof BrowserPlayer) { playing = false; updatePlayIcons(); }
      toast(audio instanceof BrowserPlayer ? playbackErrorMessage(error) : tr('Couldn’t start this track. Choose it again to retry.'), 6500);
    }
  } else audio.pause();
}

async function step(direction, ended = false) {
  if (!current) return;
  if (nativeAudio && restoredTime === null) { nativeAudio.command(direction > 0 ? "next" : "previous", ""); return; }
  if (direction < 0 && audio.currentTime > 3) { audio.currentTime = 0; return; }
  const index = nextQueueIndex(queue, queueIndex, shuffle && shuffleOrder, { direction, repeat, ended });
  if (index >= 0) return playAt(index);
  else if (direction > 0 && autoplay && current.source === "monochrome") extendRadio();
  else if (ended) { playing = false; updatePlayIcons(); }
  else if (direction < 0) audio.currentTime = 0;
  else toast(tr("You’ve reached the end of your queue."));
}

function clearPreload() {
  const request = nextPreload;
  if (!request) return;
  nextPreload = null;
  audio.prepareNext(null).catch(() => {});
  if (request.source?.objectURL) URL.revokeObjectURL(request.source.objectURL);
}

function primeNextTrack() {
  if (nativeAudio || !current || audio.entry !== current.queueKey) return;
  const streaming = isStreamingAudio(audio.src);
  const offlineOnly = navigator.onLine === false;
  const index = nextQueueIndex(queue, queueIndex, shuffle && shuffleOrder, { repeat, ended: true });
  const upcoming = queue[index];
  const onDisk = upcoming?.source === 'local' || Boolean(library.downloads[upcoming?.id]?.nativePath);
  // Never open a verification dialog for a speculative load.
  // A speculative YouTube URL can outlive a just-completed download. Only stage files.
  const canStream = upcoming?.source === 'monochrome' ? sessionReady() : streaming && upcoming?.source !== 'youtube';
  const inWindow = onDisk ? !audio.paused : !offlineOnly && canStream && inPreloadWindow(audio);
  if (nextPreload?.key === upcoming?.queueKey && nextPreload?.fromKey === current.queueKey) return;
  clearPreload();
  if (!inWindow || !upcoming || index === queueIndex) return;
  const request = { key: upcoming.queueKey, trackId: upcoming.id, fromKey: current.queueKey };
  nextPreload = request;
  request.task = (async () => {
    try {
      const source = await resolvePlaybackSource(upcoming, false, offlineOnly || onDisk, true);
      if (!source || request !== nextPreload || navigator.onLine === false && isStreamingAudio(source.url)) {
        if (source?.objectURL) URL.revokeObjectURL(source.objectURL);
        return false;
      }
      request.source = source;
      await audio.prepareNext({ key: request.key, url: source.url });
      return request === nextPreload;
    } catch { return false; }
  })();
}

function showQueue(open) {
  $('#queue-panel').classList.toggle('hidden', !open);
  $('#queue-toggle').classList.toggle('on', open);
  $('#queue-toggle').setAttribute('aria-expanded', open);
  earlier = editingQueue = false;
  renderQueue(true);
  if (open) $('#queue-panel [data-action="queue"]').focus({ preventScroll: true });
  else $('#queue-toggle').focus({ preventScroll: true });
}

function queueOrder() {
  return playbackIndices(queue, shuffle && shuffleOrder);
}

function renderQueue(reset = false) {
  updateStage();
  const content = $('#queue-content');
  if ($('#queue-panel').classList.contains('hidden')) {
    content.replaceChildren();
    return;
  }
  if (lastQueueKey !== current?.queueKey) {
    lastQueueKey = current?.queueKey;
    earlier = editingQueue = false;
    reset = true;
  }
  if (reset) queueLimit = 80;
  const scroll = reset ? 0 : $('.q-list')?.scrollTop || 0;
  const order = queueOrder();
  const sections = queueSections(order, queueIndex);
  if (!sections.earlier.length) earlier = false;
  if ((earlier ? sections.earlier : sections.next).length < 2) editingQueue = false;
  content.innerHTML = queueMarkup({ queue, index: queueIndex, order, earlier, editing: editingQueue,
    limit: queueLimit, shuffle, repeat, mobile: mobileApp, playing, art, icon });
  $('.q-list').scrollTop = scroll;
}

function syncQueue() {
  if (shuffle && !nativeAudio) shuffleOrder = shuffleQueueKeys(queue, current?.queueKey, shuffleOrder);
  if (nativeAudio && current) nativeAudio.replaceQueue(JSON.stringify({ tracks: androidQueue(), index: queueIndex, session: queueSession, shuffle, repeat }));
  else primeNextTrack();
  updatePlayer();
}

function enqueueTracks(list) {
  const added = queueEntries(list.map(track => ({ ...track, queueKey: undefined })));
  if (!added.length) { toast(tr("No playable recording was found.")); return; }
  added.forEach(remember);
  const inserted = insertUpNext(queue, queueIndex, added, Boolean(queueSession && current));
  queue = inserted.queue;
  queueIndex = inserted.index;
  current = queue[queueIndex];
  const wasShuffled = shuffle;
  if (shuffle) { shuffle = false; updateModes(); }
  syncQueue();
  toast(wasShuffled ? tr("Added to queue. Shuffle turned off.") : tr("Added to queue."));
}

function reorderQueue(from, to, playNext = false) {
  const order = queueOrder();
  const start = order.indexOf(from), active = order.indexOf(queueIndex);
  const end = playNext ? active + (start > active ? 1 : 0) : order.indexOf(to);
  if (start < 0 || end < 0 || start === end || start === active || end >= queue.length) return;
  const direction = document.activeElement?.dataset.action === 'queue-move' ? document.activeElement.dataset.direction : null;
  // Freeze the visible shuffle order before editing it. The active occurrence stays loaded.
  const result = moveQueueEntry(order.map(i => queue[i]), active, start, end);
  queue = result.queue;
  queueIndex = result.index;
  const wasShuffled = shuffle;
  if (shuffle) { shuffle = false; updateModes(); }
  if (playNext) {
    earlier = editingQueue = false;
    toast(tr(wasShuffled ? 'Added to play next. Shuffle turned off.' : 'Added to play next.'));
  } else if (wasShuffled) toast(tr('Queue reordered. Shuffle turned off.'));
  syncQueue();
  if (playNext) $('.q-list').scrollTop = 0;
  if (direction) {
    const buttons = [...document.querySelectorAll(`[data-action="queue-move"][data-index="${end}"]:not(:disabled)`)];
    (buttons.find(b => b.dataset.direction === direction) || buttons[0])?.focus();
  }
}

async function pinPlaylist(id) {
  const p = library.playlists.find(p => p.id === id);
  if (!p) return;
  p.pinnedAt = p.pinnedAt ? 0 : Date.now();
  await saveLibrary(); render();
}

async function likeTrack(id, track = getTrack(id)) {
  if (!storageReady) { toast(tr("Restart the app to reopen your library before making changes.")); return; }
  if (!track) return;
  const liked = isLiked(id);
  remember(track);
  library.liked = liked ? library.liked.filter((item) => item !== id) : [id, ...library.liked];
  render();
  updatePlayer();
  try { await saveLibrary(); toast(liked ? tr("Removed from liked songs") : tr("A good one. Added to liked songs.")); } catch {}
}

function closeDialog() { if (account.locked) return; dialog.removeAttribute('style'); dialog.dataset.kind = ""; dialog.close(); }
function openDialog(content, kind = "") {
  if (account.locked && kind !== "login") return;
  dialog.removeAttribute('style');
  dialog.classList.remove('reading');
  dialog.dataset.kind = kind;
  dialog.innerHTML = content;
  if (!dialog.open) dialog.showModal();
  if (kind === 'audio') eq.mount($('#eq'));
  if (kind === 'lyrics') bindPlayerSwipes(dialog.querySelector('.lyrics-recording'));
  dialog.scrollTop = 0;
}
function dialogTop(title) { return `<div class="dialog-top"><h2 id="dialog-title">${h(title)}</h2><button class="icon-btn" data-action="close-dialog" aria-label="${h(tr("Close dialog"))}">${icon("close")}</button></div>`; }

function importSourceDialog(targetPlaylistId) {
  const target = targetPlaylistId ? ` data-id="${h(targetPlaylistId)}"` : '';
  openDialog(`${dialogTop(tr("Where would you like to import music from?"))}
    <div class="dialog-menu import-sources">
      <button class="menu-item" data-action="import-from-file"${target} aria-labelledby="import-file-label" aria-describedby="import-file-hint"${importing ? ' disabled' : ''}>
        ${icon('folder')}<span><strong id="import-file-label">${h(tr("From a file"))}</strong><small id="import-file-hint">${h(tr("Audio files on this device"))}</small></span>
      </button>
      <button class="menu-item" data-action="import-from-yandex"${target}>
        ${icon('music')}<span><strong>${h(tr('From Yandex Music'))}</strong><small>${h(tr('Public link, JSON, CSV or text list'))}</small></span>
      </button>
      <button class="menu-item" data-action="import-from-spotify"${target} aria-labelledby="import-spotify-label" aria-describedby="import-spotify-hint">
        ${icon('music')}<span><strong id="import-spotify-label">${h(tr("From Spotify"))}</strong><small id="import-spotify-hint">${h(tr("Playlist link or Spotify export"))}</small></span>
      </button>
    </div>`, 'import-source');
}

let settingsTab = 'appearance';

function settingsHeader(tab) {
  settingsTab = tab;
  const tabs = [['appearance', 'Appearance'], ['language', 'Language'], ['playback', 'Playback'],
    ['account', 'Account'], ...(deviceStorage ? [['devices', 'Devices']] : []), ...(updates ? [['updates', 'Updates']] : []), ['about', 'About']];
  return `${dialogTop(tr("Settings"))}<nav class="settings-tabs" aria-label="${h(tr("Settings"))}">${tabs.map(([id, title]) =>
    `<button type="button" data-action="settings" data-tab="${id}" aria-current="${tab === id ? 'page' : 'false'}">${h(tr(title))}</button>`).join('')}</nav>`;
}

function openSettings(tab = settingsTab) {
  if (tab === 'account') return account.open();
  if (tab === 'devices' && deviceStorage) return link.open();
  if (tab === 'updates' && updates) return updates.settings();
  if (tab === 'playback') return showAudioOutput();
  if (tab === 'language') return languageDialog();
  if (tab === 'about') return about();
  return appearanceDialog();
}

function appearanceDialog() {
  const icons = Object.entries(iconNames).map(([id, name]) => `
    <label class="icon-choice">
      <input type="radio" name="app-icon" value="${id}" ${id === document.documentElement.dataset.appIcon ? 'checked' : ''}>
      <span class="icon-card">
        <img src="${appIconPath(id)}" alt="" width="40" height="40">
        <span>${h(tr(name))}</span>${icon('check')}
      </span>
    </label>`).join('');
  openDialog(`${settingsHeader('appearance')}
    <div id="palette"></div>
    <label class="scale-row">${h(tr('Text size'))}<input type="range" min="80" max="140" step="5" value="${setScale()}" id="text-scale"><output>${setScale()}%</output></label>
    ${platform === 'ios' ? '' : `<h3 class="appearance-heading icon-heading" id="app-icon-heading">${h(tr('App icon'))}</h3>
    <div class="app-icon-choices" id="app-icon-choices" role="radiogroup" aria-labelledby="app-icon-heading">${icons}</div>
    <p class="app-icon-error" role="alert"></p>`}`, 'appearance');
  colors.mount($('#palette'));
  $('#text-scale').oninput = ({ target }) => {
    target.nextElementSibling.value = setScale(+target.value) + '%';
    localStorage.setItem('undertone.scale', target.value);
    preferencesChanged();
  };
}

function languageDialog() {
  const currentLanguage = appLanguage();
  openDialog(`${settingsHeader('language')}<h3 class="appearance-heading">${h(tr('App language'))}</h3><div class="dialog-menu">${[['en', 'English'], ['ru', 'Русский']].map(([lang, name]) => `<button class="menu-item" data-action="set-language" data-lang="${lang}" lang="${lang}" aria-pressed="${lang === currentLanguage}">${name}${lang === currentLanguage ? icon('check') : ''}</button>`).join('')}</div>`, 'language');
}

function changeLanguage(lang) {
  setLanguage(lang);
  preferencesChanged();
  translateStatic(document);
  nativeAudio?.command('language', appLanguage());
  updateVolume();
  updateModes();
  updatePlayer();
  render();
  languageDialog();
}

function playlistDialog(edit = false) {
  const p = edit ? playlist() : null;
  if (edit && !p) return;
  openDialog(dialogTop(tr(edit ? 'Edit playlist' : 'Create playlist')) + playlistForm(p), 'playlist');
  const form = $('#playlist-form');
  bindPlaylistForm(form, cover => playlistCover({ trackIds: p?.trackIds || [], cover }));
  if (!mobileApp) form.querySelector('#playlist-name').focus();
}

function trackMenu(id, playlistIndex) {
  const track = getTrack(id);
  if (!track) return;
  pendingTrack = id;
  openDialog(`${dialogTop(track.title)}<p class="dialog-description">${h(track.artist)}</p><div class="dialog-menu">${library.tracks[id] && ['monochrome', 'youtube', 'navidrome', 'unmatched'].includes(track.source) ? `<button class="menu-item" data-action="change-recording" data-id="${h(track.id)}">${icon("search")}${h(tr("Change recording"))}</button>` : ""}${canDownload(track) ? `<button class="menu-item" data-action="${library.downloads[track.id]?.nativePath ? "remove-download" : "download-track"}" data-id="${h(track.id)}">${icon("download")}${library.downloads[track.id]?.nativePath ? tr("Remove download") : tr("Download for offline listening")}</button>` : ""}<button class="menu-item" data-action="add-queue">${icon("queue")}${h(tr("Add to queue"))}</button><button class="menu-item" data-action="menu-like">${icon("heart")}${isLiked(id) ? tr("Remove from liked songs") : tr("Add to liked songs")}</button>${track.source === "monochrome" ? `<button class="menu-item" data-action="track-radio">${icon("disc")}${h(tr("Start artist mix"))}</button>${track.artists?.some(a => a.id) ? `<button class="menu-item" data-action="menu-artist">${icon("music")}${h(tr("Go to artist"))}</button>` : ""}${track.album?.id ? `<button class="menu-item" data-action="menu-album">${icon("disc")}${h(tr("Go to album"))}</button>` : ""}` : ""}<div class="menu-subtitle">${h(tr("ADD TO A PLAYLIST"))}</div>${library.playlists.map((p) => `<button class="menu-item" data-action="add-playlist-track" data-id="${h(p.id)}">${icon("music")}${h(p.name)}${p.trackIds.includes(id) ? icon("check") : ""}</button>`).join("")}<button class="menu-item" data-action="create-for-track">${icon("plus")}${h(tr("Create new playlist"))}</button>${playlist()?.trackIds[playlistIndex] === id ? `<div class="menu-subtitle">${h(tr("THIS PLAYLIST"))}</div><button class="menu-item" data-action="remove-playlist-track" data-index="${playlistIndex}">${icon("trash")}${h(tr("Remove from playlist"))}</button>` : ""}${track.source === "local" ? `<div class="menu-subtitle">${h(tr("LOCAL FILE"))}</div><button class="menu-item danger" data-action="remove-local">${icon("trash")}${h(tr("Remove imported copy"))}</button>` : ""}</div>`);
}

async function addTrackToPlaylist(playlistId, trackId) {
  const p = library.playlists.find((item) => item.id === playlistId);
  const track = getTrack(trackId);
  if (!p || !track) return;
  if (p.trackIds.includes(trackId)) { closeDialog(); toast(tr("That song is already in this playlist.")); return; }
  remember(track);
  p.trackIds.push(trackId);
  await saveLibrary();
  closeDialog();
  toast(tr('Added to {playlist}', { playlist: p.name }));
  render();
}

function about() {
  const version = updates?.version || "0.2.4 Beta";
  openDialog(`${settingsHeader('about')}<div class="about-brand"><img data-app-icon src="${appIconPath()}" width="44" height="44" alt=""><h2>undertone.</h2></div><div class="about-list"><div><strong>${h(tr("Music, with less noise."))}</strong>${h(tr("No app account, ads, or subscription."))}</div><div><strong>${h(tr("Search Monochrome."))}</strong>${h(tr("Songs, artists, albums, and release tracks come from its public Tracks catalog."))}</div><div><strong>${h(tr("Artist mixes."))}</strong>${h(tr("Listening time, genres, likes and playlists shape your mixes. Discover also explores collaborators and related artists."))}</div><div><strong>${h(tr("Sound that follows your computer."))}</strong>${h(tr("Undertone has its own volume channel and uses your system’s default output."))}</div><div><strong>${h(tr("Listen offline."))}</strong>${h(tr("Download songs, albums, or playlists. Saved audio is used before an internet stream."))}</div><div><strong>${h(tr("Bring your Spotify library."))}</strong>${h(tr("Import playlists and Liked Songs from account-data JSON/ZIP files or playlist CSVs. Unmatched songs stay visible for review."))}</div><div><strong>${h(tr("Your collection stays yours."))}</strong>${h(tr("Imported files, downloads, and your library stay on this device. Connect your phone and PC to copy them over Wi-Fi."))}</div><div><strong>${h(tr("A few shortcuts."))}</strong>${h(tr("Space to play or pause. / to search. M to mute."))}</div></div><p class="about-version">Undertone ${h(version)} · ${platform === "ios" ? "iOS" : nativeAudio ? "Android" : platform === "windows" ? "Windows" : "Linux"}</p>`, 'settings-about');
}

async function metadata(file) {
  return new Promise((resolve) => {
    const probe = new Audio();
    const url = URL.createObjectURL(file);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const duration = Number.isFinite(probe.duration) ? probe.duration : 0;
      probe.removeAttribute("src");
      probe.load();
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const timer = setTimeout(finish, 5000);
    probe.onloadedmetadata = probe.onerror = finish;
    probe.preload = "metadata";
    probe.src = url;
  });
}

async function readLocalAudio(file) {
  if (file.size === 0 || file.size > 256 * 1024 * 1024) throw new Error(tr("File must be between 1 byte and 256 MB"));
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  const id = `local:${hash}`;
  const previous = library.tracks[id];
  if (previous?.fileId && await isDuplicateImport(library.imports.includes(id), previous, file.size, mobileApp ? native : null)) {
    return { id };
  }
  const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() || "audio";
  const fileId = previous?.fileId || `${hash}.${extension}`;
  const duration = previous?.duration || await metadata(file);
  const nativePath = native ? await native.invoke("save_audio", new Uint8Array(bytes), { headers: { "x-audio-id": fileId } }) : undefined;
  if (!native) await idbWrite("files", fileId, file);
  return { id, track: { ...fileMetadata(file.name), genre: "Your files", artwork: "", ...previous, id, fileId, source: "local", duration, nativePath } };
}

// Retry the library write even when a previously copied file is selected again.
let audioImportNeedsSave = false;

async function importFiles(files, targetPlaylistId = null) {
  if (importing) return;
  if (!files.length) return;
  if (!storageReady) { toast(tr("Your library could not be opened. Restart before importing files.")); return; }
  const valid = [...files].filter((file) => /\.(mp3|flac|wav|ogg|m4a|aac|opus|aiff|aif|weba|webm)$/i.test(file.name) || file.type.startsWith("audio/"));
  if (!valid.length) { toast(tr("Choose audio files such as MP3, FLAC, WAV, or M4A.")); return; }
  const target = () => library.playlists.find(item => item.id === targetPlaylistId);
  if (targetPlaylistId && !target()) { toast(tr("This playlist is gone.")); return; }
  importing = true;
  let added = 0, duplicates = 0, failed = 0;
  $("#file-input").disabled = true;
  document.querySelectorAll('[data-action="import"]').forEach((button) => button.setAttribute("aria-busy", "true"));
  for (const [index, file] of valid.entries()) {
    if (targetPlaylistId && !target()) break;
    toast(tr('Importing audio… {done} / {total}', { done: index + 1, total: valid.length }), 0);
    try {
      const { id, track } = await readLocalAudio(file);
      if (track) {
        remember(track);
        if (!library.imports.includes(id)) library.imports.unshift(id);
        audioImportNeedsSave = true;
      }
      const playlist = targetPlaylistId && target();
      const appended = playlist && !playlist.trackIds.includes(id);
      if (appended) {
        playlist.trackIds.push(id);
        audioImportNeedsSave = true;
      }
      if (audioImportNeedsSave) {
        await saveLibrary();
        audioImportNeedsSave = false;
      }
      if (targetPlaylistId && !playlist) break;
      if (targetPlaylistId ? appended : track) added++;
      else duplicates++;
    } catch (error) { console.error(error); failed++; }
  }
  importing = false;
  $("#file-input").disabled = false;
  const fileChoice = dialog.querySelector('[data-action="import-from-file"]');
  if (fileChoice) fileChoice.disabled = false;
  $("#file-input").value = "";
  if (targetPlaylistId) render();
  else navigate("local");
  const playlist = targetPlaylistId && target();
  const imported = playlist ? tr('Added to “{playlist}”: {count}', { playlist: playlist.name, count: countLabel(added) })
    : targetPlaylistId ? tr('This playlist is gone.') : tr('Imported {count}.', { count: countLabel(added) });
  const summary = [imported, duplicates ? tr(playlist ? 'Already in this playlist: {count}' : 'Already in your library: {count}', { count: duplicates }) : "", failed ? tr('Could not import: {count}', { count: failed }) : ""].filter(Boolean).join(" · ");
  toast(summary, failed ? 8500 : 5000);
  document.querySelectorAll('[data-action="import"]').forEach((button) => button.removeAttribute("aria-busy"));
}

async function removeLocal(id) {
  const track = getTrack(id);
  if (!track || track.source !== "local") return;
  if (current?.id === id) {
    ++playTicket;
    listening?.reset();
    clearPreload();
    audio.pause();
    audio.removeAttribute("src");
    if (nativeAudio) nativeAudio.command("stop", "");
    current = null;
    playing = loading = false;
    if (objectURL) { URL.revokeObjectURL(objectURL); objectURL = null; }
  }
  const activeKey = current?.queueKey;
  queue = queue.filter((item) => item.id !== id);
  queueIndex = activeKey ? queue.findIndex((item) => item.queueKey === activeKey) : -1;
  library.imports = library.imports.filter((item) => item !== id);
  library.liked = library.liked.filter((item) => item !== id);
  library.recent = library.recent.filter((item) => item !== id);
  library.playlists.forEach((p) => p.trackIds = p.trackIds.filter((item) => item !== id));
  delete library.tracks[id];
  tracks.delete(id);
  await saveLibrary();
  syncQueue();
  if (track.fileId) {
    if (native) await native.invoke("delete_audio", { id: track.fileId });
    else await idbWrite("files", track.fileId, undefined);
  }
  closeDialog();
  render();
  updatePlayer();
  toast(tr("Imported copy removed. Your original file is untouched."));
}

function playbackContext(button) {
  const albumId = button.dataset.albumId;
  if (albumId && albums.get(albumId)?.tracks) return albums.get(albumId).tracks;
  const context = button.closest("[data-context]")?.dataset.context;
  if (context === "quick-search") return remoteTracks;
  if (context === "local-search") return getTracks(library.imports).filter(t => matches(t, query));
  if (context?.startsWith("home:")) return homeData.sections[Number(context.slice(5))]?.tracks || [];
  return collectionTracks();
}

async function playRelease(id) {
  const ticket = ++playTicket;
  loading = true;
  updatePlayIcons();
  try {
    const album = await ensureAlbum(id);
    if (ticket !== playTicket) return;
    if (album.tracks.length) await playAt(0, album.tracks);
    else toast(tr("No playable recordings are available for this release."));
  } finally { if (ticket === playTicket) { loading = false; updatePlayIcons(); } }
}

async function startRadio(seed) {
  if (!seed || seed.source !== "monochrome") { toast(tr("Choose a Monochrome recording to start an artist mix.")); return; }
  const ticket = ++playTicket;
  loading = true;
  updatePlayIcons();
  toast(tr('Building a mix around {artist}…', { artist: seed.artist }));
  try {
    const result = await musicRequest("recommendations", { seed: seed.remoteId, track: seed });
    if (ticket !== playTicket) return;
    registerCatalog(result);
    autoplay = true;
    await playAt(0, [seed, ...result.tracks.filter(t => t.id !== seed.id)]);
    toast(tr("Artist mix is ready. More recordings are in your queue."));
  } finally { if (ticket === playTicket) { loading = false; updatePlayIcons(); } }
}

async function extendRadio() {
  if (radioLoading || !current) return;
  const ticket = playTicket;
  radioLoading = loading = true;
  updatePlayIcons();
  try {
    const result = await musicRequest("recommendations", { seed: current.remoteId, track: current });
    if (ticket !== playTicket) return;
    const seen = new Set(queue.map(t => t.id));
    const additional = result.tracks.filter(t => !seen.has(t.id));
    if (!additional.length) { toast(tr("You’ve reached the end of this artist mix.")); return; }
    registerCatalog(result);
    const index = queue.length;
    await playAt(index, [...queue, ...additional]);
  } catch (error) { toast(String(error.message || error)); }
  finally { radioLoading = false; if (ticket === playTicket) { loading = false; updatePlayIcons(); } }
}

async function followArtist(id) {
  if (!storageReady) { toast(tr("Your library needs to be reopened before saving changes.")); return; }
  const a = artists.get(id);
  if (!a) return;
  if (followed(id)) library.followedArtists = library.followedArtists.filter(item => item.id !== id);
  else library.followedArtists.unshift({ id: a.id, name: a.name, artwork: a.artwork, seedTrack: a.tracks?.[0] || null });
  await saveLibrary();
  render();
  toast(followed(id) ? tr('Following {artist}.', { artist: a.name }) : tr('Unfollowed {artist}.', { artist: a.name }));
}

function searchName(name, category = "all") {
  if (page !== "search" || (platform === 'android' && (query !== name || searchCategory !== category))) navigationHistory.push(navigationSnapshot());
  page = "search";
  query = name;
  searchCategory = category;
  $("#search").value = name;
  window.scrollTo({ top: 0 });
  loadCatalog();
}

const downloadJob = deviceStorage ? spotifyJobClient({
  request: (operation, args) => spotifyJobRequest(operation.replace('spotify_job_', 'download_job_'), args),
  apply: items => {
    for (const item of items) {
      if (item.file) {
        library.downloads[item.id] = { ...item.file, downloadedAt: Date.now() };
        if (nextPreload?.trackId === item.id) clearPreload();
      } else {
        if (library.downloads[item.id]?.pending === 'job') delete library.downloads[item.id];
        const track = getTrack(item.id);
        if (track) downloadErrors.set(item.id, { track, error: item.reason });
      }
    }
    primeNextTrack();
    render();
  },
  save: saveLibrary,
  update: () => { if (dialog.open && dialog.dataset.kind === 'downloads') showDownloadStatus(); },
  onError: error => toast(tr(String(error.message || error)), 6500),
  visible: () => storageReady && !document.hidden
}) : null;

function showDownloadStatus() {
  const job = downloadJob.state;
  const running = job.state === 'running' && job.serviceActive !== false;
  const paused = !running && job.checked < job.total;
  const status = running ? tr("Downloading in the background") : paused ? tr("Downloads paused") : tr("Downloads");
  const errors = [...downloadErrors.values()].slice(0, 15);
  openDialog(`${dialogTop(status)}<p class="dialog-description">${h(tr('{done} / {total} downloads processed. Completed files are available offline.', { done: job.checked || 0, total: job.total || 0 }))}</p>${job.total ? `<progress class="import-progress" value="${job.checked}" max="${job.total}"></progress>` : ''}
    <div class="dialog-buttons"><button class="secondary-btn" data-action="open-downloads">${h(tr("Show saved songs"))}</button>
      ${running ? `<button class="secondary-btn" data-action="pause-downloads">${h(tr("Pause downloads"))}</button>` : ''}
      ${paused ? `<button class="secondary-btn" data-action="resume-downloads">${h(tr("Resume downloads"))}</button>` : ''}
      ${errors.length && !running ? `<button class="secondary-btn" data-action="retry-downloads">${h(tr("Retry failed songs"))}</button>` : ''}
    </div>${errors.length ? `<div class="import-errors"><h3>${h(tr("Couldn’t download"))}</h3>${errors.map(item => `<p><strong>${h(item.track.title)}</strong><br>${h(tr(item.error || "Try again"))}</p>`).join('')}</div>` : ''}`, 'downloads');
}

async function queueDownloads(list, force = false) {
  if (!downloadJob || !storageReady) { toast(tr("Downloads are available in the installed app.")); return; }
  const additions = new Map();
  for (const track of list) {
    if (!canDownload(track) || library.downloads[track.id]?.nativePath || library.downloads[track.id]?.pending === 'job') continue;
    additions.set(track.id, track);
    remember(track);
    library.downloads[track.id] = { pending: 'job' };
    downloadErrors.delete(track.id);
  }
  if (!additions.size) {
    if (downloadJob.state.jobId) showDownloadStatus();
    else toast(tr("These songs are already saved on this device or queued."));
    return;
  }
  try {
    if ([...additions.values()].some(t => t.source === 'monochrome')) {
      await ensurePlaybackSession(force);
    }
    await saveLibrary();
    await downloadJob.command('start', { language: appLanguage(),
      tracks: [...additions.values()].map(track => ({ id: track.remoteId, source: track.source })) });
  } catch (error) {
    for (const id of additions.keys()) if (library.downloads[id]?.pending === 'job') delete library.downloads[id];
    await saveLibrary().catch(() => {});
    throw error;
  }
  showDownloadStatus();
  render();
}

let server = '';
let manualServer = '';
let accountServerAvailable = false;
const serverOptOut = 'undertone.disableAccountNavidrome';

function setAccountServer(token) {
  accountServerAvailable = !!token;
  const useAccount = !!token && !manualServer && localStorage.getItem(serverOptOut) !== 'true';
  window.UndertoneDevice?.setAccountPlayback?.(useAccount ? token : '');
  const next = manualServer || (useAccount ? 'account' : '');
  server = next;
  serverImages.reset();
  updateServerCover();
  catalogCache.clear();
  if (!server && searchCategory === 'navidrome') searchCategory = 'all';
  if (page === 'search' && !account.locked) loadCatalog();
  if (dialog.open && dialog.dataset.kind === 'audio') showAudioOutput();
}

async function preferServer(track) {
  if (!server || track.source !== 'monochrome') return null;
  return serverPreference(() => musicRequest('navidrome', { prefer: true, track }));
}

function navidromeSettings() {
  const automatic = accountServerAvailable && !manualServer;
  openDialog(`${dialogTop('Navidrome')}
    ${automatic ? `<label class="glass-row">${h(tr('Connect through my account'))}
      <input id="account-navidrome" class="switch" type="checkbox" ${server ? 'checked' : ''}></label>
      <p class="dialog-description">${h(tr('Keep your PC awake and signed in. Turn this off to use a different server.'))}</p>` : ''}
    ${automatic && server ? '' : `<p class="dialog-description">${tr('Use a key from Navidrome → Players & API keys. Saved on this device only. Downloads play first, then matching server tracks, then Monochrome.')}</p>
    <form id="navidrome-config">
      <label class="dialog-field">${tr('Server URL')}<input class="dialog-input" type="url" name="server" maxlength="500" value="${h(manualServer)}" placeholder="https://music.example.com" required></label>
      <label class="dialog-field">${tr('Navidrome API key')}<input class="dialog-input" type="password" name="key" autocomplete="off" placeholder="${manualServer ? tr('Saved') : 'nds_…'}" required></label>
      <p class="dialog-description" role="status"></p>
      <div class="dialog-buttons">${manualServer ? `<button class="secondary-btn" formnovalidate value="disconnect">${tr('Disconnect')}</button>` : ''}
      <button class="primary-btn" value="connect">${tr('Connect')}</button></div>
    </form>`}`, 'providers');
  if (automatic) $('#account-navidrome').onchange = event => {
    localStorage.setItem(serverOptOut, String(!event.target.checked));
    account.refreshPlayback();
    navidromeSettings();
  };
  if (automatic && server) return;
  const form = $('#navidrome-config');
  form.onsubmit = async event => {
    event.preventDefault();
    const disconnect = event.submitter?.value === 'disconnect';
    const status = form.querySelector('[role=status]');
    status.textContent = tr('Checking connection…');
    form.querySelectorAll('button').forEach(button => button.disabled = true);
    try {
      const result = await musicRequest('navidrome', disconnect ? { disconnect } : {
        connect: true, server: form.elements.server.value.trim(), key: form.elements.key.value.trim()
      });
      manualServer = result.server;
      if (platform === 'android') account.refreshPlayback();
      else setAccountServer('');
      if (form.isConnected) showAudioOutput();
      toast(tr(server ? 'Connected to Navidrome.' : 'Disconnected from Navidrome.'));
    } catch (error) {
      status.textContent = tr(error.message);
      form.querySelectorAll('button').forEach(button => button.disabled = false);
    }
  };
}


function updateLyricsChoice() {
  const settings = lyricsSettingsValue();
  const order = lyricsOrder(settings);
  $('#lyrics-automatic').checked = settings.automatic;
  $('#lyrics-source-hint').textContent = settings.automatic
    ? tr('Sources are tried from top to bottom. Turn off Automatic to change the order.')
    : tr('Use the arrows to change the order. Changes are saved automatically.');
  $('#lyrics-source-order').innerHTML = order.map((id, i) => {
    const source = lyricProviders.find(p => p.id === id);
    const arrow = (direction, disabled) => `<button type="button" class="icon-btn" data-source="${id}" data-move="${direction}"
      aria-label="${h(tr(direction === 'up' ? 'Move {title} up' : 'Move {title} down', { title: source.name }))}"
      ${disabled ? 'disabled' : ''}>${icon(direction)}</button>`;
    return `<li><span class="source-rank" aria-hidden="true">${i + 1}</span>
      <span><strong>${h(source.name)}</strong><small>${h(tr(source.description))}</small></span>
      ${settings.automatic ? '' : `<div>${arrow('up', !i)}${arrow('down', i === order.length - 1)}</div>`}</li>`;
  }).join('');
}

function saveLyricsChoice(settings) {
  localStorage.setItem('undertone.lyricsSources', JSON.stringify(settings));
  updateLyricsChoice();
  lyricsSession.providerChanged(current);
  preferencesChanged();
}

async function lyricsSettings() {
  const keys = await musicRequest('lyrics', { keyStatus: true });
  openDialog(`${dialogTop(tr('Lyrics settings'))}
    <fieldset class="lyrics-sources">
      <legend>${tr('Lyrics sources')}</legend>
      <label>${tr('Automatic')}<input id="lyrics-automatic" type="checkbox" role="switch" class="switch" aria-describedby="lyrics-source-hint"></label>
      <p id="lyrics-source-hint"></p>
      <ol id="lyrics-source-order" aria-live="polite"></ol>
    </fieldset>
    <div class="lyric-timing">
      <label for="lyric-lead">${tr('Lyrics timing')} <output for="lyric-lead"></output></label>
      <input type="range" id="lyric-lead" min="-2" max="2" step="0.05" value="${lyricLead()}">
      <div><span>${tr('Later')}</span><button type="button">${tr('Original timing')}</button><span>${tr('Earlier')}</span></div>
    </div>
    <p class="dialog-description">${tr('Genius song matching is included with your account. You can also use a personal token.')}</p>
    <form id="provider-keys"><label class="dialog-field">${tr('Genius access token')}
      <input class="dialog-input" name="genius" type="password" maxlength="512" autocomplete="off" placeholder="${tr(keys.genius ? 'Saved' : 'Use account access')}"></label>
      <div class="dialog-buttons"><button class="secondary-btn" type="submit" value="clear">${tr('Clear token')}</button>
      <button class="primary-btn" type="submit">${tr('Save')}</button></div></form>`, 'providers');
  updateLyricsChoice();
  $('#lyrics-automatic').onchange = event => {
    saveLyricsChoice({ ...lyricsSettingsValue(), automatic: event.target.checked });
  };
  $('#lyrics-source-order').onclick = event => {
    const button = event.target.closest('button[data-source]');
    if (!button || button.disabled) return;
    const settings = lyricsSettingsValue();
    const { source, move } = button.dataset;
    const { order } = settings;
    const i = order.indexOf(source);
    const j = i + (move === 'up' ? -1 : 1);
    if (settings.automatic || i < 0 || !order[j]) return;
    [order[i], order[j]] = [order[j], order[i]];
    saveLyricsChoice(settings);
    const selector = `#lyrics-source-order button[data-source="${source}"]:enabled`;
    ($(selector + `[data-move="${move}"]`) || $(selector)).focus({ preventScroll: true });
  };
  const lead = $('#lyric-lead');
  function showLead() {
    const value = Number(lead.value);
    const label = (value > 0 ? '+' : '') + Math.round(value * 1000) + ' ms';
    $('.lyric-timing output').value = label;
    lead.setAttribute('aria-valuetext', label);
    lead.style.setProperty('--fill', (value + 2) * 25 + '%');
  }
  lead.oninput = () => { showLead(); localStorage.setItem('undertone.lyricsLead', lead.value); preferencesChanged(); };
  $('.lyric-timing button').onclick = () => { lead.value = 0; lead.oninput(); };
  showLead();
  $('#provider-keys').onsubmit = async event => {
    event.preventDefault();
    const args = { saveKeys: true };
    const token = event.target.elements.genius.value.trim();
    if (event.submitter?.value === 'clear') args.genius = '';
    else if (token) args.genius = token;
    try { await musicRequest('lyrics', args); }
    catch { toast(tr('Could not save credentials.')); return; }
    showAudioOutput();
  };
}

function showAudioOutput() {
  const autoplaySetting = `<button class="autoplay-switch" data-action="autoplay" aria-pressed="${autoplay}"><span>${h(tr("Autoplay artist mix"))}</span><span>${h(tr(autoplay ? "On" : "Off"))}</span></button>`;
  const header = `${settingsHeader('playback')}<div id="eq"></div>${autoplaySetting}<button class="menu-item" data-action="navidrome-config">${icon('music')}Navidrome${server ? ' · ' + tr(manualServer ? 'Connected' : 'Via account') : ''}${icon('arrow')}</button><button class="menu-item" data-action="lyrics-config">${icon('lyrics')}${tr('Lyrics settings')}${icon('arrow')}</button><h3 class="appearance-heading">${h(tr("Sound output"))}</h3>`;
  if (!linuxPlayback) { openDialog(`${header}<p class="dialog-description">${h(tr("Undertone uses the sound output selected on this device."))}</p>`, 'audio'); return; }
  const output = audio.outputVolume == null ? tr("Play a song to check the output.") : audio.outputMuted || audio.outputVolume === 0 ? tr("Undertone is muted in the system mixer.") : tr('System mixer: {volume}% · Not muted', { volume: Math.round(audio.outputVolume) });
  openDialog(`${header}<div class="sound-summary"><p><strong>${h(tr("System default output"))}</strong><br>${h(tr("Undertone follows your computer’s selected output."))}</p><p>${h(output)}</p><p>${h(tr("Player volume:"))} ${Math.round(audio.volume * 100)}%</p></div><button class="primary-btn" data-action="restore-output" ${!current ? 'disabled' : ''}>${h(tr("Restore Undertone sound"))}</button><p class="dialog-description">${h(tr("This restores this app’s sound without changing the system’s master volume or other apps."))}</p>`, 'audio');
}

let spotifyConnecting = false;

async function spotifyMetadataDialog() {
  openDialog(`${dialogTop('Spotify Web API')}<p class="dialog-description" id="spotify-api-status" role="status">${h(tr('Loading…'))}</p>`, 'spotify-api');
  const status = dialog.querySelector('#spotify-api-status');
  try {
    const config = await musicRequest('spotify_metadata', { action: 'status' });
    if (!status?.isConnected || !dialog.open) return;
    status.textContent = tr(config.connected ? 'Connected on this device. Spotify track IDs are used to verify titles, artists, duration and recording codes.' : 'Optional: use Spotify track IDs to check metadata during imports and rematching. No playback or private library access.');
    status.insertAdjacentHTML('afterend', `
      <form id="spotify-api-form">
        ${config.connected ? '' : `<p class="import-help">${h(tr('In the Spotify Developer Dashboard, add this redirect URI to your app, then enter its Client ID below. Never enter a client secret.'))}</p>
          <input class="dialog-input" readonly value="${h(config.redirect)}" aria-label="Redirect URI">
          <input class="dialog-input" required name="clientId" autocomplete="off" autocapitalize="none" spellcheck="false" pattern="[A-Za-z0-9]{32}" maxlength="32" placeholder="Spotify Client ID" aria-label="Spotify Client ID">`}
        <p class="import-help" role="status"></p>
        <div class="dialog-buttons"><button type="button" class="secondary-btn" data-action="back-to-spotify">${h(tr('Back'))}</button>
          <button type="submit" class="primary-btn" ${spotifyConnecting ? 'disabled' : ''}>${h(tr(config.connected ? 'Disconnect' : 'Connect Spotify'))}</button></div>
      </form>`);
    const form = dialog.querySelector('#spotify-api-form');
    const note = form.querySelector('[role="status"]');
    if (spotifyConnecting) note.textContent = tr('Finish signing in in your browser.');
    form.onsubmit = async event => {
      event.preventDefault();
      if (spotifyConnecting) return;
      spotifyConnecting = true;
      form.querySelector('[type="submit"]').disabled = true;
      note.textContent = tr(config.connected ? 'Loading…' : 'Finish signing in in your browser.');
      try {
        const result = await musicRequest('spotify_metadata', config.connected ? { action: 'disconnect' }
          : { action: 'connect', clientId: form.elements.clientId.value.trim() });
        if (dialog.open && dialog.dataset.kind === 'spotify-api') spotifyImportDialog();
        toast(tr(result.connected ? 'Spotify metadata connected.' : 'Spotify metadata disconnected.'));
      } catch (error) {
        if (form.isConnected) note.textContent = tr(String(error.message || error));
        else if (dialog.open && dialog.dataset.kind === 'spotify-api') spotifyMetadataDialog();
      } finally {
        spotifyConnecting = false;
        form.querySelector('[type="submit"]').disabled = false;
      }
    };
  } catch (error) {
    if (status?.isConnected) status.textContent = tr(String(error.message || error));
  }
}

function newSpotifyImport(targetPlaylistId = null, yandex = false) {
  return { targetPlaylistId, yandex, collections: [], previewCount: 0, phase: 'ready', checked: 0, total: 0, note: '', paused: false };
}

function openSpotifyImport(targetPlaylistId = null, yandex = false) {
  // A foreground file read or matching pass must finish with its original destination.
  if (!spotifyState || ((spotifyState.targetPlaylistId !== targetPlaylistId || spotifyState.yandex !== yandex) && !['reading', 'matching'].includes(spotifyState.phase))) {
    spotifyState = newSpotifyImport(targetPlaylistId, yandex);
  }
  spotifyImportDialog();
}

function spotifyImportTracks() {
  if (!spotifyState?.targetPlaylistId) return Object.values(library.tracks);
  const target = library.playlists.find(item => item.id === spotifyState.targetPlaylistId);
  return [...new Set(target?.trackIds)].map(id => library.tracks[id]).filter(Boolean);
}

function spotifyImportDialog() {
  if (!spotifyState) spotifyState = newSpotifyImport();
  const state = spotifyState;
  const target = state.targetPlaylistId && library.playlists.find(item => item.id === state.targetPlaylistId);
  const busy = ['reading', 'matching'].includes(state.phase);
  const unmatched = busy || spotifyBackgroundBusy() ? [] : spotifyImportTracks().filter(track => track.source === 'unmatched' && track.importRecord);
  const hasPending = unmatched.some(track => !track.spotifyMatchChecked);
  const resume = hasPending && !busy && !state.collections.length
    ? `<button class="primary-btn" data-action="spotify-retry">${h(tr("Resume matching"))}</button><p class="import-help">${h(tr("Your collections are saved. Continue matching without choosing the export again."))}</p>` : '';
  const selected = state.collections.filter(item => item.selected !== false);
  openDialog(`${dialogTop(tr(state.yandex ? 'Import from Yandex Music' : 'Import from Spotify'))}
    <p class="dialog-description">${h(target ? tr("Add tracks to “{name}” in export order. We’ll check the catalog first, then YouTube.", { name: target.name }) : tr("We’ll check the catalog first, then YouTube. You can review songs without a clear match."))}</p>
    ${spotifyBackgroundPanel()}${resume}
    <div class="spotify-import-tools"><button class="primary-btn" data-action="spotify-files" ${busy ? 'disabled' : ''}>${h(tr("Choose export files"))}</button>${state.yandex ? '' : `<button class="secondary-btn" data-action="spotify-help">${h(tr("Get Spotify account data"))}</button>`}
      ${!state.yandex && (desktop || platform === 'android') ? `<button class="secondary-btn" data-action="spotify-api" ${busy ? 'disabled' : ''}>Spotify Web API</button>` : ''}</div>
    <p class="import-help">${h(tr(state.yandex ? "Use a public playlist link or choose JSON, CSV or a text list with one Artist – Title per line." : target ? "Choose a Spotify ZIP, JSON, or CSV file. Tracks from all selected collections will be added to this playlist." : "Choose a Spotify account-data ZIP, Playlist / YourLibrary JSON files, or a playlist CSV. YourLibrary imports into Liked Songs. Files are read on this computer."))}</p>
    <details class="spotify-link" ${state.yandex ? "open" : ""}><summary>${h(tr("Import a public playlist link"))}</summary><form id="spotify-link-form"><input id="spotify-url" type="text" placeholder="${state.yandex ? 'https://music.yandex.ru/playlists/…' : 'https://open.spotify.com/playlist/…'}" aria-label="${h(tr(state.yandex ? "Yandex Music playlist link" : "Spotify playlist link"))}" required><button class="secondary-btn" ${busy ? 'disabled' : ''}>${h(tr("Read link"))}</button></form><p class="import-help">${h(tr(state.yandex ? "For private playlists, use an export file." : "Spotify may expose only a preview. Use an export file for a complete playlist or Liked Songs."))}</p></details>
    ${state.note ? `<p class="import-note">${h(state.note)}</p>` : ''}
    ${state.collections.length ? `<div class="spotify-collections">${state.collections.map((item, index) => `<label class="spotify-collection"><input type="checkbox" data-spotify-selected="${index}" ${item.selected !== false ? 'checked' : ''} ${busy ? 'disabled' : ''}><span><strong>${h(item.name)}</strong><small>${countLabel(item.tracks.length)}${item.ignored ? ` · ${h(tr('{count} other entries skipped', { count: item.ignored }))}` : ''}${item.partial ? ` · ${h(tr("Public preview only"))}` : ''}</small></span>${target ? '' : `<select data-spotify-kind="${index}" aria-label="Import ${h(item.name)} as" ${busy ? 'disabled' : ''}><option value="playlist" ${item.kind === 'playlist' ? 'selected' : ''}>${h(tr("New playlist"))}</option><option value="liked" ${item.kind === 'liked' ? 'selected' : ''}>${h(tr("Liked Songs"))}</option></select>`}</label>`).join('')}</div>` : ''}
    ${state.phase === 'matching' || state.checked ? `<p class="import-status">${h(tr('{done} / {total} recordings checked', { done: state.checked, total: state.total }))}</p><progress class="import-progress" value="${state.checked}" max="${Math.max(1, state.total)}"></progress>` : ''}
    <div class="dialog-buttons">
      ${state.collections.length && !['matching', 'done'].includes(state.phase) ? `<button class="primary-btn" data-action="spotify-start" ${!selected.length || busy ? 'disabled' : ''}>${h(tr(target ? "Add to this playlist" : "Import selected collections"))}</button>` : ''}
      ${state.phase === 'matching' ? `<button class="secondary-btn" data-action="spotify-pause">${h(tr("Pause matching"))}</button>` : unmatched.length && !resume ? `<button class="secondary-btn" data-action="spotify-retry">${h(tr("Match remaining recordings ({count})", { count: unmatched.length }))}</button>` : ''}
      ${state.phase === 'done' ? `<button class="secondary-btn" data-action="open-imported-library">${h(tr(target ? "Open playlist" : "Open your library"))}</button>` : ''}
    </div>
    ${unmatched.length && state.phase !== 'matching' ? `<div class="import-errors"><h3>${h(tr('Recordings to review ({count})', { count: unmatched.length }))}</h3><p>${h(tr("These entries are preserved in their playlists and Liked Songs."))}</p>${unmatched.slice(0, 12).map(track => `<button class="unmatched-import" data-action="change-recording" data-id="${h(track.id)}"><strong>${h(track.title)}</strong><span>${h(track.artist)}</span></button>`).join('')}</div>` : ''}`, 'spotify');
}

async function readSpotifyFiles(files) {
  if (!deviceStorage) { toast(tr("Export import is available in the installed app.")); return; }
  if (['reading', 'matching'].includes(spotifyState?.phase)) return;
  spotifyState = newSpotifyImport(spotifyState?.targetPlaylistId, spotifyState?.yandex);
  spotifyState.phase = 'reading';
  spotifyState.note = tr('Reading your export files…');
  spotifyImportDialog();
  try {
    for (const file of files) {
      if (file.size > 32 * 1024 * 1024) throw new Error(tr("Choose files smaller than 32 MB, or select individual playlist exports."));
      const parsed = await parseSpotifyFile(file, spotifyState.yandex);
      appendSpotifyPreview(spotifyState, parsed.collections);
    }
    spotifyState.note = tr(spotifyState.targetPlaylistId ? "Choose the collections to add to this playlist." : "Choose the collections to import. This adds to your library and preserves existing playlists.");
  } catch (error) { spotifyState.note = tr(String(error.message || error)); }
  spotifyState.phase = 'ready';
  if (dialog.open && dialog.dataset.kind === 'spotify') spotifyImportDialog();
}

async function readSpotifyLink(value) {
  if (!spotifyState) spotifyImportDialog();
  if (['reading', 'matching'].includes(spotifyState.phase)) return;
  spotifyState.phase = 'reading';
  spotifyState.note = tr("Reading public playlist metadata…");
  spotifyImportDialog();
  try {
    const data = await musicRequest(spotifyState.yandex ? 'yandex_url' : 'spotify_url', { url: value });
    appendSpotifyPreview(spotifyState, data.collections);
    spotifyState.note = data.webApi ? tr('Playlist metadata loaded from Spotify Web API.') : tr("Public links can contain only a preview. The listed count is what will be imported; use an export file for the complete collection.");
  } catch (error) { spotifyState.note = tr(String(error.message || error)); }
  spotifyState.phase = 'ready';
  if (dialog.open && dialog.dataset.kind === 'spotify') spotifyImportDialog();
}

async function startSpotifyImport() {
  if (!storageReady || !spotifyState || ['matching', 'reading'].includes(spotifyState.phase)) return;
  const selected = spotifyState.collections.filter(item => item.selected !== false);
  if (!selected.length) return;
  spotifyState.phase = 'reading';
  spotifyState.note = tr("Preparing your library…");
  spotifyImportDialog();
  async function prepareAndSave() {
    const targetId = spotifyState.targetPlaylistId;
    const prepared = await prepareSpotifyCollections(library, selected, targetId);
    if (targetId) appendSpotifyToPlaylist(library.playlists.find(item => item.id === targetId), prepared.additions);
    for (const placeholder of prepared.placeholders.values()) remember(placeholder);
    if (prepared.liked.size) library.liked = [...new Set([...library.liked, ...prepared.liked])];
    for (const playlist of library.playlists) {
      if (prepared.reused.has(playlist.id)) playlist.spotifyImportKey = prepared.reused.get(playlist.id);
      if (prepared.repairedNames.has(playlist.id)) playlist.name = prepared.repairedNames.get(playlist.id);
    }
    if (prepared.playlists.length) library.playlists = [...prepared.playlists.reverse(), ...library.playlists];
    await saveLibrary();
  }
  try {
    if (spotifyJob) await spotifyJob.withLibrary(prepareAndSave);
    else await prepareAndSave();
    // Keep the preview until the append is durable so a failed save can be retried.
    spotifyState.collections = [];
    spotifyState.previewCount = 0;
  } catch (error) {
    spotifyState.phase = 'ready';
    spotifyState.note = tr(String(error.message || error));
    if (dialog.open && dialog.dataset.kind === 'spotify') spotifyImportDialog();
    return;
  }
  render();
  return matchSpotifyRemaining(false);
}

function useSpotifyRecordings(candidates, options) {
  const replacements = replaceLibraryTracks(library, candidates, options);
  if (!replacements.size) return replacements;
  for (const [oldId, id] of replacements) {
    tracks.delete(oldId);
    tracks.set(id, library.tracks[id]);
    if (!library.tracks[oldId]) resolvedSpotifyTracks.set(oldId, id);
  }
  // The full rematch render respects collection-specific replacements.
  if (options?.rematch) return replacements;
  if ($('#playlist-search-results') && playlistSearchQueries.get(page)?.trim()) {
    refreshPlaylistSearchResults();
    return replacements;
  }
  for (const row of document.querySelectorAll('.track-row[data-track-id]')) {
    const id = replacements.get(row.dataset.trackId);
    if (!id) continue;
    const number = row.querySelector('.track-number span')?.textContent;
    const holder = document.createElement('div');
    holder.innerHTML = trackRows([library.tracks[id]]);
    const replacement = holder.querySelector('.track-row');
    replacement.dataset.trackPosition = row.dataset.trackPosition;
    if (row.dataset.playlistIndex !== undefined) replacement.dataset.playlistIndex = row.dataset.playlistIndex;
    if (number) replacement.querySelector('.track-number span').textContent = number;
    row.replaceWith(replacement);
  }
  return replacements;
}

function applySpotifyJobResults(items) {
  const matches = new Map();
  for (const item of items) {
    const original = library.tracks[item.id];
    if (original?.source !== 'unmatched' || !original.importRecord) continue;
    if (item.track) matches.set(item.id, item.track);
    else {
      original.spotifyMatchChecked = true;
      original.matchReason = item.reason || tr("No clear match yet.");
    }
  }
  useSpotifyRecordings(matches);
}

function spotifyBackgroundBusy() {
  const job = spotifyJob?.state;
  return !!job && (job.state === 'running' || job.state === 'paused' || job.pending > 0) &&
    (!spotifyState?.targetPlaylistId || !job.playlistId || job.playlistId === spotifyState.targetPlaylistId);
}

function spotifyJobMode(job) {
  if (job.state === 'running' && job.serviceActive === false) return 'paused';
  return job.state;
}

function spotifyBackgroundPanel() {
  if (!spotifyJob) return '';
  const job = spotifyJob.state;
  const mode = spotifyJobMode(job);
  if (!job.jobId || !job.total) return '<div id="spotify-background"></div>';
  const label = mode === 'running' ? 'Importing in the background' : mode === 'paused'
    ? (job.reason === 'offline' ? 'Import paused. Check your connection.' : 'Background import paused')
    : 'Background import complete';
  const count = tr('{done} / {total} recordings checked', { done: job.checked, total: job.total });
  const action = mode === 'running' ? 'spotify-job-pause' : mode === 'paused' ? 'spotify-job-resume' : '';
  return `<div id="spotify-background" class="spotify-job" data-mode="${h(mode)}" data-job="${h(job.jobId)}" data-reason="${h(job.reason || '')}"><strong>${h(tr(label))}</strong><p class="import-status">${h(count)}</p><progress class="import-progress" value="${job.checked}" max="${job.total}"></progress>${action ? `<button class="secondary-btn" data-action="${action}">${h(tr(mode === 'running' ? 'Pause matching' : 'Resume matching'))}</button>` : ''}</div>`;
}

let spotifyNeedsRender = false;
function updateSpotifyJobPanel(job) {
  if (desktop) {
    const shortcut = $('#desktop-import-progress');
    const mode = spotifyJobMode(job);
    shortcut.hidden = !job.total || !['running', 'paused'].includes(mode);
    if (!shortcut.hidden) {
      shortcut.querySelector('span').textContent = tr(mode === 'paused' ? 'Import paused · {done} / {total}' : 'Import · {done} / {total}', { done: job.checked, total: job.total });
    }
  }
  if (job.state === 'running' || job.pending) spotifyNeedsRender = true;
  if (spotifyNeedsRender && job.state !== 'running' && !job.pending) {
    spotifyNeedsRender = false;
    render();
    resolvedSpotifyTracks.clear();
    if (dialog.open && dialog.dataset.kind === 'spotify' && !spotifyState.collections.length &&
        spotifyState.phase !== 'reading' && !dialog.querySelector('details[open]')) spotifyImportDialog();
  }
  const panel = document.getElementById('spotify-background');
  if (!panel || !job.jobId) return;
  if (panel.dataset.mode !== spotifyJobMode(job) || panel.dataset.job !== job.jobId || panel.dataset.reason !== (job.reason || '')) {
    panel.outerHTML = spotifyBackgroundPanel();
    return;
  }
  panel.querySelector('.import-status').textContent = tr('{done} / {total} recordings checked', { done: job.checked, total: job.total });
  const progress = panel.querySelector('progress');
  progress.max = job.total;
  progress.value = job.checked;
}

async function matchSpotifyRemaining(retryMisses = true) {
  if (!spotifyState) spotifyImportDialog();
  if (spotifyState.phase === 'matching' || (retryMisses && spotifyState.phase === 'reading')) return;
  if (spotifyJob) {
    const preview = spotifyState;
    try {
      if (retryMisses) await saveLibrary();
      await spotifyJob.command('start', { playlistId: preview.targetPlaylistId || '', retryMisses, language: appLanguage() });
      preview.note = spotifyJob.state.total ? '' : tr('No new recordings to match.');
    } catch (error) {
      preview.note = tr(String(error.message || error));
    }
    preview.phase = 'done';
    if (dialog.open && dialog.dataset.kind === 'spotify' && spotifyState === preview) spotifyImportDialog();
    return;
  }
  const pending = [], reviewed = [];
  for (const track of spotifyImportTracks()) {
    if (track.source !== 'unmatched' || !track.importRecord) continue;
    if (!track.spotifyMatchChecked) pending.push(track.id);
    else if (retryMisses) reviewed.push(track.id);
  }
  // After an interruption resume where matching stopped. A separate retry,
  // once the fresh tracks are finished, can revisit previous catalog misses.
  if (!pending.length) for (const id of reviewed) pending.push(id);
  spotifyState.phase = 'matching';
  spotifyState.paused = false;
  spotifyState.checked = 0;
  spotifyState.total = pending.length;
  spotifyState.note = tr("Your collections are saved. Matching recordings now; you can close this window and keep listening.");
  if (dialog.open && dialog.dataset.kind === 'spotify') spotifyImportDialog();
  const found = new Map();
  let dirty = 0, lastApply = performance.now(), saveTimer, saveError;
  let firstBatch = true, saving = Promise.resolve();
  function applyMatches() {
    useSpotifyRecordings(found);
    found.clear();
    lastApply = performance.now();
  }
  function checkpoint() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!dirty) return saving;
    applyMatches();
    const changes = dirty;
    dirty = 0;
    saving = saveLibrary().catch(error => { dirty += changes; throw error; });
    return saving;
  }
  function flushPending() {
    checkpoint().catch(error => { saveError = error; spotifyState.paused = true; });
  }
  const onHidden = () => { if (document.hidden) flushPending(); };
  document.addEventListener('visibilitychange', onHidden);
  try {
    if (retryMisses) await saveLibrary();
    for (let index = 0; index < pending.length; index += 8) {
      if (spotifyState.paused) break;
      const ids = pending.slice(index, index + 8);
      const batch = ids.map(id => library.tracks[id]).filter(track => track?.source === 'unmatched');
      const result = batch.length ? await musicRequest('match', { tracks: batch.map(track => track.importRecord), includeCandidates: false }) : { matches: [] };
      if (result.matches.length !== batch.length) throw new Error(tr('Incomplete catalog response.'));
      for (let offset = 0; offset < batch.length; offset++) {
        const original = batch[offset];
        const match = result.matches[offset];
        if (match?.track) found.set(original.id, match.track);
        else if (library.tracks[original.id] === original) {
          original.matchReason = match?.reason || tr("No clear match yet.");
          original.spotifyMatchChecked = !match?.error;
        }
      }
      spotifyState.checked += ids.length;
      dirty += batch.length;
      if (dirty && (firstBatch || dirty >= 128)) {
        await checkpoint();
        firstBatch = false;
      } else if (dirty) {
        if (found.size >= 32 || performance.now() - lastApply >= 1000) applyMatches();
        // A slow catalog request can stay in flight much longer than the save interval.
        if (saveTimer === undefined) saveTimer = setTimeout(flushPending, 5000);
      }
      if (dialog.open && dialog.dataset.kind === 'spotify') {
        const status = dialog.querySelector('.import-status');
        const progress = dialog.querySelector('.import-progress');
        if (status && progress) {
          status.textContent = tr('{done} / {total} recordings checked', { done: spotifyState.checked, total: spotifyState.total });
          progress.value = spotifyState.checked;
        }
      }
      if (result.matches.length && result.matches.every(match => match.error)) {
        spotifyState.paused = true;
        spotifyState.note = tr("Matching paused because the catalog could not be reached. Your collections are saved; retry the remaining songs later.");
        break;
      }
    }
    if (saveError) throw saveError;
    await checkpoint();
  } catch (error) {
    spotifyState.paused = true;
    spotifyState.note = tr('Your collections are saved. Matching paused: {error}', { error: tr(String(error.message || error)) });
    if (dirty) {
      try { await checkpoint(); }
      catch (error) { spotifyState.note = String(error.message || error); }
    }
  } finally {
    clearTimeout(saveTimer);
    document.removeEventListener('visibilitychange', onHidden);
  }
  spotifyState.phase = 'done';
  if (!spotifyState.paused) spotifyState.note = tr("Import finished. Matched recordings are playable; remaining entries are kept for review.");
  else if (spotifyState.note === tr('Pausing after the current recordings…')) spotifyState.note = tr("Matching paused. The remaining entries are saved and can be matched later.");
  render();
  resolvedSpotifyTracks.clear();
  if (dialog.open && dialog.dataset.kind === 'spotify') spotifyImportDialog();
  toast(spotifyState.paused ? tr("Collections saved. Matching can continue later.") : tr("Import finished. Unmatched entries are kept for review."));
}

const recordingLookups = new Map();

async function playableRecording(track) {
  if (track.source === 'local' && !(native ? track.nativePath : track.fileId)) {
    toast(tr("That imported file is missing. Import it again."));
    return null;
  }
  if (track.source !== 'unmatched') return track;
  if (recordingLookups.has(track.id)) return recordingLookups.get(track.id);
  const lookup = (async () => {
    toast(tr("Finding a playable recording…"));
    const { matches } = await musicRequest('match', { tracks: [track.importRecord], includeCandidates: false });
    const candidate = matches[0]?.track;
    if (!candidate) { toast(tr("No playable recording was found.")); return null; }
    const apply = async () => {
      const id = useSpotifyRecordings([[track.id, candidate]]).get(track.id) || resolvedSpotifyTracks.get(track.id);
      if (!id) return null;
      await saveLibrary();
      render();
      return getTrack(id);
    };
    return spotifyJob ? spotifyJob.withLibrary(apply) : apply();
  })().finally(() => recordingLookups.delete(track.id));
  recordingLookups.set(track.id, lookup);
  return lookup;
}

async function changeRecording(id, query = '', youtube = false) {
  const track = library.tracks[id];
  if (!track) return;
  const seed = track.importRecord || { title: track.title, artist: track.artist, album: track.album?.title, duration: track.duration };
  const different = track.title !== seed.title || track.artist !== seed.artist;
  const header = `${dialogTop(tr(track.source === 'unmatched' ? "Choose recording" : "Change recording"))}
    <p class="dialog-description">${h(seed.title)} · ${h(seed.artist)}</p>
    ${different ? `<p class="dialog-description">${h(tr("Current recording"))}: ${h(track.title)} · ${h(track.artist)}</p>` : ''}
    <div class="settings-tabs" role="group" aria-label="${h(tr('Search recordings'))}">
      ${[['catalog', tr('Catalog')], ['youtube', 'YouTube']].map(([value, name]) => `<button type="button" data-action="recording-source" data-source="${value}" aria-current="${youtube === (value === 'youtube') ? 'page' : 'false'}">${h(name)}</button>`).join('')}
    </div>
    <form id="recording-search" data-id="${h(id)}" data-source="${youtube ? 'youtube' : 'catalog'}"><input class="dialog-input" name="query" aria-label="${h(tr("Search recordings"))}" value="${h(query || seed.title)}" maxlength="300" required><button class="secondary-btn">${h(tr("Search"))}</button></form>`;
  openDialog(`${header}<p class="dialog-description">${h(tr("Finding candidates…"))}</p>`, 'recording-correction');
  const form = dialog.querySelector('#recording-search');
  try {
    const result = query ? await musicRequest('search', youtube ? { query, source: 'youtube' } : { query })
      : await musicRequest('match', { tracks: [seed], catalogOnly: true });
    const candidates = (query ? result.tracks : result.matches[0]?.candidates || []).filter(item => item.id !== id).slice(0, 10);
    if (!dialog.open || !form.isConnected) return;
    registerCatalog({ tracks: candidates });
    const match = result.matches?.[0];
    for (const [provider, reference] of [['Spotify', match?.spotify], ['MusicBrainz', match?.musicbrainz]]) {
      if (reference) form.insertAdjacentHTML('beforebegin', `<p class="dialog-description"><strong>${provider}</strong> · ${h(reference.title)} — ${h(reference.artist)}</p>`);
    }
    if (match?.spotify && form.elements.query.value === seed.title) form.elements.query.value = match.spotify.title;
    form.insertAdjacentHTML('afterend', `<div class="match-candidates">${candidates.length ? candidates.map(candidate =>
      `<button class="match-candidate" data-action="pick-recording" data-old-id="${h(id)}" data-id="${h(candidate.id)}"><span class="thumb art-placeholder">${art(candidate)}</span><span><strong>${h(candidate.title)}</strong><small>${h(candidate.artist)}${candidate.album?.title ? ' · ' + h(candidate.album.title) : ''}</small></span><span>${formatTime(candidate.duration)}</span></button>`).join('') : `<p>${h(tr("Try searching for another recording."))}</p>`}</div>`);
    dialog.lastElementChild.remove();
  } catch (error) {
    if (dialog.open && form.isConnected) dialog.lastElementChild.textContent = tr(String(error.message || error));
  }
}

async function playSelection(button) {
  const track = getTrack(button.dataset.id);
  if (!track) return;
  const list = playbackContext(button);
  const rowIndex = Number(button.closest(".track-row")?.dataset.trackPosition);
  const index = Number.isInteger(rowIndex) && list[rowIndex]?.id === track.id ? rowIndex : list.findIndex(item => item.id === track.id);
  const playable = await playableRecording(track);
  if (!playable) return;
  const queue = list.map(item => item.id === track.id ? playable : item);
  return playAt(Math.max(0, index), index < 0 ? [playable] : queue, false, collectionId());
}

const link = deviceLink({ native, android: mobileApp, platform, openDialog,
  dialogTop: title => `${settingsHeader('devices')}<h3 class="appearance-heading">${h(title)}</h3>`, dialog, toast, prepare: saveLibrary, copied: async result => {
  library = mergePCLibrary(library, result.library, result.deviceId, result.recipient);
  Object.values(library.tracks).forEach(track => tracks.set(track.id, track));
  library.followedArtists.forEach(a => artists.set(a.id, a));
  await saveLibrary();
  render();
} });

const updates = deviceStorage ? appUpdates({ platform, native, dialog, openDialog, closeDialog, dialogTop,
  settingsHeader: () => settingsHeader('updates'), toast, flush: () => saveChain }) : null;

function preferencesChanged() {
  const previous = library.preferences;
  library.preferences = preferences();
  if (storageReady && JSON.stringify(previous?.eqPresets) !== JSON.stringify(library.preferences.eqPresets)) {
    saveLibrary({ cloud: false }).catch(() => {});
  }
  account.changed();
}
window.addEventListener('preferences-changed', preferencesChanged);

function refreshPreferences() {
  const p = library.preferences || {};
  const old = preferences();
  if (JSON.stringify(p) === JSON.stringify(old)) return;
  storePreferences(p);
  if (JSON.stringify(p.lyricsSources) !== JSON.stringify(old.lyricsSources)) {
    lyricsSession.providerChanged(current);
    if (dialog.open && $('#lyrics-automatic')) updateLyricsChoice();
  }
  autoplay = p.autoplay === true;
  if (shuffle !== !!p.shuffle || repeat !== (p.repeat || 'off')) {
    shuffle = !!p.shuffle;
    repeat = p.repeat || 'off';
    shuffleOrder = shuffle && !nativeAudio ? shuffleQueueKeys(queue, current?.queueKey) : [];
    nativeAudio?.command('shuffle', String(shuffle));
    nativeAudio?.command('repeat', repeat);
    updateModes();
    if (!nativeAudio && current) primeNextTrack();
  }
  setLanguage(p.language);
  translateStatic(document);
  nativeAudio?.command('language', appLanguage());
  colors = palette(desktop || platform === 'android');
  eq = equalizer(applyBands);
  applyBands(eq.values);
  if (old.icon !== p.icon) selectAppIcon(p.icon || 'green').catch(console.warn);
  if (dialog.open && dialog.dataset.kind === 'appearance') appearanceDialog();
  if (dialog.open && dialog.dataset.kind === 'audio') eq.mount($('#eq'));
}

const account = accountSettings({
  dialog, dialogTop: () => settingsHeader('account'), openDialog, native, platform, toast,
  readLibrary: () => library, persist: () => saveLibrary({ cloud: false }),
  onAccountPlayback: setAccountServer,
  onLock: () => {
    restoredTime = resumeSeek = bookmarkOwner = bookmarkId = null;
    cancelRematch();
    ++playTicket;
    clearPreload();
    audio.pause();
    audio.removeAttribute('src');
    nativeAudio?.command('stop', '');
    current = null;
    playing = loading = false;
    queue = [];
    queueIndex = -1;
    navigationHistory = [];
    homeData = { sections: [] };
    spotifyState = null;
    resolvedSpotifyTracks.clear();
    recordingLookups.clear();
    query = '';
    $('#search').value = '';
    playlistSearchQueries.clear();
    page = 'discover';
    document.body.classList.remove('player-expanded');
    $('#queue-panel').classList.add('hidden');
    updatePlayer();
  },
  onLibraryChange: () => {
    refreshPreferences();
    Object.values(library.tracks).forEach(track => tracks.set(track.id, track));
    if (!account.locked) restorePlayer();
    library.followedArtists.forEach(artist => artists.set(artist.id, artist));
    if (page === 'discover') loadCatalog(); else render();
    updatePlayer();
  }
});

const actions = {
  ...account.actions,
  ...updates?.actions,
  ...link.actions,
  'set-language': button => changeLanguage(button.dataset.lang),
  back: goBack,
  "focus-search": () => page === "search" ? $("#search").focus() : navigate("search"),
  "search-name": button => searchName(button.dataset.name),
  "search-filter": button => {
    if (platform === 'android' && searchCategory !== button.dataset.filter) navigationHistory.push(navigationSnapshot());
    const previous = searchCategory;
    searchCategory = button.dataset.filter;
    if (!query && searchCategory !== 'navidrome') {
      ++requestId;
      query = ''; $('#search').value = ''; render(); return;
    }
    if ([previous, searchCategory].some(tab => tab === 'navidrome' || tab === 'youtube') || !searchData.musicLoaded) { loadCatalog(); return; }
    render();
  },
  "open-artist": button => navigate(`artist:${button.dataset.id}`),
  "open-album": button => navigate(`album:${button.dataset.id}`),
  "open-discography": button => navigate(`discography:${button.dataset.id}`),
  "play-release": button => playRelease(button.dataset.id),
  "more-artist-songs": () => { artistSongLimit += 10; render(); },
  "artist-release-filter": button => {
    if (platform === 'android' && artistReleaseTab !== button.dataset.filter) navigationHistory.push(navigationSnapshot());
    artistReleaseTab = button.dataset.filter;
    render();
  },
  "release-view": button => { releaseView = button.dataset.mode; render(); },
  "more-releases": () => { releaseLimit += 8; render(); },
  "retry-release": async button => { await ensureAlbum(button.dataset.id, true); render(); },
  "follow-artist": button => followArtist(button.dataset.id),
  "artist-about": () => { const a = currentArtist(); if (a) openDialog(`${dialogTop(a.name)}<p class="dialog-description artist-biography">${h(a.description || tr("No biography is available for this artist."))}</p><p class="about-version">${h(tr("Artist information from Monochrome"))}</p>`); },
  "artist-radio": () => startRadio(currentArtist()?.tracks?.[0]),
  "track-radio": () => { const t = getTrack(pendingTrack); closeDialog(); return startRadio(t); },
  "stage-track": () => {
    closeDialog();
    if (current.album?.id) navigate('album:' + current.album.id);
    else searchName(current.title, current.source === 'youtube' ? 'youtube' : current.source === 'navidrome' && server ? 'navidrome' : 'songs');
  },
  "stage-artist": button => {
    closeDialog();
    if (button.dataset.id) navigate('artist:' + button.dataset.id);
    else searchName(button.textContent, current.source === 'youtube' ? 'youtube' : current.source === 'navidrome' && server ? 'navidrome' : 'artists');
  },
  "current-artist": () => { const a = current?.artists?.find(a => a.id); if (a) navigate(`artist:${a.id}`); },
  "menu-artist": () => { const a = getTrack(pendingTrack)?.artists?.find(a => a.id); closeDialog(); if (a) navigate(`artist:${a.id}`); },
  "menu-album": () => { const a = getTrack(pendingTrack)?.album; closeDialog(); if (a?.id) navigate(`album:${a.id}`); },
  "download-track": button => { const track = getTrack(button.dataset.id || pendingTrack); closeDialog(); return queueDownloads([track]); },
  "download-collection": () => queueDownloads(collectionTracks().filter(canDownloadInBulk)),
  "download-release": async button => queueDownloads((await ensureAlbum(button.dataset.id || pageId())).tracks),
  "download-status": () => showDownloadStatus(),
  "retry-downloads": () => queueDownloads([...downloadErrors.values()].map(item => item.track), true),
  "pause-downloads": () => downloadJob.command('pause', { jobId: downloadJob.state.jobId }),
  "resume-downloads": async () => {
    if (Object.entries(library.downloads).some(([id, item]) => id.startsWith('monochrome:') && item.pending === 'job')) await ensurePlaybackSession();
    return downloadJob.command('resume', { jobId: downloadJob.state.jobId, language: appLanguage() });
  },
  "open-downloads": () => { closeDialog(); navigate("downloads"); },
  "remove-download": async button => { const track = getTrack(button.dataset.id || pendingTrack); if (!track) return; await native.invoke("remove_download", { id: track.remoteId, source: track.source }); delete library.downloads[track.id]; await saveLibrary(); closeDialog(); render(); toast(tr("Downloaded copy removed. The song stays in your library.")); },
  "import-from-yandex": button => openSpotifyImport(button.dataset.id || null, true),
  "import-from-spotify": button => openSpotifyImport(button.dataset.id || null),
  "show-spotify-progress": () => {
    openSpotifyImport(spotifyJob.state.playlistId || null);
    spotifyJob.refresh();
  },
  "import-from-file": button => {
    const input = $("#file-input");
    input.dataset.playlistId = button.dataset.id || '';
    input.value = "";
    input.click();
  },
  "spotify-files": () => {
    const input = $("#spotify-file-input");
    input.accept = spotifyState.yandex ? '.json,.csv,.txt' : '.json,.csv,.zip';
    input.click();
  },
  "spotify-api": spotifyMetadataDialog,
  "back-to-spotify": spotifyImportDialog,
  "spotify-help": () => native.invoke("spotify_help"),
  "spotify-start": () => startSpotifyImport(),
  "spotify-job-pause": () => spotifyJob.command('pause', { jobId: spotifyJob.state.jobId }),
  "spotify-job-resume": () => spotifyJob.command('resume', { jobId: spotifyJob.state.jobId, language: appLanguage() }),
  "spotify-retry": () => matchSpotifyRemaining(),
  "spotify-pause": () => { if (spotifyState) { spotifyState.paused = true; spotifyState.note = tr("Pausing after the current recordings…"); spotifyImportDialog(); } },
  rematch: rematchDialog,
  "cancel-rematch": () => { cancelRematch(); closeDialog(); },
  "change-recording": button => changeRecording(button.dataset.id),
  "recording-source": button => {
    const form = dialog.querySelector('#recording-search');
    if (form && form.dataset.source !== button.dataset.source) {
      changeRecording(form.dataset.id, form.elements.query.value.trim() || form.elements.query.defaultValue, button.dataset.source === 'youtube');
    }
  },
  "pick-recording": async button => {
    const track = getTrack(button.dataset.id);
    if (!track) return;
    const oldId = button.dataset.oldId;
    const apply = async () => {
      // An import job may finish while the picker is open.
      const id = library.tracks[oldId] ? oldId : resolvedSpotifyTracks.get(oldId) ||
        Object.values(library.tracks).find(item => importSources(item).includes(oldId))?.id;
      if (!id || !useSpotifyRecordings([[id, track]], { correction: true }).size) return false;
      await saveLibrary();
      return true;
    };
    const updated = await (spotifyJob ? spotifyJob.withLibrary(apply) : apply());
    closeDialog(); render();
    if (updated) toast(tr("Recording updated."));
  },
  "open-imported-library": () => { closeDialog(); navigate(spotifyState?.targetPlaylistId ? 'playlist:' + spotifyState.targetPlaylistId : "library"); },
  "restore-output": async () => { await audio.restoreOutput(); $("#volume").value = Math.round(audio.volume * 100); library.volume = audio.volume; await saveLibrary(); updateVolume(); showAudioOutput(); },
  "release-queue": async button => enqueueTracks((await ensureAlbum(button.dataset.id)).tracks),
  "autoplay": () => { autoplay = !autoplay; localStorage.setItem('undertone.autoplay', String(autoplay)); preferencesChanged(); showAudioOutput(); },
  "clear-playlist-search": () => {
    const field = $('#playlist-search');
    if (!field) return;
    field.value = '';
    field.focus();
    updatePlaylistSearch(field);
  },
  discover: () => navigate("discover"),
  import: button => importSourceDialog(button.dataset.id),
  settings: button => openSettings(button.dataset.tab),
  retry: () => loadCatalog(true),
  refresh: () => loadCatalog(true),
  play: playSelection,
  'play-playlist': button => {
    const list = library.playlists.find(p => p.id === button.dataset.id);
    if (list) return playAt(0, getTracks(list.trackIds), false, list.id);
  },
  "play-all": () => playAt(0, collectionTracks(), false, collectionId()),
  "shuffle-all": () => { shuffle = true; updateModes(); const list = collectionTracks(); playAt(Math.floor(Math.random() * list.length), list, false, collectionId()); },
  "play-discovery": () => { if (remoteTracks.length && remoteStatus === "ready") playAt(0, remoteTracks); else toast(remoteStatus === "loading" ? tr("Finding some music for you…") : tr("Try refreshing discovery, or import your own music.")); },
  "play-pause": togglePlayback,
  previous: () => step(-1),
  next: () => step(1),
  shuffle: () => {
    shuffle = !shuffle;
    localStorage.setItem('undertone.shuffle', String(shuffle));
    preferencesChanged();
    shuffleOrder = shuffle && !nativeAudio ? shuffleQueueKeys(queue, current?.queueKey) : [];
    updateModes();
    if (nativeAudio) nativeAudio.command("shuffle", String(shuffle)); else primeNextTrack();
  },
  repeat: () => { repeat = { off: "all", all: "one", one: "off" }[repeat]; localStorage.setItem('undertone.repeat', repeat); preferencesChanged(); updateModes(); if (nativeAudio) nativeAudio.command("repeat", repeat); else primeNextTrack(); },
  mute: () => { audio.muted = !audio.muted; updateVolume(); if (nativeAudio) nativeAudio.command("volume", String(audio.muted ? 0 : audio.volume)); },
  queue: () => showQueue($('#queue-panel').classList.contains('hidden')),
  'stage-queue': () => { closeDialog(); showQueue(true); },
  'queue-tab': button => {
    earlier = button.dataset.section === 'earlier';
    editingQueue = false;
    renderQueue(true);
    $('.q-tabs [aria-pressed=true]')?.focus();
  },
  'queue-edit': () => { editingQueue = !editingQueue; renderQueue(); $('[data-action="queue-edit"]')?.focus(); },
  'queue-more': () => { queueLimit += 80; renderQueue(); },
  'queue-next': button => reorderQueue(Number(button.dataset.index), null, true),
  lyrics: () => {
    if (!current || lyricsSession.unavailable) return;
    showTrackLyrics();
    dialog.classList.add('reading');
    $('.reader-toggle span').textContent = tr('Now playing');
  },
  genius: async button => {
    const url = button.dataset.url;
    if (!native) return window.open(url, '_blank', 'noopener');
    button.disabled = true;
    try { await lyricsSession.readGenius(() => native.invoke('genius_page', { url }), current); }
    catch { toast(tr('Could not open Genius.')); }
    finally { button.disabled = false; }
  },
  'navidrome-config': navidromeSettings,
  'browse-server': () => { searchName('', 'navidrome'); },
  'lyrics-config': lyricsSettings,
  "queue-play": (button) => playAt(Number(button.dataset.index)),
  expand: () => {
    if (!current) return actions.queue();
    if (!$('#queue-panel').classList.contains('hidden')) showQueue(false);
    showTrackLyrics();
  },
  'reader-toggle': () => {
    if (lyricsSession.unavailable) return;
    const reading = dialog.classList.toggle('reading');
    $('.reader-toggle span').textContent = tr(reading ? 'Now playing' : 'Lyrics');
  },
  'stage-next': button => {
    const i = Number(button.dataset.index);
    if (queue[i]) return playAt(i);
    closeDialog();
    if ($('#queue-panel').classList.contains('hidden')) actions.queue();
  },
  'enable-meter': () => window.UndertoneDevice?.enableVisualizer(),
  like: (button) => likeTrack(button.dataset.id),
  "like-current": () => current && likeTrack(current.id, current),
  "track-menu": (button) => trackMenu(button.dataset.id, Number(button.closest(".track-row")?.dataset.playlistIndex)),
  "close-dialog": closeDialog,
  "create-playlist": () => { pendingTrack = null; playlistDialog(); },
  "edit-playlist": () => playlistDialog(true),
  "create-for-track": () => playlistDialog(),
  "add-playlist-track": (button) => addTrackToPlaylist(button.dataset.id, pendingTrack),
  "menu-like": () => { const id = pendingTrack; closeDialog(); return likeTrack(id); },
  "add-queue": async () => { const track = getTrack(pendingTrack); if (!track) return; closeDialog(); const playable = await playableRecording(track); if (playable) enqueueTracks([playable]); },
  "pin-playlist": button => pinPlaylist(button.dataset.id),
  "queue-add-track": async button => { const track = getTrack(button.dataset.id); if (!track) return; const playable = await playableRecording(track); if (playable) enqueueTracks([playable]); },
  "queue-add": () => { queueAddMode = true; showQueue(false); navigate('search'); $('#search').focus(); },
  "queue-add-done": () => { queueAddMode = false; render(); showQueue(true); },
  "queue-move": button => {
    const from = Number(button.dataset.index);
    const sections = queueSections(queueOrder(), queueIndex);
    const rows = earlier ? sections.earlier : sections.next;
    reorderQueue(from, rows[rows.indexOf(from) + Number(button.dataset.direction)]);
  },
  "queue-remove": button => { const index = Number(button.dataset.index); if (index === queueIndex || !queue[index]) return; queue.splice(index, 1); if (index < queueIndex) queueIndex--; syncQueue(); },
  "remove-playlist-track": async button => {
    const p = playlist();
    if (button.disabled || !p || !removePlaylistEntry(p.trackIds, Number(button.dataset.index), pendingTrack)) return;
    button.disabled = true;
    closeDialog(); render();
    await saveLibrary();
    toast(tr("Removed from playlist"));
  },
  "remove-local": () => { openDialog(`${dialogTop(tr("Remove this imported copy?"))}<p class="dialog-description">${h(tr("This removes the song from this app, including liked songs and playlists. Your original file stays untouched."))}</p><div class="dialog-buttons"><button class="secondary-btn" data-action="close-dialog">${h(tr("Keep it"))}</button><button class="danger-btn" data-action="confirm-remove-local">${h(tr("Remove copy"))}</button></div>`); },
  "confirm-remove-local": () => removeLocal(pendingTrack),
  "clear-likes": () => {
    const selected = new Set(library.liked);
    if (!selected.size) return;
    openDialog(`${dialogTop(tr("Clear liked songs?"))}
      <p class="dialog-description">${h(tr("Remove {count} from Liked Songs on all synced devices? Playlists and downloads will stay.", { count: countLabel(selected.size) }))}</p>
      <div class="dialog-buttons"><button class="secondary-btn" data-action="close-dialog" autofocus>${h(tr("Cancel"))}</button>
      <button class="danger-btn" id="confirm-clear-likes">${h(tr("Remove all likes"))}</button></div>`, 'clear-likes');
    $('#confirm-clear-likes').onclick = async () => {
      // Only remove the likes shown when the user requested confirmation.
      const previous = library.liked;
      const oldTracks = library.tracks;
      const remaining = previous.filter(id => !selected.has(id));
      library.tracks = { ...oldTracks };
      library.liked = remaining;
      closeDialog();
      try {
        await saveLibrary();
        toast(tr('Liked songs cleared'));
      } catch {
        if (library.liked === remaining) {
          library.liked = previous;
          for (const id of previous) if (oldTracks[id]) library.tracks[id] ||= oldTracks[id];
        }
      }
      render();
      updatePlayer();
    };
  },
  "delete-playlist": () => { openDialog(`${dialogTop(tr("Delete this playlist?"))}<p class="dialog-description">${h(playlist()?.name)} will be removed. Your music files and liked songs stay in your library.</p><div class="dialog-buttons"><button class="secondary-btn" data-action="close-dialog">${h(tr("Keep it"))}</button><button class="danger-btn" data-action="confirm-delete-playlist">${h(tr("Delete playlist"))}</button></div>`); },
  "confirm-delete-playlist": async () => { const id = playlist()?.id; library.playlists = library.playlists.filter((p) => p.id !== id); await saveLibrary(); closeDialog(); navigate("library"); toast(tr("Playlist deleted")); },
};

function bindPlayerSwipes(area) {
  if (platform !== 'android' || !nativeAudio) return;
  const cover = area.querySelector('.lyrics-cover') || area;
  cover.insertAdjacentHTML('beforeend', `<span aria-hidden="true" class="skip-cue skip-back">${icon('prev')}</span><span aria-hidden="true" class="skip-cue skip-forward">${icon('next')}</span>`);
  swipePlayer(area, () => Boolean(current) && !area.closest('.reading'), direction => {
    // A cold-start bookmark has a JS queue but no running playback service yet.
    if (restoredTime !== null) return step(direction);
    nativeAudio.command(direction < 0 ? 'skipPrevious' : 'next', '');
  });
}

if (mobileApp) {
  document.body.classList.add('android-app');
  bindPlayerSwipes($('.now-playing'));
  swipeToQueue(view, id => { if (getTrack(id)?.source !== 'unmatched') actions['queue-add-track']({ dataset: { id } }); });
}

function updateModes() {
  $("#shuffle").classList.toggle("on", shuffle);
  $("#shuffle").setAttribute("aria-pressed", shuffle);
  $("#shuffle").setAttribute("aria-label", shuffle ? tr("Turn shuffle off") : tr("Turn shuffle on"));
  $("#repeat").classList.toggle("on", repeat !== "off");
  $("#repeat").setAttribute("aria-pressed", repeat !== "off");
  $("#repeat").setAttribute("aria-label", tr(repeat === 'one' ? 'Repeat one' : repeat === 'all' ? 'Repeat all' : 'Repeat off'));
  $(".repeat-one").classList.toggle("hidden", repeat !== "one");
  renderQueue();
}

function updateVolume() {
  $("#mute").innerHTML = icon(audio.muted || audio.volume === 0 ? "mute" : "volume");
  $("#mute").setAttribute("aria-label", audio.muted ? tr("Unmute") : tr("Mute"));
  setRange($("#volume"));
  if (lyricsView.isOpen()) {
    const input = $('.stage-volume input');
    input.value = $('#volume').value;
    setRange(input);
    const mute = $('.stage-volume button');
    mute.innerHTML = $('#mute').innerHTML;
    mute.setAttribute('aria-label', $('#mute').getAttribute('aria-label'));
  }
}

document.addEventListener("click", async (event) => {
  let button = event.target.closest("[data-action], [data-view]");
  if (!button && mobileApp && !event.target.closest('button, a, input, select, label')) {
    button = event.target.closest('.track-row')?.querySelector('.song-title[data-action="play"]');
  }
  if (!button || button.disabled) return;
  if (button.dataset.view) { navigate(button.dataset.view); return; }
  try { await actions[button.dataset.action]?.(button); }
  catch (error) { console.error(error); toast(tr("That change couldn’t be completed. Please try again.")); }
});

document.addEventListener("submit", async (event) => {
  if (event.target.id === 'account-sign-in') { event.preventDefault(); await account.submit(event.target); return; }
  if (event.target.id === 'recording-search') {
    event.preventDefault();
    const query = event.target.elements.query.value.trim();
    if (query) changeRecording(event.target.dataset.id, query, event.target.dataset.source === 'youtube');
    return;
  }
  if (event.target.id === 'link-form') { event.preventDefault(); await link.submit(); return; }
  if (event.target.id === "spotify-link-form") { event.preventDefault(); readSpotifyLink($("#spotify-url").value.trim()); return; }
  if (event.target.id !== "playlist-form") return;
  event.preventDefault();
  if (!storageReady) { toast(tr("Restart the app to reopen your library before making changes.")); return; }
  const name = $("#playlist-name").value.trim();
  if (!name) { $("#playlist-name").focus(); return; }
  const renameId = event.target.dataset.rename;
  const p = renameId ? library.playlists.find((item) => item.id === renameId) : { id: crypto.randomUUID(), name, trackIds: [] };
  if (!p) return;
  if (event.target.querySelector('[type=submit]').disabled) return;
  p.name = name;
  const details = playlistDetails({ cover: event.target.elements.cover.value, description: $('#playlist-description').value });
  if (details.cover) p.cover = details.cover; else delete p.cover;
  if (details.description) p.description = details.description; else delete p.description;
  if (!renameId) {
    if (pendingTrack && getTrack(pendingTrack)) { remember(getTrack(pendingTrack)); p.trackIds.push(pendingTrack); }
    library.playlists.unshift(p);
  }
  try {
    await saveLibrary();
    pendingTrack = null;
    closeDialog();
    navigate(`playlist:${p.id}`);
    toast(renameId ? tr("Playlist saved.") : tr("Playlist created. Make it yours."));
  } catch {}
});

$("#search").addEventListener("input", () => {
  if (page !== "search") navigationHistory.push(navigationSnapshot());
  query = $("#search").value.trim();
  searchData = catalogCache.get(query) || { tracks: [], albums: [], artists: [] };
  page = "search";
  ++requestId;
  remoteStatus = "loading";
  render();
  clearTimeout(searchTimer);
  if (query || searchCategory === 'navidrome') {
    if (searchCategory === 'youtube') searchTimer = setTimeout(() => loadCatalog(), 450);
    else if (catalogCache.has(query) && searchCategory !== 'navidrome') loadCatalog();
    else searchTimer = setTimeout(() => loadCatalog(), 160);
  }
});
view.addEventListener('input', event => {
  if (event.target.id === 'playlist-search') updatePlaylistSearch(event.target);
});
$("#search-form").addEventListener("submit", (event) => { event.preventDefault(); clearTimeout(searchTimer); if (query) loadCatalog(); });
$("#clear-search").addEventListener("click", () => { clearTimeout(searchTimer); ++requestId; query = ""; $("#search").value = ""; loadCatalog(); $("#search").focus(); });
$("#file-input").addEventListener("change", event => {
  const input = event.target;
  const files = [...input.files];
  const targetPlaylistId = input.dataset.playlistId || null;
  delete input.dataset.playlistId;
  input.value = "";
  if (!files.length) return;
  if (dialog.open && dialog.dataset.kind === 'import-source') closeDialog();
  importFiles(files, targetPlaylistId);
});
$("#file-input").addEventListener("cancel", event => { delete event.target.dataset.playlistId; });
$("#spotify-file-input").addEventListener("change", event => { const files = [...event.target.files]; event.target.value = ""; if (files.length) readSpotifyFiles(files); });
document.addEventListener("change", (event) => {
  let iconChange;
  if (event.target.name === 'app-icon' && event.target.checked) {
    iconChange = selectAppIcon(event.target.value).then(preferencesChanged);
  }
  if (iconChange) {
    const notice = dialog.querySelector('.app-icon-error');
    if (notice) notice.textContent = '';
    iconChange.catch(() => {
      const message = tr('Couldn’t change the app icon. Please try again.');
      const notice = dialog.open && dialog.querySelector('.app-icon-error');
      if (notice) notice.textContent = message;
      else toast(message);
    });
  }
  if (event.target.dataset.spotifySelected !== undefined && spotifyState) {
    const item = spotifyState.collections[Number(event.target.dataset.spotifySelected)];
    if (item) item.selected = event.target.checked;
    const start = dialog.querySelector('[data-action="spotify-start"]');
    if (start) start.disabled = !spotifyState.collections.some(collection => collection.selected !== false);
  }
  if (event.target.dataset.spotifyKind !== undefined && spotifyState) { const item = spotifyState.collections[Number(event.target.dataset.spotifyKind)]; if (item && ["playlist", "liked"].includes(event.target.value)) item.kind = event.target.value; }
  if (event.target.id === "sort") { sort = event.target.value; render(); }
  if (event.target.id === "release-filter") { releaseFilter = event.target.value; releaseLimit = 8; render(); }
  if (event.target.id === "release-sort") { releaseSort = event.target.value; render(); }
});

$("#volume").addEventListener("input", () => {
  audio.volume = Number($("#volume").value) / 100;
  audio.muted = false;
  updateVolume();
  if (nativeAudio) nativeAudio.command("volume", String(audio.volume));
});
$("#volume").addEventListener("change", () => { library.volume = audio.volume; saveLibrary().catch(() => {}); });
$("#seek").addEventListener("input", () => {
  seeking = true;
  setRange($("#seek"));
  const length = nativeAudio ? current?.duration || 0 : audio.duration;
  if (Number.isFinite(length)) $("#elapsed").textContent = formatTime(Number($("#seek").value) / 1000 * length);
});
$("#seek").addEventListener("change", () => {
  seeking = false;
  const length = nativeAudio ? current?.duration || 0 : audio.duration;
  if (!Number.isFinite(length) || !length) return;
  seekPlayback(Number($("#seek").value) / 1000 * length);
});

if (listening) {
  const sample = () => listening.sample(library.cloud?.active, current, audio.currentTime, !audio.paused);
  for (const type of ['play', 'pause', 'timeupdate']) audio.addEventListener(type, sample);
  for (const type of ['error', 'ended']) audio.addEventListener(type, listening.reset);
  window.addEventListener('pagehide', listening.reset);
}
// Also refresh across midnight, or on returning from Android background playback.
let lastStatsHTML;
let statsDate = new Date().toDateString();
function refreshStats() {
  if (document.hidden) return;
  const today = new Date().toDateString();
  if (today !== statsDate) {
    if (listening) pruneStats(localStorage);
    statsDate = today;
  }
  if (isStatsPage() && !account.locked && !view.contains(document.activeElement)) {
    const html = renderStats();
    if (html !== lastStatsHTML) {
      lastStatsHTML = html;
      view.innerHTML = html;
      fillStatsPortraits(view);
    }
  }
}
setInterval(refreshStats, 15000);
document.addEventListener('visibilitychange', refreshStats);
audio.addEventListener("play", () => { playing = true; updatePlayIcons(); });
audio.addEventListener("pause", () => { savePosition(true); playing = false; updatePlayIcons(); });
audio.addEventListener('loadedmetadata', () => {
  if (!current || restoredTime !== null || audio.entry !== current.queueKey) return;
  if (Number.isFinite(audio.duration)) current.duration = audio.duration;
  if (resumeSeek !== null) {
    const offset = resumeSeek;
    resumeSeek = null;
    if (!current.duration || offset < current.duration) audio.currentTime = offset;
  }
  updateProgress();
});
audio.addEventListener('timeupdate', () => {
  if (restoredTime !== null || resumeSeek !== null) return;
  updateProgress(); savePosition(); primeNextTrack();
});
audio.addEventListener("ended", () => step(1, true));
window.addEventListener('offline', clearPreload);
audio.addEventListener('trackchange', event => {
  if (loading) return;
  const index = queue.findIndex(t => t.queueKey === event.key);
  if (index < 0) return;
  ++playTicket;
  nextPreload = null;
  queueIndex = index; current = queue[index];
  recordRecent(current); mediaMetadata(); updatePlayer(); primeNextTrack();
});
audio.addEventListener("error", () => {
  if (!current || !audio.src) return;
  if (loading && desktop && current.source === 'youtube') return; // playAt owns startup recovery.
  if (audio instanceof BrowserPlayer && audio.entry !== current.queueKey) return;
  clearPreload();
  playing = loading = false;
  updatePlayIcons();
  const message = audio instanceof BrowserPlayer ? playbackErrorMessage(audio.error) :
    audio.error?.message || (current.source === "local" ? tr("This file couldn’t play. Your device may not support its format.") : tr("This stream is unavailable. Try another song or check your connection."));
  toast(message, 6500);
});

document.addEventListener("keydown", (event) => {
  const editing = /INPUT|TEXTAREA|SELECT/.test(event.target.tagName) || event.target.isContentEditable;
  if (event.key === 'Escape' && lyricsView.isOpen()) return;
  if (event.key === "Escape" && !dialog.open) {
    if (!$("#queue-panel").classList.contains("hidden")) showQueue(false);
    else document.body.classList.remove("player-expanded");
  }
  if (editing || dialog.open || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === "/") { event.preventDefault(); navigate("search"); }
  if (event.code === "Space" && !event.target.closest("button")) { event.preventDefault(); togglePlayback(); }
  if (event.key.toLowerCase() === "m") actions.mute();
});

dialog.addEventListener("click", (event) => { if (event.target === dialog && !account.locked) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
document.addEventListener("error", (event) => {
  if (!event.target.matches?.('img[data-cover]')) return;
  const tile = event.target.closest('.cover-tile');
  if (tile) { tile.textContent = '♪'; return; }
  const cover = event.target.closest('[data-cover-album]');
  if (cover) {
    const id = cover.dataset.coverAlbum;
    const album = albums.get(id);
    if (album) album.artwork = '';
    cover.innerHTML = coverCollage(album);
    ensureAlbum(id).then(full => { full.artwork = ''; if (cover.isConnected) cover.innerHTML = coverCollage(full); }).catch(() => {});
  } else { const parent = event.target.parentElement; parent.innerHTML = icon('music'); parent.classList.add('art-placeholder'); }
}, true);
let dragDepth = 0;
document.addEventListener("dragenter", (event) => { if (isFileDrag(event.dataTransfer)) { event.preventDefault(); dragDepth++; $("#drop-overlay").classList.remove("hidden"); } });
document.addEventListener("dragover", (event) => { if (isFileDrag(event.dataTransfer)) event.preventDefault(); });
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("#drop-overlay").classList.add("hidden"); } });
document.addEventListener("drop", (event) => { event.preventDefault(); dragDepth = 0; $("#drop-overlay").classList.add("hidden"); if (event.dataTransfer?.files.length) importFiles(event.dataTransfer.files); });
$('#queue-content').addEventListener('dragstart', event => {
  const row = event.target.closest('[data-queue-key]');
  if (!row) return;
  draggedQueueKey = row.dataset.queueKey;
  event.dataTransfer.setData('application/x-undertone-queue', draggedQueueKey);
  event.dataTransfer.effectAllowed = 'move'; row.classList.add('dragging');
});
$('#queue-content').addEventListener('dragover', event => {
  const row = event.target.closest('[data-queue-key]');
  if (!row || !draggedQueueKey) return;
  event.preventDefault(); event.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'));
  row.classList.add('drop-target');
});
$('#queue-content').addEventListener('drop', event => {
  const row = event.target.closest('[data-queue-key]');
  if (!row || !draggedQueueKey) return;
  event.preventDefault(); event.stopPropagation();
  const from = queue.findIndex(t => t.queueKey === draggedQueueKey);
  const to = queue.findIndex(t => t.queueKey === row.dataset.queueKey);
  draggedQueueKey = ''; reorderQueue(from, to);
});
document.addEventListener('dragend', () => { draggedQueueKey = ''; document.querySelectorAll('.dragging,.drop-target').forEach(node => node.classList.remove('dragging', 'drop-target')); });
document.querySelector(".brand").addEventListener("click", (event) => { event.preventDefault(); navigate("discover"); });

if ("mediaSession" in navigator && !nativeAudio) {
  const handlers = { play: () => { if (audio.paused) togglePlayback(); }, pause: () => audio.pause(), previoustrack: () => step(-1), nexttrack: () => step(1), seekto: (details) => { if (Number.isFinite(details.seekTime)) audio.currentTime = details.seekTime; } };
  for (const [action, handler] of Object.entries(handlers)) { try { navigator.mediaSession.setActionHandler(action, handler); } catch {} }
}

if (nativeAudio) {
  let lastSnapshot;
  setInterval(() => {
    if (document.hidden || !queue.length || restoredTime !== null) return;
    try {
      const snapshot = nativeAudio.state();
      if (snapshot === lastSnapshot) return;
      lastSnapshot = snapshot;
      const state = JSON.parse(snapshot);
      if (state.session && state.session !== queueSession) return;
      if (state.orderRevision !== lastOrderRevision) {
        lastOrderRevision = state.orderRevision;
        shuffleOrder = state.shuffle ? JSON.parse(nativeAudio.shuffleOrder()) : [];
        renderQueue();
      }
      if (state.eqError && !eqError) toast(tr('Equalizer unavailable on this output.'));
      eqError = state.eqError;
      nativeLevel = state.wave?.length ? state.wave : state.level ?? 0;
      if (state.upcoming !== nativeUpcoming) { nativeUpcoming = state.upcoming; updateStage(); }
      if (state.error && state.error !== lastNativeError) { lastNativeError = state.error; toast(state.error, 6500); }
      if (!state.error) lastNativeError = "";
      const index = state.key && queue[state.index]?.queueKey !== state.key
        ? queue.findIndex(t => t.queueKey === state.key)
        : state.index;
      if (index >= 0 && queue[index] && (queueIndex !== index || current?.queueKey !== queue[index].queueKey)) {
        queueIndex = index;
        current = queue[queueIndex];
        updatePlayer();
      }
      if (playing !== !!state.playing || loading !== !!state.loading) { playing = !!state.playing; loading = !!state.loading; updatePlayIcons(); }
      const signature = `${state.session}:${state.serial}:${state.key || index}`;
      if (state.playing && current && signature !== lastNativeTrack) { lastNativeTrack = signature; recordRecent(current, state.playedAt || undefined); }
      else if (state.playing && current && state.playedAt && markPlaylistPlayed(current.playlistId, state.playedAt)) saveLibrary().catch(() => {});
      if (typeof state.shuffle === "boolean" && (shuffle !== state.shuffle || repeat !== state.repeat)) { shuffle = state.shuffle; repeat = state.repeat; updateModes(); }
      if (state.duration > 0 && current) current.duration = state.duration;
      const age = state.playing && state.sampledAt ? Math.min(550, Math.max(0, Date.now() - state.sampledAt)) : 0;
      updateProgress(state.position || 0, state.duration || current?.duration || 0, age);
    } catch (error) { console.error(error); }
  }, 250);
}

if (deviceStorage) {
  try { server = manualServer = (await musicRequest('navidrome', {}))?.server || ''; } catch { /* Optional server. */ }
}
try { await loadLibrary(); }
catch (error) { console.error(error); toast(tr("Your saved library could not be opened. It has been left untouched. Restart the app before saving changes."), 10000); }
if (storageReady && (desktop || nativeAudio)) warmPlaybackSession();
if (storageReady) await account.start();
else account.open();
if (spotifyJob && storageReady) {
  const openImportProgress = () => {
    openSpotifyImport();
    spotifyJob.refresh();
  };
  if (desktop) {
    window.undertoneOpenSpotifyImport = async () => {
      if (await native.invoke('consume_spotify_import_intent')) openImportProgress();
    };
    window.undertoneOpenSpotifyImport().catch(console.error);
  } else {
    window.undertoneOpenSpotifyImport = openImportProgress;
    if (window.UndertoneDevice?.consumeSpotifyImportIntent()) openImportProgress();
  }
  spotifyJob.refresh();
  downloadJob.refresh();
  document.addEventListener('visibilitychange', () => { spotifyJob.refresh(); downloadJob.refresh(); });
  window.addEventListener('focus', () => { spotifyJob.refresh(); downloadJob.refresh(); });
}
if (nativeAudio && !account.locked) {
  try {
    const restored = JSON.parse(nativeAudio.queue());
    if (restored.owner === library.cloud?.active && Array.isArray(restored.tracks) && restored.tracks.length) {
      restoredTime = null;
      queue = queueEntries(restored.tracks);
      queueSession = restored.session || '';
      queue.forEach((track) => tracks.set(track.id, track));
      queueIndex = restored.index;
      current = queue[queueIndex] || null;
      updatePlayer();
    }
  } catch (error) { console.error(error); }
}
if (storageReady) restorePlayer();
translateStatic(document);
updateModes();
updateVolume();
render();
loadCatalog();

updates?.start(existingLibrary);
