#!/bin/sh
# Starts a harness's gate: `yes-gate.sh claude` in Claude Code's hooks/hooks.json, `yes-gate.sh agy`
# in agy's hooks.json. While bun runs, the answer is <harness>-yes-gate.ts's. Both harnesses let a
# call through when its hook fails (code.claude.com/docs/en/hooks and antigravity.google/docs/hooks/,
# read and seen 25-12-2026), and bun can crash before it reads a line. So where bun fails or is
# missing, this asks about any call whose text names a script of yes-gate.ts and a --yes: more than
# the rule there asks about, never less. A bun that hangs is not covered: the harness ends the hook
# and lets the call through.

# From this folder, so bun reads no project's bunfig.toml or .env.
cd "${0%/*}"

call=$(cat)
if answer=$(printf '%s' "$call" | bun "./$1-yes-gate.ts"); then
  printf '%s\n' "$answer"
  exit 0
fi

# The call is JSON: a backslash in the command reads \\ here, and a line's end \n. Each pair becomes a
# quote, which takes a line's end after it along and then goes with the other quotes. Byte by byte,
# since in some locales macOS's tr reads A-Z as both cases mixed.
export LC_ALL=C
text=$(printf '%s' "$call" | sed -E 's/\\\\/"/g; s/"(\\r)?\\n//g' | tr -d "\"'\\\\" | tr 'A-Z' 'a-z')
asks=
case $text in
  *--yes*)
    case $text in
      *boxette* | *camex* | *usa2georgia* | *ledger*) asks=yes ;;
    esac
    ;;
esac

reason="Amanati's gate asks before this runs. It could not read the command closely, since bun failed: --yes files, changes or deletes. Allow it only if you have seen its dry run and said yes to it."
case $asks:$1 in
  yes:claude) printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"%s"}}\n' "$reason" ;;
  yes:agy) printf '{"decision":"force_ask","reason":"%s"}\n' "$reason" ;;
  *) echo '{}' ;;
esac
