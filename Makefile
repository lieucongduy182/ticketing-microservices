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
	@echo "make gen: not implemented until Task 3" >&2; exit 1

test:
	pnpm test

lint:
	pnpm lint
