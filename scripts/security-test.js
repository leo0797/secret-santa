'use strict';

/*
 * Тесты безопасности и «проникновения» для Тайного Санты.
 * Запуск:  .runtime\node-v26.13.1-win-x64\node.exe scripts\security-test.js
 *
 * Поднимает отдельный сервер на отдельном порту и отдельной базе, пытается
 * сломать приложение (SQL-инъекции, IDOR, CSRF, обход каталога, подделка сессий,
 * перебор паролей, утечка личных данных) и печатает отчёт.
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.TEST_PORT) || 4199;
const HOSTNAME = '127.0.0.1';
const BASE = `http://${HOSTNAME}:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-sec-'));
const DB_FILE = path.join(DATA_DIR, 'santa.db');
const ADMIN_LOGIN = 'admin';
const ADMIN_PASSWORD = 'admin-secret';

let passed = 0;
let failed = 0;

function check(name, condition, details = '') {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${details ? ` — ${details}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------------ */
/* HTTP clients                                                       */
/* ------------------------------------------------------------------ */

function makeClient() {
  let cookie = null;
  return {
    get cookie() {
      return cookie;
    },
    async request(method, urlPath, body) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cookie) headers['Cookie'] = cookie;

      const response = await fetch(BASE + urlPath, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      const setCookies =
        typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
      if (setCookies.length) {
        cookie = setCookies.map((value) => value.split(';')[0]).join('; ');
      }

      let data = null;
      try {
        data = await response.json();
      } catch {
        /* no body */
      }
      return { status: response.status, data, headers: response.headers, setCookies };
    },
    login(login, password) {
      return this.request('POST', '/api/login', { login, password });
    },
    register(login, name, password) {
      return this.request('POST', '/api/register', { login, name, password });
    },
  };
}

// «Сырой» HTTP-запрос: полный контроль над Host, Origin, путём и телом.
function raw(method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: HOSTNAME, port: PORT, method, path: urlPath, headers },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    if (body !== undefined) request.end(body);
    else request.end();
  });
}

function rawJson(method, urlPath, payload, headers = {}) {
  return raw(method, urlPath, {
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
}

/* ------------------------------------------------------------------ */
/* DB helpers (проверяем данные «на диске», а не только через API)     */
/* ------------------------------------------------------------------ */

function withDb(fn) {
  const conn = new DatabaseSync(DB_FILE);
  try {
    return fn(conn);
  } finally {
    conn.close();
  }
}

function findSensitiveKeys(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) findSensitiveKeys(item, found);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (/^(password|password_hash|salt|token|token_hash)$/i.test(key)) found.push(key);
      findSensitiveKeys(child, found);
    }
  }
  return found;
}

