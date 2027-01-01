'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { loadMe } from '../lib/auth';
import { notifyAuthChanged, onAuthChanged } from '../lib/auth-events';
import type { CurrentUser } from '../lib/events';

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
            {user.role === 'ADMIN' && <Link href="/admin/events/new">New event</Link>}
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
