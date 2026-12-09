// sheet.ts end to end: saved connector reads, a ledger beside a fixture profile, and the fake
// Boxette. It only reads: no request but the login and lists may reach Boxette.

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, writes, type FakeState } from "../../amanati/tests/fake-boxette.ts";
import { startFakeChromium, toCsv, CSV_TYPE } from "../../amanati/tests/fake-chromium.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const CORE_FIXTURES = join(import.meta.dir, "..", "..", "amanati", "tests", "fixtures");
const SHEET_TS = "../../spending-sheet/scripts/sheet.ts"; // runScript resolves a script against the skill's scripts/
const LANE = 'lane = "Boxette 🇺🇸"';
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;
const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";

let stops: (() => void)[] = [];
afterEach(() => {
  stops.forEach((s) => s());
  stops = [];
});

// incomingHeader: Incoming's row 1 as read; with `row` in O, planner.gs keys rows itself.
// rows: Planner rows 12 and 13 instead of the keyed Umbrella and the keyless Miffy Bag.
async function setup(parcels: Record<string, unknown>[], incomingHeader: string[] = ["key", "name"], rows?: string[][]) {
  const state: FakeState = { token: "t", roomCode: "BX5555", parcels };
  const fake = startFakeBoxette(state);
  stops.push(fake.stop);

  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  const chromium = startFakeChromium();
  stops.push(chromium.stop);
  const toml = readFileSync(join(CORE_FIXTURES, "profile-proton.toml"), "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`).replace(/^customs_service = true$/m, `$&\n${LANE}`)
    + `\n[sheet]\nspreadsheet_id = "SHEET"\nplanner_gid = 11\nincoming_gid = 22\n\n[browser]\ncdp_url = "${chromium.url}"\n`;
  writeFileSync(join(dir, "profile.toml"), toml);

  // Parcel 7, two MoMA lines filed 17-11; row 12 keyed /1 and tagged, /2 typed without a key.
  const entry = {
    at: "2026-11-17T10:00:00Z", forwarder: "boxette", parcel: 7, event: "create", trackCode: "1Z999", currency: "USD", declared: 5200,
    lines: [
      { key: "store.moma.org #M1 /1", title: "Umbrella", qty: 1, paid: 4000, declared: 4000, categoryId: 17 },
      { key: "store.moma.org #M1 /2", title: "Bag", qty: 1, paid: 1200, declared: 1200, categoryId: 244 },
    ],
  };
  writeFileSync(ledgerFile(dir), `${JSON.stringify(entry)}\n`);

  const planner = JSON.parse(readFileSync(join(FIXTURES, "planner-read.json"), "utf8"));
  [planner.values[11], planner.values[12]] = rows ?? [
    ["Umbrella", "", "40,00", "$", "📦 იმპორტი", "1", "", "", "", "", "", "💰", "Boxette 🇺🇸", "MoMA", "store.moma.org #M1 /1"],
    ["Miffy Bag", "", "12,00", "$", "📦 იმპორტი", "1"],
  ];
  writeFileSync(join(dir, "planner.json"), JSON.stringify(planner));
  const incoming = { range: `Incoming!A1:${incomingHeader.length > 14 ? "O" : "N"}40`, values: [incomingHeader] };
  writeFileSync(join(dir, "incoming.json"), JSON.stringify(incoming));
  chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(planner.values) });
  chromium.exports.set(22, { type: CSV_TYPE, body: toCsv(incoming.values) });

  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  return { fake, chromium, dir, run: (args: string[]) => runScript(SHEET_TS, args, env) };
}

const moma = (over: Record<string, unknown> = {}) => ({
  shipmentId: 7, commonStatusCode: EXPECTED, onlineShop: "store.moma.org", declaredUsd: "52.00", isDeclared: true, services: [113],
  trCode: "1Z999", description: "", shipmentTypeId: 3, isPaid: true, ...over,
});

