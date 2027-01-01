# Phase 2: Seat inventory v1 (PostgreSQL arbiter)

Date: 2027-01-01 · Status: draft for approval · Parent spec: `2026-12-06-seated-ticketing-design.md` (§4, §5.2, §5.3, §6, §9)

## 1. Intent

Phase 2 is the core of the project: many buyers racing for the same seats, and the system deciding,
correctly, who gets each one. A logged-in buyer picks seats on the map, presses **Hold seats**, and
either gets a 10-minute hold with a countdown or is told exactly which seats someone else just took.
Everyone else sees those seats as unavailable.

This is the first Go service. It is built so that the Phase 8 switch to Redis is an infrastructure
change behind a port, not a rewrite.

**Success means** the exit check passes: N concurrent hold requests on overlapping seats produce exactly
one winner per contested seat, and every request is all-or-nothing. Two real browsers show the same
behaviour.

## 2. Goals, non-goals, anti-goals

**Goals**
- The Go foundation:
  - a shared Go platform module (config, logging, OTel, health, graceful shutdown, gRPC server with
    error mapping, pgx pool, embedded migrations, test Postgres);
  - `go.work`;
  - Go code generated from the same protos;
  - an architecture lint for Go;
  - a Go Dockerfile and a CI job.
- `seat-inventory` service (Go):
  - availability snapshot, hold, release and get-my-hold;
  - an expiry sweeper;
  - fencing by `hold_id`, idempotent holds, and the per-account cap (I6) enforced inside the hold
    transaction.
- Gateway routes plus the web UI:
  - the Hold button works;
  - a countdown;
  - Release;
  - seats held by others or sold are greyed out;
  - clear conflict feedback.
- Named concurrency tests for §6: the same-seat race, overlapping sets in opposite order (no deadlock
  failure), idempotent retry, and the sweeper racing a release.

**Non-goals (this phase)**
- Kafka, outbox and inbox. They move to Phase 3, where order and payment need them too (the owner chose
  option B).
- `ConfirmHold`, `GetHold`-for-order and SOLD transitions. Phase 3 is their first consumer.
- Realtime pushes and the snapshot `seq`. Phase 5 is their first consumer.
- Redis (Phase 8). Checkout and payment (Phase 3).

**Anti-goals** (failures even if it "works")
- A seat with two live holds, or a hold that is half applied.
- Someone other than the owner releasing a hold.
- The 6-seat cap living only in the UI.
- Deadlocks surfacing to users as 500s.
- Domain code importing pgx, grpc or OTel.

## 3. Constraints

- The global rules from the parent spec and `CLAUDE.md` apply:
  - one PostgreSQL instance, one DB per service (`inventory`, owned by role `inventory`);
  - layers `domain → application → infrastructure/interface`;
  - gRPC inside, REST at the gateway;
  - IDs are UUIDv7 strings;
  - timestamps are ISO-8601 strings over gRPC;
  - every gateway error body is `{ error: { code, message, details? } }`.
- Proto package `ticketing.inventory.v1`, linted and breaking-checked by buf like the others.
- The Go service must produce the same error contract as the TS platform, so the gateway needs no
  special case:
  - DomainError kinds map to the same gRPC codes;
  - details go in metadata `x-error-details` as JSON.
- User identity reaches inventory the way the parent spec §8 says: the gateway verifies the JWT and
  passes `user_id` in gRPC metadata (`x-user-id`). Inventory trusts it (in-cluster trust; mTLS is a CR).
- `infra/postgres/init.sql` runs only when the volume is first created. Adding the `inventory` DB must
  also work on an existing volume, without making the user wipe data.

## 4. Approaches

