# Ticketing platform (microservices learning/portfolio project)

Seated event ticketing. NestJS services + Next.js web in a pnpm/Turborepo monorepo.

## Owner rule
Reuse, inherit and extend shared code; keep it maintainable; never overcomplicate.
Behaviour used by two or more services goes in `packages/*`: extend it, don't copy it.
Services hold only their own domain.

## Spec-first
Every phase starts from a plan in `docs/superpowers/plans`. Follow the plan; flag drift.

## Architecture
- Layers per service: `domain` → `application` → `infrastructure` / `interface`.
- `domain` imports nothing from `@nestjs/*`, `drizzle-orm`, `pg` or other layers.
- `application` never imports `infrastructure` or `interface`.
- A service never imports another service (`no-cross-service-import`).
- Enforced by dependency-cruiser (`.dependency-cruiser.cjs`): `pnpm depcruise <path>`.
- One PostgreSQL instance, one database per service. No service reads another's database.
- Cross-service calls: gRPC inside, REST at the edge (api-gateway). Reference other services by ID only.

## Contracts and data
- Proto packages are `ticketing.<context>.v1`. `buf lint` and `buf breaking` run in CI.
- `@ticketing/contracts` is semver-versioned, published on tag `contracts-v*`.
- Money: integer VND (`int64 price_vnd`), a string over gRPC (`forceLong=string`). Never floats.
- Timestamps: ISO-8601 strings over gRPC. No `google.protobuf.Timestamp`.
- IDs are UUIDv7 strings.
- Access token: RS256 JWT, 15 min, `iss=ticketing-identity`, `aud=ticketing`, claims `sub`, `role`.
- Refresh token: opaque, 7 days, stored as SHA-256 hash, rotated on every use.
- Per-account seat cap default 6: enforced server-side by seat-inventory (`HOLD_SEAT_CAP`) and in the UI selection.
- UI copy is English; prices formatted as VND (`vi-VN`).

## Commands
- Node comes from `.nvmrc` (`nvm use`). Package manager: pnpm.
- `pnpm lint | typecheck | test | test:int | build` (via Turborepo; workspaces without a script are skipped)
- `pnpm depcruise <path>`: architecture check
- `make up | down | keys | gen | test | lint`
- `make go-test`: `go test -race` on every module in `go.work` (Docker needed for the Testcontainers tests)
- `make go-lint`: `go vet` + golangci-lint (depguard layer rules in `.golangci.yml`) per module; `make go-lint-fixture` proves the rules still fire

## Working rules
- Use latest stable libraries; check APIs with Context7 before relying on them.
- Code is the source of truth over docs and comments. Comment only the non-obvious WHY.
- Tests first for behaviour changes.
