package application_test

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

const (
	evA   = "event-a"
	evB   = "event-b"
	alice = "alice"
	bob   = "bob"
)

var t0 = time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)

type fixture struct {
	svc    *application.Service
	store  *fakeStore
	layout *fakeLayout
	clock  *fakeClock
	ctx    context.Context
}

// Both events use the same seat IDs so a store that ignores event_id would be caught.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	seats := func(section string) []domain.Seat {
		var out []domain.Seat
		for i := 1; i <= 8; i++ {
			out = append(out, domain.Seat{ID: fmt.Sprintf("s%d", i), SectionID: section})
		}
		return out
	}
	f := &fixture{
		store:  newFakeStore(),
		layout: &fakeLayout{seats: map[string][]domain.Seat{evA: seats("A"), evB: seats("B")}},
		clock:  &fakeClock{now: t0},
		ctx:    context.Background(),
	}
	f.svc = application.NewService(f.store, f.layout, f.clock, &seqIDs{}, domain.Policy{Cap: 6, TTL: 10 * time.Minute})
	return f
}

func (f *fixture) hold(t *testing.T, user string, seats []string, key string) domain.Hold {
	t.Helper()
	h, err := f.svc.Hold(f.ctx, user, evA, seats, key)
	if err != nil {
		t.Fatalf("hold %v: %v", seats, err)
	}
	return h
}

