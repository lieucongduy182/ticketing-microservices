# Seated Event Ticketing Platform — Design

Date: 2026-12-06 · Status: draft for approval

## 1. Intent

A learning-and-portfolio microservices project that solves a real problem the hard way, on purpose:
selling **assigned seats** for events (concerts, theatre) where many buyers race for the same seats
at on-sale time. The owner is learning microservices (NestJS, Go, gRPC, protobuf, Kafka, PostgreSQL,
Redis, Docker/K8s, Cloudflare) at 10–15 h/week with no deadline; the public demo happens only once
everything is complete. Success is not feature count. Success is **evidence**: a load test where
thousands of virtual buyers fight over a few hundred seats and the system sells **zero seats twice**,
with dashboards and a before/after story (PostgreSQL arbiter → Redis hot path) backed by numbers.

During the build the architect role issues change requests (CRs) at phase boundaries, like a real PO,
so the system has to absorb change.

## 2. Goals, non-goals, anti-goals

**Goals**
- Buyer flow: browse event → overview map of sections → zoom into a section → pick exact seats →
  10-minute hold with countdown → pay → e-ticket with signed QR → check-in scan.
- Seat states visible to every viewer in near real time (available / held by others / sold / mine).
- Correct under concurrency, retries, duplicate messages, crashes and late payments (§6).
- Measured performance: baseline with PostgreSQL as arbiter, then Redis hot path as a CR, same test.
- Production-like deploy: k3s on one VPS behind Cloudflare, public demo URL at the end.
- Code that shows DDD + Clean/Hexagonal architecture with enforced layer boundaries.

**Non-goals**
- Multi-tenant organizer SaaS. One admin role creates venues/events.
- GUI seat-map editor. Venues are seeded from JSON (sections with SVG paths, rows, seats with x/y).
- Real money. Payment providers run in sandbox/simulated mode only.
- Mobile apps. Responsive web only.
- General-admission standing zones (deferred to a CR, §10).

**Anti-goals** (fail even if it "works")
- Any double-sold seat, or money taken with neither a ticket nor a refund.
- A distributed monolith: services sharing a database or calling each other in long synchronous chains.
- Framework types leaking into domain code.
- Infra that won't fit one modest VPS (no 3-broker Kafka, no per-service Postgres instances).

## 3. Constraints

- Solo builder, 10–15 h/week → each phase must end runnable and demoable on its own.
- Languages: Go for hot-path/infra-ish services, NestJS (TypeScript) for business-heavy services,
  Next.js for web.
- Contracts: protobuf, managed with Buf; generated code published as **versioned packages**
  (npm + Go module) and consumed by version, `buf breaking` enforced in CI.
- Runtime budget: single Kafka broker (KRaft), one PostgreSQL instance (one database per service),
  one Redis, observability stack — all on one VPS. Load generator runs elsewhere.

## 4. Approaches considered for the core (seat arbitration)

| # | Approach | Trade-off |
|---|----------|-----------|
| 1 | **PostgreSQL arbiter**: conditional `UPDATE … WHERE status='AVAILABLE'` per seat set, expiry sweeper | Strongly consistent, simple, testable; DB becomes the bottleneck at on-sale spikes |
| 2 | **Redis hot path + PostgreSQL source of truth**: atomic Lua multi-seat hold with TTL; SOLD written to PG via outbox | Much faster, industry-standard; two stores to reconcile |
| 3 | Single-writer per event (Kafka partition owns event, goroutine serializes) | Lock-free and elegant; hard rebalancing and request/reply, rare in practice |

