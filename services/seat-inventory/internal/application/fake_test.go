package application_test

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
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

// fakeStore mirrors the Store contract in memory, closely enough for concurrency tests: row locks are
// held until the transaction ends, each statement reads the latest committed state plus the
// transaction's own writes (READ COMMITTED), writes apply only on commit, and InTx retries a unique
// violation once.
type fakeStore struct {
	mu       sync.Mutex
	st       state
	rowLocks map[string]*sync.Mutex
	// Test hooks that line up concurrent transactions: just before LockSeats, and just after a
	// transaction takes its first seat lock.
	beforeLockSeats    func()
	afterFirstSeatLock func()
}

func newFakeStore() *fakeStore {
	return &fakeStore{st: state{}.clone(), rowLocks: map[string]*sync.Mutex{}}
}

func (f *fakeStore) InTx(_ context.Context, fn func(application.Tx) error) error {
	err := f.attempt(fn)
	if errors.Is(err, errUniqueViolation) {
		err = f.attempt(fn)
	}
	return err
}

func (f *fakeStore) attempt(fn func(application.Tx) error) error {
	tx := &fakeTx{f: f, locked: map[string]bool{}}
	defer tx.unlockAll()
	if err := fn(tx); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	next := f.st.clone()
	for _, op := range tx.ops {
		if err := op(&next); err != nil {
			return err
		}
	}
	f.st = next
	return nil
}

