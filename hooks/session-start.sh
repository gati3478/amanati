#!/bin/sh
# One line for the model while the amanati skill has no profile; silent once it has one.
# A shell script, so a machine without bun still gets the line. It looks where setup.ts writes
# (scripts/dirs.ts): AMANATI_PROFILE, else the XDG config folder, a relative one ignored.

case "${XDG_CONFIG_HOME:-}" in
  /*) config="$XDG_CONFIG_HOME" ;;
  *) config="$HOME/.config" ;;
esac
profile="${AMANATI_PROFILE:-$config/amanati/profile.toml}"

[ -e "$profile" ] || echo "The amanati skill is installed and not set up (no profile at $profile): when the user first brings it a parcel or an order, set it up with them before anything else (its SKILL.md, § Setting up)."
