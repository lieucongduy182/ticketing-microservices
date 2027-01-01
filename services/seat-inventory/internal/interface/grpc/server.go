package grpcserver

import (
	"context"

	inventoryv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/inventory/v1"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/grpcx"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
)

type Server struct {
	inventoryv1.UnimplementedInventoryServiceServer
	svc   *application.Service
	clock application.Clock
}

func New(svc *application.Service, clock application.Clock) *Server {
	return &Server{svc: svc, clock: clock}
}

// caller returns the gateway-verified user id; it must be a UUID because holds.user_id is uuid.
func caller(ctx context.Context) (string, error) {
	raw, err := grpcx.UserID(ctx)
	if err != nil {
		return "", err
	}
	id, err := canonicalID("x-user-id", raw)
	if err != nil {
		return "", domainerr.Unauthorized("Invalid user identity")
	}
	return id, nil
}

func (s *Server) GetAvailability(ctx context.Context, req *inventoryv1.GetAvailabilityRequest) (*inventoryv1.GetAvailabilityResponse, error) {
	eventID, err := canonicalID("event_id", req.GetEventId())
	if err != nil {
		return nil, err
	}
	seats, err := s.svc.Availability(ctx, eventID)
	if err != nil {
		return nil, err
	}
	out := make([]*inventoryv1.SeatState, len(seats))
	for i, seat := range seats {
		out[i] = &inventoryv1.SeatState{SeatId: seat.ID, Status: toProtoSeatStatus(seat.Status)}
	}
	return &inventoryv1.GetAvailabilityResponse{Seats: out}, nil
}

func (s *Server) HoldSeats(ctx context.Context, req *inventoryv1.HoldSeatsRequest) (*inventoryv1.HoldSeatsResponse, error) {
	userID, err := caller(ctx)
	if err != nil {
		return nil, err
	}
	eventID, err := canonicalID("event_id", req.GetEventId())
	if err != nil {
		return nil, err
	}
	seatIDs, err := canonicalIDs("seat_ids", req.GetSeatIds())
	if err != nil {
		return nil, err
	}
	if err := validateKey(req.GetIdempotencyKey()); err != nil {
		return nil, err
	}
	h, err := s.svc.Hold(ctx, userID, eventID, seatIDs, req.GetIdempotencyKey())
	if err != nil {
		return nil, err
	}
	return &inventoryv1.HoldSeatsResponse{Hold: toProtoHold(h, s.clock)}, nil
}

func (s *Server) ReleaseHold(ctx context.Context, req *inventoryv1.ReleaseHoldRequest) (*inventoryv1.ReleaseHoldResponse, error) {
	userID, err := caller(ctx)
	if err != nil {
		return nil, err
	}
	holdID, err := canonicalID("hold_id", req.GetHoldId())
	if err != nil {
		return nil, err
	}
	if err := s.svc.Release(ctx, userID, holdID); err != nil {
		return nil, err
	}
	return &inventoryv1.ReleaseHoldResponse{}, nil
}

func (s *Server) GetMyHold(ctx context.Context, req *inventoryv1.GetMyHoldRequest) (*inventoryv1.GetMyHoldResponse, error) {
	userID, err := caller(ctx)
	if err != nil {
		return nil, err
	}
	eventID, err := canonicalID("event_id", req.GetEventId())
	if err != nil {
		return nil, err
	}
	h, err := s.svc.MyHold(ctx, userID, eventID)
	if err != nil {
		return nil, err
	}
	return &inventoryv1.GetMyHoldResponse{Hold: toProtoHold(h, s.clock)}, nil
}
