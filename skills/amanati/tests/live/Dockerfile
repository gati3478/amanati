# Where tests/live/onepassword.ts is run: bun and 1Password's own `op`, on a machine that has
# neither the 1Password app nor an account of the user's.
#   docker build -t parcel-op-check skills/amanati/tests/live
#   docker run --rm -it -v "$PWD":/repo:ro parcel-op-check bash
FROM oven/bun:1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=1password/op:2 /usr/local/bin/op /usr/local/bin/op
WORKDIR /repo/skills/amanati
