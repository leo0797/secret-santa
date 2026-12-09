'use strict';

/* ------------------------------------------------------------------ */
/* state & tiny helpers                                               */
/* ------------------------------------------------------------------ */

const state = {
  user: null,
  authMode: 'login',
  boxes: [],
  box: null,
  admin: null,
  view: 'auth',
  pendingJoin: null,
};

const app = document.getElementById('app');
const topbar = document.getElementById('topbar');
const footer = document.getElementById('footer');
const toasts = document.getElementById('toasts');
const modalRoot = document.getElementById('modal-root');

let chatPoller = null;
let chatPollFn = null;
let countdownTimer = null;

function stopChatPolling() {
  if (chatPoller) {
    clearInterval(chatPoller);
    chatPoller = null;
  }
  chatPollFn = null;
}

function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

/**
 * Опрос чата останавливается, когда вкладка скрыта, и сразу возобновляется
 * при возвращении — лишние запросы не тратят батарею и трафик.
 */
function startChatPolling(poll) {
  stopChatPolling();
  chatPollFn = poll;
  chatPoller = setInterval(() => {
    if (!document.hidden) poll();
  }, 5000);
}

document.addEventListener('visibilitychange', () => {
  if (!chatPollFn) return;
  if (document.hidden) {
    if (chatPoller) {
      clearInterval(chatPoller);
      chatPoller = null;
    }
    return;
  }
  chatPollFn();
  chatPoller = setInterval(() => {
    if (!document.hidden) chatPollFn();
  }, 5000);
});

const esc = (value) =>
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

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

function membersWord(count) {
  return plural(count, 'участник', 'участника', 'участников');
}

