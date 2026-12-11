# syntax=docker/dockerfile:1

# Нужен Node.js 24+: приложение использует встроенный модуль node:sqlite.
# Тег закреплён, чтобы обновление базового образа не ломало сборку неожиданно.
FROM node:24.22.3-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SANTA_DATA_DIR=/data

WORKDIR /app

# У приложения нет npm-зависимостей — достаточно скопировать исходники.
# Владелец — штатный пользователь `node`, поэтому не нужен chown -R.
COPY --chown=node:node . .

# rsync/ssh нужны сервису бэкапов для копирования снимка на другой хост.
RUN apt-get update \
    && apt-get install -y --no-install-recommends rsync openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /home/node/.ssh \
    && chown node:node /home/node/.ssh \
    && chmod 700 /home/node/.ssh

# Каталог для базы и admin-credentials.txt.
RUN mkdir -p /data && chown node:node /data

USER node

EXPOSE 3000
VOLUME ["/data"]

# Проверяем, что процесс слушает порт (не зависит от SANTA_ALLOWED_HOSTS).
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "const s=require('net').connect(Number(process.env.PORT)||3000,'127.0.0.1',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
