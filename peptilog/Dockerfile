ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.20

# Stage 1: Build the static React/Vite application natively on the builder host
FROM --platform=$BUILDPLATFORM node:22-alpine AS builder
WORKDIR /build
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app/ ./
RUN npm run build

# Stage 2: Minimal Home Assistant add-on runtime
FROM ${BUILD_FROM}
RUN apk add --no-cache nodejs
WORKDIR /app

COPY --from=builder /build/dist ./dist
COPY server.mjs ./server.mjs
COPY run.sh /run.sh
RUN chmod a+x /run.sh

EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8099/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD [ "/run.sh" ]
