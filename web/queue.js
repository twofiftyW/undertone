import { escapeHTML as h, formatTime } from './core.js';
import { countLabel, tr } from './i18n.js';

// Keep original indices for playback/removal, even for multiple copies of a song.
export function playbackIndices(queue, keys) {
  const indices = new Map(queue.map((track, i) => [track.queueKey, i]));
  const order = [];
  for (const key of keys || []) {
    if (!indices.has(key)) continue;
    order.push(indices.get(key));
    indices.delete(key);
  }
  return order.concat([...indices.values()]);
}

export function queueSections(order, index) {
  const position = order.indexOf(index);
  return { earlier: order.slice(0, Math.max(0, position)).reverse(), next: order.slice(position + 1) };
}

export function queueMarkup({ queue, index, order, earlier, editing, limit, shuffle, repeat, mobile, playing, art, icon }) {
  const sections = queueSections(order, index);
  const rows = earlier ? sections.earlier : sections.next;
  const current = queue[index];
  const credits = track => `<span class="q-cover art-placeholder">${art(track)}</span>
    <span class="q-credits"><strong dir="auto">${h(track.title)}</strong><small dir="auto">${h(track.artist)}</small></span>`;
  const mode = [shuffle && tr('Shuffle'), repeat !== 'off' && tr(repeat === 'one' ? 'Repeat one' : 'Repeat all')].filter(Boolean).join(' · ');
  const seconds = rows.reduce((total, i) => total + (Number(queue[i].duration) || 0), 0);
  const summary = [countLabel(rows.length), seconds > 0 && tr('{minutes} min', { minutes: Math.ceil(seconds / 60) })].filter(Boolean).join(' · ');
  function row(i, position) {
    const track = queue[i];
    const control = (action, symbol, label, attrs = '') => {
      const text = h(tr(label, { title: track.title }));
      return `<button class="icon-btn" data-action="${action}" data-index="${i}" title="${text}" aria-label="${text}" ${attrs}>${icon(symbol)}</button>`;
    };
    return `<div class="queue-item" data-queue-key="${h(track.queueKey)}" draggable="${!mobile}">
      <button class="q-song" data-action="queue-play" data-index="${i}">
        <span class="q-number">${position + 1}</span>${credits(track)}
        ${!editing && track.duration ? `<span class="q-duration">${formatTime(track.duration)}</span>` : ''}
      </button>
      ${editing ? `${control('queue-move', 'up', 'Move {title} up', `data-direction="-1" ${position === 0 ? 'disabled' : ''}`)}
        ${control('queue-move', 'down', 'Move {title} down', `data-direction="1" ${position === rows.length - 1 ? 'disabled' : ''}`)}` :
        earlier || position > 0 ? control('queue-next', 'queue', 'Play {title} next') : ''}
      ${control('queue-remove', 'close', 'Remove {title} from queue')}
    </div>`;
  }
  const tab = (label, key, selected) => `<button data-action="queue-tab" data-section="${key}" aria-pressed="${selected}">${tr(label)} <span>${sections[key].length}</span></button>`;
  const empty = earlier ? tr('No earlier songs in this queue.') : current ? tr('Nothing up next') : tr('Your queue is empty');
  return `${current ? `<div class="q-current">
      <button class="q-song" data-action="expand" title="${tr('Expand now playing')}">${credits(current)}</button>
      <span class="q-label">${tr('Now playing')}${mode ? ' · ' + mode : ''}</span>
      <button class="q-toggle" data-action="play-pause" aria-label="${tr(playing ? 'Pause' : 'Play')}">${icon(playing ? 'pause' : 'play')}</button>
    </div>
    <div class="q-tabs">${tab('Up next', 'next', !earlier)}${tab('Earlier', 'earlier', earlier)}</div>` : ''}
    ${rows.length ? `<div class="q-toolbar"><span>${summary}</span>
      ${rows.length > 1 ? `<button data-action="queue-edit" aria-pressed="${editing}">${icon(editing ? 'check' : 'edit')}${tr(editing ? 'Done' : 'Reorder')}</button>` : ''}</div>` : ''}
    <div class="q-list" tabindex="0" aria-label="${tr(earlier ? 'Earlier' : 'Up next')}">
      ${rows.length ? rows.slice(0, limit).map(row).join('') : `<div class="q-empty">${icon('queue')}<strong>${empty}</strong>${earlier ? '' : `<span>${tr('Use Add songs to choose what plays next.')}</span>`}</div>`}
      ${rows.length > limit ? `<button class="q-more" data-action="queue-more">${tr('Show more')}</button>` : ''}
    </div>`;
}