async function waitForServer(timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/api/me`);
      if (response.ok) return true;
    } catch {
      /* not ready yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Сценарий                                                           */
/* ------------------------------------------------------------------ */

async function run() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: HOSTNAME,
      SANTA_DATA_DIR: DATA_DIR,
      SANTA_ADMIN_LOGIN: ADMIN_LOGIN,
      SANTA_ADMIN_PASSWORD: ADMIN_PASSWORD,
      SANTA_ALLOWED_HOSTS: HOSTNAME,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverOutput = '';
  server.stdout.on('data', (chunk) => {
    serverOutput += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    serverOutput += chunk.toString();
  });

  const collectedResponses = [];

  try {
    const ready = await waitForServer();
    if (!ready) throw new Error(`Сервер не запустился.\n${serverOutput}`);

    const admin = makeClient();
    const organizer = makeClient();
    const alice = makeClient();
    const bob = makeClient();
    const carol = makeClient();
    const outsider = makeClient();

    /* ---------------- подготовка: рабочая коробка ---------------- */
    section('Подготовка данных');
    await admin.login(ADMIN_LOGIN, ADMIN_PASSWORD);
    await organizer.register('org', 'Ольга', 'secret123');
    await alice.register('alice', 'Алиса', 'secret123');
    await bob.register('bob', 'Борис', 'secret123');
    await carol.register('carol', 'Карина', 'secret123');
    await outsider.register('mallory', 'Мэллори', 'secret123');

    let result = await organizer.request('POST', '/api/boxes', {
      name: 'Праздник',
      autoDraw: true,
    });
    const boxId = result.data.box.id;
    const code = result.data.box.code;
    await alice.request('POST', '/api/boxes/join', { code });
    await bob.request('POST', '/api/boxes/join', { code });
    await carol.request('POST', '/api/boxes/join', { code });

    for (const [client, wish] of [
      [organizer, 'Плед'],
      [alice, 'Книга'],
      [bob, 'Термос'],
      [carol, 'Свеча'],
    ]) {
      await client.request('POST', `/api/boxes/${boxId}/confirm`, { wish });
    }

    // Вторая коробка остаётся в сборе — для проверок «до жеребьёвки».
    result = await organizer.request('POST', '/api/boxes', { name: 'Черновик', autoDraw: false });
    const collectingBoxId = result.data.box.id;
    await alice.request('POST', '/api/boxes/join', { code: result.data.box.code });
    await bob.request('POST', '/api/boxes/join', { code: result.data.box.code });

    result = await alice.request('GET', `/api/boxes/${boxId}`);
    check('жеребьёвка прошла', result.data.box.state === 'drawn');
    const aliceId = (await alice.request('GET', '/api/me')).data.user.id;
    const aliceWardId = result.data.me.assigned ? result.data.me.assigned.id : null;
    const bobId = (await bob.request('GET', '/api/me')).data.user.id;
    const carolId = (await carol.request('GET', '/api/me')).data.user.id;

    // Кто Тайный Санта Алисы (для проверки анонимности).
    const santaRowRaw = withDb((conn) =>
      conn.prepare('SELECT user_id FROM memberships WHERE box_id = ? AND assigned_to = ?').get(boxId, aliceId),
    );
    const aliceSantaId = santaRowRaw ? santaRowRaw.user_id : null;
    check('у Алисы есть Тайный Санта', typeof aliceSantaId === 'number');

    /* ---------------- SQL-инъекции ---------------- */
    section('SQL-инъекции');

    result = await outsider.login("admin' OR '1'='1", 'x');
    check('инъекция в логине не пускает без пароля', result.status === 401);

    result = await outsider.login("admin'--", 'x');
    check('комментарий в логине не пускает', result.status === 401);

    result = await outsider.login('admin', "x' OR '1'='1");
    check('инъекция в пароле отклонена', result.status === 401);

    result = await outsider.register("evil'; DROP TABLE users;--", 'Злой', 'secret123');
    check('инъекция в регистрации отклонена валидацией', result.status === 400);

    result = await outsider.request('POST', '/api/boxes/join', { code: "'; DROP TABLE boxes;--" });
    check('инъекция в коде приглашения не срабатывает', result.status === 404);

    const wishPayload = "'; DROP TABLE users; --<script>alert(1)</script>";
    result = await alice.request('POST', `/api/boxes/${collectingBoxId}/wish`, { wish: wishPayload });
    check('инъекция в желании сохраняется как текст', result.status === 200 && result.data.me.wish === wishPayload);

    const chatPayload = "'; UPDATE users SET role='admin'; --<b>жирный</b>";
    result = await alice.request('POST', `/api/boxes/${boxId}/chat`, { as: 'santa', body: chatPayload });
    check('инъекция в сообщении чата сохраняется как текст', result.status === 201 && result.data.message.body === chatPayload);

    // Проверяем, что таблицы живы и данные не подменены.
    const userCount = withDb((conn) => conn.prepare('SELECT COUNT(*) AS n FROM users').get().n);
    check('таблица users не пострадала', userCount === 6, `users=${userCount}`);
    result = await admin.login(ADMIN_LOGIN, ADMIN_PASSWORD);
    check('админ по-прежнему может войти', result.status === 200);

    /* ---------------- IDOR и изоляция коробок ---------------- */
    section('Изоляция коробок и доступ (IDOR)');

    result = await outsider.request('GET', `/api/boxes/${boxId}`);
    check('посторонний не видит чужую коробку', result.status === 403);

    result = await outsider.request('GET', `/api/boxes/${boxId}/chat`);
    check('посторонний не читает чужой чат', result.status === 403);

    result = await outsider.request('POST', `/api/boxes/${boxId}/chat`, { as: 'santa', body: 'привет' });
    check('посторонний не пишет в чужой чат', result.status === 403);

    result = await outsider.request('GET', '/api/boxes');
    check('посторонний не видит чужих коробок в списке', result.data.boxes.length === 0);

    result = await admin.request('GET', `/api/boxes/${boxId}/chat`);
    check('администратор не читает чат, где не участвует', result.status === 403);

    result = await alice.request('GET', `/api/boxes/${collectingBoxId}/chat`);
    check('чат недоступен до жеребьёвки', result.status === 409);

    result = await alice.request('GET', `/api/boxes/${boxId}/chat?as=hacker`);
    check('неизвестная роль диалога отклонена', result.status === 400);

    result = await organizer.request('GET', `/api/boxes/${boxId}`);
    check('организатор видит карту назначений', Array.isArray(result.data.assignments));
    result = await alice.request('GET', `/api/boxes/${boxId}`);
    check('обычный участник не видит карту назначений', result.data.assignments === null);

    // Изоляция пар: сообщение одной пары не видно другим парам.
    // Свидетелем берём участника, который не Алиса и не её подопечный
    // (её подопечный получает сообщение по праву).
    const secretText = `секрет-${crypto.randomBytes(6).toString('hex')}`;
    await alice.request('POST', `/api/boxes/${boxId}/chat`, { as: 'santa', body: secretText });

    const witnesses = [];
    if (bobId !== aliceId && bobId !== aliceWardId) witnesses.push(['Борис', bob]);
    if (carolId !== aliceId && carolId !== aliceWardId) witnesses.push(['Карина', carol]);
    check('есть независимый свидетель пары', witnesses.length > 0);

    for (const [label, witness] of witnesses) {
      const asSanta = JSON.stringify((await witness.request('GET', `/api/boxes/${boxId}/chat?as=santa`)).data);
      const asWard = JSON.stringify((await witness.request('GET', `/api/boxes/${boxId}/chat?as=ward`)).data);
      check(`сообщение чужой пары не утекает (${label}, Санта)`, !asSanta.includes(secretText));
      check(`сообщение чужой пары не утекает (${label}, подопечный)`, !asWard.includes(secretText));
    }

    /* ---------------- анонимность Санты ---------------- */
    section('Анонимность Тайного Санты');

    result = await alice.request('GET', `/api/boxes/${boxId}/chat?as=ward`);
    check('подопечный видит диалог как анонимный', result.status === 200 && result.data.counterpart.anonymous === true);
    check('имя Санты не раскрывается в counterpart', result.data.counterpart.name === null);

    const santaRow = withDb((conn) =>
      conn.prepare('SELECT login, name FROM users WHERE id = ?').get(aliceSantaId),
    );
    const wardSerialized = JSON.stringify({
      counterpart: result.data.counterpart,
      messages: result.data.messages,
    });
    check('логин Санты не встречается в анонимной части ответа', !wardSerialized.includes(santaRow.login));
    check('имя Санты не встречается в анонимной части ответа', !wardSerialized.includes(santaRow.name));

    // А вот Санта должен знать, кому пишет.
    result = await alice.request('GET', `/api/boxes/${boxId}/chat?as=santa`);
    check('Санта видит имя своего подопечного', result.data.counterpart.anonymous === false && typeof result.data.counterpart.name === 'string');

    /* ---------------- CSRF и Origin ---------------- */
    section('CSRF, Origin и Host');

    const orgCookie = organizer.cookie;
    result = await rawJson('POST', `/api/boxes/${collectingBoxId}/wish`, { wish: 'плед' }, {
      Cookie: orgCookie,
      Origin: 'http://evil.example',
    });
    check('POST с чужим Origin отклонён', result.status === 403);

    result = await rawJson('POST', `/api/boxes/${collectingBoxId}/wish`, { wish: 'плед' }, {
      Cookie: orgCookie,
      'Sec-Fetch-Site': 'cross-site',
    });
    check('POST с sec-fetch-site: cross-site отклонён', result.status === 403);

    result = await rawJson('POST', `/api/boxes/${collectingBoxId}/wish`, { wish: 'плед' }, {
      Cookie: orgCookie,
      Origin: `http://${HOSTNAME}:9999`,
    });
    check('POST с Origin другого порта отклонён', result.status === 403);

    result = await rawJson('POST', `/api/boxes/${collectingBoxId}/wish`, { wish: 'плед' }, {
      Cookie: orgCookie,
      Origin: BASE,
      'Sec-Fetch-Site': 'same-origin',
    });
    check('POST с корректным Origin разрешён', result.status === 200);

    result = await raw('GET', '/api/me', { headers: { Origin: 'http://evil.example' } });
    check('GET не отдаёт Access-Control-Allow-Origin посторонним', !result.headers['access-control-allow-origin']);

    result = await raw('GET', '/api/me', { headers: { Host: 'evil.example' } });
    check('запрос с запрещённым Host отклонён (DNS-rebinding)', result.status === 403);

    /* ---------------- обход каталога ---------------- */
    section('Обход каталога (path traversal)');

    const traversalTargets = [
      '/../server.js',
      '/..%2fserver.js',
      '/%2e%2e%2fserver.js',
      '/..%5cserver.js',
      '/%2e%2e%5cserver.js',
      '/../../data/santa.db',
      '/..%2f..%2fdata%2fsanta.db',
    ];

    let traversalLeak = false;
    for (const target of traversalTargets) {
      const response = await raw('GET', target);
      const leaked =
        response.status === 200 &&
        (response.body.includes('DatabaseSync') ||
          response.body.includes("require('node:http')") ||
          response.body.includes('password_hash') ||
          response.body.includes('SQLite format'));
      if (leaked) {
        traversalLeak = true;
        console.log(`       утечка по ${target} (${response.status})`);
      }
    }
    check('обход каталога не отдаёт исходники и базу', !traversalLeak);

    result = await raw('GET', '/server.js');
    check('прямой запрос к server.js даёт 404', result.status === 404);
    result = await raw('GET', '/index.html');
    check('обычная статика по-прежнему отдаётся', result.status === 200 && result.body.includes('<html'));

    /* ---------------- сессии и cookie ---------------- */
    section('Сессии и cookie');

    result = await alice.login('alice', 'secret123');
    check('повторный вход работает', result.status === 200);
    const setCookie = (result.setCookies || []).join('; ');
    check('cookie помечен HttpOnly', /HttpOnly/i.test(setCookie));
    check('cookie помечен SameSite', /SameSite=Lax/i.test(setCookie));
    check('cookie ограничен Path=/', /Path=\//i.test(setCookie));

    const fake = await raw('GET', '/api/boxes', { headers: { Cookie: 'santa_session=deadbeef' } });
    check('поддельная cookie не даёт доступ', fake.status === 401);

    const aliceSessionToken = decodeURIComponent(
      alice.cookie.split('santa_session=')[1].split(';')[0],
    );
    const storedHashes = withDb((conn) => conn.prepare('SELECT token_hash FROM sessions').all());
    check(
      'сырой токен сессии не хранится в базе',
      storedHashes.every((row) => row.token_hash !== aliceSessionToken),
    );
    check(
      'токены сессий хранятся как sha256-хеш',
      storedHashes.some((row) => /^[0-9a-f]{64}$/.test(row.token_hash)),
    );

    let tokenInFiles = false;
    for (const suffix of ['', '-wal', '-shm']) {
      const file = DB_FILE + suffix;
      if (fs.existsSync(file) && fs.readFileSync(file).includes(Buffer.from(aliceSessionToken))) {
        tokenInFiles = true;
      }
    }
    check('сырой токен не встречается в файлах базы', !tokenInFiles);

    // Просроченная сессия отклоняется.
    const expiredToken = `expired-${crypto.randomBytes(8).toString('hex')}`;
    const expiredHash = crypto.createHash('sha256').update(expiredToken).digest('hex');
    withDb((conn) =>
      conn
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
        .run(expiredHash, aliceId, new Date(Date.now() - 60000).toISOString(), new Date().toISOString()),
    );
    const expired = await raw('GET', '/api/boxes', {
      headers: { Cookie: `santa_session=${expiredToken}` },
    });
    check('просроченная сессия отклонена', expired.status === 401);

    result = await alice.request('POST', '/api/logout', {});
    check('выход выполнен', result.status === 200);
    result = await alice.request('GET', '/api/boxes');
    check('после выхода токен больше не действует', result.status === 401);

    /* ---------------- утечка личных данных ---------------- */
    section('Утечка личных данных');

    const probeClients = [admin, organizer, bob, carol, outsider];
    const probePaths = ['/api/me', '/api/boxes', '/api/admin/overview'];
    const sensitive = [];
    for (const client of probeClients) {
      for (const probe of probePaths) {
        const response = await client.request('GET', probe);
        collectedResponses.push(response.data);
        if (response.data) sensitive.push(...findSensitiveKeys(response.data));
      }
    }
    result = await organizer.request('GET', `/api/boxes/${boxId}`);
    collectedResponses.push(result.data);
    if (result.data) sensitive.push(...findSensitiveKeys(result.data));
    check('в ответах API нет полей password/salt/token', sensitive.length === 0, sensitive.join(', '));

    const everything = JSON.stringify(collectedResponses);
    check('пароль администратора не встречается в ответах', !everything.includes(ADMIN_PASSWORD));
    check('хеш scrypt не встречается в ответах', !/[0-9a-f]{128}/.test(everything));

    const meKeys = Object.keys((await bob.request('GET', '/api/me')).data.user).sort().join(',');
    check('профиль отдаёт только безопасные поля', meKeys === 'id,login,name,role', meKeys);

    /* ---------------- лимиты и валидация ---------------- */
    section('Лимиты ввода и защита от перебора');

    result = await bob.request('POST', `/api/boxes/${boxId}/chat`, { as: 'santa', body: 'x'.repeat(501) });
    check('слишком длинное сообщение отклонено', result.status === 400);

    result = await bob.request('POST', `/api/boxes/${boxId}/chat`, { as: 'santa', body: '   ' });
    check('пустое сообщение отклонено', result.status === 400);

    result = await bob.request('POST', `/api/boxes/${boxId}/chat`, { as: 'santa', body: 12345 });
    check('нестроковое сообщение отклонено', result.status === 400);

    result = await bob.request('GET', '/api/does-not-exist');
    check('неизвестный маршрут API — 404', result.status === 404);

    result = await raw('POST', '/api/login', {
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ login: 'admin', password: 'x' }),
    });
    check('неверный Content-Type при теле — 415', result.status === 415);

    // Перебор пароля: после 10 неудач включается блокировка.
    let ok401 = 0;
    let got429 = false;
    let lastStatus = 0;
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const guess = await outsider.login('ghost-probe', `wrong-${attempt}`);
      lastStatus = guess.status;
      if (guess.status === 401) ok401 += 1;
      if (guess.status === 429) got429 = true;
    }
    check('перебор пароля ограничивается (429)', got429 && lastStatus === 429, `last=${lastStatus}`);
    check('до блокировки пускается не больше 10 попыток', ok401 <= 10, `401=${ok401}`);

    // Перебор кодов приглашения.
    let join429 = false;
    for (let attempt = 0; attempt < 40 && !join429; attempt += 1) {
      const guess = await outsider.request('POST', '/api/boxes/join', { code: 'NOPE00' });
      if (guess.status === 429) join429 = true;
    }
    check('перебор кодов приглашения ограничивается (429)', join429);

    // Флуд в чате.
    let chat429 = false;
    for (let attempt = 0; attempt < 35 && !chat429; attempt += 1) {
      const flood = await carol.request('POST', `/api/boxes/${boxId}/chat`, {
        as: 'santa',
        body: `флуд ${attempt}`,
      });
      if (flood.status === 429) chat429 = true;
    }
    check('флуд сообщениями ограничивается (429)', chat429);

    // Ограничение регистраций с одного адреса.
    let register429 = false;
    for (let attempt = 0; attempt < 15 && !register429; attempt += 1) {
      const guess = await makeClient().register(`probe${attempt}${Date.now()}`, 'Проба', 'secret123');
      if (guess.status === 429) register429 = true;
    }
    check('массовые регистрации ограничиваются (429)', register429);

    /* ---------------- заголовки безопасности ---------------- */
    section('Заголовки безопасности');

    const home = await raw('GET', '/');
    check('CSP установлен', /default-src 'self'/.test(home.headers['content-security-policy'] || ''));
    check('X-Frame-Options: DENY', home.headers['x-frame-options'] === 'DENY');
    check('X-Content-Type-Options: nosniff', home.headers['x-content-type-options'] === 'nosniff');
    check('Referrer-Policy задан', Boolean(home.headers['referrer-policy']));
  } finally {
    server.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nИтог: ${passed} ok, ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((error) => {
  console.error('\nТест упал с ошибкой:');
  console.error(error);
  process.exitCode = 1;
});
