// Package grpcserver implements the InventoryService gRPC API over the application service.
package grpcserver

import (
	"github.com/google/uuid"

	inventoryv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/inventory/v1"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

const (
	// expiresAtLayout is RFC 3339 with milliseconds and an offset.
	expiresAtLayout = "2006-01-02T15:04:05.000Z07:00"
	maxKeyLen       = 100
)

// canonicalID lowercases a UUID so 'ABC…' and 'abc…' address the same seat.
func canonicalID(field, raw string) (string, error) {
	id, err := uuid.Parse(raw)
	if err != nil {
		return "", domainerr.Validation("Invalid id", map[string]any{"field": field})
	}
	return id.String(), nil
}

func canonicalIDs(field string, raw []string) ([]string, error) {
	out := make([]string, len(raw))
	for i, r := range raw {
		id, err := canonicalID(field, r)
		if err != nil {
			return nil, err
		}
		out[i] = id
	}
	return out, nil
}

func validateKey(key string) error {
	if key == "" || len(key) > maxKeyLen {
		return domainerr.Validation("Invalid idempotency key", map[string]any{"field": "idempotency_key"})
	}
	return nil
}

func toProtoHold(h domain.Hold, clock application.Clock) *inventoryv1.Hold {
	return &inventoryv1.Hold{
		Id:         h.ID,
		EventId:    h.EventID,
		SeatIds:    h.SeatIDs,
		ExpiresAt:  h.ExpiresAt.UTC().Format(expiresAtLayout),
		TtlSeconds: h.TTLSeconds(clock.Now()),
	}
}

func toProtoSeatStatus(s domain.SeatStatus) inventoryv1.SeatStatus {
	switch s {
	case domain.SeatHeld:
		return inventoryv1.SeatStatus_SEAT_STATUS_HELD
	case domain.SeatSold:
		return inventoryv1.SeatStatus_SEAT_STATUS_SOLD
	}
	return inventoryv1.SeatStatus_SEAT_STATUS_UNSPECIFIED
}
