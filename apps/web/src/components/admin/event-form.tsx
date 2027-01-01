'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError, apiFetch } from '../../lib/api';
import { loadMe } from '../../lib/auth';
import { unpricedCodes } from '../../lib/event-prices';
import type { EventSummary } from '../../lib/events';

interface Venue {
  id: string;
  name: string;
  sections: { id: string; code: string; name: string }[];
}

const digits = (v: string) => v.replace(/\D/g, '');
// Section codes group by their first character: 101..112 → "1xx".
const prefixOf = (code: string) => `${code[0]}xx`;

const describe = (e: unknown) => {
  if (!(e instanceof ApiError)) return 'Something went wrong. Please try again.';
  const missing = (e.details as { missingSections?: string[] } | undefined)?.missingSections;
  return missing?.length ? `${e.message}: ${missing.join(', ')}` : e.message;
};

export function EventForm() {
  const router = useRouter();
  const [venues, setVenues] = useState<Venue[] | null>(null);
  const [venueId, setVenueId] = useState('');
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [bulk, setBulk] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<EventSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  useEffect(() => {
    let live = true;
    void (async () => {
      // UX gate only: the gateway enforces @Roles('ADMIN') on every admin route.
      const me = await loadMe();
      if (me?.role !== 'ADMIN') return router.replace('/login');
      try {
        const res = await apiFetch<{ venues: Venue[] }>('/admin/venues');
        if (!live) return;
        setVenues(res.venues);
        setVenueId(res.venues[0]?.id ?? '');
      } catch (e) {
        if (live) setError(describe(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [router]);

  if (!venues) {
    return error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : null;
  }

  const sections = venues.find((v) => v.id === venueId)?.sections ?? [];
  const unpriced = unpricedCodes(sections, prices);
  const prefixes = [...new Set(sections.map((s) => prefixOf(s.code)))];

  const selectVenue = (id: string) => {
    setVenueId(id);
    setPrices({});
    setBulk({});
  };

  const fillGroup = (prefix: string, value: string) => {
    const v = digits(value);
    setBulk((b) => ({ ...b, [prefix]: v }));
    setPrices((p) => {
      const next = { ...p };
      for (const s of sections) if (prefixOf(s.code) === prefix) next[s.id] = v;
      return next;
    });
  };

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(describe(e));
      setPending(false);
    }
  };

  const createDraft = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    const startsAt = new Date(String(form.get('startsAt')));
    if (unpriced.length > 0) return;
    if (Number.isNaN(startsAt.getTime())) return setError('Choose a valid start date and time.');
    void run(async () => {
      const created = await apiFetch<EventSummary>('/admin/events', {
        method: 'POST',
        body: JSON.stringify({
          venueId,
          name: form.get('name'),
          startsAt: startsAt.toISOString(),
          prices: sections.map((s) => ({ sectionId: s.id, priceVnd: prices[s.id] })),
        }),
      });
      setDraft(created);
      setPending(false);
    });
  };

  const publish = () =>
    run(async () => {
      await apiFetch(`/admin/events/${draft!.id}/publish`, { method: 'POST' });
      router.push(`/events/${draft!.id}`);
    });

  return (
    <>
      <h1>New event</h1>
      <form className="auth admin-event" method="post" onSubmit={createDraft}>
        <fieldset disabled={!!draft || pending || !hydrated}>
          <label>
            Venue
            <select value={venueId} onChange={(e) => selectVenue(e.target.value)} required>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Name
            <input name="name" required />
          </label>
          <label>
            Starts at
            <input name="startsAt" type="datetime-local" required />
          </label>
          <h2>Prices (VND)</h2>
          {prefixes.map((p) => (
            <label key={p}>
              All {p} sections
              <input
                data-testid="bulk-price"
                inputMode="numeric"
                value={bulk[p] ?? ''}
                onChange={(e) => fillGroup(p, e.target.value)}
              />
            </label>
          ))}
          {sections.map((s) => (
            <label key={s.id}>
              {`Section ${s.code}`}
              <input
                inputMode="numeric"
                value={prices[s.id] ?? ''}
                onChange={(e) => setPrices((p) => ({ ...p, [s.id]: digits(e.target.value) }))}
              />
            </label>
          ))}
        </fieldset>
        {!draft && unpriced.length > 0 && (
          <p className="muted" data-testid="unpriced">
            Set a price for: {unpriced.join(', ')}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {draft ? (
          <button type="button" onClick={publish} disabled={pending}>
            Publish
          </button>
        ) : (
          <button type="submit" disabled={!hydrated || pending || unpriced.length > 0}>
            Create draft
          </button>
        )}
      </form>
    </>
  );
}
