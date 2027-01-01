import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch } from './api.js';

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const unauthorized = () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'no' } });

describe('apiFetch', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const calls = () => fetchMock.mock.calls.map(([url]) => String(url).replace(/^https?:\/\/[^/]+/, ''));

  // No Web Locks API (SSR, older browsers): refresh falls back to a plain POST.
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', {});
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('refreshes once on a 401, then retries and returns the data', async () => {
    fetchMock
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json(200, { user: 1 }))
      .mockResolvedValueOnce(json(200, { id: 'x' }));
    await expect(apiFetch('/events/x')).resolves.toEqual({ id: 'x' });
    expect(calls()).toEqual(['/events/x', '/auth/refresh', '/events/x']);
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'POST', credentials: 'include' });
  });

  it('two concurrent 401s share exactly one refresh', async () => {
    fetchMock.mockImplementation(async (url) => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      if (path === '/auth/refresh') return json(200, {});
      return fetchMock.mock.calls.filter(([u]) => String(u).endsWith(path)).length <= 1
        ? unauthorized()
        : json(200, { ok: path });
    });
    await expect(Promise.all([apiFetch('/events/a'), apiFetch('/events/b')])).resolves.toEqual([
      { ok: '/events/a' },
      { ok: '/events/b' },
    ]);
    expect(calls().filter((p) => p === '/auth/refresh')).toHaveLength(1);
  });

  it('throws ApiError 401 when the retry is also 401, with exactly one refresh', async () => {
    fetchMock
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(unauthorized());
    await expect(apiFetch('/events/x')).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(calls().filter((p) => p === '/auth/refresh')).toHaveLength(1);
  });

  it('throws the original 401 without a retry when the refresh fails', async () => {
    fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(unauthorized());
    await expect(apiFetch('/events/x')).rejects.toBeInstanceOf(ApiError);
    expect(calls()).toEqual(['/events/x', '/auth/refresh']);
  });

  it('never refreshes for /auth/* paths', async () => {
    fetchMock.mockResolvedValueOnce(unauthorized());
    await expect(apiFetch('/auth/login', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      status: 401,
    });
    expect(calls()).toEqual(['/auth/login']);
  });

  it('maps an error body to ApiError code and message', async () => {
    fetchMock.mockResolvedValueOnce(json(400, { error: { code: 'INVALID_ARGUMENT', message: 'bad email' } }));
    const err = await apiFetch('/auth/register', { method: 'POST', body: '{}' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'INVALID_ARGUMENT', message: 'bad email' });
  });

  it('exposes error details from the envelope', async () => {
    fetchMock.mockResolvedValueOnce(
      json(400, { error: { code: 'FAILED_PRECONDITION', message: 'unpriced', details: { missingSections: ['102'] } } }),
    );
    await expect(apiFetch('/admin/events/x/publish', { method: 'POST' })).rejects.toMatchObject({
      details: { missingSections: ['102'] },
    });
  });

  it('resolves a 204 to undefined', async () => {
    fetchMock.mockResolvedValueOnce(json(204));
    await expect(apiFetch('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});

describe('refresh across tabs (Web Locks)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a tab that waited for the lock sees the rotated session and does not refresh again', async () => {
    let queue: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: { request: (_name: string, cb: () => Promise<boolean>) => (queue = queue.then(cb, cb)) },
    });
    let sessionFresh = false;
    let refreshCalls = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/auth/me')) return sessionFresh ? json(200, {}) : unauthorized();
      refreshCalls += 1;
      sessionFresh = true;
      return json(200, {});
    });

    vi.resetModules();
    const tabA = await import('./api.js');
    vi.resetModules();
    const tabB = await import('./api.js');
    expect(tabA.refresh).not.toBe(tabB.refresh);

    await expect(Promise.all([tabA.refresh(), tabB.refresh()])).resolves.toEqual([true, true]);
    expect(refreshCalls).toBe(1);
  });
});
