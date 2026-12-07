#!/bin/sh
# Builds the machine of tests/live/Dockerfile and opens a shell in it, the repository read-only at
# /repo: the user's to run, with a 1Password trial account that holds nothing real. Inside, the
# command is the one in the header of tests/live/onepassword.ts.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
docker build -t parcel-op-check "$here"
exec docker run --rm -it -v "$here/../../../..":/repo:ro parcel-op-check bash
