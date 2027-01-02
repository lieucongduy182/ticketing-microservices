package catalog_test

import (
	"context"
	"errors"
	"net"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	catalogv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/catalog/v1"
	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/infrastructure/catalog"
)

type fakeCatalog struct {
	catalogv1.UnimplementedCatalogServiceServer
	layout *catalogv1.EventLayout
	err    error
	gotReq *catalogv1.GetEventLayoutRequest
}

func (f *fakeCatalog) GetEventLayout(_ context.Context, req *catalogv1.GetEventLayoutRequest) (*catalogv1.EventLayout, error) {
	f.gotReq = req
	return f.layout, f.err
}

func dial(t *testing.T, fake *fakeCatalog) *grpc.ClientConn {
	t.Helper()
	lis := bufconn.Listen(1 << 20)
	srv := grpc.NewServer()
	catalogv1.RegisterCatalogServiceServer(srv, fake)
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return lis.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func TestLayoutSource_MapsSeatsAndSections(t *testing.T) {
	fake := &fakeCatalog{layout: &catalogv1.EventLayout{Sections: []*catalogv1.LayoutSection{
		{Id: "sec-a", Seats: []*catalogv1.LayoutSeat{{Id: "s1"}, {Id: "s2"}}},
		{Id: "sec-b", Seats: []*catalogv1.LayoutSeat{{Id: "s3"}}},
	}}}
	seats, err := catalog.NewLayoutSource(dial(t, fake)).Seats(context.Background(), "ev")
	if err != nil {
		t.Fatal(err)
	}
	if len(seats) != 3 || seats[0].ID != "s1" || seats[0].SectionID != "sec-a" || seats[2].ID != "s3" || seats[2].SectionID != "sec-b" {
		t.Fatalf("seats = %+v", seats)
	}
	if fake.gotReq.GetEventId() != "ev" || fake.gotReq.GetIncludeDraft() {
		t.Fatalf("request = %+v", fake.gotReq)
	}
}

func TestLayoutSource_ErrorMapping(t *testing.T) {
	for _, c := range []codes.Code{codes.NotFound, codes.InvalidArgument} {
		_, err := catalog.NewLayoutSource(dial(t, &fakeCatalog{err: status.Error(c, "x")})).Seats(context.Background(), "ev")
		var de *domainerr.Error
		if !errors.As(err, &de) || de.Kind != domainerr.KindNotFound || de.Message != "Event not found" {
			t.Fatalf("%v: err = %v", c, err)
		}
	}
	for _, c := range []codes.Code{codes.Unavailable, codes.DeadlineExceeded} {
		_, err := catalog.NewLayoutSource(dial(t, &fakeCatalog{err: status.Error(c, "x")})).Seats(context.Background(), "ev")
		if !errors.Is(err, domainerr.ErrUpstreamUnavailable) {
			t.Fatalf("%v: err = %v", c, err)
		}
	}
	_, err := catalog.NewLayoutSource(dial(t, &fakeCatalog{err: status.Error(codes.Internal, "boom")})).Seats(context.Background(), "ev")
	if err == nil || errors.Is(err, domainerr.ErrUpstreamUnavailable) {
		t.Fatalf("internal: err = %v", err)
	}
}
