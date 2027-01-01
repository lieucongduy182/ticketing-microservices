import { useRouter } from 'next/navigation';
import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import {
  type Availability,
  type MyHold,
  conflictMessage,
  fetchAvailability,
  fetchMyHold,
  seatState,
  holdSeats,
  releaseHold,
  unavailableSeatIds,
} from '../../lib/holds';

const POLL_MS = 15_000;
const UNAVAILABLE = 'Seat availability is temporarily unavailable';

type Held = MyHold & { deadline: number };
const withDeadline = (h: MyHold): Held => ({ ...h, deadline: Date.now() + h.ttlSeconds * 1000 });

export function useHolds({
  eventId,
  labels,
  selected,
  setSelected,
}: {
  eventId: string;
  labels: Map<string, string>;
  selected: string[];
  setSelected: Dispatch<SetStateAction<string[]>>;
}) {
  const router = useRouter();
  const [availability, setAvailability] = useState<Availability>(new Map());
  const [myHold, setMyHold] = useState<Held | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const latest = useRef(0);
  const alive = useRef(true);
  const restored = useRef(false);

  const load = useCallback(async () => {
    const seq = ++latest.current;
    const [avail, mine] = await Promise.allSettled([fetchAvailability(eventId), fetchMyHold(eventId)]);
    if (!alive.current || seq !== latest.current) return;
    if (avail.status === 'fulfilled') {
      setAvailability(avail.value);
      // A seat that turned held/sold under the user must not stay stuck in the selection.
      if (mine.status === 'fulfilled') {
        const keep = (id: string) => ['available', 'mine'].includes(seatState(id, avail.value, mine.value));
        setSelected((prev) => prev.filter(keep));
      }
    }
    if (mine.status === 'fulfilled') {
      setMyHold(mine.value && withDeadline(mine.value));
      if (mine.value && !restored.current) setSelected(mine.value.seatIds);
      restored.current = true;
      if (mine.value) {
        setRemaining(mine.value.ttlSeconds);
        setExpired(false);
      }
    }
    const down = [avail, mine].some(
      (r) => r.status === 'rejected' && r.reason instanceof ApiError && r.reason.status === 503,
    );
    setError((prev) => (down ? UNAVAILABLE : prev === UNAVAILABLE ? null : prev));
  }, [eventId, setSelected]);

  // One reload at a time: a request that arrives meanwhile queues exactly one follow-up, so a reload
  // asked for after a hold or release still sees the state that change produced.
  const reload = useCallback(() => {
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const run = async () => {
      do {
        again.current = false;
        await load();
      } while (again.current && alive.current);
    };
    const p = run().finally(() => {
      running.current = null;
    });
    running.current = p;
    return p;
  }, [load]);

  useEffect(() => {
    alive.current = true;
    restored.current = false;
    queueMicrotask(() => void reload());
    const tick = () => {
      if (document.visibilityState === 'visible' && !running.current) void reload();
    };
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reload]);

  const deadline = myHold?.deadline ?? null;
  useEffect(() => {
    if (deadline === null) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemaining(left);
      if (left > 0) return;
      clearInterval(timer);
      setMyHold(null);
      setExpired(true);
      void reload();
    };
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline, reload]);

  const hold = async () => {
    const replacing = myHold !== null;
    setBusy(true);
    setError(null);
    setNotice(null);
    setExpired(false);
    try {
      const created = await holdSeats(eventId, selected, crypto.randomUUID());
      setMyHold(withDeadline(created));
      setRemaining(created.ttlSeconds);
      if (replacing) setNotice('Seats changed. Your time keeps running.');
    } catch (e) {
      if (!(e instanceof ApiError)) setError('Something went wrong. Please try again.');
      else if (e.status === 401) router.push(`/login?next=/events/${eventId}`);
      else if (e.status === 409) {
        const taken = unavailableSeatIds(e).filter((id) => labels.has(id));
        setSelected((prev) => prev.filter((id) => !taken.includes(id)));
        setError(
          taken.length > 0
            ? conflictMessage(taken, labels)
            : 'Some seats were just taken. Please choose again.',
        );
      } else setError(e.status === 503 ? UNAVAILABLE : e.message);
    } finally {
      setBusy(false);
      void reload();
    }
  };

  const release = async () => {
    if (!myHold) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setExpired(false);
    try {
      await releaseHold(myHold.holdId);
      setMyHold(null);
      setSelected([]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
      void reload();
    }
  };

  return { availability, myHold, remaining, expired, notice, error, busy, hold, release, reload };
}
