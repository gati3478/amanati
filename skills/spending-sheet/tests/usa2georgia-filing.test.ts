// usa2georgia.ts with a [sheet]: the command runs the sheet's part of a filing (filing-sheet.ts,
// whose own tests are boxette-filing.test.ts's), against the skill's stand-in on loopback.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeU2g, type FakeU2g } from "../../amanati/tests/fake-usa2georgia.ts";
import { CSV_TYPE, startFakeChromium, toCsv } from "../../amanati/tests/fake-chromium.ts";
import { fakeBin, ledgerFile, passItem, runScript, SCRIPTS, secret, tempDir } from "../../amanati/tests/harness.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const TRACK = "TBA000000000007";
const ROOM = "UG0000";
const SHIP_TO = ["A Reader", "1 Warehouse Dr", `${ROOM} X`, "New Castle, DE 19720", "United States"];
type L = { price: number; qty?: number; categoryId?: unknown; otherParcel?: boolean; title?: string };
const order = (lines: L[], money: Record<string, unknown> = {}) => {
  const items = lines.reduce((s, l) => s + Math.round(l.price * 100), 0);
  return { shop: "books.example", orderId: "B-1", currency: "USD", lines: lines.map((l) => ({ title: "A book", qty: 1, categoryId: 4901, ...l })), tax: 0, shipping: 0, total: items / 100, ...money };
};
const raw = (lines: L[] = [{ price: 39 }], over: Record<string, unknown> = {}, money: Record<string, unknown> = {}) => ({ trackCode: TRACK, shipTo: SHIP_TO, invoice: "/x/invoice.pdf", orders: [order(lines, money)], ...over });

describe("the command", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  const site = (over: Partial<FakeU2g> = {}): FakeU2g => ({ email: USER, password: PASSWORD, ...over });

  function setup(state: FakeU2g = site(), ledger: object[] = []) {
    const fake = startFakeU2g(state);
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://core.usa2georgia.com/"] })}'`);
    writeFileSync(join(dir, "profile.toml"), `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["${ROOM}"]\napi = "${fake.url}"\n\n[forwarders.elsewhere]\nname = "Elsewhere"\nroom_codes = ["BX0000"]\n`);
    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 a book");
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${fake.url}nbg` };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), ledger.map((e) => JSON.stringify(e)).join("\n") + "\n");
    }

    // The spec's invoice is the file of that name in the test's folder.
    const spec = (body: Record<string, unknown> = raw()) => {
      writeFileSync(join(dir, "spec.json"), JSON.stringify({ ...body, invoice: body.invoice === null ? null : join(dir, basename(String(body.invoice))) }));
      return join(dir, "spec.json");
    };
    const entries = (): Record<string, unknown>[] => (existsSync(ledgerFile(dir)) ? readFileSync(ledgerFile(dir), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
    const writes = () => fake.requests.filter((r) => r.method === "POST" && r.path !== "auth/login");
    return { dir, fake, state, spec, entries, writes, run: (args: string[]) => runScript("usa2georgia.ts", args, env), start: (args: string[]) => Bun.spawn([process.execPath, join(SCRIPTS, "usa2georgia.ts"), ...args], { env, stdout: "ignore", stderr: "ignore" }) };
  }

  // The sheet part is filing-sheet.ts's, tested with Boxette; here only that the command runs it.
  test("with a [sheet], the dry run previews the sheet's records and the filing saves them as approved", async () => {
    const s = setup();
    const chromium = startFakeChromium();
    const own = stop;
    stop = () => (own?.(), chromium.stop());
    const planner = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "planner-read.json"), "utf8")).values as string[][];
    const title = [...planner[9]];
    title[14] = "2099";
    chromium.exports.set(11, { type: CSV_TYPE, body: toCsv([[], title, planner[10], ["Toy Car", "", "20,00", "$", "📦 იმპორტი", "1"], planner[13]]) });
    chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([["key", "name"]]) });
    const profile = join(s.dir, "profile.toml");
    writeFileSync(profile, `${readFileSync(profile, "utf8")}\n[sheet]\nspreadsheet_id = "SHEET"\nplanner_gid = 11\nincoming_gid = 22\n\n[browser]\ncdp_url = "${chromium.url}"\nchromium = "/nonexistent/chromium"\n`);
    const spec = s.spec(raw([{ price: 20, categoryId: 9503, title: "Toy Car" }]));
    const dry = await s.run(["create", spec]);
    expect(dry.out).toContain('the new parcel  books.example\n  K1  row 4  "Toy Car"  ⇐  #B-1 /1 "Toy Car"  $20.00 ×1');
    expect(existsSync(spec.replace(/\.json$/, ".sheet-preview.json"))).toBe(true);
    expect(s.writes()).toEqual([]);

    const r = await s.run(["create", spec, "--yes"]);
    const saved = spec.replace(/\.json$/, ".sheet.json");
    expect(r.code).toBe(0);
    expect(r.out.trim().split("\n").at(-1)).toBe(`sheet: as approved; append the records in ${saved} to Incoming, then \`sheet.ts import --plan ${saved}\``);
    const records = JSON.parse(readFileSync(saved, "utf8"));
    expect([...records.backfills, ...records.records].map((x: { id: string; row: number }) => [x.id, x.row])).toEqual([["K1", 4]]);
  });
});
