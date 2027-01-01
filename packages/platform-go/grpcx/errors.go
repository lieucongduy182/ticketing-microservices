package grpcx

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5/pgconn"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
)

// ErrorDetailsKey is the metadata key the gateway reads a domain error's details from (same as the TS ERROR_DETAILS_KEY).
const ErrorDetailsKey = "x-error-details"

var kindToCode = map[domainerr.Kind]codes.Code{
	domainerr.KindNotFound:     codes.NotFound,
	domainerr.KindValidation:   codes.InvalidArgument,
	domainerr.KindConflict:     codes.AlreadyExists,
	domainerr.KindUnauthorized: codes.Unauthenticated,
	domainerr.KindForbidden:    codes.PermissionDenied,
}

// ErrorInterceptor maps handler errors to gRPC statuses: domain errors to their code (details in the
// trailer), upstream outages to UNAVAILABLE, existing statuses unchanged, anything else to INTERNAL.
func ErrorInterceptor(log *slog.Logger) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		resp, err := handler(ctx, req)
		if err == nil {
			return resp, nil
		}
		var de *domainerr.Error
		if errors.As(err, &de) {
			return nil, domainStatus(ctx, log, de)
		}
		if errors.Is(err, domainerr.ErrUpstreamUnavailable) {
			log.WarnContext(ctx, "upstream unavailable", "method", info.FullMethod)
			return nil, status.Error(codes.Unavailable, "Upstream unavailable")
		}
		if _, ok := status.FromError(err); ok {
			return nil, err
		}
		log.ErrorContext(ctx, "unexpected error", unexpectedAttrs(info.FullMethod, err)...)
		return nil, status.Error(codes.Internal, "Internal error")
	}
}

func domainStatus(ctx context.Context, log *slog.Logger, de *domainerr.Error) error {
	if de.Details != nil {
		if raw, err := json.Marshal(de.Details); err != nil {
			log.ErrorContext(ctx, "marshal error details", "kind", de.Kind, "error", err)
		} else if err := grpc.SetTrailer(ctx, metadata.Pairs(ErrorDetailsKey, string(raw))); err != nil {
			log.ErrorContext(ctx, "set error details trailer", "error", err)
		}
	}
	return status.Error(kindToCode[de.Kind], de.Message)
}

// unexpectedAttrs never includes err.Error(): pgx wraps query errors with messages that can embed bound parameters.
func unexpectedAttrs(method string, err error) []any {
	attrs := []any{"method", method, "error_type", fmt.Sprintf("%T", err)}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		attrs = append(attrs, "pg_code", pgErr.Code, "pg_message", pgErr.Message)
	}
	return attrs
}
