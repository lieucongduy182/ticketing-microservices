import { ApiError, apiFetch, refresh } from './api';
import type { CurrentUser } from './events';

// /auth/* calls never auto-refresh, so an expired access token is refreshed explicitly here.
export const loadMe = async (): Promise<CurrentUser | null> => {
  try {
    try {
      return await apiFetch<CurrentUser>('/auth/me');
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
      if (!(await refresh())) return null;
      return await apiFetch<CurrentUser>('/auth/me');
    }
  } catch {
    return null;
  }
};
