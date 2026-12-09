# The household pantry as one container image. Two stages: the first builds the web app (it needs
# the dev tools), the second keeps only what runs the server.

FROM node:22-bookworm-slim AS build
WORKDIR /app

# Copied first so the install is cached until the dependencies change. npm runs the "prepare"
# script during `npm ci`, and that script lives in scripts/prepare.mjs.
COPY package.json package-lock.json ./
COPY scripts/prepare.mjs scripts/prepare.mjs
RUN npm ci

COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app

# The server settings that do not change between machines. The secrets and the public address
# are not here: they come from the environment (a .env.docker file, or Railway's variables).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PANTRY_DATA_FILE=/data/pantry.json \
    WEB_ROOT=dist/web

# Only the packages the server needs. The `prepare` script runs here too, so it needs its file.
COPY package.json package-lock.json ./
COPY scripts/prepare.mjs scripts/prepare.mjs
RUN npm ci --omit=dev

# The server runs from TypeScript through tsx, so the source ships rather than compiled files.
# package.json must sit next to src: main.ts reads the app version from it.
COPY --from=build /app/src ./src
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/dist/web ./dist/web
# RELEASE holds the commit hash; only the deploy job writes it, so a local build has none. The
# wildcard copies it when present, and package.json is listed so the line never matches nothing.
COPY --from=build /app/package.json /app/RELEASE* ./

# The server listens on PORT, which Railway sets itself; 3000 is the default.
EXPOSE 3000

# No USER line on purpose: Railway mounts the volume at /data owned by root, and a non-root user
# could not write the pantry file there.
CMD ["node_modules/.bin/tsx", "src/server/main.ts"]
