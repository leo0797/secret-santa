import { initials, avatarHue } from './utils.js';

export const state = {
  user: null,
  authMode: 'login',
  boxes: [],
  box: null,
  admin: null,
  view: 'auth',
  pendingJoin: null,
};

export const app = document.getElementById('app');
export const topbar = document.getElementById('topbar');
export const footer = document.getElementById('footer');
export const toasts = document.getElementById('toasts');
export const modalRoot = document.getElementById('modal-root');

let chatPoller = null;
let chatPollFn = null;
let countdownTimer = null;

export function stopChatPolling() {
  if (chatPoller) {
    clearInterval(chatPoller);
    chatPoller = null;
  }
  chatPollFn = null;
}

export function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

/** Регистрирует таймер обратного отсчёта, чтобы stopCountdown() его снял. */
export function registerCountdown(timer) {
  stopCountdown();
  countdownTimer = timer;
}

/**
 * Опрос чата останавливается, когда вкладка скрыта, и сразу возобновляется
 * при возвращении — лишние запросы не тратят батарею и трафик.
 */
export function startChatPolling(poll) {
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

/* Счётчик непрочитанных в заголовке вкладки: «(2) Тайный Санта». */
const page = { title: 'Тайный Санта', unread: 0 };

function applyTitle() {
  document.title = `${page.unread > 0 ? `(${page.unread}) ` : ''}${page.title}`;
}

export function setPageTitle(title, unread = 0) {
  page.title = title;
  page.unread = Math.max(0, Number(unread) || 0);
  applyTitle();
}

export function setPageUnread(unread) {
  page.unread = Math.max(0, Number(unread) || 0);
  applyTitle();
}

/* main.js подключает сюда renderRoute, чтобы go() мог перерисовать текущий экран. */
export const router = { render: null };

export function go(hash) {
  if (location.hash === hash) {
    if (router.render) router.render();
  } else {
    location.hash = hash;
  }
}

export function updateShell() {
  const loggedIn = Boolean(state.user);
  topbar.hidden = !loggedIn;
  if (!loggedIn) return;

  document.getElementById('user-name').textContent = state.user.name;
  document.getElementById('user-avatar').textContent = initials(state.user.name);
  document
    .getElementById('user-avatar')
    .style.setProperty('--avatar-hue', avatarHue(state.user.name));
  document.getElementById('admin-badge').hidden = state.user.role !== 'admin';
  document.getElementById('nav-admin').hidden = state.user.role !== 'admin';
  const profileButton = document.getElementById('btn-profile');
  if (profileButton) profileButton.hidden = false;
}

export function updateNav() {
  const hash = location.hash.slice(1) || '/';
  const admin = hash === '/admin';
  document.querySelectorAll('[data-nav]').forEach((link) => {
    const isDashboard = link.dataset.nav === 'dashboard';
    link.classList.toggle('active', isDashboard ? !admin : admin);
  });
  document.getElementById('nav-admin').hidden = !state.user || state.user.role !== 'admin';
}