**Chosen: 1, then evolve to 2** (owner's decision). Holding is behind an application port
(`SeatHoldStore`), so the Redis switch is an infrastructure change, not a domain change. The owner
explicitly wants to learn Redis. Approach 3 dropped: complexity without real-world payoff.

UI approach chosen from three mockups (zone+quantity / overview→zoom→exact seat / hybrid): **overview →
zoom → exact seat**, because per-seat contention is the most valuable problem to learn.

## 5. Architecture

### 5.1 Services

| Service | Lang | Owns | Exposes |
|---------|------|------|---------|
| web | Next.js | UI only | — |
| api-gateway (BFF) | NestJS | nothing persistent | REST to web; verifies JWT; rate limit; calls services via gRPC |
| identity | NestJS | users, credentials, refresh tokens | gRPC; issues JWT (asymmetric) + JWKS |
| catalog | NestJS | venues, sections, rows, seats (static layout), events, price tiers | gRPC; publishes `EventPublished` |
| seat-inventory ★ | Go | per-event seat state, holds | gRPC `GetAvailability`, `HoldSeats`, `ReleaseHold`, `ConfirmHold`; publishes seat events |
| order | NestJS | orders, saga state | gRPC; orchestrates checkout saga |
| payment | Go | payments, refunds, provider webhooks | gRPC + webhook HTTP; publishes payment events |
| ticket | NestJS | issued tickets, check-ins | gRPC; QR signing + validation |
| notification | NestJS | delivery log | consumes events, sends email (Mailpit locally) |
| realtime | Go | nothing durable | WebSocket; pushes seat deltas per event room |
| waiting-room | Go | queue state (Redis) | later phase; issues signed admission tokens checked by gateway |

Sync = gRPC inside the cluster, REST/WebSocket at the edge. Async = Kafka. No service reads another
service's database. Cross-service references are IDs only.

### 5.2 Seat map read path

Static vs dynamic split. That is the core performance idea:
- **Layout** (sections, SVG paths, seat coordinates, price tier per seat) comes from catalog. It is
  immutable once the event is published, so it is cacheable at Cloudflare CDN.
- **Availability snapshot** comes from seat-inventory: the set of non-available seat IDs plus a
  per-event `seq` number.
- **Deltas** come from realtime over WebSocket, each carrying `seq`. On a gap the client re-fetches the
  snapshot.

### 5.3 Checkout saga (orchestrated by order)

1. `HoldSeats(event_id, seat_ids, user_id, idempotency_key)` → `hold_id`, `expires_at` (10 min).
2. `CreateOrder(hold_id)`: order verifies the hold via `GetHold`, creates `PENDING_PAYMENT`, asks
   payment to create a payment session.
3. payment publishes `PaymentSucceeded | PaymentFailed` (outbox).
4. On success, order calls `ConfirmHold(hold_id)`:
   - OK → seats `SOLD`, order `CONFIRMED`, publish `OrderConfirmed`.
   - Hold lost → order `FAILED`, command `Refund`, publish `OrderFailed`.
5. ticket consumes `OrderConfirmed` → issues tickets → `TicketsIssued`. notification emails the buyer.
   realtime pushes `SeatsSold`.
6. No payment result by `expires_at + grace` → order `EXPIRED`. The hold is released by the sweeper.

Architect's calls on saga details:
- Inventory materializes seat rows when it consumes `EventPublished`, fetching the seat list from
  catalog over gRPC so the Kafka payload stays small.
- One live hold per user per event. Changing the selection = release + new hold.
- Hold is never extended. The payment session TTL = remaining hold time (capped by the provider). This
  makes "late payment" rare but still possible, so §6 still handles it.
- Grace before `EXPIRED` = 2 minutes. Order snapshots prices from catalog at `CreateOrder`.

### 5.4 Messaging conventions

- Topics per bounded context, versioned: `inventory.seat.v1`, `order.v1`, `payment.v1`, `ticket.v1`.
- Keys: `event_id` for seat events (per-event ordering), `order_id` for order/payment/ticket events.
- Payloads are protobuf messages from the contracts package, wrapped in an envelope (`message_id`,
  `occurred_at`, `type`, trace context in headers).
- **Transactional outbox** in every producer's DB. The relay is a polling publisher at first; Debezium
  CDC comes later as a CR.
- **Inbox** (`processed_messages(message_id)`) in every consumer, written in the same transaction as the
  effect.

### 5.5 Service internals (DDD + Clean)

Each service has these layers: `domain` (aggregates, value objects, domain events; no framework or DB
imports) → `application` (use cases, ports) → `infrastructure` (PG repositories, Kafka, gRPC clients,
Redis) → `interface` (gRPC handlers, HTTP controllers, consumers). Dependency direction is enforced by a
lint rule in CI (Go and TS each get an architecture-lint tool; the builder picks which).
Aggregates: `Venue/SeatMap`, `Event` (catalog), `EventInventory` with `Hold` (seat-inventory), `Order`,
`Payment`, `Ticket`.

## 6. Correctness: invariants and hard cases

Invariants are enforced **independently of the arbiter**, so they still hold after the Redis switch:

| ID | Invariant | Enforced by |
|----|-----------|-------------|
| I1 | A seat is sold at most once per event | unique `(event_id, seat_id)` on sold seats in inventory DB **and** on tickets in ticket DB |
| I2 | A seat has at most one live hold | PG: conditional update in one transaction. Redis phase: Lua script |
| I3 | Only the hold's owner can confirm or release it | fencing: every mutation is conditioned on `hold_id` (and the seat row's `hold_id` match) |
| I4 | Money captured ⇒ order confirmed **or** refund issued | saga compensation + periodic reconciliation job that flags violations |
| I5 | Each message changes state at most once | inbox table, idempotent handlers |
| I6 | Per-account seat cap per event (default 6) | checked inside the hold transaction |

