'use strict';

const http = require('node:http');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { db, tx, nowIso, initDb, DATA_DIR } = require('./lib/db');
const {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  hashPassword,
  hashPasswordSync,
  verifyPassword,
  generatePassword,
  randomToken,
  hashToken,
  sessionCookie,
  clearSessionCookie,
  makeInviteCode,
} = require('./lib/auth');
const { HttpError, sendJson, readJsonBody, parseCookies, clientIp } = require('./lib/http');
const {
  getBox,
  getMembers,
  getOrganizers,
  isManager,
  listExclusions,
  drawAssignments,
  tryAutoDraw,
  runDueDraws,
  getPlainAssignments,
} = require('./lib/game');
const chat = require('./lib/chat');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SECURE_COOKIES = process.env.SANTA_SECURE_COOKIES === '1';
const ALLOWED_HOSTS = (process.env.SANTA_ALLOWED_HOSTS || '')
  .split(',')
  .map((value) => value.trim().toLowerCase())
  .filter(Boolean);

const DUMMY = hashPasswordSync('timing-equalizer-not-a-real-password');
const DUMMY_SALT = DUMMY.salt;
const DUMMY_HASH = DUMMY.hash;

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */

const loginAttempts = new Map();

function createLimiter({ max, windowMs }) {
  const buckets = new Map();
  return {
    allow(key) {
      const now = Date.now();
      const record = buckets.get(key);
      if (!record || record.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      record.count += 1;
      return record.count <= max;
    },
    reset(key) {
      buckets.delete(key);
    },
    sweep() {
      const now = Date.now();
      for (const [key, record] of buckets) {
        if (record.resetAt <= now) buckets.delete(key);
      }
    },
  };
}

const registerLimiter = createLimiter({ max: 10, windowMs: 60 * 60 * 1000 });
const joinLimiter = createLimiter({ max: 30, windowMs: 10 * 60 * 1000 });
const chatLimiter = createLimiter({ max: 30, windowMs: 60 * 1000 });

function assertLoginAllowed(key) {
  const record = loginAttempts.get(key);
  if (!record) return;
  if (record.resetAt <= Date.now()) {
    loginAttempts.delete(key);
    return;
  }
  if (record.count >= 10) {
    const minutes = Math.max(1, Math.ceil((record.resetAt - Date.now()) / 60000));
    throw new HttpError(429, `Слишком много попыток входа. Попробуйте через ${minutes} мин.`);
  }
}

function noteLoginFailure(key) {
  const now = Date.now();
  const record = loginAttempts.get(key);
  if (!record || record.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
  } else {
    record.count += 1;
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [key, record] of loginAttempts) {
    if (record.resetAt <= now) loginAttempts.delete(key);
  }
  registerLimiter.sweep();
  joinLimiter.sweep();
  chatLimiter.sweep();
}, 5 * 60 * 1000).unref();

function text(value, { field = 'Поле', min = 0, max = 500 } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, `${field}: ожидается текст`);
  const result = value.trim();
  if (result.length < min) throw new HttpError(400, `${field}: слишком короткое значение`);
  if (result.length > max) throw new HttpError(400, `${field}: не более ${max} символов`);
  return result;
}

function normalizeCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

function wishlistItems(value, field = 'Вишлист') {
  if (value === undefined) return undefined;
  let items;
  if (Array.isArray(value)) items = value;
  else if (typeof value === 'string') items = value.split('\n');
  else throw new HttpError(400, `${field}: ожидается список строк`);

  const result = [];
  for (const item of items) {
    if (typeof item !== 'string') throw new HttpError(400, `${field}: ожидается список строк`);
    const line = item.trim();
    if (!line) continue;
    if (line.length > 300) throw new HttpError(400, `${field}: каждый пункт не длиннее 300 символов`);
    result.push(line);
  }
  if (result.length > 5) throw new HttpError(400, `${field}: не более 5 пунктов`);
  return result;
}

function wishlistFromDb(value) {
  return String(value || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 5);
}

function wishlistToDb(items) {
  return (items || []).join('\n');
}

