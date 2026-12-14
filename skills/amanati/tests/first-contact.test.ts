// What a first Boxette dry run costs the user, counted on the stand-ins by a harness that knows only
// setup's protocol (SKILL.md § Setting up): run a command; a stop names each answer it lacks under
// its flag; put those to the user; run again with every flag. Runs are counted as the v5 plan's 3a
// counted them: `show`, each `add forwarder`, the dry run. § The journey's budget: no question on
// the happy path.

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runScript, SKILL_ROOT } from "./harness.ts";
import { named, registry, type Stored, stopWorlds, stored, type World, world } from "./setup-world.ts";
import { listedParcel } from "./specs.ts";

afterEach(stopWorlds);

// A count runs setup and a dry run, each its own process, several times over.
const COUNTED_MS = 60_000;

// What the user answers to each question put to them; nothing is passed unasked.
const USER: Record<string, string> = { login: "1", earlier: "y" };
const FLAG = /^--([a-z-]+)$/gm;

type Cost = { answers: string[]; rounds: number; runs: number; stop: string | null; dry: string | null };

async function firstDryRun(w: World): Promise<Cost> {
  const cost: Cost = { answers: [], rounds: 0, runs: 1, stop: null, dry: null };
  await named(w, ["show"]);

  const given: string[] = [];
  for (;;) {
    cost.runs++;
    const r = await named(w, ["add", "forwarder", "boxette", ...given], registry(w, "none"));
    if (r.code === 0) {
      break;
    }

    // A stop with no question, or one asking again what was answered (the answer refused), ends the count.
    const lacking = [...r.err.matchAll(FLAG)].map((m) => m[1]);
    if (!lacking.length || lacking.some((f) => given.includes(`--${f}`))) {
      return { ...cost, stop: r.err.trim() };
    }

    cost.rounds++;
    for (const flag of lacking) {
      cost.answers.push(flag);
      given.push(`--${flag}`, USER[flag]);
    }
  }

  const spec = join(w.dir, "spec.json");
  writeFileSync(spec, readFileSync(join(SKILL_ROOT, "docs", "sample-spec.json"), "utf8"));
  writeFileSync(join(w.dir, "invoice.pdf"), "%PDF-1.4 stand-in");
  cost.runs++;
  const dry = await runScript("boxette.ts", ["create", spec], w.env);
  expect([
    dry.err
      .split("\n")
      .filter((l) => !l.includes("warning"))
      .join("\n")
      .trim(),
    dry.code,
  ]).toEqual(["", 0]);
  return { ...cost, dry: dry.out };
}

const BOXETTE: Stored = { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] };

describe("a first Boxette dry run, by the protocol alone", () => {
  test(
    "with its login stored: no answer, one setup run",
    async () => {
      const w = world();
      stored(w, BOXETTE, { vault: "Personal", title: "Bank", urls: ["https://bank.example"] });
      const cost = await firstDryRun(w);
      expect(cost).toMatchObject({ answers: [], rounds: 0, runs: 3, stop: null });
      expect(cost.dry).toContain("Set for you, until you rule otherwise:");
    },
    COUNTED_MS,
  );

  test(
    "with two logins at the site: one answer, the pick",
    async () => {
      const w = world();
      stored(w, BOXETTE, { vault: "Shared", title: "Boxette (old)", urls: ["https://www.boxette.ge/login"] });
      const cost = await firstDryRun(w);
      expect(cost).toMatchObject({ answers: ["login"], rounds: 1, runs: 4, stop: null });
    },
    COUNTED_MS,
  );

  test(
    "with none at the site: a stop that names the manager and the address to store it under",
    async () => {
      const w = world();
      stored(w, { vault: "Personal", title: "Not Boxette", urls: ["https://notboxette.ge"] });
      const cost = await firstDryRun(w);
      expect(cost).toMatchObject({ answers: [], rounds: 0, runs: 2 });
      expect(cost.stop).toBe(
        "setup: Proton Pass holds no login at boxette.ge: store yours there with the address https://boxette.ge, then run this again",
      );
    },
    COUNTED_MS,
  );

  test(
    "with parcels already at Boxette: one answer, to leave them out",
    async () => {
      const w = world();
      stored(w, BOXETTE);
      w.parcels.push(listedParcel({ shipmentId: 9001, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE" }));
      const cost = await firstDryRun(w);
      expect(cost).toMatchObject({ answers: ["earlier"], rounds: 1, runs: 4, stop: null });
    },
    COUNTED_MS,
  );
});
