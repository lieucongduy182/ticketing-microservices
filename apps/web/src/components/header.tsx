'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, apiFetch, refresh } from '../lib/api';
import { notifyAuthChanged, onAuthChanged } from '../lib/auth-events';
import type { CurrentUser } from '../lib/events';

// /auth/* calls never auto-refresh, so an expired access token is refreshed explicitly here.
const loadMe = async (): Promise<CurrentUser | null> => {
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

export function Header() {
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => void loadMe().then((u) => live && setUser(u));
    load();
    const off = onAuthChanged(load);
    return () => {
      live = false;
      off();
    };
  }, []);

  const logout = async () => {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => undefined);
    notifyAuthChanged();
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
