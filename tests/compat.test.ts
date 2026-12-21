// The one live install must read unchanged across v5: fixtures/compat holds a profile in the shape
// of the first user's and a ledger with every kind of line written since 17-11-2026, all values
// made up, and this file holds what today's code reads out of them, as golden files. A refactor
// that changes a golden file changes what that install reads: it is a decision, never a side effect.
// tests/live/compat-shapes.ts says whether the fixtures still cover the real files' shapes.
//   COMPAT_WRITE=1 bun test tests/compat.test.ts   writes the golden files anew

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { dismissals, latestEntries, recentOrderIds } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { boxetteOpener, camexOpener, u2gOpener } from "../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { ledgerShapes, profileShapes } from "./compat-shapes.ts";
import { startFakeBoxette } from "./fake-boxette.ts";
import { startFakeCamex } from "./fake-camex.ts";
import { startFakeU2g } from "./fake-usa2georgia.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, SKILL_ROOT, tempDir } from "./harness.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "compat");
const PROFILE = readFileSync(join(FIXTURES, "profile.toml"), "utf8");
const LEDGER = readFileSync(join(FIXTURES, "ledger.jsonl"), "utf8");
const SCRIPTED = new Set(Object.keys(FORWARDER_TABLES));

const WRITE = Boolean(process.env.COMPAT_WRITE);

// Maps as objects, and this machine's path to the skill left out.
const asJson = (value: unknown): string =>
  `${JSON.stringify(value, (_, v) => (v instanceof Map ? Object.fromEntries(v) : v), 2).replaceAll(SKILL_ROOT, "<skill>")}\n`;

function golden(name: string, actual: string): void {
  const path = join(FIXTURES, name);
  if (WRITE) {
    writeFileSync(path, actual);
  }

  expect(actual).toBe(existsSync(path) ? readFileSync(path, "utf8") : `no golden file ${name}`);
}

describe("the fixtures", () => {
  test("hold the shapes counted in the first user's files on 10-12-2026 and 22-12-2026, and one the code writes that his ledger lacks", () => {
    const names = (shapes: Map<string, number>): string[] => [...shapes.keys()].sort();
    golden(
      "shapes.expected.json",
      asJson({ profile: names(profileShapes(PROFILE, SCRIPTED)), ledger: names(ledgerShapes(LEDGER, SCRIPTED)) }),
    );
  });
});

describe("today's profile", () => {
  test("is read as it was on 10-12-2026, with the browser's own folder since 15-12-2026: every table, every forwarder's settings, every mailbox", () => {
    // A forwarder's settings are held where its client is opened: read here off each one's client.
    const profile = parseProfile(PROFILE, "/profile", "/data", FORWARDER_TABLES, "/cache");
    const settings = {
      boxette: boxetteOpener.client(profile)?.settings,
      camex: camexOpener.client(profile)?.settings,
      usa2georgia: u2gOpener.client(profile)?.settings,
    };
    golden("profile.expected.json", asJson({ ...profile, settings }));
  });
});

describe("the ledger's lines since 17-11-2026", () => {
  const SINCE = "2026-12-03T00:00:00Z";
  const WINDOW_DAYS = 30;

  test("give the same parcels, in the same order, with every field, and the same dismissals", () => {
    const ledger = latestEntries(LEDGER, "ledger.jsonl");
    golden(
      "ledger.expected.json",
      asJson({
        parcels: [...ledger],
        dismissals: dismissals(LEDGER, "ledger.jsonl"),
        recentOrderIds: recentOrderIds(ledger, SINCE, WINDOW_DAYS),
      }),
    );
  });
});

// The same two files under the commands, each forwarder a stand-in holding the parcels the ledger
// names: the profile's token, its three forwarders in its order, every entry met by a list.
describe("the commands on that profile and ledger", () => {
  const USER = "ana@example.test";
  const PASSWORD = secret("sesame-compat-0000");
  const TOKEN = secret("pst_compat::0000");
  const SITES = ["https://profile1.boxette.ge/", "https://camex.ge/", "https://core.usa2georgia.com/"];

  const boxetteRow = (shipmentId: number, declaredUsd: string, trCode: string | null): Record<string, unknown> => ({
    shipmentId,
    commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
    onlineShop: "shop.example",
    declaredUsd,
    isDeclared: true,
    services: [113, 209],
    trCode,
    description: "",
    shipmentTypeId: 3,
    isPaid: null,
    isDetainedAtCustoms: false,
    commonStatusDate: null,
    receiveTcountryExpectedDate: null,
  });

  const stops: (() => void)[] = [];
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
  });

  function world() {
    const boxette = startFakeBoxette({
      token: "t",
      roomCode: "BX5555",
      parcels: [
        boxetteRow(10000001, "54.00", "1Z999AA10000000001"),
        boxetteRow(10000002, "19.99", "1Z999AA10000000002"),
        boxetteRow(10000003, "59.99", "1Z999AA10000000003"),
        boxetteRow(10000004, "73.00", "1Z999AA10000000004"),
        boxetteRow(10000006, "42.50", "1Z999AA10000000006"),
        boxetteRow(10000009, "10.00", null),
      ],
    });
    const camex = startFakeCamex({
      username: USER,
      password: PASSWORD,
      parcels: [
        {
          id: 20000001,
          tab: 2,
          track: "GB000000001GB",
          shop: "games.example",
          amount: "37.2",
          currency: "GBP",
          origin: "gb",
          flight: "LON-TB000",
        },
        {
          id: 20000003,
          tab: 2,
          track: "GB000000002GB",
          shop: "games.example",
          amount: "39",
          currency: "EUR",
          origin: "de",
          flight: "DE 14.11.2026",
        },
        { id: 20000005, tab: 6, track: "GB000000005GB", shop: "games.example", amount: "45", currency: "GBP", origin: "gb" },
      ],
    });
    const u2g = startFakeU2g({
      email: USER,
      password: PASSWORD,
      awaiting: [{ packageId: 20000007, tracking: "TBA000000000007", shipperName: "books.example", price: "39.00" }],
      declarations: { 20000007: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
    });
    stops.push(boxette.stop, camex.stop, u2g.stop);

    // The profile names no address, so each forwarder's is its live site: the stand-in's goes in.
    const apis: Record<string, string> = { boxette: boxette.url, camex: camex.url, usa2georgia: u2g.url };
    const profile = PROFILE.replace(/^\[forwarders\.(\w+)\]$/gm, (table, id: string) => `${table}\napi = "${apis[id]}"`);
    expect(profile.match(/^api = /gm)).toHaveLength(SCRIPTED.size);

    const dir = tempDir();
    fakeBin(dir, "security", `echo "${TOKEN}"`);
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: SITES })}'`);
    writeFileSync(join(dir, "profile.toml"), profile);
    writeFileSync(ledgerFile(dir), LEDGER);
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };

    return { run: (script: string, args: string[]) => runScript(script, args, env), ledger: () => readFileSync(ledgerFile(dir), "utf8") };
  }

  test("ledger.ts check reads every entry against its forwarder's list and leaves the ledger as it was", async () => {
    const w = world();
    const ran = await w.run("ledger.ts", ["check"]);

    expect([ran.code, ran.err]).toEqual([0, ""]);
    golden("ledger-check.expected.txt", ran.out);
    expect(w.ledger()).toBe(LEDGER);
  });
});
