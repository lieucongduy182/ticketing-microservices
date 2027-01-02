'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useState, useSyncExternalStore } from 'react';
import { ApiError, apiFetch } from '../lib/api';
import { notifyAuthChanged } from '../lib/auth-events';
import { safeNext } from '../lib/safe-next';

const COPY = {
  login: { title: 'Log in', submit: 'Log in', other: '/register', otherText: 'Create an account' },
  register: { title: 'Register', submit: 'Create account', other: '/login', otherText: 'I already have an account' },
} as const;

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Until hydration the browser would submit natively; keep the button disabled so credentials never go through a non-JS path.
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const copy = COPY[mode];

  const onSubmit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    setPending(true);
    setError(null);
    try {
      await apiFetch(`/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });
      notifyAuthChanged();
      router.push(next);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
      setPending(false);
    }
  };

  return (
    <>
      <h1>{copy.title}</h1>
      <form className="auth" method="post" onSubmit={onSubmit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={!hydrated || pending}>
          {copy.submit}
        </button>
      </form>
      <p>
        <Link href={next === '/' ? copy.other : `${copy.other}?next=${encodeURIComponent(next)}`}>{copy.otherText}</Link>
      </p>
    </>
  );
}