**How seats reach inventory in Phase 2** (the owner's decision):

| Option | Trade-off |
|---|---|
| A. Kafka now: catalog outbox publishes `EventPublished`, inventory consumes it through an inbox | Matches the final architecture, but makes Phase 2 huge: Go foundation, Kafka, outbox/inbox, arbiter and UI at once |
| **B. Lazy materialization (chosen)**: on first access to an event, inventory calls catalog `GetEventLayout` over gRPC and inserts the seat rows idempotently | Keeps Phase 2 focused on contention. A temporary runtime dependency on catalog at first touch. Phase 3 replaces it with `EventPublished` when Kafka arrives for order and payment |

**Arbiter**: the parent spec fixes PostgreSQL now and Redis in Phase 8. Holding sits behind an
application port, `SeatHoldStore`, so Phase 8 swaps only the adapter.

## 5. Design

### 5.1 Data (database `inventory`)

- **`event_inventory`**: `event_id` PK, `materialized_at`. It marks an event whose seats are loaded.
- **`event_seats`**:
  - columns: `event_id`, `seat_id`, `section_id`, `status` (`AVAILABLE`|`HELD`|`SOLD`), `hold_id` (null
    unless HELD);
  - PK `(event_id, seat_id)`;
  - check constraint: `status='HELD'` ⇔ `hold_id IS NOT NULL`;
  - SOLD exists in the enum now but nothing writes it until Phase 3.
- **`holds`**:
  - columns: `id`, `event_id`, `user_id`, `seat_ids` (uuid[]), `status`
    (`ACTIVE`|`RELEASED`|`EXPIRED`), `expires_at`, `idempotency_key`, `created_at`;
  - unique `(user_id, idempotency_key)`;
  - partial unique index on `(event_id, user_id) WHERE status='ACTIVE'`, which enforces one live hold per
    user per event (parent spec §5.3) in the database, not just in code.

### 5.2 Materialization (option B)

- Any use case touching an event whose `event_inventory` row is missing runs materialization first:
  1. Call catalog `GetEventLayout(event_id, include_draft=false)`.
  2. In one transaction, insert every seat as AVAILABLE with `ON CONFLICT DO NOTHING`, then insert the
     `event_inventory` row the same way.
- Two concurrent first requests both succeed and produce one copy.
- Catalog errors map as follows:
  - catalog NOT_FOUND (missing or draft event) → NOT_FOUND;
  - catalog down → UNAVAILABLE (503 at the gateway).
- Catalog is behind an application port (`LayoutSource`), so Phase 3 can replace the trigger without
  touching use cases.

### 5.3 Hold (the arbiter)

`HoldSeats(event_id, seat_ids, idempotency_key)`, with the user from metadata, runs in one
READ COMMITTED transaction. Its first statement takes a per-(event, user) transaction-scoped advisory
lock (`pg_advisory_xact_lock`), so one user's concurrent Holds for one event run one at a time. The
steps below are listed by meaning; in code the validation runs before the transaction, and the
idempotency lookup (step 1) runs after the seat locks of step 4. A concurrent retry with the same key
has already waited on the advisory lock for the first request to commit, so it sees that hold.

1. **Idempotency.** If `(user_id, idempotency_key)` exists:
   - same event and same seat set, hold still ACTIVE → return it again, with `ttl_seconds` recomputed;
   - same request, but the hold is no longer ACTIVE (replaced, released or expired) → conflict
     "Hold is no longer active", with `details.holdStatus`. This gives 409, so a late retry of an old click
     never starts a countdown for seats the user no longer holds. *(My call.)*
   - different request → INVALID_ARGUMENT "Idempotency key reused with a different request".
2. **Validate.**
   - 1 to 6 distinct seats (I6 cap, default 6, configurable);
   - every seat belongs to the event. Otherwise → INVALID_ARGUMENT.
3. **Replace the old hold.** The user's existing ACTIVE hold for this event is released in the same
   transaction. Changing a selection is release + new hold (parent spec §5.3), done atomically so the
   user never holds two sets. If step 5 ends in a conflict, the whole transaction rolls back and the
   old hold stays as it was, so a failed change never loses the seats the user already had.
   **A replacement inherits the old hold's deadline** (*the owner's decision*, following the parent spec's
   "hold is never extended"). The user can change seats freely, but the clock does not reset. Only after a
   Release or an expiry, when the seats have gone back to everyone, does a new Hold get a fresh 10 minutes.
   This blocks holding seats forever by pressing Hold repeatedly, and it fixes what Phase 3 inherits: the
   payment window equals the remaining hold time.
4. **Lock the seats in a fixed order.**
   - `SELECT … FROM event_seats WHERE event_id=$1 AND seat_id = ANY($2) ORDER BY seat_id FOR UPDATE`.
   - Taking row locks in sorted order means two requests on overlapping sets queue instead of
     deadlocking.
   - A deadlock (40P01) or serialization error still gets one retry as a safety net.
