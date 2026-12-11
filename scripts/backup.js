'use strict';

/*
 * Резервная копия базы Тайного Санты.
 *
 * Копировать открытый WAL-файл нельзя: получится битая или устаревшая база.
 * Скрипт использует `VACUUM INTO` — SQLite сам создаёт согласованный снимок.
 *
 * Запуск вручную:      node scripts/backup.js
 * Постоянно в фоне:    node scripts/backup.js --loop
 *
 * Переменные окружения:
 *   SANTA_DATA_DIR             каталог с santa.db (по умолчанию ./data)
 *   SANTA_BACKUP_DIR           куда класть копии (по умолчанию <data>/backups)
 *   SANTA_BACKUP_KEEP          сколько последних копий хранить (по умолчанию 14)
 *   SANTA_BACKUP_INTERVAL_HOURS  интервал для --loop (по умолчанию 24)
 *   SANTA_BACKUP_REMOTE        куда копировать снимок, например user@host:/srv/santa
 *   SANTA_BACKUP_TRANSFER      auto | rsync | scp (по умолчанию auto)
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.SANTA_DATA_DIR
  ? path.resolve(process.env.SANTA_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const BACKUP_DIR = process.env.SANTA_BACKUP_DIR
  ? path.resolve(process.env.SANTA_BACKUP_DIR)
  : path.join(DATA_DIR, 'backups');
const KEEP = Math.max(1, Number(process.env.SANTA_BACKUP_KEEP) || 14);
const INTERVAL_HOURS = Math.max(1, Number(process.env.SANTA_BACKUP_INTERVAL_HOURS) || 24);
const LOOP = process.argv.includes('--loop');
const REMOTE = (process.env.SANTA_BACKUP_REMOTE || '').trim();
const TRANSFER = (process.env.SANTA_BACKUP_TRANSFER || 'auto').trim().toLowerCase();

const DB_FILE = path.join(DATA_DIR, 'santa.db');

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function hasBinary(name) {
  try {
    return spawnSync(name, ['--version'], { stdio: 'ignore', timeout: 5000 }).status === 0;
  } catch {
    return false;
  }
}

/**
 * Отправляет готовый снимок на другой хост. Это принципиально важно:
 * локальные копии лежат на том же томе, что и база, и не спасают от потери диска.
 * Цель SANTA_BACKUP_REMOTE должна быть существующим каталогом на другом хосте.
 */
function pushRemote(file) {
  if (!REMOTE) return;

  let tool = TRANSFER;
  if (tool === 'auto') tool = hasBinary('rsync') ? 'rsync' : 'scp';
  if (tool !== 'rsync' && tool !== 'scp') {
    throw new Error(`Неизвестный способ копирования SANTA_BACKUP_TRANSFER=${TRANSFER}`);
  }

  const target = tool === 'rsync' && !REMOTE.endsWith('/') ? `${REMOTE}/` : REMOTE;
  const sshOptions = 'ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes';
  const args =
    tool === 'rsync'
      ? ['-az', '-e', sshOptions, file, target]
      : ['-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes', file, target];

  console.log(`[backup] отправка на ${REMOTE} через ${tool}…`);
  execFileSync(tool, args, { stdio: 'inherit', timeout: 10 * 60 * 1000 });
  console.log('[backup] удалённая копия создана');
}

function rotate() {
  const copies = fs
    .readdirSync(BACKUP_DIR)
    .filter((file) => /^santa-.*\.db$/.test(file))
    .map((file) => {
      const fullPath = path.join(BACKUP_DIR, file);
      return { fullPath, mtime: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  for (const copy of copies.slice(KEEP)) {
    fs.unlinkSync(copy.fullPath);
    console.log(`[backup] удалена старая копия ${path.basename(copy.fullPath)}`);
  }
}

function backup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  if (!fs.existsSync(DB_FILE)) {
    throw new Error(`База не найдена: ${DB_FILE}`);
  }

  const target = path.join(BACKUP_DIR, `santa-${timestamp()}.db`);
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }

  const checkDb = new DatabaseSync(target);
  let integrity = 'unknown';
  try {
    const row = checkDb.prepare('PRAGMA integrity_check').get();
    integrity = row ? row.integrity_check : 'unknown';
  } finally {
    checkDb.close();
  }

  if (integrity !== 'ok') {
    fs.rmSync(target, { force: true });
    throw new Error(`Копия повреждена (integrity_check = ${integrity})`);
  }

  // Сначала чистим локальные копии, чтобы сбой отправки не копил их без предела.
  rotate();
  pushRemote(target);
  const size = fs.statSync(target).size;
  console.log(
    `[backup] ${target} (${(size / 1024).toFixed(1)} КиБ, integrity_check = ok, храним ${KEEP})`,
  );
}

function runSafely() {
  try {
    backup();
    return true;
  } catch (error) {
    console.error('[backup] ошибка:', error.message);
    // В режиме --loop не падаем навсегда: повторим попытку позже.
    if (!LOOP) process.exitCode = 1;
    return false;
  }
}

if (!LOOP) {
  runSafely();
} else {
  const RETRY_MS = Math.min(5 * 60 * 1000, INTERVAL_HOURS * 60 * 60 * 1000);
  const INTERVAL_MS = INTERVAL_HOURS * 60 * 60 * 1000;
  let timer = null;

  const schedule = (delay) => {
    timer = setTimeout(() => {
      const ok = runSafely();
      if (ok) console.log(`[backup] следующая копия через ${INTERVAL_HOURS} ч`);
      else console.log(`[backup] повтор через ${Math.round(RETRY_MS / 60000)} мин`);
      schedule(ok ? INTERVAL_MS : RETRY_MS);
    }, delay);
  };

  const stop = () => {
    if (timer) clearTimeout(timer);
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  // Первая копия сразу. Если база ещё не создана — повторим через несколько минут,
  // а не через сутки, как было бы с обычным setInterval.
  schedule(0);
}
