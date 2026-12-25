// Claude Code runs this before each Bash call (hooks/hooks.json), a Monitor command included: the
// matcher picks the calls, this reads their command. yes-gate.sh starts it, and answers in its place
// where bun fails. A command that writes on the user's yes is put to the user in Claude Code's own
// prompt, whatever an allow rule or auto mode would pass; where no one can answer (-p) Claude Code
// refuses it (code.claude.com/docs/en/hooks, read 22-12-2026; seen on 2.1.352 that day). Anything
// else, and input it cannot read, is left to Claude Code.

import { REASON, writesOnYes } from "./yes-gate.ts";

type Ask = { hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "ask"; permissionDecisionReason: string } };

function decide(input: string): Ask | Record<string, never> {
  try {
    const call = JSON.parse(input);
    const command = call?.tool_input?.command;
    if (typeof command === "string" && writesOnYes(command)) {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: REASON } };
    }
  } catch {
    // Not JSON: Claude Code's own approval stands.
  }

  return {};
}

console.log(JSON.stringify(decide(await Bun.stdin.text())));
