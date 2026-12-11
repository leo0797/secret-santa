'use strict';

/*
 * Восстановление базы Тайного Санты из резервной копии.
 *
 * Запуск:
 *   node scripts/restore.js /path/to/santa-2026-01-01T00-00-00-000Z.db --yes
 *   node scripts/restore.js --latest --yes
 *
 * Скрипт проверяет копию через PRAGMA integrity_check, сохраняет текущую базу
 * рядом (santa.db.pre-restore-<время>), убирает WAL/SHM и подменяет файл.
 * Сервер должен быть остановлен: иначе он продолжит писать в старую базу.
 *
 * Переменные окружения:
 *   SANTA_DATA_DIR    каталог с santa.db (по умолчанию ./data)
 *   SANTA_BACKUP_DIR  каталог с копиями (по умолчанию <data>/backups)
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.SANTA_DATA_DIR
  ? path.resolve(process.env.SANTA_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const BACKUP_DIR = process.env.SANTA_BACKUP_DIR
  ? path.resolve(process.env.SANTA_BACKUP_DIR)
  : path.join(DATA_DIR, 'backups');
const DB_FILE = path.join(DATA_DIR, 'santa.db');
const CONFIRMED = process.argv.includes('--yes');

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function latestBackup() {
  if (!fs.existsSync(BACKUP_DIR)) {
    throw new Error(`Каталог копий не найден: ${BACKUP_DIR}`);
  }
  const copies = fs
    .readdirSync(BACKUP_DIR)
    .filter((file) => /^santa-.*\.db$/.test(file))
    .map((file) => {
      const fullPath = path.join(BACKUP_DIR, file);
      return { fullPath, mtime: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  if (copies.length === 0) throw new Error(`В ${BACKUP_DIR} нет резервных копий`);
  return copies[0].fullPath;
}

function checkIntegrity(file) {
  let db;
  try {
    // readOnly не даёт SQLite создать журнал рядом с копией.
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    db = new DatabaseSync(file);
  }
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    const result = row ? row.integrity_check : 'unknown';
    if (result !== 'ok') throw new Error(`integrity_check = ${result}`);
  } finally {
    db.close();
  }
}

function main() {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  const source = process.argv.includes('--latest')
    ? latestBackup()
    : args[0]
      ? path.resolve(args[0])
      : '';

  if (!source) {
    console.error('Использование: node scripts/restore.js <файл-копии> --yes');
    console.error('       или: node scripts/restore.js --latest --yes');
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(source)) {
    console.error(`Копия не найдена: ${source}`);
    process.exitCode = 1;
    return;
  }

  console.log(`[restore] проверяю ${source}`);
  checkIntegrity(source);

  if (fs.existsSync(DB_FILE) && !CONFIRMED) {
    console.error(`[restore] база уже существует: ${DB_FILE}`);
    console.error('[restore] остановите сервер и повторите с флагом --yes');
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });

  let safety = null;
  if (fs.existsSync(DB_FILE)) {
    safety = `${DB_FILE}.pre-restore-${stamp()}`;
    fs.copyFileSync(DB_FILE, safety);
    console.log(`[restore] текущая база сохранена: ${safety}`);
  }

  // WAL/SHM от старой базы не должны пережить подмену файла.
  for (const suffix of ['-wal', '-shm']) {
    fs.rmSync(DB_FILE + suffix, { force: true });
  }

  fs.copyFileSync(source, DB_FILE);
  checkIntegrity(DB_FILE);

  console.log(`[restore] база восстановлена из ${source}`);
  console.log('[restore] теперь запустите сервер заново');
}

try {
  main();
} catch (error) {
  console.error(`[restore] ошибка: ${error.message}`);
  process.exitCode = 1;
}
