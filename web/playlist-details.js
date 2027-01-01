// A cover travels with playlist metadata. Keep it small and never accept a
// remote URL, a local file path or a raw upload from a synced library.
export const descriptionLimit = 300;
const maxCoverLength = 64 * 1024;
export function playlistImage(value) {
  return typeof value === 'string' && value.length <= maxCoverLength &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : '';
}

export function playlistDetails(playlist) {
  const cover = playlistImage(playlist.cover);
  const description = typeof playlist.description === 'string' ? playlist.description.trim().slice(0, descriptionLimit) : '';
  return { ...(cover && { cover }), ...(description && { description }) };
}

export async function makePlaylistImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 15 * 1024 * 1024) return '';
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight, side = Math.min(w, h);
    if (!side) return '';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    // Re-encoding strips EXIF (including location) and flattens transparency.
    for (const [size, quality] of [[384, .84], [320, .75], [224, .68]]) {
      canvas.width = canvas.height = Math.min(side, size);
      ctx.fillStyle = '#171a22';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      const cover = playlistImage(canvas.toDataURL('image/jpeg', quality));
      if (cover) return cover;
    }
    return '';
  } finally {
    URL.revokeObjectURL(image.src);
  }
}
