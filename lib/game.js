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

/**
 * Assigns every participant a ward using a random cyclic shift.
 * A cycle guarantees nobody gifts themselves when there are >= 2 members.
 */
function drawAssignments(boxId, { requireConfirmed = false } = {}) {
  const box = getBox(boxId);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'Жеребьёвка в этой коробке уже проведена');
  }

  const members = getMembers(boxId);
  if (members.length < 2) {
    throw new HttpError(409, 'Для жеребьёвки нужно минимум два участника');
  }

  const withoutWish = members.filter((member) => !member.wish.trim());
  if (withoutWish.length > 0) {
    const names = withoutWish.map((member) => member.name).join(', ');
    throw new HttpError(409, `Желание не указали: ${names}`);
  }

  if (requireConfirmed) {
    const unconfirmed = members.filter((member) => !member.confirmed);
    if (unconfirmed.length > 0) {
      throw new HttpError(409, 'Не все участники подтвердили выбор');
    }
  }

  const rotated = members.slice();
  for (let i = rotated.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [rotated[i], rotated[j]] = [rotated[j], rotated[i]];
  }

  const drawnAt = nowIso();
  tx(() => {
    const update = db.prepare(
      'UPDATE memberships SET assigned_to = ? WHERE box_id = ? AND user_id = ?',
    );
    rotated.forEach((member, index) => {
      const ward = rotated[(index + 1) % rotated.length];
      update.run(ward.user_id, boxId, member.user_id);
    });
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
  if (members.some((member) => !member.confirmed || !member.wish.trim())) return false;

  drawAssignments(boxId, { requireConfirmed: true });
  return true;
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
    };
  });
}

module.exports = { getBox, getMembers, drawAssignments, tryAutoDraw, getPlainAssignments };