5. **Decide.**
   - If any locked seat is not AVAILABLE, roll back and return **conflict**, listing them:
     `details.unavailableSeatIds`. That gives a gRPC code that becomes 409.
   - Otherwise `UPDATE … SET status='HELD', hold_id=$h` and insert the hold. Its `expires_at` is the
     replaced hold's `expires_at` when step 3 released one, and `now() + 10 min` otherwise.

Also my calls, settled after the builder check:

- **Lock order with a replace.** The old hold's seats and the new seats are locked together in one sorted
  `FOR UPDATE`, so a replace cannot deadlock against another buyer.
- **Concurrent requests from one user.** Two requests from the same user with different keys serialize
  on the per-(event, user) advisory lock taken first in the transaction. The later one reads the earlier
  one's committed hold and replaces it, inheriting its deadline. Release and the sweeper never take that
  lock, so the lock order (user lock, then hold rows, then seat rows) stays acyclic. A unique violation
  on `holds_one_active` or `(user_id, idempotency_key)` still gets one retry as a safety net.
- **Cap.** The cap is service config (`HOLD_SEAT_CAP`, default 6).
- **Return after login.** The web passes `?next=/events/<id>` to `/login` and returns there.

This gives all-or-nothing per request (I2) and exactly one winner per seat. The
conditional state check happens under the row lock, so a loser that was waiting sees the winner's
committed row.

Returned: `hold_id`, `seat_ids`, `expires_at`, and `ttl_seconds`. The client counts down from
`ttl_seconds` so clock skew between browser and server doesn't matter.

### 5.4 Release, get-my-hold, expiry

- **`ReleaseHold(hold_id)`** is fenced (I3):
  - Seats go back to AVAILABLE only `WHERE hold_id=$1 AND status='HELD'`, and only when the hold belongs
    to the caller and is ACTIVE.
  - Someone else's hold, or an unknown one → NOT_FOUND, which doesn't reveal that it exists.
  - Releasing an already released or expired hold → success with no change (idempotent).
- **`GetMyHold(event_id)`** returns the caller's ACTIVE hold or NOT_FOUND. The UI uses it to restore the
  countdown after a reload.
- **Sweeper.**
  - A goroutine on a ticker (default every 5 s). Each batch:
    1. `UPDATE holds SET status='EXPIRED' WHERE id IN (SELECT id FROM holds WHERE status='ACTIVE' AND expires_at <= now() ORDER BY expires_at LIMIT n FOR UPDATE SKIP LOCKED)`.
    2. Free their seats with the same fencing (`hold_id = … AND status='HELD'`).
  - `SKIP LOCKED` lets several replicas sweep without blocking each other, and lets a sweep run while
    holds are being made.
  - A seat can look held for up to one tick after expiry. That is accepted.
  - It stops cleanly on shutdown.

### 5.5 Availability snapshot

`GetAvailability(event_id)` returns the seats that are not available, as `{seat_id, status}` (HELD or
SOLD). The list is usually small, and the layout already lists every seat. The gateway serves it at
`GET /events/:id/availability` with `Cache-Control: no-store`, unlike the cacheable layout, following the
static/dynamic split in the parent spec §5.2. There is no `seq` until Phase 5.

### 5.6 Gateway

All routes below are behind JWT except availability, which is public. The gateway sets `x-user-id` from
the token.

- `GET /events/:id/availability` (public, no-store).
- `POST /events/:id/holds` with body `{ seatIds, idempotencyKey }`:
  - 201 `{ holdId, seatIds, expiresAt, ttlSeconds }`;
  - 409 with `details.unavailableSeatIds`;
  - 400 for cap or validation errors.
- `GET /events/:id/holds/me` returns 200 with the hold, or 404.
- `DELETE /holds/:id` returns 204.

### 5.7 Web

On `/events/[id]`:

- **Availability fetches.** The browser loads availability and `holds/me` after the page loads. It
  reloads availability:
  - when a section opens;
  - after a hold, release or conflict;
  - every 15 s while the tab is visible. This is a stand-in until Phase 5 realtime.
- **Seat states.** Seats held by others, or sold, are greyed and not selectable. Seats in your hold show
  as "yours" (the Held/Sold legend styles from Phase 1 get used now).
- **Hold seats.**
  - Not logged in → go to `/login` and come back.
  - On success the panel shows the hold with an mm:ss countdown and a **Release** button. Changing the
    selection and pressing Hold again replaces the hold (server-side, §5.3). The countdown continues from
    the old deadline, and the panel says so ("Seats changed. Your time keeps running.").
  - On 409, the taken seats are removed from the selection and greyed, and a message names them
    ("Just taken: 101 · A3"). Availability is reloaded.
  - At 0:00 the hold is shown as expired and availability is reloaded.