Hard cases the tests must cover by name:
- **Same-seat race**: N concurrent `HoldSeats` on overlapping seats → exactly one wins, all-or-nothing
  per request.
- **Late payment**: payment succeeds after the hold expired and the seat was re-held by someone else →
  `ConfirmHold` fails → refund. Sweeper and confirm race on the same rows: whichever updates first wins.
  The sweeper only releases `WHERE hold_id=$1 AND status='HELD' AND expires_at < now()`, and
  `ConfirmHold` only succeeds if every seat still carries this `hold_id`.
- **Duplicate webhook / duplicate Kafka delivery** → no double confirm, no double ticket.
- **Crash between DB write and publish** → outbox guarantees the event is eventually published.
- **Client retry of HoldSeats** with the same idempotency key → same `hold_id` returned.

## 7. Payment

payment owns a `PaymentGateway` port with two adapters, both built in Phase 3 (owner's decision):
- **Simulator** with fault injection (delay, decline, duplicate webhook, success-after-hold-expiry).
  The §6 hard cases must be reproducible in tests, and only the simulator can force them.
- **VNPay sandbox**: redirect flow, HMAC-SHA512 signed request, Return URL (display only, never
  trusted) and IPN (the only source of truth), checksum verification, idempotent IPN handling, refund.
  Chosen for relevance to the Vietnamese market. *Unverified (from memory): the HMAC-SHA512
  algorithm, Return URL/IPN semantics, sandbox signup and refund API. Confirm all of these against the
  official VNPay sandbox docs before the Phase 3 plan.*

Cross-provider rules: the provider reference is stored per payment. Webhook/IPN handlers are idempotent
on that reference. A reconciliation job queries provider status for payments stuck in `PENDING`.
A Stripe test-mode adapter is a later CR, to demonstrate swapping providers without touching the domain
(verify account availability from Vietnam first).

## 8. Cross-cutting

- **Auth**: identity issues short-lived JWT access + rotating refresh tokens. The gateway verifies via
  JWKS and passes `user_id` in gRPC metadata. In-cluster trust for now; mTLS is a CR.
- **Observability** from phase 0: OpenTelemetry traces across HTTP, gRPC and Kafka headers; metrics; logs;
  Grafana stack. Each service gets a dashboard. The load-test dashboard shows hold latency, hold
  success/conflict rate, Kafka lag and invariant checks.
- **Testing**: domain unit tests; integration tests with Testcontainers (PG, Kafka, Redis); concurrency
  tests for §6; one Playwright e2e purchase flow; k6 load test whose pass criterion includes a
  **post-run SQL invariant check** (I1, I4), not just latency.
- **Repo**: monorepo. pnpm workspaces + Turborepo for TS, `go.work` for Go, `proto/` with Buf. Contracts
  are still published as versioned npm package + tagged Go module, and services pin a version, so
  breaking changes surface like they would across teams.
- **CI** (GitHub Actions): lint, architecture lint, unit + integration tests, `buf lint` +
  `buf breaking`, image build to GHCR.
- **Docs in repo**: README with architecture, ADRs for major decisions (arbiter choice, outbox relay,
  Redis switch), load-test report.
- **AI-driven development**: root agent instructions file plus one per service stating layer rules and
  commands. Spec-first: every phase starts with a short design note + plan, then TDD.

## 9. Phases

Each phase ends runnable, with an exit check. **Each phase gets its own implementation plan. The first
plan covers Phase 0 and 1 only.**

| # | Phase | Exit check |
|---|-------|-----------|
| 0 | Foundation: monorepo, Buf contracts v0.1.0 published, Go + NestJS service templates (layers, OTel, health, graceful shutdown), docker compose (PG, Kafka, Mailpit, Grafana stack), CI | `make up` starts everything. A sample gRPC call shows as one trace in Grafana |
| 1 | identity + catalog + seat-map read path + Next.js overview→zoom map (all seats shown available) | Seeded venue renders. Login works. Layout served cacheable |
| 2 | seat-inventory v1 (PG arbiter): snapshot, hold, release, sweeper, fencing, idempotency, per-account cap. UI hold + countdown | Same-seat race test passes with exactly one winner |
| 3 | order + payment saga, outbox/inbox, payment simulator with fault injection + VNPay sandbox adapter, refund compensation | All §6 hard-case tests pass. Reconciliation finds 0 violations |
| 4 | ticket + notification: signed QR, email, check-in scanner page | Purchase → email with QR → first scan valid, second rejected |
| 5 | realtime: WebSocket rooms, snapshot + delta with `seq` | Two browsers see each other's holds in < 1 s |
| 6 | Deploy (private): k3s on VPS, manifests (Helm or Kustomize), Cloudflare Tunnel, web on Cloudflare, secrets, PG backups | Full purchase works on the VPS through Cloudflare |
| 7 | Baseline load test on the VPS: k6 on-sale scenario (target: 5,000 VUs vs 500 seats), dashboards | Report p50/p95/p99, conflict rate, bottleneck identified, I1/I4 = 0 violations |
| 8 | **CR: Redis hot path**: Lua multi-seat hold with TTL, PG stays truth for SOLD, rebuild-from-PG, reconciliation. realtime fan-out via Redis pub/sub for multiple replicas | Same k6 run: numbers compared in an ADR. Invariants still 0 |
| 9 | Waiting room (Go + Redis sorted set, signed admission token enforced at gateway) | Under spike, admission rate is capped and queued users see their position |
| 10 | Polish + public demo: README, architecture diagram, load-test report, demo script | Public URL live |

## 10. Change-request backlog

Planned: GA standing zones (zone + quantity inventory in the same order), buyer cancellation/refund
policy, "best available" seat suggestion, orphan-single-seat rule, Debezium CDC outbox relay, schema
registry, mTLS between services, GitOps (Argo CD), Stripe test-mode payment adapter. Plus unannounced CRs from the architect at phase boundaries.

## 11. Left to the builder

Specific libraries and versions (ORM/query layer, migration tool, Go router/gRPC helpers, protobuf TS
generator, architecture-lint tools), exact Cloudflare product for hosting Next.js (verify current
support in phase 6), VPS size, Helm vs Kustomize, visual design of the web app.
