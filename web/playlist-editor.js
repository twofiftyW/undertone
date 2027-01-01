import { escapeHTML as h } from './core.js';
import { tr } from './i18n.js';
import { descriptionLimit, makePlaylistImage, playlistDetails } from './playlist-details.js';

export function playlistForm(playlist) {
  const { description = '', cover = '' } = playlistDetails(playlist || {});
  return `<form id="playlist-form" data-rename="${h(playlist?.id || '')}">
    <div class="playlist-photo-row">
      <button type="button" class="collection-cover" id="playlist-preview" aria-label="${h(tr('Edit cover'))}"></button>
      <div>
        <input type="file" id="playlist-image" accept="image/jpeg,image/png,image/webp" hidden>
        <input type="hidden" name="cover" value="${cover}">
        <button type="button" class="secondary-btn" id="playlist-choose"></button>
        <button type="button" id="playlist-remove">${h(tr('Remove cover'))}</button>
        <small>JPG · PNG · WebP · 15 MB</small>
      </div>
    </div>
    <p id="playlist-image-error" role="alert" hidden></p>
    <label class="dialog-field" for="playlist-name">${h(tr('PLAYLIST NAME'))}</label>
    <input class="dialog-input" id="playlist-name" maxlength="80" required value="${h(playlist?.name || '')}" placeholder="${h(tr('Something for the late nights'))}">
    <label class="dialog-field" for="playlist-description">${h(tr('Description'))}</label>
    <textarea class="dialog-input" id="playlist-description" maxlength="${descriptionLimit}" rows="3" placeholder="${h(tr('Add an optional description'))}">${h(description)}</textarea>
    <div class="dialog-buttons">
      <button type="button" class="secondary-btn" data-action="close-dialog">${h(tr('Cancel'))}</button>
      <button class="primary-btn" type="submit">${h(tr(playlist ? 'Save changes' : 'Create playlist'))}</button>
    </div>
  </form>`;
}

// Keep the preview in the form until Save. Cancelling never changes the library.
export function bindPlaylistForm(form, renderCover) {
  const cover = form.elements.cover;
  const preview = form.querySelector('#playlist-preview');
  const picker = form.querySelector('#playlist-image');
  const choose = form.querySelector('#playlist-choose');
  const remove = form.querySelector('#playlist-remove');
  const error = form.querySelector('#playlist-image-error');
  const save = form.querySelector('[type=submit]');
  function update(value) {
    cover.value = value;
    preview.innerHTML = renderCover(value);
    choose.textContent = tr(value ? 'Change cover' : 'Choose cover');
    remove.hidden = !value;
    error.hidden = true;
  }
  update(cover.value);
  preview.onclick = choose.onclick = () => picker.click();
  remove.onclick = () => update('');
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    preview.disabled = choose.disabled = remove.disabled = save.disabled = true;
    try {
      const next = await makePlaylistImage(file).catch(() => '');
      if (next) update(next);
      else {
        error.textContent = tr('Choose a valid JPG, PNG or WebP up to 15 MB.');
        error.hidden = false;
      }
    } finally {
      preview.disabled = choose.disabled = remove.disabled = save.disabled = false;
    }
  };
}
