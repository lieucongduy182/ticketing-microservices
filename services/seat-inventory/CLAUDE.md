# services/seat-inventory

Go service: seat availability, holds, release, expiry sweeper. gRPC `ticketing.inventory.v1` (port 50053, HTTP health 4003). Own database `inventory`. Shared plumbing lives in `packages/platform-go`; don't copy it here.

## Layers (enforced by depguard: `make go-lint`)
- `internal/domain`: pure hold rules (`Policy`, `Hold`, `Seat`, `Decide`). Imports only the standard library and `platform-go/domainerr`.
- `internal/application`: use cases and ports (`Store`, `LayoutSource`). Never imports infrastructure, interface, pgx, grpc or otel.
- `internal/infrastructure`: pgx store, catalog client. `internal/interface`: gRPC handlers.

## Hold invariants
- I2: a seat has at most one live hold; the seat rows are locked `FOR UPDATE` in sorted `seat_id` order, so overlapping requests queue instead of deadlocking.
- I3: fencing by `hold_id`; seats are freed only `WHERE hold_id=$1 AND status='HELD'`. Another user's or unknown hold is NOT_FOUND.
- I6: the cap (`HOLD_SEAT_CAP`, default 6) is enforced in `Policy.ValidateRequest`, not only in the UI.
- One ACTIVE hold per (event, user), backed by a partial unique index; a new hold replaces the old one atomically.
- A replacement keeps the replaced hold's `expires_at` (`Policy.Deadline`); only a fresh hold gets `now + HOLD_TTL`.
- A user's concurrent Holds for one event serialize on a per-(event, user) advisory lock (`Tx.LockUser`), taken first in Hold only.
- The caller is whoever `x-user-id` says: the api-gateway sets it from the verified JWT. Trust holds only in-cluster; mTLS is a later CR.

## Commands
- `make go-test` / `make go-lint` (repo root; modules come from `go.work`)
