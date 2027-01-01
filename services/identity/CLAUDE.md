# services/identity

Accounts and sessions: register, login, refresh-token rotation, logout. Issues RS256 access JWTs (15 min) and opaque refresh tokens (7 days, SHA-256 hashed, rotated on use). Extends `@ticketing/platform` for bootstrap, config, DB, health and gRPC.

## Layers (enforced by `pnpm depcruise services/identity`)
- `src/domain`: `Email`, `assertPasswordPolicy`, `User`, `RefreshToken`. Imports only `@ticketing/ddd`.
- `src/application`: `ports.ts` (repositories, hasher, token issuer, clock, ids) and `AuthService`. Imports domain + `@ticketing/ddd`.
- `src/infrastructure`: adapters for the ports (Drizzle repositories, argon2, jose RS256 issuer + `publicJwks()`, crypto opaque tokens). Schema in `db/schema.ts`; regenerate migrations with `pnpm --filter identity db:generate`. Integration tests: `pnpm --filter identity test:int` (Testcontainers).
- `src/interface`: `grpc/identity.grpc-controller.ts` (proto ↔ `AuthService`, role mapped in one function) and `http/jwks.controller.ts` (`GET /.well-known/jwks.json`). `identity.module.ts` wires ports to adapters; `main.ts` boots via `bootstrapGrpcService` (gRPC 50051, HTTP 4001).

## Rules
- Login and refresh failures use one generic message each, so callers can't tell the cases apart.
- Re-presenting a revoked refresh token revokes all of that user's tokens (reuse detection).
- `DUMMY_HASH` (auth.service.ts) must be generated with the hasher's current parameters; an int-spec checks they match.
- Tests use the in-memory fakes in `test/fakes.ts`.

## Commands
- `pnpm --filter identity test` / `typecheck` / `lint`
- `dev`: build + run with the OTel preload; reads `../../.env` (needs `make up && make keys`). Build copies `db/migrations` into `dist`.
- `seed`: creates the ADMIN from `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD` if absent (idempotent).
