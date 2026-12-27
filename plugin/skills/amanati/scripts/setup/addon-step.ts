// addon-step.ts — an add-on's part of the profile: its answers, asked once and proved before they are written.

import type { Addon } from "../addon/addon.ts";
import { addToTable } from "../core/profile-text.ts";
import type { Io } from "./setup-io.ts";
import { type Draft, parse, said, save, tried } from "./draft.ts";

// An add-on's answers, asked once and proved before they are written. False: nothing was written,
// and the add-on is not set up.
export async function addonStep(io: Io, d: Draft, a: Addon): Promise<boolean> {
  const added = await a.setup.ask(io, d.profile!);
  if (!added) {
    return a.setup.done(d.profile!);
  }

  const edit = (text: string): string => addToTable(text, added.header, added.values);
  const proposed = edit(d.text);
  const checked = await tried(io, async () => ({ verdict: await a.setup.check(parse(d, proposed)) }));
  if (checked?.verdict) {
    said(io, checked.verdict);
  }

  if (!checked || checked.verdict?.state === "fix") {
    return false;
  }

  save(d, edit);
  return true;
}
