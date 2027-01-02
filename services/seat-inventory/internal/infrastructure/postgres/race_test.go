package postgres_test

import (
	"math/rand/v2"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

// race runs every fn in its own goroutine, all released together by one barrier, and waits for them.
func race(fns ...func()) {
	start := make(chan struct{})
	var wg sync.WaitGroup
	for _, fn := range fns {
		wg.Go(func() {
			<-start
			fn()
		})
	}
	close(start)
	wg.Wait()
}

func randomSeats(seats []string, lo, hi int) []string {
	n := lo + rand.IntN(hi-lo+1)
	perm := rand.Perm(len(seats))[:n]
	out := make([]string, n)
	for i, p := range perm {
		out[i] = seats[p]
	}
	return out
}

func TestRace_SameSeatExactlyOneWinner(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	const users = 50
	for round := range 5 {
		eventID, seats := f.materializedEvent(t, 10)
		type result struct {
			user  string
			seats []string
			hold  domain.Hold
			err   error
		}
		results := make([]result, users)
		fns := make([]func(), users)
		for i := range results {
			results[i] = result{user: newID(), seats: randomSeats(seats, 1, 4)}
			fns[i] = func() {
				r := &results[i]
				r.hold, r.err = f.svc.Hold(f.ctx, r.user, eventID, r.seats, newID())
			}
		}
		race(fns...)

		won, lost := 0, 0
		claimed := map[string]string{}
		for _, r := range results {
			if r.err != nil {
				if !isConflict(r.err) {
					t.Fatalf("round %d: non-conflict error reached the caller: %v", round, r.err)
				}
				if n := f.count(t, `SELECT count(*) FROM holds WHERE user_id = $1`, r.user); n != 0 {
					t.Fatalf("round %d: loser left %d holds", round, n)
				}
				lost++
				continue
			}
			f.wantSeats(t, eventID, r.seats, domain.SeatHeld, r.hold.ID)
			for _, s := range r.seats {
				if other, ok := claimed[s]; ok {
					t.Fatalf("round %d: seat %s won by holds %s and %s", round, s, other, r.hold.ID)
				}
				claimed[s] = r.hold.ID
			}
			won += len(r.seats)
		}
		if won == 0 || lost == 0 {
			t.Fatalf("round %d: no contention: %d seats won, %d losers", round, won, lost)
		}
		held := f.count(t, `SELECT count(*) FROM event_seats WHERE status = 'HELD' AND event_id = $1`, eventID)
		if held != won {
			t.Fatalf("round %d: HELD seats = %d, winners' seats = %d", round, held, won)
		}
		f.assertConsistent(t, eventID)
	}
}

func TestRace_OppositeOrderNoDeadlockError(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for i := range 200 {
		eventID, seats := f.materializedEvent(t, 2)
		a, b := newID(), newID()
		var errA, errB error
		race(
			func() { _, errA = f.svc.Hold(f.ctx, a, eventID, []string{seats[0], seats[1]}, newID()) },
			func() { _, errB = f.svc.Hold(f.ctx, b, eventID, []string{seats[1], seats[0]}, newID()) },
		)
		for _, err := range []error{errA, errB} {
			if err != nil && !isConflict(err) {
				t.Fatalf("iteration %d: non-conflict error reached the caller: %v", i, err)
			}
		}
		if (errA == nil) == (errB == nil) {
			t.Fatalf("iteration %d: want exactly one winner, got errA=%v errB=%v", i, errA, errB)
		}
		f.assertConsistent(t, eventID)
	}
}

func TestRace_SweeperVersusRelease(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for i := range 100 {
		eventID, seats := f.materializedEvent(t, 3)
		user := newID()
		h := f.hold(t, user, eventID, seats[:2], newID())
		f.clock.advance(ttl)
		var releaseErr, sweepErr error
		race(
			func() { releaseErr = f.svc.Release(f.ctx, user, h.ID) },
			func() { _, sweepErr = f.svc.Sweep(f.ctx, 100) },
		)
		if releaseErr != nil || sweepErr != nil {
			t.Fatalf("iteration %d: release=%v sweep=%v", i, releaseErr, sweepErr)
		}
		f.wantSeats(t, eventID, seats, domain.SeatAvailable, "")
		if s := f.holdStatus(t, h.ID); s != domain.HoldReleased && s != domain.HoldExpired {
			t.Fatalf("iteration %d: status = %s, want RELEASED or EXPIRED", i, s)
		}
	}
}

// Expired holds are swept while their owners and other users hold overlapping seats. A Hold that locks
// an unswept expired hold's seats first legitimately gets Conflict; anything else must succeed.
func TestRace_SweeperVersusHold(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	succeeded := 0
	for i := range 30 {
		eventID, seats := f.materializedEvent(t, 12)
		owners := make([]string, 4)
		expired := make([]string, 4)
		for j := range owners {
			owners[j] = newID()
			expired[j] = f.hold(t, owners[j], eventID, seats[j*3:j*3+3], newID()).ID
		}
		f.clock.advance(ttl)

		var sweepErrs [2]error
		holders := append([]string{owners[0], owners[1]}, newID(), newID(), newID(), newID())
		holdErrs := make([]error, len(holders))
		fns := []func(){
			func() { _, sweepErrs[0] = f.svc.Sweep(f.ctx, 100) },
			func() { _, sweepErrs[1] = f.svc.Sweep(f.ctx, 100) },
		}
		for j, user := range holders {
			fns = append(fns, func() {
				_, holdErrs[j] = f.svc.Hold(f.ctx, user, eventID, randomSeats(seats, 1, 4), newID())
			})
		}
		race(fns...)

		for _, err := range sweepErrs {
			if err != nil {
				t.Fatalf("iteration %d: sweep: %v", i, err)
			}
		}
		for _, err := range holdErrs {
			if err != nil && !isConflict(err) {
				t.Fatalf("iteration %d: non-conflict error reached the caller: %v", i, err)
			}
			if err == nil {
				succeeded++
			}
		}
		// An owner whose Hold locked its old hold makes the sweepers skip it (SKIP LOCKED); if that Hold
		// then conflicts, the old hold is left ACTIVE for the next sweep. Every other expired hold is done.
		for j, id := range expired {
			leftActiveOK := j < 2 && holdErrs[j] != nil
			if s := f.holdStatus(t, id); s == domain.HoldActive && !leftActiveOK {
				t.Fatalf("iteration %d: expired hold of owner %d still ACTIVE", i, j)
			}
		}
		f.assertConsistent(t, eventID)
	}
	if succeeded == 0 {
		t.Fatal("no concurrent Hold ever succeeded; the race never exercised a winner")
	}
}

func TestRace_SameUserTwoKeys(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for i := range 50 {
		eventID, seats := f.materializedEvent(t, 2)
		user := newID()
		var h1, h2 domain.Hold
		var err1, err2 error
		race(
			func() { h1, err1 = f.svc.Hold(f.ctx, user, eventID, seats[:1], newID()) },
			func() { h2, err2 = f.svc.Hold(f.ctx, user, eventID, seats[1:], newID()) },
		)
		// The user lock serializes the two Holds: the later one replaces the earlier one.
		if err1 != nil || err2 != nil {
			t.Fatalf("iteration %d: err1=%v err2=%v", i, err1, err2)
		}
		active := f.count(t, `SELECT count(*) FROM holds WHERE user_id = $1 AND event_id = $2 AND status = 'ACTIVE'`, user, eventID)
		if active != 1 {
			t.Fatalf("iteration %d: ACTIVE holds = %d, want 1", i, active)
		}
		if f.holdStatus(t, h1.ID) == f.holdStatus(t, h2.ID) {
			t.Fatalf("iteration %d: both holds %s", i, f.holdStatus(t, h1.ID))
		}
		f.assertConsistent(t, eventID)
	}
}

func TestRace_SameUserOverlappingSeats(t *testing.T) {
	t.Parallel()
	raceSameUser(t, func(seats []string) ([]string, []string) { return seats[:2], seats[1:] })
}

func TestRace_SameUserIdenticalSeats(t *testing.T) {
	t.Parallel()
	raceSameUser(t, func(seats []string) ([]string, []string) { return seats[:2], seats[:2] })
}

// tickClock moves forward on every reading, so two racing Holds see different times and a fresh TTL
// could not match an inherited deadline by accident.
type tickClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *tickClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(time.Millisecond)
	return c.now
}

