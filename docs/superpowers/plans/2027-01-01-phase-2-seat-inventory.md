# Phase 2: Seat Inventory v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the first Go service, `seat-inventory`. It decides who gets each seat with PostgreSQL as the arbiter, and it is wired through the gateway into the seat map: Hold, countdown, Release, and greyed-out taken seats.

**Architecture:**
- **Go foundation.** A Go workspace (`go.work`) holds:
  - a generated Go contracts module;
  - a shared Go platform module, which mirrors `@ticketing/platform`: config, logging, OTel, the error contract, the gRPC server, pgx and migrations;
  - the service itself, with the same `domain → application → infrastructure/interface` layers as the TS services.
- **Hold transaction.** The application layer runs each hold inside a unit-of-work transaction.
  - The domain decides; the Postgres adapter supplies locked rows (`FOR UPDATE` in a fixed order).
  - Seats are materialized lazily from catalog's `GetEventLayout` (option B).

**Tech Stack:**
- Go 1.27 (the current stable is go1.27.5, per `go.dev/dl`; the local go1.24.4 fetches it through `GOTOOLCHAIN=auto`).
- Go libraries, with the latest versions from `proxy.golang.org` on 2027-01-01:
  - `google.golang.org/grpc` v1.86.0, `google.golang.org/protobuf` v1.36.12, `protoc-gen-go-grpc` v1.6.2;
  - `github.com/jackc/pgx/v5` v5.14.1, `github.com/pressly/goose/v3` v3.30.2;
  - `go.opentelemetry.io/otel` v1.48.0, `otelgrpc` v0.73.0, `github.com/exaring/otelpgx` v0.14.0;
  - `github.com/testcontainers/testcontainers-go` (and `/modules/postgres`) v0.45.0;
  - `github.com/caarlos0/env/v11` v11.4.2, `github.com/google/uuid` v1.6.0 (`NewV7`);
  - `golangci-lint` v2.16.0, which does the architecture lint through `depguard`.
- The existing NestJS gateway and Next.js web.

**Spec:** `docs/superpowers/specs/2027-01-01-phase-2-seat-inventory-design.md` (parent: `docs/superpowers/specs/2026-12-06-seated-ticketing-design.md`)

## Global Constraints

- Root and service `CLAUDE.md` rules apply.
  - Shared behaviour goes in shared packages. For Go that is `packages/platform-go`; never copy it into the service.
  - Comment only the non-obvious WHY.
  - Tests come first for behaviour changes.
  - Search with `rg`, not grep.
  - Commits have **no** `Co-Authored-By` trailer.
- Go module paths are rooted at `github.com/lieucongduy182/ticketing-microservices`:
  - `…/packages/contracts-go`
  - `…/packages/platform-go`
  - `…/services/seat-inventory`
- Layers. Architecture lint (`depguard`) enforces these, and CI fails on a violation:
  - `internal/domain` imports only the standard library and `platform-go/domainerr`;
  - `internal/application` never imports `internal/infrastructure`, `internal/interface`, pgx, grpc or otel.
- Proto package `ticketing.inventory.v1` follows full buf `STANDARD` lint: unique `…Request` / `…Response` per RPC. Timestamps are ISO-8601 strings, IDs are UUIDv7 strings, and there is no `google.protobuf.Timestamp`.
- User identity travels in gRPC metadata `x-user-id`, set by the gateway from the verified JWT `sub`. Inventory trusts it.
- The error contract matches the TS platform (`packages/platform/src/errors/grpc-status.ts`):
  - NOT_FOUND→NOT_FOUND, VALIDATION→INVALID_ARGUMENT, CONFLICT→ALREADY_EXISTS, UNAUTHORIZED→UNAUTHENTICATED, FORBIDDEN→PERMISSION_DENIED.
  - `details` travel as JSON in trailer metadata `x-error-details`, for domain errors only.
  - Unexpected errors → INTERNAL with the message `Internal error`, logged without SQL parameters.
  - Upstream catalog unavailable → UNAVAILABLE.
- Hold rules (from the spec):
  - The cap comes from `HOLD_SEAT_CAP`, default 6. Seats must be distinct, 1 to cap of them.
  - TTL comes from `HOLD_TTL`, default 10m.
  - **A replacement inherits the replaced ACTIVE hold's `expires_at`.** A hold with no live predecessor gets `now + TTL`.
  - There is one ACTIVE hold per (event, user), enforced by a partial unique index.
  - Idempotency:
    - `(user_id, idempotency_key)` is unique;
    - a retry of the same request while the hold is ACTIVE returns it with `ttl_seconds` recomputed;
    - once the hold is not ACTIVE → CONFLICT "Hold is no longer active" with `details.holdStatus`;
    - a different request under the same key → VALIDATION "Idempotency key reused with a different request".
  - Fencing: seats are freed only `WHERE hold_id=$1 AND status='HELD'`. A non-owner or unknown hold → NOT_FOUND.
  - A conflict returns CONFLICT "Seats are no longer available" with `details.unavailableSeatIds` (sorted).
- Lock order is always the per-(event, user) advisory lock (Hold only), then the hold row(s), then seat rows sorted by `seat_id`. A deadlock (`40P01`), a serialization failure (`40001`) or a unique violation (`23505`) on `holds_one_active` or `holds_user_idempotency_key` gets **one** transaction retry.
- Ports: seat-inventory gRPC `50053`, HTTP health `4003`. Gateway env `INVENTORY_GRPC_URL`. Database and role are both `inventory`, with the password in `INVENTORY_DB_PASSWORD` in the root `.env`.
- Sweeper defaults: `SWEEP_INTERVAL=5s`, `SWEEP_BATCH=100`, using `FOR UPDATE SKIP LOCKED`.
- Gateway routes:
  - `GET /events/:id/availability`: public, `Cache-Control: no-store`.
  - `POST /events/:id/holds` `{seatIds, idempotencyKey}` → 201.
  - `GET /events/:id/holds/me` → 200 or 404.
  - `DELETE /holds/:id` → 204.
