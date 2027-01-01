package application

import (
	"context"
	"slices"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

type Service struct {
	store  Store
	layout LayoutSource
	clock  Clock
	ids    IDs
	policy domain.Policy
}

func NewService(store Store, layout LayoutSource, clock Clock, ids IDs, policy domain.Policy) *Service {
	return &Service{store: store, layout: layout, clock: clock, ids: ids, policy: policy}
}

// Hold atomically replaces the user's ACTIVE hold for the event (if any) with a hold on seatIDs.
// On any conflict the transaction rolls back, so the user keeps the seats they already had.
func (s *Service) Hold(ctx context.Context, userID, eventID string, seatIDs []string, key string) (domain.Hold, error) {
	requested, err := s.policy.ValidateRequest(seatIDs)
	if err != nil {
		return domain.Hold{}, err
	}
	if err := s.ensureMaterialized(ctx, eventID); err != nil {
		return domain.Hold{}, err
	}
	// Stored timestamps keep microseconds, so this response must too, or a replay of it would differ.
	now := s.clock.Now().Truncate(time.Microsecond)
	var result domain.Hold
	err = s.store.InTx(ctx, func(tx Tx) error {
		if err := tx.LockUser(eventID, userID); err != nil {
			return err
		}
		old, err := tx.LockLiveOrActiveHold(eventID, userID)
		if err != nil {
			return err
		}
		lockIDs := slices.Clone(requested)
		oldID := ""
		if old != nil {
			oldID = old.ID
			lockIDs = append(lockIDs, old.SeatIDs...)
			slices.Sort(lockIDs)
			lockIDs = slices.Compact(lockIDs)
		}
		locked, err := tx.LockSeats(eventID, lockIDs)
		if err != nil {
			return err
		}
		// The key is looked up only under the locks: LockUser has already made a concurrent retry with
		// the same key wait for the first request to commit, so it sees that hold instead of a conflict.
		prior, err := tx.HoldByKey(userID, key)
		if err != nil {
			return err
		}
		if prior != nil {
			return idempotentReplay(*prior, eventID, requested, now, &result)
		}
		if err := domain.Decide(requested, locked, oldID); err != nil {
			return err
		}
		if old != nil {
			if err := tx.FreeSeats(old.ID); err != nil {
				return err
			}
			if err := tx.SetHoldStatus(old.ID, replacedStatus(*old, now)); err != nil {
				return err
			}
		}

		h := domain.Hold{
			ID:             s.ids.NewID(),
			EventID:        eventID,
			UserID:         userID,
			IdempotencyKey: key,
			SeatIDs:        requested,
			Status:         domain.HoldActive,
			ExpiresAt:      s.policy.Deadline(now, old),
			CreatedAt:      now,
		}
		if err := tx.TakeSeats(eventID, h.ID, requested); err != nil {
			return err
		}
		if err := tx.InsertHold(h); err != nil {
			return err
		}
		result = h
		return nil
	})
	if err != nil {
		return domain.Hold{}, err
	}
	return result, nil
}

// idempotentReplay answers a retried key: a late retry of an old click must never restart a
// countdown for seats the user no longer holds, so a non-live hold is a conflict.
func idempotentReplay(prior domain.Hold, eventID string, requested []string, now time.Time, result *domain.Hold) error {
	if !prior.SameRequest(eventID, requested) {
		return domainerr.Validation("Idempotency key reused with a different request", nil)
	}
	if !prior.Live(now) {
		return domainerr.Conflict("Hold is no longer active", map[string]any{"holdStatus": string(replacedStatus(prior, now))})
	}
	*result = prior
	return nil
}

// replacedStatus reports an ACTIVE hold past its deadline as EXPIRED: the sweeper just hasn't reached it.
func replacedStatus(h domain.Hold, now time.Time) domain.HoldStatus {
	if h.Status == domain.HoldActive {
		if h.Live(now) {
			return domain.HoldReleased
		}
		return domain.HoldExpired
	}
	return h.Status
}

func (s *Service) Release(ctx context.Context, userID, holdID string) error {
	return s.store.InTx(ctx, func(tx Tx) error {
		h, err := tx.LockHold(holdID)
		if err != nil {
			return err
		}
		if h == nil {
			return domainerr.NotFound("Hold not found")
		}
		if err := h.ReleasableBy(userID); err != nil {
			return err
		}
		if h.Status != domain.HoldActive {
			return nil
		}
		if _, err := tx.LockSeats(h.EventID, h.SeatIDs); err != nil {
			return err
		}
		if err := tx.FreeSeats(h.ID); err != nil {
			return err
		}
		return tx.SetHoldStatus(h.ID, domain.HoldReleased)
	})
}

func (s *Service) MyHold(ctx context.Context, userID, eventID string) (domain.Hold, error) {
	now := s.clock.Now()
	var result domain.Hold
	err := s.store.InTx(ctx, func(tx Tx) error {
		h, err := tx.ActiveHold(eventID, userID)
		if err != nil {
			return err
		}
		if h == nil || !h.Live(now) {
			return domainerr.NotFound("No active hold")
		}
		result = *h
		return nil
	})
	if err != nil {
		return domain.Hold{}, err
	}
	return result, nil
}

// ensureMaterialized loads the event's seats on first touch. Concurrent first calls may both fetch;
// Store.Materialize is idempotent, so that is only wasted work.
func (s *Service) ensureMaterialized(ctx context.Context, eventID string) error {
	ok, err := s.store.IsMaterialized(ctx, eventID)
	if err != nil || ok {
		return err
	}
	seats, err := s.layout.Seats(ctx, eventID)
	if err != nil {
		return err
	}
	return s.store.Materialize(ctx, eventID, seats)
}
