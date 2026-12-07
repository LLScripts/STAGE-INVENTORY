FROM node:24.22.3-bookworm-slim AS node
FROM postgres:18.7-bookworm

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core fontconfig libpango-1.0-0 libpangocairo-1.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@10.34.9 \
    && groupadd --system --gid 10001 stage \
    && useradd --system --uid 10001 --gid stage --home /srv/stage stage

WORKDIR /srv/stage
COPY . .
RUN pnpm --filter @stage/server... --filter @stage/web... install --frozen-lockfile \
    && pnpm --filter @stage/server... --filter @stage/web... build \
    && mkdir -p /var/local/stage/data /var/local/stage/backups \
    && chown -R stage:stage /var/local/stage

USER stage
ENV NODE_ENV=production LISTEN_HOST=0.0.0.0 DATA_DIR=/var/local/stage/data BACKUP_DIR=/var/local/stage/backups
ENTRYPOINT ["/bin/sh", "/srv/stage/deploy/compose-entrypoint.sh"]
CMD ["node", "apps/server/dist/main.js"]
