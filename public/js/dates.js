/* Чистые функции дат и обратного отсчёта. Без DOM — их покрывают unit-тесты. */

export function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value) {
  const date = parseDate(value);
  if (!date) return '';
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function formatDateTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  return date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Значение из <input type="datetime-local"> не содержит часового пояса.
 * Браузер трактует его как местное время, поэтому на сервер отправляем ISO —
 * иначе дедлайн сдвигается на разницу с UTC.
 */
export function toIsoOrEmpty(value) {
  if (value === undefined || value === null || value === '') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function toLocalInput(value) {
  const date = parseDate(value);
  if (!date) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function countdownParts(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
    total,
  };
}

export function countdownText(target, now = Date.now()) {
  const parts = countdownParts(target.getTime() - now);
  if (parts.total <= 0) return 'время вышло';
  if (parts.days > 0) return `${parts.days} д ${parts.hours} ч ${parts.minutes} мин`;
  if (parts.hours > 0) return `${parts.hours} ч ${parts.minutes} мин ${parts.seconds} с`;
  return `${parts.minutes} мин ${parts.seconds} с`;
}

export function formatChatTime(iso, now = new Date()) {
  const date = parseDate(iso);
  if (!date) return '';
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return sameDay
    ? time
    : `${date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${time}`;
}
