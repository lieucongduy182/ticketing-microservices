# services/identity

Accounts and sessions: register, login, refresh-token rotation, logout. Issues RS256 access JWTs (15 min) and opaque refresh tokens (7 days, SHA-256 hashed, rotated on use). Extends `@ticketing/platform` for bootstrap, config, DB, health and gRPC.

## Layers (enforced by `pnpm depcruise services/identity`)
- `src/domain`: `Email`, `assertPasswordPolicy`, `User`, `RefreshToken`. Imports only `@ticketing/ddd`.
- `src/application`: `ports.ts` (repositories, hasher, token issuer, clock, ids) and `AuthService`. Imports domain + `@ticketing/ddd`.
- `src/infrastructure`: adapters for the ports (Drizzle repositories, argon2, jose RS256 issuer + `publicJwks()`, crypto opaque tokens). Schema in `db/schema.ts`; regenerate migrations with `pnpm --filter identity db:generate`. Integration tests: `pnpm --filter identity test:int` (Testcontainers).
- `src/interface`: gRPC, added in the next task.

## Rules
- Login and refresh failures use one generic message each, so callers can't tell the cases apart.
- Re-presenting a revoked refresh token revokes all of that user's tokens (reuse detection).
- `DUMMY_HASH` (auth.service.ts) must be generated with the hasher's current parameters; an int-spec checks they match.
- Tests use the in-memory fakes in `test/fakes.ts`.

## Commands
- `pnpm --filter identity test` / `typecheck` / `lint`
