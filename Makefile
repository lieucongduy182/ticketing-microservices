.PHONY: envs up up-all down keys gen test lint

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