function optionalDate(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return '';
  if (typeof value !== 'string') throw new HttpError(400, `${field}: ожидается дата`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${field}: некорректная дата`);
  return date.toISOString();
}

function isBoxManager(box, user) {
  return Boolean(box && user && isManager(box, user.id, user.role));
}

function currentUser(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT u.id, u.login, u.name, u.role, u.blocked, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash);

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  if (row.blocked) {
    // Блокировка действует мгновенно: все сессии заблокированного удаляются.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    return null;
  }

  req.sessionTokenHash = tokenHash;
  return { id: row.id, login: row.login, name: row.name, role: row.role };
}

function startSession(userId, res) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
  ).run(hashToken(token), userId, expiresAt, nowIso());
  res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), { secure: SECURE_COOKIES }));
}

function requireUser(ctx) {
  if (!ctx.user) throw new HttpError(401, 'Нужно войти в аккаунт');
  return ctx.user;
}

function uniqueInviteCode() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const code = makeInviteCode();
    const exists = db.prepare('SELECT 1 FROM boxes WHERE code = ?').get(code);
    if (!exists) return code;
  }
  throw new HttpError(500, 'Не удалось создать код приглашения');
}

function membership(boxId, userId) {
  return (
    db
      .prepare('SELECT * FROM memberships WHERE box_id = ? AND user_id = ?')
      .get(boxId, userId) || null
  );
}

function summaryFromRow(row, userId) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    code: row.code,
    state: row.state,
    budget: row.budget,
    autoDraw: Boolean(row.auto_draw),
    noMutualPairs: Boolean(row.no_mutual_pairs),
    organizer: { id: row.organizer_id, name: row.organizer_name },
    memberCount: row.member_count,
    confirmedCount: row.confirmed_count,
    wishCount: row.wish_count,
    unread: row.unread || 0,
    isOrganizer: row.is_organizer === undefined ? row.organizer_id === userId : Boolean(row.is_organizer),
    joined: row.is_member > 0,
    createdAt: row.created_at,
    drawnAt: row.drawn_at,
    registrationDeadline: row.registration_deadline || '',
    exchangeAt: row.exchange_at || '',
  };
}

function listBoxesFor(user) {
  const rows = db
    .prepare(
      `SELECT b.*, u.name AS organizer_name,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id) AS member_count,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id AND m.confirmed = 1) AS confirmed_count,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id AND TRIM(m.wish) <> '') AS wish_count,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id AND m.user_id = ?) AS is_member,
         (SELECT COUNT(*) FROM chat_messages cm
            WHERE cm.box_id = b.id AND (cm.santa_id = ? OR cm.ward_id = ?) AND cm.sender_id <> ?
              AND cm.id > COALESCE((
                SELECT cr.last_read_id FROM chat_reads cr
                WHERE cr.box_id = b.id AND cr.user_id = ? AND cr.thread_santa_id = cm.santa_id
              ), 0)) AS unread,
         (b.organizer_id = ? OR EXISTS (
            SELECT 1 FROM box_organizers bo WHERE bo.box_id = b.id AND bo.user_id = ?
         )) AS is_organizer
       FROM boxes b JOIN users u ON u.id = b.organizer_id
       WHERE b.organizer_id = ?
          OR EXISTS (SELECT 1 FROM memberships m WHERE m.box_id = b.id AND m.user_id = ?)
          OR EXISTS (SELECT 1 FROM box_organizers bo WHERE bo.box_id = b.id AND bo.user_id = ?)
       ORDER BY b.created_at DESC`,
    )
    .all(
      user.id,
      user.id,
      user.id,
      user.id,
      user.id,
      user.id,
      user.id,
      user.id,
      user.id,
      user.id,
    );
  return rows.map((row) => summaryFromRow(row, user.id));
}

function boxView(boxId, user) {
  const box = getBox(boxId);
  if (!box) throw new HttpError(404, 'Коробка не найдена');

  const myMembership = membership(boxId, user.id);
  const managers = getOrganizers(boxId);
  const managerIds = new Set(managers.map((manager) => manager.id));
  const isOrganizer = managerIds.has(user.id);
  const isAdmin = user.role === 'admin';
  const canManage = isOrganizer || isAdmin;
  const isPrimaryOrganizer = box.organizer_id === user.id;

  if (!myMembership && !canManage) {
    throw new HttpError(403, 'Вы не участвуете в этой коробке');
  }

  const members = getMembers(boxId);
  const byId = new Map(members.map((member) => [member.user_id, member]));
  const confirmedCount = members.filter((member) => member.confirmed).length;
  const wishCount = members.filter((member) => member.wish.trim()).length;
  const allHaveWishes = members.length > 0 && wishCount === members.length;
  const allConfirmed = allHaveWishes && confirmedCount === members.length;
  const noMutualPairs = Boolean(box.no_mutual_pairs);
  const canDraw =
    canManage &&
    box.state === 'collecting' &&
    members.length >= 2 &&
    allHaveWishes &&
    (!noMutualPairs || members.length >= 3);
  const missingWishes = canManage
    ? members
        .filter((member) => !member.wish.trim())
        .map((member) => ({ id: member.user_id, name: member.name }))
    : null;

  let drawBlockReason = '';
  if (box.state !== 'collecting') drawBlockReason = 'Жеребьёвка уже проведена';
  else if (members.length < 2) drawBlockReason = 'Нужно минимум два участника';
  else if (!allHaveWishes) drawBlockReason = 'Не все участники указали желания';
  else if (noMutualPairs && members.length < 3) {
    drawBlockReason = 'Для запрета взаимных пар нужно минимум три участника';
  }

  let assigned = null;
  if (box.state === 'drawn' && myMembership && myMembership.assigned_to) {
    const ward = byId.get(myMembership.assigned_to);
    if (ward) {
      assigned = {
        id: ward.user_id,
        name: ward.name,
        wish: ward.wish,
        wishlist: wishlistFromDb(ward.wishlist),
        wishUpdatedAt: ward.wish_updated_at || null,
      };
    }
  }

  return {
    box: {
      id: box.id,
      name: box.name,
      description: box.description,
      code: box.code,
      state: box.state,
      budget: box.budget,
      autoDraw: Boolean(box.auto_draw),
      noMutualPairs,
      organizer: { id: box.organizer_id, name: box.organizer_name },
      organizers: managers.map((manager) => ({
        id: manager.id,
        name: manager.name,
        isPrimary: Boolean(manager.is_primary),
      })),
      memberCount: members.length,
      confirmedCount,
      wishCount,
      allConfirmed,
      canDraw,
      drawBlockReason,
      isOrganizer,
      isPrimaryOrganizer,
      isAdmin,
      canManage,
      createdAt: box.created_at,
      drawnAt: box.drawn_at,
      registrationDeadline: box.registration_deadline || '',
      exchangeAt: box.exchange_at || '',
    },
    me: {
      joined: Boolean(myMembership),
      wish: myMembership ? myMembership.wish : '',
      wishlist: myMembership ? wishlistFromDb(myMembership.wishlist) : [],
      wishUpdatedAt: myMembership ? myMembership.wish_updated_at || null : null,
      confirmed: Boolean(myMembership && myMembership.confirmed),
      giftBought: Boolean(myMembership && myMembership.gift_bought),
      giftDelivered: Boolean(myMembership && myMembership.gift_delivered),
      assigned,
      chats: myMembership ? chat.listChats(boxId, user.id) : [],
    },
    members: members.map((member) => ({
      id: member.user_id,
      name: member.name,
      confirmed: Boolean(member.confirmed),
      hasWish: Boolean(member.wish.trim()),
      wishUpdatedAt: member.wish_updated_at || null,
      isOrganizer: managerIds.has(member.user_id),
      isPrimaryOrganizer: member.user_id === box.organizer_id,
      joinedAt: member.joined_at,
    })),
    unconfirmed: canManage
      ? members
          .filter((member) => !member.confirmed)
          .map((member) => ({ id: member.user_id, name: member.name }))
      : null,
    missingWishes,
    // Приватность: организатор видит только общие счётчики, не кто именно отметил.
    giftStats: canManage
      ? {
          bought: members.filter((member) => member.gift_bought).length,
          delivered: members.filter((member) => member.gift_delivered).length,
          total: members.length,
        }
      : null,
    exclusions: canManage ? listExclusions(boxId) : null,
    assignments: canManage && box.state === 'drawn' ? getPlainAssignments(boxId) : null,
  };
}

function requireManager(boxId, user) {
  const box = getBox(boxId);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  if (!isBoxManager(box, user)) {
    throw new HttpError(403, 'Это действие доступно только организатору коробки');
  }
  return box;
}

/* ------------------------------------------------------------------ */
/* API handlers                                                       */
/* ------------------------------------------------------------------ */

async function register(ctx) {
  if (!registerLimiter.allow(clientIp(ctx.req))) {
    throw new HttpError(429, 'Слишком много регистраций с этого адреса. Попробуйте позже.');
  }

  const login = text(ctx.body.login, { field: 'Логин', min: 3, max: 32 });
  if (!/^[a-zA-Z0-9_.-]+$/.test(login)) {
    throw new HttpError(400, 'Логин может содержать только латинские буквы, цифры, точку, дефис и подчёркивание');
  }
  const name = text(ctx.body.name, { field: 'Имя', min: 1, max: 40 });
  const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  if (password.length < 6) throw new HttpError(400, 'Пароль должен быть не короче 6 символов');
  if (password.length > 200) throw new HttpError(400, 'Пароль слишком длинный');

  const exists = db.prepare('SELECT 1 FROM users WHERE login = ?').get(login);
  if (exists) throw new HttpError(409, 'Этот логин уже занят');

  const { salt, hash } = await hashPassword(password);
  const createdAt = nowIso();
  const info = db
    .prepare(
      `INSERT INTO users (login, name, password_hash, salt, role, created_at)
       VALUES (?, ?, ?, ?, 'user', ?)`,
    )
    .run(login, name, hash, salt, createdAt);

  const user = { id: Number(info.lastInsertRowid), login, name, role: 'user' };
  startSession(user.id, ctx.res);
  sendJson(ctx.res, 201, { user });
}

async function login(ctx) {
  const loginName = text(ctx.body.login, { field: 'Логин', min: 1, max: 32 });
  const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  const key = `${clientIp(ctx.req)}|${loginName.toLowerCase()}`;
  assertLoginAllowed(key);

  const row = db
    .prepare('SELECT id, login, name, role, blocked, password_hash, salt FROM users WHERE login = ?')
    .get(loginName);

  // Сравнение с «пустышкой» выравнивает время ответа: нельзя понять, существует ли логин.
  let passwordOk = false;
  if (row) {
    passwordOk = await verifyPassword(password, row.salt, row.password_hash);
  } else {
    await verifyPassword(password, DUMMY_SALT, DUMMY_HASH);
  }

  if (!row || !passwordOk) {
    noteLoginFailure(key);
    throw new HttpError(401, 'Неверный логин или пароль');
  }
  if (row.blocked) {
    throw new HttpError(403, 'Аккаунт заблокирован администратором');
  }

  loginAttempts.delete(key);
  const user = { id: row.id, login: row.login, name: row.name, role: row.role };
  startSession(user.id, ctx.res);
  sendJson(ctx.res, 200, { user });
}

async function logout(ctx) {
  if (ctx.req.sessionTokenHash) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(ctx.req.sessionTokenHash);
  }
  ctx.res.setHeader('Set-Cookie', clearSessionCookie({ secure: SECURE_COOKIES }));
  sendJson(ctx.res, 200, { ok: true });
}

async function me(ctx) {
  sendJson(ctx.res, 200, { user: ctx.user });
}

async function changePassword(ctx) {
  const user = requireUser(ctx);
  const current = typeof ctx.body.currentPassword === 'string' ? ctx.body.currentPassword : '';
  const next = typeof ctx.body.newPassword === 'string' ? ctx.body.newPassword : '';
  if (next.length < 6) throw new HttpError(400, 'Новый пароль должен быть не короче 6 символов');
  if (next.length > 200) throw new HttpError(400, 'Новый пароль слишком длинный');
  if (current === next) throw new HttpError(400, 'Новый пароль должен отличаться от текущего');

  const row = db
    .prepare('SELECT password_hash, salt FROM users WHERE id = ?')
    .get(user.id);
  if (!row || !(await verifyPassword(current, row.salt, row.password_hash))) {
    throw new HttpError(400, 'Текущий пароль указан неверно');
  }

  const { salt, hash } = await hashPassword(next);
  tx(() => {
    db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(hash, salt, user.id);
    // Остальные устройства разлогиниваем, текущую сессию оставляем.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(
      user.id,
      ctx.req.sessionTokenHash || '',
    );
  });

  sendJson(ctx.res, 200, { ok: true });
}

async function getBoxes(ctx) {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, { boxes: listBoxesFor(user) });
}

async function createBox(ctx) {
  const user = requireUser(ctx);
  const name = text(ctx.body.name, { field: 'Название коробки', min: 1, max: 60 });
  const description = text(ctx.body.description || '', {
    field: 'Описание',
    min: 0,
    max: 300,
  });
  const budget = text(ctx.body.budget || '', { field: 'Бюджет', min: 0, max: 60 });
  const autoDraw = ctx.body.autoDraw === undefined ? true : Boolean(ctx.body.autoDraw);
  const registrationDeadline = optionalDate(ctx.body.registrationDeadline, 'Регистрация до') || '';
  const exchangeAt = optionalDate(ctx.body.exchangeAt, 'Дата вручения') || '';
  const code = uniqueInviteCode();
  const createdAt = nowIso();

  const boxId = tx(() => {
    const info = db
      .prepare(
        `INSERT INTO boxes
           (name, description, code, organizer_id, state, budget, auto_draw,
            registration_deadline, exchange_at, created_at)
         VALUES (?, ?, ?, ?, 'collecting', ?, ?, ?, ?, ?)`,
      )
      .run(
        name,
        description,
        code,
        user.id,
        budget,
        autoDraw ? 1 : 0,
        registrationDeadline,
        exchangeAt,
        createdAt,
      );
    const id = Number(info.lastInsertRowid);
    db.prepare(
      'INSERT INTO memberships (box_id, user_id, wish, confirmed, joined_at) VALUES (?, ?, ?, 0, ?)',
    ).run(id, user.id, '', createdAt);
    db.prepare(
      'INSERT OR IGNORE INTO box_organizers (box_id, user_id, added_at) VALUES (?, ?, ?)',
    ).run(id, user.id, createdAt);
    return id;
  });

  sendJson(ctx.res, 201, boxView(boxId, user));
}

async function joinBox(ctx) {
  const user = requireUser(ctx);
  if (!joinLimiter.allow(clientIp(ctx.req))) {
    throw new HttpError(429, 'Слишком много попыток ввода кода. Попробуйте позже.');
  }

  const code = normalizeCode(ctx.body.code);
  if (code.length < 4) throw new HttpError(400, 'Введите код приглашения');

  const box = db.prepare('SELECT * FROM boxes WHERE code = ?').get(code);
  if (!box) throw new HttpError(404, 'Коробка с таким кодом не найдена');

  const existing = membership(box.id, user.id);
  if (existing) {
    sendJson(ctx.res, 200, boxView(box.id, user));
    return;
  }
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'В этой коробке уже прошла жеребьёвка, присоединиться нельзя');
  }
  if (box.registration_deadline && new Date(box.registration_deadline).getTime() <= Date.now()) {
    throw new HttpError(409, 'Регистрация в этой коробке уже закончилась');
  }

  const count = db
    .prepare('SELECT COUNT(*) AS n FROM memberships WHERE box_id = ?')
    .get(box.id).n;
  if (count >= 100) throw new HttpError(409, 'В коробке уже максимум участников');

  db.prepare(
    'INSERT INTO memberships (box_id, user_id, wish, confirmed, joined_at) VALUES (?, ?, ?, 0, ?)',
  ).run(box.id, user.id, '', nowIso());

  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function showBox(ctx) {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, boxView(ctx.params.id, user));
}

async function updateBox(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);

  const updates = [];
  const values = [];

  if (ctx.body.name !== undefined) {
    updates.push('name = ?');
    values.push(text(ctx.body.name, { field: 'Название коробки', min: 1, max: 60 }));
  }
  if (ctx.body.description !== undefined) {
    updates.push('description = ?');
    values.push(
      text(ctx.body.description, { field: 'Описание', min: 0, max: 300 }),
    );
  }
  if (ctx.body.budget !== undefined) {
    updates.push('budget = ?');
    values.push(text(ctx.body.budget, { field: 'Бюджет', min: 0, max: 60 }));
  }
  if (ctx.body.autoDraw !== undefined) {
    updates.push('auto_draw = ?');
    values.push(ctx.body.autoDraw ? 1 : 0);
  }
  if (ctx.body.noMutualPairs !== undefined) {
    if (box.state !== 'collecting') {
      throw new HttpError(409, 'Запрет взаимных пар можно менять только до жеребьёвки');
    }
    updates.push('no_mutual_pairs = ?');
    values.push(ctx.body.noMutualPairs ? 1 : 0);
  }
  if (ctx.body.registrationDeadline !== undefined) {
    updates.push('registration_deadline = ?');
    values.push(optionalDate(ctx.body.registrationDeadline, 'Регистрация до'));
  }
  if (ctx.body.exchangeAt !== undefined) {
    updates.push('exchange_at = ?');
    values.push(optionalDate(ctx.body.exchangeAt, 'Дата вручения'));
  }
  if (updates.length === 0) throw new HttpError(400, 'Нет полей для обновления');

  values.push(box.id);
  db.prepare(`UPDATE boxes SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function deleteBox(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  db.prepare('DELETE FROM boxes WHERE id = ?').run(box.id);
  sendJson(ctx.res, 200, { ok: true });
}

