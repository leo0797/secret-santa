#!/usr/bin/env bash
#
# Тайный Санта — установка одной командой.
#
#   bash <(curl -Ls https://raw.githubusercontent.com/leo0797/secret-santa/master/install.sh)
#
# Что делает:
#   1. ставит базовые пакеты и Docker Engine + compose (если их нет);
#   2. спрашивает домен, веб-сервер (nginx + Let's Encrypt или Caddy с авто-HTTPS),
#      порт и данные администратора;
#   3. скачивает исходники и собирает контейнер;
#   4. настраивает выбранный веб-сервер и HTTPS;
#   5. запускает сайт и печатает адрес.
#
# Полезные флаги: --help
#
set -Eeuo pipefail

REPO="leo0797/secret-santa"
BRANCH="master"
TARBALL_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"

# ---------- оформление ----------
if [ -t 1 ]; then
  C_RESET=$'\033[0m'; C_BOLD=$'\033[1m'; C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_BLUE=$'\033[36m'
else
  C_RESET=''; C_BOLD=''; C_RED=''; C_GREEN=''; C_YELLOW=''; C_BLUE=''
fi
info() { printf '%s==>%s %s\n' "$C_BLUE" "$C_RESET" "$*"; }
ok()   { printf '%s ok %s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn() { printf '%s[!]%s %s\n' "$C_YELLOW" "$C_RESET" "$*" >&2; }
die()  { printf '%s[x]%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; exit 1; }
trap 'die "Ошибка на строке $LINENO"' ERR

# ---------- значения, заданные через окружение ----------
ENV_DIR="${SANTA_DIR:-}"
ENV_SOURCE="${SANTA_SOURCE_DIR:-}"
ENV_PORT="${SANTA_PORT:-}"
ENV_DOMAIN="${SANTA_DOMAIN:-}"
ENV_EMAIL="${SANTA_EMAIL:-}"
ENV_LOGIN="${SANTA_ADMIN_LOGIN:-}"
ENV_PASS="${SANTA_ADMIN_PASSWORD:-}"
ENV_WEB="${SANTA_WEBSERVER:-}"
ENV_NO_NGINX="${SANTA_NO_NGINX:-0}"
ENV_NO_TLS="${SANTA_NO_TLS:-0}"

# ---------- аргументы ----------
ARG_DIR=""; ARG_SOURCE=""; ARG_PORT=""; ARG_DOMAIN=""; ARG_EMAIL=""
ARG_LOGIN=""; ARG_PASS=""; ARG_WEB=""
ARG_NO_NGINX=0; ARG_NO_TLS=0
ASSUME_YES="${SANTA_YES:-0}"
DRY_RUN=0
RECONFIGURE=0
BACKUP_KEEP=""
BACKUP_INTERVAL_HOURS=""

usage() {
  cat <<'EOF'
Установщик «Тайного Санты».

Использование:
  bash <(curl -Ls https://raw.githubusercontent.com/leo0797/secret-santa/master/install.sh)
  или, если скрипт уже скачан:
  sudo bash install.sh [флаги]

Флаги:
  -d, --domain ДОМЕН      домен сайта (например santa.example.com).
                          Пусто — без HTTPS, доступ по IP:порт.
      --email EMAIL        e-mail для Let's Encrypt (только nginx).
      --webserver ИМЯ      nginx (по умолчанию), caddy или none.
                           nginx — сертификат через Let's Encrypt;
                           caddy — автоматический HTTPS, e-mail не нужен;
                           none  — без прокси, порт публикуется напрямую.
      --caddy              то же, что --webserver caddy.
      --nginx              то же, что --webserver nginx.
  -p, --port ПОРТ          порт на хосте (по умолчанию 3000).
      --admin-login ЛОГИН  логин администратора (по умолчанию admin).
      --admin-password ПАР  пароль администратора (иначе спросим/сгенерируем).
      --dir КАТАЛОГ        каталог установки (по умолчанию /opt/santa).
      --source КАТАЛОГ     взять исходники из локального каталога (для разработки).
      --no-nginx           без прокси, публиковать порт напрямую (= --webserver none).
      --no-tls             без HTTPS (для nginx — только HTTP; для caddy — HTTP вместо авто-HTTPS).
      --reconfigure        переспросить настройки, даже если уже установлено.
  -y, --yes                не задавать вопросов, использовать значения по умолчанию.
      --dry-run            показать, что будет сделано, ничего не меняя.
  -h, --help               эта справка.

Переменные окружения (альтернатива флагам):
  SANTA_DIR, SANTA_PORT, SANTA_DOMAIN, SANTA_EMAIL, SANTA_WEBSERVER,
  SANTA_ADMIN_LOGIN, SANTA_ADMIN_PASSWORD, SANTA_NO_NGINX,
  SANTA_NO_TLS, SANTA_YES, SANTA_SOURCE_DIR
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -d|--domain)        ARG_DOMAIN="${2:?--domain требует значение}"; shift 2 ;;
    --email)            ARG_EMAIL="${2:?--email требует значение}"; shift 2 ;;
    --webserver|--proxy) ARG_WEB="${2:?--webserver требует значение}"; shift 2 ;;
    --caddy)            ARG_WEB=caddy; shift ;;
    --nginx)            ARG_WEB=nginx; shift ;;
    -p|--port)          ARG_PORT="${2:?--port требует значение}"; shift 2 ;;
    --admin-login)      ARG_LOGIN="${2:?--admin-login требует значение}"; shift 2 ;;
    --admin-password)   ARG_PASS="${2:?--admin-password требует значение}"; shift 2 ;;
    --dir)              ARG_DIR="${2:?--dir требует значение}"; shift 2 ;;
    --source)           ARG_SOURCE="${2:?--source требует значение}"; shift 2 ;;
    --no-nginx)         ARG_NO_NGINX=1; shift ;;
    --no-tls)           ARG_NO_TLS=1; shift ;;
    --reconfigure)      RECONFIGURE=1; shift ;;
    -y|--yes)           ASSUME_YES=1; shift ;;
    --dry-run)          DRY_RUN=1; shift ;;
    -h|--help)          usage; exit 0 ;;
    *)                  die "Неизвестный аргумент: $1 (см. --help)" ;;
  esac
