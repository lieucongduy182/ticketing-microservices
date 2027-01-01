# One image recipe for every Go service: docker build --build-arg SERVICE=<name> -f docker/go-service.Dockerfile .
# Sibling modules resolve through go.work, and go.work names every module, so all of them are copied.
FROM golang:1.27 AS build
ARG SERVICE
WORKDIR /src
COPY go.work go.work.sum ./
COPY packages ./packages
COPY services ./services
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -o /out/${SERVICE} ./services/${SERVICE}/cmd/${SERVICE} \
    && ln -s ${SERVICE} /out/entrypoint

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/ /app/
USER nonroot
EXPOSE 50053 4003
ENTRYPOINT ["/app/entrypoint"]
