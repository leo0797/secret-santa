export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });

export function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

export function membersWord(count) {
  return plural(count, 'участник', 'участника', 'участников');
}

export function initials(name) {
  const parts = String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function avatarHue(name) {
  let hash = 0;
  for (const character of String(name || '')) {
    hash = (hash * 31 + character.charCodeAt(0)) % 360;
  }
  return hash;
}

export function avatarStyle(name) {
  return `style="--avatar-hue:${avatarHue(name)}"`;
}

/**
 * Экранирует текст и превращает ссылки в кликабельные, не доверяя
 * пользовательскому вводу. Разрешены только http(s)-адреса.
 */
export function linkify(value) {
  const text = String(value || '');
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g, (match) => {
    const clean = match.replace(/[.,;:!?)]+$/, '');
    const tail = match.slice(clean.length);
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer nofollow">${clean}</a>${tail}`;
  });
}

export function wishlistList(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return `<ul class="wishlist-view">${items
    .map((item) => `<li>${linkify(item)}</li>`)
    .join('')}</ul>`;
}

export function wishlistRow(value = '', index = 0) {
  return `
    <div class="wishlist-row">
      <input name="wishlist" maxlength="300" value="${esc(value)}" placeholder="Пункт ${index + 1}: подарок или ссылка">
      <button type="button" class="icon-btn icon-btn-danger" data-remove-wishlist title="Удалить пункт" aria-label="Удалить пункт">✕</button>
    </div>`;
}

export function wishlistEditor(items = []) {
  const list = Array.isArray(items) ? items.slice(0, 5) : [];
  if (list.length === 0) list.push('');
  return `
    <div class="wishlist-editor" id="wishlist-editor">
      <span class="field-label">Вишлист <em>до 5 пунктов</em></span>
      <div class="wishlist-rows">${list.map((item, index) => wishlistRow(item, index)).join('')}</div>
      <button type="button" class="btn btn-ghost btn-sm" id="btn-add-wishlist" ${
        list.length >= 5 ? 'hidden' : ''
      }>＋ Добавить пункт</button>
    </div>`;
}

export function bindWishlistEditor() {
  const editor = document.getElementById('wishlist-editor');
  if (!editor) return;
  const rows = editor.querySelector('.wishlist-rows');
  const addButton = editor.querySelector('#btn-add-wishlist');

  const refresh = () => {
    const count = rows.querySelectorAll('.wishlist-row').length;
    if (addButton) addButton.hidden = count >= 5;
    rows.querySelectorAll('.wishlist-row').forEach((row, index) => {
      const input = row.querySelector('input');
      if (input) input.placeholder = `Пункт ${index + 1}: подарок или ссылка`;
    });
  };

  if (addButton) {
    addButton.addEventListener('click', () => {
      if (rows.querySelectorAll('.wishlist-row').length >= 5) return;
      rows.insertAdjacentHTML(
        'beforeend',
        wishlistRow('', rows.querySelectorAll('.wishlist-row').length),
      );
      refresh();
      const inputs = rows.querySelectorAll('input');
      if (inputs.length) inputs[inputs.length - 1].focus();
    });
  }

  rows.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-wishlist]');
    if (!button) return;
    const row = button.closest('.wishlist-row');
    if (row) row.remove();
    if (rows.querySelectorAll('.wishlist-row').length === 0) {
      rows.insertAdjacentHTML('beforeend', wishlistRow('', 0));
    }
    refresh();
  });

  refresh();
}

export function readWishlist() {
  return Array.from(document.querySelectorAll('#wishlist-editor input[name="wishlist"]'))
    .map((input) => input.value.trim())
    .filter(Boolean)
    .slice(0, 5);
}

export function sumUnread(items) {
  return (items || []).reduce((sum, item) => sum + (Number(item.unread) || 0), 0);
}
