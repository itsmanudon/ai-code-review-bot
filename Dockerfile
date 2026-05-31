# syntax=docker/dockerfile:1.7
# Multi-stage build keeps the runtime image small: only prod deps + compiled dist.

# ---- deps: install prod node_modules (cached as long as package*.json don't change) ----
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- build: install all deps, compile TypeScript ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ---- runtime: minimal image, non-root user, only what we need to run ----
FROM node:22-alpine AS runtime
RUN addgroup -S app && adduser -S app -G app -h /app
WORKDIR /app

# Copy production deps from the deps stage and the compiled output from build.
COPY --from=deps  --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist          ./dist
COPY --chown=app:app package.json ./

USER app
EXPOSE 3000
ENV NODE_ENV=production
# Use init-style PID 1 handling via node's signal forwarding (works without tini for our use).
CMD ["node", "dist/main.js"]
