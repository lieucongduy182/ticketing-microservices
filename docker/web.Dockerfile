# Next.js standalone image: docker build --build-arg NEXT_PUBLIC_API_URL=<browser-facing gateway URL> -f docker/web.Dockerfile .
FROM node:26-slim AS base
RUN npm install -g pnpm@12.31.0 turbo@2
WORKDIR /app

FROM base AS prune
COPY . .
RUN turbo prune web --docker

FROM base AS build
# NEXT_PUBLIC_* values are inlined into the client bundle at build time, so they must be build args.
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
COPY --from=prune /app/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=prune /app/out/full/ .
RUN turbo run build --filter=web

FROM node:26-slim AS runtime
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3001
CMD ["node", "apps/web/server.js"]