function initials(name) {
  const parts = String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function avatarHue(name) {
  let hash = 0;
  for (const character of String(name || '')) {
    hash = (hash * 31 + character.charCodeAt(0)) % 360;
  }
  return hash;
}

function avatarStyle(name) {
  return `style="--avatar-hue:${avatarHue(name)}"`;
}

/* ------------------------------------------------------------------ */
/* даты, ссылки и обратный отсчёт                                     */
/* ------------------------------------------------------------------ */

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  const date = parseDate(value);
  if (!date) return '';
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function formatDateTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  return date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toLocalInput(value) {
  const date = parseDate(value);
  if (!date) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function countdownParts(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
    total,
  };
}

function countdownText(target) {
  const parts = countdownParts(target.getTime() - Date.now());
  if (parts.total <= 0) return 'время вышло';
  if (parts.days > 0) return `${parts.days} д ${parts.hours} ч ${parts.minutes} мин`;
  if (parts.hours > 0) return `${parts.hours} ч ${parts.minutes} мин ${parts.seconds} с`;
  return `${parts.minutes} мин ${parts.seconds} с`;
}

function deadlineStrip(box) {
  const isDrawn = box.state === 'drawn';
  let target = null;
  let label = '';
  let icon = '⏳';

  const registration = parseDate(box.registrationDeadline);
  const exchange = parseDate(box.exchangeAt);

  if (!isDrawn && registration && registration.getTime() > Date.now()) {
    target = registration;
    label = 'До конца регистрации';
  } else if (exchange && exchange.getTime() > Date.now()) {
    target = exchange;
    label = 'До обмена подарками';
    icon = '🎄';
  } else {
    return '';
  }

  return `
    <div class="deadline-strip" id="deadline-strip" data-target="${esc(target.toISOString())}">
      <span class="deadline-icon">${icon}</span>
      <span class="deadline-label">${label}</span>
      <strong class="deadline-value">${esc(countdownText(target))}</strong>
      <span class="deadline-date muted small">${esc(formatDateTime(target.toISOString()))}</span>
    </div>`;
}

function startCountdown() {
  stopCountdown();
  const element = document.getElementById('deadline-strip');
  if (!element) return;
  const target = parseDate(element.dataset.target);
  if (!target) return;
  const value = element.querySelector('.deadline-value');
  if (!value) return;

  const tick = () => {
    value.textContent = countdownText(target);
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

/**
 * Экранирует текст и превращает ссылки в кликабельные, не доверяя
 * пользовательскому вводу. Разрешены только http(s)-адреса.
 */
function linkify(value) {
  const text = String(value || '');
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g, (match) => {
    const clean = match.replace(/[.,;:!?)]+$/, '');
    const tail = match.slice(clean.length);
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer nofollow">${clean}</a>${tail}`;
  });
}

function wishlistList(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return `<ul class="wishlist-view">${items
    .map((item) => `<li>${linkify(item)}</li>`)
    .join('')}</ul>`;
}

function wishlistRow(value = '', index = 0) {
  return `
    <div class="wishlist-row">
      <input name="wishlist" maxlength="300" value="${esc(value)}" placeholder="Пункт ${index + 1}: подарок или ссылка">
      <button type="button" class="icon-btn icon-btn-danger" data-remove-wishlist title="Удалить пункт" aria-label="Удалить пункт">✕</button>
    </div>`;
}

function wishlistEditor(items = []) {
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

function bindWishlistEditor() {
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

function readWishlist() {
  return Array.from(document.querySelectorAll('#wishlist-editor input[name="wishlist"]'))
    .map((input) => input.value.trim())
    .filter(Boolean)
    .slice(0, 5);
}

function inviteUrl(code) {
  return `${location.origin}${location.pathname}#/join/${encodeURIComponent(code)}`;
}

function toast(message, type = 'info', duration = 4500) {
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

async function api(path, options = {}) {
  const request = {
    method: options.method || 'GET',
    headers: {},
    credentials: 'same-origin',
  };
  if (options.body !== undefined) {
    request.headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(options.body);
  }

  let response;
  try {
    response = await fetch(path, request);
  } catch {
    throw new Error('Нет связи с сервером. Проверьте, что он запущен.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    /* empty body */
  }

  if (!response.ok) {
    const error = new Error((data && data.error) || `Ошибка ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function withBusy(button, task) {
  if (!button) return task();
  const label = button.innerHTML;
  button.disabled = true;
  button.classList.add('is-busy');
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.classList.remove('is-busy');
    button.innerHTML = label;
  }
}

function go(hash) {
  if (location.hash === hash) {
    renderRoute();
  } else {
    location.hash = hash;
  }
}

/* ------------------------------------------------------------------ */
/* shell                                                              */
/* ------------------------------------------------------------------ */

function updateShell() {
  const loggedIn = Boolean(state.user);
  topbar.hidden = !loggedIn;
  if (!loggedIn) return;

  document.getElementById('user-name').textContent = state.user.name;
  document.getElementById('user-avatar').textContent = initials(state.user.name);
  document.getElementById('user-avatar').style.setProperty('--avatar-hue', avatarHue(state.user.name));
  document.getElementById('admin-badge').hidden = state.user.role !== 'admin';
  document.getElementById('nav-admin').hidden = state.user.role !== 'admin';
}

function updateNav() {
  const hash = location.hash.slice(1) || '/';
  const admin = hash === '/admin';
  document.querySelectorAll('[data-nav]').forEach((link) => {
    const isDashboard = link.dataset.nav === 'dashboard';
    link.classList.toggle('active', isDashboard ? !admin : admin);
  });
  document.getElementById('nav-admin').hidden = !state.user || state.user.role !== 'admin';
}

async function renderRoute() {
  stopChatPolling();
  stopCountdown();
  updateShell();
  updateNav();
  const hash = location.hash.slice(1) || '/';

  const joinMatch = hash.match(/^\/join\/([a-zA-Z0-9]+)$/);
  if (joinMatch) {
    state.pendingJoin = joinMatch[1].toUpperCase();
    if (!state.user) {
      state.authMode = 'register';
      renderAuth();
      return;
    }
    await joinPendingBox();
    return;
  }

  if (!state.user) {
    renderAuth();
    return;
  }

  try {
    if (hash === '/admin') {
      if (state.user.role !== 'admin') {
        go('#/');
        return;
      }
      await renderAdmin();
      return;
    }

    const boxMatch = hash.match(/^\/box\/(\d+)$/);
    if (boxMatch) {
      await renderBox(Number(boxMatch[1]));
      return;
    }

    await renderDashboard();
  } catch (error) {
    handleError(error);
  }
}

/**
 * Присоединение по ссылке-приглашению. Код сохраняется, пока человек
 * регистрируется, и применяется сразу после входа.
 */
async function joinPendingBox() {
  const code = state.pendingJoin;
  if (!code) return;
  state.pendingJoin = null;
  try {
    const result = await api('/api/boxes/join', {
      method: 'POST',
      body: { code },
    });
    toast('Вы в коробке! Осталось загадать желание 🎁', 'success');
    go(`#/box/${result.box.id}`);
  } catch (error) {
    toast(error.message || 'Не удалось присоединиться по ссылке', 'error');
    go('#/');
  }
}

async function afterAuth() {
  if (state.pendingJoin) {
    await joinPendingBox();
    return;
  }
  go('#/');
}

function handleError(error) {
  if (error && error.status === 401) {
    state.user = null;
    updateShell();
    renderAuth();
    toast('Сессия истекла — войдите снова', 'error');
    return;
  }
  toast(error.message || 'Неизвестная ошибка', 'error');
}

function renderError(message) {
  state.view = 'error';
  app.innerHTML = `
    <section class="page">
      <div class="card empty-state">
        <div class="empty-icon">🌨️</div>
        <h1>Что-то пошло не так</h1>
        <p class="muted">${esc(message)}</p>
        <a class="btn btn-primary" href="#/">Вернуться к коробкам</a>
      </div>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* auth                                                               */
/* ------------------------------------------------------------------ */

function renderAuth() {
  state.view = 'auth';
  document.title = 'Тайный Санта — новогодний обмен подарками';
  const isLogin = state.authMode === 'login';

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

/* ------------------------------------------------------------------ */
/* dashboard                                                          */
/* ------------------------------------------------------------------ */

async function renderDashboard() {
  const data = await api('/api/boxes');
  state.boxes = data.boxes;
  state.view = 'dashboard';
  document.title = 'Мои коробки — Тайный Санта';

  const totalMembers = state.boxes.reduce((sum, box) => sum + box.memberCount, 0);
  const totalDrawn = state.boxes.filter((box) => box.state === 'drawn').length;
  const myBoxes = state.boxes.filter((box) => box.joined).length;

  app.innerHTML = `
    <section class="page">
      <div class="page-head">
        <div>
          <p class="eyebrow">Ваш новогодний штаб</p>
          <h1>Привет, ${esc(state.user.name)}!</h1>
          <p class="muted">Выберите коробку или создайте новую — и пусть подарки найдут своих героев.</p>
        </div>
        <div class="page-actions">
          <button class="btn btn-ghost" id="btn-join">Присоединиться по коду</button>
          <button class="btn btn-primary" id="btn-create">＋ Создать коробку</button>
        </div>
      </div>

      <div class="stats-row">
        <div class="stat-card card">
          <span class="stat-icon">🎁</span>
          <div><strong>${state.boxes.length}</strong><small>${plural(state.boxes.length, 'коробка', 'коробки', 'коробок')}</small></div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon">👥</span>
          <div><strong>${totalMembers}</strong><small>${plural(totalMembers, 'участие', 'участия', 'участий')} в игре</small></div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon">✨</span>
          <div><strong>${totalDrawn}</strong><small>${plural(totalDrawn, 'жеребьёвка', 'жеребьёвки', 'жеребьёвок')} завершено</small></div>
        </div>
        <div class="stat-card card">
          <span class="stat-icon">🕯️</span>
          <div><strong>${myBoxes}</strong><small>${plural(myBoxes, 'коробка', 'коробки', 'коробок')} с вами</small></div>
        </div>
      </div>

      <div class="section-head">
        <h2>Мои коробки</h2>
        ${state.boxes.length ? '<span class="muted small">Нажмите на карточку, чтобы открыть</span>' : ''}
      </div>

      ${
        state.boxes.length
          ? `<div class="boxes-grid">${state.boxes.map(boxCard).join('')}</div>`
          : emptyDashboard()
      }
    </section>`;

  document.getElementById('btn-create').addEventListener('click', openCreateBox);
  document.getElementById('btn-join').addEventListener('click', openJoinBox);

  app.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      copyText(button.dataset.copy);
    });
  });
}

function emptyDashboard() {
  return `
    <div class="card empty-state">
      <div class="empty-icon">🎄</div>
      <h2>Пока ни одной коробки</h2>
      <p class="muted">Создайте первую коробку для своей компании или присоединитесь по коду, который прислал организатор.</p>
      <div class="empty-actions">
        <button class="btn btn-primary" id="btn-create-empty">Создать коробку</button>
        <button class="btn btn-ghost" id="btn-join-empty">У меня есть код</button>
      </div>
    </div>`;
}

function boxCard(box) {
  const isDrawn = box.state === 'drawn';
  const progress = box.memberCount
    ? Math.round(((isDrawn ? box.memberCount : box.confirmedCount) / box.memberCount) * 100)
    : 0;

  return `
    <article class="box-card card">
      <a class="card-link" href="#/box/${box.id}" aria-label="Открыть коробку ${esc(box.name)}"></a>
      <div class="box-card-top">
        <span class="box-card-icon">${isDrawn ? '✨' : '🎁'}</span>
        <span class="box-card-badges">
          ${box.unread ? `<span class="badge badge-chat">💬 ${box.unread}</span>` : ''}
          <span class="badge ${isDrawn ? 'badge-drawn' : 'badge-collecting'}">
            ${isDrawn ? 'Жеребьёвка проведена' : 'Сбор желаний'}
          </span>
        </span>
      </div>
      <h3>${esc(box.name)}</h3>
      <p class="box-card-desc">${box.description ? esc(box.description) : 'Новогодний обмен подарками'}</p>
      <div class="box-card-meta">
        <span>👥 ${box.memberCount} ${membersWord(box.memberCount)}</span>
        <span>${isDrawn ? '🎉' : '✓'} ${box.confirmedCount} ${isDrawn ? 'готовы' : 'подтвердили'}</span>
      </div>
      <div class="progress" role="presentation"><span style="width:${progress}%"></span></div>
      ${
        box.state === 'collecting' && box.registrationDeadline
          ? `<p class="box-card-deadline">⏳ Регистрация до ${esc(formatDateTime(box.registrationDeadline))}</p>`
          : ''
      }
      ${
        box.exchangeAt
          ? `<p class="box-card-deadline">🎄 Обмен подарками ${esc(formatDate(box.exchangeAt))}</p>`
          : ''
      }
      <div class="box-card-foot">
        <button class="code-pill" data-copy="${esc(box.code)}" title="Скопировать код приглашения">
          <span class="code-pill-label">Код</span> ${esc(box.code)} <span class="copy-icon">⧉</span>
        </button>
        <span class="role-note">${box.isOrganizer ? '👑 организатор' : 'участник'}</span>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/* create & join modals                                               */
/* ------------------------------------------------------------------ */

function openCreateBox() {
  const dialog = openModal({
    title: 'Новая коробка',
    subtitle: 'Отдельный круг подарков — для компании, отдела или друзей.',
    content: `
      <form class="form" id="create-box-form">
        <label class="field">
          <span>Название коробки</span>
          <input name="name" maxlength="60" required placeholder="Например, «Офис на Тверской»" autofocus>
        </label>
        <label class="field">
          <span>Описание <em>необязательно</em></span>
          <input name="description" maxlength="300" placeholder="Пара слов о вашей компании">
        </label>
        <label class="field">
          <span>Бюджет подарка <em>необязательно</em></span>
          <input name="budget" maxlength="60" placeholder="до 1 500 ₽">
        </label>
        <div class="field-row">
          <label class="field">
            <span>Регистрация до <em>необязательно</em></span>
            <input name="registrationDeadline" type="datetime-local">
          </label>
          <label class="field">
            <span>Обмен подарками <em>необязательно</em></span>
            <input name="exchangeAt" type="datetime-local">
          </label>
        </div>
        <p class="hint">Если указать дату регистрации, автожеребьёвка пройдёт в этот момент даже без подтверждения всех участников.</p>
        <label class="switch-row">
          <input type="checkbox" name="autoDraw" checked>
          <span class="switch"></span>
          <span class="switch-text">
            <strong>Автоматическая жеребьёвка</strong>
            <small>Запустится сама, как только все участники подтвердят желания</small>
          </span>
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Отмена</button>
          <button type="submit" class="btn btn-primary">Создать коробку</button>
        </div>
      </form>`,
  });

  const form = dialog.querySelector('#create-box-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const submit = form.querySelector('button[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const result = await api('/api/boxes', {
          method: 'POST',
          body: {
            name: String(data.get('name') || '').trim(),
            description: String(data.get('description') || '').trim(),
            budget: String(data.get('budget') || '').trim(),
            registrationDeadline: String(data.get('registrationDeadline') || ''),
            exchangeAt: String(data.get('exchangeAt') || ''),
            autoDraw: data.get('autoDraw') === 'on',
          },
        });
        closeModal();
        toast('Коробка создана! Теперь позовите участников 🎄', 'success');
        go(`#/box/${result.box.id}`);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });
}

function openJoinBox() {
  const dialog = openModal({
    title: 'Присоединиться к коробке',
    subtitle: 'Введите код приглашения, который прислал организатор.',
    content: `
      <form class="form" id="join-box-form">
        <label class="field">
          <span>Код приглашения</span>
          <input name="code" class="code-input" maxlength="12" required placeholder="НАПРИМЕР, ABC123" autocomplete="off" autofocus>
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Отмена</button>
          <button type="submit" class="btn btn-primary">Присоединиться</button>
        </div>
      </form>`,
  });

  const input = dialog.querySelector('input[name="code"]');
  input.addEventListener('input', () => {
    input.value = input.value.toUpperCase();
  });

  const form = dialog.querySelector('#join-box-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const submit = form.querySelector('button[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const result = await api('/api/boxes/join', {
          method: 'POST',
          body: { code: String(data.get('code') || '') },
        });
        closeModal();
        toast('Вы в коробке! Осталось загадать желание 🎁', 'success');
        go(`#/box/${result.box.id}`);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* box page                                                           */
/* ------------------------------------------------------------------ */

function isRevealed(boxId) {
  try {
    return localStorage.getItem(`santa:reveal:${boxId}:${state.user.id}`) === '1';
  } catch {
    return false;
  }
}

function setRevealed(boxId, value) {
  try {
    if (value) localStorage.setItem(`santa:reveal:${boxId}:${state.user.id}`, '1');
    else localStorage.removeItem(`santa:reveal:${boxId}:${state.user.id}`);
  } catch {
    /* private mode */
  }
}

async function renderBox(boxId) {
  const data = await api(`/api/boxes/${boxId}`);
  state.box = data;
  state.view = 'box';
  const { box } = data;
  document.title = `${box.name} — Тайный Санта`;

  const progress = box.memberCount
    ? Math.round(((box.state === 'drawn' ? box.memberCount : box.confirmedCount) / box.memberCount) * 100)
    : 0;
  const isDrawn = box.state === 'drawn';

  app.innerHTML = `
    <section class="page box-page">
      <a class="back-link" href="#/">← Все коробки</a>

      <header class="box-hero card">
        <div class="box-hero-main">
          <span class="box-hero-icon">${isDrawn ? '✨' : '🎁'}</span>
          <div>
            <p class="eyebrow">${box.isOrganizer ? 'Вы организатор' : isDrawn ? 'Подарки уже в пути' : 'Коробка подарков'}</p>
            <h1>${esc(box.name)}</h1>
            ${box.description ? `<p class="muted box-desc">${esc(box.description)}</p>` : ''}
            <div class="chips">
              <span class="badge ${isDrawn ? 'badge-drawn' : 'badge-collecting'}">
                ${isDrawn ? '✨ Жеребьёвка проведена' : '❄ Сбор желаний'}
              </span>
              <span class="chip">👥 ${box.memberCount} ${membersWord(box.memberCount)}</span>
              ${box.budget ? `<span class="chip">💰 ${esc(box.budget)}</span>` : ''}
              ${
                !isDrawn && box.registrationDeadline
                  ? `<span class="chip">⏳ Регистрация до ${esc(formatDateTime(box.registrationDeadline))}</span>`
                  : ''
              }
              ${
                box.exchangeAt
                  ? `<span class="chip">🎄 Обмен ${esc(formatDate(box.exchangeAt))}</span>`
                  : ''
              }
              ${box.autoDraw && !isDrawn ? '<span class="chip">⚡ Автожеребьёвка</span>' : ''}
              ${box.isAdmin ? '<span class="chip chip-admin">🛡️ Режим администратора</span>' : ''}
            </div>
            ${
              box.organizers && box.organizers.length > 0
                ? `<p class="organizer-line muted small">👑 Организаторы: ${box.organizers
                    .map((organizer) => esc(organizer.name))
                    .join(', ')}</p>`
                : ''
            }
          </div>
        </div>
        <div class="code-box">
          <span class="code-label">Код приглашения</span>
          <button class="code-pill code-pill-lg" data-copy="${esc(box.code)}" title="Скопировать код">
            ${esc(box.code)} <span class="copy-icon">⧉</span>
          </button>
          <span class="hint">Поделитесь кодом с коллегами</span>
          <div class="invite-actions">
            <button class="btn btn-ghost btn-sm" id="btn-copy-link">🔗 Ссылка</button>
            <button class="btn btn-ghost btn-sm" id="btn-show-qr">▦ QR-код</button>
          </div>
        </div>
      </header>

      ${deadlineStrip(box)}

      <div class="box-layout">
        <div class="box-main">
          ${isDrawn ? drawnSection(data) : wishSection(data)}
          ${isDrawn ? chatSection(data) : ''}
          ${isDrawn && data.assignments ? assignmentsSection(data.assignments) : ''}
        </div>

        <aside class="box-side">
          <section class="card panel">
            <div class="panel-head">
              <h2>Участники</h2>
              <span class="chip chip-slim">${box.confirmedCount} / ${box.memberCount} ✓</span>
            </div>
            <div class="progress progress-sm"><span style="width:${progress}%"></span></div>
            <ul class="members">
              ${data.members.map((member) => memberRow(member, data)).join('')}
            </ul>
          </section>

          ${box.canManage ? managePanel(data) : ''}
          ${membershipActions(data)}
        </aside>
      </div>
    </section>`;

  bindBoxPage(data);
}

function memberRow(member, data) {
  const isMe = member.id === state.user.id;
  const canRemove =
    data.box.canManage &&
    data.box.state === 'collecting' &&
    !member.isOrganizer &&
    !isMe;

  let status;
  if (member.confirmed) status = '<span class="member-status status-ok">✓ Подтвердил(а)</span>';
  else if (member.hasWish) status = '<span class="member-status status-ready">Желание готово</span>';
  else status = '<span class="member-status status-wait">Пишет желание…</span>';

  return `
    <li class="member">
      <span class="avatar" ${avatarStyle(member.name)}>${esc(initials(member.name))}</span>
      <div class="member-info">
        <span class="member-name">${esc(member.name)} ${isMe ? '<em class="you">вы</em>' : ''}</span>
        ${status}
      </div>
      <div class="member-side">
        ${member.isOrganizer ? '<span class="crown" title="Организатор">👑</span>' : ''}
        ${
          canRemove
            ? `<button class="icon-btn icon-btn-danger" data-remove="${member.id}" title="Исключить участника" aria-label="Исключить ${esc(
                member.name,
              )}">✕</button>`
            : ''
        }
      </div>
    </li>`;
}

function wishSection(data) {
  const { box, me } = data;
  if (!me.joined) {
    return `
      <section class="card notice-card">
        <div class="notice-icon">🛡️</div>
        <h2>Просмотр администратора</h2>
        <p class="muted">Вы видите коробку как глобальный администратор. Чтобы участвовать и загадать желание, присоединитесь к коробке по коду <strong>${esc(
          box.code,
        )}</strong>.</p>
      </section>`;
  }

  return `
    <section class="card wish-card">
      <div class="card-head">
        <div>
          <p class="eyebrow">Шаг 1 из 2</p>
          <h2>Моё желание</h2>
        </div>
        ${
          me.confirmed
            ? '<span class="badge badge-confirmed">✓ Подтверждено</span>'
            : '<span class="badge badge-waiting">Ждёт подтверждения</span>'
        }
      </div>
      <p class="muted">Его увидит только ваш Тайный Санта — и только после жеребьёвки. Чем конкретнее желание, тем проще угодить.</p>
      <label class="sr-only" for="wish-input">Ваше желание</label>
      <textarea id="wish-input" class="wish-input" rows="4" maxlength="1000" placeholder="Например: тёплый плед, книга про космос, сертификат в кофейню или что-то handmade…">${esc(
        me.wish,
      )}</textarea>
      <div class="wish-meta">
        <span id="wish-counter">${me.wish.length} / 1000</span>
        <span class="hint">${box.budget ? `Ориентир по бюджету: ${esc(box.budget)}` : 'Без строгого бюджета'}</span>
      </div>
      ${wishlistEditor(me.wishlist)}
      <p class="hint">Ссылки в вишлисте станут кликабельными для вашего Санты.</p>
      ${
        me.confirmed
          ? '<p class="wish-note">Вы уже подтвердили выбор. Если измените текст — подтверждение сбросится, и автожеребьёвка подождёт вас.</p>'
          : '<p class="wish-note">Когда всё готово, нажмите «Подтвердить выбор». После этого жеребьёвка сможет начаться автоматически.</p>'
      }
      <div class="wish-actions">
        <button class="btn btn-ghost" id="btn-save-wish">Сохранить черновик</button>
        <button class="btn btn-primary" id="btn-confirm-wish" ${me.wish.trim() ? '' : 'disabled'}>Подтвердить выбор</button>
      </div>
    </section>`;
}

function drawnSection(data) {
  const { box, me } = data;

  if (!me.joined) {
    return `
      <section class="card notice-card">
        <div class="notice-icon">🛡️</div>
        <h2>Жеребьёвка проведена</h2>
        <p class="muted">Вы смотрите коробку как администратор. Полная карта назначений доступна ниже.</p>
      </section>`;
  }

  if (!me.assigned) {
    return `
      <section class="card notice-card">
        <div class="notice-icon">🎁</div>
        <h2>Подарок уже в пути</h2>
        <p class="muted">Жеребьёвка проведена, но назначение не найдено. Обратитесь к организатору коробки.</p>
      </section>`;
  }

  const revealed = isRevealed(box.id);

  return `
    <section class="reveal-card card ${revealed ? 'is-revealed' : ''}" id="reveal-card">
      <div class="reveal-closed">
        <div class="gift-big" aria-hidden="true">🎁</div>
        <p class="eyebrow">Жеребьёвка завершена</p>
        <h2>Кому вы дарите?</h2>
        <p class="muted">Нажмите на подарок, чтобы узнать имя подопечного и его желание.</p>
        <button class="btn btn-primary" id="btn-reveal">Открыть подарок</button>
      </div>
      <div class="reveal-open">
        <p class="eyebrow">Ваш подопечный</p>
        <div class="ward-name">🎅 ${esc(me.assigned.name)}</div>
        <div class="ward-wish">
          <span class="ward-wish-label">Желание</span>
          <p>${esc(me.assigned.wish) || '<span class="muted">Желание не указано</span>'}</p>
          ${wishlistList(me.assigned.wishlist)}
          ${
            me.assigned.wishUpdatedAt
              ? `<span class="wish-updated">обновлено ${esc(formatDateTime(me.assigned.wishUpdatedAt))}</span>`
              : ''
          }
        </div>
        ${box.budget ? `<p class="ward-budget">💰 Бюджет: ${esc(box.budget)}</p>` : ''}
        <p class="ward-note">Сохраняйте интригу — подарок должен остаться анонимным.</p>
      </div>
    </section>

    <details class="card details-card" id="my-wish-edit">
      <summary>Моё желание и вишлист</summary>
      <form class="form wish-edit-form" id="edit-wish-form">
        <label class="sr-only" for="wish-input">Ваше желание</label>
        <textarea id="wish-input" class="wish-input" rows="4" maxlength="1000" placeholder="Например: тёплый плед, книга про космос…">${esc(
          me.wish,
        )}</textarea>
        <div class="wish-meta">
          <span id="wish-counter">${me.wish.length} / 1000</span>
          <span class="hint">Изменения сразу увидит ваш Тайный Санта.</span>
        </div>
        ${wishlistEditor(me.wishlist)}
        ${
          me.wishUpdatedAt
            ? `<p class="hint">Последнее обновление: ${esc(formatDateTime(me.wishUpdatedAt))}</p>`
            : ''
        }
        <button class="btn btn-primary btn-sm" type="submit">Сохранить изменения</button>
      </form>
    </details>`;
}

function chatSection(data) {
  const { box, me } = data;
  if (!me.joined || box.state !== 'drawn' || !me.chats || me.chats.length === 0) return '';

  const active = me.chats[0];
  return `
    <section class="card chat-card" id="chat-card" data-box="${box.id}">
      <div class="panel-head">
        <div>
          <h2>💬 Новогодний чат</h2>
          <p class="muted small">Переписка анонимна: подопечный никогда не узнает, кто его Санта.</p>
        </div>
      </div>
      ${
        me.chats.length > 1
          ? `<div class="chat-tabs" role="tablist">
              ${me.chats
                .map(
                  (chat, index) => `
                  <button type="button" class="chat-tab ${index === 0 ? 'active' : ''}" data-chat-role="${chat.role}">
                    ${esc(chat.title)}
                    ${chat.unread ? `<span class="chat-unread">${chat.unread}</span>` : ''}
                  </button>`,
                )
                .join('')}
            </div>`
          : `<p class="chat-single">${esc(active.title)}${active.counterpartName ? ` · ${esc(active.counterpartName)}` : ''}</p>`
      }
      <p class="chat-subtitle" id="chat-subtitle"></p>
      <div class="chat-messages" id="chat-messages"><div class="chat-empty">Загрузка…</div></div>
      <form class="chat-form" id="chat-form" autocomplete="off">
        <input name="body" type="text" maxlength="500" placeholder="Напишите сообщение…" required>
        <button class="btn btn-primary btn-sm" type="submit">Отправить</button>
      </form>
      <p class="hint" id="chat-hint"></p>
    </section>`;
}

function formatChatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${time}`;
}

function bindChat(data) {
  const card = document.getElementById('chat-card');
  if (!card) return;

  const boxId = data.box.id;
  const chats = data.me.chats;
  let activeRole = chats[0].role;
  let lastId = 0;

  const messagesEl = document.getElementById('chat-messages');
  const subtitleEl = document.getElementById('chat-subtitle');
  const hintEl = document.getElementById('chat-hint');
  const form = document.getElementById('chat-form');
  const input = form.querySelector('input');

  const activeChat = () => chats.find((chat) => chat.role === activeRole) || chats[0];

  const describe = () => {
    const chat = activeChat();
    if (chat.role === 'ward') {
      subtitleEl.textContent = 'Вы пишете своему Тайному Санте — он остаётся анонимным.';
      hintEl.textContent = 'Спросите про размер, цвет или намёк — так проще угодить.';
    } else {
      subtitleEl.textContent = `Вы пишете подопечному: ${chat.counterpartName}. Сохраняйте инкогнито.`;
      hintEl.textContent = 'Уточните желание, но не раскрывайте себя — иначе пропадёт вся магия.';
    }
  };

  const appendMessages = (messages) => {
    if (messages.length === 0) return;
    const placeholder = messagesEl.querySelector('.chat-empty');
    if (placeholder) placeholder.remove();
    for (const message of messages) {
      const bubble = document.createElement('div');
      bubble.className = `chat-bubble ${message.mine ? 'mine' : 'theirs'}`;
      const text = document.createElement('p');
      text.textContent = message.body;
      const time = document.createElement('time');
      time.textContent = formatChatTime(message.createdAt);
      bubble.append(text, time);
      messagesEl.appendChild(bubble);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  };

  const resetMessages = () => {
    messagesEl.innerHTML = '<div class="chat-empty">Пока сообщений нет. Начните первым ❄</div>';
  };

  const updateBadges = (list) => {
    for (const item of list || []) {
      const chat = chats.find((entry) => entry.role === item.role);
      if (chat) chat.unread = item.unread;
      const tab = card.querySelector(`[data-chat-role="${item.role}"]`);
      if (!tab) continue;
      let badge = tab.querySelector('.chat-unread');
      if (item.unread) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'chat-unread';
          tab.appendChild(badge);
        }
        badge.textContent = item.unread;
      } else if (badge) {
        badge.remove();
      }
    }
  };

  const load = async ({ reset = false } = {}) => {
    if (reset) lastId = 0;
    const response = await api(`/api/boxes/${boxId}/chat?as=${activeRole}&after=${lastId}`);
    if (reset) {
      messagesEl.innerHTML = '';
      appendMessages(response.messages);
      if (!response.messages.length) resetMessages();
    } else {
      appendMessages(response.messages);
    }
    if (response.messages.length) {
      lastId = response.messages[response.messages.length - 1].id;
    }
    updateBadges(response.chats);
  };

  card.querySelectorAll('[data-chat-role]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      if (tab.dataset.chatRole === activeRole) return;
      activeRole = tab.dataset.chatRole;
      card.querySelectorAll('[data-chat-role]').forEach((item) => {
        item.classList.toggle('active', item === tab);
      });
      describe();
      messagesEl.innerHTML = '<div class="chat-empty">Загрузка…</div>';
      try {
        await load({ reset: true });
      } catch (error) {
        handleError(error);
      }
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value) return;
    const submit = form.querySelector('button[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const response = await api(`/api/boxes/${boxId}/chat`, {
          method: 'POST',
          body: { as: activeRole, body: value },
        });
        input.value = '';
        appendMessages([response.message]);
        lastId = response.message.id;
        updateBadges(response.chats);
      } catch (error) {
        handleError(error);
      }
    });
  });

  describe();
  load({ reset: true }).catch(handleError);

  startChatPolling(() => {
    load().catch(() => {});
  });
}

