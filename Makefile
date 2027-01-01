.PHONY: envs up up-all down keys gen test test-scripts lint e2e go-test go-lint go-lint-fixture

SERVICE_ENVS := $(foreach s,identity catalog api-gateway seat-inventory,services/$(s)/.env)

.env:
	install -m 600 .env.example .env

$(SERVICE_ENVS): services/%/.env: | services/%/.env.example
	install -m 600 services/$*/.env.example $@

# Existing .env files keep their values but gain keys added to the examples later.
envs: .env $(SERVICE_ENVS)
	./scripts/merge-env.sh .env.example .env
	@for s in $(SERVICE_ENVS); do ./scripts/merge-env.sh $${s}.example $$s; done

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

test: test-scripts go-test
	pnpm test

test-scripts:
	./scripts/merge-env.test.sh

lint: go-lint
	pnpm lint

# Modules come from go.work, so a new service module is picked up without editing this file.
GO_MODULE_DIRS = $$(go list -m -f '{{.Dir}}')

go-test:
	go test -race $$(go list -m -f '{{.Path}}/...')

go-lint:
	@set -e; for d in $(GO_MODULE_DIRS); do \
	  echo "== $$d"; \
	  (cd $$d && go vet ./... && golangci-lint run --config $(CURDIR)/.golangci.yml ./...); \
	done

# The fixture must violate depguard; the target passes only when lint fails with a depguard finding.
go-lint-fixture:
	@out=$$(cd scripts/depguard-fixture && GOWORK=off golangci-lint run --config $(CURDIR)/.golangci.yml ./... 2>&1) && \
	  { echo "$$out"; echo "fixture unexpectedly passed"; exit 1; }; \
	echo "$$out"; \
	echo "$$out" | grep -q '(depguard)' || { echo "fixture failed without a depguard finding"; exit 1; }

# Phase 1 + 2 end-to-end (every spec in apps/web/e2e): full stack, both seeds (idempotent), then Playwright with the seeded admin's credentials.
e2e: up-all
	pnpm --filter identity seed
	pnpm --filter catalog seed
	@SEED_ADMIN_EMAIL="$$(sed -n 's/^SEED_ADMIN_EMAIL=//p' services/identity/.env)" \
	 SEED_ADMIN_PASSWORD="$$(sed -n 's/^SEED_ADMIN_PASSWORD=//p' services/identity/.env)" \
	 pnpm --filter web exec playwright test
