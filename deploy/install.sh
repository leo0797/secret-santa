#!/usr/bin/env bash
# Полуавтоматическая установка Тайного Санты на Debian/Ubuntu.
#
# Запускать из папки проекта, от root:
#   cd /opt/santa
#   sudo bash deploy/install.sh
#
# Скрипт:
#   1) ставит Node.js 24 LTS (NodeSource),
#   2) создаёт системного пользователя santa,
#   3) готовит папку data и права,
#   4) ставит systemd-юнит и переменные окружения,
#   5) включает и запускает сервис.
#
# nginx и TLS настраиваются отдельно (см. deploy/nginx-santa.conf и README).

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Запустите от root: sudo bash deploy/install.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"

echo "==> Папка приложения: $APP_DIR"

# --- 1. Node.js 24 LTS ---
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ]; then
  echo "==> Node.js уже установлен: $(node -v)"
else
  echo "==> Устанавливаю Node.js 24 LTS (NodeSource)"
  apt-get update
  apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

node -v
echo "==> Проверяю node:sqlite"
node -e "require('node:sqlite'); console.log('node:sqlite доступен')"

# --- 2. Системный пользователь ---
if ! id -u santa >/dev/null 2>&1; then
  echo "==> Создаю пользователя santa"
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin santa
fi

# --- 3. Права на папку data ---
mkdir -p "$APP_DIR/data"
chown -R santa:santa "$APP_DIR"
chmod 700 "$APP_DIR/data"

# Встроенный Windows-Node на Linux не нужен.
if [ -d "$APP_DIR/.runtime" ]; then
  echo "==> Удаляю .runtime (Windows-сборка Node)"
  rm -rf "$APP_DIR/.runtime"
fi

# --- 4. Переменные окружения ---
if [ ! -f /etc/santa.env ]; then
  echo "==> Создаю /etc/santa.env (не забудьте поправить домен!)"
  install -m 600 -o root -g santa "$SCRIPT_DIR/santa.env.example" /etc/santa.env
else
  echo "==> /etc/santa.env уже существует — оставляю как есть"
fi

# --- 5. systemd ---
echo "==> Устанавливаю systemd-юнит"
install -m 644 "$SCRIPT_DIR/santa.service" /etc/systemd/system/santa.service
systemctl daemon-reload
systemctl enable santa.service
systemctl restart santa.service

sleep 1
systemctl --no-pager --full status santa.service || true

echo
echo "==> Готово. Дальше:"
echo "   1) Поправьте /etc/santa.env (SANTA_ALLOWED_HOSTS=<ваш домен>) и выполните:"
echo "        sudo systemctl restart santa"
echo "   2) Настройте nginx по deploy/nginx-santa.conf и выпустите сертификат:"
echo "        sudo apt install -y nginx certbot python3-certbot-nginx"
echo "        sudo certbot --nginx -d <ваш домен>"
echo "   3) Логи админа при первом запуске: sudo cat $APP_DIR/data/admin-credentials.txt"
