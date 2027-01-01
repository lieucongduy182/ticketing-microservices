import type { Response } from 'express';
import { ACCESS_COOKIE } from './jwt-auth.guard.js';

export const REFRESH_COOKIE = 'refresh_token';
const REFRESH_PATH = '/auth';

export interface CookieTokens {
  accessToken: string;
  accessExpiresInSeconds: number;
  refreshToken: string;
  refreshExpiresAt: string;
}

const accessOptions = (secure: boolean) =>
  ({ httpOnly: true, sameSite: 'lax', path: '/', secure }) as const;
const refreshOptions = (secure: boolean) =>
  ({ httpOnly: true, sameSite: 'strict', path: REFRESH_PATH, secure }) as const;

export function setAuthCookies(res: Response, r: CookieTokens, secure: boolean): void {
  res.cookie(ACCESS_COOKIE, r.accessToken, {
    ...accessOptions(secure),
    maxAge: r.accessExpiresInSeconds * 1000,
  });
  res.cookie(REFRESH_COOKIE, r.refreshToken, {
    ...refreshOptions(secure),
    expires: new Date(r.refreshExpiresAt),
  });
}

export function clearAuthCookies(res: Response, secure: boolean): void {
  res.clearCookie(ACCESS_COOKIE, accessOptions(secure));
  res.clearCookie(REFRESH_COOKIE, refreshOptions(secure));
}