func asDomainErr(t *testing.T, err error, kind domainerr.Kind) *domainerr.Error {
	t.Helper()
	var de *domainerr.Error
	if !errors.As(err, &de) {
		t.Fatalf("want *domainerr.Error, got %v", err)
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

func (f *fixture) wantSeat(t *testing.T, seatID string, status domain.SeatStatus, holdID string) {
	t.Helper()
	s := f.store.seat(evA, seatID)
	if s.Status != status || s.HoldID != holdID {
		t.Fatalf("seat %s: want %s/%q, got %s/%q", seatID, status, holdID, s.Status, s.HoldID)
	}
}

func TestHold_IdempotentRetryReturnsSameHold(t *testing.T) {
	f := newFixture(t)
	first := f.hold(t, alice, []string{"s2", "s1"}, "k1")
	if first.TTLSeconds(f.clock.Now()) != 600 {
		t.Fatalf("ttl: %d", first.TTLSeconds(f.clock.Now()))
	}

	f.clock.advance(90 * time.Second)
	again := f.hold(t, alice, []string{"s1", "s2"}, "k1")
	if again.ID != first.ID || !again.ExpiresAt.Equal(first.ExpiresAt) {
		t.Fatalf("want same hold %s, got %s", first.ID, again.ID)
	}
	if got := again.TTLSeconds(f.clock.Now()); got != 510 {
		t.Fatalf("ttl recomputed: want 510, got %d", got)
	}
}

func TestHold_RetryAfterReplaceIsConflict(t *testing.T) {
	f := newFixture(t)
	f.hold(t, alice, []string{"s1"}, "k1")
	f.hold(t, alice, []string{"s2"}, "k2")

	_, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1"}, "k1")
	de := asDomainErr(t, err, domainerr.KindConflict)
	if de.Message != "Hold is no longer active" || de.Details["holdStatus"] != "RELEASED" {
		t.Fatalf("got %q %v", de.Message, de.Details)
	}
}

func TestHold_KeyReusedDifferentSeats(t *testing.T) {
	f := newFixture(t)
	f.hold(t, alice, []string{"s1"}, "k1")

	_, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1", "s2"}, "k1")
	de := asDomainErr(t, err, domainerr.KindValidation)
	if de.Message != "Idempotency key reused with a different request" {
		t.Fatalf("got %q", de.Message)
	}

	_, err = f.svc.Hold(f.ctx, alice, evB, []string{"s1"}, "k1")
	wantKind(t, err, domainerr.KindValidation)
}

func TestHold_ReplacementKeepsDeadline(t *testing.T) {
	f := newFixture(t)
	old := f.hold(t, alice, []string{"s1", "s2"}, "k1")

	f.clock.advance(4 * time.Minute)
	repl := f.hold(t, alice, []string{"s2", "s3"}, "k2")

	if !repl.ExpiresAt.Equal(t0.Add(10 * time.Minute)) {
		t.Fatalf("want inherited deadline, got %v", repl.ExpiresAt)
	}
	if f.store.hold(old.ID).Status != domain.HoldReleased {
		t.Fatalf("old hold: %s", f.store.hold(old.ID).Status)
	}
	f.wantSeat(t, "s1", domain.SeatAvailable, "")
	f.wantSeat(t, "s2", domain.SeatHeld, repl.ID)
	f.wantSeat(t, "s3", domain.SeatHeld, repl.ID)
}

func TestHold_FreshTTLAfterRelease(t *testing.T) {
	f := newFixture(t)
	old := f.hold(t, alice, []string{"s1"}, "k1")
	f.clock.advance(4 * time.Minute)
	if err := f.svc.Release(f.ctx, alice, old.ID); err != nil {
		t.Fatal(err)
	}

	h := f.hold(t, alice, []string{"s1"}, "k2")
	if !h.ExpiresAt.Equal(f.clock.Now().Add(10 * time.Minute)) {
		t.Fatalf("want fresh TTL, got %v", h.ExpiresAt)
	}
}

func TestHold_ConflictKeepsOldHold(t *testing.T) {
	f := newFixture(t)
	old := f.hold(t, alice, []string{"s1", "s2"}, "k1")
	theirs := f.hold(t, bob, []string{"s5"}, "b1")

	_, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1", "s5"}, "k2")
	de := asDomainErr(t, err, domainerr.KindConflict)
	if !reflect.DeepEqual(de.Details["unavailableSeatIds"], []string{"s5"}) {
		t.Fatalf("details: %v", de.Details)
	}

	if f.store.hold(old.ID).Status != domain.HoldActive {
		t.Fatalf("old hold: %s", f.store.hold(old.ID).Status)
	}
	f.wantSeat(t, "s1", domain.SeatHeld, old.ID)
	f.wantSeat(t, "s2", domain.SeatHeld, old.ID)
	f.wantSeat(t, "s5", domain.SeatHeld, theirs.ID)
}

func TestHold_ExpiredUnsweptPredecessorGetsFreshTTL(t *testing.T) {
	f := newFixture(t)
	old := f.hold(t, alice, []string{"s1", "s2"}, "k1")
	f.clock.advance(11 * time.Minute)

	h := f.hold(t, alice, []string{"s2", "s3"}, "k2")
	if !h.ExpiresAt.Equal(f.clock.Now().Add(10 * time.Minute)) {
		t.Fatalf("want fresh TTL, got %v", h.ExpiresAt)
	}
	if f.store.hold(old.ID).Status != domain.HoldExpired {
		t.Fatalf("old hold: %s", f.store.hold(old.ID).Status)
	}
	f.wantSeat(t, "s1", domain.SeatAvailable, "")
	f.wantSeat(t, "s2", domain.SeatHeld, h.ID)

	_, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1", "s2"}, "k1")
	de := asDomainErr(t, err, domainerr.KindConflict)
	if de.Details["holdStatus"] != "EXPIRED" {
		t.Fatalf("details: %v", de.Details)
	}
}

func TestRelease_NonOwnerNotFound(t *testing.T) {
	f := newFixture(t)
	h := f.hold(t, alice, []string{"s1"}, "k1")

	wantKind(t, f.svc.Release(f.ctx, bob, h.ID), domainerr.KindNotFound)
	wantKind(t, f.svc.Release(f.ctx, bob, "no-such-hold"), domainerr.KindNotFound)
	f.wantSeat(t, "s1", domain.SeatHeld, h.ID)
}

func TestRelease_Idempotent(t *testing.T) {
	f := newFixture(t)
	h := f.hold(t, alice, []string{"s1"}, "k1")

	for range 2 {
		if err := f.svc.Release(f.ctx, alice, h.ID); err != nil {
			t.Fatal(err)
		}
	}
	if f.store.hold(h.ID).Status != domain.HoldReleased {
		t.Fatalf("status: %s", f.store.hold(h.ID).Status)
	}
	f.wantSeat(t, "s1", domain.SeatAvailable, "")
}

func TestMyHold_ExpiredIsNotFound(t *testing.T) {
	f := newFixture(t)
	h := f.hold(t, alice, []string{"s1"}, "k1")

	got, err := f.svc.MyHold(f.ctx, alice, evA)
	if err != nil || got.ID != h.ID {
		t.Fatalf("got %v %v", got.ID, err)
	}
	_, err = f.svc.MyHold(f.ctx, bob, evA)
	wantKind(t, err, domainerr.KindNotFound)

	f.clock.advance(10 * time.Minute)
	_, err = f.svc.MyHold(f.ctx, alice, evA)
	de := asDomainErr(t, err, domainerr.KindNotFound)
	if de.Message != "No active hold" {
		t.Fatalf("got %q", de.Message)
	}
}

func TestSweep_ExpiresAndFrees(t *testing.T) {
	f := newFixture(t)
	a := f.hold(t, alice, []string{"s1", "s2"}, "k1")
	f.clock.advance(5 * time.Minute)
	b := f.hold(t, bob, []string{"s3"}, "b1")
	f.clock.advance(5 * time.Minute)

	n, err := f.svc.Sweep(f.ctx, 100)
	if err != nil || n != 1 {
		t.Fatalf("sweep: %d %v", n, err)
	}
	if f.store.hold(a.ID).Status != domain.HoldExpired {
		t.Fatalf("a: %s", f.store.hold(a.ID).Status)
	}
	f.wantSeat(t, "s1", domain.SeatAvailable, "")
	f.wantSeat(t, "s2", domain.SeatAvailable, "")
	f.wantSeat(t, "s3", domain.SeatHeld, b.ID)

	unavailable, err := f.svc.Availability(f.ctx, evA)
	if err != nil {
		t.Fatal(err)
	}
	want := []domain.Seat{{ID: "s3", SectionID: "A", Status: domain.SeatHeld, HoldID: b.ID}}
	if !reflect.DeepEqual(unavailable, want) {
		t.Fatalf("availability: %+v", unavailable)
	}
}

func TestHold_MaterializesOnce(t *testing.T) {
	f := newFixture(t)
	f.hold(t, alice, []string{"s1"}, "k1")
	f.hold(t, bob, []string{"s2"}, "b1")

	if f.layout.calls != 1 {
		t.Fatalf("layout fetched %d times", f.layout.calls)
	}
	if s := f.store.seat(evB, "s1"); s.ID != "" {
		t.Fatalf("event B materialized as a side effect: %+v", s)
	}
}

func TestHold_InvalidRequestSkipsCatalog(t *testing.T) {
	f := newFixture(t)
	_, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1", "s2", "s3", "s4", "s5", "s6", "s7"}, "k1")
	wantKind(t, err, domainerr.KindValidation)
	if f.layout.calls != 0 {
		t.Fatalf("layout fetched %d times for an over-cap request", f.layout.calls)
	}
}

func TestHold_CatalogUnavailable(t *testing.T) {
	f := newFixture(t)
	f.layout.err = fmt.Errorf("catalog: %w", domainerr.ErrUpstreamUnavailable)

	_, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1"}, "k1")
	if !errors.Is(err, domainerr.ErrUpstreamUnavailable) {
		t.Fatalf("want ErrUpstreamUnavailable, got %v", err)
	}
	if _, err := f.svc.Availability(f.ctx, evA); !errors.Is(err, domainerr.ErrUpstreamUnavailable) {
		t.Fatalf("availability: want ErrUpstreamUnavailable, got %v", err)
	}
}

func TestRunSweeper_StopsOnCancel(t *testing.T) {
	f := newFixture(t)
	f.hold(t, alice, []string{"s1"}, "k1")
	f.clock.advance(11 * time.Minute)

	ctx, cancel := context.WithCancel(f.ctx)
	done := make(chan struct{})
	go func() {
		f.svc.RunSweeper(ctx, time.Millisecond, 10, slog.New(slog.DiscardHandler))
		close(done)
	}()
	deadline := time.After(2 * time.Second)
	for f.store.seat(evA, "s1").Status != domain.SeatAvailable {
		select {
		case <-deadline:
			t.Fatal("sweeper never freed the seat")
		case <-time.After(time.Millisecond):
		}
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("RunSweeper did not return after cancel")
	}
}

func TestHold_ConcurrentSameKeyReturnsSameHold(t *testing.T) {
	f := newFixture(t)
	f.hold(t, bob, []string{"s8"}, "b1") // materialize before the race

	f.store.beforeLockSeats = rendezvous(2, 100*time.Millisecond)

	type result struct {
		h   domain.Hold
		err error
	}
	results := make(chan result, 2)
	for range 2 {
		go func() {
			h, err := f.svc.Hold(f.ctx, alice, evA, []string{"s1", "s2"}, "k1")
			results <- result{h, err}
		}()
	}
	a, b := <-results, <-results
	if a.err != nil || b.err != nil {
		t.Fatalf("errors: %v / %v", a.err, b.err)
	}
	if a.h.ID != b.h.ID {
		t.Fatalf("want same hold, got %s and %s", a.h.ID, b.h.ID)
	}
	active := 0
	for _, h := range f.store.holds() {
		if h.UserID == alice && h.Status == domain.HoldActive {
			active++
		}
	}
	if active != 1 {
		t.Fatalf("want 1 ACTIVE hold, got %d", active)
	}
}

// Without the per-(event,user) lock both requests read "no old hold" before either commits, and the
// later one then finds its own seats taken by the earlier one.
func TestHold_ConcurrentSameUserOverlappingSeatsReplaces(t *testing.T) {
	f := newFixture(t)
	f.hold(t, bob, []string{"s8"}, "b1") // materialize before the race

	f.store.beforeLockSeats = rendezvous(2, 100*time.Millisecond)

	requests := [][]string{{"s1", "s2"}, {"s2", "s3"}}
	holds := make([]domain.Hold, 2)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i, seats := range requests {
		wg.Go(func() { holds[i], errs[i] = f.svc.Hold(f.ctx, alice, evA, seats, fmt.Sprintf("k%d", i)) })
	}
	wg.Wait()
	if errs[0] != nil || errs[1] != nil {
		t.Fatalf("errors: %v / %v", errs[0], errs[1])
	}
	survivor, replaced := f.store.hold(holds[0].ID), f.store.hold(holds[1].ID)
	if survivor.Status != domain.HoldActive {
		survivor, replaced = replaced, survivor
	}
	if survivor.Status != domain.HoldActive || replaced.Status != domain.HoldReleased {
		t.Fatalf("want one ACTIVE and one RELEASED, got %s and %s", survivor.Status, replaced.Status)
	}
	if !survivor.ExpiresAt.Equal(replaced.ExpiresAt) {
		t.Fatalf("survivor deadline %v, want inherited %v", survivor.ExpiresAt, replaced.ExpiresAt)
	}
	for _, s := range []string{"s1", "s2", "s3"} {
		want, holdID := domain.SeatAvailable, ""
		if slices.Contains(survivor.SeatIDs, s) {
			want, holdID = domain.SeatHeld, survivor.ID
		}
		f.wantSeat(t, s, want, holdID)
	}
}

// rendezvous lets the first n callers wait for each other, at most wait long: a caller blocked
// elsewhere (correctly queued on a lock) must not hang the test.
func rendezvous(n int, wait time.Duration) func() {
	var mu sync.Mutex
	arrived := 0
	all := make(chan struct{})
	return func() {
		mu.Lock()
		arrived++
		mine := arrived
		if arrived == n {
			close(all)
		}
		mu.Unlock()
		if mine > n {
			return
		}
		select {
		case <-all:
		case <-time.After(wait):
		}
	}
}

// within fails the test if fn has not returned in time, so a deadlock fails fast instead of hanging.
func within(t *testing.T, d time.Duration, what string, fn func()) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		fn()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(d):
		t.Fatalf("%s: still blocked after %v (deadlock?)", what, d)
	}
}

