// install-step.ts — the programs the profile's parts run: which are missing, and one command on one
// yes that installs them.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { headlessBrowser, installed, outdated, render, type Verdict } from "./checks.ts";
import { ParcelError } from "../core/errors.ts";
import { run } from "../core/proc.ts";
import { HOMEBREW_BINS, HOMEBREW_INSTALLER, installPlan, printBrowser } from "./machine.ts";
import type { Io } from "./setup-io.ts";
import { type Draft, HOMEBREW_ENV, INSTALL, yn, yes } from "./draft.ts";

// Where a maker's installer, and himalaya's release binary, put a program on Linux. Unseen:
// whether a fresh Linux session has it on PATH; assumed it may not.
const LOCAL_BIN = join(".local", "bin");
// What follows a step that changes PATH: a session keeps the PATH it started with (Claude Code's
// shell, seen 22-12-2026).
const NEW_SESSION = "then start a new session and run this again";

// Stops on the first of `programs` that sits in ~/.local/bin while PATH lacks that folder.
export function stopOffPath(d: Draft, programs: readonly string[]): void {
  const offPath = programs.find((p) => existsSync(join(d.env.HOME ?? homedir(), LOCAL_BIN, p)));
  if (offPath) {
    throw new ParcelError(`${offPath} is installed in ~/.local/bin, which is not on PATH: add that folder to PATH, ${NEW_SESSION}`);
  }
}

// The folder of Homebrew's where brew is, where PATH lacks it.
const brewFolder = (d: Draft): string | undefined =>
  (d.env[HOMEBREW_ENV] ? [d.env[HOMEBREW_ENV]] : HOMEBREW_BINS).find((folder) => existsSync(join(folder, "brew")));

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

  // Homebrew's installer is pasted once: brew already in its folder lacks only PATH.
  const homebrew = plan.paste === HOMEBREW_INSTALLER;
  const brewAt = homebrew ? brewFolder(d) : undefined;
  if (brewAt) {
    throw new ParcelError(`Homebrew is installed in ${brewAt}, which is not on PATH: add that folder to PATH, ${NEW_SESSION}`);
  }

  const rest = [
    ...(plan.paste
      ? [`${homebrew ? "Homebrew is not installed: " : ""}in a terminal run \`${plan.paste}\`, which asks for your password`]
      : []),
    ...(plan.byHand.length ? [`by hand, ${plan.byHand.join("; ")}`] : []),
  ];
  if (rest.length) {
    throw new ParcelError(`${rest.join("; ")}, ${homebrew ? NEW_SESSION : "then run this again"}`);
  }

  return true;
}

// `programs`, and where no browser is found to print a mailbox's mail with, the one setup installs,
// on the same yes. Any of the four found will do, not that one alone. One that is there and too old
// (Arch's himalaya was 2.2.1) stops as a missing one does: its upgrade is the user's.
export async function installWithBrowser(io: Io, d: Draft, programs: readonly string[]): Promise<boolean> {
  const browser = printBrowser(process.platform);
  const found = (): boolean => headlessBrowser(d.profile!, d.env) !== null;
  const ran = await installStep(io, d, found() ? programs : [...programs, browser], (p) => (p === browser ? found() : installed(p)));
  const old = await outdated(programs);
  if (old) {
    throw new ParcelError(`${old.name} is ${old.fact}: in a terminal run \`${old.fix}\`, then run this again`);
  }

  return ran;
}
