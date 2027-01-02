package contracts_test

import (
	"testing"

	inventoryv1 "github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen/ticketing/inventory/v1"
	"google.golang.org/protobuf/proto"
)

func TestInventoryContract(t *testing.T) {
	in := &inventoryv1.HoldSeatsRequest{EventId: "e", SeatIds: []string{"a"}, IdempotencyKey: "k"}
	raw, err := proto.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	out := &inventoryv1.HoldSeatsRequest{}
	if err := proto.Unmarshal(raw, out); err != nil {
		t.Fatal(err)
	}
	if out.EventId != "e" || len(out.SeatIds) != 1 || out.SeatIds[0] != "a" || out.IdempotencyKey != "k" {
		t.Fatalf("round trip mismatch: %v", out)
	}
	if got := inventoryv1.InventoryService_ServiceDesc.ServiceName; got != "ticketing.inventory.v1.InventoryService" {
		t.Fatalf("service name %q", got)
	}
}
