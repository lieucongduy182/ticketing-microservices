'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../lib/api';
import type { CurrentUser } from '../lib/events';

// /auth/* calls never auto-refresh, so an expired access token is refreshed explicitly here.
const loadMe = async (): Promise<CurrentUser | null> => {
  try {
    try {
      return await apiFetch<CurrentUser>('/auth/me');
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
      await apiFetch('/auth/refresh', { method: 'POST' });
      return await apiFetch<CurrentUser>('/auth/me');
    }
  } catch {
    return null;
  }
};

export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);

  useEffect(() => {
    let live = true;
    void loadMe().then((u) => live && setUser(u));
    return () => {
      live = false;
    };
  }, [pathname]);

  const logout = async () => {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setUser(null);
    router.refresh();
  };

  return (
    <header>
      <Link href="/">Ticketing</Link>
      <nav>
        {user ? (
          <>
            <span>{user.email}</span>
            <button type="button" onClick={logout}>
              Log out
            </button>
          </>
        ) : (
          <>
            <Link href="/login">Log in</Link>
            <Link href="/register">Register</Link>
          </>
        )}
      </nav>
    </header>
  );
}
