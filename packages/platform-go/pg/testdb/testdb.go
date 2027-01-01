// Package testdb gives integration tests a throwaway, migrated Postgres.
package testdb

import (
	"context"
	"io/fs"
	"testing"

	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg"
)

// image matches the compose Postgres so tests see the same server behaviour.
const image = "postgres:17"

// New starts a container, applies migrations and returns its URL. Skipped under -short.
func New(t *testing.T, migrations fs.FS) string {
	t.Helper()
	if testing.Short() {
		t.Skip("needs Docker; skipped under -short")
	}
	ctx := context.Background()
	ctr, err := postgres.Run(ctx, image,
		postgres.WithDatabase("test"),
		postgres.WithUsername("test"),
		postgres.WithPassword("test"),
		postgres.BasicWaitStrategies(),
	)
	testcontainers.CleanupContainer(t, ctr)
	if err != nil {
		t.Fatalf("start postgres: %v", err)
	}
	url, err := ctr.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatalf("postgres url: %v", err)
	}
	if err := pg.Migrate(ctx, url, migrations); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return url
}
