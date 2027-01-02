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
// trailer), upstream outages to UNAVAILABLE, context ends to CANCELLED / DEADLINE_EXCEEDED, existing
// statuses unchanged, anything else (including an unknown Kind) to INTERNAL.
func ErrorInterceptor(log *slog.Logger) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		resp, err := handler(ctx, req)
		if err == nil {
			return resp, nil
		}
		var de *domainerr.Error
		if errors.As(err, &de) {
			return nil, domainStatus(ctx, log, info.FullMethod, de)
		}
		if errors.Is(err, domainerr.ErrUpstreamUnavailable) {
			log.WarnContext(ctx, "upstream unavailable", "method", info.FullMethod)
			return nil, status.Error(codes.Unavailable, "Upstream unavailable")
		}
		if code, ok := contextCode(err); ok {
			log.WarnContext(ctx, "request ended by context", "method", info.FullMethod, "code", code.String())
			return nil, status.Error(code, code.String())
		}
		// status.FromError would copy the wrapper's full text into the message, so unwrap to the inner status.
		var grpcErr interface{ GRPCStatus() *status.Status }
		if errors.As(err, &grpcErr) {
			return nil, grpcErr.GRPCStatus().Err()
		}
		return nil, internal(ctx, log, info.FullMethod, err)
	}
}

func contextCode(err error) (codes.Code, bool) {
	switch {
	case errors.Is(err, context.Canceled):
		return codes.Canceled, true
	case errors.Is(err, context.DeadlineExceeded):
		return codes.DeadlineExceeded, true
	}
	return codes.OK, false
}

func internal(ctx context.Context, log *slog.Logger, method string, err error) error {
	log.ErrorContext(ctx, "unexpected error", unexpectedAttrs(method, err)...)
	return status.Error(codes.Internal, "Internal error")
}

func domainStatus(ctx context.Context, log *slog.Logger, method string, de *domainerr.Error) error {
	code, known := kindToCode[de.Kind]
	if !known {
		return internal(ctx, log, method, de)
	}
	if de.Details != nil {
		if raw, err := json.Marshal(de.Details); err != nil {
			log.ErrorContext(ctx, "marshal error details", "kind", de.Kind, "error", err)
		} else if err := grpc.SetTrailer(ctx, metadata.Pairs(ErrorDetailsKey, string(raw))); err != nil {
			log.ErrorContext(ctx, "set error details trailer", "error", err)
		}
	}
	return status.Error(code, de.Message)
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