async function saveWish(ctx) {
  const user = requireUser(ctx);
  const box = getBox(ctx.params.id);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  const member = membership(box.id, user.id);
  if (!member) throw new HttpError(403, 'Вы не участвуете в этой коробке');

  const wish = ctx.body.wish === undefined
    ? member.wish
    : text(ctx.body.wish, { field: 'Желание', min: 0, max: 1000 });
  const wishlist = ctx.body.wishlist === undefined
    ? wishlistFromDb(member.wishlist)
    : wishlistItems(ctx.body.wishlist);

  db.prepare(
    `UPDATE memberships
     SET wish = ?, wishlist = ?, wish_updated_at = ?, confirmed = CASE WHEN ? = 'collecting' THEN 0 ELSE confirmed END
     WHERE box_id = ? AND user_id = ?`,
  ).run(wish, wishlistToDb(wishlist), nowIso(), box.state, box.id, user.id);

  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function confirmWish(ctx) {
  const user = requireUser(ctx);
  const box = getBox(ctx.params.id);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  const member = membership(box.id, user.id);
  if (!member) throw new HttpError(403, 'Вы не участвуете в этой коробке');
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'Жеребьёвка уже прошла');
  }

  if (ctx.body.wish !== undefined || ctx.body.wishlist !== undefined) {
    const wish = ctx.body.wish !== undefined
      ? text(ctx.body.wish, { field: 'Желание', min: 0, max: 1000 })
      : member.wish;
    if (!wish) throw new HttpError(400, 'Сначала напишите, что хотите получить в подарок');
    const wishlist = ctx.body.wishlist !== undefined
      ? wishlistItems(ctx.body.wishlist)
      : wishlistFromDb(member.wishlist);
    db.prepare(
      `UPDATE memberships SET wish = ?, wishlist = ?, wish_updated_at = ?, confirmed = 0
       WHERE box_id = ? AND user_id = ?`,
    ).run(wish, wishlistToDb(wishlist), nowIso(), box.id, user.id);
  }

  const fresh = membership(box.id, user.id);
  if (!fresh || !fresh.wish.trim()) {
    throw new HttpError(400, 'Сначала напишите, что хотите получить в подарок');
  }

  db.prepare('UPDATE memberships SET confirmed = 1 WHERE box_id = ? AND user_id = ?').run(
    box.id,
    user.id,
  );

  const autoDrawn = tryAutoDraw(box.id);
  sendJson(ctx.res, 200, { ...boxView(box.id, user), autoDrawn });
}

