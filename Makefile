# Convenience targets. Run `make help` for the list.
FLUTTER ?= flutter

.PHONY: help db-up db-down server-install server-dev server-worker server-test server-check app-get app-run app-test app-check check

help:
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-16s %s\n", $$1, $$2}'

db-up: ## Start PostgreSQL/TimescaleDB for local development
	docker compose up -d db

db-down: ## Stop the local database
	docker compose down

server-install: ## Install server dependencies
	cd server && npm ci

server-dev: ## Run the API with auto-reload (migrates on start)
	cd server && npm run dev

server-worker: ## Run the background worker with auto-reload
	cd server && npm run dev:worker

server-test: ## Run server tests (needs a Postgres; see docs/LOCAL_DEVELOPMENT.md)
	cd server && npm test

server-check: ## Typecheck, lint, format check and test the server
	cd server && npm run typecheck && npm run lint && npx prettier --check . && npm test

app-get: ## Fetch Flutter dependencies
	cd app && $(FLUTTER) pub get

app-run: ## Run the app with config/dev.json
	cd app && $(FLUTTER) run --dart-define-from-file=config/dev.json

app-test: ## Run Flutter tests
	cd app && $(FLUTTER) test

app-check: ## Analyze and test the Flutter app
	cd app && $(FLUTTER) analyze && $(FLUTTER) test

check: server-check app-check ## Run every check
