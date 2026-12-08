'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, generatePassword } = require('./auth');

const DATA_DIR = process.env.SANTA_DATA_DIR
  ? path.resolve(process.env.SANTA_DATA_DIR)
  : path.join(__dirname, '..', 'data');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'santa.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    login TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS boxes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    code TEXT NOT NULL UNIQUE,
    organizer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state TEXT NOT NULL DEFAULT 'collecting',
    budget TEXT NOT NULL DEFAULT '',
    auto_draw INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    drawn_at TEXT
  );

  CREATE TABLE IF NOT EXISTS memberships (
    box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wish TEXT NOT NULL DEFAULT '',
    confirmed INTEGER NOT NULL DEFAULT 0,
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (box_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
    santa_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ward_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_reads (
    box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    thread_santa_id INTEGER NOT NULL,
    last_read_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (box_id, user_id, thread_santa_id)
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
  CREATE INDEX IF NOT EXISTS idx_chat_thread ON chat_messages(box_id, santa_id, id);
`;

function nowIso() {
  return new Date().toISOString();
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback errors */
    }
    throw error;
  }
}

function ensureAdmin() {
  const existing = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get();
  if (existing.n > 0) return null;

  const login = (process.env.SANTA_ADMIN_LOGIN || 'admin').trim();
  const password = process.env.SANTA_ADMIN_PASSWORD || generatePassword(14);
  const { salt, hash } = hashPassword(password);

  db.prepare(
    `INSERT INTO users (login, name, password_hash, salt, role, created_at)
     VALUES (?, ?, ?, ?, 'admin', ?)`,
  ).run(login, 'Дед Мороз', hash, salt, nowIso());

  const credentialsPath = path.join(DATA_DIR, 'admin-credentials.txt');
  const content = [
    'Доступ в админ-панель Тайного Санты',
    '====================================',
    `Логин:  ${login}`,
    `Пароль: ${password}`,
    '',
    'Смените пароль в базе, если он был сгенерирован автоматически и попал в чужие руки.',
    'Файл создаётся один раз при первой инициализации базы.',
    '',
  ].join('\r\n');
  fs.writeFileSync(credentialsPath, content, 'utf8');

  return { login, password, credentialsPath };
}

function initDb() {
  // Ранние сборки хранили токен сессии открытым текстом. Сбрасываем такие сессии.
  const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map((column) => column.name);
  if (sessionColumns.length > 0 && !sessionColumns.includes('token_hash')) {
    db.exec('DROP TABLE sessions');
  }

  db.exec(schema);
  const admin = ensureAdmin();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
  return { admin };
}

module.exports = { db, tx, nowIso, initDb, DATA_DIR };