func (f *fakeStore) rowLock(key string) *sync.Mutex {
	f.mu.Lock()
	defer f.mu.Unlock()
	m, ok := f.rowLocks[key]
	if !ok {
		m = &sync.Mutex{}
		f.rowLocks[key] = m
	}
	return m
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

func (f *fakeStore) holds() []domain.Hold {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []domain.Hold
	for _, h := range f.st.holds {
		out = append(out, *copyHold(h))
	}
	return out
}

type fakeTx struct {
	f           *fakeStore
	ops         []func(*state) error
	locked      map[string]bool
	held        []*sync.Mutex
	seatsLocked bool
}

// view is what the next statement sees: the latest committed state plus this transaction's writes.
func (t *fakeTx) view() state {
	t.f.mu.Lock()
	v := t.f.st.clone()
	t.f.mu.Unlock()
	for _, op := range t.ops {
		_ = op(&v)
	}
	return v
}

func (t *fakeTx) write(op func(*state) error) error {
	v := t.view()
	if err := op(&v); err != nil {
		return err
	}
	t.ops = append(t.ops, op)
	return nil
}

func (t *fakeTx) lock(key string) {
	if t.locked[key] {
		return
	}
	m := t.f.rowLock(key)
	m.Lock()
	t.locked[key] = true
	t.held = append(t.held, m)
}

func (t *fakeTx) tryLock(key string) bool {
	if t.locked[key] {
		return true
	}
	m := t.f.rowLock(key)
	if !m.TryLock() {
		return false
	}
	t.locked[key] = true
	t.held = append(t.held, m)
	return true
}

func (t *fakeTx) unlockAll() {
	for _, m := range t.held {
		m.Unlock()
	}
}

func (t *fakeTx) lockSeat(eventID, seatID string) {
	t.lock("seat:" + eventID + "/" + seatID)
	if !t.seatsLocked {
		t.seatsLocked = true
		if t.f.afterFirstSeatLock != nil {
			t.f.afterFirstSeatLock()
		}
	}
}

func holdKey(id string) string { return "hold:" + id }

func copyHold(h domain.Hold) *domain.Hold {
	h.SeatIDs = slices.Clone(h.SeatIDs)
	return &h
}

func (t *fakeTx) LockUser(eventID, userID string) error {
	t.lock("user:" + eventID + "/" + userID)
	return nil
}

func (t *fakeTx) HoldByKey(userID, key string) (*domain.Hold, error) {
	for _, h := range t.view().holds {
		if h.UserID == userID && h.IdempotencyKey == key {
			return copyHold(h), nil
		}
	}
	return nil, nil
}

func (t *fakeTx) ActiveHold(eventID, userID string) (*domain.Hold, error) {
	for _, h := range t.view().holds {
		if h.EventID == eventID && h.UserID == userID && h.Status == domain.HoldActive {
			return copyHold(h), nil
		}
	}
	return nil, nil
}

// LockLiveOrActiveHold re-checks the row after waiting for its lock, as Postgres does for FOR UPDATE.
func (t *fakeTx) LockLiveOrActiveHold(eventID, userID string) (*domain.Hold, error) {
	for _, h := range t.view().holds {
		if h.EventID == eventID && h.UserID == userID && h.Status == domain.HoldActive {
			t.lock(holdKey(h.ID))
			cur := t.view().holds[h.ID]
			if cur.Status != domain.HoldActive {
				return nil, nil
			}
			return copyHold(cur), nil
		}
	}
	return nil, nil
}

func (t *fakeTx) LockHold(holdID string) (*domain.Hold, error) {
	t.lock(holdKey(holdID))
	h, ok := t.view().holds[holdID]
	if !ok {
		return nil, nil
	}
	return copyHold(h), nil
}

func (t *fakeTx) LockExpired(now time.Time, limit int) ([]domain.Hold, error) {
	expired := func(h domain.Hold) bool { return h.Status == domain.HoldActive && !h.ExpiresAt.After(now) }
	var candidates []domain.Hold
	for _, h := range t.view().holds {
		if expired(h) {
			candidates = append(candidates, h)
		}
	}
	slices.SortFunc(candidates, func(a, b domain.Hold) int { return a.ExpiresAt.Compare(b.ExpiresAt) })
	var out []domain.Hold
	for _, c := range candidates {
		if len(out) == limit {
			break
		}
		if !t.tryLock(holdKey(c.ID)) {
			continue
		}
		if cur := t.view().holds[c.ID]; expired(cur) {
			out = append(out, *copyHold(cur))
		}
	}
	return out, nil
}

func (t *fakeTx) LockSeats(eventID string, sortedIDs []string) ([]domain.Seat, error) {
	if t.f.beforeLockSeats != nil {
		t.f.beforeLockSeats()
	}
	for _, id := range sortedIDs {
		t.lockSeat(eventID, id)
	}
	v := t.view()
	var out []domain.Seat
	for _, id := range sortedIDs {
		if s, ok := v.seats[seatKey{eventID, id}]; ok {
			out = append(out, s)
		}
	}
	sortSeats(out)
	return out, nil
}

// FreeSeats locks the rows it updates in descending seat order, standing in for Postgres's arbitrary
// scan order, so a caller that did not lock them with LockSeats first can deadlock here.
func (t *fakeTx) FreeSeats(holdID string) error {
	var keys []seatKey
	for k, s := range t.view().seats {
		if s.HoldID == holdID && s.Status == domain.SeatHeld {
			keys = append(keys, k)
		}
	}
	slices.SortFunc(keys, func(a, b seatKey) int { return cmp.Compare(b.seatID, a.seatID) })
	for _, k := range keys {
		t.lockSeat(k.eventID, k.seatID)
	}
	return t.write(func(st *state) error {
		for k, s := range st.seats {
			if s.HoldID == holdID && s.Status == domain.SeatHeld {
				s.Status, s.HoldID = domain.SeatAvailable, ""
				st.seats[k] = s
			}
		}
		return nil
	})
}

func (t *fakeTx) SetHoldStatus(holdID string, status domain.HoldStatus) error {
	return t.write(func(st *state) error {
		h, ok := st.holds[holdID]
		if !ok {
			return fmt.Errorf("hold %s missing", holdID)
		}
		h.Status = status
		st.holds[holdID] = h
		return nil
	})
}

func (t *fakeTx) TakeSeats(eventID, holdID string, seatIDs []string) error {
	for _, id := range seatIDs {
		t.lockSeat(eventID, id)
	}
	return t.write(func(st *state) error {
		for _, id := range seatIDs {
			k := seatKey{eventID, id}
			s, ok := st.seats[k]
			if !ok {
				return fmt.Errorf("seat %s missing", id)
			}
			s.Status, s.HoldID = domain.SeatHeld, holdID
			st.seats[k] = s
		}
		return nil
	})
}

func (t *fakeTx) InsertHold(h domain.Hold) error {
	h = *copyHold(h)
	return t.write(func(st *state) error {
		for _, o := range st.holds {
			if o.UserID == h.UserID && o.IdempotencyKey == h.IdempotencyKey {
				return errUniqueViolation
			}
			if h.Status == domain.HoldActive && o.Status == domain.HoldActive && o.EventID == h.EventID && o.UserID == h.UserID {
				return errUniqueViolation
			}
		}
		st.holds[h.ID] = *copyHold(h)
		return nil
	})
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

type seqIDs struct{ n atomic.Int64 }

func (s *seqIDs) NewID() string {
	return fmt.Sprintf("hold-%02d", s.n.Add(1))
}
