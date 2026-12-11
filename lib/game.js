'use strict';

const crypto = require('node:crypto');
const { db, tx, nowIso } = require('./db');
const { HttpError } = require('./http');

function getBox(boxId) {
  return db
    .prepare(
      `SELECT b.*, u.name AS organizer_name
       FROM boxes b JOIN users u ON u.id = b.organizer_id
       WHERE b.id = ?`,
    )
    .get(boxId);
}

function getMembers(boxId) {
  return db
    .prepare(
      `SELECT m.*, u.name
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.box_id = ?
       ORDER BY m.joined_at ASC, u.name ASC`,
    )
    .all(boxId);
}

function getOrganizers(boxId) {
  return db
    .prepare(
      `SELECT u.id, u.name, (u.id = b.organizer_id) AS is_primary
       FROM users u JOIN boxes b ON b.id = ?
       WHERE u.id = b.organizer_id
       UNION
       SELECT u.id, u.name, 0 AS is_primary
       FROM users u JOIN box_organizers bo ON bo.user_id = u.id
       WHERE bo.box_id = ?
         AND u.id <> (SELECT organizer_id FROM boxes WHERE id = ?)
       ORDER BY is_primary DESC, u.name ASC`,
    )
    .all(boxId, boxId, boxId);
}

function isManager(box, userId, role) {
  if (!box) return false;
  if (role === 'admin') return true;
  if (box.organizer_id === userId) return true;
  return Boolean(
    db
      .prepare('SELECT 1 FROM box_organizers WHERE box_id = ? AND user_id = ?')
      .get(box.id, userId),
  );
}

function pairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function getForbiddenPairs(boxId) {
  const rows = db
    .prepare('SELECT user_a_id, user_b_id FROM exclusions WHERE box_id = ?')
    .all(boxId);
  return new Set(rows.map((row) => pairKey(row.user_a_id, row.user_b_id)));
}

function listExclusions(boxId) {
  return db
    .prepare(
      `SELECT e.user_a_id AS aId, e.user_b_id AS bId, ua.name AS aName, ub.name AS bName
       FROM exclusions e
       JOIN users ua ON ua.id = e.user_a_id
       JOIN users ub ON ub.id = e.user_b_id
       WHERE e.box_id = ?
       ORDER BY ua.name ASC, ub.name ASC`,
    )
    .all(boxId);
}

