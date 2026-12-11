export async function api(path, options = {}) {
  const request = {
    method: options.method || 'GET',
    headers: {},
    credentials: 'same-origin',
  };
  if (options.body !== undefined) {
    request.headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(options.body);
  }

  let response;
  try {
    response = await fetch(path, request);
  } catch {
    throw new Error('Нет связи с сервером. Проверьте, что он запущен.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    /* empty body */
  }

  if (!response.ok) {
    const error = new Error((data && data.error) || `Ошибка ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function withBusy(button, task) {
  if (!button) return task();
  const label = button.innerHTML;
  button.disabled = true;
  button.classList.add('is-busy');
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.classList.remove('is-busy');
    button.innerHTML = label;
  }
}