- Web:
  - reloads availability every 15 s while the tab is visible;
  - counts down from `ttlSeconds`;
  - sends one fresh `crypto.randomUUID()` idempotency key per Hold click.
- Every shell command that uses Node is prefixed `source ~/.nvm/nvm.sh && nvm use >/dev/null &&`. Never touch the host Postgres on 127.0.0.1:5432; compose Postgres is on 5433.

## Review Focus

1. **A buyer's retry after a network blip.** The same idempotency key returns the same hold, never a second one. After a replacement, the old key's retry gets 409, not a countdown for seats the buyer no longer holds. Pinned in Task 5 and Task 6.
2. **Changing seats near the end of the timer.** The countdown does not reset, and a replacement that conflicts leaves the old hold untouched. Pinned in Task 5 and Task 6, and shown in the UI in Task 11.
3. **`?next=` after login.** It must only accept a same-site path (`/…` but not `//…` or `/\…`). Otherwise login becomes an open redirect. Pinned in Task 11.
4. **Catalog down on the first visit to an event.** The gateway answers 503 with the envelope, never 500 and never a half-materialized event. Pinned in Task 7.
5. **A hold whose deadline passed but which the sweeper has not yet reached.** `GetMyHold` reports none. A new hold by the same user gets a fresh TTL, not an already-past deadline. Pinned in Task 5.

---

### Task 1: Inventory contract, Go generation and the Go workspace

**Files:**
- Create: `proto/ticketing/inventory/v1/inventory.proto`, `proto/buf.gen.go.yaml`, `packages/contracts-go/go.mod`, `packages/contracts-go/gen/**` (generated), `packages/contracts-go/contracts_test.go`, `go.work`
- Modify: `proto/buf.gen.yaml` (add ts-proto `addGrpcMetadata=true`), `packages/contracts/package.json` (`gen` runs both templates; export `./inventory/v1`), `packages/contracts/src/loader.spec.ts`, `packages/contracts/src/gen/**` (regenerated), `.gitignore` if needed

**Interfaces:**
- Produces: proto service `InventoryService`:
  - `GetAvailability(GetAvailabilityRequest{event_id}) → GetAvailabilityResponse{repeated SeatState seats}`, where `SeatState{seat_id, SeatStatus status}` and `enum SeatStatus { SEAT_STATUS_UNSPECIFIED=0; SEAT_STATUS_HELD=1; SEAT_STATUS_SOLD=2; }`.
  - `HoldSeats(HoldSeatsRequest{event_id, repeated seat_ids, idempotency_key}) → HoldSeatsResponse{Hold hold}`.
  - `ReleaseHold(ReleaseHoldRequest{hold_id}) → ReleaseHoldResponse{}`.
  - `GetMyHold(GetMyHoldRequest{event_id}) → GetMyHoldResponse{Hold hold}`.
  - `Hold{id, event_id, repeated seat_ids, expires_at, int32 ttl_seconds}`.
- Produces: TS `@ticketing/contracts/inventory/v1` (`InventoryServiceClient` whose methods take an optional `Metadata`), and `protoFile('inventory')`.
- Produces: Go packages `…/packages/contracts-go/gen/ticketing/{identity,catalog,inventory}/v1`.

- [ ] **Step 1: Write the failing tests.**
  - The TS `loader.spec.ts` case `loads the inventory proto` expects `protoFile('inventory')` to load and the package `ticketing.inventory.v1` to contain `InventoryService`.
  - Go `contracts_test.go`, `TestInventoryContract`, builds a `inventoryv1.HoldSeatsRequest{EventId:"e", SeatIds:[]string{"a"}, IdempotencyKey:"k"}`, marshals and unmarshals it with `proto.Marshal`, and asserts the fields are equal. It also references `inventoryv1.InventoryService_ServiceDesc.ServiceName == "ticketing.inventory.v1.InventoryService"`.
- [ ] **Step 2: Run the tests and see them fail.**
  - `pnpm --filter @ticketing/contracts test` → FAIL (no inventory proto).
  - `go test ./packages/contracts-go/...` → FAIL (package missing).
- [ ] **Step 3: Write the proto and the Go template.**
  - `buf.gen.go.yaml` uses managed mode `go_package_prefix: github.com/lieucongduy182/ticketing-microservices/packages/contracts-go/gen` with `paths=source_relative`.
  - `protoc-gen-go` and `protoc-gen-go-grpc` are pinned as `tool` directives in `packages/contracts-go/go.mod` and invoked through `go tool`, with no global installs. Check buf v2's `local:` array form and `go tool` with Context7.
  - The TS template is untouched apart from `addGrpcMetadata=true`; check the option name with Context7 (ts-proto).
  - `go.work` uses `./packages/contracts-go`. Later tasks add their modules.
- [ ] **Step 4: Run the tests and see them pass.**
  - `pnpm --filter @ticketing/contracts gen && git status --short packages/contracts packages/contracts-go` shows only the expected generated files.
  - `pnpm --filter @ticketing/contracts exec buf lint ../../proto` → no output.
  - `pnpm --filter @ticketing/contracts test` → PASS.
  - `go test ./packages/contracts-go/...` → `ok`.
  - Root `pnpm typecheck` → 10/10. The existing clients still compile because the metadata parameter is optional.
- [ ] **Step 5: Commit** `feat(contracts): inventory proto, Go generation and go.work`.

### Task 2: Go platform module

