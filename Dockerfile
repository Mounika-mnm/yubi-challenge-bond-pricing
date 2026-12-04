# syntax=docker/dockerfile:1
FROM node:24-alpine

WORKDIR /app

# Copy pinned manifests first for deterministic layer caching
COPY package.json package-lock.json tsconfig.json ./
COPY src/ ./src/
COPY tests/ ./tests/

# Verify all unit, edge-case, and invariant tests pass inside the container image
RUN node --test tests/*.test.ts

ENV NODE_ENV=production
EXPOSE 3000

# One-command default execution: runs curve bootstrap, portfolio valuation,
# elasticity clearing, benchmarks, and inline invariant verification (< 5s).
CMD ["node", "src/cli.ts"]
