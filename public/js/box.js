import { api, withBusy } from './api.js';
import { toast, openModal, closeModal, confirmDialog, copyText } from './ui.js';
import {
  esc,
  initials,
  avatarStyle,
  membersWord,
  wishlistList,
  wishlistEditor,
  bindWishlistEditor,
  readWishlist,
  sumUnread,
} from './utils.js';
import {
  parseDate,
  formatDate,
  formatDateTime,
  toLocalInput,
  toIsoOrEmpty,
  countdownText,
} from './dates.js';
import { state, go, registerCountdown, setPageTitle } from './state.js';
import { burstConfetti } from './effects.js';
import { chatSection, bindChat } from './chat.js';
import { handleError } from './auth.js';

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

function bannerDismissed(boxId) {
  try {
    return localStorage.getItem(`santa:drawBanner:${boxId}:${state.user.id}`) === '1';
  } catch {
    return false;
  }
}

function dismissBanner(boxId) {
  try {
    localStorage.setItem(`santa:drawBanner:${boxId}:${state.user.id}`, '1');
  } catch {
    /* private mode */
  }
}

function inviteUrl(code) {
  return `${location.origin}${location.pathname}#/join/${encodeURIComponent(code)}`;
}

function revealWard(box, me) {
  setRevealed(box.id, true);
  const card = document.getElementById('reveal-card');
  if (card) card.classList.add('is-revealed');
  const banner = document.getElementById('draw-banner');
  if (banner) banner.remove();
  burstConfetti(90);
  toast(`Ваш подопечный — ${me.assigned.name} 🎅`, 'success', 5000);
}

export async function renderBox(boxId) {
  const data = await api(`/api/boxes/${boxId}`);
  state.box = data;
  state.view = 'box';
  const { box, me } = data;
  setPageTitle(
    `${box.name} — Тайный Санта`,
    me.chats ? sumUnread(me.chats) : 0,
  );

  const progress = box.memberCount
    ? Math.round(((box.state === 'drawn' ? box.memberCount : box.confirmedCount) / box.memberCount) * 100)
    : 0;
  const isDrawn = box.state === 'drawn';

  const app = document.getElementById('app');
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
              ${box.noMutualPairs ? '<span class="chip">🚫 Без взаимных пар</span>' : ''}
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
      ${drawBanner(data)}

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
  registerCountdown(setInterval(tick, 1000));
}