done

INSTALL_DIR="${ARG_DIR:-${ENV_DIR:-/opt/santa}}"
SOURCE_DIR="${ARG_SOURCE:-${ENV_SOURCE:-}}"

# ---------- root / sudo ----------
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "Нужны права root. Запустите через sudo."
  SUDO="sudo"
fi

run_sudo() {
  if [ "$DRY_RUN" = 1 ]; then
    printf '%s[dry]%s %s\n' "$C_YELLOW" "$C_RESET" "$*"
    return 0
  fi
  if [ -n "$SUDO" ]; then "$SUDO" "$@"; else "$@"; fi
}

# ---------- ввод ----------
have_tty() { [ -r /dev/tty ] && [ -w /dev/tty ]; }

ask() {
  local __var="$1" __prompt="$2" __default="${3:-}" __answer=""
  if [ "$ASSUME_YES" = 1 ] || ! have_tty; then
    printf -v "$__var" '%s' "$__default"
    return 0
  fi
  printf '%s' "$__prompt" >&2
  if [ -n "$__default" ]; then printf ' [%s]' "$__default" >&2; fi
  printf ': ' >&2
  IFS= read -r __answer </dev/tty || __answer=""
  if [ -z "$__answer" ]; then __answer="$__default"; fi
  printf -v "$__var" '%s' "$__answer"
}

ask_secret() {
  local __var="$1" __prompt="$2" __answer=""
  if [ "$ASSUME_YES" = 1 ] || ! have_tty; then
    printf -v "$__var" '%s' ""
    return 0
  fi
  printf '%s' "$__prompt" >&2
  IFS= read -rs __answer </dev/tty || __answer=""
  printf '\n' >&2
  printf -v "$__var" '%s' "$__answer"
}

confirm() {
  local prompt="$1" answer=""
  if [ "$ASSUME_YES" = 1 ]; then return 0; fi
  have_tty || return 1
  printf '%s [y/N]: ' "$prompt" >&2
  IFS= read -r answer </dev/tty || answer=""
  case "${answer,,}" in y|yes|д|да) return 0 ;; *) return 1 ;; esac
}

gen_password() {
  LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 20 || true
}

dotenv_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

is_ip() { [[ "${1:-}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; }
valid_domain() {
  [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] && [[ "$1" == *.* ]]
}

# ---------- пакеты ----------
PM=""
detect_pm() {
  if command -v apt-get >/dev/null 2>&1; then PM=apt
  elif command -v dnf >/dev/null 2>&1; then PM=dnf
  elif command -v yum >/dev/null 2>&1; then PM=yum
  elif command -v apk >/dev/null 2>&1; then PM=apk
  fi
}

pkg_install() {
  [ "$#" -gt 0 ] || return 0
  info "Устанавливаю пакеты: $*"
  case "$PM" in
    apt) run_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" ;;
    dnf) run_sudo dnf install -y -q "$@" ;;
    yum) run_sudo yum install -y -q "$@" ;;
    apk) run_sudo apk add --no-cache "$@" ;;
    *)   warn "Пакетный менеджер не распознан, поставьте вручную: $*"; return 1 ;;
  esac
}

