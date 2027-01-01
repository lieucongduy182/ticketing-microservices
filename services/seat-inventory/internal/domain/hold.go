// Package domain holds the pure seat-hold rules; storage and locking live in infrastructure.
package domain

import (
	"fmt"
	"slices"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
)

type SeatStatus string

const (
	SeatAvailable SeatStatus = "AVAILABLE"
	SeatHeld      SeatStatus = "HELD"
	SeatSold      SeatStatus = "SOLD"
)

type HoldStatus string

const (
	HoldActive   HoldStatus = "ACTIVE"
	HoldReleased HoldStatus = "RELEASED"
	HoldExpired  HoldStatus = "EXPIRED"
)

type Seat struct {
	ID        string
	SectionID string
	Status    SeatStatus
	HoldID    string
}

type Hold struct {
	ID             string
	EventID        string
	UserID         string
	IdempotencyKey string
	SeatIDs        []string
	Status         HoldStatus
	ExpiresAt      time.Time
	CreatedAt      time.Time
}

type Policy struct {
	Cap int
	TTL time.Duration
}

// ValidateRequest returns a sorted copy; the sorted order is the lock order used by the store.
func (p Policy) ValidateRequest(seatIDs []string) ([]string, error) {
	if len(seatIDs) < 1 || len(seatIDs) > p.Cap {
		return nil, domainerr.Validation(fmt.Sprintf("Select between 1 and %d seats", p.Cap), map[string]any{"cap": p.Cap})
	}
	sorted := slices.Clone(seatIDs)
	slices.Sort(sorted)
	if len(slices.Compact(slices.Clone(sorted))) != len(sorted) {
		return nil, domainerr.Validation("Seat ids must be distinct", nil)
	}
	return sorted, nil
}

func (h Hold) Live(now time.Time) bool {
	return h.Status == HoldActive && now.Before(h.ExpiresAt)
}

// SameRequest expects sortedSeatIDs in the order ValidateRequest returns.
func (h Hold) SameRequest(eventID string, sortedSeatIDs []string) bool {
	return h.EventID == eventID && slices.Equal(h.SeatIDs, sortedSeatIDs)
}

func (h Hold) TTLSeconds(now time.Time) int32 {
	left := h.ExpiresAt.Sub(now)
	if left <= 0 {
		return 0
	}
	return int32((left + time.Second - 1) / time.Second)
}

// Deadline: a replacement inherits the live predecessor's deadline so re-holding never extends the clock.
func (p Policy) Deadline(now time.Time, replaced *Hold) time.Time {
	if replaced != nil && replaced.Live(now) {
		return replaced.ExpiresAt
	}
	return now.Add(p.TTL)
}

// Decide checks the seats locked for a request. A seat held by replacedHoldID is free to take,
// because that hold is released in the same transaction.
func Decide(requested []string, locked []Seat, replacedHoldID string) error {
	byID := make(map[string]Seat, len(locked))
	for _, s := range locked {
		byID[s.ID] = s
	}
	var unknown, unavailable []string
	for _, id := range requested {
		s, ok := byID[id]
		switch {
		case !ok:
			unknown = append(unknown, id)
		case s.Status == SeatAvailable:
		case s.Status == SeatHeld && replacedHoldID != "" && s.HoldID == replacedHoldID:
		default:
			unavailable = append(unavailable, id)
		}
	}
	if len(unknown) > 0 {
		slices.Sort(unknown)
		return domainerr.Validation("Unknown seats", map[string]any{"unknownSeatIds": unknown})
	}
	if len(unavailable) > 0 {
		slices.Sort(unavailable)
		return domainerr.Conflict("Seats are no longer available", map[string]any{"unavailableSeatIds": unavailable})
	}
	return nil
}

// ReleasableBy answers NOT_FOUND for other users so a hold's existence is not revealed.
func (h Hold) ReleasableBy(userID string) error {
	if h.UserID != userID {
		return domainerr.NotFound("Hold not found")
	}
	return nil
}
