// ledger.ts end to end: dismiss on a profile whatever its forwarders, and check against every
// forwarder's live list, on loopback stand-ins with a sealed HOME.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startFakeBoxette } from "./fake-boxette.ts";
import { startFakeCamex, type FakeParcel } from "./fake-camex.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");
const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const BASE = '[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n';
const camexTable = (url: string): string =>
  `\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]\napi = "${url}"\n`;
const NO_FORWARDER = "the profile has no forwarder with a list to read: nothing to check the ledger against";

const stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((s) => s());
});

// A profile written by `toml` given the stand-ins' addresses; one pass-cli item answers both logins.
function setup(
  toml: (urls: { camex: string; boxette: string }) => string,
  camexParcels: FakeParcel[] = [],
  boxetteParcels: Record<string, unknown>[] = [],
) {
  const camex = startFakeCamex({ username: USER, password: PASSWORD, parcels: camexParcels });
  const boxette = startFakeBoxette({ token: "t", roomCode: "BX5555", parcels: boxetteParcels });
  stops.push(camex.stop, boxette.stop);

  const dir = tempDir();
  fakeBin(
    dir,
    "pass-cli",
    `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://camex.ge/", "https://profile1.boxette.ge/"] })}'`,
  );
  writeFileSync(join(dir, "profile.toml"), toml({ camex: camex.url, boxette: boxette.url }));
  const env = {
    PATH: `${dir}:/bin:/usr/bin`,
    HOME: dir,
    AMANATI_PROFILE: join(dir, "profile.toml"),
    AMANATI_NBG_URL: "http://127.0.0.1:1/nbg",
  };

  const ledger = (): Record<string, unknown>[] => {
    const path = ledgerFile(dir);
    return existsSync(path)
      ? readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  };
  const write = (entries: object[]): void => writeFileSync(ledgerFile(dir), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);

  const rates = { AMANATI_NBG_URL: `${camex.url}nbg` };
  return {
    dir,
    ledger,
    write,
    rates,
    run: (script: string, args: string[], more: Record<string, string> = {}) => runScript(script, args, { ...env, ...more }),
  };
}

const camexOnly = (urls: { camex: string }): string => BASE + camexTable(urls.camex);
const both = (urls: { camex: string; boxette: string }): string =>
  readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${urls.boxette}"`) + camexTable(urls.camex);

const camexEntry = (parcel: number, trackCode: string, declared: number) => ({
  at: "2026-11-20T10:00:00Z",
  forwarder: "camex",
  parcel,
  event: "create",
  trackCode,
  currency: "EUR",
  declared,
  lines: [{ key: `books.example #${parcel} /1`, title: "A book", qty: 1, paid: declared, declared, categoryId: 8 }],
});

