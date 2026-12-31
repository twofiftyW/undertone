// Device-local only. Resolve IDs against this account's library, never saved URLs.
export function resumeSelection(library, bookmark) {
  const id = bookmark?.id || library.recent[0];
  const track = library.tracks[id];
  if (!track?.id || track.source === 'unmatched') return null;
  const list = library.playlists.find(p => p.id === bookmark?.playlistId);
  const ids = list?.trackIds || (bookmark?.playlistId === '@liked' ? library.liked : []);
  const tracks = ids.map(key => library.tracks[key]).filter(t => t && t.source !== 'unmatched');
  const index = tracks.findIndex(t => t.id === id);
  const duration = Number(bookmark?.duration) || track.duration;
  const time = bookmark?.time;
  const position = Number.isFinite(time) && time > 0 && (!duration || time < duration - .5) ? time : 0;
  return { tracks: index < 0 ? [track] : tracks, index: Math.max(0,index), position, duration,
    playlistId: index < 0 ? null : bookmark?.playlistId };
}
