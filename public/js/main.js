import { api } from './api.js';
import { toast } from './ui.js';
import { state, router, go, updateShell, updateNav, stopChatPolling, stopCountdown } from './state.js';
import { renderAuth, handleError } from './auth.js';
import { renderDashboard, openCreateBox, openJoinBox } from './dashboard.js';
import { renderBox } from './box.js';
import { renderAdmin } from './admin.js';
import { initStars, initSnow } from './effects.js';
import { bindProfileButton } from './profile.js';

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

router.render = renderRoute;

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

  window.addEventListener('hashchange', renderRoute);

  // Делегированные обработчики для кнопок пустого состояния: они появляются
  // уже после отрисовки дашборда.
  document.getElementById('app').addEventListener('click', (event) => {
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
  bindProfileButton();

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
