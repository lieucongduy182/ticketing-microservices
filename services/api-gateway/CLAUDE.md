# services/api-gateway

REST edge. Holds no domain and no DB: it verifies access JWTs and forwards auth calls to identity over gRPC. Extends `@ticketing/platform` (`bootstrapHttpService`, `PlatformModule`, `GrpcClientsModule`, `ZodValidationPipe`, `RpcToHttpExceptionFilter`).

## Layout

- `src/env.ts` env schema (`IDENTITY_GRPC_URL`, `IDENTITY_JWKS_URL`, `CORS_ORIGINS`, `COOKIE_SECURE`, `HTTP_PORT` default 4000).
- `src/app.module.ts` wiring. `forRoot(env, overrides)`: overrides replace same-token providers (tests pass a stub `IDENTITY_CLIENT` or a local `JWKS`).
- `src/auth/jwt-auth.guard.ts` global guard: token from `access_token` cookie or `Authorization: Bearer`; RS256, `iss=ticketing-identity`, `aud=ticketing`, keys from identity's JWKS (`JWKS` token). Routes are protected unless `@Public()`; `@Roles('ADMIN')` gives 403 to others. Key-retrieval failures (network error, JWKSTimeout, non-200 JWKS) give 503, never 401; token-validation errors give 401.
- `src/auth/auth.controller.ts` `/auth/{register,login,refresh,logout,me}`; Throttled to 10 requests/min per IP per `/auth` endpoint (ThrottlerGuard tracks per route; the single limit lives in `ThrottlerModule.forRoot` in `app.module.ts`). `auth-cookies.ts` owns cookie names and flags (refresh cookie: Strict, path `/auth`).

## Rules

- Every error body is `{ error: { code, message } }` (platform filter).
- `COOKIE_SECURE` is parsed from the strings `true`/`false`; never `z.coerce.boolean()`.
- Specs live under `src/` (vitest only includes `src/**`). `auth.e2e.spec.ts` includes a real gRPC client pointed at a dead port to prove UNAVAILABLE → 503.

## Commands

`pnpm --filter api-gateway test` / `typecheck` / `lint`; `dev` builds and runs with the OTel preload (needs identity running).
