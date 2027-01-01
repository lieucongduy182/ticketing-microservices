import Link from 'next/link';
import { apiFetch } from '../lib/api';
import { type EventSummary, lowestPrice } from '../lib/events';
import { formatStart, formatVnd } from '../lib/format';

// Rendered per request so the build never needs the gateway; the fetch itself is cached for 60 s.
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const { events } = await apiFetch<{ events: EventSummary[] }>('/events', {
    next: { revalidate: 60 },
  });
  return (
    <>
      <h1>Upcoming events</h1>
      {events.length === 0 ? (
        <p>No events on sale yet.</p>
      ) : (
        <ul className="events">
          {events.map((e) => {
            const from = lowestPrice(e);
            return (
              <li key={e.id}>
                <h2>
                  <Link href={`/events/${e.id}`}>{e.name}</Link>
                </h2>
                <p className="muted">{e.venueName}</p>
                <p className="muted">{formatStart(e.startsAt)}</p>
                {from && <p>From {formatVnd(from)}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