function drawBanner(data) {
  const { box, me } = data;
  if (box.state !== 'drawn' || !me.joined || !me.assigned) return '';
  if (isRevealed(box.id) || bannerDismissed(box.id)) return '';

  return `
    <section class="card draw-banner" id="draw-banner">
      <div class="draw-banner-icon" aria-hidden="true">🎁</div>
      <div class="draw-banner-text">
        <strong>Жеребьёвка прошла — откройте подопечного</strong>
        <small>Узнайте, кому вы дарите, и посмотрите его желание.</small>
      </div>
      <div class="draw-banner-actions">
        <button class="btn btn-primary btn-sm" id="btn-open-ward">Открыть подопечного</button>
        <button class="btn btn-ghost btn-sm" data-dismiss-banner>Позже</button>
      </div>
    </section>`;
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

function giftTracker(me) {
  if (!me.assigned) return '';
  return `
    <div class="gift-tracker" id="gift-tracker">
      <p class="gift-tracker-title">Отметки о подарке <span class="muted small">приватно, организатор видит только общий счётчик</span></p>
      <label class="check-row">
        <input type="checkbox" id="gift-bought" ${me.giftBought ? 'checked' : ''}>
        <span>Купил(а) подарок</span>
      </label>
      <label class="check-row">
        <input type="checkbox" id="gift-delivered" ${me.giftDelivered ? 'checked' : ''}>
        <span>Вручил(а) подарок</span>
      </label>
    </div>`;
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
        ${giftTracker(me)}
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
  const missingWishes = data.missingWishes || [];
  const giftStats = data.giftStats;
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

  const giftPercent = giftStats && giftStats.total
    ? Math.round((giftStats.bought / giftStats.total) * 100)
    : 0;
  const deliveredPercent = giftStats && giftStats.total
    ? Math.round((giftStats.delivered / giftStats.total) * 100)
    : 0;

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

      <label class="switch-row switch-compact">
        <input type="checkbox" id="toggle-no-mutual" ${box.noMutualPairs ? 'checked' : ''} ${
          isDrawn ? 'disabled' : ''
        }>
        <span class="switch"></span>
        <span class="switch-text">
          <strong>Запретить взаимные пары</strong>
          <small>Никто не дарит подарок в ответ своему Санте</small>
        </span>
      </label>

      ${
        !isDrawn
          ? `<div class="manage-section" id="missing-wishes-block">
              <h3>Не написали желание</h3>
              ${
                missingWishes.length
                  ? `<p class="muted small">${missingWishes
                      .map((member) => esc(member.name))
                      .join(', ')}</p>
                     <button class="btn btn-ghost btn-sm" id="btn-remind-wish">📋 Напомнить про желание</button>`
                  : '<p class="hint">Все участники уже написали желание.</p>'
              }
            </div>`
          : ''
      }

      ${
        !isDrawn
          ? `<div class="manage-section" id="unconfirmed-block">
              <h3>Ещё не подтвердили</h3>
              ${
                unconfirmed.length
                  ? `<p class="muted small">${unconfirmed
                      .map((member) => esc(member.name))
                      .join(', ')}</p>
                     <button class="btn btn-ghost btn-sm" id="btn-remind">📋 Напомнить про подтверждение</button>`
                  : '<p class="hint">Все участники подтвердили выбор — можно проводить жеребьёвку.</p>'
              }
            </div>`
          : ''
      }

      ${
        isDrawn && giftStats
          ? `<div class="manage-section" id="gift-stats-block">
              <h3>Подарки</h3>
              <div class="draw-row"><span>Купили</span><strong>${giftStats.bought} из ${giftStats.total}</strong></div>
              <div class="progress progress-sm"><span style="width:${giftPercent}%"></span></div>
              <div class="draw-row"><span>Вручили</span><strong>${giftStats.delivered} из ${giftStats.total}</strong></div>
              <div class="progress progress-sm"><span style="width:${deliveredPercent}%"></span></div>
              <p class="hint">Отметки участников приватны — вы видите только общий счётчик.</p>
            </div>`
          : ''
      }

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
        <button class="btn btn-ghost btn-sm" id="btn-copy-announce">📋 Скопировать анонс</button>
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

function announceText(box) {
  const lines = [
    `🎁 «${box.name}» — Тайный Санта`,
    box.description ? box.description : '',
    `Присоединяйтесь: ${inviteUrl(box.code)}`,
    `Код приглашения: ${box.code}`,
    box.registrationDeadline ? `Регистрация до: ${formatDateTime(box.registrationDeadline)}` : '',
    box.exchangeAt ? `Обмен подарками: ${formatDateTime(box.exchangeAt)}` : '',
    box.budget ? `Бюджет: ${box.budget}` : '',
    'Напишите желание и подтвердите выбор — жеребьёвка всё сделает сама.',
  ];
  return lines.filter(Boolean).join('\n');
}

function bindBoxPage(data) {
  const { box, me } = data;
  const app = document.getElementById('app');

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

  const bannerButton = document.getElementById('btn-open-ward');
  if (bannerButton) {
    bannerButton.addEventListener('click', () => revealWard(box, me));
  }
  const dismissBannerButton = document.querySelector('[data-dismiss-banner]');
  if (dismissBannerButton) {
    dismissBannerButton.addEventListener('click', () => {
      dismissBanner(box.id);
      const banner = document.getElementById('draw-banner');
      if (banner) banner.remove();
    });
  }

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
    revealButton.addEventListener('click', () => revealWard(box, me));
  }

  const giftBought = document.getElementById('gift-bought');
  const giftDelivered = document.getElementById('gift-delivered');
  if (giftBought && giftDelivered) {
    const saveGift = async () => {
      giftBought.disabled = true;
      giftDelivered.disabled = true;
      try {
        await api(`/api/boxes/${box.id}/gift`, {
          method: 'POST',
          body: { bought: giftBought.checked, delivered: giftDelivered.checked },
        });
        toast('Отметка сохранена', 'success', 2500);
        await renderBox(box.id);
      } catch (error) {
        handleError(error);
      } finally {
        giftBought.disabled = false;
        giftDelivered.disabled = false;
      }
    };
    giftDelivered.addEventListener('change', () => {
      if (giftDelivered.checked) giftBought.checked = true;
      saveGift();
    });
    giftBought.addEventListener('change', () => {
      if (!giftBought.checked) giftDelivered.checked = false;
      saveGift();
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

  const noMutualToggle = document.getElementById('toggle-no-mutual');
  if (noMutualToggle) {
    noMutualToggle.addEventListener('change', async () => {
      try {
        await api(`/api/boxes/${box.id}`, {
          method: 'PATCH',
          body: { noMutualPairs: noMutualToggle.checked },
        });
        toast(
          noMutualToggle.checked
            ? 'Взаимные пары запрещены — жеребьёвка это учтёт'
            : 'Запрет взаимных пар снят',
          'info',
        );
        await renderBox(box.id);
      } catch (error) {
        noMutualToggle.checked = !noMutualToggle.checked;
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

  const remindWishButton = document.getElementById('btn-remind-wish');
  if (remindWishButton) {
    remindWishButton.addEventListener('click', () => {
      const names = (data.missingWishes || []).map((member) => member.name);
      const message =
        `Привет! Напоминаю про «${box.name}»: желание ещё не написали — ${names.join(', ')}. ` +
        `Зайдите на сайт, напишите, что хотите получить в подарок, и подтвердите выбор: ${inviteUrl(box.code)}`;
      copyText(message, 'Напоминание скопировано — вставьте его в рабочий чат');
    });
  }

  const announceButton = document.getElementById('btn-copy-announce');
  if (announceButton) {
    announceButton.addEventListener('click', () => {
      copyText(announceText(box), 'Анонс скопирован — отправьте его коллегам');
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
        <p class="hint">Даты вводятся в вашем часовом поясе и сохраняются как точный момент времени. Дедлайн регистрации запускает автожеребьёвку, даже если кто-то не подтвердил выбор.</p>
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
          body.registrationDeadline = toIsoOrEmpty(formData.get('registrationDeadline'));
        }
        if (formData.has('exchangeAt')) {
          body.exchangeAt = toIsoOrEmpty(formData.get('exchangeAt'));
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
    if (typeof window.qrcode === 'function') {
      const qr = window.qrcode(0, 'M');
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