function shuffle(items) {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Случайное совершенное паросочетание «Санта → подопечный» с учётом
 * исключений. Алгоритм Куна находит решение, если оно существует, а
 * перемешивание рёбер делает распределение каждый раз новым.
 */
function matchMembers(members, forbidden) {
  const ids = members.map((member) => member.user_id);
  const variants = new Map();

  for (const santaId of ids) {
    variants.set(
      santaId,
      shuffle(ids.filter((wardId) => wardId !== santaId && !forbidden.has(pairKey(santaId, wardId)))),
    );
  }

  const wardToSanta = new Map();
  const visited = new Set();

  const assign = (santaId) => {
    for (const wardId of variants.get(santaId)) {
      if (visited.has(wardId)) continue;
      visited.add(wardId);
      const current = wardToSanta.get(wardId);
      if (current === undefined || assign(current)) {
        wardToSanta.set(wardId, santaId);
        return true;
      }
    }
    return false;
  };

  for (const santaId of shuffle(ids)) {
    visited.clear();
    if (!assign(santaId)) return null;
  }

  const santaToWard = new Map();
  for (const [wardId, santaId] of wardToSanta) santaToWard.set(santaId, wardId);
  return santaToWard;
}

function hasMutualPairs(matching) {
  for (const [santaId, wardId] of matching) {
    if (matching.get(wardId) === santaId) return true;
  }
  return false;
}

/**
 * Подбирает распределение. Если включён запрет взаимных пар, перемешивание
 * повторяется, пока не получится распределение без пар «A→B и B→A».
 * Для случайного паросочетания вероятность успеха около 1/e, поэтому
 * нескольких сотен попыток с запасом хватает даже на большие коробки.
 */
function findMatching(members, forbidden, { noMutualPairs = false } = {}) {
  if (!noMutualPairs) return matchMembers(members, forbidden);

  for (let attempt = 0; attempt < 300; attempt += 1) {
    const matching = matchMembers(members, forbidden);
    if (!matching) return null;
    if (!hasMutualPairs(matching)) return matching;
  }
  return null;
}

function hasWish(member) {
  return Boolean(member.wish && member.wish.trim());
}

/**
 * Проводит жеребьёвку. Для автожеребьёвки по дедлайну можно разрешить
 * участников без желания и без подтверждения — иначе один человек
 * блокирует всю коробку.
 */
function drawAssignments(boxId, { requireConfirmed = false, allowMissingWishes = false } = {}) {
  const box = getBox(boxId);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'Жеребьёвка в этой коробке уже проведена');
  }

  const members = getMembers(boxId);
  if (members.length < 2) {
    throw new HttpError(409, 'Для жеребьёвки нужно минимум два участника');
  }
  const noMutualPairs = Boolean(box.no_mutual_pairs);
  if (noMutualPairs && members.length < 3) {
    throw new HttpError(
      409,
      'Для запрета взаимных пар нужно минимум три участника: при двух пара неизбежно взаимная',
    );
  }

  if (!allowMissingWishes) {
    const withoutWish = members.filter((member) => !hasWish(member));
    if (withoutWish.length > 0) {
      const names = withoutWish.map((member) => member.name).join(', ');
      throw new HttpError(409, `Желание не указали: ${names}`);
    }
  }

  if (requireConfirmed) {
    const unconfirmed = members.filter((member) => !member.confirmed);
    if (unconfirmed.length > 0) {
      throw new HttpError(409, 'Не все участники подтвердили выбор');
    }
  }

  const matching = findMatching(members, getForbiddenPairs(boxId), { noMutualPairs });
  if (!matching) {
    throw new HttpError(
      409,
      noMutualPairs
        ? 'С текущими исключениями и запретом взаимных пар жеребьёвку провести невозможно. Уберите часть ограничений.'
        : 'С текущими исключениями жеребьёвку провести невозможно. Уберите часть ограничений.',
    );
  }

  const drawnAt = nowIso();
  tx(() => {
    const update = db.prepare(
      'UPDATE memberships SET assigned_to = ? WHERE box_id = ? AND user_id = ?',
    );
    for (const member of members) {
      update.run(matching.get(member.user_id), boxId, member.user_id);
    }
    db.prepare(
      "UPDATE boxes SET state = 'drawn', drawn_at = ? WHERE id = ? AND state = 'collecting'",
    ).run(drawnAt, boxId);
  });

  return getPlainAssignments(boxId);
}

function tryAutoDraw(boxId) {
  const box = getBox(boxId);
  if (!box || box.state !== 'collecting' || !box.auto_draw) return false;

  const members = getMembers(boxId);
  if (members.length < 2) return false;
  if (box.no_mutual_pairs && members.length < 3) return false;
  if (members.some((member) => !member.confirmed || !hasWish(member))) return false;

  drawAssignments(boxId, { requireConfirmed: true });
  return true;
}

/**
 * Автожеребьёвка по дедлайну регистрации. Не требует подтверждений:
 * к назначенному времени коробка закрывается принудительно.
 */
function runDueDraws(now = nowIso()) {
  const due = db
    .prepare(
      `SELECT id FROM boxes
       WHERE state = 'collecting' AND auto_draw = 1
         AND registration_deadline IS NOT NULL AND registration_deadline <> ''
         AND registration_deadline <= ?`,
    )
    .all(now);

  const drawn = [];
  for (const row of due) {
    try {
      drawAssignments(row.id, { allowMissingWishes: true });
      drawn.push(row.id);
    } catch (error) {
      // Меньше двух участников или невозможные исключения — просто подождём.
      if (!(error instanceof HttpError) || error.status !== 409) {
        console.error(`[auto-draw] коробка ${row.id}:`, error);
      }
    }
  }
  return drawn;
}

function getPlainAssignments(boxId) {
  const members = getMembers(boxId);
  const byId = new Map(members.map((member) => [member.user_id, member]));
  return members.map((member) => {
    const ward = byId.get(member.assigned_to);
    return {
      santaId: member.user_id,
      santaName: member.name,
      wardId: member.assigned_to,
      wardName: ward ? ward.name : null,
      wardWish: ward ? ward.wish : null,
      wardWishlist: ward ? ward.wishlist : '',
      wardWishUpdatedAt: ward ? ward.wish_updated_at : null,
    };
  });
}

module.exports = {
  getBox,
  getMembers,
  getOrganizers,
  isManager,
  getForbiddenPairs,
  listExclusions,
  drawAssignments,
  tryAutoDraw,
  runDueDraws,
  getPlainAssignments,
  hasWish,
};
