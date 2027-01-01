# services/identity

Accounts and sessions: register, login, refresh-token rotation, logout. Issues RS256 access JWTs (15 min) and opaque refresh tokens (7 days, SHA-256 hashed, rotated on use). Extends `@ticketing/platform` for bootstrap, config, DB, health and gRPC.

## Layers (enforced by `pnpm depcruise services/identity`)
- `src/domain`: `Email`, `assertPasswordPolicy`, `User`, `RefreshToken`. Imports only `@ticketing/ddd`.
- `src/application`: `ports.ts` (repositories, hasher, token issuer, clock, ids) and `AuthService`. Imports domain + `@ticketing/ddd`.
- `src/infrastructure` / `src/interface`: adapters (argon2, jose, Drizzle) and gRPC, added in the next task.

## Rules
- Login and refresh failures use one generic message each, so callers can't tell the cases apart.
- Re-presenting a revoked refresh token revokes all of that user's tokens (reuse detection).
- Tests use the in-memory fakes in `test/fakes.ts`.

## Commands
- `pnpm --filter identity test` / `typecheck` / `lint`