**Files:**
- Create in `packages/platform-go/`:
  - `go.mod`;
  - `domainerr/domainerr.go` and its test;
  - `grpcx/errors.go` (unary interceptor) and its test;
  - `grpcx/server.go` (server, health, serve-with-shutdown);
  - `config/config.go`;
  - `logx/logx.go` (slog JSON);
  - `telemetry/telemetry.go`;
  - `pg/pg.go` (pgxpool with otelpgx, `Migrate(ctx, url, fs.FS)` using goose);
  - `pg/testdb/testdb.go` (Testcontainers Postgres plus migrations) and its test.
- Modify: `go.work` (add the module).

**Interfaces:**
- Produces: `domainerr`:
  - `type Kind string` with constants `NotFound`, `Validation`, `Conflict`, `Unauthorized`, `Forbidden`, spelled `"NOT_FOUND"`, `"VALIDATION"` and so on, the same as the TS `DomainErrorCode`;
  - `type Error struct{ Kind Kind; Message string; Details map[string]any }`, implementing `error`;
  - constructors `NotFoundf(msg string) *Error`, `Validation(msg string, details map[string]any) *Error`, `Conflict(msg string, details map[string]any) *Error`;
  - `var ErrUpstreamUnavailable = errors.New("upstream unavailable")`.
- Produces: `grpcx`:
  - `ErrorInterceptor(log *slog.Logger) grpc.UnaryServerInterceptor`;
  - `NewServer(log *slog.Logger, opts ...grpc.ServerOption) *grpc.Server`, with the otelgrpc stats handler, the error interceptor and gRPC health registered;
  - `Serve(ctx context.Context, srv *grpc.Server, grpcAddr, httpAddr string, log *slog.Logger) error`, which serves gRPC plus HTTP `GET /healthz` → 200 `{"status":"ok"}` and stops gracefully on ctx cancel;
  - `UserID(ctx context.Context) (string, error)`, which reads `x-user-id` and returns `domainerr` Unauthorized when it is missing.
- Produces:
  - `config.Load[T any]() (T, error)` (caarlos0/env);
  - `logx.New(service string) *slog.Logger`;
  - `telemetry.Setup(ctx, service string) (shutdown func(context.Context) error, err error)`, where the OTLP HTTP endpoint comes from standard OTel env;
  - `pg.NewPool(ctx, url string) (*pgxpool.Pool, error)`;
  - `pg.Migrate(ctx, url string, migrations fs.FS) error`;
  - `testdb.New(t *testing.T, migrations fs.FS) string`, which returns the URL of a migrated database and cleans up with `t.Cleanup`.

- [ ] **Step 1: Write the failing tests.**
  - `TestErrorInterceptor_MapsKinds` is table-driven over the five kinds and asserts `status.Code(err)` and `status.Convert(err).Message()`.
  - `TestErrorInterceptor_DetailsTrailer` checks that a Validation error with `{"missingSections":["201"]}` sets trailer `x-error-details` to exactly that JSON. It uses `grpc.SetTrailer` via an in-process server (`bufconn`).
  - `TestErrorInterceptor_NoDetailsForUnexpected` checks that `fmt.Errorf("Failed query: … params: victim@example.com")` becomes INTERNAL `Internal error` with no trailer, and that the captured log output does not contain `victim@example.com`.
  - `TestErrorInterceptor_Unavailable` checks that `fmt.Errorf("x: %w", domainerr.ErrUpstreamUnavailable)` becomes UNAVAILABLE.
  - `TestUserID` covers metadata present and absent.
  - `TestTestDB_Migrates` uses an in-test `fstest.MapFS` migration creating table `t` and asserts `SELECT count(*) FROM t` works. It is skipped under `-short`.
- [ ] **Step 2: Run them and see them fail.** `go test ./packages/platform-go/...` → FAIL (undefined).
- [ ] **Step 3: Implement the packages** against the signatures above.
  - Logging an unexpected error logs its type and, when it unwraps to a `*pgconn.PgError`, its `Code` and `Message`, never `err.Error()` of a wrapped query error. WHY: pgx and driver messages can embed parameters.
  - Check the otelgrpc and otelpgx wiring with Context7.
- [ ] **Step 4: Run and see them pass.**
  - `go test ./packages/platform-go/...` → `ok`, with the Testcontainers test running.
  - `go vet ./packages/platform-go/...` → clean.
- [ ] **Step 5: Commit** `feat(platform-go): shared Go platform (errors, grpc server, pg, telemetry)`.

### Task 3: Go tooling in CI: architecture lint, Makefile, Go job

**Files:**
- Create: `.golangci.yml`, `scripts/depguard-fixture/` (a tiny throwaway-free fixture, described below)
- Modify: `Makefile` (`go-test`, `go-lint`, and include them in `test` and `lint`), `.github/workflows/ci.yml`, root `CLAUDE.md` (Commands: Go commands), `.gitignore`

**Interfaces:**
- Produces:
  - `make go-test` runs `go test -race ./packages/contracts-go/... ./packages/platform-go/... ./services/...`, tolerating the directory not existing yet if that is needed;
  - `make go-lint` runs `golangci-lint run` over the same modules, plus `go vet`.
- Produces: `depguard` rules keyed by file path:
  - `**/internal/domain/**` denies `github.com/jackc`, `google.golang.org/grpc`, `go.opentelemetry.io`, `github.com/pressly` and `…/internal/{application,infrastructure,interface}`;
  - `**/internal/application/**` denies `github.com/jackc`, `google.golang.org/grpc`, `go.opentelemetry.io` and `…/internal/{infrastructure,interface}`;
  - any package under `services/X` importing `…/services/Y` with Y ≠ X is denied. If `depguard` cannot express that, add an explicit deny per known service and note it in the config.

- [ ] **Step 1: Write a failing lint fixture.**
  - Fixture module `scripts/depguard-fixture/services/x/internal/domain/bad.go` imports `github.com/jackc/pgx/v5`.
  - `make go-lint-fixture` runs golangci-lint on it and **expects failure**, mirroring the existing depcruise fixture at `scripts/depcruise-fixture`. The fixture is excluded from the normal `go-lint`.
