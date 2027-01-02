package domain_test

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

var now = time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)

func asDomainErr(t *testing.T, err error, kind domainerr.Kind) *domainerr.Error {
	t.Helper()
	var de *domainerr.Error
	if !errors.As(err, &de) {
		t.Fatalf("want *domainerr.Error, got %v", err)
	}
	if de.Kind != kind {
		t.Fatalf("want kind %s, got %s (%s)", kind, de.Kind, de.Message)
	}
	return de
}

func TestValidateRequest(t *testing.T) {
	p := domain.Policy{Cap: 6, TTL: 10 * time.Minute}

	t.Run("more than cap", func(t *testing.T) {
		_, err := p.ValidateRequest([]string{"a", "b", "c", "d", "e", "f", "g"})
		de := asDomainErr(t, err, domainerr.KindValidation)
		if de.Message != "Select between 1 and 6 seats" || de.Details["cap"] != 6 {
			t.Fatalf("got %q %v", de.Message, de.Details)
		}
	})
	t.Run("none", func(t *testing.T) {
		_, err := p.ValidateRequest(nil)
		_ = asDomainErr(t, err, domainerr.KindValidation)
	})
	t.Run("sorted copy", func(t *testing.T) {
		in := []string{"b", "a"}
		got, err := p.ValidateRequest(in)
		if err != nil || !reflect.DeepEqual(got, []string{"a", "b"}) {
			t.Fatalf("got %v %v", got, err)
		}
		if in[0] != "b" {
			t.Fatal("input was mutated")
		}
	})
	t.Run("duplicate", func(t *testing.T) {
		_, err := p.ValidateRequest([]string{"a", "a"})
		de := asDomainErr(t, err, domainerr.KindValidation)
		if de.Message != "Seat ids must be distinct" {
			t.Fatalf("got %q", de.Message)
		}
	})
}

func TestDeadline(t *testing.T) {
	p := domain.Policy{Cap: 6, TTL: 10 * time.Minute}
	cases := []struct {
		name     string
		replaced *domain.Hold
		want     time.Time
	}{
		{"live replaced hold keeps its deadline", &domain.Hold{Status: domain.HoldActive, ExpiresAt: now.Add(3 * time.Minute)}, now.Add(3 * time.Minute)},
		{"no replaced hold", nil, now.Add(10 * time.Minute)},
		{"active but past deadline", &domain.Hold{Status: domain.HoldActive, ExpiresAt: now.Add(-time.Second)}, now.Add(10 * time.Minute)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := p.Deadline(now, c.replaced); !got.Equal(c.want) {
				t.Fatalf("got %v want %v", got, c.want)
			}
		})
	}
}

func TestDecide(t *testing.T) {
	seats := func(ss ...domain.Seat) []domain.Seat { return ss }
	avail := func(id string) domain.Seat { return domain.Seat{ID: id, Status: domain.SeatAvailable} }
	held := func(id, hold string) domain.Seat {
		return domain.Seat{ID: id, Status: domain.SeatHeld, HoldID: hold}
	}

	t.Run("seat held by replaced hold is allowed", func(t *testing.T) {
		if err := domain.Decide([]string{"a", "b"}, seats(held("a", "h1"), avail("b")), "h1"); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("seat held by another hold", func(t *testing.T) {
		err := domain.Decide([]string{"a"}, seats(held("a", "h2")), "h1")
		de := asDomainErr(t, err, domainerr.KindConflict)
		if de.Message != "Seats are no longer available" || !reflect.DeepEqual(de.Details["unavailableSeatIds"], []string{"a"}) {
			t.Fatalf("got %q %v", de.Message, de.Details)
		}
	})
	t.Run("unavailable ids sorted", func(t *testing.T) {
		err := domain.Decide([]string{"c", "a"}, seats(held("c", "x"), domain.Seat{ID: "a", Status: domain.SeatSold}), "")
		de := asDomainErr(t, err, domainerr.KindConflict)
		if !reflect.DeepEqual(de.Details["unavailableSeatIds"], []string{"a", "c"}) {
			t.Fatalf("got %v", de.Details)
		}
	})
	t.Run("unknown seat", func(t *testing.T) {
		err := domain.Decide([]string{"a", "z"}, seats(avail("a")), "")
		de := asDomainErr(t, err, domainerr.KindValidation)
		if de.Message != "Unknown seats" || !reflect.DeepEqual(de.Details["unknownSeatIds"], []string{"z"}) {
			t.Fatalf("got %q %v", de.Message, de.Details)
		}
	})
}

func TestTTLSeconds(t *testing.T) {
	if got := (domain.Hold{ExpiresAt: now.Add(90200 * time.Millisecond)}).TTLSeconds(now); got != 91 {
		t.Fatalf("got %d want 91", got)
	}
	if got := (domain.Hold{ExpiresAt: now.Add(-time.Minute)}).TTLSeconds(now); got != 0 {
		t.Fatalf("got %d want 0", got)
	}
}

func TestLiveAndSameRequest(t *testing.T) {
	h := domain.Hold{EventID: "e", SeatIDs: []string{"a", "b"}, Status: domain.HoldActive, ExpiresAt: now.Add(time.Minute)}
	if !h.Live(now) {
		t.Fatal("should be live")
	}
	if h.Live(now.Add(time.Minute)) {
		t.Fatal("not live at the deadline")
	}
	h.Status = domain.HoldReleased
	if h.Live(now) {
		t.Fatal("released hold is not live")
	}
	if !h.SameRequest("e", []string{"a", "b"}) || h.SameRequest("e", []string{"a"}) || h.SameRequest("x", []string{"a", "b"}) {
		t.Fatal("SameRequest mismatch")
	}
}

func TestReleasableBy(t *testing.T) {
	h := domain.Hold{UserID: "u1"}
	if err := h.ReleasableBy("u1"); err != nil {
		t.Fatal(err)
	}
	de := asDomainErr(t, h.ReleasableBy("u2"), domainerr.KindNotFound)
	if de.Message != "Hold not found" {
		t.Fatalf("got %q", de.Message)
	}
}
