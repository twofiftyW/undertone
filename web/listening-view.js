import { statsCredit } from './stats-portraits.js';
import { weeks, readStats, summarize } from './listening.js';
import { appLanguage, tr } from './i18n.js';

export function listeningView({ page, owner, nativeAudio, h, art, icon, getTrack = () => null }) {
  const dates = weeks();
  const rows = !owner ? [] : nativeAudio ? JSON.parse(nativeAudio.listeningStats(owner)) : readStats(localStorage, owner, dates);
  const credits = rows.map(row => ({ ...row, ...statsCredit(row, getTrack) }));
  const history = dates.map(week => summarize(credits, week));
  const selected = history.find(w => page === 'stats:' + w.key) || history[0];
  const current = selected === history[0];
  const locale = appLanguage();
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const number = new Intl.NumberFormat(locale);
  const range = ({start, end}, full = false) => {
    const format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: full || start.getFullYear() !== end.getFullYear() ? 'numeric' : undefined });
    return format.formatRange ? format.formatRange(start, end) : format.format(start) + ' – ' + format.format(end);
  };
  const minutes = ms => ms && ms < 60000 ? '&lt;1' : number.format(Math.floor(ms / 60000));
  const duration = ms => `${minutes(ms)} ${tr('min')}`;
  const cover = (item, artist = false) => {
    if (artist && item) {
      const initials = item.name.split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase();
      return `<span class="ls-art ls-round" aria-hidden="true" data-stats-artist="${h(item.name)}" data-artist-id="${h(item.artistId || '')}" data-portrait="${h(item.artwork || '')}" data-catalog="${item.catalogArtist ? '1' : ''}">${h(initials)}</span>`;
    }
    // Daily rows intentionally have no private image URL. Older weeks may
    // outlive the track in the recent list, but still have its Subsonic ID.
    const id = /^navidrome:([a-zA-Z0-9_-]{1,96})$/.exec(item?.id || '')?.[1];
    const song = id ? { source: 'navidrome', remoteId: id, coverId: getTrack(item.id)?.coverId } : item;
    return `<span class="ls-art ${artist ? 'ls-round' : ''}">${id || song?.artwork ? art(song) : icon(artist ? 'performer' : 'music')}</span>`;
  };
  const winner = (item, artist) => `<article class="ls-winner">
    <small>${artist ? tr('Top artist') : tr('Top song')}</small>
    <strong>${item ? h(artist ? item.name : item.title) : tr(artist ? 'No top artist yet' : 'No top song yet')}</strong>
    <span>${item ? (artist ? duration(item.ms) : h(item.artist)) : tr('No listening data')}</span>${cover(item, artist)}</article>`;
  const max = Math.max(1, ...selected.daily);
  const bars = selected.daily.map((ms, i) => {
    const label = weekday.format(selected.days[i]);
    return `<span data-label="${label}" title="${label} · ${duration(ms)}" aria-label="${label} · ${duration(ms)}"><i style="height:${Math.round(100*ms/max)}%"></i></span>`;
  }).join('');
  const ranking = (items, artist) => !items.length ? '' : `<section class="ls-ranked"><h2>${artist ? tr('Top artists') : tr('Top songs')}</h2>
    <ol>${items.slice(0,5).map((item, i) => `<li><b>${i+1}</b>${cover(item, artist)}<div><strong>${h(artist ? item.name : item.title)}</strong>${artist ? '' : `<small>${h(item.artist)}</small>`}</div><span>${duration(item.ms)}</span></li>`).join('')}</ol></section>`;
  const links = history.filter(w => w !== selected).map(week => `<button data-view="${week === history[0] ? 'stats' : 'stats:'+week.key}">
    ${cover(week.songs[0])}<div><strong>${week === history[0] ? tr('This week') : range(week)}</strong>
    <small>${week.ms ? duration(week.ms) + ' · ' + h(week.songs[0].title) : tr('No listening data')}</small></div>${icon('week-next')}</button>`).join('');
  return `<section class="ls-page">
    <div class="ls-title"><h1>${tr('Listening stats')}</h1>${current ? '' : `<button class="secondary-btn" data-view="stats">${tr('This week')}</button>`}</div>
    <div class="ls-date"><h2>${current ? tr('This week') : range(selected,true)}</h2>${current ? `<span>${range(selected,true)}</span>` : ''}</div>
    <div class="ls-overview"><article class="ls-time"><small>${tr('Minutes listened')}</small><strong>${minutes(selected.ms)}</strong><div class="ls-bars">${bars}</div></article>
      ${winner(selected.songs[0],false)}${winner(selected.artists[0],true)}</div>
    <div class="ls-lists">${ranking(selected.songs,false)}${ranking(selected.artists,true)}</div>
    <div class="ls-history"><h2>${current ? tr('Past weeks') : tr('Other weeks')}</h2>${links}</div>
    <p>${tr('Ranked by listening time on this device. Each week is kept for one calendar month after it ends.')}</p>
  </section>`;
}