ensure_base_deps() {
  if [ "$DRY_RUN" = 1 ]; then
    for c in curl tar; do
      command -v "$c" >/dev/null 2>&1 || printf '[dry] установить %s\n' "$c"
    done
    return 0
  fi
  # На большинстве серверов curl/tar и корневые сертификаты уже есть. Не трогаем
  # пакетный менеджер зря: apt при установке пытается донастроить все «висящие»
  # пакеты (например, grub-pc без выбранного диска) и заваливает вывод ошибками
  # dpkg, хотя к Тайному Санте они отношения не имеют.
  if command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1 \
     && { [ -f /etc/ssl/certs/ca-certificates.crt ] || [ -f /etc/pki/tls/certs/ca-bundle.crt ]; }; then
    ok "Базовые пакеты уже установлены"
    return 0
  fi
  if [ "$PM" = apt ]; then
    run_sudo apt-get update -qq || warn "apt-get update завершился с ошибкой"
  fi
  if ! pkg_install ca-certificates curl tar; then
    warn "Не удалось доустановить пакеты."
    warn "Если dpkg просит настроить пакет (например, grub-pc), выполните:"
    warn "  sudo DEBIAN_FRONTEND=dialog dpkg --configure -a"
  fi
  command -v curl >/dev/null 2>&1 || die "Не удалось установить curl"
  command -v tar  >/dev/null 2>&1 || die "Не удалось установить tar"
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1 && { docker compose version >/dev/null 2>&1 || $SUDO docker compose version >/dev/null 2>&1; }; then
    ok "Docker уже установлен"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry] установить Docker Engine + compose\n'
    return 0
  fi
  info "Устанавливаю Docker Engine (это может занять минуту)..."
  local tmp; tmp="$(mktemp)"
  curl -fsSL https://get.docker.com -o "$tmp" || die "Не удалось скачать установщик Docker"
  run_sudo sh "$tmp" || die "Установка Docker не удалась"
  rm -f "$tmp"
  if command -v systemctl >/dev/null 2>&1; then
    run_sudo systemctl enable --now docker || true
  else
    run_sudo service docker start || true
  fi
  if ! $SUDO docker compose version >/dev/null 2>&1; then
    die "Docker установлен, но плагин compose недоступен. Установите docker-compose-plugin."
  fi
  ok "Docker установлен"
}

# ---------- конфигурация ----------
STATE_FILE=""
normalize_webserver() {
  case "${1,,}" in
    nginx)             printf 'nginx' ;;
    caddy)             printf 'caddy' ;;
    none|no|off|нет|-) printf 'none' ;;
    *)                 return 1 ;;
  esac
}

