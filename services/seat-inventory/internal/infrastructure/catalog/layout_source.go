// Package catalog reads an event's seat layout from the catalog service over gRPC.
package catalog

import (
	"context"
	"fmt"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	catalogv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/catalog/v1"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

const callTimeout = 3 * time.Second

type layoutSource struct {
	client catalogv1.CatalogServiceClient
}

func NewLayoutSource(conn grpc.ClientConnInterface) application.LayoutSource {
	return &layoutSource{client: catalogv1.NewCatalogServiceClient(conn)}
}

func (l *layoutSource) Seats(ctx context.Context, eventID string) ([]domain.Seat, error) {
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	layout, err := l.client.GetEventLayout(ctx, &catalogv1.GetEventLayoutRequest{EventId: eventID, IncludeDraft: false})
	if err != nil {
		return nil, mapError(err)
	}
	var seats []domain.Seat
	for _, section := range layout.GetSections() {
		for _, seat := range section.GetSeats() {
			seats = append(seats, domain.Seat{ID: seat.GetId(), SectionID: section.GetId()})
		}
	}
	return seats, nil
}

func mapError(err error) error {
	switch status.Code(err) {
	// Catalog rejects a malformed id with INVALID_ARGUMENT; to a caller that is just an unknown event.
	case codes.NotFound, codes.InvalidArgument:
		return domainerr.NotFound("Event not found")
	case codes.Unavailable, codes.DeadlineExceeded:
		return fmt.Errorf("catalog GetEventLayout: %w", domainerr.ErrUpstreamUnavailable)
	}
	return fmt.Errorf("catalog GetEventLayout: %w", err)
}