async function draw(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  drawAssignments(box.id);
  sendJson(ctx.res, 200, boxView(box.id, user));
}

/**
 * Приватные отметки участника о своём подарке. Другим участникам они не видны,
 * организатор получает только обезличенные счётчики.
 */
async function updateGift(ctx) {
  const user = requireUser(ctx);
  const box = getBox(ctx.params.id);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  const member = membership(box.id, user.id);
  if (!member) throw new HttpError(403, 'Вы не участвуете в этой коробке');
  if (box.state !== 'drawn') {
    throw new HttpError(409, 'Отметки о подарке доступны после жеребьёвки');
  }

  let bought = ctx.body.bought === undefined ? member.gift_bought : ctx.body.bought ? 1 : 0;
  let delivered =
    ctx.body.delivered === undefined ? member.gift_delivered : ctx.body.delivered ? 1 : 0;
  // Логика отметок: нельзя вручить некупленный подарок.
  if (delivered) bought = 1;
  if (!bought) delivered = 0;

  db.prepare(
    `UPDATE memberships SET gift_bought = ?, gift_delivered = ?, gift_updated_at = ?
     WHERE box_id = ? AND user_id = ?`,
  ).run(bought, delivered, nowIso(), box.id, user.id);

  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function leaveBox(ctx) {
  const user = requireUser(ctx);
  const box = getBox(ctx.params.id);
  if (!box) throw new HttpError(404, 'Коробка не найдена');
  if (box.organizer_id === user.id) {
    throw new HttpError(409, 'Организатор не может покинуть коробку — её можно только удалить');
  }
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'После жеребьёвки покинуть коробку нельзя');
  }
  const member = membership(box.id, user.id);
  if (!member) throw new HttpError(404, 'Вы не участник этой коробки');
  db.prepare('DELETE FROM memberships WHERE box_id = ? AND user_id = ?').run(box.id, user.id);
  db.prepare('DELETE FROM box_organizers WHERE box_id = ? AND user_id = ?').run(box.id, user.id);
  sendJson(ctx.res, 200, { ok: true });
}

