// Package application holds the seat-hold use cases; the arbiter's correctness rests on the Store contract below.
package application

import (
	"context"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

// Store is the seat-hold arbiter's persistence. Phase 8 swaps the Postgres adapter for Redis behind it.
type Store interface {
	// InTx runs fn in one READ COMMITTED transaction, committing when fn returns nil and rolling back
	// on any error. It retries once, running fn again from scratch, only on a deadlock (40P01), a
	// serialization failure (40001), or a unique violation (23505) on the one-ACTIVE-hold-per-
	// (event,user) index or on (user_id, idempotency_key); on retry HoldByKey finds the winner.
	// Domain errors are never retried. fn's error is returned as is or %w-wrapped, so errors.As still
	// finds a *domainerr.Error.
	InTx(ctx context.Context, fn func(Tx) error) error
	IsMaterialized(ctx context.Context, eventID string) (bool, error)
	// Materialize inserts every seat as AVAILABLE (ignoring the input Status and HoldID) and the
	// event's marker row, in one transaction with ON CONFLICT DO NOTHING, so concurrent first calls
	// both succeed and leave one copy.
	Materialize(ctx context.Context, eventID string, seats []domain.Seat) error
	// Unavailable returns the event's seats that are not AVAILABLE, sorted by seat ID.
	Unavailable(ctx context.Context, eventID string) ([]domain.Seat, error)
}

// Tx is one transaction opened by Store.InTx; every method uses the context InTx captured.
// Lock order is user lock (Hold only), then hold rows, then seat rows with LockSeats in
// (event_id, seat_id) order, and only then seat writes, so concurrent requests on overlapping seats
// queue instead of deadlocking.
// Hold lookups that find nothing return (nil, nil).
// Returned holds carry SeatIDs sorted, because Hold.SameRequest compares them in order.
type Tx interface {
	// LockUser takes a per-(event,user) lock held until the transaction ends. Hold takes it as its
	// first statement, so a user's concurrent Holds run one after another and the later one reads the
	// earlier one's committed hold and replaces it. Release and Sweep never take it, which keeps the
	// lock order acyclic.
	LockUser(eventID, userID string) error
	// HoldByKey reads the user's hold with this idempotency key in any status, without locking.
	HoldByKey(userID, key string) (*domain.Hold, error)
	// ActiveHold reads the user's ACTIVE hold for the event without locking, whether or not its
	// deadline has passed.
	ActiveHold(eventID, userID string) (*domain.Hold, error)
	// LockLiveOrActiveHold locks (FOR UPDATE) the user's ACTIVE hold for the event, whether or not its
	// deadline has passed: an unswept expired hold still owns its seats and must be replaced. If the
	// row stops being ACTIVE while waiting for the lock (Release or Sweep ended it) it returns nil, as
	// `WHERE status='ACTIVE' FOR UPDATE` re-checks the row. It cannot see a hold inserted by a
	// transaction still in flight; LockUser is what orders a user's concurrent Holds.
	LockLiveOrActiveHold(eventID, userID string) (*domain.Hold, error)
	// LockHold locks (FOR UPDATE) a hold by ID in any status.
	LockHold(holdID string) (*domain.Hold, error)
	// LockExpired locks up to limit ACTIVE holds with expires_at <= now (the complement of Hold.Live),
	// ORDER BY expires_at, FOR UPDATE SKIP LOCKED so several sweepers and live requests don't block.
	LockExpired(now time.Time, limit int) ([]domain.Hold, error)
	// LockSeats locks (FOR UPDATE, ORDER BY seat_id) the rows of sortedIDs that exist in this event and
	// returns them sorted. IDs unknown to the event are omitted, so domain.Decide reports them.
	LockSeats(eventID string, sortedIDs []string) ([]domain.Seat, error)
	// FreeSeats sets seats back to AVAILABLE only WHERE hold_id = holdID AND status = 'HELD' (fencing),
	// so a stale hold can never free seats another hold has since taken. Callers lock those seats with
	// LockSeats first: the UPDATE would otherwise lock rows in scan order and could deadlock.
	FreeSeats(holdID string) error
	SetHoldStatus(holdID string, s domain.HoldStatus) error
	// TakeSeats marks the seats HELD by holdID. Callers lock them with LockSeats first.
	TakeSeats(eventID, holdID string, seatIDs []string) error
	// InsertHold enforces unique (user_id, idempotency_key) and one ACTIVE hold per (event_id, user_id).
	// Timestamps are kept to the microsecond; Hold truncates its clock reading to match.
	InsertHold(h domain.Hold) error
}

// LayoutSource supplies an event's seats for materialization. It returns a NotFound domain error for
// a missing or draft event, or an error wrapping domainerr.ErrUpstreamUnavailable when it can't answer.
type LayoutSource interface {
	Seats(ctx context.Context, eventID string) ([]domain.Seat, error)
}

type Clock interface {
	Now() time.Time
}

// IDs generates UUIDv7 strings.
type IDs interface {
	NewID() string
}
