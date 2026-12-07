#!/bin/sh
# The terminal interview against the user's real password manager and a scratch profile: the
# user's to run, in a terminal of their own, never a session's. Not a test the check runs.
# It writes nothing to the real profile, ledger or cache: the three XDG folders are a new
# scratch folder, printed first. The token it makes is for the rehearsal vault alone.
set -eu
scratch="$(mktemp -d)"
echo "rehearsal folder: $scratch"
export XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data" XDG_CACHE_HOME="$scratch/cache"
unset AMANATI_PROFILE
exec bun "$(dirname "$0")/../../scripts/setup.ts" --vault "Amanati Rehearsal"