describe("sheet.ts plan", () => {
  // Review 30-11-2026: a lane is optional, so a forwarder that names none is a note, not a refusal.
  test("a forwarder whose table names no lane is planned, its rows with none, and the plan says to add it", async () => {
    const t = await setup([moma()]);
    const profile = join(t.dir, "profile.toml");
    writeFileSync(profile, readFileSync(profile, "utf8").replace(/^lane = .*\n/m, ""));
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json")]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("  ! [forwarders.boxette] names no lane: run setup.ts set forwarders.boxette.lane \"<name>\", the name as the sheet's Lanes list spells it");
    expect(r.out).not.toContain("lane none →");
  });

  test("--save: prints the plan and writes the same plan, each change under its printed id, with no write to Boxette", async () => {
    const t = await setup([moma()]);
    const saved = join(t.dir, "plan.json");
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--save", saved]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain('  K1  row 13  "Miffy Bag"');
    expect(r.out).toContain('  U1  row 12  "Umbrella"');

    const plan = JSON.parse(readFileSync(saved, "utf8"));
    expect(plan.backfills).toEqual([{
      id: "K1", forwarder: "boxette", parcel: 7, row: 13, name: "Miffy Bag", title: "Bag", key: "store.moma.org #M1 /2",
      record: ["store.moma.org #M1 /2", "", "", "", "", "", "", "", "", "📦", "Boxette 🇺🇸", "MoMA"],
    }]);
    expect(plan.records).toEqual([{ id: "U1", forwarder: "boxette", parcel: 7, row: 12, name: "Umbrella", cells: ["store.moma.org #M1 /1", "", "", "", "", "", "", "", "", "📦", "", ""] }]);
    expect(writes(t.fake.requests)).toEqual([]);
  });

  // Review 17-11-2026, M2: the saved plan says what a K id stands for, as the printed one does.
  test("--save: a key onto a row at the whole order carries its count of lines, in both shapes", async () => {
    const rows = [["MoMA order", "", "52,00", "$", "📦 იმპორტი", "1"], ["Lamp", "", "99,00", "$", "📦 იმპორტი", "1"]];
    const header = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied", "row"];
    for (const [incoming, pick] of [[undefined, (p: { backfills: unknown[] }) => p.backfills[0]], [header, (p: { records: unknown[] }) => p.records[0]]] as const) {
      const t = await setup([moma()], incoming, rows);
      const saved = join(t.dir, "plan.json");
      const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--save", saved]);
      expect(r.out).toContain('  K1  row 12  "MoMA order"  ⇐  #M1 /1, the whole order (2 lines)');
      expect(pick(JSON.parse(readFileSync(saved, "utf8")))).toMatchObject({ id: "K1", row: 12, sums: 2 });
    }
  });

  test("--save under Incoming's row column: a backfill is one record that names its row, under its K id", async () => {
    const header = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied", "row"];
    const t = await setup([moma()], header);
    const saved = join(t.dir, "plan.json");
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--save", saved]);
    expect(r.err).toBe("");
    expect(r.out).toContain('  K1  row 13  "Miffy Bag"');

    const plan = JSON.parse(readFileSync(saved, "utf8"));
    expect(plan.backfills).toEqual([]);
    expect(plan.records[0]).toEqual({
      id: "K1", forwarder: "boxette", parcel: 7, row: 13, name: "Miffy Bag",
      cells: ["store.moma.org #M1 /2", "Miffy Bag", "", "", "", "", "", "", "", "📦", "Boxette 🇺🇸", "MoMA", "", "", "13"],
    });
    expect(plan.records[1].id).toBe("U1");
  });

  test("--save with Incoming read through O but O1 still blank: the planner.gs that keys rows is not deployed yet, so the old shape", async () => {
    const header = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied", ""];
    const t = await setup([moma()], header);
    const saved = join(t.dir, "plan.json");
    await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--save", saved]);
    const plan = JSON.parse(readFileSync(saved, "utf8"));
    expect(plan.backfills.map((b: { id: string }) => b.id)).toEqual(["K1"]);
    expect(plan.records.map((r: { id: string }) => r.id)).toEqual(["U1"]);
  });

  test("--save over a file readable by others leaves it owner-only", async () => {
    const t = await setup([moma()]);
    const saved = join(t.dir, "plan.json");
    writeFileSync(saved, "{}", { mode: 0o644 });
    await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--save", saved]);
    expect(statSync(saved).mode & 0o777).toBe(0o600);
  });

  test("--json, which planned a second time apart from the printout, is gone", async () => {
    const t = await setup([moma()]);
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--json"]);
    expect(r.code).toBe(1);
  });

  test("the human output: a header, the counts, then each parcel's changes with the row and its current name", async () => {
    const t = await setup([moma({ isPaid: false })]);
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json")]);
    expect(r.code).toBe(0);

    const [header, ...rest] = r.out.split("\n");
    expect(header).toMatch(/^Sheet plan · Planner rows 1–\d+ · Incoming rows 1–1 · \d{1,2} \w{3} \d{4}, \d{1,2}:\d{2} [AP]M$/);
    expect(rest.join("\n")).toBe([
      "1 key to write — nothing is written until you say yes",
      "",
      "parcel 7  store.moma.org  tag MoMA",
      '  K1  row 13  "Miffy Bag"  ⇐  #M1 /2 "Bag"  $12.00 ×1  then planned → 💰, +tag MoMA, lane none → Boxette 🇺🇸',
      "",
    ].join("\n"));
  });

  test("an update shows the state it moves from and to", async () => {
    const t = await setup([moma({ isPaid: true })]);
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json")]);
    expect(r.out).toContain("  U1  row 12  \"Umbrella\"  #M1 /1  💰 → 📦");
  });

  test("a file that is not a connector read is named", async () => {
    const t = await setup([moma()]);
    writeFileSync(join(t.dir, "bad.json"), JSON.stringify({ values: [] }));
    const r = await t.run(["plan", "--planner", join(t.dir, "bad.json"), "--incoming", join(t.dir, "incoming.json")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("bad.json");
    expect(r.err).toContain('not a saved read of Planner: needs {"range", "values"}, as a Sheets read answers');
    expect(r.err).not.toContain("connector");
  });

  test("one of --planner and --incoming alone is refused", async () => {
    const t = await setup([moma()]);
    const r = await t.run(["plan", "--planner", join(t.dir, "planner.json")]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--planner and --incoming go together/);
  });

  test("without files it reads both tabs through the browser, and plans the same", async () => {
    const t = await setup([moma()]);
    const fromFiles = await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json"), "--save", join(t.dir, "a.json")]);
    const fromBrowser = await t.run(["plan", "--save", join(t.dir, "b.json")]);
    expect(fromFiles.err).toBe("");
    expect(fromBrowser.err).toBe("");
    expect(readFileSync(join(t.dir, "b.json"), "utf8")).toBe(readFileSync(join(t.dir, "a.json"), "utf8"));
    expect(t.chromium.http.filter((h) => h.startsWith("GET /json/close/"))).toHaveLength(2);
  });
});

describe("sheet.ts import", () => {
  // Since planner.gs of 29-11-2026 a run that applies shows a toast, not a dialog: the stand-in
  // writes the results on Incoming once the import is clicked, and shows no dialog.
  test("runs Import Orders through the browser and prints each record that was open, with its result", async () => {
    const t = await setup([moma()]);
    const header = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied"];
    const row = (result: string, applied: string) => ["store.moma.org #M1 /1", "", "", "", "", "", "", "", "", "📦", "", "", result, applied];
    t.chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([header, row("", "")]) });
    t.chromium.evaluate = (expression, clicks) => {
      if (expression.includes("Spending Plan")) {
        return { x: 600, y: 45 };
      }

      if (expression.includes("menuitem")) {
        return clicks >= 1 ? { x: 620, y: 300 } : null;
      }

      if (expression.includes("dialog")) {
        if (clicks >= 2) {
          t.chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([header, row("updated row 12", "2026-11-17 18:00")]) });
        }

        return [];
      }

      return null;
    };

    const r = await t.run(["import"]);
    expect(r.err).toBe("sheet: Import Orders is running; waiting for its results on Incoming (up to 6.5 min)\n");
    const exported = t.chromium.sent.filter((s) => s.method === "Page.navigate" && String(s.params.url).includes("/export?")).map((s) => new URL(String(s.params.url)).searchParams.get("gid"));
    expect(exported).toEqual(["22", "22"]);
    expect(r.out).toBe("Import Orders: 0 added, 1 updated, 0 skipped, 0 pending, 0 failed\nIncoming row 2  store.moma.org #M1 /1  updated row 12\n");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("with every record applied it clicks nothing and says so", async () => {
    const t = await setup([moma()]);
    const header = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied"];
    t.chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([header, ["store.moma.org #M1 /1", "", "", "", "", "", "", "", "", "📦", "", "", "updated row 12", "2026-11-17 18:00"]]) });
    const r = await t.run(["import"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("Import Orders: not run, Incoming holds no unapplied record\n");
    expect(t.chromium.sent.some((s) => s.method === "Input.dispatchMouseEvent")).toBe(false);
  });
});

