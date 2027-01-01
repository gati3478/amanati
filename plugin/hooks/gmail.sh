#!/bin/sh
# After a call of one of the session's own Gmail tools: an answer that a script of the skill asked for
# is kept for it, and the session sees one line in its place (scripts/mail/keep-answer.ts). Nothing is
# asked most of the time, so this looks for a script's request first, where the scripts write one
# (scripts/core/dirs.ts): XDG_CACHE_HOME, a relative one ignored, else ~/.cache. Where bun is missing
# or fails, the answer passes as it came. From this folder, so bun reads no project's bunfig.toml or .env.

case "${XDG_CACHE_HOME:-}" in
  /*) cache="$XDG_CACHE_HOME" ;;
  *) cache="$HOME/.cache" ;;
esac
[ -d "$cache/amanati/gmail" ] || exit 0
cd "${0%/*}" || exit 0
bun --no-env-file --config=/dev/null ../skills/amanati/scripts/mail/keep-answer.ts 2> /dev/null || exit 0
