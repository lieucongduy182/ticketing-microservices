.PHONY: up down keys gen test lint

.env:
	install -m 600 .env.example .env

up: .env
	docker compose up -d --wait

down:
	docker compose down

keys: .env
	./scripts/gen-dev-keys.sh .env

gen:
	pnpm --filter @ticketing/contracts gen

test:
	pnpm test

lint:
	pnpm lint
