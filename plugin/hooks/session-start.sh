#!/bin/sh
# A line for the model while the amanati skill cannot file yet: no profile, or one with no
# forwarder (setup stopped part way). Another when bun is missing, since no script runs without
# it. Silent otherwise. A shell script using only the shell's own commands, so a machine without
# bun, or with an empty PATH, still gets its lines. It looks where setup.ts writes
# (scripts/core/dirs.ts): AMANATI_PROFILE, else the XDG config folder, a relative one ignored.

case "${XDG_CONFIG_HOME:-}" in
  /*) config="$XDG_CONFIG_HOME" ;;
  *) config="$HOME/.config" ;;
esac
profile="${AMANATI_PROFILE:-$config/amanati/profile.toml}"

# Whether the profile holds a [forwarders.<id>] table, as setup.ts writes one. doctor.ts is the
# real check; this only decides whether to speak.
has_forwarder() {
  while IFS= read -r line || [ -n "$line" ]; do
    case "${line#"${line%%[![:space:]]*}"}" in
      "[forwarders."*) return 0 ;;
    esac
  done < "$1"

  return 1
}

# A session keeps the PATH it started with (Claude Code's shell, seen 22-12-2026), and bun's
# installer puts bun in $BUN_INSTALL/bin, else ~/.bun/bin, adding that folder to a shell's startup
# file: bun installed now runs in the next session, and bun there now lacks that line.
bun_bin="${BUN_INSTALL:-$HOME/.bun}/bin"
if ! command -v bun > /dev/null 2>&1; then
  if [ -f "$bun_bin/bun" ] && [ -x "$bun_bin/bun" ]; then
    echo "The amanati skill's scripts run on bun, which is installed in $bun_bin but not on PATH: the user adds that folder to PATH and starts a new session before anything else."
  else
    echo "The amanati skill's scripts run on bun, which is not installed: install it before anything else (\`curl -fsSL https://bun.com/install | bash\`), then the user starts a new session, since a session keeps the PATH it started with."
  fi
fi

if [ ! -e "$profile" ]; then
  echo "The amanati skill is installed and not set up (no profile at $profile): when the user first brings it a parcel or an order, set it up with them before anything else (its SKILL.md, § Setting up)."
elif ! has_forwarder "$profile"; then
  echo "The amanati skill is set up only in part (no forwarder in $profile): when the user first brings it a parcel or an order, add one with them before anything else (\`setup.ts add forwarder\`, its SKILL.md, § Setting up)."
fi
