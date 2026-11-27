FROM node:24-bookworm-slim AS workspace

WORKDIR /app

COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json

FROM workspace AS build

RUN npm ci

COPY tsconfig.base.json ./
COPY shared/ shared/
COPY backend/ backend/
COPY frontend/ frontend/
RUN npm run build

FROM workspace AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

RUN npm ci --omit=dev --workspace=backend --workspace=shared \
    && npm cache clean --force

COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /app/frontend/dist frontend/dist

USER node

EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --start-interval=2s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then((res) => { if (!res.ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })"

CMD ["node", "backend/dist/index.js"]
