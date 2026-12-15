# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim

# 1) 依存（devDependencies を含む。ビルドに typescript / tailwindcss が要る）
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 2) ビルド（環境変数なしで通る。CI の build と同じ条件）
FROM ${NODE_IMAGE} AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# 3) 実行（standalone の成果物だけ。非 root）
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
# HOSTNAME は Docker がコンテナ ID を入れるので 0.0.0.0 で上書きする。PORT は Cloud Run が実行時に上書きする
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=8080
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
# public/ は無いのでコピーしない（作ったらここに COPY を足す）
USER node
EXPOSE 8080
CMD ["node", "server.js"]
