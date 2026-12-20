// Publish the first useful source as soon as it arrives. Keep the final order
// independent of network timing, with private recordings first.
export async function searchSources(request, query, force, connected, valid, preview) {
  let catalog = { tracks: [], albums: [], artists: [] }, privateTracks = [];
  let serverFailed = false;
  function combined() {
    const tracks = [...privateTracks, ...catalog.tracks];
    const notice = serverFailed ? 'Navidrome unavailable. Showing catalog results.' :
      catalog.notice;
    return { ...catalog, tracks, notice, transient: serverFailed || !!catalog.notice };
  }
  function show() {
    if (valid() && (catalog.tracks.length || catalog.artists.length || catalog.albums.length || privateTracks.length)) {
      preview(combined());
    }
  }
  async function personal() {
    if (!connected) return;
    try { privateTracks = (await request('navidrome', { search: true, query })).tracks; }
    catch { serverFailed = true; }
    if (privateTracks.length) show();
  }
  async function publicCatalog() {
    try { catalog = await request('search', { query, force, catalogOnly: true }); }
    catch (error) { catalog = { ...catalog, notice: String(error.message || error) }; }
    if (connected) show();
  }
  await Promise.all([personal(), publicCatalog()]);
  return combined();
}
