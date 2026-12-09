#!/bin/sh
# A line for the model while the amanati skill cannot file yet: no profile, or one with no
# forwarder (setup stopped part way). Another when bun is missing, since no script runs without
# it. Silent otherwise. A shell script using only the shell's own commands, so a machine without
# bun, or with an empty PATH, still gets its lines. It looks where setup.ts writes
# (scripts/dirs.ts): AMANATI_PROFILE, else the XDG config folder, a relative one ignored.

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

command -v bun > /dev/null 2>&1 || echo "The amanati skill's scripts run on bun, which is not installed: install it before anything else (\`brew install bun\` on macOS; bun.sh has the installer for Linux)."

if [ ! -e "$profile" ]; then
  echo "The amanati skill is installed and not set up (no profile at $profile): when the user first brings it a parcel or an order, set it up with them before anything else (its SKILL.md, § Setting up)."
elif ! has_forwarder "$profile"; then
  echo "The amanati skill is set up only in part (no forwarder in $profile): when the user first brings it a parcel or an order, add one with them before anything else (\`setup.ts add forwarder\`, its SKILL.md, § Setting up)."
fi
