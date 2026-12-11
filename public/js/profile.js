import { api, withBusy } from './api.js';
import { toast, openModal, closeModal } from './ui.js';
import { state, updateShell } from './state.js';

export function openProfile() {
  const user = state.user;
  if (!user) return;

  const dialog = openModal({
    title: 'Профиль',
    subtitle: 'Логин изменить нельзя, а пароль — можно в любой момент.',
    content: `
      <div class="profile-summary">
        <div class="profile-row"><span class="muted">Имя</span><strong>${user.name}</strong></div>
        <div class="profile-row"><span class="muted">Логин</span><strong>${user.login}</strong></div>
        <div class="profile-row"><span class="muted">Роль</span><strong>${
          user.role === 'admin' ? 'администратор' : 'участник'
        }</strong></div>
      </div>
      <form class="form" id="password-form">
        <h3>Сменить пароль</h3>
        <label class="field">
          <span>Текущий пароль</span>
          <input name="currentPassword" type="password" autocomplete="current-password" required maxlength="200">
        </label>
        <label class="field">
          <span>Новый пароль</span>
          <input name="newPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="200" placeholder="Минимум 6 символов">
        </label>
        <label class="field">
          <span>Повторите новый пароль</span>
          <input name="repeatPassword" type="password" autocomplete="new-password" required minlength="6" maxlength="200">
        </label>
        <p class="hint">После смены пароля остальные устройства будут разлогинены.</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Закрыть</button>
          <button type="submit" class="btn btn-primary">Сохранить пароль</button>
        </div>
      </form>`,
  });

  const form = dialog.querySelector('#password-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const currentPassword = String(data.get('currentPassword') || '');
    const newPassword = String(data.get('newPassword') || '');
    const repeatPassword = String(data.get('repeatPassword') || '');

    if (newPassword !== repeatPassword) {
      toast('Новые пароли не совпадают', 'error');
      return;
    }

    const submit = form.querySelector('button[type="submit"]');
    await withBusy(submit, async () => {
      try {
        await api('/api/me/password', {
          method: 'POST',
          body: { currentPassword, newPassword },
        });
        closeModal();
        toast('Пароль изменён. Остальные сессии завершены.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  const firstInput = dialog.querySelector('input[name="currentPassword"]');
  if (firstInput) setTimeout(() => firstInput.focus(), 80);
}

export function bindProfileButton() {
  const button = document.getElementById('btn-profile');
  if (!button) return;
  button.addEventListener('click', () => {
    if (state.user) updateShell();
    openProfile();
  });
}
