# syntax=docker/dockerfile:1
# The API server only: the web app is built and hosted separately (see
# wrangler.jsonc), so this image never serves the code that handles your keys.
# The server uses only Node built-ins (Node runs its TypeScript directly), so
# the image is just Node and the server's files.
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
# Run unprivileged as the image's `node` user (uid 1000, the usual first host
# user), so files in the bind-mounted ./data land owned by you, not root.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8740
CMD ["node", "server/index.ts"]
