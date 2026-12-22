// What a first Boxette dry run and a first mailbox cost the user, counted on the stand-ins by a
// harness that knows only setup's protocol (SKILL.md § Setting up): run a command; a stop names each
// answer it lacks under its flag; put those to the user; run again with every flag. Runs are counted
// as the v5 plan's 3a counted them: `show`, each `add forwarder`, the dry run; a mailbox's, its own
// `add mailbox` runs. § The journey's budget: no question on the happy path.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { REPO_ROOT, runScript } from "./harness.ts";
import { ALL_MAIL, installable, named, put, registry, type Stored, stopWorlds, stored, type World, withApp, world } from "./setup-world.ts";
import { listedParcel } from "./specs.ts";

afterEach(stopWorlds);

// A count runs setup and a dry run, each its own process, several times over.
const COUNTED_MS = 60_000;

// What the user answers to each question put to them; nothing is passed unasked.
const USER: Record<string, string> = { login: "1", install: "y", forwarder: "1" };
const FLAG = /^--([a-z-]+)$/gm;

type Setup = { answers: string[]; rounds: number; runs: number; stop: string | null };
type Cost = Setup & { dry: string | null };

// One setup command, run until it goes through or stops with no question to put.
async function byProtocol(w: World, argv: string[], forwarders?: string): Promise<Setup> {
  const cost: Setup = { answers: [], rounds: 0, runs: 0, stop: null };
  const given: string[] = [];
  for (;;) {
    cost.runs++;
    const r = await named(w, [...argv, ...given], forwarders);
    if (r.code === 0) {
      return cost;
    }

    // A stop with no question, or one asking again what was answered (the answer refused), ends the count.
    const lacking = [...r.err.matchAll(FLAG)].map((m) => m[1]!);
    if (!lacking.length || lacking.some((f) => given.includes(`--${f}`))) {
      return { ...cost, stop: r.err.trim() };
    }

    cost.rounds++;
    for (const flag of lacking) {
      cost.answers.push(flag);
      expect(Object.keys(USER)).toContain(flag);
      given.push(`--${flag}`, USER[flag]!);
    }
  }
}

// Begun as SKILL.md begins it, naming no forwarder: setup finds it by the logins the manager holds.
async function firstDryRun(w: World, forwarders = registry(w, "none")): Promise<Cost> {
  await named(w, ["show"]);
  const setup = await byProtocol(w, ["add", "forwarder"], forwarders);
  const cost: Cost = { ...setup, runs: setup.runs + 1, dry: null };
  if (cost.stop !== null) {
    return cost;
  }

  const spec = join(w.dir, "spec.json");
  writeFileSync(spec, readFileSync(join(REPO_ROOT, "docs", "sample-spec.json"), "utf8"));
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
    "with its manager's app installed and not its CLI: one answer, the yes that installs the CLI, in the same run",
    async () => {
      const w = world({ "pass-cli": null });
      installable(w, ["pass-cli"]);
      withApp(w, "proton-pass");
      stored(w, BOXETTE);
      const cost = await firstDryRun(w);
      expect(cost).toMatchObject({ answers: ["install"], rounds: 1, runs: 4, stop: null });
    },
    COUNTED_MS,
  );

  test(
    "with parcels already at Boxette: no answer, and the dry run says they were left out",
    async () => {
      const w = world();
      stored(w, BOXETTE);
      w.parcels.push(listedParcel({ shipmentId: 9001, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE" }));
      const cost = await firstDryRun(w);
      expect(cost).toMatchObject({ answers: [], rounds: 0, runs: 3, stop: null });
      expect(cost.dry).toContain(
        "  a parcel at Boxette from before setup is left out of your to-dos — `boxette.ts ledger-add entry.json` records it\n",
      );
    },
    COUNTED_MS,
  );
});

// Ruled 22-12-2026: setup takes the forwarder whose site holds a login, and asks only of two or none.
describe("which forwarder, found by the logins the manager holds", () => {
  const OTHER: Stored = { vault: "Personal", title: "Other", urls: ["https://other.example"] };
  // A second forwarder at another site, its API a dead loopback, so a sign-in there stops and reaches nothing.
  const OTHER_TABLE = `other: { ...BOXETTE_TABLE, name: "Other", site: "other.example", roomCode: "none", defaults: { ...BOXETTE_TABLE.defaults, api: "http://127.0.0.1:9/" } }`;
  const two = (w: World): string => `{ ...${registry(w, "none")}, ${OTHER_TABLE} }`;

  test(
    "one forwarder's site holds a login: that forwarder, and no answer",
    async () => {
      const w = world();
      stored(w, BOXETTE);
      const cost = await firstDryRun(w, two(w));
      expect(cost).toMatchObject({ answers: [], rounds: 0, runs: 3, stop: null });
    },
    COUNTED_MS,
  );

  test(
    "the forwarder whose site holds the login is taken wherever it sits in the table",
    async () => {
      const w = world();
      stored(w, BOXETTE);
      const cost = await firstDryRun(w, `{ ${OTHER_TABLE}, ...${registry(w, "none")} }`);
      expect(cost).toMatchObject({ answers: [], rounds: 0, runs: 3, stop: null });
    },
    COUNTED_MS,
  );

  test(
    "two forwarders' sites hold one: one answer, which forwarder, each by its name",
    async () => {
      const w = world();
      stored(w, BOXETTE, OTHER);
      const asked = await named(w, ["add", "forwarder"], two(w));
      expect(asked.err).toContain(
        "--forwarder\n  Which forwarder do you ship through? Logins are stored at both sites.\n      1  Boxette (boxette.ge)\n      2  Other (other.example)\n    One number.",
      );

      const cost = await firstDryRun(w, two(w));
      expect(cost).toMatchObject({ answers: ["forwarder"], rounds: 1, runs: 4, stop: null });
    },
    COUNTED_MS,
  );

  test(
    "no forwarder's site holds one: a stop that names the manager, every site, and the address to store it under",
    async () => {
      const w = world();
      stored(w, { vault: "Personal", title: "Not Boxette", urls: ["https://notboxette.ge"] });
      const cost = await firstDryRun(w, two(w));
      expect(cost).toMatchObject({ answers: [], rounds: 0, runs: 2 });
      expect(cost.stop).toBe(
        "setup: Proton Pass holds no login at boxette.ge or other.example: store yours there with the address you sign in at (https://boxette.ge or https://other.example), then run this again",
      );
    },
    COUNTED_MS,
  );
});

// Phase 3e: a mailbox's app password is found as a forwarder's login is, so a stored one is no question.
describe("a first mailbox, by the protocol alone", () => {
  test(
    "a Gmail address on a profile, its app password stored: no answer, one run",
    async () => {
      const w = world();
      mkdirSync(dirname(w.profile), { recursive: true });
      writeFileSync(w.profile, '[secrets]\nmanager = "proton-pass"\n');
      put(w, "folders-gmail.json", ALL_MAIL);
      stored(w, { vault: "Personal", title: "Gmail", urls: ["https://myaccount.google.com"], email: "someone@gmail.com" });
      expect(await byProtocol(w, ["add", "mailbox", "someone@gmail.com"])).toEqual({ answers: [], rounds: 0, runs: 1, stop: null });
    },
    COUNTED_MS,
  );
});
