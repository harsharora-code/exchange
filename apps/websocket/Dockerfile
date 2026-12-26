FROM oven/bun:1.3.14 AS bun

FROM node:24-bookworm-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json bun.lock turbo.json ./
COPY apps ./apps
COPY packages ./packages
RUN bun install --frozen-lockfile \
    && bun run db:generate

EXPOSE 8081
CMD ["node", "--import", "tsx", "apps/websocket/src/index.ts"]
