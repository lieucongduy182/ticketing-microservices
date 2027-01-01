import { notFound } from 'next/navigation';
import { SeatMap } from '../../../components/seat-map/seat-map';
import { ApiError, apiFetch } from '../../../lib/api';
import type { EventLayout } from '../../../lib/seat-map';

// Matches the gateway's max-age for published layouts.
const loadLayout = async (id: string) => {
  try {
    return await apiFetch<EventLayout>(`/events/${id}/layout`, { next: { revalidate: 300 } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
};

export default async function EventPage(props: PageProps<'/events/[id]'>) {
  const { id } = await props.params;
  const layout = await loadLayout(id);
  return (
    <>
      <h1>Choose your seats</h1>
      {layout.venue && <p className="muted">{layout.venue.name}</p>}
      <SeatMap layout={layout} />
    </>
  );
}
