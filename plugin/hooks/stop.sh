#!/bin/sh
# Before a turn ends: the parcel dashboard a script wrote is handed to the user's own page, or that
# page is made, as the skill's harness/claude-code.md says. scripts/dashboard/hand-over.ts keeps
# `amanati/dashboard/hand-over` in the cache while one is owed: the export's moment, its data file,
# and `update` with the page's address, or `make`; then, a line each, every account (its config
# folder) and every session (its id) that could not bring it, and that is never held for it again.
# With nobody in that list, the session held is the one that wrote the data, known by the moment in
# its transcript, as the script printed it. With somebody, it is any other the user attends
# (`claude -p` says 0), though it never ran the skill: it is put in the list as it is asked, so once,
# and nobody is asked where that cannot be written. A turn is held once (stop_hook_active ends a
# second hold). It looks where the scripts write (scripts/core/dirs.ts): XDG_CACHE_HOME, a relative
# one ignored, else ~/.cache. The shell's own commands, and grep.

input=$(cat)
case "$input" in
  *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;;
esac

case "${XDG_CACHE_HOME:-}" in
  /*) cache="$XDG_CACHE_HOME" ;;
  *) cache="$HOME/.cache" ;;
esac
marker="$cache/amanati/dashboard/hand-over"
[ -f "$marker" ] || exit 0
account="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
session="${CLAUDE_CODE_SESSION_ID:-$account}"
tried=
{
  read -r at
  read -r data
  read -r kind page
  while IFS= read -r one; do
    case "$one" in
      "$account" | "$session") exit 0 ;;
    esac
    tried=yes
  done
} < "$marker"
[ -n "$at" ] || exit 0

wrote() {
  case "$input" in
    *'"transcript_path"'*) ;;
    *) return 1 ;;
  esac
  transcript=${input#*\"transcript_path\":}
  transcript=${transcript# }
  transcript=${transcript#\"}
  transcript=${transcript%%\"*}
  [ -f "$transcript" ] && grep -F -q -e "$at" "$transcript"
}

skill="${0%/hooks/*}/skills/amanati"
steps="$skill/harness/claude-code.md"
handed="\`$skill/scripts/dashboard.ts handed $at\`"
otherwise="If the page answers not found, run \`$skill/scripts/dashboard.ts unreached $at\` instead; if anything else stops you, such as no tool for the page or the user's no, run \`$skill/scripts/dashboard.ts later $at\` instead. Tell the user in one line which it was, as that part says."
if [ -n "$tried" ]; then
  [ "$kind" = update ] && [ "${CLAUDE_CODE_SESSION_ATTENDED:-}" = 1 ] || exit 0
  { printf '%s\n' "$session" >> "$marker"; } 2> /dev/null || exit 0
  job="The user's own parcel dashboard${page:+, $page,} is behind: an earlier session of theirs wrote its data at $at and could not bring it there. Before ending the turn, hand the data file $data over, as $steps says (The dashboard hand-over); then run $handed and say in one line that the parcel dashboard is up to date. $otherwise"
elif ! wrote; then
  exit 0
elif [ "$kind" = make ]; then
  job="The parcel dashboard this session wrote at $at has no page of the user's own yet. Before ending the turn, make one from the data file $data, as $steps says (Making the user's own page); then run $handed. With no tool for the page in this session, run \`$skill/scripts/setup.ts set dashboard.artifact false\` and then that command, and say in one line that no page is made and \`setup.ts set dashboard.artifact true\` asks for one again. If it cannot be made otherwise, say so in one line and run that command anyway."
else
  job="The parcel dashboard this session wrote at $at is not yet on the user's own page${page:+, $page}. Before ending the turn, hand the data file $data over, as $steps says (The dashboard hand-over); then run $handed. $otherwise"
fi

printf '{"decision":"block","reason":"%s Then end the turn as you meant to, asking again any question you ended on."}\n' "$job"
