// Publish the first useful source as soon as it arrives. Keep the final order
// independent of network timing, with private recordings first.
export async function searchSources(request, query, force, connected, valid, preview) {
  let catalog = { tracks: [], albums: [], artists: [] }, privateTracks = [], extra = [];
  let serverFailed = false;
  function combined() {
    const tracks = [...privateTracks, ...extra, ...catalog.tracks];
    const notice = serverFailed ? 'Navidrome unavailable. Showing catalog results.' :
      extra.length ? 'No clear Monochrome song match. YouTube recordings added.' : catalog.notice;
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
    catch (error) { catalog = { ...catalog, notice: String(error.message || error), needsFallback: true }; }
    if (!valid()) return;
    if (connected || catalog.needsFallback) show();
    if (!catalog.needsFallback) return;
    try { extra = (await request('fallback', { query, force, artists: catalog.artists })).tracks; }
    catch { /* Keep the catalog and any local server results. */ }
  }
  await Promise.all([personal(), publicCatalog()]);
  return combined();
}
