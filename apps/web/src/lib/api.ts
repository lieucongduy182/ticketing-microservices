export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// API_INTERNAL_URL is server-only: inside compose the server reaches the gateway by service name,
// while the browser needs the published host URL.
const baseUrl = () =>
  (typeof window === 'undefined' ? process.env.API_INTERNAL_URL : undefined) ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000';

const send = (path: string, init: RequestInit = {}) =>
  fetch(`${baseUrl()}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });

const postRefresh = async () => (await send('/auth/refresh', { method: 'POST' })).ok;

// Another tab may have rotated the shared cookie while this one waited for the lock: check the session first,
// because refreshing with the old token would look like token reuse and revoke every session.
const refreshUnderLock = async () => ((await send('/auth/me')).ok ? true : postRefresh());

const refreshOnce = () =>
  typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('auth-refresh', refreshUnderLock)
    : postRefresh();

// Concurrent 401s in one tab share one refresh: the refresh token rotates, so a second parallel call would look like reuse.
let refreshing: Promise<boolean> | null = null;
export const refresh = () =>
  (refreshing ??= refreshOnce()
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    }));

const toError = async (res: Response) => {
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: string; message?: string; details?: unknown };
  } | null;
  return new ApiError(
    res.status,
    body?.error?.code ?? 'UNKNOWN',
    body?.error?.message ?? res.statusText,
    body?.error?.details,
  );
};

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res = await send(path, init);
  if (res.status === 401 && !path.startsWith('/auth/') && (await refresh())) {
    res = await send(path, init);
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
