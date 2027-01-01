package postgres_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg/testdb"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/infrastructure/postgres"
)

const ttl = 10 * time.Minute

// Whole seconds, so timestamps survive Postgres's microsecond precision unchanged.
var t0 = time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)

type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

type uuidIDs struct{}

func (uuidIDs) NewID() string { return newID() }

func newID() string { return uuid.Must(uuid.NewV7()).String() }

type layout struct {
	mu    sync.Mutex
	seats map[string][]domain.Seat
}

func (l *layout) Seats(_ context.Context, eventID string) ([]domain.Seat, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	s, ok := l.seats[eventID]
	if !ok {
		return nil, domainerr.NotFound("Event not found")
	}
	return slices.Clone(s), nil
}

type fixture struct {
	ctx    context.Context
	pool   *pgxpool.Pool
	store  *postgres.Store
	svc    *application.Service
	clock  *clock
	layout *layout
}

// newFixture starts one migrated Postgres; subtests share it and isolate themselves with fresh event IDs.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := context.Background()
	url := testdb.New(t, postgres.Migrations)
	// Enough connections that concurrent goroutines contend on row locks, not on pool acquisition.
	pool, err := pg.NewPool(ctx, url+"&pool_max_conns=64")
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(pool.Close)
	f := &fixture{
		ctx:    ctx,
		pool:   pool,
		store:  postgres.New(pool),
		clock:  &clock{now: t0},
		layout: &layout{seats: map[string][]domain.Seat{}},
	}
	f.svc = application.NewService(f.store, f.layout, f.clock, uuidIDs{}, domain.Policy{Cap: 6, TTL: ttl})
	return f
}

// newEvent registers an event with n seats in the layout and returns its ID and sorted seat IDs.
func (f *fixture) newEvent(n int) (string, []string) {
	eventID := newID()
	section := newID()
	var seats []domain.Seat
	var ids []string
	for range n {
		id := newID()
		ids = append(ids, id)
		seats = append(seats, domain.Seat{ID: id, SectionID: section})
	}
	slices.Sort(ids)
	f.layout.mu.Lock()
	f.layout.seats[eventID] = seats
	f.layout.mu.Unlock()
	return eventID, ids
}

// materializedEvent is newEvent with the seats already loaded, so races start from a fixed state.
func (f *fixture) materializedEvent(t *testing.T, n int) (string, []string) {
	t.Helper()
	eventID, ids := f.newEvent(n)
	if _, err := f.svc.Availability(f.ctx, eventID); err != nil {
		t.Fatalf("materialize: %v", err)
	}
	return eventID, ids
}

func (f *fixture) hold(t *testing.T, user, eventID string, seats []string, key string) domain.Hold {
	t.Helper()
	h, err := f.svc.Hold(f.ctx, user, eventID, seats, key)
	if err != nil {
		t.Fatalf("hold %v: %v", seats, err)
	}
	return h
}

func (f *fixture) seat(t *testing.T, eventID, seatID string) (domain.SeatStatus, string) {
	t.Helper()
	var status, holdID string
	err := f.pool.QueryRow(f.ctx,
		`SELECT status, coalesce(hold_id::text, '') FROM event_seats WHERE event_id = $1 AND seat_id = $2`,
		eventID, seatID).Scan(&status, &holdID)
	if err != nil {
		t.Fatalf("seat %s: %v", seatID, err)
	}
	return domain.SeatStatus(status), holdID
}

func (f *fixture) wantSeats(t *testing.T, eventID string, seats []string, status domain.SeatStatus, holdID string) {
	t.Helper()
	for _, id := range seats {
		gotStatus, gotHold := f.seat(t, eventID, id)
		if gotStatus != status || gotHold != holdID {
			t.Fatalf("seat %s: got %s/%q, want %s/%q", id, gotStatus, gotHold, status, holdID)
		}
	}
}

func (f *fixture) holdStatus(t *testing.T, holdID string) domain.HoldStatus {
	t.Helper()
	var s string
	if err := f.pool.QueryRow(f.ctx, `SELECT status FROM holds WHERE id = $1`, holdID).Scan(&s); err != nil {
		t.Fatalf("hold %s: %v", holdID, err)
	}
	return domain.HoldStatus(s)
}