// raceSameUser races two Holds by one user with fresh keys on a 3-seat event: both must succeed, the
// later one replacing the earlier one and keeping its deadline.
func raceSameUser(t *testing.T, pick func(seats []string) ([]string, []string)) {
	t.Helper()
	f := newFixture(t)
	svc := application.NewService(f.store, f.layout, &tickClock{now: t0}, uuidIDs{}, domain.Policy{Cap: 6, TTL: ttl})
	for i := range 50 {
		eventID, seats := f.materializedEvent(t, 3)
		user := newID()
		reqA, reqB := pick(seats)
		var hA, hB domain.Hold
		var errA, errB error
		race(
			func() { hA, errA = svc.Hold(f.ctx, user, eventID, reqA, newID()) },
			func() { hB, errB = svc.Hold(f.ctx, user, eventID, reqB, newID()) },
		)
		if errA != nil || errB != nil {
			t.Fatalf("iteration %d: errA=%v errB=%v", i, errA, errB)
		}
		survivor, replaced := hA, hB
		if f.holdStatus(t, survivor.ID) != domain.HoldActive {
			survivor, replaced = hB, hA
		}
		if s := f.holdStatus(t, survivor.ID); s != domain.HoldActive {
			t.Fatalf("iteration %d: no ACTIVE hold, survivor candidate is %s", i, s)
		}
		if s := f.holdStatus(t, replaced.ID); s != domain.HoldReleased {
			t.Fatalf("iteration %d: replaced hold is %s, want RELEASED", i, s)
		}
		active := f.count(t, `SELECT count(*) FROM holds WHERE user_id = $1 AND event_id = $2 AND status = 'ACTIVE'`, user, eventID)
		if active != 1 {
			t.Fatalf("iteration %d: ACTIVE holds = %d, want 1", i, active)
		}
		f.wantSeats(t, eventID, survivor.SeatIDs, domain.SeatHeld, survivor.ID)
		if !survivor.ExpiresAt.Equal(replaced.ExpiresAt) {
			t.Fatalf("iteration %d: survivor expires %v, want the replaced hold's %v", i, survivor.ExpiresAt, replaced.ExpiresAt)
		}
		f.assertConsistent(t, eventID)
	}
}

func TestRace_ConcurrentSameKey(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for i := range 50 {
		eventID, seats := f.materializedEvent(t, 3)
		user, key := newID(), newID()
		var h1, h2 domain.Hold
		var err1, err2 error
		race(
			func() { h1, err1 = f.svc.Hold(f.ctx, user, eventID, seats[:2], key) },
			func() { h2, err2 = f.svc.Hold(f.ctx, user, eventID, []string{seats[1], seats[0]}, key) },
		)
		if err1 != nil || err2 != nil {
			t.Fatalf("iteration %d: err1=%v err2=%v", i, err1, err2)
		}
		if h1.ID != h2.ID || !slices.Equal(h1.SeatIDs, h2.SeatIDs) || !h1.ExpiresAt.Equal(h2.ExpiresAt) {
			t.Fatalf("iteration %d: holds differ: %+v vs %+v", i, h1, h2)
		}
		if n := f.count(t, `SELECT count(*) FROM holds WHERE user_id = $1`, user); n != 1 {
			t.Fatalf("iteration %d: holds = %d, want 1", i, n)
		}
		f.wantSeats(t, eventID, seats[:2], domain.SeatHeld, h1.ID)
	}
}
