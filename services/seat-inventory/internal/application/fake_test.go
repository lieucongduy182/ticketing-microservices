package application_test

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

var errUniqueViolation = errors.New("unique violation")

type seatKey struct{ eventID, seatID string }

type state struct {
	materialized map[string]bool
	seats        map[seatKey]domain.Seat
	holds        map[string]domain.Hold
}

func (s state) clone() state {
	c := state{materialized: map[string]bool{}, seats: map[seatKey]domain.Seat{}, holds: map[string]domain.Hold{}}
	for k, v := range s.materialized {
		c.materialized[k] = v
	}
	for k, v := range s.seats {
		c.seats[k] = v
	}
	for k, v := range s.holds {
		v.SeatIDs = slices.Clone(v.SeatIDs)
		c.holds[k] = v
	}
	return c
}

// fakeStore mirrors the Store contract in memory: InTx works on a copy and commits it only when fn
// succeeds, so rollback is real.
type fakeStore struct {
	mu sync.Mutex
	st state
}

func newFakeStore() *fakeStore {
	return &fakeStore{st: state{}.clone()}
}

func (f *fakeStore) InTx(_ context.Context, fn func(application.Tx) error) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	work := f.st.clone()
	if err := fn(&fakeTx{st: work}); err != nil {
		return err
	}
	f.st = work
	return nil
}

func (f *fakeStore) IsMaterialized(_ context.Context, eventID string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.st.materialized[eventID], nil
}

func (f *fakeStore) Materialize(_ context.Context, eventID string, seats []domain.Seat) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range seats {
		k := seatKey{eventID, s.ID}
		if _, ok := f.st.seats[k]; !ok {
			f.st.seats[k] = domain.Seat{ID: s.ID, SectionID: s.SectionID, Status: domain.SeatAvailable}
		}
	}
	f.st.materialized[eventID] = true
	return nil
}

func (f *fakeStore) Unavailable(_ context.Context, eventID string) ([]domain.Seat, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []domain.Seat
	for k, s := range f.st.seats {
		if k.eventID == eventID && s.Status != domain.SeatAvailable {
			out = append(out, s)
		}
	}
	sortSeats(out)
	return out, nil
}

func (f *fakeStore) seat(eventID, seatID string) domain.Seat {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.st.seats[seatKey{eventID, seatID}]
}

func (f *fakeStore) hold(id string) domain.Hold {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.st.holds[id]
}

type fakeTx struct{ st state }

func copyHold(h domain.Hold) *domain.Hold {
	h.SeatIDs = slices.Clone(h.SeatIDs)
	return &h
}

func (t *fakeTx) HoldByKey(userID, key string) (*domain.Hold, error) {
	for _, h := range t.st.holds {
		if h.UserID == userID && h.IdempotencyKey == key {
			return copyHold(h), nil
		}
	}
	return nil, nil
}

func (t *fakeTx) LockLiveOrActiveHold(eventID, userID string) (*domain.Hold, error) {
	for _, h := range t.st.holds {
		if h.EventID == eventID && h.UserID == userID && h.Status == domain.HoldActive {
			return copyHold(h), nil
		}
	}
	return nil, nil
}

func (t *fakeTx) LockHold(holdID string) (*domain.Hold, error) {
	h, ok := t.st.holds[holdID]
	if !ok {
		return nil, nil
	}
	return copyHold(h), nil
}

func (t *fakeTx) LockExpired(now time.Time, limit int) ([]domain.Hold, error) {
	var out []domain.Hold
	for _, h := range t.st.holds {
		if h.Status == domain.HoldActive && !h.ExpiresAt.After(now) {
			out = append(out, *copyHold(h))
		}
	}
	slices.SortFunc(out, func(a, b domain.Hold) int { return a.ExpiresAt.Compare(b.ExpiresAt) })
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (t *fakeTx) LockSeats(eventID string, sortedIDs []string) ([]domain.Seat, error) {
	var out []domain.Seat
	for _, id := range sortedIDs {
		if s, ok := t.st.seats[seatKey{eventID, id}]; ok {
			out = append(out, s)
		}
	}
	sortSeats(out)
	return out, nil
}

func (t *fakeTx) FreeSeats(holdID string) error {
	for k, s := range t.st.seats {
		if s.HoldID == holdID && s.Status == domain.SeatHeld {
			s.Status, s.HoldID = domain.SeatAvailable, ""
			t.st.seats[k] = s
		}
	}
	return nil
}

func (t *fakeTx) SetHoldStatus(holdID string, s domain.HoldStatus) error {
	h, ok := t.st.holds[holdID]
	if !ok {
		return fmt.Errorf("hold %s missing", holdID)
	}
	h.Status = s
	t.st.holds[holdID] = h
	return nil
}

func (t *fakeTx) TakeSeats(eventID, holdID string, seatIDs []string) error {
	for _, id := range seatIDs {
		k := seatKey{eventID, id}
		s, ok := t.st.seats[k]
		if !ok {
			return fmt.Errorf("seat %s missing", id)
		}
		s.Status, s.HoldID = domain.SeatHeld, holdID
		t.st.seats[k] = s
	}
	return nil
}

func (t *fakeTx) InsertHold(h domain.Hold) error {
	for _, o := range t.st.holds {
		if o.UserID == h.UserID && o.IdempotencyKey == h.IdempotencyKey {
			return errUniqueViolation
		}
		if h.Status == domain.HoldActive && o.Status == domain.HoldActive && o.EventID == h.EventID && o.UserID == h.UserID {
			return errUniqueViolation
		}
	}
	t.st.holds[h.ID] = *copyHold(h)
	return nil
}

func sortSeats(s []domain.Seat) {
	slices.SortFunc(s, func(a, b domain.Seat) int { return cmp.Compare(a.ID, b.ID) })
}

type fakeLayout struct {
	mu    sync.Mutex
	calls int
	seats map[string][]domain.Seat
	err   error
}

func (l *fakeLayout) Seats(_ context.Context, eventID string) ([]domain.Seat, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.calls++
	if l.err != nil {
		return nil, l.err
	}
	return slices.Clone(l.seats[eventID]), nil
}

type fakeClock struct{ now time.Time }

func (c *fakeClock) Now() time.Time          { return c.now }
func (c *fakeClock) advance(d time.Duration) { c.now = c.now.Add(d) }

type seqIDs struct{ n int }

func (s *seqIDs) NewID() string {
	s.n++
	return fmt.Sprintf("hold-%02d", s.n)
}
