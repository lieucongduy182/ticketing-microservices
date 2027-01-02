package grpcx

import (
	"context"

	"google.golang.org/grpc/metadata"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
)

// UserID returns the caller's id, which the gateway sets in x-user-id from the verified JWT sub.
func UserID(ctx context.Context) (string, error) {
	if values := metadata.ValueFromIncomingContext(ctx, "x-user-id"); len(values) > 0 && values[0] != "" {
		return values[0], nil
	}
	return "", domainerr.Unauthorized("Missing user identity")
}
