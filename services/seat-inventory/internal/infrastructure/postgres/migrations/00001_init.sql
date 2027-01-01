-- +goose Up
CREATE TABLE event_inventory (
    event_id        uuid PRIMARY KEY,
    materialized_at timestamptz NOT NULL DEFAULT now()
);

-- No foreign key from hold_id to holds: a hold takes its seats before its row is inserted.
CREATE TABLE event_seats (
    event_id   uuid NOT NULL,
    seat_id    uuid NOT NULL,
    section_id uuid NOT NULL,
    status     text NOT NULL CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD')),
    hold_id    uuid NULL,
    PRIMARY KEY (event_id, seat_id),
    CHECK ((status = 'HELD') = (hold_id IS NOT NULL))
);

CREATE INDEX event_seats_hold_id ON event_seats (hold_id);

-- Constraint names are matched by Store.InTx to decide a retry; keep them in sync.
CREATE TABLE holds (
    id              uuid PRIMARY KEY,
    event_id        uuid NOT NULL,
    user_id         uuid NOT NULL,
    seat_ids        uuid[] NOT NULL,
    status          text NOT NULL CHECK (status IN ('ACTIVE', 'RELEASED', 'EXPIRED')),
    expires_at      timestamptz NOT NULL,
    idempotency_key text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT holds_user_idempotency_key UNIQUE (user_id, idempotency_key)
);

CREATE UNIQUE INDEX holds_one_active ON holds (event_id, user_id) WHERE status = 'ACTIVE';
CREATE INDEX holds_active_expiry ON holds (expires_at) WHERE status = 'ACTIVE';

-- +goose Down
DROP TABLE holds;
DROP TABLE event_seats;
DROP TABLE event_inventory;
