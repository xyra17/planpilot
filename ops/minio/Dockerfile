# Build the archived upstream releases directly: their published container
# repositories and binary download endpoints are no longer publicly available.
# Both source archives are fixed to release commits and verified by SHA-256.
FROM golang:1.24-alpine AS source
ENV CGO_ENABLED=0 GOMAXPROCS=2
WORKDIR /src

FROM source AS client-build
ADD --checksum=sha256:95cd293c7119f16921a6dc515a1fb74a2227f19fd994b9c8b770a154e802ac44 https://codeload.github.com/minio/mc/tar.gz/7394ce0dd2a80935aded936b09fa12cbb3cb8096 /tmp/mc.tar.gz
RUN tar -xzf /tmp/mc.tar.gz --strip-components=1 -C /src
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -p 2 -trimpath -ldflags="-s -w" -o /out/mc .

FROM source AS server-build
ADD --checksum=sha256:8819e3e7817e46b7b3798f8f200ead208562e571563c2e040352378031abe9f2 https://codeload.github.com/minio/minio/tar.gz/07c3a429bfed433e49018cb0f78a52145d4bedeb /tmp/minio.tar.gz
RUN tar -xzf /tmp/minio.tar.gz --strip-components=1 -C /src
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -p 2 -trimpath -ldflags="-s -w" -o /out/minio .

FROM alpine:3.22 AS client
RUN apk add --no-cache ca-certificates curl
COPY --from=client-build /out/mc /usr/bin/mc
COPY --from=client-build /src/LICENSE /licenses/mc-LICENSE
ENTRYPOINT ["mc"]

FROM client AS server
COPY --from=server-build /out/minio /usr/bin/minio
COPY --from=server-build /src/LICENSE /licenses/minio-LICENSE
EXPOSE 9000 9001
ENTRYPOINT ["minio"]
CMD ["server", "/data", "--console-address", ":9001"]
