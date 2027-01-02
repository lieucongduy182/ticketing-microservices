# services/api-gateway

REST edge. Holds no domain and no DB: it verifies access JWTs and forwards auth calls to identity and catalog calls to catalog and seat holds to seat-inventory over gRPC. Extends `@ticketing/platform` (`bootstrapHttpService`, `PlatformModule`, `GrpcClientsModule`, `ZodValidationPipe`, `RpcToHttpExceptionFilter`).

## Layout

- `src/env.ts` env schema (`IDENTITY_GRPC_URL`, `CATALOG_GRPC_URL` default localhost:50052, `INVENTORY_GRPC_URL` default localhost:50053, `IDENTITY_JWKS_URL`, `CORS_ORIGINS`, `COOKIE_SECURE`, `HTTP_PORT` default 4000).
- `src/app.module.ts` wiring. `forRoot(env, overrides)`: overrides replace same-token providers (tests pass a stub `IDENTITY_CLIENT` or a local `JWKS`).
- `src/auth/jwt-auth.guard.ts` global guard: token from `access_token` cookie or `Authorization: Bearer`; RS256, `iss=ticketing-identity`, `aud=ticketing`, keys from identity's JWKS (`JWKS` token). Routes are protected unless `@Public()`; on a `@Public()` route a valid token still sets `req.user` (invalid/expired/JWKS outage = anonymous, never 401/503); `@Roles('ADMIN')` gives 403 to others. Key-retrieval failures (network error, JWKSTimeout, non-200 JWKS) give 503, never 401; token-validation errors give 401.
- `src/auth/auth.controller.ts` `/auth/{register,login,refresh,logout,me}` (`me` looks the user up in identity via `GetUser` and returns `{ id, email, role }`); Throttled to 10 requests/min per IP per `/auth` endpoint (ThrottlerGuard tracks per route; the single limit lives in `ThrottlerModule.forRoot` in `app.module.ts`). `auth-cookies.ts` owns cookie names and flags (refresh cookie: Strict, path `/auth`).
- `src/catalog/` `catalog.controller.ts` public `GET /events`, `/events/:id`, `/events/:id/layout`; `admin-catalog.controller.ts` `@Roles('ADMIN')` `GET /admin/venues`, `POST /admin/events`, `POST /admin/events/:id/publish`; `dto.ts` zod schemas (`priceVnd` positive int64 digit string, `startsAt` ISO with offset); `mappers.ts` is the single proto → JSON place (events, layout, venues).
  - Layout caching: only published layouts get `Cache-Control: public, max-age=300, s-maxage=86400` plus ETag `"layout-<id>-<publishedAt ms>"` (If-None-Match exact or comma list, `W/` tolerated → 304). Drafts are opt-in: `?includeDraft=true` (only the literal `true`), honoured only for an ADMIN caller; everyone else (and admins without the param) get the public cacheable path, the param ignored, never 403. A draft or a layout without `publishedAt` gets `private, no-store` and no ETag. Express auto-ETag is off (`bootstrapHttpService`).
  - JSON: prices are strings; an unpriced layout section has `priceVnd: null`; an empty `publishedAt` is `null`.
- `src/inventory/` `inventory.controller.ts`: public `GET /events/:id/availability` (`Cache-Control: no-store`, only HELD/SOLD seats); authenticated `POST /events/:id/holds` `{seatIds (1..50 uuids), idempotencyKey (uuid)}` → 201, `GET /events/:id/holds/me` → 200 or a plain 404 (normal "no hold"), `DELETE /holds/:id` → 204. Each authenticated call sends gRPC metadata `x-user-id = req.user.id` (the JWT `sub`). Inventory's CONFLICT arrives as 409 with `error.details` (`unavailableSeatIds` / `holdStatus`). `dto.ts`, `mappers.ts` (`holdId`, `ttlSeconds`).

## Rules

- Every error body is `{ error: { code, message, details? } }` (platform filter).
- `COOKIE_SECURE` is parsed from the strings `true`/`false`; never `z.coerce.boolean()`.
- Specs live under `src/` (vitest only includes `src/**`). `auth.e2e.spec.ts` includes a real gRPC client pointed at a dead port to prove UNAVAILABLE → 503.

## Commands

`pnpm --filter api-gateway test` / `typecheck` / `lint`; `dev` builds and runs with the OTel preload (needs identity and catalog running).
