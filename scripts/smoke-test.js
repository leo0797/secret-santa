'use strict';

/*
 * Сквозной тест API Тайного Санты.
 * Запуск:  .runtime\node-v26.13.1-win-x64\node.exe scripts\smoke-test.js
 * Поднимает сервер на отдельном порту и отдельной базе, прогоняет сценарии
 * и печатает отчёт. Данные после теста удаляются.
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const PORT = Number(process.env.TEST_PORT) || 4188;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-test-'));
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
      return { status: response.status, data };
    },
    login(login, password) {
      return this.request('POST', '/api/login', { login, password });
    },
    register(login, name, password) {
      return this.request('POST', '/api/register', { login, name, password });
    },
  };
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

async function run() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      SANTA_DATA_DIR: DATA_DIR,
      SANTA_ADMIN_LOGIN: ADMIN_LOGIN,
      SANTA_ADMIN_PASSWORD: ADMIN_PASSWORD,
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

  try {
    const ready = await waitForServer();
    if (!ready) {
      throw new Error(`Сервер не запустился.\n${serverOutput}`);
    }

    console.log('\nРегистрация и вход');
    const admin = makeClient();
    const organizer = makeClient();
    const alice = makeClient();
    const bob = makeClient();
    const carol = makeClient();

    let result = await admin.login(ADMIN_LOGIN, ADMIN_PASSWORD);
    check('админ входит по выданным данным', result.status === 200 && result.data.user.role === 'admin');

    result = await admin.login(ADMIN_LOGIN, 'wrong-password');
    check('неверный пароль админа отклонён', result.status === 401);

    result = await organizer.register('org', 'Ольга Организатор', 'secret123');
    check('регистрация организатора', result.status === 201 && result.data.user.name === 'Ольга Организатор');

    result = await organizer.register('org', 'Другой', 'secret123');
    check('повторный логин отклонён', result.status === 409);

    result = await organizer.register('bad login', 'Кто-то', 'secret123');
    check('некорректный логин отклонён', result.status === 400);

    result = await organizer.register('shorty', 'Кто-то', '123');
    check('короткий пароль отклонён', result.status === 400);

    await alice.register('alice', 'Алиса', 'secret123');
    await bob.register('bob', 'Борис', 'secret123');
    await carol.register('carol', 'Карина', 'secret123');

    result = await alice.request('GET', '/api/me');
    check('сессия помнит пользователя', result.status === 200 && result.data.user.login === 'alice');

    console.log('\nКоробка и приглашения');
    result = await organizer.request('POST', '/api/boxes', {
      name: 'Офис на Тверской',
      description: 'Новогодний обмен',
      budget: 'до 1500 ₽',
      autoDraw: true,
    });
    check('коробка создана', result.status === 201 && result.data.box.code.length === 6);
    const boxId = result.data.box.id;
    const code = result.data.box.code;
    check('организатор сразу в коробке', result.data.me.joined === true && result.data.box.isOrganizer === true);

    result = await alice.request('POST', '/api/boxes/join', { code: 'ZZZZZZ' });
    check('неверный код не срабатывает', result.status === 404);

    result = await alice.request('POST', '/api/boxes/join', { code: code.toLowerCase() });
    check('вход по коду без учёта регистра', result.status === 200 && result.data.box.id === boxId);

    await bob.request('POST', '/api/boxes/join', { code });
    await carol.request('POST', '/api/boxes/join', { code });

    result = await bob.request('GET', `/api/boxes/${boxId}`);
    check('в коробке 4 участника', result.data.box.memberCount === 4);

    console.log('\nЖелания и подтверждение');
    const wishes = {
      organizer: 'Настольная лампа и хороший чай',
      alice: 'Книга про космос',
      bob: 'Тёплые перчатки',
      carol: 'Сертификат в кофейню',
    };

    await organizer.request('POST', `/api/boxes/${boxId}/wish`, { wish: wishes.organizer });
    await alice.request('POST', `/api/boxes/${boxId}/wish`, {
      wish: wishes.alice,
      wishlist: ['Книга про космос', 'https://example.com/space'],
    });
    await bob.request('POST', `/api/boxes/${boxId}/wish`, { wish: wishes.bob });

    result = await bob.request('GET', `/api/boxes/${boxId}`);
    const serialized = JSON.stringify(result.data);
    check('чужое желание не утекает участнику', !serialized.includes(wishes.alice) && !serialized.includes(wishes.carol));
    check('после сохранения черновика подтверждение сброшено', result.data.me.confirmed === false);

    result = await carol.request('POST', `/api/boxes/${boxId}/confirm`, { wish: wishes.carol });
    check('подтверждение с желанием работает', result.status === 200 && result.data.me.confirmed === true);
    check('автожеребьёвка не сработала раньше времени', result.data.autoDrawn === false);

    result = await carol.request('POST', `/api/boxes/${boxId}/confirm`, { wish: '' });
    check('пустое желание не подтверждается', result.status === 400);

    await organizer.request('POST', `/api/boxes/${boxId}/confirm`, { wish: wishes.organizer });
    await alice.request('POST', `/api/boxes/${boxId}/confirm`, { wish: wishes.alice });
    result = await bob.request('POST', `/api/boxes/${boxId}/confirm`, { wish: wishes.bob });
    check('последнее подтверждение запускает автожеребьёвку', result.status === 200 && result.data.autoDrawn === true);
    check('состояние коробки — drawn', result.data.box.state === 'drawn');

    console.log('\nРезультаты жеребьёвки');
    const clients = { organizer, alice, bob, carol };
    const logins = { organizer: 'org', alice: 'alice', bob: 'bob', carol: 'carol' };
    const names = { org: 'Ольга Организатор', alice: 'Алиса', bob: 'Борис', carol: 'Карина' };
    const wishByName = {
      'Ольга Организатор': wishes.organizer,
      Алиса: wishes.alice,
      Борис: wishes.bob,
      Карина: wishes.carol,
    };
    const assignments = new Map();
    let allAssigned = true;
    let noSelf = true;
    let wishesMatch = true;
    let wishlistMatch = true;

    for (const [key, client] of Object.entries(clients)) {
      const view = await client.request('GET', `/api/boxes/${boxId}`);
      const assigned = view.data.me.assigned;
      if (!assigned) {
        allAssigned = false;
        continue;
      }
      assignments.set(logins[key], assigned.name);
      if (assigned.name === names[logins[key]]) noSelf = false;
      if (assigned.wish !== wishByName[assigned.name]) wishesMatch = false;
      if (
        assigned.name === 'Алиса' &&
        (!Array.isArray(assigned.wishlist) || assigned.wishlist.length !== 2)
      ) {
        wishlistMatch = false;
      }
    }

    check('подопечный назначен каждому', allAssigned);
    check('никто не дарит сам себе', noSelf);
    check('желание подопечного показывается верно', wishesMatch);
    check('вишлист подопечного показывается Санте', wishlistMatch);
    check('все четыре участника назначены ровно один раз', new Set(assignments.values()).size === 4);

    result = await alice.request('GET', `/api/boxes/${boxId}`);
    check('обычный участник не видит карту назначений', result.data.assignments === null);

    result = await organizer.request('GET', `/api/boxes/${boxId}`);
    check('организатор видит карту назначений', Array.isArray(result.data.assignments) && result.data.assignments.length === 4);

    console.log('\nБлокировки после жеребьёвки');
    result = await alice.request('POST', `/api/boxes/${boxId}/wish`, {
      wish: 'Книга про космос и телескоп',
      wishlist: ['Телескоп', 'https://example.com/telescope'],
    });
    check(
      'желание можно дополнить после жеребьёвки',
      result.status === 200 && result.data.me.wish.includes('телескоп'),
    );

    const aliceId = (await alice.request('GET', '/api/me')).data.user.id;
    let santaView = null;
    for (const client of Object.values(clients)) {
      const view = await client.request('GET', `/api/boxes/${boxId}`);
      if (view.data.me.assigned && view.data.me.assigned.id === aliceId) {
        santaView = view.data;
        break;
      }
    }
    check(
      'Санта видит обновлённое желание и вишлист',
      Boolean(santaView) &&
        santaView.me.assigned.wish.includes('телескоп') &&
        santaView.me.assigned.wishlist.length === 2,
    );

    result = await alice.request('POST', `/api/boxes/${boxId}/draw`, {});
    check('участник не может провести жеребьёвку', result.status === 403);

    result = await organizer.request('POST', `/api/boxes/${boxId}/draw`, {});
    check('повторная жеребьёвка запрещена', result.status === 409);

    const latecomer = makeClient();
    await latecomer.register('dave', 'Дмитрий', 'secret123');
    result = await latecomer.request('POST', '/api/boxes/join', { code });
    check('после жеребьёвки присоединиться нельзя', result.status === 409);

    console.log('\nВторая коробка: ручная жеребьёвка и состав');
    result = await organizer.request('POST', '/api/boxes', {
      name: 'Склад',
      autoDraw: false,
    });
    const box2 = result.data.box.id;
    const code2 = result.data.box.code;
    await alice.request('POST', '/api/boxes/join', { code: code2 });
    await bob.request('POST', '/api/boxes/join', { code: code2 });
    await carol.request('POST', '/api/boxes/join', { code: code2 });

    const organizerId = (await organizer.request('GET', '/api/me')).data.user.id;
    const aliceId2 = (await alice.request('GET', '/api/me')).data.user.id;
    const bobId2 = (await bob.request('GET', '/api/me')).data.user.id;

    result = await organizer.request('POST', `/api/boxes/${box2}/organizers`, {
      userId: aliceId2,
    });
    check(
      'назначен соорганизатор',
      result.status === 200 && result.data.box.organizers.length === 2,
    );

    result = await alice.request('GET', `/api/boxes/${box2}`);
    check('соорганизатор видит управление коробкой', result.data.box.canManage === true);

    result = await organizer.request('POST', `/api/boxes/${box2}/exclusions`, {
      aId: organizerId,
      bId: bobId2,
    });
    check(
      'исключение в жеребьёвке добавлено',
      result.status === 200 && result.data.exclusions.length === 1,
    );

    const lowPair = Math.min(organizerId, bobId2);
    const highPair = Math.max(organizerId, bobId2);
    result = await alice.request(
      'DELETE',
      `/api/boxes/${box2}/exclusions/${lowPair}/${highPair}`,
    );
    check(
      'соорганизатор может убрать исключение',
      result.status === 200 && result.data.exclusions.length === 0,
    );

    result = await organizer.request('POST', `/api/boxes/${box2}/draw`, {});
    check('жеребьёвка без желаний не проходит', result.status === 409);

    result = await organizer.request('DELETE', `/api/boxes/${box2}/members/${(await carol.request('GET', '/api/me')).data.user.id}`);
    check('организатор исключает участника', result.status === 200 && result.data.box.memberCount === 3);

    result = await carol.request('GET', `/api/boxes/${box2}`);
    check('исключённый участник теряет доступ', result.status === 403);

    await organizer.request('POST', `/api/boxes/${box2}/wish`, { wish: 'Термокружка' });
    await alice.request('POST', `/api/boxes/${box2}/wish`, { wish: 'Блокнот' });
    await bob.request('POST', `/api/boxes/${box2}/wish`, { wish: 'Шарф' });

    result = await admin.request('POST', `/api/boxes/${box2}/draw`, {});
    check('администратор проводит жеребьёвку в чужой коробке', result.status === 200 && result.data.box.state === 'drawn');

    console.log('\nДедлайн регистрации');
    result = await organizer.request('POST', '/api/boxes', {
      name: 'Просроченная',
      autoDraw: false,
      registrationDeadline: new Date(Date.now() - 86400000).toISOString(),
    });
    const lateBox = result.data.box.id;
    const lateCode = result.data.box.code;
    check('дедлайн сохраняется в коробке', Boolean(result.data.box.registrationDeadline));
    result = await bob.request('POST', '/api/boxes/join', { code: lateCode });
    check('после дедлайна присоединиться нельзя', result.status === 409);
    await organizer.request('DELETE', `/api/boxes/${lateBox}`);

    console.log('\nАдмин-панель');
    result = await admin.request('GET', '/api/admin/overview');
    check('админ видит все коробки', result.status === 200 && result.data.boxes.length === 2);
    check('статистика содержит жеребьёвки', result.data.stats.drawn === 2 && result.data.stats.participants === 7);

    result = await alice.request('GET', '/api/admin/overview');
    check('обычный пользователь не видит админку', result.status === 403);

    console.log('\nОдин участник — жеребьёвка невозможна');
    result = await organizer.request('POST', '/api/boxes', { name: 'Соло' });
    const solo = result.data.box.id;
    result = await organizer.request('POST', `/api/boxes/${solo}/draw`, {});
    check('для жеребьёвки нужно минимум два участника', result.status === 409);

    console.log('\nУдаление');
    result = await admin.request('DELETE', `/api/boxes/${box2}`);
    check('админ удаляет коробку', result.status === 200);
    result = await admin.request('GET', '/api/admin/overview');
    check('коробка исчезла из списка', result.data.boxes.length === 2);

    result = await organizer.request('DELETE', `/api/boxes/${boxId}`);
    check('организатор удаляет свою коробку', result.status === 200);

    console.log('\nЗапрет взаимных пар и отметки о подарке');
    result = await organizer.request('POST', '/api/boxes', {
      name: 'Без взаимных пар',
      autoDraw: false,
    });
    const box3 = result.data.box.id;
    const code3 = result.data.box.code;
    await alice.request('POST', '/api/boxes/join', { code: code3 });
    await bob.request('POST', '/api/boxes/join', { code: code3 });
    await carol.request('POST', '/api/boxes/join', { code: code3 });

    result = await organizer.request('PATCH', `/api/boxes/${box3}`, { noMutualPairs: true });
    check(
      'запрет взаимных пар сохраняется',
      result.status === 200 && result.data.box.noMutualPairs === true,
    );

    await organizer.request('POST', `/api/boxes/${box3}/wish`, { wish: 'Плед' });
    await alice.request('POST', `/api/boxes/${box3}/wish`, { wish: 'Книга' });
    await bob.request('POST', `/api/boxes/${box3}/wish`, { wish: 'Кружка' });
    await carol.request('POST', `/api/boxes/${box3}/wish`, { wish: 'Свеча' });

    result = await organizer.request('POST', `/api/boxes/${box3}/draw`, {});
    const pairs = (result.data.assignments || []).map((pair) => `${pair.santaId}>${pair.wardId}`);
    const reversed = (result.data.assignments || []).some((pair) =>
      (result.data.assignments || []).some(
        (other) => other.santaId === pair.wardId && other.wardId === pair.santaId,
      ),
    );
    check(
      'жеребьёвка без взаимных пар проходит',
      result.status === 200 && pairs.length === 4 && !reversed,
    );

    result = await alice.request('POST', `/api/boxes/${box3}/gift`, { bought: true });
    check('участник отмечает подарок купленным', result.status === 200 && result.data.me.giftBought);

    result = await organizer.request('GET', `/api/boxes/${box3}`);
    check(
      'организатор видит только обезличенный счётчик',
      result.data.giftStats.bought === 1 && result.data.giftStats.delivered === 0,
    );

    result = await alice.request('POST', `/api/boxes/${box3}/gift`, {
      bought: true,
      delivered: true,
    });
    check('отметка «вручил» сохраняется', result.data.me.giftDelivered === true);

    console.log('\nСмена пароля');
    result = await alice.request('POST', '/api/me/password', {
      currentPassword: 'wrong-password',
      newPassword: 'new-secret-1',
    });
    check('неверный текущий пароль не принимается', result.status === 400);

    result = await alice.request('POST', '/api/me/password', {
      currentPassword: 'secret123',
      newPassword: 'new-secret-1',
    });
    check('пароль меняется из профиля', result.status === 200);

    result = await makeClient().login('alice', 'secret123');
    check('старый пароль больше не работает', result.status === 401);
    result = await makeClient().login('alice', 'new-secret-1');
    check('вход с новым паролем работает', result.status === 200);

    console.log('\nАдмин: пользователи');
    result = await admin.request('GET', '/api/admin/overview');
    const aliceUser = (result.data.users || []).find((user) => user.login === 'alice');
    check(
      'админ видит список пользователей',
      result.status === 200 && Boolean(aliceUser) && result.data.stats.users >= 5,
    );

    result = await admin.request('POST', `/api/admin/users/${bobId2}/block`, { blocked: true });
    check('админ блокирует пользователя', result.status === 200 && result.data.blocked === true);
    result = await bob.request('GET', '/api/boxes');
    check('заблокированный пользователь разлогинен', result.status === 401);
    result = await makeClient().login('bob', 'secret123');
    check('заблокированный не может войти', result.status === 403);

    await admin.request('POST', `/api/admin/users/${bobId2}/block`, { blocked: false });
    result = await makeClient().login('bob', 'secret123');
    check('разблокированный снова входит', result.status === 200);

    const carolId = (await admin.request('GET', '/api/admin/overview')).data.users.find(
      (user) => user.login === 'carol',
    ).id;
    result = await admin.request('POST', `/api/admin/users/${carolId}/reset-password`, {});
    check(
      'админ выдаёт временный пароль',
      result.status === 200 && typeof result.data.tempPassword === 'string',
    );
    result = await makeClient().login('carol', result.data.tempPassword);
    check('временный пароль работает', result.status === 200);

    const daveId = (await admin.request('GET', '/api/admin/overview')).data.users.find(
      (user) => user.login === 'dave',
    ).id;
    result = await admin.request('DELETE', `/api/admin/users/${daveId}`);
    check('админ удаляет аккаунт', result.status === 200);
    result = await latecomer.request('GET', '/api/boxes');
    check('удалённый пользователь теряет сессию', result.status === 401);

    result = await alice.request('POST', '/api/logout', {});
    check('выход из аккаунта', result.status === 200);
    result = await alice.request('GET', '/api/boxes');
    check('после выхода API требует вход', result.status === 401);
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
