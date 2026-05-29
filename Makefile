# Thin wrappers around the common docker-compose / npm loops.
# Run `make` (no args) for a list.

.DEFAULT_GOAL := help

.PHONY: help
help: ## Show this help.
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z_-]+:.*?## / {printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

.PHONY: dev
dev: ## Bring up the full stack (app + redis + postgres) and tail app logs.
	docker compose up -d --build
	docker compose logs -f app

.PHONY: up
up: ## Start the stack in the background.
	docker compose up -d --build

.PHONY: down
down: ## Stop the stack (preserves volumes).
	docker compose down

.PHONY: nuke
nuke: ## Stop the stack and delete all volumes (incl. postgres data).
	docker compose down -v

.PHONY: logs
logs: ## Tail logs from all services.
	docker compose logs -f

.PHONY: shell
shell: ## Open a shell inside the running app container.
	docker compose exec app sh

.PHONY: build
build: ## Build the Docker image without starting the stack.
	docker compose build

.PHONY: test
test: ## Run the test suite locally (host node, not in container).
	npm test

.PHONY: lint
lint: ## Run eslint locally.
	npm run lint

.PHONY: image-size
image-size: ## Print the size of the built runtime image.
	docker image inspect ai-code-review-bot:dev --format '{{.Size}}' | awk '{ printf "%.1f MB\n", $$1 / 1024 / 1024 }'
