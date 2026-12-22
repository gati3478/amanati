// agy runs this before each run_command (hooks.json, beside this folder). A command that writes on
// the user's yes is put to the user every time, whatever they allowed before: force_ask
// (antigravity.google/docs/hooks/, read 16-12-2026). Anything else, and input it cannot read, is
// left to agy. It runs on bun, as the scripts it gates do: where bun is missing, so are they.

import { REASON, writesOnYes } from "./yes-gate.ts";

function decide(input: string): { decision: string; reason: string } | Record<string, never> {
  try {
    const call = JSON.parse(input)?.toolCall;
    const command = call?.args?.CommandLine;
    if (call?.name === "run_command" && typeof command === "string" && writesOnYes(command)) {
      return { decision: "force_ask", reason: REASON };
    }
  } catch {
    // Not JSON: agy's own approval stands.
  }

  return {};
}

console.log(JSON.stringify(decide(await Bun.stdin.text())));
