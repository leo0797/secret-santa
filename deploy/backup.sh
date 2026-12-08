#!/usr/bin/env bash
# Резервная копия базы Тайного Санты.
# SQLite работает в режиме WAL, поэтому копировать файл «на живую» нельзя.
# Онлайн-бэкап делаем через sqlite3 .backup — он безопасен при работающем сервере.
#
# Установка:  sudo apt install -y sqlite3
# Запуск:     /opt/santa/deploy/backup.sh
# В cron (каждый день в 3:30):
#   30 3 * * * /opt/santa/deploy/backup.sh >> /var/log/santa-backup.log 2>&1

set -euo pipefail

APP_DIR="${SANTA_DATA_DIR:-/opt/santa/data}"
BACKUP_DIR="${SANTA_BACKUP_DIR:-/var/backups/santa}"
KEEP_DAYS="${SANTA_BACKUP_KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

sqlite3 "$APP_DIR/santa.db" ".backup '$BACKUP_DIR/santa-$STAMP.db'"
chmod 600 "$BACKUP_DIR/santa-$STAMP.db"

# Также сохраняем файл с данными админа, если он есть.
if [ -f "$APP_DIR/admin-credentials.txt" ]; then
  cp "$APP_DIR/admin-credentials.txt" "$BACKUP_DIR/admin-credentials-$STAMP.txt"
  chmod 600 "$BACKUP_DIR/admin-credentials-$STAMP.txt"
fi

# Удаляем копии старше KEEP_DAYS дней.
find "$BACKUP_DIR" -type f -name 'santa-*.db' -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR" -type f -name 'admin-credentials-*.txt' -mtime +"$KEEP_DAYS" -delete

echo "[$(date -Is)] backup ok: $BACKUP_DIR/santa-$STAMP.db"