resolve_config() {
  STATE_FILE="$INSTALL_DIR/.santa-install"

  WEB_SERVER="nginx"
  if [ -f "$STATE_FILE" ]; then
    DOMAIN="$(sed -n 's/^DOMAIN=//p' "$STATE_FILE" | tail -n 1)"
    HOST_PORT="$(sed -n 's/^PORT=//p' "$STATE_FILE" | tail -n 1)"
    EMAIL="$(sed -n 's/^EMAIL=//p' "$STATE_FILE" | tail -n 1)"
    WEB_SERVER="$(sed -n 's/^PROXY=//p' "$STATE_FILE" | tail -n 1)"
    if [ -z "$WEB_SERVER" ]; then
      # совместимость со старым форматом: NGINX=0/1
      local legacy_nginx
      legacy_nginx="$(sed -n 's/^NGINX=//p' "$STATE_FILE" | tail -n 1)"
      if [ "$legacy_nginx" = 0 ]; then WEB_SERVER=none; else WEB_SERVER=nginx; fi
    fi
    WANT_TLS="$(sed -n 's/^TLS=//p' "$STATE_FILE" | tail -n 1)"
    : "${WANT_TLS:=1}"
    if [ -f "$INSTALL_DIR/.env" ]; then
      ADMIN_PASSWORD="$(sed -n 's/^SANTA_ADMIN_PASSWORD="\(.*\)"$/\1/p' "$INSTALL_DIR/.env" | tail -n 1)"
      BACKUP_KEEP="$(sed -n 's/^SANTA_BACKUP_KEEP=//p' "$INSTALL_DIR/.env" | tail -n 1 | tr -d '"')"
      BACKUP_INTERVAL_HOURS="$(sed -n 's/^SANTA_BACKUP_INTERVAL_HOURS=//p' "$INSTALL_DIR/.env" | tail -n 1 | tr -d '"')"
    fi
    if [ "$RECONFIGURE" != 1 ]; then
      info "Найден существующий конфиг — обновляю установку (--reconfigure чтобы изменить настройки)"
    fi
  else
    WANT_TLS=1
  fi

  # явные флаги/переменные окружения важнее сохранённого состояния
  DOMAIN="${ARG_DOMAIN:-${ENV_DOMAIN:-${DOMAIN:-}}}"
  HOST_PORT="${ARG_PORT:-${ENV_PORT:-${HOST_PORT:-}}}"
  EMAIL="${ARG_EMAIL:-${ENV_EMAIL:-${EMAIL:-}}}"
  ADMIN_LOGIN="${ARG_LOGIN:-${ENV_LOGIN:-admin}}"
  ADMIN_PASSWORD="${ARG_PASS:-${ENV_PASS:-${ADMIN_PASSWORD:-}}}"

  if [ -n "$ARG_WEB" ]; then
    WEB_SERVER="$(normalize_webserver "$ARG_WEB")" \
      || die "Неизвестный веб-сервер: $ARG_WEB (доступны nginx, caddy, none)"
  elif [ -n "$ENV_WEB" ]; then
    WEB_SERVER="$(normalize_webserver "$ENV_WEB")" \
      || die "Неизвестный SANTA_WEBSERVER: $ENV_WEB (доступны nginx, caddy, none)"
  fi
  if [ "$ARG_NO_NGINX" = 1 ] || [ "$ENV_NO_NGINX" = 1 ]; then WEB_SERVER=none; fi
  if [ "$ARG_NO_TLS" = 1 ] || [ "$ENV_NO_TLS" = 1 ]; then WANT_TLS=0; fi

  # явный выбор прокси или --reconfigure снова включает HTTPS (если не указан --no-tls)
  if [ "$RECONFIGURE" = 1 ] || [ -n "$ARG_WEB" ] || [ -n "$ENV_WEB" ]; then
    if [ "$ARG_NO_TLS" != 1 ] && [ "$ENV_NO_TLS" != 1 ] && [ "$WEB_SERVER" != none ]; then
      WANT_TLS=1
    fi
  fi

  local first_run=0
  { [ -f "$STATE_FILE" ] && [ "$RECONFIGURE" != 1 ]; } || first_run=1

  if [ "$first_run" = 1 ]; then
    ask DOMAIN "Домен сайта (пусто — без HTTPS, доступ по IP:порт)" "${DOMAIN:-}"
    # нормализуем то, что мог ввести пользователь
    DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
    DOMAIN="${DOMAIN%.}"
    if [ -n "$DOMAIN" ] && ! is_ip "$DOMAIN"; then
      valid_domain "$DOMAIN" || die "Похоже, это не домен: $DOMAIN"
    fi

    if [ -n "$DOMAIN" ] && ! is_ip "$DOMAIN"; then
      ask WEB_SERVER "Веб-сервер: nginx (Let's Encrypt), caddy (авто-HTTPS) или none" "${WEB_SERVER:-nginx}"
      WEB_SERVER="$(normalize_webserver "$WEB_SERVER")" \
        || die "Неизвестный веб-сервер: $WEB_SERVER (доступны nginx, caddy, none)"
    fi

    ask HOST_PORT "Порт на хосте" "${HOST_PORT:-3000}"
    ask ADMIN_LOGIN "Логин администратора" "${ADMIN_LOGIN:-admin}"

    if [ -z "$ADMIN_PASSWORD" ]; then
      ask_secret ADMIN_PASSWORD "Пароль администратора (Enter — сгенерировать)"
      if [ -z "$ADMIN_PASSWORD" ]; then
        ADMIN_PASSWORD="$(gen_password)"
        info "Сгенерирован пароль администратора (покажу в конце)"
      fi
    fi

    if [ "$WEB_SERVER" = nginx ] && [ "$WANT_TLS" = 1 ]; then
      ask EMAIL "E-mail для Let's Encrypt (Enter — без HTTPS)" "${EMAIL:-}"
    fi
  fi

  HOST_PORT="${HOST_PORT:-3000}"
  ADMIN_LOGIN="${ADMIN_LOGIN:-admin}"
  ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(gen_password)}"

  # без домена прокси не нужен: публикуем порт напрямую
  if [ -z "$DOMAIN" ] || is_ip "$DOMAIN"; then
    if [ "$WEB_SERVER" != none ]; then
      info "Домен не указан — веб-сервер не настраиваю, сайт будет доступен по IP:порт"
    fi
    WEB_SERVER=none
  fi
  if [ "$WEB_SERVER" = none ]; then WANT_TLS=0; fi

  [[ "$HOST_PORT" =~ ^[0-9]+$ ]] && [ "$HOST_PORT" -ge 1 ] && [ "$HOST_PORT" -le 65535 ] \
    || die "Некорректный порт: $HOST_PORT"

  if [ "$WANT_TLS" = 1 ] && [ -z "$DOMAIN" ]; then WANT_TLS=0; fi
  if [ "$WEB_SERVER" = nginx ] && [ "$WANT_TLS" = 1 ] && [ -z "$EMAIL" ]; then
    warn "Не указан e-mail — HTTPS настраивать не буду, сайт будет по HTTP."
    WANT_TLS=0
  fi

  WANT_NGINX=0
  if [ "$WEB_SERVER" = nginx ]; then WANT_NGINX=1; fi

  local tls_text="нет" web_text
  if [ "$WANT_TLS" = 1 ]; then
    if [ "$WEB_SERVER" = caddy ]; then
      tls_text="да (Caddy, автоматически)"
    else
      tls_text="да (Let's Encrypt)"
    fi
  fi
  case "$WEB_SERVER" in
    nginx) web_text="nginx" ;;
    caddy) web_text="Caddy" ;;
    *)     web_text="нет (порт $HOST_PORT)" ;;
  esac
  info "Каталог:    $INSTALL_DIR"
  info "Домен:      ${DOMAIN:-<нет, доступ по IP:порт>}"
  info "Веб-сервер: $web_text"
  info "HTTPS:      $tls_text"
  info "Порт:       $HOST_PORT"
  info "Админ:      $ADMIN_LOGIN"

  confirm "Продолжить установку?" || die "Отменено пользователем."
}