const RUNNING = "sheet: Import Orders is running; waiting for its results on Incoming (up to 6.5 min)\n";

describe("sheet.ts import --plan", () => {
  const header = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied"];
  const staged = (result: string, applied: string) => ["store.moma.org #M1 /1", "", "", "", "", "", "", "", "", "📦", "", "", result, applied];

  // Import Orders answers, and Planner reads back with row 12 in `state`.
  async function imported(state: string) {
    const t = await setup([moma()]);
    t.chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([header, staged("", "")]) });
    const planner = JSON.parse(readFileSync(join(t.dir, "planner.json"), "utf8"));
    planner.values[11][11] = state;
    t.chromium.evaluate = (expression, clicks) => {
      if (expression.includes("Spending Plan")) {
        return { x: 600, y: 45 };
      }

      if (expression.includes("menuitem")) {
        return clicks >= 1 ? { x: 620, y: 300 } : null;
      }

      if (expression.includes("dialog")) {
        if (clicks >= 2) {
          t.chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([header, staged("updated row 12", "2026-11-17 18:00")]) });
          t.chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(planner.values) });
        }

        return [];
      }

      return null;
    };

    const saved = join(t.dir, "plan.json");
    const cells = ["store.moma.org #M1 /1", "", "", "", "", "", "", "", "", "📦", "", ""];
    writeFileSync(saved, JSON.stringify({ questions: [], backfills: [], records: [{ id: "U1", forwarder: "boxette", parcel: 7, row: 12, name: "Umbrella", cells }], warnings: [] }));
    return { t, saved };
  }

  test("every approved change found on Planner: one line says so", async () => {
    const { t, saved } = await imported("📦");
    const r = await t.run(["import", "--plan", saved]);
    expect(r.err).toBe(RUNNING);
    expect(r.code).toBe(0);
    expect(r.out).toEndWith("Incoming row 2  store.moma.org #M1 /1  updated row 12\nlanded: every approved change (1 U)\n");
  });

  test("a change that did not land is named, and the run fails", async () => {
    const { t, saved } = await imported("💰");
    const r = await t.run(["import", "--plan", saved]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('not landed: U1 row 12: state is "💰", not "📦"\n');
    expect(r.err).toBe(RUNNING + "sheet: 1 approved change did not land: read its row before anything else\n");
  });

  test("--except without --plan, and a file that is not a saved plan, are refused before importing", async () => {
    const { t, saved } = await imported("📦");
    const lone = await t.run(["import", "--except", "U1"]);
    expect(lone.err).toBe("sheet: --except names ids of a saved plan: pass it with --plan\n");
    writeFileSync(saved, "{}");
    const odd = await t.run(["import", "--plan", saved]);
    expect(odd.err).toBe(`sheet: ${saved} is not a plan saved by \`sheet.ts plan --save\`\n`);
    expect(t.chromium.sent.some((s) => s.method === "Input.dispatchMouseEvent")).toBe(false);
  });

  test("--except leaves the user's excluded ids out of the check; an id the plan lacks is refused", async () => {
    const { t, saved } = await imported("💰");
    expect((await t.run(["import", "--plan", saved, "--except", "U1"])).out).toContain("landed: every approved change (none to check)\n");
    const typo = await t.run(["import", "--plan", saved, "--except", "U9"]);
    expect(typo.code).toBe(1);
    expect(typo.err).toBe("sheet: --except names U9, which the plan does not hold\n");
  });
});

test("sheet.ts import with a profile without [sheet] says so in one line", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "profile.toml"), readFileSync(join(CORE_FIXTURES, "profile-proton.toml"), "utf8"));
  const r = await runScript(SHEET_TS, ["import"], { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") });
  expect(r.code).toBe(1);
  expect(r.err.trim().split("\n")).toHaveLength(1);
  expect(r.err).toContain("the profile has no [sheet]");
});

test("plan keeps its questions and notes for status", async () => {
  const t = await setup([moma()]);
  await t.run(["plan", "--planner", join(t.dir, "planner.json"), "--incoming", join(t.dir, "incoming.json")]);
  const state = JSON.parse(readFileSync(join(t.dir, ".cache", "amanati", "state.json"), "utf8"));
  expect(state.sheet.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(Array.isArray(state.sheet.questions) && Array.isArray(state.sheet.notes)).toBe(true);
});
