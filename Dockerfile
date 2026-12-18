# syntax=docker/dockerfile:1
# ─── build the frontend ───────────────────────────────────────────────────────
FROM node:26-slim AS build
WORKDIR /app
# Dependencies first, so a code-only change doesn't reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
RUN npm run build

# ─── runtime ──────────────────────────────────────────────────────────────────
# The server uses only Node built-ins (Node runs its TypeScript directly), so
# the image is just Node, the server's files and the built frontend.
FROM node:26-slim
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8740 \
    # Inside a container, binding loopback would make the published port
    # unreachable. Exposure is controlled by compose's host-side port mapping.
    HOST=0.0.0.0
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY --from=build /app/dist ./dist
# Run unprivileged as the image's `node` user (uid 1000, the usual first host
# user), so files in the bind-mounted ./data land owned by you, not root.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8740
CMD ["node", "server/index.ts"]
