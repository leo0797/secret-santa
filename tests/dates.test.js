import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseDate,
  formatDateTime,
  toIsoOrEmpty,
  toLocalInput,
  countdownParts,
  countdownText,
} from '../public/js/dates.js';

test('parseDate: корректная и некорректная дата', () => {
  assert.equal(parseDate(''), null);
  assert.equal(parseDate(null), null);
  assert.equal(parseDate('не дата'), null);
  assert.equal(parseDate('2026-12-31T18:00:00.000Z').toISOString(), '2026-12-31T18:00:00.000Z');
});

test('toIsoOrEmpty: datetime-local переводится в точный момент времени', () => {
  // Строка из <input type="datetime-local"> трактуется как местное время.
  const local = '2026-12-31T18:30';
  const iso = toIsoOrEmpty(local);
  assert.equal(iso, new Date(local).toISOString());
  assert.match(iso, /Z$/);
  assert.equal(toIsoOrEmpty(''), '');
  assert.equal(toIsoOrEmpty(undefined), '');
  assert.equal(toIsoOrEmpty('мусор'), '');
});

test('toLocalInput: обратное преобразование сохраняет настенное время', () => {
  const local = '2026-12-31T18:30';
  const iso = new Date(local).toISOString();
  assert.equal(toLocalInput(iso), local);
  assert.equal(toLocalInput(''), '');
  assert.equal(toLocalInput('не дата'), '');
});

test('formatDateTime: пустые и битые значения не ломают рендер', () => {
  assert.equal(formatDateTime(''), '');
  assert.equal(formatDateTime(null), '');
  assert.equal(formatDateTime('не дата'), '');
  assert.ok(formatDateTime('2026-12-31T18:00:00.000Z').length > 0);
});

test('countdownParts: раскладывает интервал на дни/часы/минуты/секунды', () => {
  const parts = countdownParts(((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000);
  assert.deepEqual(
    { days: parts.days, hours: parts.hours, minutes: parts.minutes, seconds: parts.seconds },
    { days: 2, hours: 3, minutes: 4, seconds: 5 },
  );
  assert.equal(countdownParts(-5000).total, 0);
});

test('countdownText: понятный текст для трёх диапазонов и «время вышло»', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const at = (milliseconds) => countdownText(new Date(now + milliseconds), now);

  assert.equal(at(-1000), 'время вышло');
  assert.equal(at(0), 'время вышло');
  assert.equal(at((2 * 86400 + 3 * 3600 + 4 * 60) * 1000), '2 д 3 ч 4 мин');
  assert.equal(at((3 * 3600 + 4 * 60 + 5) * 1000), '3 ч 4 мин 5 с');
  assert.equal(at((4 * 60 + 5) * 1000), '4 мин 5 с');
});
