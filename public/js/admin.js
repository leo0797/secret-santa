import { api, withBusy } from './api.js';
import { toast, confirmDialog, copyText } from './ui.js';
import { esc, plural, membersWord } from './utils.js';
import { formatDate } from './dates.js';
import { state, go, setPageTitle } from './state.js';
import { burstConfetti } from './effects.js';
import { handleError } from './auth.js';

export async function renderAdmin() {
  const data = await api('/api/admin/overview');
  state.admin = data;
  state.view = 'admin';
  setPageTitle('Админ-панель — Тайный Санта');

  const app = document.getElementById('app');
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
        )}${
          data.stats.blocked ? ` · ${data.stats.blocked} заблок.` : ''
        }</small></div></div>
        <div class="stat-card card"><span class="stat-icon">🤝</span><div><strong>${
          data.stats.participants
        }</strong><small>участий в коробках</small></div></div>
        <div class="stat-card card"><span class="stat-icon">✨</span><div><strong>${data.stats.drawn}</strong><small>жеребьёвок завершено</small></div></div>
        <div class="stat-card card"><span class="stat-icon">🎁</span><div><strong>${
          data.stats.giftsBought
        } / ${data.stats.giftsDelivered}</strong><small>куплено / вручено подарков</small></div></div>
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

      <div class="section-head">
        <h2>Пользователи</h2>
        <span class="muted small">Блокировка действует мгновенно</span>
      </div>
      <div class="admin-users" id="admin-users">
        ${data.users.map(userRow).join('')}
      </div>
    </section>`;

  bindAdmin(data);
}

function adminRow(box) {
  const isDrawn = box.state === 'drawn';
  const canDraw = !isDrawn && box.memberCount >= 2 && box.wishCount === box.memberCount;
  const reason = isDrawn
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
        ${box.noMutualPairs ? '<span class="chip">🚫 пары</span>' : ''}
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

function userRow(user) {
  const isSelf = state.user && user.id === state.user.id;
  return `
    <article class="admin-user card ${user.blocked ? 'is-blocked' : ''}" data-user-id="${user.id}">
      <div class="admin-user-main">
        <span class="admin-user-avatar">${esc(user.name.slice(0, 2).toUpperCase())}</span>
        <div>
          <h3>
            ${esc(user.name)}
            ${user.role === 'admin' ? '<span class="badge badge-drawn">админ</span>' : ''}
            ${user.blocked ? '<span class="badge badge-danger">заблокирован</span>' : ''}
            ${isSelf ? '<span class="badge">это вы</span>' : ''}
          </h3>
          <p class="muted small">
            <code>${esc(user.login)}</code> · создан ${esc(formatDate(user.createdAt))}
            · коробок: ${user.boxCount} · участий: ${user.membershipCount}
          </p>
        </div>
      </div>
      <div class="admin-user-actions">
        ${
          isSelf
            ? ''
            : `<button class="btn btn-ghost btn-sm" data-reset-password="${user.id}">Временный пароль</button>
               <button class="btn btn-ghost btn-sm" data-block="${user.id}">
                 ${user.blocked ? 'Разблокировать' : 'Заблокировать'}
               </button>
               <button class="btn btn-danger btn-sm" data-delete-user="${user.id}">Удалить</button>`
        }
      </div>
    </article>`;
}

function bindAdmin(data) {
  const app = document.getElementById('app');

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

  app.querySelectorAll('[data-reset-password]').forEach((button) => {
    button.addEventListener('click', async () => {
      const user = findUser(data, button.dataset.resetPassword);
      if (!user) return;
      const confirmed = await confirmDialog({
        title: 'Выдать временный пароль?',
        message: `Пароль пользователя ${user.name} будет заменён. Все его сессии завершатся, а новый пароль покажем один раз.`,
        confirmText: 'Выдать пароль',
      });
      if (!confirmed) return;
      await withBusy(button, async () => {
        try {
          const result = await api(`/api/admin/users/${user.id}/reset-password`, {
            method: 'POST',
            body: {},
          });
          await copyText(
            `Логин: ${result.login}\nВременный пароль: ${result.tempPassword}\nСмените его в профиле после входа.`,
            'Временный пароль скопирован — передайте его пользователю',
          );
        } catch (error) {
          handleError(error);
        }
      });
    });
  });

  app.querySelectorAll('[data-block]').forEach((button) => {
    button.addEventListener('click', async () => {
      const user = findUser(data, button.dataset.block);
      if (!user) return;
      const action = user.blocked ? 'Разблокировать' : 'Заблокировать';
      const confirmed = await confirmDialog({
        title: `${action} пользователя?`,
        message: user.blocked
          ? `${user.name} снова сможет войти в аккаунт.`
          : `${user.name} будет разлогинен немедленно и не сможет войти, пока вы не разблокируете аккаунт.`,
        confirmText: action,
        danger: !user.blocked,
      });
      if (!confirmed) return;
      await withBusy(button, async () => {
        try {
          await api(`/api/admin/users/${user.id}/block`, {
            method: 'POST',
            body: { blocked: !user.blocked },
          });
          toast(user.blocked ? 'Аккаунт разблокирован' : 'Аккаунт заблокирован', 'info');
          await renderAdmin();
        } catch (error) {
          handleError(error);
        }
      });
    });
  });

  app.querySelectorAll('[data-delete-user]').forEach((button) => {
    button.addEventListener('click', async () => {
      const user = findUser(data, button.dataset.deleteUser);
      if (!user) return;
      const confirmed = await confirmDialog({
        title: 'Удалить аккаунт?',
        message: `${user.name} и все связанные данные — участия, желания и созданные коробки — будут удалены безвозвратно.`,
        confirmText: 'Удалить аккаунт',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/admin/users/${user.id}`, { method: 'DELETE' });
        toast('Аккаунт удалён', 'info');
        await renderAdmin();
      } catch (error) {
        handleError(error);
      }
    });
  });
}

function findUser(data, id) {
  return data.users.find((user) => user.id === Number(id));
}
