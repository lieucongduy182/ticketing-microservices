import { notFound } from 'next/navigation';
import { SeatMap } from '../../../components/seat-map/seat-map';
import { ApiError, apiFetch } from '../../../lib/api';
import type { EventSummary } from '../../../lib/events';
import { formatStart } from '../../../lib/format';
import type { EventLayout } from '../../../lib/seat-map';

// Matches the gateway's max-age for published layouts.
const PUBLIC = { next: { revalidate: 300 } };

const load = async (id: string) => {
  try {
    return await Promise.all([
      apiFetch<EventSummary>(`/events/${id}`, PUBLIC),
      apiFetch<EventLayout>(`/events/${id}/layout`, PUBLIC),
    ]);
  } catch (e) {
    // The gateway answers 400 for a malformed id: for a URL that is just a page that does not exist.
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) notFound();
    throw e;
  }
};

export default async function EventPage(props: PageProps<'/events/[id]'>) {
  const { id } = await props.params;
  const [event, layout] = await load(id);
  return (
    <>
      <h1>{event.name}</h1>
      <p className="muted">
        {event.venueName} · {formatStart(event.startsAt)}
      </p>
      <SeatMap key={id} eventId={id} layout={layout} />
    </>
  );
}
