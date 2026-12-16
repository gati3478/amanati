// What every forwarder with a script must do, asserted once and run over each: its list is read
// whole or refused, a renamed field is refused, a dry run sends nothing, --yes records one ledger
// entry, an unclear write is never sent again blind, and no run prints a secret. Each forwarder
// gives an adapter: its stand-in under a common set of faults, and a filing it accepts. Everything
// goes through the command scripts, so the suite holds across a rewrite of what is behind them.
//   CONFORMANCE_WHY=1 bun test skills/amanati/tests/forwarder-conformance.test.ts
// A new forwarder adds its adapter here; the first test fails until it does.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { type FakeState, startFakeBoxette, writes as boxetteWrites } from "./fake-boxette.ts";
import { type FakeCamex, startFakeCamex, tabPage } from "./fake-camex.ts";
import { type FakeRow, type FakeU2g, NEW_ID as U2G_NEW_ID, startFakeU2g, TOKEN as U2G_TOKEN } from "./fake-usa2georgia.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-conformance-0000");
const KA = "ვიდეო თამაში";
const MANAGER_LINE = 'manager = "proton-pass"';
const BASE = `[secrets]\n${MANAGER_LINE}\n\n[declare]\nshipping = false\ngift_cards = false\n`;
const TOKEN_PRINTER = "print-token";
const TOKEN = secret("pst_conformance_invented::key");
const REASONS = "reasons.log";

// What a stand-in is made to do wrong. `short`: its list is not all of it. `renamed`: a row's id
// goes by another name. `unclear`: a write is taken and answered with nothing that says so.
// `locked-out`: the sign-in is refused.
type Fault = "none" | "short" | "renamed" | "unclear" | "locked-out";
type Site = { url: string; requests: unknown[]; stop: () => void };

type Adapter = {
  script: string;
  site: string; // the address the login's item carries
  start: (fault: Fault) => Site;
  profile: (url: string) => string;
  spec: Record<string, unknown>; // a filing the forwarder accepts, with Georgian where it wants it
  writes: (requests: unknown[]) => unknown[]; // every request that changes something at the forwarder
  renamedWaitsFor?: string; // the phase whose work makes a renamed field a refusal here
};

const order = (shop: string, currency: string, categoryId: number, description?: string) => ({
  shop,
  orderId: "O-1",
  currency,
  lines: [{ title: "item 1", qty: 1, price: 25, categoryId, ...(description ? { description } : {}) }],
  discount: 0,
  tax: 0,
  shipping: 0,
  total: 25,
});

const BOXETTE_ROOM = "BX5555";
const BOXETTE_SESSION = secret("boxette-session-0000");
const BOXETTE_ROW = {
  shipmentId: 4,
  commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
  onlineShop: "shop.example",
  declaredUsd: "10.00",
  isDeclared: true,
  services: [113],
  trCode: null,
  description: "",
  shipmentTypeId: 3,
  isPaid: null,
  isDetainedAtCustoms: false,
  commonStatusDate: null,
  receiveTcountryExpectedDate: null,
};
const { shipmentId: boxetteId, ...BOXETTE_ROW_UNNAMED } = BOXETTE_ROW;
const BOXETTE_FAULTS: Record<Fault, Partial<FakeState>> = {
  none: {},
  short: { listAnswer: {} },
  renamed: { parcels: [{ ...BOXETTE_ROW_UNNAMED, shipmentID: boxetteId }] },
  unclear: { writeAnswer: { status: 502, body: "Bad Gateway" } },
  "locked-out": { loginAnswer: { status: 401, body: JSON.stringify({ error: { code: 1, message: "wrong e-mail or password" } }) } },
};

const CAMEX_ROOM = "CX0000";
const CAMEX_STATE = (): FakeCamex => ({
  username: USER,
  password: PASSWORD,
  parcels: [{ id: 20000001, tab: 6, track: "GB000000001GB", shop: "games.example", amount: "37.2", currency: "GBP", origin: "gb" }],
});
const CAMEX_HELD_TAB = 6;
const CAMEX_FAULTS: Record<Fault, () => Partial<FakeCamex>> = {
  none: () => ({}),
  short: () => ({ counters: { [CAMEX_HELD_TAB]: 2 } }),
  renamed: () => ({
    tabAnswer: { [CAMEX_HELD_TAB]: { status: 200, body: tabPage(CAMEX_STATE(), CAMEX_HELD_TAB).replaceAll("order_id=", "parcel_id=") } },
  }),
  unclear: () => ({ declare: { answer: "", stores: true, hidden: true } }),
  "locked-out": () => ({ password: "another-password" }),
};

