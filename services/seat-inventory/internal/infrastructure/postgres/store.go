// Package postgres is the seat-hold arbiter on PostgreSQL: row locks taken in a fixed order decide
// every contested seat.
package postgres

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/application"
	"github.com/lieucongduy182/ticketing-microservices/services/seat-inventory/internal/domain"
)

// retryableConstraints lose a race that a fresh attempt resolves: the retry finds the winner's row.
// Names come from migrations/00001_init.sql.
var retryableConstraints = []string{"holds_one_active", "holds_user_idempotency_key"}

type Store struct {
	pool *pgxpool.Pool
}

var _ application.Store = (*Store)(nil)

func New(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func (s *Store) InTx(ctx context.Context, fn func(application.Tx) error) error {
	err := s.attempt(ctx, fn)
	if retryable(err) {
		err = s.attempt(ctx, fn)
	}
	return err
}

func (s *Store) attempt(ctx context.Context, fn func(application.Tx) error) error {
	return pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		return fn(&txn{ctx: ctx, tx: tx})
	})
}

func retryable(err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return false
	}
	switch pgErr.Code {
	case "40P01", "40001":
		return true
	case "23505":
		return slices.Contains(retryableConstraints, pgErr.ConstraintName)
	}
	return false
}

func (s *Store) IsMaterialized(ctx context.Context, eventID string) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM event_inventory WHERE event_id = $1)`, eventID).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("is materialized: %w", err)
	}
	return ok, nil
}

func (s *Store) Materialize(ctx context.Context, eventID string, seats []domain.Seat) error {
	// Seats go in sorted so concurrent first calls wait on the same rows in the same order. The marker
	// row goes first, so a second caller queues behind it and then finds every seat already there.
	sorted := slices.Clone(seats)
	slices.SortFunc(sorted, func(a, b domain.Seat) int { return cmp.Compare(a.ID, b.ID) })
	ids := make([]string, len(sorted))
	sections := make([]string, len(sorted))
	for i, seat := range sorted {
		ids[i], sections[i] = seat.ID, seat.SectionID
	}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO event_inventory (event_id) VALUES ($1) ON CONFLICT DO NOTHING`, eventID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO event_seats (event_id, seat_id, section_id, status)
			SELECT $1, t.seat_id, t.section_id, 'AVAILABLE'
			FROM unnest($2::uuid[], $3::uuid[]) WITH ORDINALITY AS t(seat_id, section_id, ord)
			ORDER BY t.ord
			ON CONFLICT DO NOTHING`, eventID, ids, sections)
		return err
	})
	if err != nil {
		return fmt.Errorf("materialize: %w", err)
	}
	return nil
}

func (s *Store) Unavailable(ctx context.Context, eventID string) ([]domain.Seat, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT seat_id::text, section_id::text, status, coalesce(hold_id::text, '')
		FROM event_seats WHERE event_id = $1 AND status <> 'AVAILABLE' ORDER BY seat_id`, eventID)
	if err != nil {
		return nil, fmt.Errorf("unavailable: %w", err)
	}
	seats, err := pgx.CollectRows(rows, scanSeat)
	if err != nil {
		return nil, fmt.Errorf("unavailable: %w", err)
	}
	return seats, nil
}

func scanSeat(row pgx.CollectableRow) (domain.Seat, error) {
	var s domain.Seat
	err := row.Scan(&s.ID, &s.SectionID, &s.Status, &s.HoldID)
	return s, err
}

type txn struct {
	ctx context.Context
	tx  pgx.Tx
}

const holdColumns = `id::text, event_id::text, user_id::text, seat_ids::text[], status, expires_at, idempotency_key, created_at`

func scanHold(row pgx.CollectableRow) (domain.Hold, error) {
	var h domain.Hold
	if err := row.Scan(&h.ID, &h.EventID, &h.UserID, &h.SeatIDs, &h.Status, &h.ExpiresAt, &h.IdempotencyKey, &h.CreatedAt); err != nil {
		return domain.Hold{}, err
	}
	// Hold.SameRequest compares seat IDs in order; lowercase uuid text sorts like Postgres's uuid order.
	slices.Sort(h.SeatIDs)
	h.ExpiresAt, h.CreatedAt = h.ExpiresAt.UTC(), h.CreatedAt.UTC()
	return h, nil
}

// queryHold returns (nil, nil) when no row matches.
func (t *txn) queryHold(op, sql string, args ...any) (*domain.Hold, error) {
	rows, err := t.tx.Query(t.ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", op, err)
	}
	h, err := pgx.CollectOneRow(rows, scanHold)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", op, err)
	}
	return &h, nil
}

