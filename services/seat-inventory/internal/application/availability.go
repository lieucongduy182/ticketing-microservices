package application

import (
	"context"

	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

// Availability lists only the event's HELD and SOLD seats; the layout already lists every seat.
func (s *Service) Availability(ctx context.Context, eventID string) ([]domain.Seat, error) {
	if err := s.ensureMaterialized(ctx, eventID); err != nil {
		return nil, err
	}
	return s.store.Unavailable(ctx, eventID)
}
