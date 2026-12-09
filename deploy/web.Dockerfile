# SPDX-License-Identifier: AGPL-3.0-only
# Production image for the web tier: Caddy serving the admin SPA and proxying /api and the
# widget to the api service (single origin). Build from the repo root:
#   docker build -f deploy/web.Dockerfile .

# --- build: compile the admin SPA ------------------------------------------------------------
FROM node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4 AS build
ENV PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN corepack enable && corepack install
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter '@app/admin...'
RUN pnpm --filter '@app/admin...' run build

# --- runtime: Caddy ----------------------------------------------------------------------------
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS runtime
# Refresh Alpine's security-patched runtime packages without changing the pinned Caddy binary.
RUN apk upgrade --no-cache
COPY --from=build /repo/apps/admin/dist /srv/admin
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY LICENSE /usr/share/licenses/ailoom/LICENSE
# Build-time syntax check; the real site address comes from PUBLIC_URL at run time.
RUN PUBLIC_URL=http://localhost caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