- [ ] **Step 2:** `make go-lint-fixture` before `.golangci.yml` exists → reports no depguard error, so the target fails its expectation.
- [ ] **Step 3: Write `.golangci.yml`** (v2 format; check it with Context7) and the Makefile targets.
  - Add a CI job `go`: `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1` with `persist-credentials: false`, then `actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5 # v7.1.0` with `go-version-file: go.work` and `cache-dependency-path: '**/go.sum'`, then `golangci/golangci-lint-action@7ea8a6a1a5d2fe712d3dd4b2c555144a110eb5b6 # v10.0.0` with `version: v2.16.0`, then `make go-lint-fixture`, then `make go-test`.
  - Add the same `setup-go` step to the `verify` job before `pnpm --filter @ticketing/contracts gen`, because generation now runs Go plugins.
  - Use the SHAs above verbatim; they were looked up with `gh api` on 2027-01-01.
- [ ] **Step 4: Verify.**
  - `make go-lint-fixture` → golangci-lint reports the depguard violation, so the target succeeds.
  - `make go-lint` → `0 issues`.
  - `make go-test` → `ok` for both modules.
- [ ] **Step 5: Commit** `ci: Go lint (depguard architecture rules), Go tests`.

### Task 4: seat-inventory domain

**Files:**
- Create: `services/seat-inventory/go.mod`, `services/seat-inventory/CLAUDE.md` (the service's rules, in the style of the other services), `internal/domain/hold.go`, `internal/domain/hold_test.go`
- Modify: `go.work`

**Interfaces:**
- Produces (package `domain`):
  - `type SeatStatus string` (`Available`, `Held`, `Sold`) and `type HoldStatus string` (`Active`, `Released`, `Expired`);
  - `type Seat struct{ ID, SectionID string; Status SeatStatus; HoldID string }`;
  - `type Hold struct{ ID, EventID, UserID, IdempotencyKey string; SeatIDs []string; Status HoldStatus; ExpiresAt, CreatedAt time.Time }`;
  - `type Policy struct{ Cap int; TTL time.Duration }`;
  - `func (p Policy) ValidateRequest(seatIDs []string) ([]string, error)`, which returns the seat IDs sorted and rejects bad input: a duplicate → Validation "Seat ids must be distinct", a count outside `[1,cap]` → Validation "Select between 1 and <cap> seats" with `details.cap`;
  - `func (h Hold) Live(now time.Time) bool`, which is `Status==Active && now.Before(ExpiresAt)`;
  - `func (h Hold) SameRequest(eventID string, sortedSeatIDs []string) bool`;
  - `func (h Hold) TTLSeconds(now time.Time) int32`, clamped to ≥0 and rounded up;
  - `func (p Policy) Deadline(now time.Time, replaced *Hold) time.Time`, which is `replaced.ExpiresAt` if `replaced != nil && replaced.Live(now)`, else `now.Add(p.TTL)`;
  - `func Decide(requested []string, locked []Seat, replacedHoldID string) error`, which returns:
    - Validation "Unknown seats" with `details.unknownSeatIds` when any requested seat is missing from `locked`;
    - Conflict "Seats are no longer available" with `details.unavailableSeatIds` (sorted) for seats that are not Available and not held by `replacedHoldID`;
    - nil otherwise;
  - `func (h Hold) ReleasableBy(userID string) error`, which returns NotFound "Hold not found" for another user.

- [ ] **Step 1: Write the failing tests.** `hold_test.go` holds table tests with these exact cases:
  - cap 6: 7 seats → Validation with `details["cap"]==6`; 0 seats → Validation; `["b","a"]` → `["a","b"]`; `["a","a"]` → Validation.
  - `Deadline`:
    - a live replaced hold expiring at `now+3m` → `now+3m`;
    - no replaced hold → `now+10m`;
    - a replaced hold that is Active but past its deadline → `now+10m` (Review Focus 5).
  - `Decide`:
    - a seat held by the replaced hold is allowed;
    - a seat held by another hold → Conflict listing it;
    - two unavailable seats `["c","a"]` → `unavailableSeatIds == ["a","c"]`;
    - an unknown seat → Validation.
  - `TTLSeconds`: 90.2 s left → 91; past → 0.
  - `ReleasableBy`: the owner → nil; someone else → NotFound.
- [ ] **Step 2:** `go test ./services/seat-inventory/...` → FAIL (undefined).
- [ ] **Step 3: Implement** `hold.go`. Errors come from `platform-go/domainerr`.
- [ ] **Step 4:** `go test ./services/seat-inventory/...` → `ok`; `make go-lint` → `0 issues`.
- [ ] **Step 5: Commit** `feat(seat-inventory): hold domain rules`.

### Task 5: seat-inventory application use cases

**Files:**
- Create: `internal/application/ports.go`, `internal/application/holds.go`, `internal/application/availability.go`, `internal/application/sweeper.go`, `internal/application/fake_test.go` (an in-memory `Store` with the same semantics), `internal/application/holds_test.go`

**Interfaces:**
- Consumes: the Task 4 domain.
- Produces the ports:
  - `type Store interface`:
    - `InTx(ctx, fn func(Tx) error) error`, which retries once on a retryable error as the adapter decides;
    - `IsMaterialized(ctx, eventID) (bool, error)`;
    - `Materialize(ctx, eventID string, seats []domain.Seat) error`;
    - `Unavailable(ctx, eventID) ([]domain.Seat, error)`.
  - `type Tx interface`:
    - `LockUser(eventID, userID string) error`, a per-(event, user) transaction-scoped lock taken first in Hold only;
    - `HoldByKey(userID, key string) (*domain.Hold, error)`;
    - `LockLiveOrActiveHold(eventID, userID string) (*domain.Hold, error)`, which locks the user's ACTIVE hold row;
    - `LockHold(holdID string) (*domain.Hold, error)`;
    - `LockExpired(now time.Time, limit int) ([]domain.Hold, error)`, with SKIP LOCKED;
    - `LockSeats(eventID string, sortedIDs []string) ([]domain.Seat, error)`;
    - `FreeSeats(holdID string) error`, fenced;
    - `SetHoldStatus(holdID string, s domain.HoldStatus) error`;
    - `TakeSeats(eventID, holdID string, seatIDs []string) error`;
    - `InsertHold(h domain.Hold) error`.
    - All `Tx` methods take the context captured by `InTx`.
  - `type LayoutSource interface{ Seats(ctx, eventID string) ([]domain.Seat, error) }`, which returns NotFound or an error wrapping `ErrUpstreamUnavailable`;
  - `Clock` and `IDs` (`NewID() string`).
- Produces the use cases, in `type Service struct` built by `NewService(store, layout, clock, ids, policy)`:
  - `Hold(ctx, userID, eventID string, seatIDs []string, key string) (domain.Hold, error)`;
  - `Release(ctx, userID, holdID string) error`;
  - `MyHold(ctx, userID, eventID string) (domain.Hold, error)`, which returns NotFound when there is no live hold;
  - `Availability(ctx, eventID) ([]domain.Seat, error)`;
  - `Sweep(ctx, limit int) (int, error)`;
  - `RunSweeper(ctx, interval time.Duration, limit int, log *slog.Logger)`, which ticks until ctx is done.
- `Hold` algorithm (in `InTx`; every step is from the spec §5.3):
  1. `ValidateRequest`, outside the tx, so an invalid request never calls catalog.
  2. `ensureMaterialized`, outside the tx.
  3. In the tx: `LockUser(eventID, userID)` first, a per-(event, user) advisory lock that serializes one user's concurrent Holds.
  4. `old := LockLiveOrActiveHold`.
  5. `LockSeats(union(requested, old.SeatIDs) sorted)`.
  6. `HoldByKey`, after the seat locks: same request + Live → return it; same request not Live → Conflict `details.holdStatus`; different → Validation.
  7. `Decide(requested, lockedRequested, old.ID)`.
  8. If old: `FreeSeats(old.ID)` and `SetHoldStatus(old.ID, Released | Expired-if-past)`.
  9. `deadline := policy.Deadline(now, old)`.
  10. `TakeSeats` and `InsertHold`.
- `Release`: `LockHold` → not found or `ReleasableBy` error → NotFound; if not Active → nil; else `FreeSeats` and `SetHoldStatus(Released)`.
- `Sweep`: `LockExpired` → for each hold, `FreeSeats` and `SetHoldStatus(Expired)`.

- [ ] **Step 1: Write failing tests with the fake store.** `holds_test.go` contains:
  - `TestHold_IdempotentRetryReturnsSameHold`: same id and `ttl_seconds` recomputed.
  - `TestHold_RetryAfterReplaceIsConflict`: K1 → H1, K2 replaces it, then K1 again → Conflict with `holdStatus:"RELEASED"`.
  - `TestHold_KeyReusedDifferentSeats`: Validation.
  - `TestHold_ReplacementKeepsDeadline`: hold at t0, replace at t0+4m, and the new `ExpiresAt == t0+10m`.
  - `TestHold_FreshTTLAfterRelease`.
  - `TestHold_ConflictKeepsOldHold`: the replacement includes a seat held by another user → Conflict, and the old hold is still Active with its seats HELD.
  - `TestHold_ExpiredUnsweptPredecessorGetsFreshTTL`.
  - `TestRelease_NonOwnerNotFound`.
  - `TestRelease_Idempotent`.
  - `TestMyHold_ExpiredIsNotFound`.
  - `TestSweep_ExpiresAndFrees`.
  - `TestHold_MaterializesOnce`: two calls → `LayoutSource.Seats` called once.
  - `TestHold_CatalogUnavailable`: the error wraps `ErrUpstreamUnavailable`.
- [ ] **Step 2:** `go test ./services/seat-inventory/internal/application/...` → FAIL.
- [ ] **Step 3: Implement** the ports and use cases per the algorithm above.
- [ ] **Step 4:** the tests → `ok`; `make go-lint` → `0 issues` (depguard keeps pgx and grpc out).
- [ ] **Step 5: Commit** `feat(seat-inventory): hold, release, availability and sweeper use cases`.

### Task 6: Postgres adapter, migrations and the concurrency tests

**Files:**
- Create:
  - `internal/infrastructure/postgres/migrations/00001_init.sql`;
  - `internal/infrastructure/postgres/migrations.go` (embed);
  - `internal/infrastructure/postgres/store.go`;
  - `internal/infrastructure/postgres/store_test.go` (integration, skipped under `-short`);
  - `internal/infrastructure/postgres/race_test.go`.

**Interfaces:**
- Consumes: the `application.Store` / `Tx` ports, `platform-go/pg`, `testdb`.
- Produces: `postgres.New(pool *pgxpool.Pool) *Store`, which implements `application.Store`, and `postgres.Migrations fs.FS`.
- Schema (spec §5.1):
  - **`event_inventory`**: `event_id uuid PK`, `materialized_at timestamptz not null default now()`.
  - **`event_seats`**:
    - columns `event_id uuid`, `seat_id uuid`, `section_id uuid not null`, `status text not null check (status in ('AVAILABLE','HELD','SOLD'))`, `hold_id uuid null`;
    - PK `(event_id, seat_id)`;
    - check `(status='HELD') = (hold_id is not null)`;
    - index on `(hold_id)`.
  - **`holds`**:
    - columns `id uuid PK`, `event_id uuid not null`, `user_id uuid not null`, `seat_ids uuid[] not null`, `status text not null check (...)`, `expires_at timestamptz not null`, `idempotency_key text not null`, `created_at timestamptz not null default now()`;
    - `unique (user_id, idempotency_key)`;
    - `create unique index holds_one_active on holds(event_id, user_id) where status='ACTIVE'`;
    - `create index holds_active_expiry on holds(expires_at) where status='ACTIVE'`.
- `InTx` uses READ COMMITTED and retries the whole function once on `40P01`, `40001`, or `23505` with constraint `holds_one_active` or `holds_user_idempotency_key`. `LockUser` is `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`. `LockSeats` is `SELECT … WHERE event_id=$1 AND seat_id = ANY($2) ORDER BY seat_id FOR UPDATE`.

- [ ] **Step 1: Write the failing integration tests.**
  - `store_test.go` runs the Task 5 behaviours end to end against Postgres: materialize idempotency, hold/release, idempotent retry, replacement deadline, non-owner release, and sweeper expiry.
  - `race_test.go`:
    - **`TestRace_SameSeatExactlyOneWinner`**: seed 10 seats. 50 goroutines, each a distinct user holding a random overlapping set of 1–4 seats, all released by one start barrier. Assert:
      - every call either succeeds with all its seats HELD by its hold, or gets Conflict and changed nothing;
      - no seat is HELD by two holds;
      - every seat that was contested is held by exactly one ACTIVE hold or is AVAILABLE;
      - `SELECT count(*) FROM event_seats WHERE status='HELD'` equals the sum of the winners' seat counts.
    - **`TestRace_OppositeOrderNoDeadlockError`**: 200 iterations of users A `{s1,s2}` and B `{s2,s1}` concurrently. No error other than Conflict ever reaches the caller.
    - **`TestRace_SweeperVersusRelease`**: an expired hold with Release and Sweep running concurrently 100 times. Both return no error, and the seats end AVAILABLE with the hold RELEASED or EXPIRED.
    - **`TestRace_SameUserTwoKeys`**: one user, two different keys, concurrently → exactly one ACTIVE hold afterwards, and neither call returns a 23505.
- [ ] **Step 2:** `go test ./services/seat-inventory/internal/infrastructure/...` → FAIL (no Store).
- [ ] **Step 3: Implement** the migrations and `Store`.
- [ ] **Step 4:** run `go test -race -count=3 ./services/seat-inventory/internal/infrastructure/...` → `ok` all 3 times. Paste the raw tail.
- [ ] **Step 5: Commit** `feat(seat-inventory): postgres arbiter with lock ordering and race tests`.

### Task 7: gRPC interface, catalog layout client and the runnable service

**Files:**
- Create: `internal/infrastructure/catalog/layout_source.go` and its test, `internal/interface/grpc/server.go` and its test, `internal/interface/grpc/mapping.go`, `cmd/seat-inventory/main.go`, `services/seat-inventory/.env.example`
- Modify: `Makefile` (`SERVICE_ENVS` adds seat-inventory)

**Interfaces:**
- Consumes: the Task 5 `Service`, the Task 6 `postgres.Store`, the Task 2 `grpcx`, and the Go catalog client from Task 1.
- Produces:
  - `catalog.NewLayoutSource(conn grpc.ClientConnInterface) application.LayoutSource`. It calls `GetEventLayout{event_id, include_draft:false}` and maps:
    - NOT_FOUND → domain NotFound "Event not found";
    - UNAVAILABLE and DEADLINE_EXCEEDED → wrap `ErrUpstreamUnavailable`;
    - the call runs with a 3 s deadline.
  - The gRPC `InventoryService` implementation reads the user with `grpcx.UserID`, except `GetAvailability`, which is public.
  - Env (`config.Load`): `DATABASE_URL`, `CATALOG_GRPC_URL`, `GRPC_PORT=50053`, `HTTP_PORT=4003`, `HOLD_SEAT_CAP=6`, `HOLD_TTL=10m`, `SWEEP_INTERVAL=5s`, `SWEEP_BATCH=100`, `OTEL_SERVICE_NAME=seat-inventory`.
  - `main` runs migrations, then the pool, the sweeper goroutine and `grpcx.Serve`, and shuts down on SIGINT/SIGTERM. The binary accepts a `healthcheck` argument that GETs `http://127.0.0.1:$HTTP_PORT/healthz` and exits 0 or 1, for distroless compose healthchecks.
  - Mapping: `Hold` → proto with `expires_at` as RFC 3339 with milliseconds and offset (`2006-01-02T15:04:05.000Z07:00`), and `ttl_seconds` from `TTLSeconds(now)`.

- [ ] **Step 1: Write the failing tests.**
  - `layout_source_test.go` uses a `bufconn` fake catalog: NOT_FOUND → NotFound; UNAVAILABLE → `errors.Is(err, ErrUpstreamUnavailable)`; a success maps seat and section IDs.
  - `server_test.go` uses `bufconn` with a real `Service` on `testdb` and a fake `LayoutSource`:
    - `HoldSeats` without `x-user-id` → UNAUTHENTICATED;
    - a conflicting hold → ALREADY_EXISTS with trailer `x-error-details` containing `unavailableSeatIds`;
    - `GetAvailability` lists HELD seats;
    - catalog down → UNAVAILABLE (Review Focus 4), and `event_inventory` still has no row.
- [ ] **Step 2:** `go test ./services/seat-inventory/...` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.**
  - The tests → `ok`.
  - Manual run, with the compose DB up:
    1. `make up` with catalog running (`pnpm --filter catalog dev`).
    2. Create the `inventory` DB locally via Task 8's init script, or run Task 8 first if that is simpler, and note that.
    3. `go run ./services/seat-inventory/cmd/seat-inventory`, then `grpcurl -plaintext -d '{"event_id":"<Demo Night id>"}' localhost:50053 ticketing.inventory.v1.InventoryService/GetAvailability` → `{}`.
  - Paste the output. If `grpcurl` is missing, use a tiny Go client test instead and say so.
- [ ] **Step 5: Commit** `feat(seat-inventory): gRPC server, catalog layout client, main`.

### Task 8: Containers, database bootstrap and CI image

**Files:**
- Create: `docker/go-service.Dockerfile`, `scripts/merge-env.sh`
- Modify: `infra/postgres/init.sql` (idempotent, adds inventory), `docker-compose.yml` (a `postgres-init` one-shot service; a `seat-inventory` service in the `apps` profile; `INVENTORY_GRPC_URL` for api-gateway), `.env.example` (`INVENTORY_DB_PASSWORD=inventory`), `Makefile` (`envs` runs `merge-env.sh` so existing `.env` files gain new keys), `.github/workflows/ci.yml` (docker matrix `seat-inventory`)

**Interfaces:**
- Produces: `init.sql` that is safe to run repeatedly:
  - roles are created through `DO $$ … IF NOT EXISTS … $$`;
  - databases through `SELECT 'CREATE DATABASE inventory OWNER inventory' WHERE NOT EXISTS (…) \gexec`;
  - `REVOKE CONNECT … FROM PUBLIC` for all three databases.
  - The `postgres-init` service (image `postgres:17`, `depends_on: postgres: service_healthy`) runs it with `psql` on every `up`. The Node and Go services depend on it with `condition: service_completed_successfully`. The `docker-entrypoint-initdb.d` mount is removed, so there is one bootstrap path.
- Produces: `merge-env.sh <example> <target>` appends keys present in the example and missing from the target. It never prints values and keeps the target at mode 600.
- Produces: the Go image:
  - the build stage is `golang:1.27` with `ARG SERVICE`, `go build -trimpath` and `CGO_ENABLED=0`;
  - the runtime is distroless static nonroot (check the current tag);
  - it exposes 50053 and 4003;
  - the compose healthcheck is `["CMD", "/app/seat-inventory", "healthcheck"]`;
  - ports are bound to `127.0.0.1`, with `restart: unless-stopped`.

- [ ] **Step 1: Write a failing check.** `scripts/merge-env.sh` has a bats-free shell test, `scripts/merge-env.test.sh`, which checks in a temp directory that a missing key is appended, an existing value is untouched, and the mode stays 600. Run it first: FAIL (the script is missing).
- [ ] **Step 2:** implement the script, then run the test → PASS.
- [ ] **Step 3: Implement** the compose, init and Dockerfile changes.
- [ ] **Step 4: Verify on the EXISTING volume, without a wipe.**
  1. `make up-all`: all services healthy, including `seat-inventory`, and `postgres-init` exited 0.
  2. `docker compose exec postgres psql -U postgres -Atc "select datname from pg_database order by 1"` includes `inventory`.
  3. Run `make up-all` again: `postgres-init` exits 0 again.
  4. `docker build --build-arg SERVICE=seat-inventory -f docker/go-service.Dockerfile .` succeeds. Report the image size.
- [ ] **Step 5: Commit** `feat(infra): seat-inventory container, idempotent DB bootstrap`.

### Task 9: Conditional publish in catalog (carried over from the Phase 0–1 review)

**Files:**
- Modify: `services/catalog/src/application/ports.ts` (or the file where `EventRepository` lives), `services/catalog/src/infrastructure/drizzle-event.repository.ts`, the catalog application publish use case, `services/catalog/src/catalog.int-spec.ts`

**Interfaces:**
- Produces: `EventRepository.publish(event: Event): Promise<boolean>`, which runs `UPDATE events SET status='PUBLISHED', published_at=$2 WHERE id=$1 AND status='DRAFT'` and returns whether a row changed. On `false`, the use case throws `conflict('Event already published')`. Price writes for a draft keep using `save`.

- [ ] **Step 1: Write the failing int test** `publishes exactly once under concurrency`: two concurrent `PublishEvent` calls on one draft → exactly one resolves, the other rejects with CONFLICT, and `published_at` equals the winner's.
- [ ] **Step 2:** `pnpm --filter catalog test:int` → FAIL (both succeed).
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `pnpm --filter catalog test:int` and `pnpm --filter catalog test` → PASS; `pnpm depcruise services/catalog` → no violations.
- [ ] **Step 5: Commit** `fix(catalog): publish is a conditional write`.

### Task 10: Gateway inventory routes

**Files:**
- Create: `services/api-gateway/src/inventory/inventory.controller.ts`, `services/api-gateway/src/inventory/dto.ts`, `services/api-gateway/src/inventory/mappers.ts`, `services/api-gateway/src/inventory.e2e.spec.ts`
- Modify: `services/api-gateway/src/app.module.ts`, `services/api-gateway/src/env.ts` (`INVENTORY_GRPC_URL`), `services/api-gateway/.env.example`, `services/api-gateway/CLAUDE.md`

**Interfaces:**
- Consumes: `InventoryServiceClient` (Task 1), `GrpcClientsModule` / `grpcServiceProvider`, `AuthUser`, `ZodValidationPipe`.
- Produces: the routes from Global Constraints.
  - The body DTO is `{ seatIds: uuid[] (1..50), idempotencyKey: uuid }`. 50 bounds the payload; the real cap is enforced by inventory.
  - Authenticated calls pass `new Metadata()` with `x-user-id = req.user.sub`.
  - JSON: hold `{ holdId, eventId, seatIds, expiresAt, ttlSeconds }`; availability `{ seats: [{ seatId, status: 'HELD'|'SOLD' }] }`, with `Cache-Control: no-store` set on that route.

- [ ] **Step 1: Write the failing e2e test** (stub inventory client, in the style of `catalog.e2e.spec.ts`):
  - availability is public and carries `no-store`;
  - `POST /events/:id/holds` without a cookie → 401;
  - with a token → 201 and the stub received metadata `x-user-id` equal to the token's `sub`;
  - the stub throws ALREADY_EXISTS with `x-error-details` → 409 `{error:{code:'ALREADY_EXISTS', details:{unavailableSeatIds:[…]}}}`;
  - a bad body (`seatIds: []`, a non-UUID key) → 400;
  - `DELETE /holds/:id` → 204;
  - the stub throws UNAVAILABLE → 503.
- [ ] **Step 2:** `pnpm --filter api-gateway test` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `pnpm --filter api-gateway test`, `pnpm --filter api-gateway typecheck`, `pnpm --filter api-gateway lint` → PASS; `pnpm depcruise services/api-gateway` → no violations.
- [ ] **Step 5: Commit** `feat(api-gateway): inventory routes (availability, holds)`.

### Task 11: Web: availability, Hold, countdown, Release, conflict

**Files:**
- Create: `apps/web/src/lib/holds.ts`, `apps/web/src/lib/holds.spec.ts`, `apps/web/src/lib/safe-next.ts`, `apps/web/src/lib/safe-next.spec.ts`, `apps/web/src/components/seat-map/hold-panel.tsx`
- Modify: `apps/web/src/components/seat-map/seat-map.tsx`, `section-view.tsx`, `selection-panel.tsx`, `legend.tsx`, `seat-map.spec.tsx`, `apps/web/src/app/events/[id]/page.tsx` (pass `eventId`), `apps/web/src/components/auth-form.tsx` and the login page (`?next=`)

**Interfaces:**
- Produces, in `lib/holds.ts`:
  - `type Availability = Map<string, 'HELD' | 'SOLD'>`;
  - `type MyHold = { holdId: string; seatIds: string[]; ttlSeconds: number }`;
  - `seatState(seatId, availability, myHold): 'available' | 'mine' | 'held' | 'sold'`;
  - `formatCountdown(seconds: number): string` (`mm:ss`, floored at `00:00`);
  - `conflictMessage(seatIds: string[], labels: Map<string,string>): string`, which gives `"Just taken: 101 · A3, 101 · A4"`.
- Produces: `safeNext(raw: string | null): string`. It returns `raw` only if it starts with `/` and not with `//` or `/\`, and `/` otherwise.
- Behaviour follows spec §5.7. Highlights:
  - availability and `holds/me` are fetched client-side after mount, then reloaded when a section opens, after a hold, release or conflict, and every 15 s while `document.visibilityState === 'visible'`;
  - held and sold seats are not selectable;
  - the countdown uses `ttlSeconds` with a 1 s interval;
  - at 0 the panel shows "Hold expired" and availability reloads;
  - a replace shows "Seats changed. Your time keeps running.";
  - on a 401 from Hold, go to `/login?next=/events/<id>`;
  - on a 409, drop the listed seats from the selection and show `conflictMessage`.

- [ ] **Step 1: Write the failing unit tests.**
  - `holds.spec.ts`: `formatCountdown(0)=='00:00'`, `(61)=='01:01'`, `(-5)=='00:00'`; `seatState` covers all four states, with `mine` winning over a `HELD` entry for the user's own seat; `conflictMessage` ordering follows its input.
  - `safe-next.spec.ts`: `'/events/x'`→same; `'//evil.com'`, `'/\\evil.com'`, `'https://evil.com'`, `null` → `'/'`.
  - `seat-map.spec.tsx`: a seat in the availability map renders with class `seat-held` and clicking it does not select it; after a mocked 409 the seat leaves the selection and the message appears; a countdown starting at 3 shows `00:03` and later `00:00` with "Hold expired" (fake timers).
- [ ] **Step 2:** `pnpm --filter web test` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `pnpm --filter web test`, `pnpm --filter web typecheck`, `pnpm --filter web lint`, `pnpm --filter web build` → PASS.
- [ ] **Step 5: Commit** `feat(web): hold seats with countdown, release and live availability`.

### Task 12: Two-buyer e2e and Phase 2 exit check

**Files:**
- Create: `apps/web/e2e/phase2.spec.ts`
- Modify: `Makefile` (`e2e` runs both specs; no other change)

**Interfaces:**
- Consumes: the full stack (`make up-all`) and the seeded "Demo Night" event.
- The e2e flow:
  1. Register two buyers through `/register` with unique emails per run.
  2. Buyer B (a second `browser.newContext({ baseURL })`) opens Demo Night section 105 **first**, so B's availability is stale, and selects A2 and A3.
  3. Buyer A opens the same section, selects A1 and A2, and presses Hold → the countdown is visible.
  4. B presses Hold with the stale view → a real 409: "Just taken: 105 · A2" appears, A2 leaves B's selection and is shown `seat-held`, and A3 stays selected.
  5. B reloads the page → A1 and A2 are `seat-held`.
  6. A presses Release → after B reloads, A1 and A2 are available.

- [ ] **Step 1: Write `phase2.spec.ts`** with the flow above.
- [ ] **Step 2:** `make e2e` → it passes twice in a row. Paste both tails.
- [ ] **Step 3: Exit check evidence, pasted into the report.**
  - `go test -race -count=3 -run 'TestRace_' ./services/seat-inventory/...` → `ok`.
  - Grafana Tempo (`localhost:3000`) has a trace for `POST /events/:id/holds` spanning api-gateway → seat-inventory → pg, and the first touch of a fresh event (`GetAvailability` or Hold; the page loads availability first, so usually `GetAvailability`) shows the catalog `GetEventLayout` span. Give the trace ID and the span list, taken from the Tempo API or the UI.
- [ ] **Step 4: Commit** `test(e2e): two buyers race for the same seats`.
