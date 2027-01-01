// Bundle notes with each version so updates can be read offline. Keep the keys
// aligned with the native versions, not the latest release on GitHub.
export const releaseNotes = {
  '0.2.4-beta': [
    {
      title: 'Choose where lyrics come from',
      text: 'Open Settings → Playback → Lyrics settings. Turn off Automatic, then use the arrows to choose which service to try first, second and last.',
    },
    {
      title: 'Download all skips Navidrome',
      text: 'Downloading a playlist or your liked songs won’t save extra copies of Navidrome tracks. You can still download them one at a time.',
    },
    {
      title: 'Automatic retries on desktop',
      text: 'If Monochrome’s verification fails, Undertone tries again twice. You don’t have to press Retry.',
    },
  ],
};

const hiddenKey = 'undertone.changelog.hidden';
const seenKey = version => `undertone.changelog.seen.${version}`;

export function changelog(storage) {
  return {
    get hidden() { return storage.getItem(hiddenKey) === 'true'; },
    set hidden(value) { storage.setItem(hiddenKey, String(value)); },
    pending(version, existingLibrary) {
      if (!releaseNotes[version] || storage.getItem(seenKey(version))) return false;
      // Versions before 0.2.4 didn't record an installed version. A library
      // present before account startup distinguishes upgrades from new installs.
      if (existingLibrary && !this.hidden) return true;
      this.markSeen(version);
      return false;
    },
    markSeen(version) { storage.setItem(seenKey(version), '1'); },
  };
}
