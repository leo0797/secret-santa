import { api, withBusy } from './api.js';
import { esc, sumUnread } from './utils.js';
import { formatChatTime } from './dates.js';
import { startChatPolling, setPageUnread } from './state.js';
import { handleError } from './auth.js';

export function chatSection(data) {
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

export function bindChat(data) {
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
    setPageUnread(sumUnread(chats));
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