func (t *txn) LockUser(eventID, userID string) error {
	_, err := t.tx.Exec(t.ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`, eventID, userID)
	if err != nil {
		return fmt.Errorf("lock user: %w", err)
	}
	return nil
}

func (t *txn) HoldByKey(userID, key string) (*domain.Hold, error) {
	return t.queryHold("hold by key",
		`SELECT `+holdColumns+` FROM holds WHERE user_id = $1 AND idempotency_key = $2`, userID, key)
}

func (t *txn) ActiveHold(eventID, userID string) (*domain.Hold, error) {
	return t.queryHold("active hold",
		`SELECT `+holdColumns+` FROM holds WHERE event_id = $1 AND user_id = $2 AND status = 'ACTIVE'`, eventID, userID)
}

func (t *txn) LockLiveOrActiveHold(eventID, userID string) (*domain.Hold, error) {
	return t.queryHold("lock active hold",
		`SELECT `+holdColumns+` FROM holds WHERE event_id = $1 AND user_id = $2 AND status = 'ACTIVE' FOR UPDATE`,
		eventID, userID)
}

func (t *txn) LockHold(holdID string) (*domain.Hold, error) {
	return t.queryHold("lock hold", `SELECT `+holdColumns+` FROM holds WHERE id = $1 FOR UPDATE`, holdID)
}

func (t *txn) LockExpired(now time.Time, limit int) ([]domain.Hold, error) {
	rows, err := t.tx.Query(t.ctx, `
		SELECT `+holdColumns+` FROM holds
		WHERE status = 'ACTIVE' AND expires_at <= $1
		ORDER BY expires_at LIMIT $2
		FOR UPDATE SKIP LOCKED`, now, limit)
	if err != nil {
		return nil, fmt.Errorf("lock expired: %w", err)
	}
	holds, err := pgx.CollectRows(rows, scanHold)
	if err != nil {
		return nil, fmt.Errorf("lock expired: %w", err)
	}
	return holds, nil
}

func (t *txn) LockSeats(eventID string, sortedIDs []string) ([]domain.Seat, error) {
	rows, err := t.tx.Query(t.ctx, `
		SELECT seat_id::text, section_id::text, status, coalesce(hold_id::text, '')
		FROM event_seats WHERE event_id = $1 AND seat_id = ANY($2::uuid[])
		ORDER BY seat_id FOR UPDATE`, eventID, sortedIDs)
	if err != nil {
		return nil, fmt.Errorf("lock seats: %w", err)
	}
	seats, err := pgx.CollectRows(rows, scanSeat)
	if err != nil {
		return nil, fmt.Errorf("lock seats: %w", err)
	}
	return seats, nil
}

func (t *txn) FreeSeats(holdID string) error {
	_, err := t.tx.Exec(t.ctx,
		`UPDATE event_seats SET status = 'AVAILABLE', hold_id = NULL WHERE hold_id = $1 AND status = 'HELD'`, holdID)
	if err != nil {
		return fmt.Errorf("free seats: %w", err)
	}
	return nil
}

func (t *txn) SetHoldStatus(holdID string, s domain.HoldStatus) error {
	tag, err := t.tx.Exec(t.ctx, `UPDATE holds SET status = $2 WHERE id = $1`, holdID, string(s))
	if err != nil {
		return fmt.Errorf("set hold status: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("set hold status: hold %s missing", holdID)
	}
	return nil
}

func (t *txn) TakeSeats(eventID, holdID string, seatIDs []string) error {
	tag, err := t.tx.Exec(t.ctx,
		`UPDATE event_seats SET status = 'HELD', hold_id = $2 WHERE event_id = $1 AND seat_id = ANY($3::uuid[])`,
		eventID, holdID, seatIDs)
	if err != nil {
		return fmt.Errorf("take seats: %w", err)
	}
	if tag.RowsAffected() != int64(len(seatIDs)) {
		return fmt.Errorf("take seats: %d of %d seats exist", tag.RowsAffected(), len(seatIDs))
	}
	return nil
}

func (t *txn) InsertHold(h domain.Hold) error {
	seatIDs := slices.Clone(h.SeatIDs)
	slices.Sort(seatIDs)
	_, err := t.tx.Exec(t.ctx, `
		INSERT INTO holds (id, event_id, user_id, seat_ids, status, expires_at, idempotency_key, created_at)
		VALUES ($1, $2, $3, $4::uuid[], $5, $6, $7, $8)`,
		h.ID, h.EventID, h.UserID, seatIDs, string(h.Status), h.ExpiresAt, h.IdempotencyKey, h.CreatedAt)
	if err != nil {
		return fmt.Errorf("insert hold: %w", err)
	}
	return nil
}
