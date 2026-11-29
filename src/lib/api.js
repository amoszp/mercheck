/** Error from the server, with its HTTP status (0 = can't reach the server). */
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// A blocked or dead connection often just hangs; give up quickly so the app
// can carry on with the copy kept on the device.
const TIMEOUT_MS = 8000;

/** True when the error means "the server couldn't be reached", not "it said no". */
export const isUnreachable = (err) => err?.status === 0 || err?.status >= 500;

async function request(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  let text;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
    text = await res.text();
  } catch {
    throw new ApiError(0, 'No connection');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not our API answering (a block page, a proxy error): same as unreachable.
    throw new ApiError(res.ok ? 0 : res.status, 'Unexpected answer');
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
};
