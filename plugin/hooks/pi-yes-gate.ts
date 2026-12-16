// pi runs a bash command unasked. This extension, which pi loads from the repository's
// package.json, asks the user in pi's own dialog before a command that writes on the user's yes,
// and blocks one where no one can be asked (print or JSON mode). The API is declared here, from pi's
// docs (earendil-works/pi, packages/coding-agent/docs/extensions.md, read 16-12-2026), not
// imported: the plugin installs nothing.

import { writesOnYes } from "./yes-gate.ts";

type ToolCall = { toolName: string; input: Record<string, unknown> };
type Context = { hasUI: boolean; ui: { confirm(title: string, message: string): Promise<boolean> } };
type Blocked = { block: true; reason: string };
type Pi = { on(event: "tool_call", handler: (event: ToolCall, ctx: Context) => Promise<Blocked | undefined>): void };

const TITLE = "Amanati: --yes files, changes or deletes. Allow it only if you have seen its dry run and said yes to it.";
const NO_ONE: Blocked = {
  block: true,
  reason: "Amanati: --yes waits for the user's yes to its dry run, and pi can ask no one here: run it in pi's interactive mode.",
};
const DECLINED: Blocked = { block: true, reason: "Amanati: the user did not allow this --yes. Ask them about its dry run again." };

export default function amanatiYesGate(pi: Pi): void {
  pi.on("tool_call", async (event, ctx) => {
    const command = event.input.command;
    if (event.toolName !== "bash" || typeof command !== "string" || !writesOnYes(command)) {
      return undefined;
    }

    if (!ctx.hasUI) {
      return NO_ONE;
    }

    return (await ctx.ui.confirm(TITLE, command)) ? undefined : DECLINED;
  });
}
