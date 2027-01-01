# services/catalog

Venues, seat maps, events and per-section prices. Domain only so far; application, infrastructure and gRPC come in later tasks.

## Layers (enforced by `pnpm depcruise services/catalog`)
- `src/domain`: `Venue` (built from a `VenueBlueprint` by `Venue.fromBlueprint`), `Event`, `EventPublished`. Imports only `@ticketing/ddd`.

## Rules
- Seat positions come from the blueprint: row index `r`, column `i` → `x = origin.x + i*spacing.x`, `y = origin.y + r*spacing.y`. Every seat must lie inside `0..width` × `0..height`.
- An `Event` captures the venue's sections (id + code) at creation; only `DRAFT` events accept prices. `publish` needs every section priced and records `catalog.EventPublished`.
- Prices are integer VND as `bigint` in the domain (a string over gRPC). Never floats.
- Rehydrate with `Venue.restore` / `Event.restore`; fakes must copy on read and write. `restore` skips invariant checks on purpose: rows are only ever written through the aggregates.

## Commands
- `pnpm --filter catalog test` / `typecheck` / `lint`