# ---------- файлы ----------
fetch_source() {
  info "Готовлю файлы в $INSTALL_DIR"
  run_sudo mkdir -p "$INSTALL_DIR"

  local src="$SOURCE_DIR" tmp=""
  if [ -n "$src" ]; then
    [ -f "$src/server.js" ] || die "В каталоге $src нет server.js"
  else
    tmp="$(mktemp -d)"
    info "Скачиваю исходники с GitHub..."
    if [ "$DRY_RUN" = 1 ]; then
      printf '[dry] скачать %s\n' "$TARBALL_URL"
      src="$tmp"
    else
      curl -fsSL "$TARBALL_URL" | tar -xz -C "$tmp" --strip-components=1 \
        || die "Не удалось скачать исходники"
      src="$tmp"
    fi
  fi

  if [ "$DRY_RUN" != 1 ]; then
    if [ -n "$SOURCE_DIR" ] && [ "$(readlink -f "$src")" = "$(readlink -f "$INSTALL_DIR")" ]; then
      info "Источник совпадает с каталогом установки — копирование не нужно"
    else
      ( cd "$src" && tar -cf - \
          --exclude='./.git' --exclude='./.env' --exclude='./data' \
          --exclude='./node_modules' --exclude='./.runtime' . ) \
        | $SUDO tar -xf - -C "$INSTALL_DIR"
    fi
  fi
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
}

write_config() {
  local bind="127.0.0.1" secure=0 trust=0
  local backup_keep="${BACKUP_KEEP:-14}" backup_interval="${BACKUP_INTERVAL_HOURS:-24}"
  if [ "$WEB_SERVER" = none ]; then bind="0.0.0.0"; fi
  if [ "$WANT_TLS" = 1 ]; then secure=1; fi
  if [ "$WEB_SERVER" != none ]; then trust=1; fi
  [[ "$backup_keep" =~ ^[0-9]+$ ]] || backup_keep=14
  [[ "$backup_interval" =~ ^[0-9]+$ ]] || backup_interval=24

  info "Записываю настройки"
  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry] записать %s/.env и %s\n' "$INSTALL_DIR" "$STATE_FILE"
    return 0
  fi

  local tmpf; tmpf="$(mktemp)"
  (
    umask 077
    {
      printf '# Сгенерировано install.sh %s\n' "$(date -u +%FT%TZ)"
      printf 'SANTA_PORT=%s\n' "$HOST_PORT"
      printf 'SANTA_BIND=%s\n' "$bind"
      printf 'SANTA_ALLOWED_HOSTS="%s"\n' "$DOMAIN"
      printf 'SANTA_SECURE_COOKIES=%s\n' "$secure"
      printf 'SANTA_TRUST_PROXY=%s\n' "$trust"
      printf 'SANTA_ADMIN_LOGIN="%s"\n' "$(dotenv_escape "$ADMIN_LOGIN")"
      printf 'SANTA_ADMIN_PASSWORD="%s"\n' "$(dotenv_escape "$ADMIN_PASSWORD")"
      printf 'SANTA_BACKUP_KEEP=%s\n' "$backup_keep"
      printf 'SANTA_BACKUP_INTERVAL_HOURS=%s\n' "$backup_interval"
    } > "$tmpf"
  )
  $SUDO install -m 600 "$tmpf" "$INSTALL_DIR/.env"
  rm -f "$tmpf"

  {
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'PORT=%s\n' "$HOST_PORT"
    printf 'EMAIL=%s\n' "$EMAIL"
    printf 'PROXY=%s\n' "$WEB_SERVER"
    printf 'NGINX=%s\n' "$WANT_NGINX"
    printf 'TLS=%s\n' "$WANT_TLS"
  } | $SUDO tee "$STATE_FILE" >/dev/null
  $SUDO chmod 644 "$STATE_FILE"
}

# ---------- docker ----------
compose() {
  run_sudo docker compose --project-directory "$INSTALL_DIR" \
    -f "$INSTALL_DIR/docker-compose.yml" "$@"
}

build_image() {
  info "Собираю образ (первый раз — пара минут)..."
  if [ "$DRY_RUN" = 1 ]; then printf '[dry] docker compose build\n'; return 0; fi
  compose build
}

