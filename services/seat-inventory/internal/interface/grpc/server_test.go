package grpcserver_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	inventoryv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/inventory/v1"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/grpcx"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg/testdb"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/infrastructure/postgres"
	grpcserver "github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/interface/grpc"
)

var t0 = time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)

type fixedClock struct{}

func (fixedClock) Now() time.Time { return t0 }

type uuidIDs struct{}

func (uuidIDs) NewID() string { return uuid.Must(uuid.NewV7()).String() }

type fakeLayout struct {
	mu    sync.Mutex
	seats map[string][]domain.Seat
	err   error
}

func (l *fakeLayout) Seats(_ context.Context, eventID string) ([]domain.Seat, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.err != nil {
		return nil, l.err
	}
	s, ok := l.seats[eventID]
	if !ok {
		return nil, domainerr.NotFound("Event not found")
	}
	return slices.Clone(s), nil
}

type env struct {
	client         inventoryv1.InventoryServiceClient
	layout         *fakeLayout
	countInventory func(eventID string) int
}

func newEnv(t *testing.T) (*env, string, []string) {
	t.Helper()
	ctx := context.Background()
	url := testdb.New(t, postgres.Migrations)
	pool, err := pg.NewPool(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	eventID := uuid.Must(uuid.NewV7()).String()
	section := uuid.Must(uuid.NewV7()).String()
	var seats []domain.Seat
	var ids []string
	for range 4 {
		id := uuid.Must(uuid.NewV7()).String()
		ids = append(ids, id)
		seats = append(seats, domain.Seat{ID: id, SectionID: section})
	}
	layout := &fakeLayout{seats: map[string][]domain.Seat{eventID: seats}}
	svc := application.NewService(postgres.New(pool), layout, fixedClock{}, uuidIDs{}, domain.Policy{Cap: 6, TTL: 10 * time.Minute})

	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srv := grpcx.NewServer(log)
	inventoryv1.RegisterInventoryServiceServer(srv, grpcserver.New(svc, fixedClock{}))
	lis := bufconn.Listen(1 << 20)
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return lis.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	e := &env{client: inventoryv1.NewInventoryServiceClient(conn), layout: layout}
	e.countInventory = func(id string) int {
		var n int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM event_inventory WHERE event_id = $1", id).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	return e, eventID, ids
}

func asUser(user string) context.Context {
	return metadata.AppendToOutgoingContext(context.Background(), "x-user-id", user)
}

func newUser() string { return uuid.Must(uuid.NewV7()).String() }

func wantCode(t *testing.T, err error, want codes.Code) {
	t.Helper()
	if got := status.Code(err); got != want {
		t.Fatalf("code = %v (err %v), want %v", got, err, want)
	}
}

func TestServer(t *testing.T) {
	e, eventID, seats := newEnv(t)
	hold := func(ctx context.Context, key string, ids ...string) (*inventoryv1.HoldSeatsResponse, metadata.MD, error) {
		var trailer metadata.MD
		res, err := e.client.HoldSeats(ctx, &inventoryv1.HoldSeatsRequest{EventId: eventID, SeatIds: ids, IdempotencyKey: key}, grpc.Trailer(&trailer))
		return res, trailer, err
	}

	t.Run("HoldSeats without x-user-id is UNAUTHENTICATED", func(t *testing.T) {
		_, _, err := hold(context.Background(), "k", seats[0])
		wantCode(t, err, codes.Unauthenticated)
	})

	t.Run("a non-UUID x-user-id is UNAUTHENTICATED", func(t *testing.T) {
		_, _, err := hold(asUser("not-a-uuid"), "k", seats[0])
		wantCode(t, err, codes.Unauthenticated)
	})

	t.Run("a non-UUID seat id is INVALID_ARGUMENT, not INTERNAL", func(t *testing.T) {
		_, trailer, err := hold(asUser(newUser()), "k", "nope")
		wantCode(t, err, codes.InvalidArgument)
		if d := trailer.Get(grpcx.ErrorDetailsKey); len(d) != 1 || !strings.Contains(d[0], `"field":"seat_ids"`) {
			t.Fatalf("details = %v", d)
		}
	})

	t.Run("bad event id, hold id and idempotency key are INVALID_ARGUMENT", func(t *testing.T) {
		u := asUser(newUser())
		_, err := e.client.HoldSeats(u, &inventoryv1.HoldSeatsRequest{EventId: "x", SeatIds: seats[:1], IdempotencyKey: "k"})
		wantCode(t, err, codes.InvalidArgument)
		_, _, err = hold(u, "", seats[0])
		wantCode(t, err, codes.InvalidArgument)
		_, _, err = hold(u, strings.Repeat("k", 101), seats[0])
		wantCode(t, err, codes.InvalidArgument)
		_, err = e.client.ReleaseHold(u, &inventoryv1.ReleaseHoldRequest{HoldId: "x"})
		wantCode(t, err, codes.InvalidArgument)
		_, err = e.client.GetAvailability(context.Background(), &inventoryv1.GetAvailabilityRequest{EventId: "x"})
		wantCode(t, err, codes.InvalidArgument)
	})

	t.Run("hold maps expiry and ttl, availability lists HELD, conflict carries unavailableSeatIds", func(t *testing.T) {
		alice := newUser()
		res, _, err := hold(asUser(alice), "a1", seats[0], seats[1])
		if err != nil {
			t.Fatal(err)
		}
		h := res.GetHold()
		if h.GetEventId() != eventID || h.GetTtlSeconds() != 600 || h.GetExpiresAt() != "2027-01-01T12:10:00.000Z" || len(h.GetSeatIds()) != 2 {
			t.Fatalf("hold = %v", h)
		}

		av, err := e.client.GetAvailability(context.Background(), &inventoryv1.GetAvailabilityRequest{EventId: eventID})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, s := range av.GetSeats() {
			if s.GetStatus() != inventoryv1.SeatStatus_SEAT_STATUS_HELD {
				t.Fatalf("seat %v not HELD", s)
			}
			got = append(got, s.GetSeatId())
		}
		if !slices.Equal(got, []string{seats[0], seats[1]}) {
			t.Fatalf("availability = %v, want %v", got, seats[:2])
		}

		_, trailer, err := hold(asUser(newUser()), "b1", seats[1], seats[2])
		wantCode(t, err, codes.AlreadyExists)
		var details map[string][]string
		if d := trailer.Get(grpcx.ErrorDetailsKey); len(d) != 1 || json.Unmarshal([]byte(d[0]), &details) != nil || !slices.Equal(details["unavailableSeatIds"], []string{seats[1]}) {
			t.Fatalf("trailer = %v", trailer)
		}

		mine, err := e.client.GetMyHold(asUser(alice), &inventoryv1.GetMyHoldRequest{EventId: eventID})
		if err != nil || mine.GetHold().GetId() != h.GetId() {
			t.Fatalf("my hold = %v, %v", mine, err)
		}
		_, err = e.client.GetMyHold(asUser(newUser()), &inventoryv1.GetMyHoldRequest{EventId: eventID})
		wantCode(t, err, codes.NotFound)

		_, err = e.client.ReleaseHold(asUser(newUser()), &inventoryv1.ReleaseHoldRequest{HoldId: h.GetId()})
		wantCode(t, err, codes.NotFound)
		if _, err = e.client.ReleaseHold(asUser(alice), &inventoryv1.ReleaseHoldRequest{HoldId: h.GetId()}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("an uppercase seat id holds the same seat as lowercase", func(t *testing.T) {
		if _, _, err := hold(asUser(newUser()), "u1", strings.ToUpper(seats[3])); err != nil {
			t.Fatal(err)
		}
		_, trailer, err := hold(asUser(newUser()), "u2", seats[3])
		wantCode(t, err, codes.AlreadyExists)
		if d := trailer.Get(grpcx.ErrorDetailsKey); len(d) != 1 || !strings.Contains(d[0], seats[3]) {
			t.Fatalf("trailer = %v", trailer)
		}
	})

	t.Run("catalog down is UNAVAILABLE and materializes nothing", func(t *testing.T) {
		e, eventID, seats := newEnv(t)
		e.layout.err = domainerr.ErrUpstreamUnavailable
		_, err := e.client.HoldSeats(asUser(newUser()), &inventoryv1.HoldSeatsRequest{EventId: eventID, SeatIds: seats[:1], IdempotencyKey: "k"})
		wantCode(t, err, codes.Unavailable)
		if n := e.countInventory(eventID); n != 0 {
			t.Fatalf("event_inventory rows = %d, want 0", n)
		}
	})
}
