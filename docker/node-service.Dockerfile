# One image recipe for every Node service: docker build --build-arg SERVICE=<name> -f docker/node-service.Dockerfile .
FROM node:26-slim AS base
RUN npm install -g pnpm@12.31.0 turbo@2
WORKDIR /app

FROM base AS prune
ARG SERVICE
COPY . .
RUN turbo prune "$SERVICE" --docker

FROM base AS build
ARG SERVICE
COPY --from=prune /app/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=prune /app/out/full/ .
COPY tsconfig.base.json ./
COPY proto ./proto
RUN turbo run build --filter="$SERVICE..."

FROM node:26-slim AS runtime
ARG SERVICE
ENV NODE_ENV=production
WORKDIR /app/services/${SERVICE}
COPY --from=build --chown=node:node /app /app
USER node
CMD ["node", "--import", "@ticketing/platform/instrument", "dist/main.js"]
