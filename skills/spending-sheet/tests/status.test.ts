// status.ts end to end with a [sheet]: what `sheet.ts plan` stored is status's too.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, type FakeState } from "../../amanati/tests/fake-boxette.ts";
import { fakeBin, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";

const FIXTURE = join(import.meta.dir, "..", "..", "amanati", "tests", "fixtures", "profile-proton.toml");
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

async function setup(parcels: Record<string, unknown>[]) {
  const state: FakeState = { token: "t", roomCode: "BX5555", parcels };
  const fake = startFakeBoxette(state);
  stop = fake.stop;
  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  writeFileSync(join(dir, "profile.toml"), readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`));
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  return { fake, dir, run: (args: string[]) => runScript("status.ts", args, env) };
}

test("with a [sheet], the stored sheet questions and notes are items, and its age is said between mail's and the dashboard's", async () => {
  const t = await setup([]);
  const profile = join(t.dir, "profile.toml");
  writeFileSync(profile, `${readFileSync(profile, "utf8")}\n[sheet]\nspreadsheet_id = "SHEET"\nplanner_gid = 11\nincoming_gid = 22\n`);
  const at = new Date().toISOString();
  const old = new Date(Date.now() - 2 * 86_400_000 - 60_000).toISOString();
  const cache = join(t.dir, ".cache", "amanati");
  (await import("node:fs")).mkdirSync(cache, { recursive: true });
  const sheet = { at: old, questions: [{ text: "is row 4 `Toy Car` the order #B-1?" }], notes: [{ text: "parcel 3 is in the ledger but not in boxette's list: nothing proposed for it" }] };
  writeFileSync(join(cache, "state.json"), JSON.stringify({ mail: { at, unfiled: [] }, sheet, dashboard: { at } }));
  const r = await t.run([]);
  expect(r.err).toBe("");
  const when = /\d{1,2} \w{3} \d{4}, \d{1,2}:\d{2} [AP]M/g;
  expect(r.out.trim().split("\n").slice(1).map((l) => l.replace(when, "<when>"))).toEqual([
    "  is row 4 Toy Car the order #B-1?",
    "  parcel 3 is in the ledger but not in boxette's list: nothing proposed for it",
    "(mail as of <when>; sheet as of <when> — 2 days old: `sheet.ts plan` to refresh; dashboard as of <when>)",
  ]);
  const json = JSON.parse((await t.run(["--json"])).out);
  expect(json.items).toEqual([
    { kind: "sheet", name: null, text: "is row 4 Toy Car the order #B-1?", hint: null, since: null },
    { kind: "sheet", name: null, text: "parcel 3 is in the ledger but not in boxette's list: nothing proposed for it", hint: null, since: null },
  ]);
});

// No browser answers and none can be started: without a [browser] the plan would reach the
// machine's own debugging Chromium where one runs, and start one where none does (found by the
// first run on a clean machine, 07-12-2026).
const NO_BROWSER = '[browser]\ncdp_url = "http://127.0.0.1:1"\nchromium = "/nonexistent/chromium"\n';

const withSheet = (dir: string, state: object): void => {
  const profile = join(dir, "profile.toml");
  writeFileSync(profile, `${readFileSync(profile, "utf8")}\n[sheet]\nspreadsheet_id = "SHEET"\nplanner_gid = 11\nincoming_gid = 22\n\n${NO_BROWSER}`);
  mkdirSync(join(dir, ".cache", "amanati"), { recursive: true });
  writeFileSync(join(dir, ".cache", "amanati", "state.json"), JSON.stringify(state));
};

test("with a [sheet], --all runs the sheet's plan after the mail search, and says so when it fails", async () => {
  const t = await setup([]);
  withSheet(t.dir, {});
  const r = await t.run(["--all"]);
  const said = r.err.split("\n").filter((l) => l.startsWith("status: "));
  expect(said).toEqual(["status: mail.ts find failed; its items are as last stored", "status: sheet.ts plan failed; its items are as last stored"]);
});

test("with a [sheet], a stored sheet part that is not what this version writes sets the stored results aside, saying so", async () => {
  const t = await setup([]);
  withSheet(t.dir, { sheet: { at: new Date().toISOString(), questions: "one", notes: [] } });
  const r = await t.run([]);
  expect(r.err).toBe("");
  expect(r.out).toContain("sheet is not what this version writes");
  expect(r.out).toContain("sheet never planned");
});
