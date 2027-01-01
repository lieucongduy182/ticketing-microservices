# services/catalog

Venues, seat maps, events and per-section prices. gRPC service (`ticketing.catalog.v1`, port 50052, HTTP 4002). `pnpm --filter catalog seed` loads the demo venue and a published "Demo Night" (idempotent).

## Layers (enforced by `pnpm depcruise services/catalog`)
- `src/domain`: `Venue` (built from a `VenueBlueprint` by `Venue.fromBlueprint`), `Event`, `EventPublished`. Imports only `@ticketing/ddd`.
- `src/application`: `CatalogService` and the ports (repositories, `LayoutQuery`, `IdGenerator`, `Clock`).
- `src/interface/grpc`: controller; `mappers.ts` is the only place that converts domain/view ↔ proto and validates ids (UUID) and `starts_at` (ISO).
- `src/infrastructure`: Drizzle repositories and `DrizzleLayoutQuery` (two queries, no per-section query). Schema in `db/schema.ts`; regenerate migrations with `pnpm --filter catalog db:generate`. Integration tests: `pnpm --filter catalog test:int` (Testcontainers). Build copies `db/migrations` into `dist`.

## Rules
- Seat positions come from the blueprint: row index `r`, column `i` → `x = origin.x + i*spacing.x`, `y = origin.y + r*spacing.y`. Every seat must lie inside `0..width` × `0..height`.
- An `Event` captures the venue's sections (id + code) at creation; only `DRAFT` events accept prices. `publish` needs every section priced and records `catalog.EventPublished`.
- Prices are integer VND as `bigint` in the domain (a string over gRPC). Never floats.
- Venues are immutable after insert (`insertIfAbsent` never changes an existing slug); that keeps an event's sections, derived from its venue on read, stable.
- Rehydrate with `Venue.restore` / `Event.restore`; fakes must copy on read and write. `restore` skips invariant checks on purpose: rows are only ever written through the aggregates.

## Commands
- `pnpm --filter catalog test` / `test:int` / `typecheck` / `lint`
