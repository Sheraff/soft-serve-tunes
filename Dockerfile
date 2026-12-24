# The image the app runs from: the built Next.js app, the packages it loads
# when it runs, and the fpcalc, ffmpeg and bloodtag binaries. No setting that is
# secret is in it: those arrive in /app/.env when the container starts.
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
# folder's path into the server code (where fpcalc and bloodtag are looked for).
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# A build of ffmpeg in a single file, which the app starts to read the sound of
# a track. Debian's package brings 220 others, 470 MB in total.
FROM docker.io/mwader/static-ffmpeg:9.1-1@sha256:52d9dd0ea1d6521e6205634f27bb187860b1c5a4bb8f7f1279aded27184ae138 AS ffmpeg

FROM base AS build
# onnxruntime-node would otherwise download its version for Nvidia cards.
ENV ONNXRUNTIME_NODE_INSTALL=skip
COPY package.json package-lock.json .npmrc ./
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
# is only used by `next build` and `next dev`. onnxruntime-node comes with its
# builds for all systems and processors.
RUN npm prune --omit=dev \
	&& rm -rf node_modules/@next/swc-* \
		node_modules/onnxruntime-node/bin/napi-v*/darwin \
		node_modules/onnxruntime-node/bin/napi-v*/win32 \
	&& find node_modules/onnxruntime-node/bin/napi-v*/linux -mindepth 1 -maxdepth 1 \
		! -name "$(node -p process.arch)" -exec rm -rf {} +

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
# fpcalc, which the app starts to fingerprint a track, and bloodtag, which it
# starts to read its tags. Looked for at this exact path.
COPY src/server/persistent/bin ./src/server/persistent/bin
# The process that measures audio features, which the app starts from its source
# files. The model that it needs is not in the image: mount its folder on
# /app/model/audio-features. Without it the app works, but doesn't measure
# tracks. See "Audio features" in the README.
COPY src/server/persistent/audioFeatures ./src/server/persistent/audioFeatures
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg

USER node
# Web. The WebSocket server listens on the port that WEBSOCKET_SERVER_PORT in
# /app/.env names (3001 here by convention). These are the ports inside the
# container; which ports of the machine lead to them is decided where the
# container is started.
EXPOSE 3000 3001
LABEL dev.sheraff.hive.prometheus=":3000/internal/metrics"
# Next reads /app/.env by itself. Not `npm start`: npm would sit between the
# stop signal and Node, and it writes into the home folder.
CMD ["node", "node_modules/next/dist/bin/next", "start", "--port", "3000"]
