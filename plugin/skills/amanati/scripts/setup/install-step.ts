// install-step.ts — the programs the profile's parts run: which are missing, and one command on one
// yes that installs them.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { installed, render, type Verdict } from "./checks.ts";
import { ParcelError } from "../core/errors.ts";
import { run } from "../core/proc.ts";
import { installPlan } from "./machine.ts";
import type { Io } from "./setup-io.ts";
import { type Draft, INSTALL, yn, yes } from "./draft.ts";

// Where a maker's installer, and himalaya's release binary, put a program on Linux. Unseen:
// whether a fresh Linux session has it on PATH; assumed it may not.
const LOCAL_BIN = join(".local", "bin");

// Stops on the first of `programs` that sits in ~/.local/bin while PATH lacks that folder.
export function stopOffPath(d: Draft, programs: readonly string[]): void {
  const offPath = programs.find((p) => existsSync(join(d.env.HOME ?? homedir(), LOCAL_BIN, p)));
  if (offPath) {
    throw new ParcelError(`${offPath} is installed in ~/.local/bin, which is not on PATH: add that folder to PATH, then run this again`);
  }
}

export const andList = (names: readonly string[]): string => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");
// An installer's last line of error, its colours dropped: Proton's prints "[ERROR]" in red.
const lastLine = (text: string): string => Bun.stripANSI(text).trim().split("\n").at(-1) ?? "";

// The programs of `programs` that are missing, installed: what needs no sudo is one command, run
// on one yes keyed `install`; then what needs sudo is one line for the user to paste, and what
// neither can install is said with how to by hand, in one stop. False when none was missing.
// `present`: whether a program is there, where PATH cannot say (a browser's app).
export async function installStep(
  io: Io,
  d: Draft,
  programs: readonly string[],
  present: (program: string) => boolean = installed,
): Promise<boolean> {
  const missing = programs.filter((p) => !present(p));
  if (!missing.length) {
    return false;
  }

  const plan = installPlan(missing, process.platform, installed);
  if (plan.run) {
    const runs = missing.filter((p) => installPlan([p], process.platform, installed).run !== null);
    const one = runs.length === 1;
    const ask = yn(
      `The scripts need ${andList(runs)}: install ${one ? "it" : "them"} now?`,
      plan.run,
      `${one ? "it is" : "they are"} installed now, with no password asked`,
      "nothing is installed, and setup stops",
    );
    if (!(await yes(io, INSTALL, ask))) {
      throw new ParcelError(`nothing installed: in a terminal run \`${plan.run}\`, then run this again`);
    }

    const ran = await run(["/bin/sh", "-c", plan.run]);
    const still = runs.filter((p) => !present(p));
    stopOffPath(d, still);

    if (still.length) {
      throw new ParcelError(
        `${andList(still)} ${still.length === 1 ? "is" : "are"} still not installed: ${lastLine(ran.err) || `the install exited ${ran.code}`}`,
      );
    }

    render(runs.map((p): Verdict => ({ state: "ok", name: p, fact: "installed" }))).forEach(io.say);
  }

  const rest = [
    ...(plan.paste ? [`in a terminal run \`${plan.paste}\`, which asks for your password`] : []),
    ...(plan.byHand.length ? [`by hand, ${plan.byHand.join("; ")}`] : []),
  ];
  if (rest.length) {
    throw new ParcelError(`${rest.join("; ")}, then run this again`);
  }

  return true;
}
