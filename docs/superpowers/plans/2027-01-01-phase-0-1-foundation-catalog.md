# Phase 0–1: Foundation, Identity, Catalog & Seat Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running monorepo where a buyer can register/log in, browse published events and explore an interactive overview→zoom seat map, and an admin can create, price and publish an event. Every request is traced end-to-end in Grafana.

**Architecture:** pnpm/Turborepo monorepo. Shared code lives once: `@ticketing/contracts` (protobuf + generated TS), `@ticketing/ddd` (domain base types), `@ticketing/platform` (NestJS bootstrap, config, telemetry, DB, gRPC clients, error mapping, test helpers). Every service **extends** these instead of copying a template. Three NestJS services (identity, catalog, api-gateway) talk gRPC inside and REST at the edge. Next.js web renders the seat map from a cacheable layout.

**Tech Stack:** Node.js LTS, pnpm workspaces, Turborepo, TypeScript strict, NestJS, gRPC (`@grpc/grpc-js` + `@grpc/proto-loader` via `@nestjs/microservices`), Buf + ts-proto (`nestJs=true`), PostgreSQL + Drizzle ORM/drizzle-kit, zod, jose, argon2, pino (nestjs-pino), OpenTelemetry Node SDK, `grafana/otel-lgtm`, Vitest (+ unplugin-swc) + Testcontainers, Next.js App Router, Playwright, GitHub Actions. Use the latest stable version of each at implementation time; check APIs with Context7 before using them.

**Spec:** `docs/superpowers/specs/2026-12-06-seated-ticketing-design.md`

## Global Constraints

