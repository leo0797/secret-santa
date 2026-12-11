import { esc } from './utils.js';
import { toasts, modalRoot } from './state.js';

export function toast(message, type = 'info', duration = 4500) {
  const element = document.createElement('div');
  element.className = `toast toast-${type}`;
  const icons = { success: '✓', error: '!', info: '❄' };
  element.innerHTML = `<span class="toast-icon">${icons[type] || '❄'}</span><span class="toast-text">${esc(
    message,
  )}</span>`;
  toasts.appendChild(element);
  requestAnimationFrame(() => element.classList.add('show'));
  setTimeout(() => {
    element.classList.remove('show');
    setTimeout(() => element.remove(), 300);
  }, duration);
}

export async function copyText(value, message) {
  const code = String(value || '');
  try {
    await navigator.clipboard.writeText(code);
  } catch {
    const helper = document.createElement('textarea');
    helper.value = code;
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    try {
      document.execCommand('copy');
    } catch {
      /* ignore */
    }
    helper.remove();
  }
  toast(message || `Код ${code} скопирован`, 'success', 3000);
}

let activeModal = null;

export function openModal({ title, subtitle = '', content = '', wide = false, onClose = null }) {
  closeModal();
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-backdrop>
      <div class="modal card ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button class="modal-close" data-close aria-label="Закрыть">✕</button>
        <div class="modal-head">
          <h2 id="modal-title">${esc(title)}</h2>
          ${subtitle ? `<p class="muted">${esc(subtitle)}</p>` : ''}
        </div>
        <div class="modal-body">${content}</div>
      </div>
    </div>`;

  const backdrop = modalRoot.querySelector('.modal-backdrop');
  const dialog = modalRoot.querySelector('.modal');

  const close = () => closeModal();
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close();
  });
  backdrop.querySelectorAll('[data-close]').forEach((button) => {
    button.addEventListener('click', close);
  });

  activeModal = { backdrop, onClose };
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => backdrop.classList.add('is-open'));

  const focusTarget = dialog.querySelector('input, textarea, select, button:not(.modal-close)');
  if (focusTarget) setTimeout(() => focusTarget.focus(), 60);

  return dialog;
}

export function closeModal() {
  if (!activeModal) return;
  const { backdrop, onClose } = activeModal;
  activeModal = null;
  document.body.classList.remove('modal-open');
  backdrop.classList.remove('is-open');
  setTimeout(() => {
    if (!activeModal) modalRoot.innerHTML = '';
  }, 180);
  if (onClose) onClose();
}

export function confirmDialog({ title, message, confirmText = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(value);
    };

    const dialog = openModal({
      title,
      content: `
        <p class="modal-text">${esc(message)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="confirm-no">Отмена</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-yes">${esc(
            confirmText,
          )}</button>
        </div>`,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
    });

    dialog.querySelector('#confirm-no').addEventListener('click', () => finish(false));
    dialog.querySelector('#confirm-yes').addEventListener('click', () => finish(true));
  });
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeModal) closeModal();
});