describe("ledger.ts dismiss", () => {
  // Before 5.0.0 a bare id was Boxette's, whatever the profile held (D8 of the v5 plan).
  test("a bare parcel id is the one forwarder's, on a profile that has one", async () => {
    const t = setup(camexOnly);
    expect((await t.run("ledger.ts", ["dismiss", "2000000", "--reason", "r", "--yes"])).code).toBe(0);
    expect(t.ledger()).toEqual([expect.objectContaining({ event: "not-filed", forwarder: "camex", parcel: 2000000 })]);
  });

  test("a Camex-only profile dismisses a parcel, an order and a sender; without --yes nothing is appended", async () => {
    const t = setup(camexOnly);
    const dry = await t.run("ledger.ts", ["dismiss", "shop.example #2000000", "--reason", "ships elsewhere"]);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("not appended: run again with --yes");
    expect(t.ledger()).toEqual([]);

    for (const target of ["camex:2000000", "shop.example #1000000", "receipts.digital.test"]) {
      const r = await t.run("ledger.ts", ["dismiss", target, "--reason", "never filed here", "--yes"]);
      expect([r.code, r.err]).toEqual([0, ""]);
    }

    expect(t.ledger()).toEqual([
      expect.objectContaining({ event: "not-filed", forwarder: "camex", parcel: 2000000, reason: "never filed here" }),
      expect.objectContaining({ event: "not-filed", order: "shop.example #1000000", reason: "never filed here" }),
      expect.objectContaining({ event: "not-filed", shop: "receipts.digital.test", reason: "never filed here" }),
    ]);
  });

  // boxette.ts's dismiss and ledger, there before 4.5.0, are refused with ledger.ts's, which need no Boxette.
  test("boxette.ts dismiss and ledger are refused with their replacement, and nothing is recorded", async () => {
    const t = setup(camexOnly);
    const r = await t.run("boxette.ts", ["dismiss", "camex:2000000", "--reason", "r", "--yes"]);
    expect([r.code, r.out, r.err]).toEqual([1, "", "boxette: dismiss is now ledger.ts dismiss\n"]);
    expect(await t.run("boxette.ts", ["ledger"])).toEqual({ code: 1, out: "", err: "boxette: ledger is now ledger.ts check\n" });
    expect(t.ledger()).toEqual([]);
  });

  test("a profile with no forwarder dismisses an order", async () => {
    const t = setup(() => BASE);
    const r = await t.run("ledger.ts", ["dismiss", "shop.example #1000000", "--reason", "a gift", "--yes"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(t.ledger()).toEqual([expect.objectContaining({ event: "not-filed", order: "shop.example #1000000", reason: "a gift" })]);
  });
});

describe("ledger.ts check", () => {
  test("Camex: a verdict, a real mismatch, a gap, and an entry its list no longer shows counted apart", async () => {
    const t = setup(camexOnly, [
      { id: 1000000, tab: 2, track: "LA000000001NL", shop: "books.example", amount: "39", flight: "DE 14.11.2026" },
      { id: 2000000, tab: 2, track: "LA000000002NL", shop: "books.example", amount: "45", flight: "DE 14.11.2026" },
      { id: 3000000, tab: 6, track: "LA000000003NL", shop: "games.example", amount: "", state: "needs-to-declared", freight: "" },
    ]);
    t.write([
      camexEntry(1000000, "LA000000001NL", 3900),
      camexEntry(2000000, "LA000000002NL", 3900),
      camexEntry(9000000, "LA000000009NL", 3900),
    ]);

    const r = await t.run("ledger.ts", ["check"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out.trim().split("\n")).toEqual([
      "1 entry matches Camex; 1 entry does not; 1 live parcel has no order on record; 1 older entry Camex no longer lists",
      "2000000  LA000000002NL  €39.00  books.example #2000000 /1",
      "  MISMATCH: parcel 2000000 is declared at €45.00 on Camex",
      "parcel 3000000 (games.example): no order on record — `camex.ts ledger-add` its lines, or `ledger.ts dismiss camex:3000000 --reason …`",
    ]);
    expect(r.out).not.toContain("MISMATCH: parcel 9000000");
  });

  test("two older entries are counted in the plural", async () => {
    const t = setup(camexOnly);
    t.write([camexEntry(8000000, "LA000000008NL", 3900), camexEntry(9000000, "LA000000009NL", 3900)]);
    expect((await t.run("ledger.ts", ["check"])).out.trim()).toBe("0 entries match Camex; 2 older entries Camex no longer lists");
  });

  test("Boxette and Camex both configured: both verdicts, Boxette's in boxette.ts ledger's wording", async () => {
    const t = setup(
      both,
      [{ id: 1000000, tab: 2, track: "LA000000001NL", shop: "books.example", amount: "39", flight: "DE 14.11.2026" }],
      [
        {
          shipmentId: 7,
          commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
          onlineShop: "a.com",
          declaredUsd: "20.00",
          isDeclared: true,
          services: [113, 209],
          trCode: null,
          description: "",
          shipmentTypeId: 3,
          isPaid: null,
          isDetainedAtCustoms: false,
          commonStatusDate: null,
          receiveTcountryExpectedDate: null,
        },
      ],
    );
    const boxetteEntry = {
      at: "2026-11-17T10:00:00Z",
      forwarder: "boxette",
      parcel: 7,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 2000,
      lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared: 2000 }],
    };
    t.write([boxetteEntry, camexEntry(1000000, "LA000000001NL", 3900)]);

    const r = await t.run("ledger.ts", ["check"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out.trim().split("\n")).toEqual(["1 entry matches Boxette", "1 entry matches Camex"]);
  });

  // Boxette keeps some totals a cent short of what it was sent (seen on three parcels,
  // 10-12-2026). That, and only that, is no mismatch, and only at Boxette.
  test("a Boxette total kept a cent short of the one sent matches; any other difference, and a cent at Camex, do not", async () => {
    const listed = (shipmentId: number, declaredUsd: number) => ({
      shipmentId,
      commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
      onlineShop: "a.com",
      declaredUsd,
      isDeclared: true,
      services: [113, 209],
      trCode: null,
      description: "",
      shipmentTypeId: 3,
      isPaid: null,
      isDetainedAtCustoms: false,
      commonStatusDate: null,
      receiveTcountryExpectedDate: null,
    });
    const sent = (parcel: number, declared: number) => ({
      at: "2026-11-17T10:00:00Z",
      forwarder: "boxette",
      parcel,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared,
      lines: [{ key: `a.com #${parcel} /1`, title: "x", qty: 1, paid: declared, declared }],
    });
    const t = setup(
      both,
      [{ id: 1000000, tab: 2, track: "LA000000001NL", shop: "books.example", amount: "39", flight: "DE 14.11.2026" }],
      [listed(7, 36.9), listed(8, 36.89), listed(9, 36.91), listed(10, 17.98)],
    );
    t.write([sent(7, 3691), sent(8, 3691), sent(9, 3690), sent(10, 1799), camexEntry(1000000, "LA000000001NL", 3901)]);

    const r = await t.run("ledger.ts", ["check"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out.trim().split("\n")).toEqual([
      "2 entries match Boxette; 2 entries do not",
      "8  -  $36.91  a.com #8 /1",
      "  MISMATCH: parcel 8 is declared at $36.89 on Boxette",
      "9  -  $36.90  a.com #9 /1",
      "  MISMATCH: parcel 9 is declared at $36.91 on Boxette",
      "0 entries match Camex; 1 entry does not",
      "1000000  LA000000001NL  €39.01  books.example #1000000 /1",
      "  MISMATCH: parcel 1000000 is declared at €39.00 on Camex",
    ]);
  });

  test("with no forwarder: one line, exit 0", async () => {
    const t = setup(() => BASE);
    const r = await t.run("ledger.ts", ["check"]);
    expect([r.code, r.out.trim(), r.err]).toEqual([0, NO_FORWARDER, ""]);
  });
});

test("an unknown verb prints usage naming both", async () => {
  const t = setup(camexOnly);
  const r = await t.run("ledger.ts", ["list"]);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("usage: ledger.ts check | dismiss <target>");
});

test("an entry edited out of shape stops the check in one line that names its line, with no stack", async () => {
  const t = setup(camexOnly);
  t.write([camexEntry(1000000, "LA000000001NL", 3900), { ...camexEntry(2000000, "LA000000002NL", 3900), lines: "books.example #1 /1" }]);

  const r = await t.run("ledger.ts", ["check"]);

  expect(r.code).not.toBe(0);
  expect(r.out).toBe("");
  expect(r.err.trim()).toBe(
    `ledger: ledger ${ledgerFile(t.dir)}: line 2 is not a ledger entry (lines must be a list) — fix or remove it by hand`,
  );
});

// The orders whose mail is gone or was never recognised: status waits on them by the user's word.
describe("ledger.ts wait", () => {
  const listOf = (dir: string): string => join(dirname(ledgerFile(dir)), "waiting.json");
  const orders = (path: string): string[] =>
    existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).unfiled.map((o: { order: string }) => o.order) : [];
  const searched = (dir: string, unfiled: object[]): void =>
    writeFileSync(listOf(dir), JSON.stringify({ at: new Date().toISOString(), unfiled }));
  const mailed = {
    order: "mail.shop.example #AB1001",
    from: "o@mail.shop.example",
    fromName: "",
    subject: "Thank you",
    date: "2026-11-10T10:00:00Z",
    account: "mail",
  };

  test("an order named by hand is listed beside the ledger, and by status at once", async () => {
    const t = setup(both);
    searched(t.dir, [mailed]);
    const r = await t.run("ledger.ts", ["wait", "Brandname.example #5150"]);
    expect([r.code, r.err, r.out]).toEqual([0, "", "status waits on brandname.example #5150 until it is filed or dismissed\n"]);
    expect(orders(listOf(t.dir))).toEqual([mailed.order, "brandname.example #5150"]);
    const status = await t.run("status.ts", [], t.rates);
    expect([status.code, status.err]).toEqual([0, ""]);
    expect(status.out).toContain(
      'brandname.example #5150: not shipped yet — "added by hand": file it when it ships, or `ledger.ts dismiss "brandname.example #5150" --reason …`',
    );
    expect(status.out).toContain("shop.example #AB1001: not shipped yet (mail of 10 Nov)");

    // The search's own time stays, and the page status wrote is written anew.
    const page = (): string => readFileSync(join(t.dir, ".cache", "amanati", "dashboard", "dashboard.json"), "utf8");
    const { at } = JSON.parse(readFileSync(listOf(t.dir), "utf8"));
    expect(page()).not.toContain("#AB1002");
    expect((await t.run("ledger.ts", ["wait", "shop.example #AB1002"], t.rates)).code).toBe(0);
    expect(page()).toContain("#AB1002");
    expect(at).toEqual(expect.any(String));
    expect(JSON.parse(readFileSync(listOf(t.dir), "utf8")).at).toBe(at);
  });

  test("--name says what an order is, for the dashboard: on a new one, on one a mail raised, and again to correct it", async () => {
    const t = setup(both);
    searched(t.dir, [mailed]);
    const names = (): unknown[] =>
      JSON.parse(readFileSync(listOf(t.dir), "utf8")).unfiled.map((o: object) => [o].map((x) => (x as { name?: string }).name)[0]);
    const say = async (target: string, name: string): Promise<string> => {
      const r = await t.run("ledger.ts", ["wait", target, "--name", name], t.rates);
      expect([r.code, r.err]).toEqual([0, ""]);
      return r.out;
    };
    expect(await say("brandname.example #5150", "Two zines")).toBe(
      'status waits on brandname.example #5150 until it is filed or dismissed, as "Two zines"\n',
    );
    // The shop's own site names the order its mail host raised.
    expect(await say("shop.example #AB1001", " Brass  lamp ")).toBe('status waits on shop.example #AB1001 already, as "Brass lamp"\n');
    expect(names()).toEqual(["Brass lamp", "Two zines"]);
    expect((await t.run("status.ts", [], t.rates)).code).toBe(0);
    await say("shop.example #AB1001", "Desk lamp");
    expect(names()).toEqual(["Desk lamp", "Two zines"]);
    // Naming alone writes the page anew where there is one.
    expect(readFileSync(join(t.dir, ".cache", "amanati", "dashboard", "dashboard.json"), "utf8")).toContain('"name":"Desk lamp"');

    const blank = await t.run("ledger.ts", ["wait", "shop.example #AB1001", "--name", " "]);
    expect([blank.code, blank.err]).toEqual([1, "ledger: --name needs a few words that say what the order is\n"]);
    expect(names()).toEqual(["Desk lamp", "Two zines"]);
  });

  test("a list whose order has a name that is no text is not read, and not written over", async () => {
    const t = setup(both);
    searched(t.dir, [{ ...mailed, name: 7 }]);
    const r = await t.run("ledger.ts", ["wait", "shop.example #AB1002"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("cannot be read as the orders status waits on");
  });

  test("with no mail searched yet, status shows it and still says that mail never was", async () => {
    const t = setup(both);
    expect((await t.run("ledger.ts", ["wait", "shop.example #AB1001"])).code).toBe(0);
    const status = await t.run("status.ts", [], t.rates);
    expect(status.out).toContain("shop.example #AB1001: not shipped yet — ");
    expect(status.out).toContain("mail never searched");
  });

  // A review, 25-12-2026: ten at once each said it was listed, and seven to ten were.
  test("several at once are all listed, and no lock is left", async () => {
    const t = setup(both);
    const targets = Array.from({ length: 8 }, (_, n) => `shop.example #AB100${n}`);
    const ran = await Promise.all(targets.map((target) => t.run("ledger.ts", ["wait", target])));
    expect(ran.map((r) => r.code)).toEqual(targets.map(() => 0));
    expect(orders(listOf(t.dir)).toSorted()).toEqual(targets);
    expect(existsSync(`${listOf(t.dir)}.lock`)).toBe(false);
  });

  test("a lock that a run cut off left behind is named, and nothing is written", async () => {
    const t = setup(both);
    writeFileSync(`${listOf(t.dir)}.lock`, "");
    const r = await t.run("ledger.ts", ["wait", "shop.example #AB1001"]);
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err).toBe(`ledger: waiting.json is being written by another run; if none is running, delete ${listOf(t.dir)}.lock\n`);
    expect(existsSync(listOf(t.dir))).toBe(false);
  }, 15_000);

  test("one waited on already is said so and not listed twice, whichever host of the shop is named", async () => {
    const t = setup(both);
    searched(t.dir, [mailed]);
    const r = await t.run("ledger.ts", ["wait", "shop.example #AB1001"]);
    expect([r.code, r.out]).toEqual([0, "status waits on shop.example #AB1001 already\n"]);
    expect(orders(listOf(t.dir))).toEqual([mailed.order]);
  });

  test("a list that cannot be read stops it, and is left as it was", async () => {
    const t = setup(both);
    writeFileSync(listOf(t.dir), "{");
    const r = await t.run("ledger.ts", ["wait", "shop.example #AB1001"]);
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err).toContain("cannot be read as the orders status waits on: mend it, or delete it to start the list again");
    expect(readFileSync(listOf(t.dir), "utf8")).toBe("{");
  });

  test("an order filed or dismissed, one under a mail relay, and what is no order are refused, and nothing is listed", async () => {
    const t = setup(both);
    t.write([camexEntry(2000000, "TRACK1", 100), { at: "x", event: "not-filed", order: "shop.example #AB1001", reason: "a gift" }]);
    const refusals: [string, string][] = [
      ["books.example #2000000", "books.example #2000000 is filed or dismissed already"],
      ["shop.example #AB1001", "shop.example #AB1001 is filed or dismissed already"],
      ["squarespace.info #5150", "squarespace.info sends mail for many shops"],
      ["myshopify.com #5150", "myshopify.com is shared by many shops"],
      ["shop.example #abc", "wait takes an order"],
      ["shop.example #AB 1001", "wait takes an order"],
      ["shop #AB1001", "wait takes an order"],
      ["shop.example AB1001", "wait takes an order"],
      ["shop.example #AB1002 #AB1003", "wait takes an order"],
    ];
    for (const [target, why] of refusals) {
      const r = await t.run("ledger.ts", ["wait", target]);
      expect([target, r.code, r.out]).toEqual([target, 1, ""]);
      expect(r.err).toContain(why);
    }

    expect(existsSync(listOf(t.dir))).toBe(false);
  });

  test("a profile with no mailbox is told why nothing would show it", async () => {
    const t = setup(camexOnly);
    const r = await t.run("ledger.ts", ["wait", "shop.example #AB1001"]);
    expect([r.code, r.err]).toEqual([
      1,
      "ledger: status lists waiting orders only with a mailbox set up: `setup.ts add mailbox <address>` adds one\n",
    ]);
    expect(existsSync(listOf(t.dir))).toBe(false);
  });
});
