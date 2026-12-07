// dashboard.ts refresh over saved sheet reads (--planner, --incoming): the sheet's part of the
// page, end to end beside a fixture profile and the fake Boxette.

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, writes, type FakeState } from "../../amanati/tests/fake-boxette.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const CORE_FIXTURES = join(import.meta.dir, "..", "..", "amanati", "tests", "fixtures");
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;

const TRACK = "1Z9990001999";

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

async function setup(listed: Record<string, unknown> = {}) {
  const state: FakeState = {
    token: "t", roomCode: "BX5555",
    parcels: [{ shipmentId: 7, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE", onlineShop: "store.moma.org", declaredUsd: "52.00", isDeclared: true, services: [113, 209], trCode: TRACK, description: "", shipmentTypeId: 3, isPaid: null, ...listed }],
  };
  const fake = startFakeBoxette(state);
  stop = fake.stop;

  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  writeFileSync(join(dir, "profile.toml"), readFileSync(join(CORE_FIXTURES, "profile-proton.toml"), "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`));
  writeFileSync(join(dir, "planner.json"), readFileSync(join(FIXTURES, "planner-read.json")));
  writeFileSync(join(dir, "incoming.json"), JSON.stringify({ range: "Incoming!A1:N40", values: [["key", "name"]] }));

  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  return { fake, dir, env, run: (args: string[]) => runScript("dashboard.ts", args, env) };
}

describe("dashboard.ts refresh", () => {
  test("writes dashboard.json, the seven datasets each {rows, meta}, and the local page beside it; prints the page's path and a summary by whose move it is; and sends no write to Boxette", async () => {
    const t = await setup();
    const out = join(t.dir, "out");
    const r = await t.run(["refresh", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--out", out]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);

    const file = join(out, "dashboard.json");
    const d = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(d)).toEqual(["parcels", "lines", "months", "todo", "limits", "rates", "flights"]);
    for (const set of Object.values(d) as Record<string, unknown>[]) {
      expect(Object.keys(set)).toEqual(["rows", "meta"]);
    }

    expect(d.parcels.rows[0]).toMatchObject({ parcel: 7, stage: "expected", label: "MoMA …1999" });
    // The parcel is not in the ledger and no mail search is stored: two things, said as status would.
    expect(d.todo.rows.map((t: { kind: string }) => t.kind)).toEqual(["ledger-gap", "stale"]);
    expect(d.todo.rows.map((t: { tier: string }) => t.tier)).toEqual(["yes", "yes"]);
    // No [dashboard] url in the profile: the local page is the dashboard, and nothing is left to do.
    expect(r.out.trim().split("\n")).toEqual([join(out, "dashboard.html"), "1 parcel on its way · nothing needs you · 2 wait for your yes", "own page: none, and none declined"]);
    const html = readFileSync(join(out, "dashboard.html"), "utf8");
    expect(html).toStartWith("<!doctype html>");
    expect(html).toContain(`"exportedAt":"${d.limits.rows[0].exportedAt}"`);
    expect(html).toContain('"label":"MoMA …1999"');
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("with a sheet, what sheet sync says reaches the list", async () => {
    const t = await setup();
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify({ at: "2026-10-01T10:00:00Z", forwarder: "boxette", parcel: 3, event: "create", trackCode: "1Z8880002888", currency: "USD", declared: 100, lines: [] })}\n`);
    const out = join(t.dir, "out");
    const r = await t.run(["refresh", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--out", out]);
    expect(r.code).toBe(0);
    const d = JSON.parse(readFileSync(join(out, "dashboard.json"), "utf8"));
    expect(d.todo.rows).toContainEqual({ kind: "check", tier: "you", label: null, text: "parcel 3 is in the ledger but not in boxette's list: nothing proposed for it" });
    // Every dataset whole, bar the moment of the export: what the page is handed.
    d.months.rows = "by the calendar: tests/dashboard-data.test.ts";
    expect(JSON.parse(JSON.stringify(d).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<at>").replace(/"today":"[\d-]+"/g, '"today":"<today>"'))).toMatchSnapshot();
  });
});
