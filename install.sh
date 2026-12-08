#!/usr/bin/env bash
#
# Тайный Санта — установка одной командой.
#
#   bash <(curl -Ls https://raw.githubusercontent.com/leo0797/secret-santa/master/install.sh)
#
# Что делает:
#   1. ставит базовые пакеты и Docker Engine + compose (если их нет);
#   2. спрашивает домен, порт и данные администратора;
#   3. скачивает исходники и собирает контейнер;
#   4. при наличии домена настраивает nginx и HTTPS (Let's Encrypt);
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

# ---------- аргументы ----------
ARG_DIR=""; ARG_SOURCE=""; ARG_PORT=""; ARG_DOMAIN=""; ARG_EMAIL=""
ARG_LOGIN=""; ARG_PASS=""
ARG_NO_NGINX=0; ARG_NO_TLS=0
ASSUME_YES="${SANTA_YES:-0}"
DRY_RUN=0
RECONFIGURE=0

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
      --email EMAIL        e-mail для Let's Encrypt.
  -p, --port ПОРТ          порт на хосте (по умолчанию 3000).
      --admin-login ЛОГИН  логин администратора (по умолчанию admin).
      --admin-password ПАР  пароль администратора (иначе спросим/сгенерируем).
      --dir КАТАЛОГ        каталог установки (по умолчанию /opt/santa).
      --source КАТАЛОГ     взять исходники из локального каталога (для разработки).
      --no-nginx           не настраивать nginx, публиковать порт напрямую.
      --no-tls             настроить nginx, но без HTTPS.
      --reconfigure        переспросить настройки, даже если уже установлено.
  -y, --yes                не задавать вопросов, использовать значения по умолчанию.
      --dry-run            показать, что будет сделано, ничего не меняя.
  -h, --help               эта справка.