async function removeMember(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'После жеребьёвки нельзя менять состав участников');
  }
  const targetId = Number(ctx.params.userId);
  const member = membership(box.id, targetId);
  if (!member) throw new HttpError(404, 'Участник не найден');
  if (targetId === box.organizer_id) {
    throw new HttpError(409, 'Нельзя исключить организатора коробки');
  }
  db.prepare('DELETE FROM memberships WHERE box_id = ? AND user_id = ?').run(box.id, targetId);
  db.prepare('DELETE FROM box_organizers WHERE box_id = ? AND user_id = ?').run(box.id, targetId);
  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function regenerateCode(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  const code = uniqueInviteCode();
  db.prepare('UPDATE boxes SET code = ? WHERE id = ?').run(code, box.id);
  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function addOrganizer(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  const targetId = Number(ctx.body.userId);
  if (!Number.isInteger(targetId)) throw new HttpError(400, 'Некорректный участник');
  if (!membership(box.id, targetId)) {
    throw new HttpError(404, 'Участник не найден в этой коробке');
  }

  db.prepare(
    'INSERT OR IGNORE INTO box_organizers (box_id, user_id, added_at) VALUES (?, ?, ?)',
  ).run(box.id, targetId, nowIso());
  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function removeOrganizer(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  const targetId = Number(ctx.params.userId);
  if (targetId === box.organizer_id) {
    throw new HttpError(409, 'Нельзя снять с роли создателя коробки');
  }

  db.prepare('DELETE FROM box_organizers WHERE box_id = ? AND user_id = ?').run(box.id, targetId);
  sendJson(ctx.res, 200, boxView(box.id, user));
}

function exclusionPair(body) {
  const aId = Number(body.aId);
  const bId = Number(body.bId);
  if (!Number.isInteger(aId) || !Number.isInteger(bId) || aId === bId) {
    throw new HttpError(400, 'Выберите двух разных участников');
  }
  return aId < bId ? [aId, bId] : [bId, aId];
}

async function addExclusion(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'Исключения можно менять только до жеребьёвки');
  }

  const [aId, bId] = exclusionPair(ctx.body);
  if (!membership(box.id, aId) || !membership(box.id, bId)) {
    throw new HttpError(404, 'Оба участника должны быть в коробке');
  }

  db.prepare(
    `INSERT OR IGNORE INTO exclusions (box_id, user_a_id, user_b_id, created_at)
     VALUES (?, ?, ?, ?)`,
  ).run(box.id, aId, bId, nowIso());
  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function removeExclusion(ctx) {
  const user = requireUser(ctx);
  const box = requireManager(ctx.params.id, user);
  if (box.state !== 'collecting') {
    throw new HttpError(409, 'Исключения можно менять только до жеребьёвки');
  }

  const aId = Number(ctx.params.aId);
  const bId = Number(ctx.params.bId);
  if (!Number.isInteger(aId) || !Number.isInteger(bId) || aId === bId) {
    throw new HttpError(400, 'Некорректная пара участников');
  }
  const [first, second] = aId < bId ? [aId, bId] : [bId, aId];

  db.prepare(
    'DELETE FROM exclusions WHERE box_id = ? AND user_a_id = ? AND user_b_id = ?',
  ).run(box.id, first, second);
  sendJson(ctx.res, 200, boxView(box.id, user));
}

async function listChat(ctx) {
  const user = requireUser(ctx);
  const role = String(ctx.url.searchParams.get('as') || 'ward');
  const after = Number(ctx.url.searchParams.get('after') || 0) || 0;

  const thread = chat.threadFor(ctx.params.id, user.id, role);
  const messages = chat.listMessages(thread, user.id, after);
  chat.markRead(thread, user.id, chat.latestMessageId(thread));

  const chats = chat.listChats(ctx.params.id, user.id);
  const current = chats.find((item) => item.role === role) || null;

  sendJson(ctx.res, 200, {
    role,
    messages,
    counterpart: {
      anonymous: role === 'ward',
      name: role === 'ward' ? null : (current ? current.counterpartName : null),
    },
    chats,
  });
}

async function sendChat(ctx) {
  const user = requireUser(ctx);
  if (!chatLimiter.allow(String(user.id))) {
    throw new HttpError(429, 'Слишком много сообщений. Подождите минуту.');
  }

  const role = String(ctx.body.as || 'ward');
  const thread = chat.threadFor(ctx.params.id, user.id, role);
  const message = chat.sendMessage(thread, user.id, ctx.body.body);

  sendJson(ctx.res, 201, {
    message,
    chats: chat.listChats(ctx.params.id, user.id),
  });
}

function requireAdmin(ctx) {
  const user = requireUser(ctx);
  if (user.role !== 'admin') throw new HttpError(403, 'Доступно только администратору');
  return user;
}

function adminUsers() {
  return db
    .prepare(
      `SELECT u.id, u.login, u.name, u.role, u.blocked, u.created_at,
         (SELECT COUNT(*) FROM boxes b WHERE b.organizer_id = u.id) AS box_count,
         (SELECT COUNT(*) FROM memberships m WHERE m.user_id = u.id) AS membership_count
       FROM users u
       ORDER BY u.created_at ASC, u.id ASC`,
    )
    .all()
    .map((row) => ({
      id: row.id,
      login: row.login,
      name: row.name,
      role: row.role,
      blocked: Boolean(row.blocked),
      createdAt: row.created_at,
      boxCount: row.box_count,
      membershipCount: row.membership_count,
    }));
}

async function adminOverview(ctx) {
  const user = requireAdmin(ctx);

  const boxes = db
    .prepare(
      `SELECT b.*, u.name AS organizer_name,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id) AS member_count,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id AND m.confirmed = 1) AS confirmed_count,
         (SELECT COUNT(*) FROM memberships m WHERE m.box_id = b.id AND TRIM(m.wish) <> '') AS wish_count,
         1 AS is_member
       FROM boxes b JOIN users u ON u.id = b.organizer_id
       ORDER BY b.created_at DESC`,
    )
    .all();

  const stats = {
    users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    blocked: db.prepare('SELECT COUNT(*) AS n FROM users WHERE blocked = 1').get().n,
    boxes: boxes.length,
    drawn: boxes.filter((box) => box.state === 'drawn').length,
    participants: db.prepare('SELECT COUNT(*) AS n FROM memberships').get().n,
    giftsBought: db.prepare('SELECT COUNT(*) AS n FROM memberships WHERE gift_bought = 1').get().n,
    giftsDelivered: db
      .prepare('SELECT COUNT(*) AS n FROM memberships WHERE gift_delivered = 1')
      .get().n,
  };

  sendJson(ctx.res, 200, {
    boxes: boxes.map((row) => summaryFromRow(row, user.id)),
    users: adminUsers(),
    stats,
  });
}

async function adminResetPassword(ctx) {
  const admin = requireAdmin(ctx);
  const targetId = Number(ctx.params.userId);
  const target = db
    .prepare('SELECT id, login, role FROM users WHERE id = ?')
    .get(targetId);
  if (!target) throw new HttpError(404, 'Пользователь не найден');
  if (target.id === admin.id) {
    throw new HttpError(409, 'Свой пароль меняйте в профиле');
  }

  const tempPassword = generatePassword(14);
  const { salt, hash } = await hashPassword(tempPassword);
  tx(() => {
    db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(
      hash,
      salt,
      target.id,
    );
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  });

  sendJson(ctx.res, 200, { login: target.login, tempPassword });
}

async function adminBlockUser(ctx) {
  const admin = requireAdmin(ctx);
  const targetId = Number(ctx.params.userId);
  const target = db.prepare('SELECT id, blocked FROM users WHERE id = ?').get(targetId);
  if (!target) throw new HttpError(404, 'Пользователь не найден');
  if (target.id === admin.id) {
    throw new HttpError(409, 'Нельзя заблокировать собственный аккаунт');
  }

  const blocked = ctx.body.blocked === undefined ? !target.blocked : Boolean(ctx.body.blocked);
  tx(() => {
    db.prepare('UPDATE users SET blocked = ? WHERE id = ?').run(blocked ? 1 : 0, target.id);
    if (blocked) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  });

  sendJson(ctx.res, 200, { ok: true, blocked });
}

async function adminDeleteUser(ctx) {
  const admin = requireAdmin(ctx);
  const targetId = Number(ctx.params.userId);
  const target = db
    .prepare('SELECT id, login, role FROM users WHERE id = ?')
    .get(targetId);
  if (!target) throw new HttpError(404, 'Пользователь не найден');
  if (target.id === admin.id) {
    throw new HttpError(409, 'Нельзя удалить собственный аккаунт');
  }

  // Каскад удалит сессии, участия, чат и коробки, созданные этим пользователем.
  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  sendJson(ctx.res, 200, { ok: true });
}

/* ------------------------------------------------------------------ */
/* router                                                             */
/* ------------------------------------------------------------------ */

const routes = [
  { method: 'POST', pattern: /^\/api\/register$/, handler: register },
  { method: 'POST', pattern: /^\/api\/login$/, handler: login },
  { method: 'POST', pattern: /^\/api\/logout$/, handler: logout },
  { method: 'GET', pattern: /^\/api\/me$/, handler: me },
  { method: 'POST', pattern: /^\/api\/me\/password$/, handler: changePassword },
  { method: 'GET', pattern: /^\/api\/boxes$/, handler: getBoxes },
  { method: 'POST', pattern: /^\/api\/boxes$/, handler: createBox },
  { method: 'POST', pattern: /^\/api\/boxes\/join$/, handler: joinBox },
  { method: 'GET', pattern: /^\/api\/boxes\/(?<id>\d+)$/, handler: showBox },
  { method: 'PATCH', pattern: /^\/api\/boxes\/(?<id>\d+)$/, handler: updateBox },
  { method: 'DELETE', pattern: /^\/api\/boxes\/(?<id>\d+)$/, handler: deleteBox },
  { method: 'POST', pattern: /^\/api\/boxes\/(?<id>\d+)\/wish$/, handler: saveWish },
  { method: 'POST', pattern: /^\/api\/boxes\/(?<id>\d+)\/confirm$/, handler: confirmWish },
  { method: 'POST', pattern: /^\/api\/boxes\/(?<id>\d+)\/draw$/, handler: draw },
  { method: 'POST', pattern: /^\/api\/boxes\/(?<id>\d+)\/gift$/, handler: updateGift },
  { method: 'POST', pattern: /^\/api\/boxes\/(?<id>\d+)\/leave$/, handler: leaveBox },
  {
    method: 'DELETE',
    pattern: /^\/api\/boxes\/(?<id>\d+)\/members\/(?<userId>\d+)$/,
    handler: removeMember,
  },
  {
    method: 'POST',
    pattern: /^\/api\/boxes\/(?<id>\d+)\/regenerate-code$/,
    handler: regenerateCode,
  },
  {
    method: 'POST',
    pattern: /^\/api\/boxes\/(?<id>\d+)\/organizers$/,
    handler: addOrganizer,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/boxes\/(?<id>\d+)\/organizers\/(?<userId>\d+)$/,
    handler: removeOrganizer,
  },
  {
    method: 'POST',
    pattern: /^\/api\/boxes\/(?<id>\d+)\/exclusions$/,
    handler: addExclusion,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/boxes\/(?<id>\d+)\/exclusions\/(?<aId>\d+)\/(?<bId>\d+)$/,
    handler: removeExclusion,
  },
  { method: 'GET', pattern: /^\/api\/boxes\/(?<id>\d+)\/chat$/, handler: listChat },
  { method: 'POST', pattern: /^\/api\/boxes\/(?<id>\d+)\/chat$/, handler: sendChat },
  { method: 'GET', pattern: /^\/api\/admin\/overview$/, handler: adminOverview },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/users\/(?<userId>\d+)\/block$/,
    handler: adminBlockUser,
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/users\/(?<userId>\d+)\/reset-password$/,
    handler: adminResetPassword,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/admin\/users\/(?<userId>\d+)$/,
    handler: adminDeleteUser,
  },
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'",
  );
}

function checkSameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site === 'cross-site') {
    throw new HttpError(403, 'Запрос отклонён (cross-site)');
  }
  const origin = req.headers.origin;
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'Некорректный Origin');
  }
  if (originHost !== req.headers.host) {
    throw new HttpError(403, 'Запрос отклонён (origin mismatch)');
  }
}

/**
 * Необязательный список разрешённых хостов (SANTA_ALLOWED_HOSTS=localhost,192.168.1.5).
 * Защищает от DNS-rebinding, когда приложение доступно по сети.
 */
function checkHost(req) {
  if (ALLOWED_HOSTS.length === 0) return;
  const host = String(req.headers.host || '')
    .toLowerCase()
    .replace(/:\d+$/, '');
  if (!ALLOWED_HOSTS.includes(host)) {
    throw new HttpError(403, 'Хост не разрешён');
  }
}

async function handleApi(req, res, url) {
  const route = routes.find(
    (candidate) => candidate.method === req.method && candidate.pattern.test(url.pathname),
  );
  if (!route) throw new HttpError(404, 'Метод API не найден');

  if (req.method !== 'GET') checkSameOrigin(req);

  const match = url.pathname.match(route.pattern);
  const params = match && match.groups ? match.groups : {};

  let body = {};
  if (req.method !== 'GET') {
    const contentType = req.headers['content-type'] || '';
    const length = Number(req.headers['content-length'] || 0);
    const hasBody = length > 0 || Boolean(req.headers['transfer-encoding']);
    if (hasBody) {
      if (!contentType.includes('application/json')) {
        throw new HttpError(415, 'Ожидается Content-Type: application/json');
      }
      body = await readJsonBody(req);
    }
  }

  const ctx = {
    req,
    res,
    url,
    params: { ...params, id: params.id ? Number(params.id) : undefined },
    body,
    user: currentUser(req),
  };

  await route.handler(ctx);
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, 'Метод не поддерживается');
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'Некорректный путь');
  }

  if (pathname === '/') pathname = '/index.html';

  const resolved = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    throw new HttpError(403, 'Доступ запрещён');
  }

  let filePath = resolved;
  let content;
  try {
    content = await fsp.readFile(filePath);
  } catch {
    if (path.extname(pathname)) throw new HttpError(404, 'Файл не найден');
    filePath = path.join(PUBLIC_DIR, 'index.html');
    content = await fsp.readFile(filePath);
  }

  const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(content);
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  try {
    checkHost(req);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    console.error('[server]', error);
    sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
  }
});

