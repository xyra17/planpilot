# Local MinIO images

The local Compose stack builds MinIO and its client from the upstream release
sources instead of pulling unavailable `minio/minio` and `minio/mc` images.
The source archives are pinned by commit and SHA-256 in `Dockerfile`:

| Component | Upstream release | Commit |
| --- | --- | --- |
| [MinIO](https://github.com/minio/minio) | RELEASE.2025-09-07T16-13-09Z | `07c3a429bfed433e49018cb0f78a52145d4bedeb` |
| [mc](https://github.com/minio/mc) | RELEASE.2025-08-13T08-35-41Z | `7394ce0dd2a80935aded936b09fa12cbb3cb8096` |

Both AGPL licenses are included under `/licenses` in the built images.
The first build needs network access to GitHub and Go's module proxy; subsequent
starts reuse the local images. Go dependencies use the upstream `go.sum` files.

```sh
docker compose build minio minio-init
docker compose up -d
```

The service names, S3 endpoint, credentials, bucket name and `minio_data` volume
are unchanged. Existing data is retained. The server readiness check uses
`/minio/health/ready` before the client creates the bucket idempotently.

This recipe currently applies to `docker-compose.yml` for the local workstation.
The separate production Compose file retains its existing deployment settings.
