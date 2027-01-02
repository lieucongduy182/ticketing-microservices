package testdb_test

import (
	"context"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/pg/testdb"
)

func TestTestDB_Migrates(t *testing.T) {
	migrations := fstest.MapFS{
		"00001_t.sql": {Data: []byte("-- +goose Up\nCREATE TABLE t (id int PRIMARY KEY);\n\n-- +goose Down\nDROP TABLE t;\n")},
	}
	url := testdb.New(t, migrations)

	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(ctx) })

	var n int
	require.NoError(t, conn.QueryRow(ctx, "SELECT count(*) FROM t").Scan(&n))
	require.Equal(t, 0, n)
}