- Owner rule: reuse and extend shared code, keep it maintainable, never overcomplicate. Behaviour used by two or more services belongs in `packages/*`. Services hold only their own domain.
- Layers per service: `domain` → `application` → `infrastructure` / `interface`. `domain` imports nothing from `@nestjs/*`, `drizzle-orm`, `pg`, or other layers. This is enforced by dependency-cruiser (Task 1).
- No service reads another service's database. One PostgreSQL instance, one database per service (`identity`, `catalog`).
- Cross-service calls: gRPC inside, REST at the edge (api-gateway). Cross-service references are IDs only.
- Proto packages are `ticketing.<context>.v1`. `buf lint` and `buf breaking` run in CI. `@ticketing/contracts` carries a semver version and is published on tag `contracts-v*`.
- Money is an integer number of VND (`int64 price_vnd`). It crosses gRPC as a string (`forceLong=string`). Never use floats.
- Timestamps cross gRPC as ISO-8601 strings. Do not use `google.protobuf.Timestamp` (ts-proto `nestJs` types don't match proto-loader runtime objects).
- Per-account seat cap default = 6 (spec I6). In this phase it applies to UI selection only.
- Access token: RS256 JWT, TTL 15 min, `iss=ticketing-identity`, `aud=ticketing`, claims `sub`, `role`. Refresh token: opaque, TTL 7 days, stored as SHA-256 hash, rotated on every use.
- IDs are UUIDv7 strings.
- UI copy is English, prices are formatted as VND (`vi-VN` currency).

## Verification status of library facts in this plan

Verified with Context7 while writing this plan:
- Buf v2 `buf.yaml` (workspace `lint`/`breaking`, `modules`) and `buf.gen.yaml` (`remote`, `out`, `opt`). Source: https://buf.build/docs/migration-guides/migrate-v2-config-files/ and https://buf.build/docs/bsr/remote-plugins/
- ts-proto `nestJs=true`: generates `…ServiceController`, `…ServiceControllerMethods()` decorator and `…ServiceClient`. It sets encode/JSON methods off, so runtime objects come from proto-loader. Source: https://github.com/stephenh/ts-proto/blob/main/NESTJS.markdown

**Unverified (from memory).** The implementer must check each one with Context7 or the official docs before relying on it, and fix this plan if it is wrong:
- ts-proto options `forceLong=string`, `stringEnums=true`, `useOptionals=messages`, and the exact BSR remote-plugin name for ts-proto.
- `@grpc/proto-loader` options `longs: String`, `enums: String`, `defaults: true`, `arrays: true`, and how Nest passes `loader` options.
- NestJS hybrid app (HTTP + gRPC microservice in one process) API, and `@nestjs/throttler` config shape.
- jose `createRemoteJWKSet` / `createLocalJWKSet` / `exportJWK` signatures.
- drizzle-orm `node-postgres` migrator API and drizzle-kit `generate` command.
- `grafana/otel-lgtm` ports (3000 Grafana, 4318 OTLP HTTP) and Grafana `GET /api/health` response body.
- `buf breaking --against '.git#branch=main,subdir=proto'` input syntax.
- PostgreSQL unique-violation SQLSTATE `23505` (widely documented, not checked here).
- Testcontainers `@testcontainers/postgresql` API.

## Deviations from the spec's phase table (architect's calls, simplest path)

- **Go is not in this plan.** The Go platform lib, `go.work`, and Go proto generation arrive in Phase 2 with their first consumer (seat-inventory), so nothing is built before it is used.
- **Kafka and Mailpit are not in compose yet.** Their first consumers arrive in Phase 2 (`EventPublished`) and Phase 4 (email). `Event.publish()` already records `EventPublished` as a domain event.
- Services consume `@ticketing/contracts` via `workspace:^`. The published package is for external consumers and the Go side later. Compatibility is guarded by `buf breaking`.
- Services run their own migrations on startup (single replica for now).
- **ESM + Vitest (ruling during Task 3).** NestJS 12 ships ESM-only (`npm view @nestjs/core` → 12.8.0, `"type":"module"`), and its docs make ESM + Vitest the new-project default. So every TS workspace is ESM and uses one shared Vitest config. Wherever a task below says Jest, `jest.preset.cjs`, `*.spec.ts`/`*.int-spec.ts` or ts-jest, read it as Vitest with the same file-name conventions.

## Review Focus

1. Two people register the same email at the same moment, differing only in case (`A@x.com` / `a@x.com`) → exactly one account, the other request gets 409. → Task 8
2. A stolen refresh token is replayed after the owner already rotated it → 401, and every refresh token of that user is revoked. → Task 7
3. gRPC runtime shapes match generated types: `priceVnd` arrives as the string `"1800000"`, an event with no prices gives `prices: []` not `undefined`. → Task 14
4. A draft event's layout is requested by a non-admin → 404 (no leak of unpublished events). Publishing with unpriced sections → 400 listing the missing section codes. → Tasks 12, 15
5. Expired, tampered, or unknown-`kid` access tokens → 401, never 500. Identity being down during a login request → 503, not 500. → Task 10

---

## Phase 0 — Foundation

### Task 1: Monorepo skeleton, tooling, architecture lint, agent instructions

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml` (`packages/*`, `services/*`, `apps/*`), `turbo.json` (tasks: `build`, `lint`, `typecheck`, `test`, `test:int`, `dev`), `tsconfig.base.json` (strict, ES2023, `experimentalDecorators`, `emitDecoratorMetadata`), `eslint.config.mjs`, `.prettierrc`, `jest.preset.cjs` (ts-jest), `.dependency-cruiser.cjs`, `.nvmrc`, `.gitignore` (`node_modules`, `dist`, `.env`, `.superpowers/`, `.turbo`), `Makefile`, `CLAUDE.md`
- Test: `scripts/depcruise-fixture/` (throwaway, deleted in Step 4)

**Interfaces:**
- Produces: root scripts `pnpm lint|typecheck|test|test:int|build` via turbo; `make up|down|keys|gen|test|lint`; dependency-cruiser rules named `domain-is-pure`, `application-no-infra`, `no-cross-service-import`

- [ ] **Step 1:** `git init`, create the files above, `pnpm install`. Root `CLAUDE.md` (≤ 60 lines) states: the global constraints above, the layer rules, the "extend `packages/*`, don't copy" rule, the commands, and "spec-first: every phase starts from a plan in `docs/superpowers/plans`".
- [ ] **Step 2: Write the failing architecture check.** In `scripts/depcruise-fixture/services/x/src/domain/bad.ts`, put `import { Injectable } from '@nestjs/common';`.
- [ ] **Step 3:** Run `pnpm depcruise scripts/depcruise-fixture`. Expected: FAIL with rule `domain-is-pure`. `domain-is-pure` forbids `src/domain/**` importing `@nestjs/*`, `drizzle-orm*`, `pg`, `src/{application,infrastructure,interface}/**`. `application-no-infra` forbids `src/application/**` importing `src/{infrastructure,interface}/**`. `no-cross-service-import` forbids `services/A/**` importing `services/B/**`.
- [ ] **Step 4:** Delete the fixture. Run `pnpm lint && pnpm typecheck && pnpm test`. Expected: all pass (no packages yet).
- [ ] **Step 5: Commit** `chore: monorepo skeleton with architecture lint`

### Task 2: Local infrastructure (PostgreSQL + observability)

**Files:**
- Create: `docker-compose.yml`, `infra/postgres/init.sql`, `.env.example`, `scripts/gen-dev-keys.sh`
- Modify: `Makefile`

**Interfaces:**
- Produces: PostgreSQL on `localhost:5433` (host port, `POSTGRES_HOST_PORT`) with databases `identity` and `catalog`, each owned by a role of the same name (password from `.env`). Grafana on `localhost:3000`, OTLP HTTP on `localhost:4318` (image `grafana/otel-lgtm`). `make keys` appends `JWT_PRIVATE_KEY_PEM` (RSA 2048, PKCS#8, newlines escaped) and `JWT_KID` to `.env`.

- [ ] **Step 1:** Write compose with services `postgres` (healthcheck `pg_isready`, volume) and `lgtm`. Add `make up` (`docker compose up -d --wait`) and `make down`.
- [ ] **Step 2:** Run `make up && docker compose exec postgres psql -U postgres -c '\l'`. Expected: `identity` and `catalog` listed.
- [ ] **Step 3:** Run `curl -sf localhost:3000/api/health`. Expected: JSON with `"database": "ok"`.
- [ ] **Step 4: Commit** `chore: local postgres and grafana lgtm stack`

### Task 3: Contracts package (proto v1 for identity and catalog)

**Files:**
- Create: `proto/buf.yaml` (v2, lint `STANDARD`, breaking `FILE`), `proto/buf.gen.yaml` (ts-proto remote plugin from BSR → `packages/contracts/src/gen`, opts `nestJs=true,forceLong=string,stringEnums=true,useOptionals=messages`), `proto/ticketing/identity/v1/identity.proto`, `proto/ticketing/catalog/v1/catalog.proto`, `packages/contracts/{package.json,tsconfig.json,src/index.ts,src/loader.ts}`, `.github/workflows/contracts-release.yml`
- Test: `packages/contracts/src/loader.spec.ts`

**Interfaces:**
- Produces:
  - `identity.proto` `service IdentityService`: `Register(RegisterRequest{email,password}) → AuthTokens`, `Login(LoginRequest{email,password}) → AuthTokens`, `Refresh(RefreshRequest{refresh_token}) → AuthTokens`, `Logout(LogoutRequest{refresh_token}) → LogoutResponse{}`. `AuthTokens{access_token, access_expires_in_seconds:int32, refresh_token, refresh_expires_at:string, user: User}`. `User{id, email, role: Role}`. `enum Role{ROLE_UNSPECIFIED, ROLE_BUYER, ROLE_ADMIN}`.
  - `catalog.proto` `service CatalogService`: `ListVenues → ListVenuesResponse{venues: VenueSummary[]}`, `CreateEvent(CreateEventRequest{venue_id,name,starts_at,prices: SectionPrice[]}) → Event`, `PublishEvent({event_id}) → Event`, `ListPublishedEvents → {events: Event[]}`, `GetEvent({event_id, include_draft}) → Event`, `GetEventLayout({event_id, include_draft}) → EventLayout`. `VenueSummary{id,slug,name,sections: SectionSummary{id,code,name}[]}`. `SectionPrice{section_id, price_vnd:int64}`. `Event{id,venue_id,venue_name,name,starts_at,status: EventStatus,published_at,prices: SectionPrice[]}`. `enum EventStatus{..._UNSPECIFIED, _DRAFT, _PUBLISHED}`. `EventLayout{event_id, published_at, venue: {id,name,width,height}, sections: LayoutSection{id,code,name,svg_path,price_vnd,seats: LayoutSeat{id,row,number,x,y}[]}[]}`.
  - `@ticketing/contracts` exports generated modules at `@ticketing/contracts/identity/v1` and `@ticketing/contracts/catalog/v1`, plus from `src/loader.ts`: `PROTO_ROOT: string` (the package's shipped `proto/` dir, copied in build), `protoFile(ctx: 'identity'|'catalog'): string`, `GRPC_LOADER_OPTIONS = { keepCase: false, longs: String, enums: String, defaults: true, arrays: true, oneofs: true, includeDirs: [PROTO_ROOT] }`.

- [ ] **Step 1: Write the failing test** `loader.spec.ts`:

```ts
it('loads both services with the shared loader options', () => {
  const pkg = grpc.loadPackageDefinition(
    protoLoader.loadSync([protoFile('identity'), protoFile('catalog')], GRPC_LOADER_OPTIONS),
  ) as any;
  expect(pkg.ticketing.identity.v1.IdentityService.service.Login).toBeDefined();
  expect(pkg.ticketing.catalog.v1.CatalogService.service.GetEventLayout).toBeDefined();
});
```

- [ ] **Step 2:** Run `pnpm --filter @ticketing/contracts test`. Expected: FAIL (module not found).
- [ ] **Step 3:** Write the protos and `loader.ts`. Add `gen` script `buf generate proto`, and a `build` that runs tsc and copies `proto/` into `packages/contracts/proto`. Commit generated code (so consumers don't need buf). Set version `0.1.0`.
- [ ] **Step 4:** Run `buf lint proto && pnpm --filter @ticketing/contracts build test`. Expected: PASS.
- [ ] **Step 5:** Write `contracts-release.yml`: on tag `contracts-v*`, it builds and runs `pnpm --filter @ticketing/contracts publish` to GitHub Packages (`publishConfig.registry`).
- [ ] **Step 6: Commit** `feat(contracts): identity and catalog v1 protos`

### Task 4: `@ticketing/ddd` — domain base types

**Files:**
- Create: `packages/ddd/{package.json,src/index.ts,src/entity.ts,src/aggregate-root.ts,src/domain-error.ts}`
- Test: `packages/ddd/src/ddd.spec.ts`

**Interfaces:**
- Produces:
  - `abstract class Entity<TId extends string = string> { protected constructor(readonly id: TId); equals(other?: Entity<TId>): boolean }`
  - `interface DomainEvent { readonly type: string; readonly occurredAt: Date }`
  - `abstract class AggregateRoot<TId extends string = string> extends Entity<TId> { protected record(e: DomainEvent): void; pullEvents(): DomainEvent[] }`. `pullEvents` returns the events and clears them.
  - `type DomainErrorCode = 'NOT_FOUND' | 'VALIDATION' | 'CONFLICT' | 'UNAUTHORIZED' | 'FORBIDDEN'`
  - `class DomainError extends Error { constructor(readonly code: DomainErrorCode, message: string, readonly details?: Record<string, unknown>) }`, plus factories `notFound(msg)`, `validation(msg, details?)`, `conflict(msg)`, `unauthorized(msg)`, `forbidden(msg)`.

- [ ] **Step 1: Write failing tests:** `equals` compares ids and class; `pullEvents()` returns recorded events once, then `[]`; `validation('x', {a:1})` has `code === 'VALIDATION'`, `details.a === 1`, and `instanceof DomainError`.
- [ ] **Step 2:** Run `pnpm --filter @ticketing/ddd test`. Expected: FAIL.
- [ ] **Step 3:** Implement (zero runtime dependencies).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ddd): entity, aggregate root, domain error`

### Task 5: `@ticketing/platform` — runtime core (config, telemetry, logging, health, errors, bootstrap)

**Files:**
- Create: `packages/platform/src/{index.ts,env.ts,instrument.ts,platform.module.ts,health.controller.ts,errors/grpc-status.ts,errors/domain-to-rpc.filter.ts,errors/rpc-to-http.filter.ts,bootstrap.ts,validation.pipe.ts}`
- Test: `packages/platform/src/env.spec.ts`, `packages/platform/src/errors/grpc-status.spec.ts`

**Interfaces:**
- Consumes: `DomainError` (Task 4)
- Produces:
  - `baseEnvSchema` (zod object): `NODE_ENV` (`development|test|production`, default `development`), `OTEL_SERVICE_NAME` (required), `LOG_LEVEL` (default `info`), `HTTP_PORT` (coerce number), `GRPC_PORT` (coerce number, optional). Services call `baseEnvSchema.extend({...})`.
  - `loadEnv<S extends z.ZodTypeAny>(schema: S, source = process.env): z.infer<S>`. Throws one `Error` listing **every** invalid key.
  - `@ticketing/platform/instrument`: side-effect entry that starts the OTel NodeSDK (OTLP HTTP exporter, auto-instrumentations for http, grpc, pg, nestjs). It must be the first import in every `main.ts`.
  - `PlatformModule.forRoot<S>(opts: { env: S })`: global. Provides `ENV` token (the parsed env), pino logger (trace ids included), `HealthController` at `GET /healthz` → `{ status: 'ok' }`.
  - `domainErrorToRpcStatus(code: DomainErrorCode): status`: NOT_FOUND→`NOT_FOUND`, VALIDATION→`INVALID_ARGUMENT`, CONFLICT→`ALREADY_EXISTS`, UNAUTHORIZED→`UNAUTHENTICATED`, FORBIDDEN→`PERMISSION_DENIED`.
  - `rpcStatusToHttp(code: status): number`: NOT_FOUND→404, INVALID_ARGUMENT→400, ALREADY_EXISTS→409, UNAUTHENTICATED→401, PERMISSION_DENIED→403, UNAVAILABLE→503, DEADLINE_EXCEEDED→504, anything else→500.
  - `DomainToRpcExceptionFilter` (used by gRPC services): a `DomainError` becomes an `RpcException({ code, message })`. An unknown error becomes `INTERNAL` with a generic message and is logged.
  - `RpcToHttpExceptionFilter` (used by the gateway): a gRPC error becomes an HTTP error with body `{ error: { code: <grpc status name>, message } }`. For 500 the message is `"Internal error"`.
  - `ZodValidationPipe(schema)`: a failure becomes HTTP 400 with `{ error: { code: 'INVALID_ARGUMENT', message, details: issues } }`.
  - `bootstrapGrpcService(opts: { module: Type; protoFiles: string[]; protoPackages: string[]; migrate?: () => Promise<void> }): Promise<INestApplication>`. It runs `migrate`, creates a hybrid app (HTTP on `HTTP_PORT` for health/JWKS; gRPC on `0.0.0.0:GRPC_PORT` with `GRPC_LOADER_OPTIONS`), applies `DomainToRpcExceptionFilter`, and enables shutdown hooks.
  - `bootstrapHttpService(opts: { module: Type; corsOrigins: string[] }): Promise<INestApplication>`. It enables cookie-parser, CORS with credentials, `RpcToHttpExceptionFilter`, and shutdown hooks.

- [ ] **Step 1: Write failing tests.** `env.spec.ts`: missing `OTEL_SERVICE_NAME` plus a non-numeric `HTTP_PORT` → the thrown message contains both keys; an extended schema returns typed extra fields. `grpc-status.spec.ts`: a table test over every row of both mappings above.
- [ ] **Step 2:** Run `pnpm --filter @ticketing/platform test`. Expected: FAIL.
- [ ] **Step 3:** Implement the files.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(platform): config, telemetry, logging, health, error mapping, bootstrap`

### Task 6: `@ticketing/platform` — data & gRPC clients & test helpers

**Files:**
- Create: `packages/platform/src/{database.module.ts,migrate.ts,grpc-clients.module.ts,testing/postgres.ts}`
- Test: `packages/platform/src/testing/postgres.int-spec.ts`

**Interfaces:**
- Produces:
  - `DB` injection token; `type Database<S extends Record<string, unknown>> = NodePgDatabase<S>`.
  - `DatabaseModule.forRoot<S>(opts: { url: string; schema: S })`: global. Provides `DB` and closes the pool on shutdown.
  - `runMigrations(url: string, migrationsFolder: string): Promise<void>` (drizzle migrator).
  - `GrpcClientsModule.register(clients: { name: string; protoPackage: string; protoFile: string; url: string }[])` and `grpcServiceProvider<T>(token: string | symbol, clientName: string, serviceName: string): Provider`. The provider resolves to `client.getService<T>(serviceName)`, so consumers inject the typed ts-proto `…ServiceClient` directly.
  - `@ticketing/platform/testing`: `startPostgres(opts: { migrationsFolder: string }): Promise<{ url: string; db: NodePgDatabase; stop(): Promise<void> }>` (Testcontainers, migrations applied).

- [ ] **Step 1: Write the failing integration test.** `startPostgres` on a fixture migrations folder that creates table `t(id int)`; `db.execute(sql\`insert into t values (1)\`)` then `select count(*)` → `1`; after `stop()` the URL no longer connects.
- [ ] **Step 2:** Run `pnpm --filter @ticketing/platform test:int`. Expected: FAIL.
- [ ] **Step 3:** Implement. `test:int` uses a jest config matching `*.int-spec.ts` with a 120 s timeout. Put it in the root `jest.preset.cjs` so every package reuses it.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(platform): database module, migrations, grpc clients, postgres test helper`

### Task 7: Identity — domain & application

**Files:**
- Create: `services/identity/{package.json,tsconfig.json,CLAUDE.md}`, `services/identity/src/domain/{email.ts,password-policy.ts,user.ts,refresh-token.ts}`, `services/identity/src/application/{ports.ts,auth.service.ts}`
- Test: `services/identity/src/application/auth.service.spec.ts` (in-memory fakes in `services/identity/test/fakes.ts`)

**Interfaces:**
- Consumes: `AggregateRoot`, `Entity`, `DomainError` factories (Task 4)
- Produces:
  - `Email.parse(raw: string): Email`: trims, lowercases, basic format check, otherwise `validation`. Has `value: string`.
  - `assertPasswordPolicy(pw: string): void`: length 8–128, otherwise `validation`.
  - `type Role = 'BUYER' | 'ADMIN'`; `User extends AggregateRoot` with `email: Email; passwordHash: string; role: Role; createdAt: Date`, and `User.register({ id, email, passwordHash, role = 'BUYER', now })`.
  - `RefreshToken extends Entity` with `userId; tokenHash; expiresAt; revokedAt: Date | null`, and `isActive(now): boolean`, `revoke(now): void`.
  - Ports in `ports.ts`:
    - `UserRepository { findByEmail(e: Email): Promise<User | null>; findById(id: string): Promise<User | null>; insert(u: User): Promise<void> }`. `insert` throws `conflict` on a duplicate email.
    - `RefreshTokenRepository { insert(t): Promise<void>; findByHash(h: string): Promise<RefreshToken | null>; save(t): Promise<void>; revokeAllForUser(userId: string, now: Date): Promise<void> }`
    - `PasswordHasher { hash(pw): Promise<string>; verify(hash, pw): Promise<boolean> }`
    - `AccessTokenIssuer { issue(c: { sub: string; role: Role }): Promise<{ token: string; expiresInSeconds: number }> }`
    - `OpaqueTokens { generate(): { raw: string; hash: string }; hash(raw: string): string }`
    - `Clock { now(): Date }`, `IdGenerator { next(): string }`
  - `AuthService` (constructor takes the ports) with `register({ email, password })`, `login({ email, password })`, `refresh(rawRefreshToken)`, and `logout(rawRefreshToken): Promise<void>`. The first three return `Promise<AuthResult>`, where `AuthResult = { accessToken, accessExpiresInSeconds, refreshToken, refreshExpiresAt: Date, user: { id, email, role } }`. `REFRESH_TTL_MS = 7 * 24 * 3600 * 1000`.

- [ ] **Step 1: Write failing tests** `auth.service.spec.ts`:
  - `register` normalizes `' Alice@X.com '` → user email `alice@x.com`, role `BUYER`, returns tokens.
  - `register` with password `'short'` → `VALIDATION`. Registering an existing email → `CONFLICT`.
  - `login` with an unknown email and with a wrong password → both `UNAUTHORIZED` with the **same** message `'Invalid email or password'`.
  - `refresh(valid)` → a new refresh token ≠ old; the old token is revoked.
  - **Review Focus 2:** `refresh(old)` after it was rotated → `UNAUTHORIZED`, **and** the newest token of that user is no longer active.
  - `refresh` of a token with `expiresAt < now` → `UNAUTHORIZED`. `logout(raw)` revokes it; logout of an unknown token resolves without error.
- [ ] **Step 2:** Run `pnpm --filter identity test`. Expected: FAIL.
- [ ] **Step 3:** Implement the domain and `AuthService`. Write `services/identity/CLAUDE.md` (≤ 30 lines: purpose, layers, commands, "extends @ticketing/platform").
- [ ] **Step 4:** Run the tests and `pnpm depcruise services/identity`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(identity): user and refresh-token domain, auth service`

### Task 8: Identity — infrastructure

**Files:**
- Create: `services/identity/src/infrastructure/{db/schema.ts,db/migrations/*,drizzle-user.repository.ts,drizzle-refresh-token.repository.ts,argon2-password-hasher.ts,jose-access-token-issuer.ts,crypto-opaque-tokens.ts}`, `services/identity/drizzle.config.ts`
- Test: `services/identity/src/infrastructure/infrastructure.int-spec.ts`

**Interfaces:**
- Consumes: ports (Task 7), `startPostgres` (Task 6)
- Produces:
  - Tables: `users(id uuid pk, email text unique not null, password_hash text, role text check in ('BUYER','ADMIN'), created_at timestamptz)`, `refresh_tokens(id uuid pk, user_id uuid fk, token_hash text unique, expires_at, revoked_at null)`.
  - `JoseAccessTokenIssuer(opts: { privateKeyPem: string; kid: string; ttlSeconds = 900 })` implements `AccessTokenIssuer` with RS256, `iss='ticketing-identity'`, `aud='ticketing'`. Also exposes `publicJwks(): Promise<{ keys: JWK[] }>`.
  - `CryptoOpaqueTokens`: 32 random bytes, base64url; hash = SHA-256 hex.

- [ ] **Step 1: Write failing integration tests:**
  - **Review Focus 1:** `Promise.allSettled([insert(user 'A@x.com'), insert(user 'a@x.com')])` (both built via `Email.parse`) → exactly one fulfilled, one rejected with `DomainError` code `CONFLICT`.
  - `revokeAllForUser` sets `revoked_at` on every active token of that user only.
  - `JoseAccessTokenIssuer`: issue → verify with `createLocalJWKSet(await publicJwks())` → `sub`, `role`, `aud`, `iss` match; the header `kid` equals the configured kid.
  - `Argon2PasswordHasher`: `verify(hash('pw123456'), 'pw123456')` → true; a wrong password → false.
- [ ] **Step 2:** Run `pnpm --filter identity test:int`. Expected: FAIL.
- [ ] **Step 3:** Implement. Generate migrations with `drizzle-kit generate`. The repository maps unique-violation `23505` → `conflict('Email already registered')`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(identity): postgres repositories, argon2, jose token issuer`

### Task 9: Identity — gRPC + JWKS interface, wiring, admin seed

**Files:**
- Create: `services/identity/src/{main.ts,env.ts,identity.module.ts}`, `services/identity/src/interface/{grpc/identity.grpc-controller.ts,http/jwks.controller.ts}`, `services/identity/src/seed.ts`
- Test: `services/identity/test/identity.int-spec.ts`

**Interfaces:**
- Consumes: `bootstrapGrpcService`, `PlatformModule`, `DatabaseModule`, `runMigrations` (Tasks 5–6); generated `IdentityServiceController`, `IdentityServiceControllerMethods` (Task 3)
- Produces:
  - gRPC `ticketing.identity.v1.IdentityService` on `GRPC_PORT` (default 50051). HTTP `GET /.well-known/jwks.json` and `/healthz` on `HTTP_PORT` (default 4001).
  - `env.ts` = `baseEnvSchema.extend({ DATABASE_URL, JWT_PRIVATE_KEY_PEM, JWT_KID, SEED_ADMIN_EMAIL?, SEED_ADMIN_PASSWORD? })`.
  - `pnpm --filter identity seed`: creates the admin user if absent. Running it twice is a no-op.

- [ ] **Step 1: Write the failing integration test.** Boot the module against `startPostgres`, then call over a real gRPC client: `register` → `login` with the same credentials → `user.role === 'ROLE_BUYER'`. Calling `login` with a bad password rejects with gRPC code `UNAUTHENTICATED` (16). `GET /.well-known/jwks.json` → `keys[0].kid === JWT_KID`, with no `d` field (no private material).
- [ ] **Step 2:** Run `pnpm --filter identity test:int`. Expected: FAIL.
- [ ] **Step 3:** Implement. The controller only maps between proto and `AuthService` (the role enum is mapped in one function). The module wires ports to adapters with `useFactory`.
- [ ] **Step 4:** Run the test. Then run `make up && make keys && pnpm --filter identity dev`. Expected: the test passes, and the service logs `gRPC listening on 50051`.
- [ ] **Step 5: Commit** `feat(identity): grpc service, jwks endpoint, admin seed`

### Task 10: API gateway — auth edge

**Files:**
- Create: `services/api-gateway/{package.json,CLAUDE.md}`, `services/api-gateway/src/{main.ts,env.ts,app.module.ts}`, `services/api-gateway/src/auth/{jwt-auth.guard.ts,decorators.ts,auth.controller.ts,auth-cookies.ts}`
- Test: `services/api-gateway/src/auth/jwt-auth.guard.spec.ts`, `services/api-gateway/test/auth.e2e-spec.ts`

**Interfaces:**
- Consumes: `bootstrapHttpService`, `GrpcClientsModule`, `grpcServiceProvider`, `ZodValidationPipe`, `RpcToHttpExceptionFilter` (Tasks 5–6); `IdentityServiceClient` (Task 3)
- Produces:
  - `@Public()` and `@Roles('ADMIN')` decorators. A global `JwtAuthGuard` reads the access token from cookie `access_token` or from `Authorization: Bearer`. It verifies with `createRemoteJWKSet(IDENTITY_JWKS_URL)` (checking `iss` and `aud`) and sets `req.user: { id: string; role: 'BUYER' | 'ADMIN' }`.
  - `setAuthCookies(res, r: { accessToken; accessExpiresInSeconds; refreshToken; refreshExpiresAt }, secure: boolean)`:
    - `access_token`: httpOnly, SameSite=Lax, path `/`.
    - `refresh_token`: httpOnly, SameSite=Strict, path `/auth`.
    - `clearAuthCookies(res)` removes both.
  - REST endpoints:
    - `POST /auth/register` (201) and `POST /auth/login` (200). Body `{ email, password }`. Response `{ user }`, with the cookies set.
    - `POST /auth/refresh` (200). Reads the refresh cookie.
    - `POST /auth/logout` (204).
    - `GET /auth/me` → `{ id, role }`.
    - `/auth/*` is rate-limited to 10 requests/min per IP (`@nestjs/throttler`).
  - `env.ts` adds `IDENTITY_GRPC_URL`, `IDENTITY_JWKS_URL`, `CORS_ORIGINS` (comma list), `COOKIE_SECURE` (bool). `HTTP_PORT` defaults to 4000.

- [ ] **Step 1: Write failing tests.**
  - Guard unit tests. Sign tokens with a test key served by a local JWKS:
    - valid → passes, `req.user` set
    - **Review Focus 5:** expired, tampered signature, unknown `kid`, or wrong `aud` → `UnauthorizedException` (401)
    - `@Public()` route with no token → passes
    - `@Roles('ADMIN')` route with a BUYER token → 403
  - e2e with supertest. `IdentityServiceClient` is replaced by a stub:
    - login → 200 and `set-cookie` contains `access_token=…; HttpOnly; SameSite=Lax` and `refresh_token=…; Path=/auth`
    - body `{ email: 'x' }` → 400 with `error.code === 'INVALID_ARGUMENT'`
    - **Review Focus 5:** stub throws gRPC `UNAVAILABLE` → 503 with `error.code === 'UNAVAILABLE'`
- [ ] **Step 2:** Run `pnpm --filter api-gateway test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5 — Phase 0 exit check:**
  1. Start identity and the gateway, then run `curl -i -X POST localhost:4000/auth/register -H 'content-type: application/json' -d '{"email":"a@b.co","password":"password1"}'`. Expected: 201 with two `Set-Cookie` headers.
  2. In Grafana → Explore → Tempo, search service `api-gateway`. Expected: one trace containing spans from `api-gateway` (HTTP + gRPC client), `identity` (gRPC server), and `pg` queries.
- [ ] **Step 6: Commit** `feat(gateway): jwt guard, auth endpoints with httpOnly cookies`

### Task 11: Shared Dockerfile, compose app profile, CI

**Files:**
- Create: `docker/node-service.Dockerfile`, `.github/workflows/ci.yml`, `.dockerignore`
- Modify: `docker-compose.yml`, `Makefile`

**Interfaces:**
- Produces:
  - One Dockerfile for every Node service: `ARG SERVICE`, `turbo prune $SERVICE --docker`, multi-stage build, non-root runtime, `CMD node dist/main.js`. No per-service Dockerfiles.
  - Compose profile `apps` builds `identity` and `api-gateway` (catalog and web are added in their own tasks), wired with the env from `.env`. `make up-all` = `docker compose --profile apps up -d --build --wait`.
  - `ci.yml`, on PRs and on pushes to main, runs: `pnpm install --frozen-lockfile` → `buf lint` → `buf breaking proto --against '.git#branch=main,subdir=proto'` (PRs only) → `pnpm gen && git diff --exit-code` → `pnpm lint typecheck depcruise test test:int` → docker build of each service.

- [ ] **Step 1:** Write the files.
- [ ] **Step 2:** Run `make up-all && curl -sf localhost:4000/healthz && curl -sf localhost:4001/.well-known/jwks.json`. Expected: `{"status":"ok"}` and a JWKS.
- [ ] **Step 3:** Push to GitHub. Expected: the CI workflow is green. (If the remote isn't created yet, create it first. The owner decides the visibility.)
- [ ] **Step 4: Commit** `ci: shared service dockerfile, compose apps profile, pipeline`

---

## Phase 1 — Catalog & Seat Map

### Task 12: Catalog — domain (venue blueprint, event aggregate)

**Files:**
- Create: `services/catalog/{package.json,CLAUDE.md}`, `services/catalog/src/domain/{venue.ts,venue-blueprint.ts,event.ts,events.ts}`
- Test: `services/catalog/src/domain/venue.spec.ts`, `services/catalog/src/domain/event.spec.ts`

**Interfaces:**
- Consumes: `AggregateRoot`, `Entity`, `DomainError` factories (Task 4)
- Produces:
  - `VenueBlueprint = { slug; name; width; height; sections: { code; name; rows: string[]; seatsPerRow: number; origin: { x; y }; spacing: { x; y }; svgPath?: string }[] }`
  - `Venue extends AggregateRoot` with `slug; name; width; height; sections: Section[]`. `Section = { id; code; name; svgPath; seats: Seat[] }`, `Seat = { id; row; number; x; y }`.
  - `Venue.fromBlueprint(bp: VenueBlueprint, ids: IdGenerator): Venue`:
    - The seat in row index `r`, column `i` gets `number = i+1`, `x = origin.x + i*spacing.x`, `y = origin.y + r*spacing.y`.
    - If `svgPath` is omitted, it is a rectangle path around the seat bounds with 12 units of padding.
    - Validation:
      - section codes must be unique
      - `rows` must be non-empty and unique
      - `seatsPerRow` must be 1–100
      - every seat must lie within `0..width` × `0..height`
      - a violation throws `validation` with `details.section`
  - `IdGenerator` is defined in `services/catalog/src/application/ports.ts` (Task 14). The domain takes it only as a parameter type; a structural `{ next(): string }` type keeps the domain independent.
  - `type EventStatus = 'DRAFT' | 'PUBLISHED'`. `Event extends AggregateRoot` with `venueId; name; startsAt: Date; status; publishedAt: Date | null; prices: ReadonlyMap<string, bigint>`.
    - `Event.create({ id, venue: Venue, name, startsAt, now })`:
      - name trimmed, 3–120 chars
      - `startsAt > now`
      - captures `sections: { id; code }[]` from the venue
    - `setPrice(sectionId, priceVnd: bigint)`:
      - status must be `DRAFT`, else `conflict('Published events are immutable')`
      - section must belong to the venue, else `validation`
      - `priceVnd > 0n`, else `validation`
    - `publish(now)`:
      - status must be `DRAFT`, else `conflict`
      - every section must be priced, else `validation('Sections without price', { missingSections: string[] /* codes */ })`
      - sets `publishedAt` and records `EventPublished { type: 'catalog.EventPublished', eventId, venueId, occurredAt }`

- [ ] **Step 1: Write failing tests.**
  - `fromBlueprint` of one section `{ rows: ['A','B'], seatsPerRow: 3, origin: {x:100,y:50}, spacing: {x:20,y:25} }` → 6 seats; seat B3 = `{ row: 'B', number: 3, x: 140, y: 75 }`. A duplicate section code → `VALIDATION`.
  - **Review Focus 4:** `publish` with one of two sections priced → `VALIDATION` with `details.missingSections` equal to `['102']`.
  - After publishing, `setPrice` → `CONFLICT`. Publishing twice → `CONFLICT`. `pullEvents()` after publish → one `catalog.EventPublished`.
  - `create` with `startsAt` in the past → `VALIDATION`.
- [ ] **Step 2:** Run `pnpm --filter catalog test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Write `services/catalog/CLAUDE.md`.
- [ ] **Step 4:** Run the tests and `pnpm depcruise services/catalog`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(catalog): venue blueprint and event aggregate`

### Task 13: Catalog — infrastructure (repositories + layout read model)

**Files:**
- Create: `services/catalog/src/infrastructure/{db/schema.ts,db/migrations/*,drizzle-venue.repository.ts,drizzle-event.repository.ts,drizzle-layout.query.ts}`, `services/catalog/drizzle.config.ts`
- Test: `services/catalog/src/infrastructure/infrastructure.int-spec.ts`

**Interfaces:**
- Consumes: ports from Task 14's `ports.ts`. Create that file in this task if it doesn't exist yet; its contents are specified below and Task 14 only adds the service.
- Produces:
  - Tables:
    - `venues(id, slug unique, name, width, height)`
    - `sections(id, venue_id, code, name, svg_path, unique(venue_id, code))`
    - `seats(id, section_id, row, number, x, y, unique(section_id, row, number))`
    - `events(id, venue_id, name, starts_at, status, published_at)`
    - `event_prices(event_id, section_id, price_vnd bigint, pk(event_id, section_id))`
  - Ports in `services/catalog/src/application/ports.ts`:
    - `VenueRepository { insertIfAbsent(v: Venue): Promise<'inserted' | 'exists'>; findById(id): Promise<Venue | null>; list(): Promise<Venue[]> }`. `list` returns sections without seats (`seats: []`).
    - `EventRepository { insert(e: Event): Promise<void>; save(e: Event): Promise<void>; findById(id): Promise<Event | null>; listPublished(): Promise<Event[]> }`
    - `LayoutQuery { getLayout(eventId: string): Promise<EventLayoutView | null> }`. `EventLayoutView` mirrors the proto `EventLayout` in camelCase, with `priceVnd: bigint` and `status`.
    - `IdGenerator { next(): string }`, `Clock { now(): Date }`
  - `insertIfAbsent` is keyed by `slug` and writes venue + sections + seats in one transaction (seats bulk-inserted).

- [ ] **Step 1: Write failing integration tests:**
  - insert a 2-section venue → `insertIfAbsent` again → `'exists'`, and the seat count is unchanged
  - an event with prices round-trips through `save`/`findById`, with `prices` equal to the same `Map`
  - `getLayout` returns sections ordered by `code`, seats ordered by row then number, `priceVnd` as bigint, and `status`
  - `getLayout` of an unknown id → `null`
- [ ] **Step 2:** Run `pnpm --filter catalog test:int`. Expected: FAIL.
- [ ] **Step 3:** Implement. `getLayout` uses one query for seats joined with sections plus one query for event and prices. Do not issue a query per section.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(catalog): postgres repositories and layout read model`

### Task 14: Catalog — application service, gRPC interface, seed

**Files:**
- Create: `services/catalog/src/application/catalog.service.ts`, `services/catalog/src/{main.ts,env.ts,catalog.module.ts}`, `services/catalog/src/interface/grpc/catalog.grpc-controller.ts`, `services/catalog/seed/demo-arena.json`, `services/catalog/src/seed.ts`
- Test: `services/catalog/src/application/catalog.service.spec.ts`, `services/catalog/test/catalog.int-spec.ts`

**Interfaces:**
- Consumes: ports (Task 13), domain (Task 12), platform (Tasks 5–6), `CatalogServiceController` (Task 3)
- Produces:
  - `CatalogService`:
    - `listVenues()`
    - `createEvent({ venueId, name, startsAt: Date, prices: { sectionId, priceVnd: bigint }[] }): Promise<Event>`: an unknown venue → `notFound`
    - `publishEvent(id)`
    - `listPublishedEvents()`
    - `getEvent(id, { includeDraft })`
    - `getEventLayout(id, { includeDraft }): Promise<EventLayoutView>`: a draft with `includeDraft=false` → `notFound('Event not found')`, the same message as a missing event
  - gRPC `ticketing.catalog.v1.CatalogService` on `GRPC_PORT` 50052, HTTP 4002. A single mapper file `interface/grpc/mappers.ts` converts domain/view ↔ proto (`bigint` ↔ string, `Date` ↔ ISO string, status enums).
  - `demo-arena.json`: slug `demo-arena`, 1200×900, sections `101`–`106` in a 3×2 grid and `201`–`203` in a back row. Every section has rows `A`–`H` with 14 seats per row (9 sections, 112 seats each, 1008 total), spaced 18×20.
  - `pnpm --filter catalog seed`:
    - inserts the venue if absent
    - creates and publishes `"Demo Night"` 30 days ahead, if no event with that name exists
    - prices: `101`–`103` → 2,500,000; `104`–`106` → 1,800,000; `201`–`203` → 800,000

- [ ] **Step 1: Write failing tests.**
  - Unit tests with fakes:
    - a draft layout with `includeDraft=false` → `NOT_FOUND`
    - `includeDraft=true` → returned
    - `createEvent` on an unknown venue → `NOT_FOUND`
  - Integration test over a real gRPC client after running the seed:
    - `ListPublishedEvents` has `"Demo Night"`
    - `GetEventLayout` → 9 sections, section `101` has 112 seats, `priceVnd === '2500000'` (string)
    - **Review Focus 3:** `CreateEvent` with `prices: []` then `GetEvent({ includeDraft: true })` → `prices` is `[]` (not undefined) and `status === 'EVENT_STATUS_DRAFT'`
    - publishing that event → `INVALID_ARGUMENT` (3)
- [ ] **Step 2:** Run `pnpm --filter catalog test test:int`. Expected: FAIL.
- [ ] **Step 3:** Implement. Add catalog to the compose `apps` profile.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(catalog): grpc service, demo venue and event seed`

### Task 15: API gateway — catalog routes

**Files:**
- Create: `services/api-gateway/src/catalog/{catalog.controller.ts,admin-catalog.controller.ts,dto.ts}`
- Modify: `services/api-gateway/src/app.module.ts`
- Test: `services/api-gateway/test/catalog.e2e-spec.ts`

**Interfaces:**
- Consumes: guard and decorators (Task 10), `CatalogServiceClient` (Task 3)
- Produces (JSON is camelCase, prices as strings of VND):
  - `@Public() GET /events` → `{ events: Event[] }`
  - `@Public() GET /events/:id` → `Event`
  - `@Public() GET /events/:id/layout` → `EventLayout`. Headers:
    - `Cache-Control: public, max-age=300, s-maxage=86400`
    - `ETag: "layout-<eventId>-<epoch ms of publishedAt>"`
    - a matching `If-None-Match` → 304 with empty body
    - an ADMIN caller passes `includeDraft=true` and gets `Cache-Control: private, no-store`
  - `@Roles('ADMIN') GET /admin/venues`, `POST /admin/events` (body `{ venueId, name, startsAt, prices: { sectionId, priceVnd }[] }`, with `priceVnd` a digit string), `POST /admin/events/:id/publish`

- [ ] **Step 1: Write failing e2e tests** (catalog client stubbed):
  - layout → 200 with the exact `Cache-Control`; the repeat with `If-None-Match` → 304
  - **Review Focus 4:**
    - stub throws `NOT_FOUND` for a draft → public gets 404
    - an ADMIN token → the stub is called with `includeDraft: true`, and the response has `Cache-Control: private, no-store`
    - publish where the stub throws `INVALID_ARGUMENT` → 400 with the message passed through
  - `POST /admin/events` with a BUYER token → 403; with `priceVnd: '1.5'` → 400
- [ ] **Step 2:** Run `pnpm --filter api-gateway test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gateway): public catalog and admin event routes`

### Task 16: Web — foundation & auth pages

**Files:**
- Create: `apps/web` (Next.js App Router, TS), `apps/web/src/lib/api.ts`, `apps/web/src/app/{layout.tsx,page.tsx,login/page.tsx,register/page.tsx}`, `apps/web/src/components/auth-form.tsx`
- Test: `apps/web/src/lib/api.spec.ts`

**Interfaces:**
- Consumes: gateway REST (Tasks 10, 15)
- Produces:
  - `class ApiError extends Error { status: number; code: string }`
  - `apiFetch<T>(path: string, init?: RequestInit): Promise<T>`:
    - base URL `NEXT_PUBLIC_API_URL`, `credentials: 'include'`, JSON
    - on a 401 from any path except `/auth/*`, calls `POST /auth/refresh` once, then retries the original request once
    - a failure throws `ApiError` from the body's `error.code` and `error.message`
    - a 204 resolves to `undefined`
  - `/` lists published events, rendered on the server and revalidated every 60 s. `/login` and `/register` share `<AuthForm mode>`. On success they redirect to `/`, and the header shows the email from `/auth/me`.

- [ ] **Step 1: Write failing tests** (fetch mocked):
  - 401 on `/events/x` → refresh called → retry succeeds → returns data
  - 401 on the retry → throws `ApiError` with status 401, and refresh was called exactly once
  - 401 on `/auth/login` → no refresh attempt
  - 400 body → `ApiError.code === 'INVALID_ARGUMENT'`
- [ ] **Step 2:** Run `pnpm --filter web test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Add web to the compose `apps` profile.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): api client with refresh retry, auth pages, event list`

### Task 17: Web — interactive seat map (overview → zoom → select)

**Files:**
- Create: `apps/web/src/lib/seat-map.ts`, `apps/web/src/components/seat-map/{seat-map.tsx,overview.tsx,section-view.tsx,selection-panel.tsx,legend.tsx}`, `apps/web/src/app/events/[id]/page.tsx`
- Test: `apps/web/src/lib/seat-map.spec.ts`, `apps/web/src/components/seat-map/seat-map.spec.tsx`

**Interfaces:**
- Consumes: `EventLayout` JSON (Task 15), `apiFetch` (Task 16)
- Produces:
  - `sectionBounds(section: LayoutSection, padding = 20): { x; y; width; height }` (bounds of the seats).
  - `tierColors(sections: LayoutSection[]): Map<string, string>` (sectionId → color). Distinct prices are sorted descending and take palette colors in order: `['#e63946', '#f4a261', '#8e7dbe', '#2a9d8f', '#457b9d', '#6b7280']`. Prices beyond six reuse the last color.
  - `toggleSeat(selected: string[], seatId: string, max = 6): { selected: string[]; error?: 'MAX_REACHED' }`
  - `formatVnd(v: string): string` (`Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })`, parsed through `BigInt`).
  - `<SeatMap layout>` is a client component:
    - The overview is an SVG in venue coordinates with section paths filled by tier, showing code and price on hover (`data-testid="section"`).
    - Clicking a section shows `<SectionView>`: the same coordinate space with `viewBox` = `sectionBounds`, seats as circles r=7 (`data-testid="seat"`, `aria-label="Row D seat 7"`), and row labels. A "Back to overview" button returns.
    - `<SelectionPanel>` lists `"<code> · <row><number>"`, the total, and a disabled "Hold seats" button titled "Available in the next phase".
    - `<Legend>` shows Available / Selected (Held / Sold are styled now and used in Phase 2).
  - `/events/[id]` fetches the layout on the server (public, cacheable) and renders `<SeatMap>`.

- [ ] **Step 1: Write failing tests.**
  - `seat-map.spec.ts`:
    - `sectionBounds` of seats at (100,50) and (140,75) with padding 20 → `{ x: 80, y: 30, width: 80, height: 65 }`
    - `tierColors` with prices 800k, 2.5M, 1.8M → 2.5M maps to `#e63946`, 800k to `#8e7dbe`
    - `toggleSeat` adds, removes, and returns `MAX_REACHED` with the selection unchanged at 6
    - `formatVnd('2500000')` contains `2.500.000`
  - `seat-map.spec.tsx` (Testing Library) with a 2-section fixture:
    - 2 `section` elements
    - clicking the first shows its seats
    - clicking two seats → the panel shows both and the correct total
    - clicking a 7th seat in a 7-seat fixture shows the message "You can select up to 6 seats"
- [ ] **Step 2:** Run `pnpm --filter web test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): overview and zoomable section seat map with selection`

### Task 18: Web — admin event page + Phase 1 end-to-end check

**Files:**
- Create: `apps/web/src/app/admin/events/new/page.tsx`, `apps/web/src/components/admin/event-form.tsx`, `apps/web/playwright.config.ts`, `apps/web/e2e/phase1.spec.ts`
- Modify: `Makefile` (`make e2e`)

**Interfaces:**
- Consumes: admin routes (Task 15), `apiFetch` (Task 16)
- Produces: `/admin/events/new`:
  - Redirects to `/login` when `/auth/me` is not ADMIN.
  - Form fields: venue select (from `/admin/venues`), name, starts-at (local datetime → ISO), one price input per section (VND digits). Section prices can be filled in bulk by section prefix (`1xx`, `2xx`).
  - "Create draft" → POST; then "Publish" → POST publish → redirect to `/events/:id`. Errors show `ApiError.message`.

- [ ] **Step 1: Write the failing e2e test** `phase1.spec.ts`. It runs against `make up-all` plus both seeds:
  1. Log in as the seeded admin.
  2. Create `"E2E Night <timestamp>"` with all sections at 1000000 → Publish.
  3. On the event page: 9 `section` elements.
  4. Click section `105` → 112 `seat` elements. Click seat `Row A seat 1` → the panel shows `105 · A1`.
  5. A second browser context, logged out, opens `/admin/events/new` → redirected to `/login`.
- [ ] **Step 2:** Run `make e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement the page and form.
- [ ] **Step 4:** Run `make e2e`. Expected: PASS.
- [ ] **Step 5 — Phase 1 exit check:** Run `curl -sI localhost:4000/events/<demo-id>/layout`. Expected: `Cache-Control: public, max-age=300, s-maxage=86400` and an `ETag`. In Grafana, the layout request shows one trace gateway → catalog → pg. Tracing the Next.js server itself is left for Phase 10 polish.
- [ ] **Step 6: Commit** `feat(web): admin event creation and phase 1 e2e`
