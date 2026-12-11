import { api, withBusy } from './api.js';
import { toast, openModal, closeModal, copyText } from './ui.js';
import {
  esc,
  plural,
  membersWord,
  sumUnread,
} from './utils.js';
import { formatDate, formatDateTime, toIsoOrEmpty } from './dates.js';
import { state, go, setPageTitle } from './state.js';

export async function renderDashboard() {
  const data = await api('/api/boxes');
  state.boxes = data.boxes;
  state.view = 'dashboard';
  setPageTitle('Тайный Санта', sumUnread(state.boxes));

  const totalMembers = state.boxes.reduce((sum, box) => sum + box.memberCount, 0);
  const totalDrawn = state.boxes.filter((box) => box.state === 'drawn').length;
  const myBoxes = state.boxes.filter((box) => box.joined).length;

  const app = document.getElementById('app');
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

export function openCreateBox() {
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
        <p class="hint">Даты вводятся в вашем часовом поясе. Если указать дату регистрации, автожеребьёвка пройдёт в этот момент даже без подтверждения всех участников.</p>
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
            registrationDeadline: toIsoOrEmpty(data.get('registrationDeadline')),
            exchangeAt: toIsoOrEmpty(data.get('exchangeAt')),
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

export function openJoinBox() {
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

/**
 * Присоединение по ссылке-приглашению. Код сохраняется, пока человек
 * регистрируется, и применяется сразу после входа.
 */
export async function joinPendingBox() {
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

export async function afterAuth() {
  if (state.pendingJoin) {
    await joinPendingBox();
    return;
  }
  go('#/');
}
