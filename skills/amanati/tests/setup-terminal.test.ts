// The interview as a person runs it: setup.ts itself on a terminal (a pseudo-terminal here), on
// the stand-ins of tests/setup-world.ts. Every other test hands the interview a scripted Io, so
// only this one sees the real terminal's wiring: that a question is printed and an answer read,
// and that the command ends when it is done (07-12-2026: it stayed alive after doctor's last
// line, holding the terminal, until Ctrl-C).

import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SCRIPTS } from "./harness.ts";
import { stopWorlds, world } from "./setup-world.ts";

afterEach(stopWorlds);

const ENDS_WITHIN_MS = 20_000;

test(
  "on a terminal the interview asks, reads each answer, runs doctor and ends",
  async () => {
    const w = world();
    let seen = "";
    let answered = 0;
    // An answer for each question as it appears: no token, then Enter to skip everything else.
    const answers: [RegExp, string][] = [
      [/Which password manager[\s\S]*> $/, ""],
      [/read-only token[\s\S]*> $/, "n"],
    ];
    const child = Bun.spawn([process.execPath, join(SCRIPTS, "setup.ts")], {
      env: w.env,
      terminal: {
        cols: 200,
        rows: 50,
        data(terminal: { write(text: string): void }, bytes: Uint8Array) {
          seen += new TextDecoder().decode(bytes);
          const rest = seen.slice(answered);
          const next = answers.find(([asks]) => asks.test(rest)) ?? (/> $/.test(rest) ? ([/> $/, ""] as [RegExp, string]) : null);
          if (next) {
            answered = seen.length;
            terminal.write(`${next[1]}\n`);
          }
        },
      },
    } as never);

    const ended = await Promise.race([child.exited.then(() => true), Bun.sleep(ENDS_WITHIN_MS).then(() => false)]);
    child.kill();
    expect(seen).toContain("\r\nWhich password manager holds your logins: proton-pass or 1password?\r\n[proton-pass] > ");
    expect(seen).toContain("── 1 of ");
    // Every question skipped leaves a profile with no forwarder: doctor says so, and the run does not call it set up.
    expect(seen).toContain("FIX  forwarders: the profile has none to file through");
    expect(seen).toContain("A line above says FIX: do what it says, then run doctor.ts again.");
    expect(seen).not.toContain("Set up. Next, say to your agent:");
    expect(seen).toContain("The profile is ");
    expect(seen).toContain("doctor — ");
    expect(existsSync(w.profile)).toBe(true);
    expect(ended, `still running ${ENDS_WITHIN_MS / 1000} s after its last line:\n${seen.slice(-400)}`).toBe(true);
  },
  ENDS_WITHIN_MS + 10_000,
);