Переменные окружения (альтернатива флагам):
  SANTA_DIR, SANTA_PORT, SANTA_DOMAIN, SANTA_EMAIL,
  SANTA_ADMIN_LOGIN, SANTA_ADMIN_PASSWORD, SANTA_NO_NGINX,
  SANTA_NO_TLS, SANTA_YES, SANTA_SOURCE_DIR
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -d|--domain)        ARG_DOMAIN="${2:?--domain требует значение}"; shift 2 ;;
    --email)            ARG_EMAIL="${2:?--email требует значение}"; shift 2 ;;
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
  if [ "$PM" = apt ]; then
    run_sudo apt-get update -qq || warn "apt-get update завершился с ошибкой"
  fi
  pkg_install ca-certificates curl tar || true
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
resolve_config() {
  STATE_FILE="$INSTALL_DIR/.santa-install"

  if [ -f "$STATE_FILE" ]; then
    DOMAIN="$(sed -n 's/^DOMAIN=//p' "$STATE_FILE" | tail -n 1)"
    HOST_PORT="$(sed -n 's/^PORT=//p' "$STATE_FILE" | tail -n 1)"
    EMAIL="$(sed -n 's/^EMAIL=//p' "$STATE_FILE" | tail -n 1)"
    WANT_NGINX="$(sed -n 's/^NGINX=//p' "$STATE_FILE" | tail -n 1)"
    WANT_TLS="$(sed -n 's/^TLS=//p' "$STATE_FILE" | tail -n 1)"
    : "${WANT_NGINX:=1}" "${WANT_TLS:=1}"
    if [ -f "$INSTALL_DIR/.env" ]; then
      ADMIN_PASSWORD="$(sed -n 's/^SANTA_ADMIN_PASSWORD="\(.*\)"$/\1/p' "$INSTALL_DIR/.env" | tail -n 1)"
    fi
    if [ "$RECONFIGURE" != 1 ]; then
      info "Найден существующий конфиг — обновляю установку (--reconfigure чтобы изменить настройки)"
    fi
  else
    WANT_NGINX=1
    WANT_TLS=1
  fi

  # явные флаги/переменные окружения важнее сохранённого состояния
  DOMAIN="${ARG_DOMAIN:-${ENV_DOMAIN:-${DOMAIN:-}}}"
  HOST_PORT="${ARG_PORT:-${ENV_PORT:-${HOST_PORT:-}}}"
  EMAIL="${ARG_EMAIL:-${ENV_EMAIL:-${EMAIL:-}}}"
  ADMIN_LOGIN="${ARG_LOGIN:-${ENV_LOGIN:-admin}}"
  ADMIN_PASSWORD="${ARG_PASS:-${ENV_PASS:-${ADMIN_PASSWORD:-}}}"
  if [ "$ARG_NO_NGINX" = 1 ]; then WANT_NGINX=0; fi
  if [ "$ARG_NO_TLS" = 1 ]; then WANT_TLS=0; fi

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

    ask HOST_PORT "Порт на хосте" "${HOST_PORT:-3000}"
    ask ADMIN_LOGIN "Логин администратора" "${ADMIN_LOGIN:-admin}"

    if [ -z "$ADMIN_PASSWORD" ]; then
      ask_secret ADMIN_PASSWORD "Пароль администратора (Enter — сгенерировать)"
      if [ -z "$ADMIN_PASSWORD" ]; then
        ADMIN_PASSWORD="$(gen_password)"
        info "Сгенерирован пароль администратора (покажу в конце)"
      fi
    fi

    if [ "$WANT_NGINX" = 1 ] && [ "$WANT_TLS" = 1 ] && [ -n "$DOMAIN" ] && ! is_ip "$DOMAIN"; then
      ask EMAIL "E-mail для Let's Encrypt (Enter — без HTTPS)" "${EMAIL:-}"
    fi
  fi

  HOST_PORT="${HOST_PORT:-3000}"
  ADMIN_LOGIN="${ADMIN_LOGIN:-admin}"
  ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(gen_password)}"
  [ -n "$DOMAIN" ] || WANT_NGINX=0
  if is_ip "$DOMAIN"; then WANT_NGINX=0; fi

  [[ "$HOST_PORT" =~ ^[0-9]+$ ]] && [ "$HOST_PORT" -ge 1 ] && [ "$HOST_PORT" -le 65535 ] \
    || die "Некорректный порт: $HOST_PORT"

  if [ "$WANT_NGINX" = 0 ]; then WANT_TLS=0; fi
  if [ "$WANT_TLS" = 1 ] && [ -z "$DOMAIN" ]; then WANT_TLS=0; fi
  if [ "$WANT_TLS" = 1 ] && [ -z "$EMAIL" ]; then
    warn "Не указан e-mail — HTTPS настраивать не буду, сайт будет по HTTP."
    WANT_TLS=0
  fi

  local tls_text="нет"
  if [ "$WANT_TLS" = 1 ]; then tls_text="да (Let's Encrypt)"; fi
  info "Каталог:   $INSTALL_DIR"
  info "Домен:     ${DOMAIN:-<нет, доступ по IP:порт>}"
  info "Порт:      $HOST_PORT"
  info "Nginx:     $([ "$WANT_NGINX" = 1 ] && echo да || echo нет)"
  info "HTTPS:     $tls_text"
  info "Админ:     $ADMIN_LOGIN"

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
  if [ "$WANT_NGINX" = 0 ]; then bind="0.0.0.0"; fi
  if [ "$WANT_TLS" = 1 ]; then secure=1; fi
  if [ "$WANT_NGINX" = 1 ]; then trust=1; fi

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
    } > "$tmpf"
  )
  $SUDO install -m 600 "$tmpf" "$INSTALL_DIR/.env"
  rm -f "$tmpf"

  {
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'PORT=%s\n' "$HOST_PORT"
    printf 'EMAIL=%s\n' "$EMAIL"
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
  for i in $(seq 1 60); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HOST_PORT}/" 2>/dev/null || true)"
    if [ -n "$code" ] && [ "$code" != "000" ] && [ "$code" -lt 500 ] 2>/dev/null; then
      ok "Сайт отвечает (HTTP $code)"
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

setup_reverse_proxy() {
  if [ "$WANT_NGINX" = 0 ]; then
    info "Nginx не настраиваю: сайт будет доступен на порту $HOST_PORT"
    return 0
  fi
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
    reload_nginx
    ok "nginx настроен"
  fi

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

# ---------- итог ----------
print_summary() {
  local url ip
  if [ "$WANT_NGINX" = 1 ] && [ -n "$DOMAIN" ]; then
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
  if [ "$WANT_NGINX" = 1 ]; then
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
