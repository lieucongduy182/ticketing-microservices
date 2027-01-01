.PHONY: envs up up-all down keys gen test lint e2e

SERVICE_ENVS := $(foreach s,identity catalog api-gateway,services/$(s)/.env)

.env:
	install -m 600 .env.example .env

$(SERVICE_ENVS): services/%/.env: | services/%/.env.example
	install -m 600 services/$*/.env.example $@

envs: .env $(SERVICE_ENVS)

up: envs
	docker compose up -d --wait

up-all: envs
	docker compose --profile apps up -d --build --wait

down:
	docker compose --profile apps down

keys: .env
	./scripts/gen-dev-keys.sh .env

gen:
	pnpm --filter @ticketing/contracts gen

test:
	pnpm test

lint:
	pnpm lint

# Phase 1 end-to-end: full stack, both seeds (idempotent), then Playwright with the seeded admin's credentials.
e2e: up-all
	pnpm --filter identity seed
	pnpm --filter catalog seed
	@SEED_ADMIN_EMAIL="$$(sed -n 's/^SEED_ADMIN_EMAIL=//p' services/identity/.env)" \
	 SEED_ADMIN_PASSWORD="$$(sed -n 's/^SEED_ADMIN_PASSWORD=//p' services/identity/.env)" \
	 pnpm --filter web exec playwright test
