#!/bin/sh
# agy's session start: the lines session-start.sh says for Claude Code, as the one JSON object agy
# reads from a hook (antigravity.google/docs/hooks/, read 16-12-2026). The shell's own commands
# only, as there. agy runs it from the plugin's root.

said=$(. "${0%/*}/session-start.sh")

if [ -z "$said" ]; then
  echo '{}'
  exit 0
fi

# said as a JSON string's body: quotes and backslashes escaped, lines joined by \n, any other
# control character as \u00XX (sh's echo can turn a path's \f into one).
json=
rest=$said
while [ -n "$rest" ]; do
  c=${rest%"${rest#?}"}
  rest=${rest#?}
  case $c in
    \" | \\) json="$json\\$c" ;;
    "
") json="$json\\n" ;;
    [[:cntrl:]]) json="$json$(printf '\\u%04x' "'$c")" ;;
    *) json="$json$c" ;;
  esac
done

printf '{"injectSteps":[{"systemMessage":{"systemMessage":"%s"}}]}\n' "$json"