const { admin } = initDb();

// Автожеребьёвка по дедлайну: раз в минуту закрываем просроченные коробки.
function sweepDueDraws() {
  try {
    const drawn = runDueDraws();
    if (drawn.length > 0) {
      console.log(`[auto-draw] жеребьёвка по дедлайну: ${drawn.join(', ')}`);
    }
  } catch (error) {
    console.error('[auto-draw]', error);
  }
}
sweepDueDraws();
setInterval(sweepDueDraws, 60 * 1000).unref();

setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
}, 60 * 60 * 1000).unref();

function lanAddresses() {
  const result = [];
  try {
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses || []) {
        if (address.family === 'IPv4' && !address.internal) result.push(address.address);
      }
    }
  } catch {
    // some environments (restricted containers/namespaces) may not allow interface enumeration
  }
  return result;
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Порт ${PORT} уже занят. Задайте другой порт в переменной PORT.`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ❄  Тайный Санта — сервер запущен');
  console.log(`  Локально:  http://localhost:${PORT}`);
  for (const address of lanAddresses()) {
    console.log(`  В сети:    http://${address}:${PORT}`);
  }
  console.log(`  База:      ${path.join(DATA_DIR, 'santa.db')}`);
  if (admin) {
    console.log('');
    console.log('  🎅 Создана админская учётная запись:');
    console.log(`     логин:  ${admin.login}`);
    console.log(`     пароль: ${admin.password}`);
    console.log(`     файл:   ${admin.credentialsPath}`);
  }
  console.log('');
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