func TestRelease_ConcurrentWithHoldNoDeadlock(t *testing.T) {
	for i := range 20 {
		f := newFixture(t)
		h := f.hold(t, alice, []string{"s1", "s2"}, "k1")
		f.store.afterFirstSeatLock = rendezvous(2, 20*time.Millisecond)

		var releaseErr, holdErr error
		within(t, 2*time.Second, fmt.Sprintf("iteration %d", i), func() {
			var wg sync.WaitGroup
			wg.Go(func() { releaseErr = f.svc.Release(f.ctx, alice, h.ID) })
			wg.Go(func() { _, holdErr = f.svc.Hold(f.ctx, bob, evA, []string{"s1", "s2"}, "b1") })
			wg.Wait()
		})
		if releaseErr != nil {
			t.Fatalf("release: %v", releaseErr)
		}
		if holdErr != nil {
			wantKind(t, holdErr, domainerr.KindConflict)
		}
	}
}

// lockHoldInTx holds a hold row lock in an open transaction until the returned func is called.
func lockHoldInTx(t *testing.T, f *fixture, holdID string) (unlock func()) {
	t.Helper()
	locked, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		_ = f.store.InTx(f.ctx, func(tx application.Tx) error {
			if _, err := tx.LockHold(holdID); err != nil {
				return err
			}
			close(locked)
			<-release
			return nil
		})
	}()
	<-locked
	return func() {
		close(release)
		<-done
	}
}

func TestSweep_SkipsLockedHold(t *testing.T) {
	f := newFixture(t)
	h := f.hold(t, alice, []string{"s1"}, "k1")
	f.clock.advance(11 * time.Minute)
	unlock := lockHoldInTx(t, f, h.ID)

	within(t, time.Second, "sweep", func() {
		n, err := f.svc.Sweep(f.ctx, 100)
		if err != nil || n != 0 {
			t.Errorf("sweep while locked: %d %v", n, err)
		}
	})
	unlock()

	n, err := f.svc.Sweep(f.ctx, 100)
	if err != nil || n != 1 {
		t.Fatalf("sweep after unlock: %d %v", n, err)
	}
	f.wantSeat(t, "s1", domain.SeatAvailable, "")
}

func TestMyHold_DoesNotBlockOnLockedHold(t *testing.T) {
	f := newFixture(t)
	h := f.hold(t, alice, []string{"s1"}, "k1")
	unlock := lockHoldInTx(t, f, h.ID)
	defer unlock()

	within(t, time.Second, "my hold", func() {
		got, err := f.svc.MyHold(f.ctx, alice, evA)
		if err != nil || got.ID != h.ID {
			t.Errorf("got %q %v", got.ID, err)
		}
	})
}