function assignmentsSection(assignments) {
  return `
    <section class="card assignments-card">
      <div class="panel-head">
        <div>
          <h2>Карта назначений</h2>
          <p class="muted small">Видна только организатору и администратору.</p>
        </div>
        <span class="badge badge-drawn">${assignments.length} пар</span>
      </div>
      <div class="assignments">
        ${assignments
          .map(
            (pair) => `
            <div class="assignment">
              <span class="assignment-santa">${esc(pair.santaName)}</span>
              <span class="assignment-arrow">→</span>
              <div class="assignment-ward">
                <strong>${esc(pair.wardName || '—')}</strong>
                <small>${esc(pair.wardWish || '')}</small>
              </div>
            </div>`,
          )
          .join('')}
      </div>
    </section>`;
}

function managePanel(data) {
  const { box } = data;
  const isDrawn = box.state === 'drawn';
  const exclusions = data.exclusions || [];
  const unconfirmed = data.unconfirmed || [];
  const organizerIds = new Set((box.organizers || []).map((organizer) => organizer.id));
  const eligibleOrganizers = data.members.filter((member) => !organizerIds.has(member.id));

  const memberOptions = (selected = null) =>
    data.members
      .map(
        (member) =>
          `<option value="${member.id}" ${member.id === selected ? 'selected' : ''}>${esc(
            member.name,
          )}</option>`,
      )
      .join('');

  return `
    <section class="card panel manage-panel">
      <div class="panel-head">
        <h2>Управление</h2>
        <span class="crown-badge">👑 организатор</span>
      </div>

      <div class="draw-block">
        <div class="draw-row">
          <span>Подтвердили выбор</span>
          <strong>${box.confirmedCount} из ${box.memberCount}</strong>
        </div>
        <div class="progress progress-sm"><span style="width:${
          box.memberCount ? Math.round((box.confirmedCount / box.memberCount) * 100) : 0
        }%"></span></div>
        ${
          isDrawn
            ? '<p class="hint">Жеребьёвка завершена. Состав и желания зафиксированы.</p>'
            : `<button class="btn btn-primary btn-wide" id="btn-draw" ${box.canDraw ? '' : 'disabled'}>
                ✨ Провести жеребьёвку
              </button>
              <p class="hint">${
                box.drawBlockReason ||
                'Можно провести вручную в любой момент — или дождаться автожеребьёвки.'
              }</p>`
        }
      </div>

      ${
        !isDrawn
          ? `<div class="manage-section" id="unconfirmed-block">
              <h3>Ещё не подтвердили</h3>
              ${
                unconfirmed.length
                  ? `<p class="muted small">${unconfirmed
                      .map((member) => esc(member.name))
                      .join(', ')}</p>
                     <button class="btn btn-ghost btn-sm" id="btn-remind">📋 Скопировать напоминание</button>`
                  : '<p class="hint">Все участники подтвердили выбор — можно проводить жеребьёвку.</p>'
              }
            </div>`
          : ''
      }

      <label class="switch-row switch-compact">
        <input type="checkbox" id="toggle-auto" ${box.autoDraw ? 'checked' : ''} ${
          isDrawn ? 'disabled' : ''
        }>
        <span class="switch"></span>
        <span class="switch-text">
          <strong>Автожеребьёвка</strong>
          <small>Запустить, когда все подтвердят</small>
        </span>
      </label>

      <div class="manage-section">
        <h3>Исключения</h3>
        <p class="muted small">Пары, которые не должны дарить друг другу: супруги, родственники, начальник и подчинённый.</p>
        ${
          exclusions.length
            ? `<ul class="exclusion-list">
                ${exclusions
                  .map(
                    (pair) => `
                    <li>
                      <span>${esc(pair.aName)} <span class="muted">↔</span> ${esc(pair.bName)}</span>
                      ${
                        isDrawn
                          ? ''
                          : `<button class="icon-btn icon-btn-danger" data-remove-exclusion="${pair.aId}:${pair.bId}" title="Убрать исключение" aria-label="Убрать исключение">✕</button>`
                      }
                    </li>`,
                  )
                  .join('')}
              </ul>`
            : '<p class="hint">Исключений нет.</p>'
        }
        ${
          !isDrawn && data.members.length >= 2
            ? `<div class="inline-form exclusion-form">
                <select id="exclusion-a" aria-label="Первый участник">${memberOptions(
                  data.members[0] ? data.members[0].id : null,
                )}</select>
                <span class="muted">↔</span>
                <select id="exclusion-b" aria-label="Второй участник">${memberOptions(
                  data.members[1] ? data.members[1].id : null,
                )}</select>
                <button class="btn btn-ghost btn-sm" id="btn-add-exclusion">Добавить</button>
              </div>`
            : ''
        }
      </div>

      <div class="manage-section">
        <h3>Соорганизаторы</h3>
        <p class="muted small">Помогают вести коробку и тоже видят карту назначений.</p>
        <ul class="organizer-list">
          ${(box.organizers || [])
            .map(
              (organizer) => `
              <li>
                <span>${esc(organizer.name)}${
                  organizer.isPrimary ? ' <span class="muted">· создатель</span>' : ''
                }</span>
                ${
                  organizer.isPrimary
                    ? ''
                    : `<button class="icon-btn icon-btn-danger" data-remove-organizer="${organizer.id}" title="Снять с роли" aria-label="Снять ${esc(
                        organizer.name,
                      )} с роли соорганизатора">✕</button>`
                }
              </li>`,
            )
            .join('')}
        </ul>
        ${
          eligibleOrganizers.length
            ? `<div class="inline-form">
                <select id="organizer-select" aria-label="Новый соорганизатор">
                  ${eligibleOrganizers
                    .map(
                      (member) =>
                        `<option value="${member.id}">${esc(member.name)}</option>`,
                    )
                    .join('')}
                </select>
                <button class="btn btn-ghost btn-sm" id="btn-add-organizer">Назначить</button>
              </div>`
            : ''
        }
      </div>

      <div class="manage-actions">
        <button class="btn btn-ghost btn-sm" id="btn-settings">Настройки</button>
        <button class="btn btn-ghost btn-sm" id="btn-regen">Новый код</button>
        <button class="btn btn-danger btn-sm" id="btn-delete">Удалить</button>
      </div>
    </section>`;
}

