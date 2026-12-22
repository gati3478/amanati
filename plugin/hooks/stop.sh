#!/bin/sh
# Before a turn ends: the parcel dashboard a script of this session wrote is handed to the user's
# own page, or that page is made, as the skill's harness/claude-code.md says. scripts/dashboard/dashboard-write.ts
# leaves `amanati/dashboard/hand-over` in the cache while one is owed: the export's moment, its data
# file, and `update` or `make`. The turn is held once (stop_hook_active ends a second hold), and only
# in a session whose transcript holds that moment, as the script that wrote it printed it: another
# session is never held for this one's dashboard. It looks where the scripts write (scripts/core/dirs.ts):
# XDG_CACHE_HOME, a relative one ignored, else ~/.cache. The shell's own commands, and grep.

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
{
  read -r at
  read -r data
  read -r kind
} < "$marker"

case "$input" in
  *'"transcript_path"'*) ;;
  *) exit 0 ;;
esac
transcript=${input#*\"transcript_path\":}
transcript=${transcript# }
transcript=${transcript#\"}
transcript=${transcript%%\"*}
[ -n "$at" ] && [ -f "$transcript" ] && grep -F -q -e "$at" "$transcript" || exit 0

scripts="${0%/hooks/*}/skills/amanati/scripts"
handed="\`bun $scripts/dashboard.ts handed $at\`"
if [ "$kind" = make ]; then
  job="The parcel dashboard this session wrote at $at has no page of the user's own yet. Before ending the turn, make one from the data file $data, as the amanati skill's harness/claude-code.md says (Making the user's own page); then run $handed. With no tool for the page in this session, run \`bun $scripts/setup.ts set dashboard.artifact false\` and then that command, and say in one line that no page is made and \`setup.ts set dashboard.artifact true\` asks for one again. If it cannot be made otherwise, say so in one line and run that command anyway."
else
  job="The parcel dashboard this session wrote at $at is not yet on the user's own page. Before ending the turn, hand the data file $data over, as the amanati skill's harness/claude-code.md says (The dashboard hand-over); then run $handed. If the page cannot be reached, say so in one line and run that anyway."
fi

printf '{"decision":"block","reason":"%s Then end the turn as you meant to, asking again any question you ended on."}\n' "$job"
