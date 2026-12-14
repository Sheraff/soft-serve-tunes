# The image the app runs from: the built Next.js app, the packages it loads
# when it runs, and the fpcalc binary. No setting that is secret is in it:
# those arrive in /app/.env when the container starts.
#
# Debian, not Alpine: Prisma's engine and sharp's binaries are the glibc ones.
# Node 26 is what the app runs on today; package.json still says 20.

FROM docker.io/library/node:26.14.0-trixie-slim AS base
# Prisma's engine loads the system's OpenSSL 3 (libssl.so.3), and Prisma asks
# `openssl version` to choose that engine. The slim image has neither.
RUN apt-get update \
	&& apt-get install -y --no-install-recommends openssl \
	&& rm -rf /var/lib/apt/lists/*
# The same folder in the build and in the final image: the build writes this
# folder's path into the server code (where fpcalc is looked for).
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
COPY package.json package-lock.json ./
# `npm ci` ends with `prisma generate`, which reads the schema.
COPY prisma/schema.prisma prisma/schema.prisma
RUN npm ci
COPY . .

# Public values. The build writes them into the code that browsers download,
# and into the server code too: /app/.env cannot change them afterwards.
# The folder of the music library, inside the container.
ARG NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER=/music
ARG NEXT_PUBLIC_INTERNET_HOST=https://rpi.florianpellet.com
ARG NEXT_PUBLIC_WEBSOCKET_URL=wss://rpi.florianpellet.com
# Megabytes per upload request.
ARG NEXT_PUBLIC_UPLOAD_CHUNK_SIZE=30

# `next build` loads every route once, and the app refuses to load without
# its server settings (src/env/server.mjs). These placeholders exist for this
# one command only: they are not written into the build's output, and the
# running app reads the real values from /app/.env.
# .next/cache is only of use to a next build.
RUN DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder \
	NEXTAUTH_SECRET=build-placeholder \
	NEXTAUTH_URL=http://localhost:3000 \
	LAST_FM_API_KEY=build-placeholder \
	SPOTIFY_CLIENT_ID=build-placeholder \
	SPOTIFY_CLIENT_SECRET=build-placeholder \
	TWITCH_CLIENT_ID=build-placeholder \
	TWITCH_CLIENT_SECRET=build-placeholder \
	GITHUB_CLIENT_ID=build-placeholder \
	GITHUB_CLIENT_SECRET=build-placeholder \
	ACOUST_ID_API_KEY=build-placeholder \
	MUSIC_BRAINZ_USER_AGENT=build-placeholder \
	WEBSOCKET_SERVER_PORT=3001 \
	DAYS_BETWEEN_REFETCH=7 \
	ALLOWED_USERS=build:placeholder \
	npx next build \
	&& rm -rf .next/cache

# Leave only the packages the running app loads. The generated Prisma client
# (node_modules/.prisma) stays, and so does the prisma command: the client
# names it as a companion package. Next's compiler (two builds of it, 250 MB)
# is only used by `next build` and `next dev`.
RUN npm prune --omit=dev \
	&& rm -rf node_modules/@next/swc-*

FROM base
ENV NODE_ENV=production
# As in the `start` script of package.json.
ENV UV_THREADPOOL_SIZE=2
ENV NODE_OPTIONS="--max_old_space_size=4096 --dns-result-order=ipv4first"

# The music library is mounted here. The app reads it and writes into it:
# uploads, and covers under .meta. A new, empty volume takes over this
# folder's owner.
RUN mkdir /music && chown node:node /music

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY package.json next.config.mjs ./
COPY public ./public
# Not read by the running app. It is here so that the database's tables can
# be created or updated from this image, with `prisma db push`.
COPY prisma/schema.prisma ./prisma/schema.prisma
# fpcalc, which the app starts to fingerprint a track. Looked for at this
# exact path.
COPY src/server/persistent/bin ./src/server/persistent/bin

USER node
# Web. The WebSocket server listens on the port that WEBSOCKET_SERVER_PORT in
# /app/.env names (3001 here by convention). These are the ports inside the
# container; which ports of the machine lead to them is decided where the
# container is started.
EXPOSE 3000 3001
# Where Hive scrapes the Prometheus text of src/app/internal/metrics/route.ts:
# the web port above, then the route's path.
LABEL dev.sheraff.hive.prometheus=":3000/internal/metrics"
# Next reads /app/.env by itself. Not `npm start`: npm would sit between the
# stop signal and Node, and it writes into the home folder.
CMD ["node", "node_modules/next/dist/bin/next", "start", "--port", "3000"]