migrate_legacy() {
  # Автоперенос имеет смысл только для стандартного каталога.
  [ "$INSTALL_DIR" = "/opt/santa" ] || return 0
  command -v systemctl >/dev/null 2>&1 || return 0

  if systemctl is-active --quiet santa 2>/dev/null; then
    warn "Найдена запущенная служба santa (systemd), она занимает порт."
    if [ "$ASSUME_YES" != 1 ]; then
      confirm "Остановить и отключить службу santa, перейти на Docker?" \
        || die "Отменено. Освободите порт: systemctl stop santa"
    fi
    run_sudo systemctl stop santa
    run_sudo systemctl disable santa || true
    ok "Служба santa остановлена и отключена"
  fi

  if [ -f "$INSTALL_DIR/data/santa.db" ]; then
    if [ "$DRY_RUN" = 1 ]; then printf '[dry] перенести базу из %s/data в том santa-data\n' "$INSTALL_DIR"; return 0; fi
    if ! $SUDO docker run --rm -v santa-data:/data santa:latest \
           sh -c 'test -f /data/santa.db' >/dev/null 2>&1; then
      info "Переношу существующую базу в том santa-data"
      $SUDO docker run --rm -v santa-data:/data -v "$INSTALL_DIR/data:/old:ro" santa:latest \
        sh -c 'cp -a /old/. /data/ && chown -R node:node /data'
      ok "База перенесена"
    fi
  fi
}

start_container() {
  info "Запускаю сайт..."
  if [ "$DRY_RUN" = 1 ]; then printf '[dry] docker compose up -d\n'; return 0; fi
  compose up -d --remove-orphans
}

wait_ready() {
  if [ "$DRY_RUN" = 1 ]; then return 0; fi
  info "Жду, пока сайт ответит..."
  local i code
  # Приложение проверяет Host по SANTA_ALLOWED_HOSTS. Прямой запрос на
  # 127.0.0.1 без нужного Host получает 403 — это не ошибка сайта, а защита.
  # Поэтому health-check идёт с тем же Host, что и реальный домен.
  for i in $(seq 1 60); do
    if [ -n "$DOMAIN" ]; then
      code="$(curl -s -o /dev/null -H "Host: $DOMAIN" -w '%{http_code}' "http://127.0.0.1:${HOST_PORT}/" 2>/dev/null || true)"
    else
      code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HOST_PORT}/" 2>/dev/null || true)"
    fi
    if [ -n "$code" ] && [ "$code" != "000" ] && [ "$code" -lt 500 ] 2>/dev/null; then
      if [ "$code" = "403" ]; then
        warn "Сайт отвечает, но отклоняет Host $DOMAIN (HTTP 403)"
        warn "Проверьте SANTA_ALLOWED_HOSTS в $INSTALL_DIR/.env"
      else
        ok "Сайт отвечает (HTTP $code)"
      fi
      return 0
    fi
    sleep 1
  done
  warn "Сайт не ответил за 60 секунд. Логи: docker compose --project-directory $INSTALL_DIR logs"
  return 1
}

# ---------- nginx / TLS ----------
install_nginx() {
  if command -v nginx >/dev/null 2>&1; then return 0; fi
  case "$PM" in
    apt|dnf|yum|apk) pkg_install nginx ;;
    *) die "Nginx не установлен. Поставьте его или запустите с --no-nginx" ;;
  esac
}

install_certbot() {
  case "$PM" in
    apt|dnf|yum) pkg_install certbot python3-certbot-nginx ;;
    apk)         pkg_install certbot certbot-nginx ;;
    *)           die "Certbot не установлен. Поставьте его или запустите с --no-tls" ;;
  esac
}

reload_nginx() {
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable nginx >/dev/null 2>&1 || true
    $SUDO systemctl reload nginx 2>/dev/null || $SUDO systemctl restart nginx
  else
    $SUDO service nginx reload 2>/dev/null || $SUDO service nginx restart
  fi
}

nginx_config() {
  cat <<'EOF'
server {
    listen 80;
    listen [::]:80;
    server_name __DOMAIN__;

    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:__PORT__;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 75s;
        proxy_connect_timeout 5s;
    }
}
EOF
}

