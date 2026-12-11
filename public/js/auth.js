import { api, withBusy } from './api.js';
import { toast } from './ui.js';
import { esc } from './utils.js';
import { state, updateShell, setPageTitle } from './state.js';
import { afterAuth } from './dashboard.js';

export function renderAuth() {
  state.view = 'auth';
  setPageTitle('Тайный Санта');
  const isLogin = state.authMode === 'login';

  const app = document.getElementById('app');
  app.innerHTML = `
    <section class="auth">
      <div class="auth-hero">
        <div class="garland" aria-hidden="true">
          ${Array.from({ length: 11 })
            .map((_, index) => `<span style="--i:${index}"></span>`)
            .join('')}
        </div>
        <p class="eyebrow">Новогодний обмен подарками</p>
        <h1 class="hero-title">Тайный<br><span>Санта</span></h1>
        <p class="hero-sub">Соберите коллег в одну коробку, напишите желание — и пусть жеребьёвка найдёт вашего Санту.</p>
        <ul class="hero-points">
          <li><span>🎁</span><div><strong>Своя коробка для каждой компании</strong><small>Несколько офисов — несколько независимых игр</small></div></li>
          <li><span>🤫</span><div><strong>Желание видит только ваш Санта</strong><small>Остальные участники — никогда</small></div></li>
          <li><span>✨</span><div><strong>Жеребьёвка — автоматически</strong><small>Как только все подтвердят выбор</small></div></li>
        </ul>
        <p class="hero-note">Уже есть коробка? Войдите и присоединитесь по коду приглашения.</p>
      </div>

      <div class="auth-card card">
        ${
          state.pendingJoin
            ? `<div class="invite-banner">
                 <span class="invite-banner-icon">💌</span>
                 <div>
                   <strong>Вас пригласили в коробку</strong>
                   <small>Код <b>${esc(state.pendingJoin)}</b> уже подставлен — войдите или зарегистрируйтесь, и мы добавим вас автоматически.</small>
                 </div>
               </div>`
            : ''
        }
        <div class="tabs" role="tablist">
          <button type="button" class="tab ${isLogin ? 'active' : ''}" data-mode="login">Вход</button>
          <button type="button" class="tab ${isLogin ? '' : 'active'}" data-mode="register">Регистрация</button>
        </div>
        <div class="auth-card-head">
          <h2>${isLogin ? 'С возвращением!' : 'Добро пожаловать в игру'}</h2>
          <p class="muted">${isLogin ? 'Войдите, чтобы проверить свою коробку.' : 'Создайте аккаунт — это займёт минуту.'}</p>
        </div>
        <form id="auth-form" class="form" novalidate>
          ${
            isLogin
              ? ''
              : `<label class="field">
                  <span>Как вас зовут</span>
                  <input name="name" type="text" maxlength="40" autocomplete="name" placeholder="Иван Петров" required>
                </label>`
          }
          <label class="field">
            <span>Логин</span>
            <input name="login" type="text" maxlength="32" autocomplete="username" placeholder="ivan.petrov" required>
          </label>
          <label class="field">
            <span>Пароль</span>
            <input name="password" type="password" maxlength="200" autocomplete="${
              isLogin ? 'current-password' : 'new-password'
            }" placeholder="Минимум 6 символов" required>
          </label>
          <button class="btn btn-primary btn-wide" type="submit">
            ${isLogin ? 'Войти' : 'Создать аккаунт'}
          </button>
        </form>
        <p class="auth-switch muted">
          ${
            isLogin
              ? 'Нет аккаунта? <button type="button" class="link" data-mode="register">Зарегистрируйтесь</button>'
              : 'Уже зарегистрированы? <button type="button" class="link" data-mode="login">Войти</button>'
          }
        </p>
        <p class="auth-hint">Логин — латиница, цифры и символы <code>._-</code></p>
      </div>
    </section>`;

  app.querySelectorAll('[data-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      state.authMode = button.dataset.mode;
      renderAuth();
    });
  });

  const form = document.getElementById('auth-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = {
      login: String(data.get('login') || '').trim(),
      password: String(data.get('password') || ''),
    };
    if (!isLogin) payload.name = String(data.get('name') || '').trim();

    const submit = form.querySelector('button[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const result = await api(isLogin ? '/api/login' : '/api/register', {
          method: 'POST',
          body: payload,
        });
        state.user = result.user;
        state.authMode = 'login';
        updateShell();
        toast(
          isLogin ? `С возвращением, ${state.user.name}!` : `Добро пожаловать, ${state.user.name}!`,
          'success',
        );
        await afterAuth();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  const firstInput = form.querySelector('input');
  if (firstInput) firstInput.focus();
}

export function handleError(error) {
  if (error && error.status === 401) {
    state.user = null;
    updateShell();
    renderAuth();
    toast('Сессия истекла — войдите снова', 'error');
    return;
  }
  toast(error.message || 'Неизвестная ошибка', 'error');
}
