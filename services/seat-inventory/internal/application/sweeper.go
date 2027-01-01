package application

import (
	"context"
	"log/slog"
	"maps"
	"slices"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

// Sweep expires one batch of ACTIVE holds past their deadline and frees their seats.
func (s *Service) Sweep(ctx context.Context, limit int) (int, error) {
	now := s.clock.Now()
	var n int
	err := s.store.InTx(ctx, func(tx Tx) error {
		expired, err := tx.LockExpired(now, limit)
		if err != nil {
			return err
		}
		if err := lockSeatsOf(tx, expired); err != nil {
			return err
		}
		for _, h := range expired {
			if err := tx.FreeSeats(h.ID); err != nil {
				return err
			}
			if err := tx.SetHoldStatus(h.ID, domain.HoldExpired); err != nil {
				return err
			}
		}
		n = len(expired)
		return nil
	})
	if err != nil {
		return 0, err
	}
	return n, nil
}

// lockSeatsOf locks the holds' seats in (event_id, seat_id) order, one LockSeats per event, so a
// sweep takes seat locks in the same order as Hold and Release and cannot deadlock against them.
func lockSeatsOf(tx Tx, holds []domain.Hold) error {
	byEvent := map[string][]string{}
	for _, h := range holds {
		byEvent[h.EventID] = append(byEvent[h.EventID], h.SeatIDs...)
	}
	for _, eventID := range slices.Sorted(maps.Keys(byEvent)) {
		ids := byEvent[eventID]
		slices.Sort(ids)
		if _, err := tx.LockSeats(eventID, slices.Compact(ids)); err != nil {
			return err
		}
	}
	return nil
}

// RunSweeper sweeps every interval until ctx is done. A failed sweep is logged and retried on the
// next tick, because one bad batch must not stop expiry for good.
func (s *Service) RunSweeper(ctx context.Context, interval time.Duration, limit int, log *slog.Logger) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if n, err := s.Sweep(ctx, limit); err != nil {
				if ctx.Err() == nil {
					log.Error("sweep failed", "err", err)
				}
			} else if n > 0 {
				log.Info("holds expired", "count", n)
			}
		}
	}
}
