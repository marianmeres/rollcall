# The rollcall image, assembled from a `dist/` that is built before: the tools that build the
# client never enter it. `sh scripts/build-image.sh` makes both.
#
# Nothing in it belongs to one deployment. The settings come from the environment, and from a
# config module when `ROLLCALL_CONFIG` names one. See `docker-compose.yaml`.

FROM node:26-slim AS dependencies
WORKDIR /app

# The client's manifest is here because the lockfile names it. It has development dependencies
# only, so nothing is installed for it.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY client/package.json client/

# the pnpm that `packageManager` names; Node 26 comes without corepack
RUN npm install --global --no-audit --no-fund \
	"$(node -p "require('./package.json').packageManager")"
RUN pnpm install --prod --frozen-lockfile

FROM node:26-slim
WORKDIR /app

ENV HOST=0.0.0.0 \
	PORT=21489 \
	ROLLCALL_DATA_DIR=/data

COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY dist/ ./dist/

# A new volume takes the owner from here. A mounted directory keeps its own, so on the host it
# has to be writable for uid 1000, which is `node`.
RUN mkdir /data && chown node:node /data
VOLUME /data

EXPOSE 21489
USER node

# The program gives up after 10 seconds and says why, so Docker waits a little longer.
HEALTHCHECK --interval=30s --timeout=15s --start-period=30s --start-interval=1s \
	CMD ["node", "dist/healthcheck.js"]

# not through a shell, so that the SIGTERM of `docker stop` reaches the program
CMD ["node", "dist/main.js"]