const U2G_ROOM = "UG0000";
const U2G_ROW: FakeRow = { packageId: 20000001, tracking: "TBA000000000007", shipperName: "books.example", price: "39.00" };
const { packageId: u2gId, ...U2G_ROW_UNNAMED } = U2G_ROW;
const U2G_FAULTS: Record<Fault, Partial<FakeU2g>> = {
  none: {},
  short: { miscount: 1 },
  renamed: { awaiting: [{ ...U2G_ROW_UNNAMED, packageID: u2gId } as unknown as FakeRow] },
  unclear: { break: { path: `packages/${U2G_NEW_ID}/declare`, applied: true }, noStoredAfter: true },
  "locked-out": { password: "another-password" },
};

// An unclear write's message names the user's next command: the run itself sends nothing again.
const NEXT_COMMAND = /`(list|show|update)\b/;

const isWrite = (r: unknown, signIn: RegExp): boolean => {
  const { method, path, query } = r as { method: string; path?: string; query?: string };
  return method !== "GET" && !signIn.test(path ?? query ?? "");
};

const ADAPTERS: Record<string, Adapter> = {
  boxette: {
    script: "boxette.ts",
    site: "https://profile1.boxette.ge/",
    start: (fault) =>
      startFakeBoxette({
        token: BOXETTE_SESSION,
        roomCode: BOXETTE_ROOM,
        parcels: [structuredClone(BOXETTE_ROW)],
        ...BOXETTE_FAULTS[fault],
      }),
    profile: (url) =>
      `${BASE}\n[forwarders.boxette]\nname = "Boxette"\nlogin = "Test/Boxette"\napi = "${url}"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113, 39, 203, 209]\ninsurance_top_up = true\ncustoms_service = true\n`,
    spec: {
      shipTo: ["Someone", `1 Warehouse Rd ${BOXETTE_ROOM}`, "Wilmington, DE"],
      trackCode: "1Z999AA10000000009",
      orders: [order("shop.example", "USD", 3, KA)],
    },
    writes: (requests) => boxetteWrites(requests as Parameters<typeof boxetteWrites>[0]),
  },
  camex: {
    script: "camex.ts",
    site: "https://camex.ge/",
    start: (fault) => startFakeCamex({ ...CAMEX_STATE(), ...CAMEX_FAULTS[fault]() }),
    profile: (url) => `${BASE}\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["${CAMEX_ROOM}"]\napi = "${url}"\n`,
    spec: {
      shipTo: ["A Reader", `Unit 1 ${CAMEX_ROOM}`, "London", "United Kingdom"],
      trackCode: "GB000000009GB",
      orders: [order("games.example", "GBP", 23, KA)],
    },
    writes: (requests) => requests.filter((r) => isWrite(r, /module=login/)),
  },
  usa2georgia: {
    script: "usa2georgia.ts",
    site: "https://core.usa2georgia.com/",
    start: (fault) => startFakeU2g({ email: USER, password: PASSWORD, awaiting: [structuredClone(U2G_ROW)], ...U2G_FAULTS[fault] }),
    profile: (url) =>
      `${BASE}\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["${U2G_ROOM}"]\napi = "${url}"\n`,
    spec: {
      shipTo: ["A Reader", "1 Warehouse Dr", `${U2G_ROOM} X`, "New Castle, DE 19720", "United States"],
      trackCode: "TBA000000000009",
      orders: [order("books.example", "USD", 4901)],
    },
    writes: (requests) => requests.filter((r) => isWrite(r, /login|auth/)),
  },
};

secret(U2G_TOKEN);

test("every forwarder with a script has an adapter here", () => {
  expect(Object.keys(ADAPTERS).sort()).toEqual(Object.keys(FORWARDER_TABLES).sort());
});

describe.each(Object.entries(ADAPTERS))("%s", (id, adapter) => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
  });

  // The forwarder's command against its stand-in under `fault`, in a home of its own.
  // With `token`, the password manager is read in an access token's session, which logs each
  // read's reason.
  function world(fault: Fault = "none", token = false) {
    const site = adapter.start(fault);
    stops.push(site.stop);

    const dir = tempDir();
    const item = `echo '${passItem({ email: USER, password: PASSWORD, urls: [adapter.site] })}'`;
    fakeBin(dir, "pass-cli", token ? `[ "$1 $2" = "item view" ] && echo "$PROTON_PASS_AGENT_REASON" >> "$HOME/${REASONS}"\n${item}` : item);
    fakeBin(dir, TOKEN_PRINTER, `echo "${TOKEN}"`);
    const profile = adapter.profile(site.url);
    writeFileSync(
      join(dir, "profile.toml"),
      token ? profile.replace(MANAGER_LINE, `${MANAGER_LINE}\ntoken_command = ["${TOKEN_PRINTER}"]`) : profile,
    );
    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 an invoice");
    writeFileSync(join(dir, "spec.json"), JSON.stringify({ ...adapter.spec, invoice: join(dir, "invoice.pdf") }));
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${site.url}nbg` };

    // CONFORMANCE_WHY=1 prints how each run ended, so a refusal is seen to be the one meant.
    const run = async (...args: string[]) => {
      const ran = await runScript(adapter.script, args, env);
      if (process.env.CONFORMANCE_WHY) {
        console.log(
          `${id} ${args[0]} [${fault}] exit ${ran.code}: ${(ran.err || ran.out).trim().split("\n").at(-1)?.replaceAll(dir, "<dir>")}`,
        );
      }

      return ran;
    };

    return {
      run,
      create: (...flags: string[]) => run("create", join(dir, "spec.json"), ...flags),
      writes: () => adapter.writes(site.requests),
      reasons: (): string[] => readFileSync(join(dir, REASONS), "utf8").trim().split("\n"),
      ledger: (): Record<string, unknown>[] => {
        const path = ledgerFile(dir);
        const text = existsSync(path) ? readFileSync(path, "utf8") : "";
        return text
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      },
    };
  }

  test("its list is printed when the forwarder gives all of it", async () => {
    const ran = await world().run("list");

    expect([ran.code, ran.err]).toEqual([0, ""]);
    expect(ran.out.trim()).not.toBe("");
  });

  test("under an access token, its sign-in is logged with a reason that names it as its table does", async () => {
    const w = world("none", true);
    const ran = await w.run("list");

    expect([ran.code, ran.err]).toEqual([0, ""]);
    expect([...new Set(w.reasons())]).toEqual([`amanati: sign in to ${FORWARDER_TABLES[id]!.name}`]);
  });

  test("a list that is not all of it is refused: nothing of it is printed", async () => {
    const ran = await world("short").run("list");

    expect(ran.code).not.toBe(0);
    expect(ran.out).toBe("");
    expect(ran.err.trim()).not.toBe("");
  });

  const renamed = adapter.renamedWaitsFor ? test.failing : test;
  renamed(
    `a row whose id goes by another name is refused${adapter.renamedWaitsFor ? ` (waits for ${adapter.renamedWaitsFor})` : ""}`,
    async () => {
      const ran = await world("renamed").run("list");

      expect(ran.code).not.toBe(0);
      expect(ran.out).toBe("");
      expect(ran.err.trim()).not.toBe("");
    },
  );

  test("a dry run sends nothing and records nothing", async () => {
    const w = world();
    const ran = await w.create();

    expect([ran.code, ran.err]).toEqual([0, ""]);
    expect(w.writes()).toEqual([]);
    expect(w.ledger()).toEqual([]);
  });

  test("--yes sends the filing and records one ledger entry, the forwarder's own", async () => {
    const w = world();
    const ran = await w.create("--yes");

    expect([ran.code, ran.err]).toEqual([0, ""]);
    expect(w.writes().length).toBeGreaterThan(0);
    expect(w.ledger()).toHaveLength(1);
    expect(w.ledger()[0]).toMatchObject({ forwarder: id, event: "create" });
    // A filing is stamped to the second, as the ledger has held each since its first.
    expect(w.ledger()[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(w.ledger()[0]?.lines).toHaveLength(1);
  });

  test("an unclear write is not sent again: the run stops, says it may have gone through, and records nothing", async () => {
    const clear = world();
    await clear.create("--yes");
    const w = world("unclear");
    const ran = await w.create("--yes");

    expect(ran.code).not.toBe(0);
    expect(ran.err).toMatch(NEXT_COMMAND);
    expect(w.writes().length).toBeLessThanOrEqual(clear.writes().length);
    expect(new Set(w.writes().map((r) => JSON.stringify(r))).size).toBe(w.writes().length);
    expect(w.ledger()).toEqual([]);
  });

  // runScript fails a run that prints a registered secret: the password, a session's token.
  test("no run prints a secret, a refused sign-in included", async () => {
    const ran = await world("locked-out").run("list");

    expect(ran.code).not.toBe(0);
    expect(ran.out).toBe("");
    expect(`${ran.out}${ran.err}`).not.toContain(PASSWORD);
  });
});
