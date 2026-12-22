// Claude Code runs this before each Bash call (hooks/hooks.json), a Monitor command included: the
// matcher picks the calls, this reads their command. It starts in the plugin's root, so bun reads no
// project's bunfig.toml or .env. A command that writes on the user's yes is put to the user in
// Claude Code's own prompt, whatever an allow rule or auto mode would pass; where no one can answer
// (-p) Claude Code refuses it (code.claude.com/docs/en/hooks, read 22-12-2026; seen on 2.1.352 that
// day). A hook that fails lets the call through, so this one never fails: anything else, and input
// it cannot read, is left to Claude Code. It runs on bun, as the scripts it gates do: where bun is
// missing, so are they.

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