setup_nginx() {
  [ -n "$DOMAIN" ] || return 0

  info "Настраиваю nginx для $DOMAIN"
  install_nginx

  local target link=""
  if [ -d /etc/nginx/sites-available ]; then
    target=/etc/nginx/sites-available/santa
    link=/etc/nginx/sites-enabled/santa
  else
    target=/etc/nginx/conf.d/santa.conf
  fi

  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry] записать %s, при необходимости получить сертификат и перезагрузить nginx\n' "$target"
    return 0
  fi

  if [ -f "$target" ] \
     && grep -q "server_name[[:space:]]*$DOMAIN;" "$target" \
     && grep -q "proxy_pass http://127.0.0.1:$HOST_PORT;" "$target"; then
    ok "nginx уже настроен"
  else
    if [ -f "$target" ]; then
      local backup="${target}.bak.$(date +%Y%m%d%H%M%S)"
      run_sudo cp -a "$target" "$backup"
      info "Старый конфиг сохранён: $backup"
    fi
    nginx_config | sed -e "s/__DOMAIN__/$DOMAIN/g" -e "s/__PORT__/$HOST_PORT/g" \
      | $SUDO tee "$target" >/dev/null
    if [ -n "$link" ]; then run_sudo ln -sfn "$target" "$link"; fi
    run_sudo nginx -t
    ok "nginx настроен"
  fi

  reload_nginx

  if [ "$WANT_TLS" = 1 ]; then
    command -v certbot >/dev/null 2>&1 || install_certbot
    info "Настраиваю HTTPS для $DOMAIN"
    if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
      run_sudo certbot --nginx -d "$DOMAIN" --redirect --non-interactive --keep-until-expiring \
        || warn "Certbot не смог обновить настройки, HTTPS мог остаться прежним"
    else
      if run_sudo certbot --nginx -d "$DOMAIN" --email "$EMAIL" --agree-tos \
           --redirect --non-interactive; then
        ok "HTTPS включён"
      else
        warn "Не удалось получить сертификат. Сайт остаётся доступен по HTTP."
      fi
    fi
    reload_nginx
  fi
}

install_caddy() {
  if command -v caddy >/dev/null 2>&1; then return 0; fi
  if [ -n "$PM" ]; then
    if pkg_install caddy; then return 0; fi
  fi

  warn "Пакет caddy недоступен — ставлю официальный бинарник"
  local arch tmp
  case "$(uname -m)" in
    x86_64|amd64)  arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    armv7l|armv7)  arch=armv7 ;;
    *)             die "Неизвестная архитектура для Caddy: $(uname -m)" ;;
  esac

  tmp="$(mktemp -d)"
  if ! curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=${arch}" -o "$tmp/caddy"; then
    rm -rf "$tmp"
    die "Не удалось скачать Caddy"
  fi
  run_sudo install -m 755 "$tmp/caddy" /usr/local/bin/caddy
  rm -rf "$tmp"
  run_sudo mkdir -p /etc/caddy

  if command -v systemctl >/dev/null 2>&1; then
    local unit; unit="$(mktemp)"
    cat > "$unit" <<'EOF'
[Unit]
Description=Caddy web server
Documentation=https://caddyserver.com/docs/
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile
Restart=on-failure
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF
    run_sudo install -m 644 "$unit" /etc/systemd/system/caddy.service
    rm -f "$unit"
    run_sudo systemctl daemon-reload
  fi
  ok "Caddy установлен"
}

reload_caddy() {
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable caddy >/dev/null 2>&1 || true
    if ! $SUDO systemctl restart caddy; then
      die "Caddy не запустился. Проверьте логи: journalctl -u caddy"
    fi
  else
    if ! $SUDO service caddy restart; then
      die "Caddy не запустился. Проверьте системный журнал."
    fi
  fi
}

caddy_config() {
  # Необязательный e-mail для ACME (если задан через --email).
  if [ -n "$EMAIL" ]; then
    printf '{\n\temail %s\n}\n\n' "$EMAIL"
  fi
  # С доменом Caddy сам получает сертификат; без TLS слушаем только :80.
  if [ "$WANT_TLS" = 1 ]; then
    printf '%s {\n' "$DOMAIN"
  else
    printf ':80 {\n'
  fi
  printf '\tencode gzip\n'
  printf '\treverse_proxy 127.0.0.1:%s\n' "$HOST_PORT"
  printf '}\n'
}