function membershipActions(data) {
  const { box, me } = data;
  if (!me.joined || box.isOrganizer || box.state !== 'collecting') return '';

  return `
    <section class="card panel danger-zone">
      <h2>Выйти из коробки</h2>
      <p class="muted small">Можно покинуть коробку, пока не началась жеребьёвка.</p>
      <button class="btn btn-ghost btn-sm" id="btn-leave">Покинуть коробку</button>
    </section>`;
}

function bindBoxPage(data) {
  const { box, me } = data;

  app.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', () => copyText(button.dataset.copy));
  });

  const copyLinkButton = document.getElementById('btn-copy-link');
  if (copyLinkButton) {
    copyLinkButton.addEventListener('click', () => {
      copyText(inviteUrl(box.code), 'Ссылка-приглашение скопирована');
    });
  }

  const qrButton = document.getElementById('btn-show-qr');
  if (qrButton) {
    qrButton.addEventListener('click', () => openInviteModal(box));
  }

  startCountdown();
  bindWishlistEditor();

  if (box.state !== 'drawn' && me.joined) {
    const textarea = document.getElementById('wish-input');
    const counter = document.getElementById('wish-counter');
    const confirmButton = document.getElementById('btn-confirm-wish');
    const saveButton = document.getElementById('btn-save-wish');

    const updateCounter = () => {
      if (!textarea) return;
      if (counter) counter.textContent = `${textarea.value.length} / 1000`;
      if (confirmButton) confirmButton.disabled = !textarea.value.trim();
    };
    if (textarea) {
      textarea.addEventListener('input', updateCounter);
      updateCounter();
    }

    if (saveButton) {
      saveButton.addEventListener('click', async () => {
        const wish = textarea.value.trim();
        if (!wish) {
          toast('Сначала напишите желание', 'error');
          return;
        }
        await withBusy(saveButton, async () => {
          try {
            await api(`/api/boxes/${box.id}/wish`, {
              method: 'POST',
              body: { wish, wishlist: readWishlist() },
            });
            toast('Черновик сохранён', 'success');
            await renderBox(box.id);
          } catch (error) {
            handleError(error);
          }
        });
      });
    }

    if (confirmButton) {
      confirmButton.addEventListener('click', async () => {
        const wish = textarea.value.trim();
        if (!wish) {
          toast('Сначала напишите желание', 'error');
          return;
        }
        await withBusy(confirmButton, async () => {
          try {
            const result = await api(`/api/boxes/${box.id}/confirm`, {
              method: 'POST',
              body: { wish, wishlist: readWishlist() },
            });
            if (result.autoDrawn) {
              burstConfetti(150);
              toast('Все подтвердили! Жеребьёвка уже прошла ✨', 'success', 6000);
            } else {
              toast('Выбор подтверждён. Теперь ждём остальных ❄', 'success');
            }
            await renderBox(box.id);
          } catch (error) {
            handleError(error);
          }
        });
      });
    }
  }

  const editWishForm = document.getElementById('edit-wish-form');
  if (editWishForm) {
    const textarea = editWishForm.querySelector('#wish-input');
    const counter = editWishForm.querySelector('#wish-counter');
    const updateCounter = () => {
      if (textarea && counter) counter.textContent = `${textarea.value.length} / 1000`;
    };
    if (textarea) {
      textarea.addEventListener('input', updateCounter);
      updateCounter();
    }

    editWishForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const wish = textarea.value.trim();
      const submit = editWishForm.querySelector('button[type="submit"]');
      await withBusy(submit, async () => {
        try {
          await api(`/api/boxes/${box.id}/wish`, {
            method: 'POST',
            body: { wish, wishlist: readWishlist() },
          });
          toast('Желание обновлено — Санта увидит изменения', 'success');
          await renderBox(box.id);
        } catch (error) {
          handleError(error);
        }
      });
    });
  }

  const revealButton = document.getElementById('btn-reveal');
  if (revealButton) {
    revealButton.addEventListener('click', () => {
      setRevealed(box.id, true);
      document.getElementById('reveal-card').classList.add('is-revealed');
      burstConfetti(90);
      toast(`Ваш подопечный — ${me.assigned.name} 🎅`, 'success', 5000);
    });
  }

  const drawButton = document.getElementById('btn-draw');
  if (drawButton) {
    drawButton.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Провести жеребьёвку?',
        message:
          'Каждый участник получит подопечного, состав коробки и исключения будут зафиксированы. Дописать желание после жеребьёвки можно будет — Санта увидит изменения.',
        confirmText: 'Провести жеребьёвку',
      });
      if (!confirmed) return;

      await withBusy(drawButton, async () => {
        try {
          await api(`/api/boxes/${box.id}/draw`, { method: 'POST', body: {} });
          burstConfetti(180);
          toast('Жеребьёвка проведена! Подарки уже ищут своих героев ✨', 'success', 6000);
          await renderBox(box.id);
        } catch (error) {
          handleError(error);
        }
      });
    });
  }

  const autoToggle = document.getElementById('toggle-auto');
  if (autoToggle) {
    autoToggle.addEventListener('change', async () => {
      try {
        await api(`/api/boxes/${box.id}`, {
          method: 'PATCH',
          body: { autoDraw: autoToggle.checked },
        });
        toast(
          autoToggle.checked
            ? 'Автожеребьёвка включена — запустится, когда все подтвердят'
            : 'Автожеребьёвка выключена. Провести жеребьёвку можно вручную.',
          'info',
        );
        await renderBox(box.id);
      } catch (error) {
        autoToggle.checked = !autoToggle.checked;
        handleError(error);
      }
    });
  }

  const remindButton = document.getElementById('btn-remind');
  if (remindButton) {
    remindButton.addEventListener('click', () => {
      const names = (data.unconfirmed || []).map((member) => member.name);
      const message =
        `Привет! Напоминаю про «${box.name}»: осталось подтвердить выбор — ${names.join(', ')}. ` +
        `Зайдите на сайт и подтвердите желание: ${inviteUrl(box.code)}`;
      copyText(message, 'Напоминание скопировано — вставьте его в рабочий чат');
    });
  }

  const addExclusionButton = document.getElementById('btn-add-exclusion');
  if (addExclusionButton) {
    addExclusionButton.addEventListener('click', async () => {
      const aId = Number(document.getElementById('exclusion-a').value);
      const bId = Number(document.getElementById('exclusion-b').value);
      if (aId === bId) {
        toast('Выберите двух разных участников', 'error');
        return;
      }
      await withBusy(addExclusionButton, async () => {
        try {
          await api(`/api/boxes/${box.id}/exclusions`, {
            method: 'POST',
            body: { aId, bId },
          });
          toast('Исключение добавлено', 'success');
          await renderBox(box.id);
        } catch (error) {
          handleError(error);
        }
      });
    });
  }

  app.querySelectorAll('[data-remove-exclusion]').forEach((button) => {
    button.addEventListener('click', async () => {
      const [aId, bId] = button.dataset.removeExclusion.split(':').map(Number);
      try {
        await api(`/api/boxes/${box.id}/exclusions/${aId}/${bId}`, { method: 'DELETE' });
        toast('Исключение убрано', 'info');
        await renderBox(box.id);
      } catch (error) {
        handleError(error);
      }
    });
  });

  const addOrganizerButton = document.getElementById('btn-add-organizer');
  if (addOrganizerButton) {
    addOrganizerButton.addEventListener('click', async () => {
      const select = document.getElementById('organizer-select');
      const userId = Number(select.value);
      await withBusy(addOrganizerButton, async () => {
        try {
          await api(`/api/boxes/${box.id}/organizers`, {
            method: 'POST',
            body: { userId },
          });
          toast('Соорганизатор назначен', 'success');
          await renderBox(box.id);
        } catch (error) {
          handleError(error);
        }
      });
    });
  }

  app.querySelectorAll('[data-remove-organizer]').forEach((button) => {
    button.addEventListener('click', async () => {
      const userId = Number(button.dataset.removeOrganizer);
      try {
        await api(`/api/boxes/${box.id}/organizers/${userId}`, { method: 'DELETE' });
        toast('Соорганизатор снят с роли', 'info');
        await renderBox(box.id);
      } catch (error) {
        handleError(error);
      }
    });
  });

  app.querySelectorAll('[data-remove]').forEach((button) => {
    button.addEventListener('click', async () => {
      const member = data.members.find((item) => item.id === Number(button.dataset.remove));
      if (!member) return;
      const confirmed = await confirmDialog({
        title: 'Исключить участника?',
        message: `${member.name} покинет коробку и не сможет получить подопечного. Вернуться можно будет по коду приглашения.`,
        confirmText: 'Исключить',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/boxes/${box.id}/members/${member.id}`, { method: 'DELETE' });
        toast(`${member.name} исключён(а) из коробки`, 'info');
        await renderBox(box.id);
      } catch (error) {
        handleError(error);
      }
    });
  });

  const settingsButton = document.getElementById('btn-settings');
  if (settingsButton) {
    settingsButton.addEventListener('click', () => openBoxSettings(data));
  }

  const regenButton = document.getElementById('btn-regen');
  if (regenButton) {
    regenButton.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Создать новый код?',
        message: 'Старый код приглашения перестанет работать. Уже добавленные участники останутся в коробке.',
        confirmText: 'Создать новый код',
      });
      if (!confirmed) return;
      try {
        await api(`/api/boxes/${box.id}/regenerate-code`, { method: 'POST', body: {} });
        toast('Код приглашения обновлён', 'success');
        await renderBox(box.id);
      } catch (error) {
        handleError(error);
      }
    });
  }

  const deleteButton = document.getElementById('btn-delete');
  if (deleteButton) {
    deleteButton.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Удалить коробку?',
        message:
          'Коробка и все её участники, желания и назначения будут удалены без возможности восстановления.',
        confirmText: 'Удалить коробку',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/boxes/${box.id}`, { method: 'DELETE' });
        toast('Коробка удалена', 'info');
        go('#/');
      } catch (error) {
        handleError(error);
      }
    });
  }

  const leaveButton = document.getElementById('btn-leave');
  if (leaveButton) {
    leaveButton.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Покинуть коробку?',
        message: 'Вы сможете вернуться позже по коду приглашения, пока не началась жеребьёвка.',
        confirmText: 'Покинуть',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/boxes/${box.id}/leave`, { method: 'POST', body: {} });
        toast('Вы покинули коробку', 'info');
        go('#/');
      } catch (error) {
        handleError(error);
      }
    });
  }

  bindChat(data);
}

function openBoxSettings(data) {
  const { box } = data;
  const dialog = openModal({
    title: 'Настройки коробки',
    subtitle: 'Название, описание и бюджет видны всем участникам.',
    content: `
      <form class="form" id="settings-form">
        <label class="field">
          <span>Название</span>
          <input name="name" maxlength="60" required value="${esc(box.name)}">
        </label>
        <label class="field">
          <span>Описание</span>
          <input name="description" maxlength="300" value="${esc(box.description)}">
        </label>
        <label class="field">
          <span>Бюджет подарка</span>
          <input name="budget" maxlength="60" value="${esc(box.budget)}" placeholder="до 1 500 ₽">
        </label>
        <div class="field-row">
          <label class="field">
            <span>Регистрация до</span>
            <input name="registrationDeadline" type="datetime-local" value="${esc(
              toLocalInput(box.registrationDeadline),
            )}" ${box.state === 'drawn' ? 'disabled' : ''}>
          </label>
          <label class="field">
            <span>Обмен подарками</span>
            <input name="exchangeAt" type="datetime-local" value="${esc(
              toLocalInput(box.exchangeAt),
            )}">
          </label>
        </div>
        <p class="hint">Дедлайн регистрации запускает автожеребьёвку, даже если кто-то не подтвердил выбор.</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Отмена</button>
          <button type="submit" class="btn btn-primary">Сохранить</button>
        </div>
      </form>`,
  });

  const form = dialog.querySelector('#settings-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const formData = new FormData(form);
    const submit = form.querySelector('button[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const body = {
          name: String(formData.get('name') || '').trim(),
          description: String(formData.get('description') || '').trim(),
          budget: String(formData.get('budget') || '').trim(),
        };
        if (formData.has('registrationDeadline')) {
          body.registrationDeadline = String(formData.get('registrationDeadline') || '');
        }
        if (formData.has('exchangeAt')) {
          body.exchangeAt = String(formData.get('exchangeAt') || '');
        }
        await api(`/api/boxes/${box.id}`, { method: 'PATCH', body });
        closeModal();
        toast('Настройки сохранены', 'success');
        await renderBox(box.id);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* приглашение: ссылка и QR-код                                       */
/* ------------------------------------------------------------------ */

function openInviteModal(box) {
  const url = inviteUrl(box.code);
  const dialog = openModal({
    title: 'Пригласить в коробку',
    subtitle: 'Покажите QR-код на экране в офисе или отправьте ссылку — человек сразу попадёт к регистрации.',
    content: `
      <div class="invite-modal">
        <div class="qr-slot" id="qr-slot"></div>
        <label class="field">
          <span>Ссылка-приглашение</span>
          <input id="invite-url" readonly value="${esc(url)}">
        </label>
        <p class="invite-code muted">Код: <strong>${esc(box.code)}</strong></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Закрыть</button>
          <button type="button" class="btn btn-primary" id="btn-copy-invite">Скопировать ссылку</button>
        </div>
      </div>`,
  });

  const slot = dialog.querySelector('#qr-slot');
  try {
    if (typeof qrcode === 'function') {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      slot.innerHTML = qr.createSvgTag({
        cellSize: 5,
        margin: 2,
        scalable: true,
        alt: 'QR-код приглашения в коробку',
      });
    }
  } catch {
    slot.textContent = 'QR-код недоступен';
  }

  const input = dialog.querySelector('#invite-url');
  input.addEventListener('focus', () => input.select());
  dialog.querySelector('#btn-copy-invite').addEventListener('click', () => {
    copyText(url, 'Ссылка-приглашение скопирована');
  });
}

/* ------------------------------------------------------------------ */
/* admin                                                              */
/* ------------------------------------------------------------------ */

async function renderAdmin() {
  const data = await api('/api/admin/overview');
  state.admin = data;
  state.view = 'admin';
  document.title = 'Админ-панель — Тайный Санта';

  app.innerHTML = `
    <section class="page">
      <div class="page-head">
        <div>
          <p class="eyebrow">Глобальный администратор</p>
          <h1>Админ-панель</h1>
          <p class="muted">Все коробки, участники и жеребьёвки в одном месте.</p>
        </div>
        <div class="admin-seal">🎅 Дед Мороз<br><span>полный доступ</span></div>
      </div>

      <div class="stats-row">
        <div class="stat-card card"><span class="stat-icon">🎄</span><div><strong>${data.stats.boxes}</strong><small>${plural(
          data.stats.boxes,
          'коробка',
          'коробки',
          'коробок',
        )}</small></div></div>
        <div class="stat-card card"><span class="stat-icon">👥</span><div><strong>${data.stats.users}</strong><small>${plural(
          data.stats.users,
          'пользователь',
          'пользователя',
          'пользователей',
        )}</small></div></div>
        <div class="stat-card card"><span class="stat-icon">🤝</span><div><strong>${
          data.stats.participants
        }</strong><small>участий в коробках</small></div></div>
        <div class="stat-card card"><span class="stat-icon">✨</span><div><strong>${data.stats.drawn}</strong><small>жеребьёвок завершено</small></div></div>
      </div>

      <div class="section-head">
        <h2>Все коробки</h2>
        <span class="muted small">Полный доступ к управлению</span>
      </div>

      ${
        data.boxes.length
          ? `<div class="admin-list">${data.boxes.map(adminRow).join('')}</div>`
          : '<div class="card empty-state"><div class="empty-icon">🌨️</div><h2>Коробок пока нет</h2><p class="muted">Как только пользователи создадут коробки, они появятся здесь.</p></div>'
      }
    </section>`;

  app.querySelectorAll('[data-open]').forEach((button) => {
    button.addEventListener('click', () => go(`#/box/${button.dataset.open}`));
  });

  app.querySelectorAll('[data-admin-draw]').forEach((button) => {
    button.addEventListener('click', async () => {
      const boxId = Number(button.dataset.adminDraw);
      const box = data.boxes.find((item) => item.id === boxId);
      if (!box) return;
      const confirmed = await confirmDialog({
        title: `Жеребьёвка: «${box.name}»`,
        message: `Будут распределены ${box.memberCount} ${membersWord(
          box.memberCount,
        )}. Проведите её, только когда все желания написаны и проверены.`,
        confirmText: 'Провести',
      });
      if (!confirmed) return;
      await withBusy(button, async () => {
        try {
          await api(`/api/boxes/${boxId}/draw`, { method: 'POST', body: {} });
          burstConfetti(140);
          toast('Жеребьёвка проведена ✨', 'success');
          await renderAdmin();
        } catch (error) {
          handleError(error);
        }
      });
    });
  });

  app.querySelectorAll('[data-admin-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const boxId = Number(button.dataset.adminDelete);
      const box = data.boxes.find((item) => item.id === boxId);
      if (!box) return;
      const confirmed = await confirmDialog({
        title: 'Удалить коробку?',
        message: `Коробка «${box.name}» и все её данные будут удалены безвозвратно.`,
        confirmText: 'Удалить',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/boxes/${boxId}`, { method: 'DELETE' });
        toast('Коробка удалена', 'info');
        await renderAdmin();
      } catch (error) {
        handleError(error);
      }
    });
  });
}

function adminRow(box) {
  const isDrawn = box.state === 'drawn';
  const canDraw = !isDrawn && box.memberCount >= 2 && box.wishCount === box.memberCount;
  const reason =
    isDrawn
      ? 'Уже проведена'
      : box.memberCount < 2
        ? 'Мало участников'
        : box.wishCount < box.memberCount
          ? 'Не все желания заполнены'
          : '';

  return `
    <article class="admin-row card">
      <div class="admin-row-main">
        <span class="admin-row-icon">${isDrawn ? '✨' : '🎁'}</span>
        <div>
          <h3>${esc(box.name)}</h3>
          <p class="muted small">
            Организатор: <strong>${esc(box.organizer.name)}</strong>
            ${box.description ? ` · ${esc(box.description)}` : ''}
          </p>
        </div>
      </div>
      <div class="admin-row-meta">
        <span class="badge ${isDrawn ? 'badge-drawn' : 'badge-collecting'}">${
          isDrawn ? 'Проведена' : 'Сбор'
        }</span>
        <span class="chip">👥 ${box.memberCount}</span>
        <span class="chip">✓ ${box.confirmedCount}</span>
        <span class="chip">📝 ${box.wishCount}</span>
      </div>
      <div class="admin-row-actions">
        <button class="btn btn-ghost btn-sm" data-open="${box.id}">Открыть</button>
        <button class="btn btn-primary btn-sm" data-admin-draw="${box.id}" ${
          canDraw ? '' : 'disabled'
        } title="${esc(reason)}">Жеребьёвка</button>
        <button class="btn btn-danger btn-sm" data-admin-delete="${box.id}">Удалить</button>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/* modal & confirm                                                    */
/* ------------------------------------------------------------------ */

let activeModal = null;

function openModal({ title, subtitle = '', content = '', wide = false, onClose = null }) {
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

function closeModal() {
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

function confirmDialog({ title, message, confirmText = 'Подтвердить', danger = false }) {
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

async function copyText(value, message) {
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

/* ------------------------------------------------------------------ */
/* winter effects                                                     */
/* ------------------------------------------------------------------ */

function initStars() {
  const container = document.getElementById('stars');
  if (!container) return;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < 70; i += 1) {
    const star = document.createElement('span');
    star.style.left = `${Math.random() * 100}%`;
    star.style.top = `${Math.random() * 100}%`;
    star.style.setProperty('--size', `${0.8 + Math.random() * 1.8}px`);
    star.style.setProperty('--dur', `${2.5 + Math.random() * 4}s`);
    star.style.setProperty('--delay', `${Math.random() * 5}s`);
    star.style.opacity = String(0.25 + Math.random() * 0.6);
    fragment.appendChild(star);
  }
  container.appendChild(fragment);
}

function initSnow() {
  const canvas = document.getElementById('snow');
  if (!canvas) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;

  const context = canvas.getContext('2d');
  let width = 0;
  let height = 0;
  let dpr = 1;
  let flakes = [];

  const buildFlakes = () => {
    const count = Math.min(150, Math.round((width * height) / 14000));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      radius: 0.7 + Math.random() * 2.2,
      speed: 0.25 + Math.random() * 0.9,
      drift: -0.35 + Math.random() * 0.7,
      wobble: Math.random() * Math.PI * 2,
      alpha: 0.25 + Math.random() * 0.6,
    }));
  };

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildFlakes();
  };

  resize();
  window.addEventListener('resize', resize);

  let last = performance.now();
  const frame = (now) => {
    const delta = Math.min(48, now - last);
    last = now;
    context.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      flake.wobble += 0.012;
      flake.y += (flake.speed * delta) / 16;
      flake.x += ((flake.drift + Math.sin(flake.wobble) * 0.35) * delta) / 16;
      if (flake.y > height + 6) {
        flake.y = -6;
        flake.x = Math.random() * width;
      }
      if (flake.x < -6) flake.x = width + 6;
      if (flake.x > width + 6) flake.x = -6;
      context.beginPath();
      context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      context.fillStyle = `rgba(226, 238, 255, ${flake.alpha})`;
      context.fill();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function burstConfetti(count = 120) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.getElementById('confetti');
  if (!canvas) return;
  const context = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);

  const colors = ['#f3d381', '#e8b84f', '#e05a5a', '#48d99b', '#7fb0ff', '#ffffff'];
  const particles = Array.from({ length: count }, () => ({
    x: width / 2 + (Math.random() - 0.5) * width * 0.4,
    y: height * 0.35 + (Math.random() - 0.5) * 60,
    vx: (Math.random() - 0.5) * 11,
    vy: -5 - Math.random() * 8,
    gravity: 0.22 + Math.random() * 0.12,
    size: 3 + Math.random() * 5,
    rotation: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.25,
    color: colors[Math.floor(Math.random() * colors.length)],
    life: 1,
  }));

  let start = null;
  const tick = (now) => {
    if (start === null) start = now;
    const elapsed = now - start;
    context.clearRect(0, 0, width, height);

    for (const particle of particles) {
      particle.vy += particle.gravity;
      particle.vx *= 0.995;
      particle.x += particle.vx;
      particle.y += particle.vy;
      particle.rotation += particle.spin;
      particle.life = Math.max(0, 1 - elapsed / 2600);
      if (particle.y > height + 30) continue;

      context.save();
      context.translate(particle.x, particle.y);
      context.rotate(particle.rotation);
      context.globalAlpha = particle.life;
      context.fillStyle = particle.color;
      context.fillRect(-particle.size / 2, -particle.size / 2, particle.size, particle.size * 0.6);
      context.restore();
    }

    if (elapsed < 2800) {
      requestAnimationFrame(tick);
    } else {
      context.clearRect(0, 0, width, height);
    }
  };
  requestAnimationFrame(tick);
}

/* ------------------------------------------------------------------ */
/* boot                                                               */
/* ------------------------------------------------------------------ */

function bindGlobal() {
  document.getElementById('btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST', body: {} });
    } catch {
      /* ignore */
    }
    state.user = null;
    state.box = null;
    state.boxes = [];
    state.admin = null;
    updateShell();
    toast('Вы вышли из аккаунта', 'info');
    location.hash = '#/';
    renderAuth();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && activeModal) closeModal();
  });

  window.addEventListener('hashchange', () => {
    renderRoute();
  });

  // Delegated handlers for empty-state buttons, which appear after render.
  app.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.id === 'btn-create-empty') openCreateBox();
    if (target.id === 'btn-join-empty') openJoinBox();
  });
}

async function boot() {
  initStars();
  initSnow();
  bindGlobal();

  try {
    const data = await api('/api/me');
    state.user = data.user;
  } catch {
    state.user = null;
  }

  updateShell();
  await renderRoute();
}

boot();
