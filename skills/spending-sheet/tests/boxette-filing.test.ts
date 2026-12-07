// boxette.ts with a [sheet]: the sheet's part of a filing (filing-sheet.ts), end to end against
// the skill's stand-in Boxette and a stand-in Chromium answering the sheet's export.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, writes, type FakeState } from "../../amanati/tests/fake-boxette.ts";
import { CSV_TYPE, startFakeChromium, toCsv } from "../../amanati/tests/fake-chromium.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";

const FIXTURE = join(import.meta.dir, "..", "..", "amanati", "tests", "fixtures", "profile-proton.toml");
const LANE = 'lane = "Boxette 🇺🇸"';
const ROOM = "BX5555";
const TOKEN = secret("fresh-token");
const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";

const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) echo "Error: no such field" >&2; exit 1;; esac`;

let stop: (() => void) | null = null;
const stops: (() => void)[] = [];
afterEach(() => {
  stop?.();
  stop = null;
  stops.splice(0).forEach((s) => s());
});

type Setup = { parcels?: Record<string, unknown>[]; profile?: (toml: string) => string; cachedToken?: string; refuseWrites?: boolean; fake?: Partial<FakeState> };

async function setup(s: Setup = {}) {
  const state: FakeState = { token: TOKEN, roomCode: ROOM, parcels: s.parcels ?? [], refuseWrites: s.refuseWrites, ...s.fake };
  const fake = startFakeBoxette(state);
  stop = fake.stop;

  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  const toml = readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`).replace(/^customs_service = true$/m, `$&\n${LANE}`);
  writeFileSync(join(dir, "profile.toml"), (s.profile ?? ((t) => t))(toml));
  writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 stand-in");

  if (s.cachedToken) {
    mkdirSync(join(dir, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(dir, ".cache", "amanati", "boxette.json"), JSON.stringify({ token: s.cachedToken }));
  }

  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  const spec = (over: Record<string, unknown> = {}) => {
    const path = join(dir, `spec-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(path, JSON.stringify({
      shipTo: ["Someone", `1 Warehouse Rd ${ROOM}`, "Wilmington, DE"],
      invoice: join(dir, "invoice.pdf"),
      orders: [order(20)],
      trackCode: null,
      ...over,
    }));
    return path;
  };

  const ledger = (): Record<string, unknown>[] => {
    const path = ledgerFile(dir);
    return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  };

  return { fake, env, spec, dir, ledger, run: (args: string[]) => runScript("boxette.ts", args, env) };
}

// One $price order from shop.example, as a spec's `orders` entry.
const order = (price: number) => ({
  shop: "shop.example", orderId: "1", currency: "USD", tax: 0, shipping: 0, total: price,
  lines: [{ title: "toy", categoryId: 3, qty: 1, price, description: "სათამაშო" }],
});

const parcel = (over: Record<string, unknown>) => ({
  shipmentId: 1,
  commonStatusCode: EXPECTED,
  onlineShop: "other.example",
  declaredUsd: "10.00",
  isDeclared: true,
  services: [113],
  trCode: null,
  description: "",
  shipmentTypeId: 3,
  editForm: { trackCode: null, isDeclared: true, shipmentServiceIds: [113, 39, 203, 209], departIdPreDelivery: 1, addressIdPreDelivery: null },
  ...over,
});

// Ruled 17-11-2026: one yes per order. The dry run shows the sheet records the filing will
// produce; after filing, they are written only if still the same.
describe("the sheet part of a filing", () => {
  const sheetRow = (name: string) => [name, "", "20,00", "$", "📦 იმპორტი", "1"];
  // One December block far ahead, so the filing's month never passes it.
  const planner = (name: string) => {
    const v = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "planner-read.json"), "utf8")).values as string[][];
    const title = [...v[9]];
    title[14] = "2099";
    return [[], title, v[10], sheetRow(name), v[13]];
  };

  async function withSheet(name = "Toy Car", cdp?: string, fake: Partial<FakeState> = { createAdds: parcel({ shipmentId: 999, onlineShop: "shop.example", declaredUsd: "20.00" }) }) {
    const chromium = startFakeChromium();
    stops.push(chromium.stop);
    chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(planner(name)) });
    chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([["key", "name"]]) });
    const sheet = `\n[sheet]\nspreadsheet_id = "SHEET"\nplanner_gid = 11\nincoming_gid = 22\n\n[browser]\ncdp_url = "${cdp ?? chromium.url}"\nchromium = "/nonexistent/chromium"\n`;
    const t = await setup({ profile: (toml) => toml + sheet, fake });
    return { ...t, chromium };
  }

  test("the dry run prints the records the filing will produce, and keeps them beside the spec", async () => {
    const t = await withSheet();
    const spec = t.spec();
    const r = await t.run(["create", spec]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('the new parcel  shop.example');
    expect(r.out).toContain('K1  row 4  "Toy Car"');
    expect(existsSync(spec.replace(/\.json$/, ".sheet-preview.json"))).toBe(true);
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("filed with the sheet as previewed: the records are saved for the append, and the next steps named", async () => {
    const t = await withSheet();
    const spec = t.spec();
    await t.run(["create", spec]);
    const r = await t.run(["create", spec, "--yes"]);
    expect(r.code).toBe(0);
    const saved = spec.replace(/\.json$/, ".sheet.json");
    expect(r.out).toContain(`sheet: as approved; append the records in ${saved} to Incoming, then \`sheet.ts import --plan ${saved}\``);
    const plan = JSON.parse(readFileSync(saved, "utf8"));
    expect([...plan.backfills, ...plan.records].map((x: { id: string; row: number }) => [x.id, x.row])).toEqual([["K1", 4]]);
  });

  test("a row renamed between the dry run and the filing: the difference, and no records to write", async () => {
    const t = await withSheet();
    const spec = t.spec();
    await t.run(["create", spec]);
    t.chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(planner("Toy Car Blue")) });
    const r = await t.run(["create", spec, "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('was: K row 4 "Toy Car"');
    expect(r.out).toContain("sheet: not as approved, so nothing is saved to write: show the user `sheet.ts plan`, which needs its own yes");
    expect(existsSync(spec.replace(/\.json$/, ".sheet.json"))).toBe(false);
  });

  test("Boxette's list not showing the new parcel yet changes nothing: the records stand as approved", async () => {
    const t = await withSheet("Toy Car", undefined, {});
    const spec = t.spec();
    await t.run(["create", spec]);
    const r = await t.run(["create", spec, "--yes"]);
    expect(r.out).toContain("sheet: as approved; append the records in");
  });

  test("a preview serves one filing: read once, and never for another command", async () => {
    const t = await withSheet("Toy Car", undefined, { parcels: [parcel({ shipmentId: 999 })] });
    const spec = t.spec();
    await t.run(["create", spec]);
    expect((await t.run(["update", "999", spec, "--yes"])).out).toContain("sheet: the dry run's records were for a create, not this update: `sheet.ts plan`, with its own yes");
    expect((await t.run(["update", "999", spec, "--yes"])).out).toContain("sheet: no approved records from the dry run: `sheet.ts plan`, with its own yes");
  });

  test("a new dry run clears an older preview, and a changed sheet clears an older saved file", async () => {
    const t = await withSheet("Toy Car", "http://127.0.0.1:1");
    const spec = t.spec();
    writeFileSync(spec.replace(/\.json$/, ".sheet-preview.json"), "{}");
    await t.run(["create", spec]);
    expect(existsSync(spec.replace(/\.json$/, ".sheet-preview.json"))).toBe(false);

    const u = await withSheet();
    const spec2 = u.spec();
    await u.run(["create", spec2]);
    writeFileSync(spec2.replace(/\.json$/, ".sheet.json"), "{}");
    u.chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(planner("Toy Car Blue")) });
    await u.run(["create", spec2, "--yes"]);
    expect(existsSync(spec2.replace(/\.json$/, ".sheet.json"))).toBe(false);
  });

  test("a parcel Boxette does not number: the sheet waits for ledger-add", async () => {
    const t = await withSheet("Toy Car", undefined, { createAnswer: { completed: true } });
    const spec = t.spec();
    await t.run(["create", spec]);
    expect((await t.run(["create", spec, "--yes"])).out).toContain("sheet: the new parcel has no number yet: `ledger-add` it, then `sheet.ts plan`, with its own yes");
  });

  test("a parcel Boxette does not number, on a profile with no [sheet]: nothing is said of a sheet", async () => {
    const t = await setup({ fake: { createAnswer: { completed: true } } });
    const spec = t.spec();
    const r = await t.run(["create", spec, "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("sheet");
  });

  test("a filing the sheet has nothing to learn from: no append and no import to run", async () => {
    const t = await withSheet();
    const keyed = [...planner("Toy Car")];
    keyed[3] = [...sheetRow("Toy Car"), "", "", "", "", "", "💰", "Boxette 🇺🇸", "", "shop.example #1 /1"];
    t.chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(keyed) });
    const spec = t.spec();
    const dry = await t.run(["create", spec]);
    expect(dry.out).toContain("nothing for the sheet to learn");
    expect(dry.out).not.toContain("the yes covers these records too");
    expect((await t.run(["create", spec, "--yes"])).out).toContain("sheet: nothing to write for this filing\n");
    expect(existsSync(spec.replace(/\.json$/, ".sheet.json"))).toBe(false);
  });

  test("a question about the filing: printed, and the sheet part left for its own yes", async () => {
    const t = await withSheet();
    const two = [[], ...planner("Toy Car").slice(1, 4), sheetRow("Toy Truck"), planner("Toy Car")[4]];
    t.chromium.exports.set(11, { type: CSV_TYPE, body: toCsv(two) });
    const spec = t.spec();
    const r = await t.run(["create", spec]);
    expect(r.out).toContain("QUESTIONS");
    expect(r.out).toContain("the sheet part waits for these answers: after filing, `sheet.ts plan`, with its own yes");
    expect(existsSync(spec.replace(/\.json$/, ".sheet-preview.json"))).toBe(false);
    expect((await t.run(["create", spec, "--yes"])).out).toContain("sheet: no approved records from the dry run: `sheet.ts plan`, with its own yes");
  });

  test("a sheet the dry run cannot read: one line, no preview, and the filing's preview still shown", async () => {
    const t = await withSheet("Toy Car", "http://127.0.0.1:1");
    const spec = t.spec();
    const r = await t.run(["create", spec]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^sheet: not read \(.+\); the sheet part comes after filing, with `sheet\.ts plan`$/m);
    expect(r.out).toContain("nothing sent: on the user's yes, run it again with --yes");
    expect(existsSync(spec.replace(/\.json$/, ".sheet-preview.json"))).toBe(false);
  });
});