func (f *fixture) count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := f.pool.QueryRow(f.ctx, sql, args...).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	return n
}

// assertConsistent checks the arbiter's invariants for one event: every HELD seat belongs to an ACTIVE
// hold that lists it, every seat an ACTIVE hold lists is HELD by that hold, and no seat is listed by two
// ACTIVE holds.
func (f *fixture) assertConsistent(t *testing.T, eventID string) {
	t.Helper()
	orphans := f.count(t, `
		SELECT count(*) FROM event_seats s
		LEFT JOIN holds h ON h.id = s.hold_id AND h.status = 'ACTIVE' AND s.seat_id = ANY(h.seat_ids)
		WHERE s.event_id = $1 AND s.status = 'HELD' AND h.id IS NULL`, eventID)
	if orphans != 0 {
		t.Fatalf("%d HELD seats without an ACTIVE hold listing them", orphans)
	}
	missing := f.count(t, `
		SELECT count(*) FROM holds h CROSS JOIN LATERAL unnest(h.seat_ids) AS sid
		LEFT JOIN event_seats s ON s.event_id = h.event_id AND s.seat_id = sid AND s.status = 'HELD' AND s.hold_id = h.id
		WHERE h.event_id = $1 AND h.status = 'ACTIVE' AND s.seat_id IS NULL`, eventID)
	if missing != 0 {
		t.Fatalf("%d seats of ACTIVE holds not HELD by them", missing)
	}
	doubled := f.count(t, `
		SELECT count(*) FROM (
			SELECT sid FROM holds CROSS JOIN LATERAL unnest(seat_ids) AS sid
			WHERE event_id = $1 AND status = 'ACTIVE' GROUP BY sid HAVING count(*) > 1) d`, eventID)
	if doubled != 0 {
		t.Fatalf("%d seats in two ACTIVE holds", doubled)
	}
}

func asDomainErr(t *testing.T, err error, kind domainerr.Kind) *domainerr.Error {
	t.Helper()
	var de *domainerr.Error
	if !errors.As(err, &de) {
		t.Fatalf("want *domainerr.Error %s, got %v", kind, err)
	}
	if de.Kind != kind {
		t.Fatalf("want kind %s, got %s (%s)", kind, de.Kind, de.Message)
	}
	return de
}

func wantKind(t *testing.T, err error, kind domainerr.Kind) {
	t.Helper()
	_ = asDomainErr(t, err, kind)
}

func isConflict(err error) bool {
	var de *domainerr.Error
	return errors.As(err, &de) && de.Kind == domainerr.KindConflict
}

