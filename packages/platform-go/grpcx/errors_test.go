package grpcx_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/grpcx"
)

// failingHealth is a real registered handler whose Check returns a chosen error,
// so the interceptor runs inside a genuine server transport (needed by grpc.SetTrailer).
type failingHealth struct {
	healthpb.UnimplementedHealthServer
	err error
}

func (f failingHealth) Check(context.Context, *healthpb.HealthCheckRequest) (*healthpb.HealthCheckResponse, error) {
	return nil, f.err
}

// call invokes a handler returning handlerErr through ErrorInterceptor and returns
// the client-side error, the client-side trailer and the captured log output.
func call(t *testing.T, handlerErr error) (error, metadata.MD, string) {
	t.Helper()
	var logs bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&logs, nil))

	lis := bufconn.Listen(1 << 20)
	srv := grpc.NewServer(grpc.UnaryInterceptor(grpcx.ErrorInterceptor(log)))
	healthpb.RegisterHealthServer(srv, failingHealth{err: handlerErr})
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
	)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })

	var trailer metadata.MD
	_, callErr := healthpb.NewHealthClient(conn).Check(context.Background(), &healthpb.HealthCheckRequest{}, grpc.Trailer(&trailer))
	return callErr, trailer, logs.String()
}

func TestErrorInterceptor_MapsKinds(t *testing.T) {
	cases := []struct {
		err  *domainerr.Error
		code codes.Code
	}{
		{domainerr.NotFound("Hold not found"), codes.NotFound},
		{domainerr.Validation("Too many seats", nil), codes.InvalidArgument},
		{domainerr.Conflict("Seats are no longer available", nil), codes.AlreadyExists},
		{domainerr.Unauthorized("Missing user"), codes.Unauthenticated},
		{domainerr.Forbidden("Not yours"), codes.PermissionDenied},
	}
	for _, c := range cases {
		t.Run(string(c.err.Kind), func(t *testing.T) {
			err, trailer, _ := call(t, fmt.Errorf("wrapped: %w", c.err))
			require.Equal(t, c.code, status.Code(err))
			require.Equal(t, c.err.Message, status.Convert(err).Message())
			require.Empty(t, trailer.Get(grpcx.ErrorDetailsKey))
		})
	}
}

func TestErrorInterceptor_DetailsTrailer(t *testing.T) {
	err, trailer, _ := call(t, domainerr.Validation("Sections missing", map[string]any{"missingSections": []string{"201"}}))
	require.Equal(t, codes.InvalidArgument, status.Code(err))
	require.Equal(t, []string{`{"missingSections":["201"]}`}, trailer.Get("x-error-details"))
}

func TestErrorInterceptor_NoDetailsForUnexpected(t *testing.T) {
	err, trailer, logs := call(t, fmt.Errorf("Failed query: select 1 params: victim@example.com"))
	require.Equal(t, codes.Internal, status.Code(err))
	require.Equal(t, "Internal error", status.Convert(err).Message())
	require.Empty(t, trailer.Get("x-error-details"))
	require.NotEmpty(t, logs)
	require.NotContains(t, logs, "victim@example.com")
}

func TestErrorInterceptor_Unavailable(t *testing.T) {
	err, _, _ := call(t, fmt.Errorf("catalog: %w", domainerr.ErrUpstreamUnavailable))
	require.Equal(t, codes.Unavailable, status.Code(err))
}

func TestErrorInterceptor_PassesThroughGRPCStatus(t *testing.T) {
	err, _, logs := call(t, status.Error(codes.Unimplemented, "nope"))
	require.Equal(t, codes.Unimplemented, status.Code(err))
	require.Equal(t, "nope", status.Convert(err).Message())
	require.Empty(t, logs)
}

func TestUserID(t *testing.T) {
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-user-id", "0190a0b2-0000-7000-8000-000000000001"))
	id, err := grpcx.UserID(ctx)
	require.NoError(t, err)
	require.Equal(t, "0190a0b2-0000-7000-8000-000000000001", id)

	for name, ctx := range map[string]context.Context{
		"no metadata": context.Background(),
		"absent":      metadata.NewIncomingContext(context.Background(), metadata.Pairs("other", "x")),
		"empty":       metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-user-id", "")),
	} {
		t.Run(name, func(t *testing.T) {
			_, err := grpcx.UserID(ctx)
			var de *domainerr.Error
			require.True(t, errors.As(err, &de))
			require.Equal(t, domainerr.KindUnauthorized, de.Kind)
		})
	}
}

func TestErrorInterceptor_UnknownKindIsInternal(t *testing.T) {
	err, _, logs := call(t, &domainerr.Error{Message: "x"})
	require.Equal(t, codes.Internal, status.Code(err))
	require.Equal(t, "Internal error", status.Convert(err).Message())
	require.Contains(t, logs, `"level":"ERROR"`)
}

func TestErrorInterceptor_WrappedStatusHidesWrapperText(t *testing.T) {
	err, _, _ := call(t, fmt.Errorf("repo secret: %w", status.Error(codes.NotFound, "gone")))
	require.Equal(t, codes.NotFound, status.Code(err))
	require.Equal(t, "gone", status.Convert(err).Message())
}

func TestErrorInterceptor_ContextErrors(t *testing.T) {
	cases := map[string]struct {
		err  error
		code codes.Code
	}{
		"canceled": {fmt.Errorf("query: %w", context.Canceled), codes.Canceled},
		"deadline": {fmt.Errorf("query: %w", context.DeadlineExceeded), codes.DeadlineExceeded},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			err, _, logs := call(t, c.err)
			require.Equal(t, c.code, status.Code(err))
			require.Contains(t, logs, `"level":"WARN"`)
			require.NotContains(t, logs, `"level":"ERROR"`)
		})
	}
}

func TestErrorInterceptor_LogsPgErrorWithoutParams(t *testing.T) {
	pgErr := &pgconn.PgError{Code: "23505", Message: "dup"}
	err, _, logs := call(t, fmt.Errorf("Failed query ... params: victim@example.com: %w", pgErr))
	require.Equal(t, codes.Internal, status.Code(err))
	require.Contains(t, logs, `"pg_code":"23505"`)
	require.Contains(t, logs, `"pg_message":"dup"`)
	require.NotContains(t, logs, "victim@example.com")
}
