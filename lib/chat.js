'use strict';

const { db, nowIso } = require('./db');
const { HttpError } = require('./http');

const MAX_MESSAGE_LENGTH = 500;
const MAX_MESSAGES_PER_FETCH = 500;
const ROLES = new Set(['santa', 'ward']);

function nameOf(userId) {
  const row = db.prepare('SELECT name FROM users WHERE id = ?').get(userId);
  return row ? row.name : 'Участник';
}

/**
 * Возвращает пару (santa, ward), к которой обращается пользователь.
 * role = 'santa' — диалог со своим подопечным (Санта знает, кому пишет).
 * role = 'ward'  — диалог со своим Тайным Сантой (Санта остаётся анонимным).
 */
function threadFor(boxId, userId, role) {
  if (!ROLES.has(role)) throw new HttpError(400, 'Неизвестный тип диалога');

  const box = db.prepare('SELECT id, state FROM boxes WHERE id = ?').get(boxId);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  if (box.state !== 'drawn') throw new HttpError(409, 'Чат открывается после жеребьёвки');

  const mine = db
    .prepare('SELECT user_id, assigned_to FROM memberships WHERE box_id = ? AND user_id = ?')
    .get(boxId, userId);
  if (!mine) throw new HttpError(403, 'Вы не участвуете в этой коробке');

  if (role === 'santa') {
    if (!mine.assigned_to) throw new HttpError(409, 'Назначение ещё не определено');
    return { boxId, santaId: userId, wardId: mine.assigned_to };
  }

  const santa = db
    .prepare('SELECT user_id FROM memberships WHERE box_id = ? AND assigned_to = ?')
    .get(boxId, userId);
  if (!santa) throw new HttpError(409, 'Ваш Тайный Санта не найден');
  return { boxId, santaId: santa.user_id, wardId: userId };
}

function unreadCount(boxId, userId, threadSantaId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM chat_messages cm
       WHERE cm.box_id = ? AND cm.santa_id = ? AND cm.sender_id <> ?
         AND cm.id > COALESCE((
           SELECT last_read_id FROM chat_reads cr
           WHERE cr.box_id = ? AND cr.user_id = ? AND cr.thread_santa_id = ?
         ), 0)`,
    )
    .get(boxId, threadSantaId, userId, boxId, userId, threadSantaId);
  return row.n;
}

function totalUnread(boxId, userId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM chat_messages cm
       WHERE cm.box_id = ? AND (cm.santa_id = ? OR cm.ward_id = ?) AND cm.sender_id <> ?
         AND cm.id > COALESCE((
           SELECT last_read_id FROM chat_reads cr
           WHERE cr.box_id = ? AND cr.user_id = ? AND cr.thread_santa_id = cm.santa_id
         ), 0)`,
    )
    .get(boxId, userId, userId, userId, boxId, userId);
  return row.n;
}

function listChats(boxId, userId) {
  const box = db.prepare('SELECT id, state FROM boxes WHERE id = ?').get(boxId);
  if (!box || box.state !== 'drawn') return [];

  const mine = db
    .prepare('SELECT assigned_to FROM memberships WHERE box_id = ? AND user_id = ?')
    .get(boxId, userId);
  if (!mine) return [];

  const chats = [];

  const santaOfMine = db
    .prepare('SELECT user_id FROM memberships WHERE box_id = ? AND assigned_to = ?')
    .get(boxId, userId);
  if (santaOfMine) {
    chats.push({
      role: 'ward',
      title: 'Ваш Тайный Санта',
      subtitle: 'Анонимный диалог',
      counterpartName: null,
      unread: unreadCount(boxId, userId, santaOfMine.user_id),
    });
  }

  if (mine.assigned_to) {
    chats.push({
      role: 'santa',
      title: 'Ваш подопечный',
      subtitle: nameOf(mine.assigned_to),
      counterpartName: nameOf(mine.assigned_to),
      unread: unreadCount(boxId, userId, userId),
    });
  }

  return chats;
}

function listMessages(thread, userId, afterId = 0) {
  const rows = db
    .prepare(
      `SELECT id, sender_id, body, created_at FROM chat_messages
       WHERE box_id = ? AND santa_id = ? AND id > ?
       ORDER BY id ASC LIMIT ?`,
    )
    .all(thread.boxId, thread.santaId, afterId, MAX_MESSAGES_PER_FETCH);

  return rows.map((row) => ({
    id: row.id,
    body: row.body,
    createdAt: row.created_at,
    mine: row.sender_id === userId,
  }));
}

function latestMessageId(thread) {
  const row = db
    .prepare('SELECT MAX(id) AS id FROM chat_messages WHERE box_id = ? AND santa_id = ?')
    .get(thread.boxId, thread.santaId);
  return row.id || 0;
}

function markRead(thread, userId, lastId) {
  if (!lastId) return;
  db.prepare(
    `INSERT INTO chat_reads (box_id, user_id, thread_santa_id, last_read_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(box_id, user_id, thread_santa_id)
     DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`,
  ).run(thread.boxId, userId, thread.santaId, lastId);
}

function sendMessage(thread, userId, body) {
  const value = typeof body === 'string' ? body.trim() : '';
  if (!value) throw new HttpError(400, 'Сообщение пустое');
  if (value.length > MAX_MESSAGE_LENGTH) {
    throw new HttpError(400, `Сообщение не длиннее ${MAX_MESSAGE_LENGTH} символов`);
  }

  const createdAt = nowIso();
  const info = db
    .prepare(
      `INSERT INTO chat_messages (box_id, santa_id, ward_id, sender_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(thread.boxId, thread.santaId, thread.wardId, userId, value, createdAt);

  const id = Number(info.lastInsertRowid);
  markRead(thread, userId, id);
  return { id, body: value, createdAt, mine: true };
}

module.exports = {
  MAX_MESSAGE_LENGTH,
  threadFor,
  listChats,
  listMessages,
  sendMessage,
  markRead,
  latestMessageId,
  unreadCount,
  totalUnread,
};