func TestStore(t *testing.T) {
	f := newFixture(t)
	alice, bob := newID(), newID()

	t.Run("MaterializeIsIdempotent", func(t *testing.T) {
		eventID, ids := f.newEvent(5)
		seats, _ := f.layout.Seats(f.ctx, eventID)
		seats[0].Status, seats[0].HoldID = domain.SeatHeld, newID()
		var wg sync.WaitGroup
		errs := make([]error, 4)
		for i := range errs {
			wg.Go(func() { errs[i] = f.store.Materialize(f.ctx, eventID, seats) })
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				t.Fatalf("materialize: %v", err)
			}
		}
		ok, err := f.store.IsMaterialized(f.ctx, eventID)
		if err != nil || !ok {
			t.Fatalf("IsMaterialized = %v, %v", ok, err)
		}
		if n := f.count(t, `SELECT count(*) FROM event_seats WHERE event_id = $1`, eventID); n != 5 {
			t.Fatalf("seat rows = %d, want 5", n)
		}
		f.wantSeats(t, eventID, ids, domain.SeatAvailable, "")
		ok, err = f.store.IsMaterialized(f.ctx, newID())
		if err != nil || ok {
			t.Fatalf("unknown event IsMaterialized = %v, %v", ok, err)
		}
	})

	t.Run("HoldAndRelease", func(t *testing.T) {
		eventID, ids := f.newEvent(4)
		h := f.hold(t, alice, eventID, []string{ids[2], ids[0]}, newID())
		if !h.ExpiresAt.Equal(t0.Add(ttl)) {
			t.Fatalf("expires_at = %v, want %v", h.ExpiresAt, t0.Add(ttl))
		}
		f.wantSeats(t, eventID, []string{ids[0], ids[2]}, domain.SeatHeld, h.ID)
		f.wantSeats(t, eventID, []string{ids[1], ids[3]}, domain.SeatAvailable, "")

		unavailable, err := f.svc.Availability(f.ctx, eventID)
		if err != nil {
			t.Fatal(err)
		}
		if len(unavailable) != 2 {
			t.Fatalf("availability = %+v, want 2 seats", unavailable)
		}
		section := unavailable[0].SectionID
		want := []domain.Seat{
			{ID: ids[0], SectionID: section, Status: domain.SeatHeld, HoldID: h.ID},
			{ID: ids[2], SectionID: section, Status: domain.SeatHeld, HoldID: h.ID},
		}
		if !slices.Equal(unavailable, want) {
			t.Fatalf("availability = %+v, want %+v", unavailable, want)
		}

		mine, err := f.svc.MyHold(f.ctx, alice, eventID)
		if err != nil {
			t.Fatal(err)
		}
		if mine.ID != h.ID || !slices.Equal(mine.SeatIDs, []string{ids[0], ids[2]}) || !mine.ExpiresAt.Equal(h.ExpiresAt) {
			t.Fatalf("my hold = %+v, want %+v", mine, h)
		}

		if err := f.svc.Release(f.ctx, alice, h.ID); err != nil {
			t.Fatal(err)
		}
		f.wantSeats(t, eventID, ids, domain.SeatAvailable, "")
		if s := f.holdStatus(t, h.ID); s != domain.HoldReleased {
			t.Fatalf("status = %s, want RELEASED", s)
		}
		if err := f.svc.Release(f.ctx, alice, h.ID); err != nil {
			t.Fatalf("second release: %v", err)
		}
		_, err = f.svc.MyHold(f.ctx, alice, eventID)
		wantKind(t, err, domainerr.KindNotFound)
	})

	t.Run("IdempotentRetry", func(t *testing.T) {
		eventID, ids := f.newEvent(4)
		key := newID()
		h := f.hold(t, alice, eventID, []string{ids[1], ids[0]}, key)
		f.clock.advance(time.Minute)
		again := f.hold(t, alice, eventID, []string{ids[0], ids[1]}, key)
		if again.ID != h.ID || !again.ExpiresAt.Equal(h.ExpiresAt) || !slices.Equal(again.SeatIDs, h.SeatIDs) {
			t.Fatalf("retry = %+v, want %+v", again, h)
		}
		if n := f.count(t, `SELECT count(*) FROM holds WHERE user_id = $1 AND event_id = $2`, alice, eventID); n != 1 {
			t.Fatalf("holds = %d, want 1", n)
		}

		_, err := f.svc.Hold(f.ctx, alice, eventID, []string{ids[2]}, key)
		wantKind(t, err, domainerr.KindValidation)

		if err := f.svc.Release(f.ctx, alice, h.ID); err != nil {
			t.Fatal(err)
		}
		_, err = f.svc.Hold(f.ctx, alice, eventID, []string{ids[0], ids[1]}, key)
		de := asDomainErr(t, err, domainerr.KindConflict)
		if de.Details["holdStatus"] != string(domain.HoldReleased) {
			t.Fatalf("details = %v", de.Details)
		}
	})

	t.Run("ReplacementKeepsDeadline", func(t *testing.T) {
		eventID, ids := f.newEvent(4)
		first := f.hold(t, alice, eventID, []string{ids[0], ids[1]}, newID())
		f.clock.advance(3 * time.Minute)
		second := f.hold(t, alice, eventID, []string{ids[1], ids[2]}, newID())
		if !second.ExpiresAt.Equal(first.ExpiresAt) {
			t.Fatalf("replacement expires_at = %v, want %v", second.ExpiresAt, first.ExpiresAt)
		}
		if s := f.holdStatus(t, first.ID); s != domain.HoldReleased {
			t.Fatalf("replaced status = %s, want RELEASED", s)
		}
		f.wantSeats(t, eventID, []string{ids[0]}, domain.SeatAvailable, "")
		f.wantSeats(t, eventID, []string{ids[1], ids[2]}, domain.SeatHeld, second.ID)

		f.clock.advance(ttl)
		third := f.hold(t, alice, eventID, []string{ids[3]}, newID())
		if !third.ExpiresAt.Equal(f.clock.Now().Add(ttl)) {
			t.Fatalf("after expiry expires_at = %v, want fresh %v", third.ExpiresAt, f.clock.Now().Add(ttl))
		}
		if s := f.holdStatus(t, second.ID); s != domain.HoldExpired {
			t.Fatalf("expired predecessor status = %s, want EXPIRED", s)
		}
		f.wantSeats(t, eventID, []string{ids[1], ids[2]}, domain.SeatAvailable, "")
		f.assertConsistent(t, eventID)
	})

	t.Run("ConflictKeepsOldHold", func(t *testing.T) {
		eventID, ids := f.newEvent(4)
		a := f.hold(t, alice, eventID, []string{ids[0], ids[1]}, newID())
		b := f.hold(t, bob, eventID, []string{ids[3]}, newID())
		_, err := f.svc.Hold(f.ctx, bob, eventID, []string{ids[2], ids[1], ids[0]}, newID())
		de := asDomainErr(t, err, domainerr.KindConflict)
		got, _ := de.Details["unavailableSeatIds"].([]string)
		if !slices.Equal(got, []string{ids[0], ids[1]}) {
			t.Fatalf("unavailableSeatIds = %v", de.Details)
		}
		f.wantSeats(t, eventID, []string{ids[3]}, domain.SeatHeld, b.ID)
		f.wantSeats(t, eventID, []string{ids[0], ids[1]}, domain.SeatHeld, a.ID)
		f.wantSeats(t, eventID, []string{ids[2]}, domain.SeatAvailable, "")

		_, err = f.svc.Hold(f.ctx, bob, eventID, []string{newID()}, newID())
		wantKind(t, err, domainerr.KindValidation)
	})

	t.Run("NonOwnerReleaseIsNotFound", func(t *testing.T) {
		eventID, ids := f.newEvent(2)
		h := f.hold(t, alice, eventID, ids, newID())
		wantKind(t, f.svc.Release(f.ctx, bob, h.ID), domainerr.KindNotFound)
		wantKind(t, f.svc.Release(f.ctx, alice, newID()), domainerr.KindNotFound)
		f.wantSeats(t, eventID, ids, domain.SeatHeld, h.ID)
		if s := f.holdStatus(t, h.ID); s != domain.HoldActive {
			t.Fatalf("status = %s, want ACTIVE", s)
		}
	})

	t.Run("SweeperExpiresAtDeadline", func(t *testing.T) {
		eventID, ids := f.newEvent(3)
		h := f.hold(t, alice, eventID, []string{ids[0], ids[1]}, newID())
		f.clock.advance(ttl - time.Second)
		// Other subtests may leave their own expired holds; none of them is this one.
		if _, err := f.svc.Sweep(f.ctx, 100); err != nil {
			t.Fatal(err)
		}
		if s := f.holdStatus(t, h.ID); s != domain.HoldActive {
			t.Fatalf("swept before deadline: %s", s)
		}
		f.clock.advance(time.Second)
		n, err := f.svc.Sweep(f.ctx, 100)
		if err != nil || n < 1 {
			t.Fatalf("sweep = %d, %v", n, err)
		}
		if s := f.holdStatus(t, h.ID); s != domain.HoldExpired {
			t.Fatalf("status = %s, want EXPIRED", s)
		}
		f.wantSeats(t, eventID, ids, domain.SeatAvailable, "")
		if n, err := f.svc.Sweep(f.ctx, 100); err != nil || n != 0 {
			t.Fatalf("second sweep = %d, %v", n, err)
		}
	})

	// Runs last: it leaves the shared clock off whole seconds.
	t.Run("ReplayMatchesFirstResponseWithSubMicrosecondClock", func(t *testing.T) {
		eventID, ids := f.newEvent(2)
		f.clock.advance(123456789 * time.Nanosecond)
		key := newID()
		first := f.hold(t, alice, eventID, ids, key)
		replay := f.hold(t, alice, eventID, ids, key)
		if !replay.ExpiresAt.Equal(first.ExpiresAt) || !replay.CreatedAt.Equal(first.CreatedAt) {
			t.Fatalf("replay expires_at/created_at = %v/%v, first response %v/%v",
				replay.ExpiresAt, replay.CreatedAt, first.ExpiresAt, first.CreatedAt)
		}
	})
}
