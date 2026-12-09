// camex.ts with a [sheet]: the command runs the sheet's part of a filing (filing-sheet.ts, whose
// own tests are boxette-filing.test.ts's), against the skill's stand-in Camex on loopback.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeCamex, type FakeCamex, type FakeParcel } from "../../amanati/tests/fake-camex.ts";
import { CSV_TYPE, startFakeChromium, toCsv } from "../../amanati/tests/fake-chromium.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const TRACK = "GB000000001GB";
const ROOM = "CX0000";
const SHIP_TO = ["A Reader", `Unit 1 ${ROOM}`, "London", "United Kingdom"];
const KA = "ვიდეო თამაში";
type L = { price: number; qty?: number; categoryId?: unknown; description?: unknown; otherParcel?: boolean };
const order = (lines: L[], money: Record<string, unknown> = {}, id = "G-1") => {
  const items = lines.reduce((s, l) => s + Math.round(l.price * 100), 0);
  return { shop: "games.example", orderId: id, currency: "GBP", lines: lines.map((l) => ({ title: "A game", qty: 1, categoryId: 23, description: KA, ...l })), tax: 0, shipping: 0, total: items / 100, ...money };
};
const raw = (lines: L[] = [{ price: 37.2 }], over: Record<string, unknown> = {}, money: Record<string, unknown> = {}) => ({ trackCode: TRACK, shipTo: SHIP_TO, invoice: "/x/invoice.pdf", orders: [order(lines, money)], ...over });
const site = (parcels: FakeParcel[], over: Partial<FakeCamex> = {}): FakeCamex => ({ username: USER, password: PASSWORD, parcels, ...over });

describe("camex.ts create and update", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  function setup(parcels: FakeParcel[] = [], over: Partial<FakeCamex> = {}, ledger: object[] = []) {
    const state = site(parcels, over);
    const fake = startFakeCamex(state);
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://camex.ge/"] })}'`);
    writeFileSync(join(dir, "profile.toml"), `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["${ROOM}"]\napi = "${fake.url}"\n\n[forwarders.boxette-like]\nname = "Elsewhere"\nroom_codes = ["EL0000"]\n`);
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${fake.url}nbg` };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), ledger.map((e) => JSON.stringify(e)).join("\n") + "\n");
    }

    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 an invoice");
    const spec = (body: Record<string, unknown> = raw()) => {
      writeFileSync(join(dir, "spec.json"), JSON.stringify({ ...body, ...(body.invoice === null ? {} : { invoice: join(dir, "invoice.pdf") }) }));
      return join(dir, "spec.json");
    };
    const entries = () => (existsSync(ledgerFile(dir)) ? readFileSync(ledgerFile(dir), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
    const writes = () => fake.requests.filter((r) => r.method === "POST" && !r.query.includes("module=login"));
    return { dir, fake, state, spec, entries, writes, run: (args: string[]) => runScript("camex.ts", args, env) };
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
    chromium.exports.set(11, { type: CSV_TYPE, body: toCsv([[], title, planner[10], ["A game", "", "37,20", "£", "📦 იმპორტი", "1"], planner[13]]) });
    chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([["key", "name"]]) });
    const profile = join(s.dir, "profile.toml");
    writeFileSync(profile, `${readFileSync(profile, "utf8")}\n[sheet]\nspreadsheet_id = "SHEET"\nplanner_gid = 11\nincoming_gid = 22\n\n[browser]\ncdp_url = "${chromium.url}"\nchromium = "/nonexistent/chromium"\n`);
    const spec = s.spec();
    const dry = await s.run(["create", spec]);
    expect(dry.out.slice(dry.out.indexOf("--- the sheet")).trimEnd().replace(/· [^·\n]+ [AP]M$/m, "· <when>").split("\n")).toEqual([
      "--- the sheet, once filed:",
      "Sheet plan · Planner rows 1–5 · Incoming rows 1–1 · <when>",
      "1 key to write — nothing is written until you say yes",
      "",
      "the new parcel  games.example",
      '  K1  row 4  "A game"  ⇐  #G-1 /1 "A game"  £37.20 ×1  then planned → 💰',
      "",
      "NOTES",
      "  ! [forwarders.camex] names no lane: run setup.ts set forwarders.camex.lane \"<name>\", the name as the sheet's Lanes list spells it, then plan again; until then its rows go out with none, which the sheet reads by currency ($ as Boxette)",
      "the yes covers these records too: after filing they are saved for the append only if still the same",
      "nothing sent: on the user's yes, run it again with --yes",
    ]);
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