setup_caddy() {
  if [ -z "$DOMAIN" ]; then
    warn "Caddy выбран, но домен не указан — пропускаю настройку"
    return 0
  fi

  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry] установить Caddy (если нужно) и настроить /etc/caddy/Caddyfile для %s\n' "$DOMAIN"
    return 0
  fi

  # Смотрим, кто реально занимает 80/443. Запущенный, но пустой nginx не мешает.
  local busy=""
  if command -v ss >/dev/null 2>&1; then
    busy="$(ss -ltnpH 2>/dev/null | awk '$4 ~ /:(80|443)$/ {print}')"
  elif command -v netstat >/dev/null 2>&1; then
    busy="$(netstat -ltnp 2>/dev/null | awk '$4 ~ /:(80|443)$/ {print}')"
  fi
  if [ -n "$busy" ] && ! printf '%s\n' "$busy" | grep -qi 'caddy'; then
    if printf '%s\n' "$busy" | grep -qi 'nginx'; then
      die "Порты 80/443 заняты nginx. Выберите --webserver nginx или остановите nginx (systemctl stop nginx)."
    fi
    die "Порты 80/443 заняты другим процессом. Освободите их или выберите --webserver nginx."
  fi

  info "Настраиваю Caddy для $DOMAIN"
  install_caddy

  local main=/etc/caddy/Caddyfile snippet=/etc/caddy/santa.caddy
  local marker='# Managed by santa-install'
  local tmpf; tmpf="$(mktemp)"
  { printf '%s\n' "$marker"; caddy_config; } > "$tmpf"

  if ! $SUDO caddy validate --config "$tmpf" --adapter caddyfile >/dev/null 2>&1; then
    rm -f "$tmpf"
    die "Конфиг Caddy не прошёл проверку"
  fi

  run_sudo mkdir -p /etc/caddy

  local action backup=""
  if [ ! -f "$main" ]; then
    action=create
  elif [ "$(head -n 1 "$main")" = "$marker" ]; then
    # файл полностью наш — можно перезаписать
    action=update
    backup="${main}.bak.$(date +%Y%m%d%H%M%S).$$"
    run_sudo cp -a "$main" "$backup"
  elif grep -q 'root \* /usr/share/caddy' "$main"; then
    # стандартная заглушка Debian — заменяем своим конфигом
    action=replace
    backup="${main}.bak.$(date +%Y%m%d%H%M%S).$$"
    run_sudo cp -a "$main" "$backup"
  elif grep -qF "$marker" "$main"; then
    # чужой конфиг уже дополнен нашим import — не трогаем его
    action=already
  else
    # чужой конфиг: сохраняем и добавляем только import своего файла
    action=append
    backup="${main}.bak.$(date +%Y%m%d%H%M%S).$$"
    run_sudo cp -a "$main" "$backup"
  fi

  $SUDO install -m 644 "$tmpf" "$snippet"
  rm -f "$tmpf"

  case "$action" in
    append)
      { printf '\n%s\n' "$marker"; printf 'import %s\n' "$snippet"; } \
        | $SUDO tee -a "$main" >/dev/null
      ;;
    create|replace|update)
      { printf '%s\n' "$marker"; printf 'import %s\n' "$snippet"; } \
        | $SUDO tee "$main" >/dev/null
      ;;
    already)
      : ;;
  esac

  if ! $SUDO caddy validate --config "$main" --adapter caddyfile >/dev/null 2>&1; then
    if [ "$action" = create ]; then
      run_sudo rm -f "$main" "$snippet"
    else
      run_sudo cp -a "$backup" "$main"
    fi
    die "Не удалось применить конфиг Caddy (конфликт с существующим Caddyfile). Старый конфиг восстановлен."
  fi
  if [ -n "$backup" ]; then info "Резервная копия Caddyfile: $backup"; fi

  reload_caddy
  ok "Caddy настроен"
}

setup_reverse_proxy() {
  case "$WEB_SERVER" in
    caddy) setup_caddy ;;
    nginx) setup_nginx ;;
    *)
      info "Веб-сервер не настраиваю: сайт будет доступен на порту $HOST_PORT"
      ;;
  esac
}

# ---------- итог ----------
print_summary() {
  local url ip
  if [ "$WEB_SERVER" != none ] && [ -n "$DOMAIN" ]; then
    if [ "$WANT_TLS" = 1 ]; then url="https://$DOMAIN"; else url="http://$DOMAIN"; fi
  else
    ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
    [ -n "$ip" ] || ip="<IP-сервера>"
    url="http://$ip:$HOST_PORT"
  fi

  if [ "$DRY_RUN" = 1 ]; then
    printf '\n%s[dry-run] Проверка завершена, изменения не вносились.%s\n\n' "$C_YELLOW" "$C_RESET"
    return 0
  fi

  printf '\n%s%s Установка завершена!%s\n\n' "$C_GREEN" "$C_BOLD" "$C_RESET"
  printf '  Сайт:     %s%s%s\n' "$C_BOLD" "$url" "$C_RESET"
  printf '  Каталог:  %s\n' "$INSTALL_DIR"
  printf '  Админ:    %s\n' "$ADMIN_LOGIN"
  printf '\n  Пароль (если база создана впервые):\n'
  printf '    docker compose --project-directory %s exec santa cat /data/admin-credentials.txt\n' "$INSTALL_DIR"
  printf '\n  Логи:\n'
  printf '    docker compose --project-directory %s logs -f\n' "$INSTALL_DIR"
  if [ "$WEB_SERVER" != none ]; then
    printf '\n  Откройте в фаерволе порты 80 и 443.\n\n'
  else
    printf '\n  Откройте в фаерволе порт %s.\n\n' "$HOST_PORT"
  fi
}

# ---------- запуск ----------
main() {
  info "Тайный Санта — установка"
  detect_pm
  [ -n "$PM" ] || warn "Пакетный менеджер не найден — зависимости придётся ставить вручную"

  ensure_base_deps
  ensure_docker
  resolve_config
  fetch_source
  write_config
  build_image
  migrate_legacy
  start_container
  setup_reverse_proxy
  wait_ready || true
  print_summary
}

main "$@"