- **Idempotency key.** One fresh key per Hold click, reused by the client's own retry of that click.
- **Seat cap.** The 6-seat UI cap stays as a hint. The server is now the authority.

### 5.8 Go foundation (shape only; versions verified at plan time)

- `go.work` at the root, containing:
  - the Go platform module;
  - the Go contracts module, generated by buf alongside the TS output;
  - `services/seat-inventory`.
- The service layout mirrors the TS services: `internal/domain`, `internal/application`,
  `internal/infrastructure`, `internal/interface`, and `cmd/seat-inventory`.
- A domain aggregate `EventInventory` with `Hold` holds the pure rules (cap, all-or-nothing decision,
  fencing checks). The SQL adapter enforces the same rules atomically.
- Compose adds `seat-inventory` to the `apps` profile. CI adds Go lint, vet, test and the architecture
  lint to the existing pipeline, and adds the image to the docker matrix.

### 5.9 Tests

- **Domain unit tests:** cap, distinct seats, release fencing, expiry.
- **Integration tests** against Testcontainers Postgres:
  - materialization is idempotent under two concurrent first calls;
  - hold and release happy paths;
  - idempotent retry returns the same hold;
  - a reused key with different seats is rejected;
  - one live hold per user (a new hold replaces the old);
  - a replacement keeps the old `expires_at`, overlapping or not; after a Release, a new hold gets a fresh
    10 minutes;
  - a replacement that conflicts leaves the old hold ACTIVE and unchanged;
  - non-owner release → NOT_FOUND;
  - sweeper expiry frees seats.
- **Concurrency tests, named after §6:**
  - **Same-seat race:** 50 goroutines, overlapping random sets over a small seat pool. Check that every
    request is all-or-nothing, that no seat is in two ACTIVE holds, and that each contested seat has
    exactly one winner.
  - **Opposite-order sets:** {A,B} versus {B,A} repeated. No deadlock error reaches the caller.
  - **Sweeper versus release:** both race on an expired hold. Seats end AVAILABLE once, and there is no
    error.
- **Gateway e2e** with a stubbed inventory client:
  - 409 carries `unavailableSeatIds`;
  - availability is no-store;
  - holds require auth.
- **Playwright:** two browser contexts. A holds 105 · A1; B sees it greyed; B's hold including it gets
  the conflict message.
- The controller's real-browser self-test runs after the web work.

## 6. Exit check

- The same-seat race test passes with exactly one winner per contested seat, in CI and locally.
- Two browsers reproduce the conflict through the real stack.
- A hold shows up as a trace gateway → seat-inventory → pg in Grafana. The first one also shows the
  catalog call.

## 6a. Carried over from the Phase 0–1 final review

- **Catalog publish becomes conditional:** `UPDATE … WHERE status='DRAFT'`, with the row count checked.
  Two concurrent publishes then yield exactly one success and one `EventPublished`. Phase 3's outbox
  relies on that, and inventory materializes only published layouts.

## 7. Left to the builder

Each choice gets one line of reasoning in the plan:

- Go version and libraries: gRPC, pgx, migration tool, OTel, Testcontainers, architecture lint.
- The Go contracts module path and how buf generates it.
- How the `inventory` DB gets created on existing volumes.
- Sweeper interval and batch size.
- Exact proto message names.

## 8. Calls I made (for review)

- `ConfirmHold` and `seq` are deferred to their first consumers (Phases 3 and 5). This follows the
  Phase 0–1 rule "nothing built before it is used".
- A new hold replaces the user's old one inside the same transaction, rather than having the client
  release first. It is atomic, and it keeps the one-live-hold index from ever rejecting a legitimate
  change.
- Sorted `FOR UPDATE` plus a single retry, instead of SERIALIZABLE isolation. It is simpler to reason
  about, and it shows the classic lock-ordering technique.
- Availability lists non-available seats only, with no-store, and the UI polls every 15 s until
  realtime exists.
- The countdown uses `ttl_seconds`, not wall-clock `expires_at`.
- An idempotent retry whose hold is no longer ACTIVE returns 409 "Hold is no longer active", not the
  dead hold (raised by the builder check).
