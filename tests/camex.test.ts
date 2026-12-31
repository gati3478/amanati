// Offline tests for Camex's read side: camex-rules.ts on pages in the site's markup
// (tests/fake-camex.ts says which shapes were captured live), camex-client.ts against the stand-in
// on loopback in the sealed harness, its profile table, and NBG's rates.

import { afterEach, describe, expect, test } from "bun:test";
import { camexView, parseTab, TABS, type CamexParcel } from "../plugin/skills/amanati/scripts/forwarders/camex/camex-rules.ts";
import { nbgRates, parseNbgRates } from "../plugin/skills/amanati/scripts/core/nbg.ts";
import { lanes } from "../plugin/skills/amanati/scripts/dashboard/flights.ts";
import { camexOpener, camexSource, sourcesFor } from "../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import type { Camex } from "../plugin/skills/amanati/scripts/forwarders/camex/camex-client.ts";
import { camexSession, OLD_INVOICE, startFakeCamex, tabPage, type FakeCamex, type FakeParcel } from "./fake-camex.ts";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const site = (parcels: FakeParcel[], over: Partial<FakeCamex> = {}): FakeCamex => ({
  username: USER,
  password: PASSWORD,
  parcels,
  ...over,
});
const read = (parcels: FakeParcel[], tab: number, over: Partial<FakeCamex> = {}): CamexParcel[] =>
  parseTab(tabPage(site(parcels, over), tab), tab);

describe("a tab's parcels", () => {
  test("a row: id, track code, shop, amount in its currency, freight, its flight and the flight's day", () => {
    expect(
      read(
        [
          {
            id: 20000001,
            tab: 2,
            track: "LA000000001NL",
            shop: "books.example",
            amount: "39",
            currency: "EUR",
            freight: "36.53 ₾",
            flight: "DE 14.11.2026",
          },
        ],
        2,
      ),
    ).toEqual([
      {
        id: 20000001,
        stage: "transit",
        track: "LA000000001NL",
        shop: "books.example",
        declared: 3900,
        currency: "EUR",
        state: "paid",
        billed: true,
        flight: "DE 14.11.2026",
        origin: "eu",
        day: "2026-11-14",
        estimate: null,
      },
    ]);
  });

  test("each tab is its stage", () => {
    expect(TABS.map(({ tab }) => [tab, read([{ id: 20000001, tab }], tab)[0]!.stage])).toEqual([
      [6, "expected"],
      [1, "warehouse"],
      [2, "transit"],
      [3, "arrived"],
      [7, "delivered"],
    ]);
  });

  test("amounts: one decimal, two, none; an empty or zero amount is no declaration", () => {
    const declared = (amount: string) => read([{ id: 20000001, tab: 2, amount }], 2)[0]!.declared;
    expect(["37.2", "44.99", "95", "", "0"].map(declared)).toEqual([3720, 4499, 9500, null, null]);
  });

  test("several flights, several parcels each, in the page's order; a London flight carries no day", () => {
    const rows = read(
      [
        { id: 20000001, tab: 2, flight: "LON-TB000", origin: "gb", currency: "GBP" },
        { id: 20000002, tab: 2, flight: "LON-TB000", origin: "gb", currency: "GBP" },
        { id: 20000003, tab: 2, flight: "DE 07.11.2026" },
      ],
      2,
    );
    expect(rows.map((r) => [r.id, r.flight, r.day, r.currency])).toEqual([
      [20000001, "LON-TB000", null, "GBP"],
      [20000002, "LON-TB000", null, "GBP"],
      [20000003, "DE 07.11.2026", "2026-11-07", "EUR"],
    ]);
  });

  // The history prints "(44.99 )": the flight's origin says which money it was.
  test("the history: no printed currency, so the flight's origin gives it; the day is the hand-over's; the flight's name ends before its note", () => {
    const rows = read(
      [
        { id: 20000001, tab: 7, currency: "", origin: "gb", flight: "LON-TB000", handedOver: "Nov 3, 2026" },
        { id: 20000002, tab: 7, currency: "", origin: "eu", flight: "DE 29.08.2026", handedOver: "Sep 8, 2026" },
        { id: 20000003, tab: 7, currency: "", origin: "tr", flight: "IST 1", handedOver: "" },
      ],
      7,
    );
    expect(rows.map((r) => [r.flight, r.currency, r.declared, r.day])).toEqual([
      ["LON-TB000", "GBP", 3900, "2026-11-03"],
      ["DE 29.08.2026", "EUR", 3900, "2026-09-08"],
      ["IST 1", null, null, null],
    ]);
  });

  test("the history: Germany's and Greece's flights are in euros too; a month it does not know dates nothing", () => {
    const rows = read(
      [
        { id: 20000001, tab: 7, currency: "", origin: "de", flight: "DE 29.08.2026", handedOver: "Dec 31, 2026" },
        { id: 20000002, tab: 7, currency: "", origin: "gr", flight: "ATH 1", handedOver: "Sept 8, 2026" },
        { id: 20000003, tab: 7, currency: "", origin: "gr", flight: "ATH 1", handedOver: "Okt 8, 2026" },
      ],
      7,
    );
    expect(rows.map((r) => [r.currency, r.declared, r.day])).toEqual([
      ["EUR", 3900, "2026-12-31"],
      ["EUR", 3900, null],
      ["EUR", 3900, null],
    ]);
  });

  test("a currency this skill does not hold leaves the parcel listed without a value", () => {
    expect(read([{ id: 20000001, tab: 2, currency: "TRY" }], 2)[0]).toMatchObject({ id: 20000001, currency: null, declared: null });
  });

  // A flight's day is when it left, so it dates a parcel only once the parcel is on it.
  test("a parcel still waiting carries no day, whatever its box is called", () => {
    expect([6, 1, 2, 3].map((tab) => read([{ id: 20000001, tab, flight: "DE 14.11.2026" }], tab)[0]!.day)).toEqual([
      null,
      null,
      "2026-11-14",
      "2026-11-14",
    ]);
  });

  // The history's headings in the shapes read 23-12-2026 under lang=en ("Lon-TB 300" spaced, as some are), and the Georgian one captured 19-11-2026 (the stand-in's default).
  test("a flight's heading may give the day Camex expects it in Tbilisi, in English or Georgian; the flight's name and day are read as before", () => {
    const rows = read(
      [
        {
          id: 20000001,
          tab: 7,
          currency: "",
          origin: "gb",
          flight: "Lon-TB 300",
          note: "(Estimated date 30/11/26)",
          handedOver: "Dec 2, 2026",
        },
        {
          id: 20000002,
          tab: 7,
          currency: "",
          origin: "eu",
          flight: "DE 01.11.2026",
          note: "(Estimated date 13/11/26)",
          handedOver: "Nov 16, 2026",
        },
        { id: 20000003, tab: 7, currency: "", origin: "eu", flight: "DE 05.12.2026", note: "", handedOver: "Dec 9, 2026" },
        { id: 20000004, tab: 7, currency: "", origin: "gb", flight: "LON-TB000", handedOver: "Jan 6, 2026" },
      ],
      7,
    );
    expect(rows.map((r) => [r.flight, r.estimate, r.day])).toEqual([
      ["Lon-TB 300", "2026-11-30", "2026-12-02"],
      ["DE 01.11.2026", "2026-11-13", "2026-11-16"],
      ["DE 05.12.2026", null, "2026-12-09"],
      ["LON-TB000", "2026-01-04", "2026-01-06"],
    ]);
  });

  test("in the air, the estimate is read wherever the heading prints it, before the pick-up office link or after it", () => {
    const rows = read(
      [
        { id: 20000001, tab: 2, flight: "LON-TB356", origin: "gb", currency: "GBP", note: "(Estimated date 05/01/27)" },
        {
          id: 20000002,
          tab: 2,
          flight: "LON-TB357",
          origin: "gb",
          currency: "GBP",
          note: "(Estimated date 09/01/27)",
          noteAfterLink: true,
        },
        { id: 20000003, tab: 2, flight: "DE 19.12.2026" },
      ],
      2,
    );
    expect(rows.map((r) => [r.flight, r.day, r.estimate])).toEqual([
      ["LON-TB356", null, "2027-01-05"],
      ["LON-TB357", null, "2027-01-09"],
      ["DE 19.12.2026", "2026-12-19", null],
    ]);
  });

  test("no estimate: a day that does not exist, one not written dd/mm/yy, or another note", () => {
    const notes = [
      "(Estimated date 31/02/27)",
      "(Estimated date 00/01/27)",
      "(Estimated date 05/13/27)",
      "(Estimated date 5/1/27)",
      "(Estimated date 05/01/2027)",
      "(Departed 05/01/27)",
    ];
    const rows = read(
      notes.map((note, n) => ({ id: 20000001 + n, tab: 2, flight: `LON-TB${360 + n}`, origin: "gb", currency: "GBP", note })),
      2,
    );
    expect(rows.map((r) => r.estimate)).toEqual(notes.map(() => null));
  });

  test("a shop's name is read as text: PHP's apostrophe, an ampersand, doubled spaces", () => {
    expect(read([{ id: 20000001, tab: 2, shop: "Smith&#039;s  &amp; Sons" }], 2)[0]!.shop).toBe("Smith's & Sons");
  });

  test("a link written with &amp; is still the parcel's link", () => {
    const page = tabPage(site([{ id: 20000001, tab: 2 }]), 2).replace("module=tracking&order_id", "module=tracking&amp;order_id");
    expect(parseTab(page, 2)[0]!.id).toBe(20000001);
  });

  test("an empty tab is no parcels", () => {
    expect(read([{ id: 20000001, tab: 2 }], 1)).toEqual([]);
  });

  // Seen 20-11-2026, after a declaration sent before the parcel reached Camex: a box of its own
  // naming no origin, a row of no class, the id only in the declaration link.
  test("a parcel declared before Camex received it: id from its declaration link, declared, no origin, flight or freight", () => {
    const rows = read(
      [
        { id: 5000000, tab: 6, pre: true, track: "GN000000001GB", shop: "games.example", amount: "44.99", currency: "GBP" },
        { id: 20000001, tab: 6, flight: "LON-TB000", origin: "gb", currency: "GBP" },
      ],
      6,
    );
    expect(rows).toEqual([
      {
        id: 5000000,
        stage: "expected",
        track: "GN000000001GB",
        shop: "games.example",
        declared: 4499,
        currency: "GBP",
        state: "pre-declared",
        billed: false,
        flight: "",
        origin: "",
        day: null,
        estimate: null,
      },
      {
        id: 20000001,
        stage: "expected",
        track: "UK0000000001",
        shop: "shop.example",
        declared: 3900,
        currency: "GBP",
        state: "paid",
        billed: true,
        flight: "LON-TB000",
        origin: "gb",
        day: null,
        estimate: null,
      },
    ]);
    expect(camexView(rows[0]!)).toMatchObject({ notDeclared: false, freightPaid: null, origin: "" });
  });
});

describe("a tab that does not read whole is refused, never returned short", () => {
  const page = (
    over: Partial<FakeCamex> = {},
    parcels: FakeParcel[] = [
      { id: 20000001, tab: 2 },
      { id: 20000002, tab: 2 },
    ],
  ) => tabPage(site(parcels, over), 2);

  test("the tab's own counter disagrees with the rows read", () => {
    expect(() => parseTab(page({ counters: { 2: 3 } }), 2)).toThrow(
      /tab 2 did not read as expected \(its counter says 3, 2 parcels read\)/,
    );
  });

  test("a tracking link outside a row the parser knows", () => {
    const stray = page().replace('<div class="item paid">', '<div class="item-new paid">');
    expect(() => parseTab(stray, 2)).toThrow(/2 tracking links, 1 parcels read/);
  });

  test("a row of an unknown class; a row without its link, or its shop cell; an amount that is no number", () => {
    expect(() => parseTab(page({}, [{ id: 20000001, tab: 2, state: "on-hold" }]), 2)).toThrow(/a parcel row of class "on-hold"/);
    expect(() => parseTab(page().replace("module=tracking&order_id=20000001", "module=track&order=20000001"), 2)).toThrow(
      /a parcel without its tracking link/,
    );
    expect(() => parseTab(page().replace("shop.example (39 EUR)", "shop.example"), 2)).toThrow(
      /parcel 20000001 without its shop and amount/,
    );
    expect(() => parseTab(page({}, [{ id: 20000001, tab: 2, amount: "1.234" }]), 2)).toThrow(/an amount printed as "1.234"/);
  });

  test("a page that is not the signed-in profile; a tab that is no parcel tab; a stage tab without its counter", () => {
    expect(() => parseTab("<html><form action='?module=login'></form></html>", 2)).toThrow(/tab 2 is not a signed-in profile page/);
    expect(() => parseTab(page(), 8)).toThrow(/tab 8 did not read as expected \(not a parcel tab\)/);
    expect(() => parseTab(page().replace('t=2"><span>On the way</span>', 't=2"><b>On the way</b>'), 2)).toThrow(/no counter on its tab/);
    // Its own counter, never a neighbour's: tab 2's is gone, tab 3's and a tab 22's are there.
    const neighbours = page({ counters: { 3: 2 } }).replace('t=2"><span>On the way</span>', 't=22"><span>On the way</span>');
    expect(() => parseTab(neighbours, 2)).toThrow(/no counter on its tab/);
    expect(() => parseTab(page().replace('<span class="num">2</span>', '<span class="other">2</span>'), 2)).toThrow(
      /no counter on its tab/,
    );
    expect(() => parseTab(page().replace('&t=2"><span>On the way</span>', '&limit=2"><span>On the way</span>'), 2)).toThrow(
      /no counter on its tab/,
    );
  });

  test("a pre-declared row: without its declaration link, or its shop cell; of a class; outside tab 6", () => {
    const pre = (parcels: FakeParcel[], tab = 6) => tabPage(site(parcels), tab);
    const one: FakeParcel[] = [{ id: 5000000, tab: 6, pre: true }];
    expect(() => parseTab(pre(one).replace('id="declare" data-id="5000000"', 'id="declare"'), 6)).toThrow(
      /a parcel declared in advance without its declaration link/,
    );
    expect(() => parseTab(pre(one).replace("shop.example (39 EUR)", "shop.example"), 6)).toThrow(
      /parcel 5000000 without its track code, shop and amount/,
    );
    expect(() =>
      parseTab(
        pre([{ id: 5000000, tab: 6, pre: true }]).replace(
          '<div class="item ">\n                <div class="check-box">',
          '<div class="item paid">\n                <div class="check-box">',
        ),
        6,
      ),
    ).toThrow(/a parcel row of class "paid" among parcels declared in advance/);
    expect(() => parseTab(pre([{ id: 5000000, tab: 1, pre: true }], 1), 1)).toThrow(
      /tab 1 did not read as expected \(parcels declared in advance\)/,
    );
  });

  // Seen 21-11-2026: the first parcel declared in advance, received under a new id.
  test("a received row that kept its advance shape: the id from its declaration link, the track code as text", () => {
    const parcels: FakeParcel[] = [
      { id: 20000002, tab: 1, wasPre: true, state: "to-be-paid", track: "UK0000000002", amount: "44.99", currency: "EUR" },
      { id: 20000001, tab: 1 },
    ];
    const [p, q] = read(parcels, 1);
    expect([p!.id, p!.stage, p!.track, p!.shop, p!.declared, p!.currency, p!.state, p!.billed]).toEqual([
      20000002,
      "warehouse",
      "UK0000000002",
      "shop.example",
      4499,
      "EUR",
      "to-be-paid",
      true,
    ]);
    expect(q!.id).toBe(20000001);
    const page = tabPage(site(parcels), 1);
    expect(() => parseTab(page.replace('id="declare" data-id="20000002"', 'id="declare"'), 1)).toThrow(
      /a parcel without its tracking link/,
    );
    expect(() => parseTab(page.replace("shop.example (44.99 EUR)", "shop.example"), 1)).toThrow(/a parcel without its tracking link/);
  });

  // The history has no counter: its tracking links are its one check.
  test("the history reads without a counter", () => {
    expect(read([{ id: 20000001, tab: 7 }], 7)).toHaveLength(1);
  });
});

describe("a parcel as every forwarder's view", () => {
  const view = (over: Partial<FakeParcel>) => camexView(read([{ id: 20000001, tab: 2, ...over }], over.tab ?? 2)[0]!);

  test("the view: forwarder, stage, value, and what Camex cannot say left false", () => {
    expect(view({ track: "LA000000001NL", shop: "books.example", flight: "DE 14.11.2026" })).toEqual({
      forwarder: "camex",
      id: 20000001,
      track: "LA000000001NL",
      shop: "books.example",
      stage: "transit",
      declared: 3900,
      currency: "EUR",
      freightPaid: true,
      heldAtCustoms: false,
      notDeclared: false,
      splitFlights: false,
      readyForPickup: false,
      since: "2026-11-14",
      origin: "eu",
      declareHint: "declare it with `camex.ts update 20000001 <spec.json>`",
      arrivalCommand: "camex.ts ledger-move",
    });
  });

  test("freight: paid; owed once there is a bill; unknown before one, whatever the row's class; a handed-over parcel was paid", () => {
    expect([
      view({ state: "paid" }).freightPaid,
      view({ state: "to-be-paid" }).freightPaid,
      view({ state: "to-be-paid", freight: "" }).freightPaid,
      view({ state: "to-be-paid", freight: "0 ₾" }).freightPaid,
      view({ tab: 7, state: "to-be-paid" }).freightPaid,
      view({ state: "paid", freight: "" }).freightPaid,
      view({ state: "to-be-paid", freight: "1,036.53 ₾" }).freightPaid,
    ]).toEqual([true, false, null, null, true, null, false]);
  });

  test("Camex's estimate is the day it expects the parcel in Tbilisi; a flight that gives none gives no day", () => {
    expect(view({ flight: "LON-TB356", origin: "gb", currency: "GBP", note: "(Estimated date 05/01/27)" }).eta).toBe("2027-01-05");
    expect(view({ tab: 7, currency: "", origin: "gb", flight: "LON-TB300", note: "(Estimated date 30/11/26)" }).eta).toBe("2026-11-30");
    expect("eta" in view({ flight: "LON-TB356", origin: "gb", currency: "GBP" })).toBe(false);
  });

  // The timeline (flights.ts) draws Camex's lanes from these views: its own day, and no window, since no landing is ever read.
  test("on the timeline: a lane per flight and estimate, its expected day Camex's, with no window; flights with none share one lane of no day", () => {
    const flying = (id: number, flight: string, note?: string): FakeParcel => ({
      id,
      tab: 2,
      flight,
      origin: "gb",
      currency: "GBP",
      ...(note ? { note } : {}),
    });
    const views = read(
      [
        flying(20000001, "LON-TB356", "(Estimated date 05/01/27)"),
        flying(20000002, "LON-TB356", "(Estimated date 05/01/27)"),
        flying(20000003, "LON-TB357", "(Estimated date 09/01/27)"),
        flying(20000004, "LON-TB358"),
        flying(20000005, "LON-TB359"),
      ],
      2,
    ).map(camexView);
    expect(
      lanes(views, "2026-12-23").map((l) => [l.parcels, l.earliest, l.likely, l.expected, l.state, l.days, l.basis, l.recordOf]),
    ).toEqual([
      [2, "2027-01-05", null, "2027-01-05", "due", null, null, null],
      [1, "2027-01-09", null, "2027-01-09", "due", null, null, null],
      [2, null, null, null, "unknown", null, null, null],
    ]);
    expect(lanes(views, "2027-01-07").map((l) => [l.state, l.days])).toEqual([
      ["late", 2],
      ["due", null],
      ["unknown", null],
    ]);
  });

  test("a row waiting for its declaration is not declared; only an arrived parcel is ready for pick-up", () => {
    expect(view({ state: "needs-to-declared", amount: "" })).toMatchObject({ notDeclared: true, declared: null, freightPaid: false });
    expect(view({}).notDeclared).toBe(false);
    expect(TABS.map(({ tab }) => view({ tab }).readyForPickup)).toEqual([false, false, false, true, false]);
  });
});

describe("the [forwarders.camex] table", () => {
  const profile = (table: string) =>
    parseProfile(
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.camex]\n${table}\n`,
      "/x",
    );

  test("name, login and room codes; the site's address by default", () => {
    const p = profile('name = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]');
    expect(camexOpener.client(p)?.settings).toEqual({
      name: "Camex",
      roomCodes: ["CX0000"],
      login: "Test/Camex",
      api: "https://camex.ge/",
      handedOver: [],
    });
    expect(
      camexOpener.client(profile('name = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]\nhanded_over = [20000003]'))?.settings
        .handedOver,
    ).toEqual([20000003]);
    expect(p.forwarders).toEqual([{ id: "camex", name: "Camex", roomCodes: ["CX0000"] }]);
  });

  test("the room code is required, the login too; the address is https, or loopback", () => {
    expect(() => profile('name = "Camex"\nlogin = "Test/Camex"')).toThrow(
      /forwarders\.camex\.room_codes must list the room code Camex gave this account/,
    );
    expect(() => profile('name = "Camex"\nroom_codes = ["CX0000"]')).toThrow(/forwarders\.camex\.login is missing/);
    expect(() => profile('name = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]\napi = "http://camex.ge"')).toThrow(
      /forwarders\.camex\.api must be https/,
    );
    expect(
      camexOpener.client(profile('name = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]\napi = "http://127.0.0.1:9"'))?.settings
        .api,
    ).toBe("http://127.0.0.1:9/");
  });
});

describe("NBG's rates", () => {
  const NOW = Date.parse("2026-01-01T12:00:00Z");
  const dated = (currencies: object[], date: unknown = "2026-01-01T00:00:00.000Z") => [{ date, currencies }];
  const body = dated([
    { code: "EUR", quantity: 1, rate: 2.8447 },
    { code: "GBP", quantity: 1, rate: 3.4159 },
    { code: "JPY", quantity: 100, rate: 1.7 },
  ]);

  test("a rate per unit, for the currencies asked", () => {
    expect(parseNbgRates(body, ["EUR", "GBP"], NOW)).toEqual({ EUR: 2.8447, GBP: 3.4159 });
    expect(parseNbgRates(dated([{ code: "EUR", quantity: 10, rate: 28.5 }]), ["EUR"], NOW)).toEqual({ EUR: 2.85 });
  });

  test("a currency missing, or an answer in another shape, is refused by name", () => {
    expect(() => parseNbgRates(body, ["EUR", "USD"], NOW)).toThrow(/NBG's rates lack USD/);
    expect(() => parseNbgRates({ error: "x" }, ["EUR"], NOW)).toThrow(/NBG's rates are dated undefined/);
    expect(() => parseNbgRates(dated([{ code: "EUR", quantity: 1, rate: 0 }]), ["EUR"], NOW)).toThrow(/NBG's rates lack EUR/);
  });

  // NBG publishes tomorrow's rate in the evening and keeps Friday's over a weekend: a week either
  // way is today's rate; past it the answer is an old one.
  test("rates dated more than a week from today, or with no day at all, are refused", () => {
    const rate = [{ code: "EUR", quantity: 1, rate: 2.8 }];
    const at = (date: unknown) => () => parseNbgRates(dated(rate, date), ["EUR"], NOW);
    expect(at("2026-01-02T00:00:00.000Z")()).toEqual({ EUR: 2.8 });
    expect(at("2025-12-25T12:00:00.000Z")()).toEqual({ EUR: 2.8 });
    expect(at("2025-12-25T11:59:00.000Z")).toThrow("NBG's rates are dated 2025-12-25T11:59:00.000Z, not this week");
    expect(at("2026-01-09T00:00:00.000Z")).toThrow(/not this week/);
    expect(at("soon")).toThrow(/NBG's rates are dated soon/);
    expect(() => parseNbgRates([{ currencies: rate }], ["EUR"], NOW)).toThrow(/NBG's rates are dated undefined/);
  });

  test("an answer that is not a 200 is said with its status; one that never comes, with why", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("down", { status: 503 }) });
    try {
      await expect(nbgRates(`http://127.0.0.1:${server.port}/`)).rejects.toThrow("NBG's rates: HTTP 503");
    } finally {
      server.stop(true);
    }

    await expect(nbgRates(`http://127.0.0.1:${server.port}/`)).rejects.toThrow(/^cannot read NBG's rates: /);
  });

  // Seen live on 19-11-2026: twice in an hour NBG answered a 200 that was not its rates, and was itself again minutes later.
  test("an answer that is not NBG's list of rates is asked for once more; twice, it is said as unreadable, not as changed", async () => {
    const good = [
      {
        date: new Date().toISOString(),
        currencies: [
          ["GBP", 3.5],
          ["EUR", 3.1],
          ["USD", 2.7],
        ].map(([code, rate]) => ({ code, quantity: 1, rate })),
      },
    ];
    const answers: unknown[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => (typeof answers[0] === "string" ? new Response(answers.shift() as string) : Response.json(answers.shift())),
    });
    const url = `http://127.0.0.1:${server.port}/`;
    try {
      for (const bad of ["<html>busy</html>", [], { error: "x" }, null]) {
        answers.splice(0, answers.length, bad, good);
        expect(await nbgRates(url)).toEqual({ GBP: 3.5, EUR: 3.1, USD: 2.7 });
        expect(answers).toEqual([]);
      }

      answers.splice(0, answers.length, [], "<html>busy</html>", good);
      await expect(nbgRates(url)).rejects.toThrow(
        "NBG's rates could not be read: twice its answer was not its list of rates; run it again",
      );
      expect(answers).toEqual([good]);
      answers.splice(0, answers.length, good, good);
      await nbgRates(url);
      expect(answers).toEqual([good]);
    } finally {
      server.stop(true);
    }
  });

  // Seen live on 26-11-2026: for some minutes NBG's front answered every request with a 307 to the same address and a cookie that
  // lives five seconds ("TSPD_101_R0=…; Max-Age=5; Path=<the path>"). fetch's own redirects drop the cookie and go round until they give up.
  test("a redirect to the same address that sets a cookie is followed with that cookie; one that never ends is said as NBG's, to run again", async () => {
    const good = [
      {
        date: new Date().toISOString(),
        currencies: [
          ["GBP", 3.5],
          ["EUR", 3.1],
          ["USD", 2.7],
        ].map(([code, rate]) => ({ code, quantity: 1, rate })),
      },
    ];
    const seen: { search: string; cookie: string | null }[] = [];
    let lets = true;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const at = new URL(req.url);
        seen.push({ search: at.search, cookie: req.headers.get("cookie") });
        const passed = lets && req.headers.get("cookie") === "TSPD_101_R0=abc; other=1";
        const headers = new Headers({ Location: at.pathname + at.search });
        headers.append("Set-Cookie", "TSPD_101_R0=abc; Max-Age=5; Path=/rates/");
        headers.append("Set-Cookie", "other=1; Path=/");
        return passed ? Response.json(good) : new Response(null, { status: 307, headers });
      },
    });
    const url = `http://127.0.0.1:${server.port}/rates/`;
    try {
      expect(await nbgRates(url)).toEqual({ GBP: 3.5, EUR: 3.1, USD: 2.7 });
      expect(seen).toEqual([
        { search: seen[0]!.search, cookie: null },
        { search: seen[0]!.search, cookie: "TSPD_101_R0=abc; other=1" },
      ]);
      // The whole list is asked for, with no query: on 07-12-2026 NBG answered an empty list to
      // one order of `currencies=` and the full one to every other.
      expect(seen[0]!.search).toBe("");

      lets = false;
      seen.length = 0;
      await expect(nbgRates(url)).rejects.toThrow(
        "NBG's rates: its site keeps redirecting to itself (a visitor check that comes and goes); run it again in a minute",
      );
      expect(seen.length).toBe(4);
    } finally {
      server.stop(true);
    }
  });

  test("a cookie is never carried to another site: a redirect there is followed without it", async () => {
    const good = [
      {
        date: new Date().toISOString(),
        currencies: [
          ["GBP", 3.5],
          ["EUR", 3.1],
          ["USD", 2.7],
        ].map(([code, rate]) => ({ code, quantity: 1, rate })),
      },
    ];
    const cookies: (string | null)[] = [];
    const other = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        cookies.push(req.headers.get("cookie"));
        return Response.json(good);
      },
    });
    const first = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(null, { status: 307, headers: { Location: `http://127.0.0.1:${other.port}/`, "Set-Cookie": "a=1" } }),
    });
    try {
      expect(await nbgRates(`http://127.0.0.1:${first.port}/`)).toEqual({ GBP: 3.5, EUR: 3.1, USD: 2.7 });
      expect(cookies).toEqual([null]);
    } finally {
      first.stop(true);
      other.stop(true);
    }
  });

  test("Camex's line is the law's 300 GEL at NBG's rates; its list names no secret", async () => {
    const source = camexSource({ parcels: async () => read([{ id: 20000001, tab: 2 }], 2) } as unknown as Camex, async () => ({
      EUR: 2.8,
    }));
    expect(await source.line()).toEqual({ limitGel: 300, rates: { EUR: 2.8 } });
    expect((await source.parcels()).map((v) => [v.forwarder, v.id])).toEqual([["camex", 20000001]]);
    expect([await source.secrets(), source.keepsDelivered]).toEqual([[], false]);
  });

  // Left out of this list, a forwarder vanishes from status, the dashboard and any add-on without a word.
  test("every forwarder the profile gives a login is a source", () => {
    const tables =
      '[forwarders.boxette]\nname = "Boxette"\nlogin = "Test/B"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = []\ninsurance_top_up = false\ncustoms_service = true\n\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/C"\nroom_codes = ["CX0000"]\n\n[forwarders.other]\nname = "Other"\nroom_codes = ["OT0000"]\n';
    expect(
      sourcesFor(
        parseProfile(`[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n${tables}`, "/x"),
      ).map((s) => s.forwarder),
    ).toEqual(["boxette", "camex"]);
  });
});

describe("the client", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  // The password manager on the sealed PATH answers the login and the password; `password` is
  // what it gives, right or wrong.
  async function withClient(state: FakeCamex, password = PASSWORD, timeoutMs?: number) {
    const fake = startFakeCamex(state);
    stop = fake.stop;
    const home = tempDir();
    fakeBin(home, "pass-cli", `echo '${passItem({ email: USER, password: password, urls: ["https://camex.ge/"] })}'`);
    const settings = JSON.stringify({ name: "Camex", roomCodes: ["CX0000"], login: "Test/Camex", api: fake.url, handedOver: [] });
    const r = await runScript(
      "-e",
      [
        `import { Camex } from "./scripts/forwarders/camex/camex-client.ts";
       import { ParcelError } from "./scripts/core/errors.ts";
       const cx = new Camex(${settings}, { manager: "proton-pass", token: null }${timeoutMs === undefined ? "" : `, ${timeoutMs}`});
       try {
         const first = await cx.parcels();
         console.log(JSON.stringify({ ids: first.map((p) => [p.id, p.stage]), again: (await cx.parcels()).length }));
       } catch (e) {
         console.log(JSON.stringify({ error: e.message, parcelError: e instanceof ParcelError }));
       }`,
      ],
      { HOME: home, PATH: `${home}:/bin:/usr/bin` },
    );

    return {
      out: JSON.parse(r.out) as { ids?: [number, string][]; again?: number; error?: string; parcelError?: boolean },
      all: r.out + r.err,
      requests: fake.requests,
    };
  }

  test("signs in once, reads the five tabs in order, and only reads", async () => {
    const r = await withClient(
      site([
        { id: 20000002, tab: 2 },
        { id: 20000001, tab: 6 },
        { id: 20000003, tab: 7 },
      ]),
    );
    expect(r.out).toEqual({
      ids: [
        [20000001, "expected"],
        [20000002, "transit"],
        [20000003, "delivered"],
      ],
      again: 3,
    });
    expect(r.requests.map((q) => `${q.method} ${q.query}`)).toEqual([
      "POST ?module=login&lang=en",
      ...[6, 1, 2, 3, 7, 6, 1, 2, 3, 7].map((t) => `GET ?module=profile&lang=en&t=${t}`),
    ]);
    expect(r.requests[0]!.body).toBe(`username=${encodeURIComponent(USER)}&password=${PASSWORD}&submited=1`);
  });

  // A browser keeps the last value a name is set to; sending both, the session reads as ended.
  test("a cookie the sign-in sets twice is sent once, with its last value", async () => {
    const r = await withClient({
      ...site([{ id: 20000001, tab: 6 }]),
      signInCookies: ["PHPSESSID=anon", "PHPSESSID=s1", "id=1", "hash=h1"],
    });
    expect(r.out).toEqual({ ids: [[20000001, "expected"]], again: 1 });
  });

  test("a sign-in that sends to the profile but sets no cookie is said at the sign-in, not as a session ended later", async () => {
    const r = await withClient({ ...site([]), signInCookies: [] });
    expect(r.out).toEqual({
      error: "Camex took the sign-in but set no session cookie (HTTP 302): its sign-in has changed",
      parcelError: true,
    });
  });

  test("a check that visitors are human, in front of the site, is said as that: the login is not blamed, and nothing is tried again", async () => {
    const r = await withClient({ ...site([]), challenged: true });
    expect(r.out).toEqual({
      error:
        "camex.ge is checking that its visitors are human (Cloudflare), and a script cannot answer that: try again later, or use the site in a browser. It says nothing about your login",
      parcelError: true,
    });
    expect(r.requests).toHaveLength(1);
  });

  test("a sign-in answered with a plain 403, with no mark of Cloudflare's check, is a refused sign-in", async () => {
    const r = await withClient({ ...site([]), signInForbidden: true });
    expect(r.out).toEqual({ error: "Camex refused the sign-in (HTTP 403): check the login item Test/Camex", parcelError: true });
  });

  test("a refused sign-in names the login item and neither the login nor the password", async () => {
    const r = await withClient(site([]), "wrong-0000");
    expect(r.out).toEqual({ error: "Camex refused the sign-in (HTTP 200): check the login item Test/Camex", parcelError: true });
    expect(r.all).not.toContain("wrong-0000");
    expect(r.all).not.toContain(USER);
  });

  test("a tab that fails, a session that ended, a tab that reads short: each stops the whole list", async () => {
    const one = [{ id: 20000001, tab: 6 }];
    expect((await withClient(site(one, { tabAnswer: { 2: { status: 500, body: "x" } } }))).out).toEqual({
      error: "Camex's tab 2: HTTP 500",
      parcelError: true,
    });
    stop?.();
    expect((await withClient(site(one, { tabAnswer: { 3: { status: 302, body: "" } } }))).out).toEqual({
      error: "Camex ended 3 sessions in a row before tab 3: run it again",
      parcelError: true,
    });
    stop?.();
    expect((await withClient(site(one, { counters: { 6: 2 } }))).out.error).toMatch(
      /tab 6 did not read as expected \(its counter says 2, 1 parcels read\)/,
    );
  });

  test("a session that ends again and again stops the list, after three", async () => {
    const r = await withClient(site([{ id: 20000001, tab: 6 }], { signedInElsewhere: (q) => q.endsWith("&t=1") }));
    expect(r.out).toEqual({ error: "Camex ended 3 sessions in a row before tab 1: run it again", parcelError: true });
    expect(r.requests.map((q) => `${q.method} ${q.query.slice(1)}`)).toEqual([
      "POST module=login&lang=en",
      "GET module=profile&lang=en&t=6",
      "GET module=profile&lang=en&t=1",
      "POST module=login&lang=en",
      "GET module=profile&lang=en&t=1",
      "POST module=login&lang=en",
      "GET module=profile&lang=en&t=1",
    ]);
  });

  test("a tab that never answers ends at the timeout", async () => {
    expect((await withClient(site([], { hangs: true }), PASSWORD, 300)).out).toEqual({
      error: "Camex did not answer ?module=profile within 0.3 s",
      parcelError: true,
    });
  });
});

// Camex keeps one session per account, and a sign-in anywhere ends the one before (seen
// 24-12-2026): the scripts share one, kept in the cache.
describe("the session the scripts share", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  const KEPT = [".cache", "amanati", "camex.json"];
  const PROFILE = "/profiles/mine.toml"; // named by the clients, never read
  const LOGIN = "POST ?module=login&lang=en";
  const tab = (t: number): string => `GET ?module=profile&lang=en&t=${t}`;
  const ALL_TABS = [6, 1, 2, 3, 7].map(tab);
  const PARCELS: FakeParcel[] = [
    { id: 20000001, tab: 1, track: "GB000000001GB", invoice: true },
    { id: 20000007, tab: 7 },
  ];

  // `kept` is the cache file an earlier run left, given the site's address; `body` runs with two
  // clients of one home, a and b.
  async function run(body: string, over: Partial<FakeCamex> = {}, kept?: (api: string) => string) {
    const fake = startFakeCamex(site(PARCELS, over));
    stop = fake.stop;
    const home = tempDir();
    fakeBin(home, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://camex.ge/"] })}'`);
    const file = join(home, ...KEPT);
    if (kept !== undefined) {
      mkdirSync(join(home, ".cache", "amanati"), { recursive: true });
      writeFileSync(file, kept(fake.url));
    }

    const settings = JSON.stringify({ name: "Camex", roomCodes: ["CX0000"], login: "Test/Camex", api: fake.url, handedOver: [] });
    const r = await runScript(
      "-e",
      [
        `import { Camex } from "./scripts/forwarders/camex/camex-client.ts";
       import { camexSource } from "./scripts/forwarders/parcel-sources.ts";
       const open = () => new Camex(${settings}, { manager: "proton-pass", token: null });
       const [a, b] = [open(), open()];
       const ids = async (cx) => (await cx.parcels()).map((p) => p.id);
       try {
         console.log(JSON.stringify(await (async () => { ${body} })()));
       } catch (e) {
         console.log(JSON.stringify({ error: e.message }));
       }`,
      ],
      { HOME: home, PATH: `${home}:/bin:/usr/bin`, AMANATI_PROFILE: PROFILE },
    );
    return { out: JSON.parse(r.out) as unknown, file, asked: fake.requests.map((q) => `${q.method} ${q.query}`) };
  }

  test("one sign-in serves every client, in a file only its owner can read", async () => {
    const r = await run("return [await ids(a), await ids(b), await ids(a)];");
    expect(r.out).toEqual([
      [20000001, 20000007],
      [20000001, 20000007],
      [20000001, 20000007],
    ]);
    expect(r.asked).toEqual([LOGIN, ...ALL_TABS, ...ALL_TABS, ...ALL_TABS]);
    expect(statSync(r.file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(r.file, "utf8")).cookies).toBe(camexSession(1));
  });

  test("a session ended between two tabs: one sign-in, and only the tab it stopped is read again", async () => {
    const r = await run("return ids(a);", { signedInElsewhere: (q, nth) => q === tab(2) && nth === 1 });
    expect(r.out).toEqual([20000001, 20000007]);
    expect(r.asked).toEqual([LOGIN, tab(6), tab(1), tab(2), LOGIN, tab(2), tab(3), tab(7)]);
    expect(JSON.parse(readFileSync(r.file, "utf8")).cookies).toBe(camexSession(3));
  });

  test("a kept session that has ended is replaced by one sign-in", async () => {
    const r = await run("return ids(a);", {}, (api) =>
      JSON.stringify({ cookies: "PHPSESSID=old; id=1; hash=old", profile: PROFILE, login: "Test/Camex", api }),
    );
    expect(r.out).toEqual([20000001, 20000007]);
    expect(r.asked).toEqual([tab(6), LOGIN, ...ALL_TABS]);
  });

  test("a session another script has opened since is taken up, with no sign-in", async () => {
    const r = await run("const before = await ids(a); await camexSource(b).relogin(); return [before, await ids(a)];");
    expect(r.asked).toEqual([LOGIN, ...ALL_TABS, LOGIN, ...ALL_TABS]);
  });

  test("a file that holds no session is a sign-in", async () => {
    const mine = (cookies: unknown) => (api: string) => JSON.stringify({ cookies, profile: PROFILE, login: "Test/Camex", api });
    for (const kept of [() => "", () => "{", () => "null", mine(undefined), mine(""), mine(7)]) {
      const r = await run("return ids(a);", {}, kept);
      expect([kept(""), r.out, r.asked]).toEqual([kept(""), [20000001, 20000007], [LOGIN, ...ALL_TABS]]);
      stop?.();
    }
  });

  // A review, 25-12-2026: a login changed by hand, or a second profile, read and could have filed on
  // the account the session was made for.
  test("a session made with another login, at another address, under another profile, or with none named is never sent", async () => {
    const cookies = "PHPSESSID=theirs; id=2; hash=theirs";
    for (const of of [
      (api: string) => ({ profile: PROFILE, login: "Test/Another", api }),
      () => ({ profile: PROFILE, login: "Test/Camex", api: "https://camex.ge/" }),
      (api: string) => ({ profile: "/profiles/another.toml", login: "Test/Camex", api }),
      () => ({}),
    ]) {
      const r = await run("return ids(a);", {}, (api) => JSON.stringify({ cookies, ...of(api) }));
      expect([r.out, r.asked]).toEqual([
        [20000001, 20000007],
        [LOGIN, ...ALL_TABS],
      ]);
      expect(JSON.parse(readFileSync(r.file, "utf8"))).toMatchObject({ cookies: camexSession(1), profile: PROFILE, login: "Test/Camex" });
      stop?.();
    }
  });

  // An ended session answers these two with an empty page, HTTP 200, as a parcel in the history does.
  test("a declaration and an invoice's file on an ended session are read again on a new one", async () => {
    const [decl, invoice] = ["GET ?module=predeclare&id=20000001", "GET ?module=invoice&package_id=20000001"];
    const r = await run(
      "await a.parcels(); return [(await a.stored(20000001)).track, new TextDecoder().decode(await a.invoiceFile(20000001))];",
      { signedInElsewhere: (q, nth) => (q === decl || q === invoice) && nth === 1 },
    );
    expect(r.out).toEqual(["GB000000001GB", new TextDecoder().decode(OLD_INVOICE)]);
    expect(r.asked).toEqual([LOGIN, ...ALL_TABS, decl, LOGIN, decl, invoice, LOGIN, invoice]);
  });

  test("the page Camex gives in place of a file it does not hold is no file", async () => {
    const r = await run("return [await a.invoiceFile(20000007), await a.invoiceFile(20000002)];", {
      parcels: [
        { id: 20000007, tab: 7, invoice: true },
        { id: 20000002, tab: 1 },
      ],
    });
    expect(r.out).toEqual([null, null]);
  });

  test("the empty page of a parcel in the history is its answer, not an ended session", async () => {
    const r = await run("await a.parcels(); return a.stored(20000007);");
    expect(r.out).toEqual({
      error: "Camex did not give parcel 20000007's declaration: it answers only for a parcel not yet handed over",
    });
    expect(r.asked).toEqual([LOGIN, ...ALL_TABS, "GET ?module=predeclare&id=20000007"]);
  });

  // doctor and setup prove the login item: a session kept from an earlier run would hide a bad one.
  test("a check signs in afresh, whatever is kept", async () => {
    const r = await run("await a.parcels(); await camexSource(b).relogin(); return ids(b);");
    expect(r.out).toEqual([20000001, 20000007]);
    expect(r.asked).toEqual([LOGIN, ...ALL_TABS, LOGIN, ...ALL_TABS]);
  });
});

describe("camex.ts", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  const PARCELS: FakeParcel[] = [
    { id: 20000001, tab: 2, track: "la000000001nl", shop: "books.example", amount: "39", flight: "DE 14.11.2026" },
    {
      id: 20000002,
      tab: 6,
      shop: "games.example",
      amount: "",
      state: "needs-to-declared",
      freight: "",
      flight: "LON-TB000",
      origin: "gb",
      currency: "GBP",
    },
    {
      id: 20000003,
      tab: 3,
      shop: "games.example",
      amount: "44.99",
      state: "to-be-paid",
      flight: "LON-TB001",
      origin: "gb",
      currency: "GBP",
    },
    { id: 20000004, tab: 7, shop: "old.example", currency: "", origin: "gb", flight: "LON-TB002" },
  ];
  const LINE = { key: "books.example #B0000001 /1", title: "A book", qty: 1, paid: 39 };

  function setup(ledger: object[] = [], more = "", parcels: FakeParcel[] = PARCELS) {
    const fake = startFakeCamex(site(parcels));
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://camex.ge/"] })}'`);
    writeFileSync(
      join(dir, "profile.toml"),
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]\napi = "${fake.url}"\n${more}`,
    );
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${fake.url}nbg` };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), `${ledger.map((e) => JSON.stringify(e)).join("\n")}\n`);
    }

    const entry = (body: object) => {
      writeFileSync(join(dir, "entry.json"), JSON.stringify(body));
      return join(dir, "entry.json");
    };
    return { dir, fake, entry, run: (args: string[]) => runScript("camex.ts", args, env) };
  }

  test("list: parcels on their way, each with its stage, value, flight and what is owed; --all adds the history", async () => {
    const s = setup();
    expect((await s.run(["list"])).out.trim().split("\n")).toEqual([
      "3 parcels on their way",
      "20000002  expected  UK0000000001  games.example  -  LON-TB000  NOT DECLARED",
      "20000001  transit  la000000001nl  books.example  €39.00  DE 14.11.2026 (2026-11-14)",
      "20000003  arrived  UK0000000001  games.example  £44.99  LON-TB001  freight unpaid",
    ]);
    const all = (await s.run(["list", "--all"])).out.trim().split("\n");
    expect([all[0], all.at(-1)]).toEqual(["4 parcels", "20000004  delivered  UK0000000001  old.example  £39.00  LON-TB002 (2026-11-03)"]);
  });

  test("list: a parcel declared before Camex received it has no flight yet", async () => {
    const s = setup([], "", [
      { id: 5000000, tab: 6, pre: true, track: "GN000000001GB", shop: "games.example", amount: "44.99", currency: "GBP" },
    ]);
    expect((await s.run(["list"])).out.trim().split("\n")).toEqual([
      "1 parcel on their way",
      "5000000  expected  GN000000001GB  games.example  £44.99  -",
    ]);
  });

  // Camex's list can keep a parcel under "Received" long after it was picked up.
  test("a parcel the profile says was handed over is read as delivered, whatever tab still shows it", async () => {
    const s = setup([], "handed_over = [20000003]\n");
    expect((await s.run(["list"])).out.trim().split("\n")).toEqual([
      "2 parcels on their way",
      "20000002  expected  UK0000000001  games.example  -  LON-TB000  NOT DECLARED",
      "20000001  transit  la000000001nl  books.example  €39.00  DE 14.11.2026 (2026-11-14)",
    ]);
    expect((await s.run(["list", "--all"])).out).toContain("20000003  delivered  UK0000000001  games.example  £44.99  LON-TB001");
  });

  // Camex lists a parcel declared before it arrived under one id, and the arrived parcel under another.
  test("ledger-move: the advance id's lines move onto the parcel Camex renumbered, previewed until --yes, and nothing is sent", async () => {
    const advance = {
      at: "2026-11-20T10:00:00Z",
      forwarder: "camex",
      parcel: 5000000,
      event: "create",
      trackCode: "LA000000001NL",
      currency: "EUR",
      declared: 3900,
      lines: [{ key: LINE.key, title: "A book", qty: 1, paid: 3900, declared: 3900, categoryId: 8 }],
    };
    const s = setup([advance]);
    const stored = () =>
      readFileSync(ledgerFile(s.dir), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));

    const preview = await s.run(["ledger-move", "5000000", "20000001"]);
    expect(preview.out).toContain('"parcel": 20000001');
    expect(preview.out).toContain("not appended: run again with --yes");
    expect(stored()).toHaveLength(1);

    expect((await s.run(["ledger-move", "5000000", "20000001", "--yes"])).code).toBe(0);
    expect(
      stored()
        .slice(1)
        .map((e) => [e.parcel, e.event, e.trackCode, e.lines.map((l: { key: string }) => l.key)]),
    ).toEqual([
      [20000001, "create", "LA000000001NL", [LINE.key]],
      [5000000, "delete", "LA000000001NL", []],
    ]);
    // The advance's closing entry keeps its milliseconds, as a backfill does.
    expect(stored().at(-1)?.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect((await s.run(["ledger-move", "5000000", "20000001", "--yes"])).err).toContain(
      "camex: camex:5000000 holds no lines in the ledger: nothing to move",
    );
    expect((await s.run(["ledger-move", "5000000", "20000009"])).err).toContain("camex: no parcel 20000009 in this account's tabs");
    expect((await s.run(["ledger-move", "x", "20000001"])).err).toContain("camex: ledger-move: ids are numbers, got x and 20000001");
    expect(
      s.fake.requests
        .filter((q) => q.method !== "GET")
        .map((q) => q.query)
        .every((q) => q === "?module=login&lang=en"),
    ).toBe(true);
  });

  test("ledger-move --yes writes the dashboard anew where one was written before", async () => {
    const advance = {
      at: "2026-11-20T10:00:00Z",
      forwarder: "camex",
      parcel: 5000000,
      event: "create",
      trackCode: "LA000000001NL",
      currency: "EUR",
      declared: 3900,
      lines: [{ key: LINE.key, title: "A book", qty: 1, paid: 3900, declared: 3900, categoryId: 8 }],
    };
    const s = setup([advance]);
    const cache = join(s.dir, ".cache", "amanati");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "state.json"), JSON.stringify({ dashboard: { at: "2026-11-01T00:00:00.000Z" } }));
    const r = await s.run(["ledger-move", "5000000", "20000001", "--yes"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    const data = JSON.parse(readFileSync(join(cache, "dashboard", "dashboard.json"), "utf8"));
    expect(data.lines.rows.map((l: { ref: string; title: string }) => [l.ref, l.title])).toContainEqual(["camex:20000001", "A book"]);
  });

  test("ledger-add previews the entry with Camex's track code, currency and total, and appends only with --yes", async () => {
    const s = setup();
    const path = s.entry({ parcel: 20000001, lines: [LINE] });
    const preview = await s.run(["ledger-add", path]);
    expect(preview.out).toContain("not appended: run again with --yes");
    expect(existsSync(ledgerFile(s.dir))).toBe(false);

    const done = await s.run(["ledger-add", path, "--yes"]);
    expect(done.code).toBe(0);
    const stored = JSON.parse(readFileSync(ledgerFile(s.dir), "utf8").trim());
    // A backfill keeps its milliseconds, as the ledger has held each since its first.
    expect(stored.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(stored).toMatchObject({
      forwarder: "camex",
      parcel: 20000001,
      event: "backfill",
      trackCode: "LA000000001NL",
      currency: "EUR",
      declared: 3900,
      lines: [{ key: LINE.key, paid: 3900, declared: null }],
    });
    expect(s.fake.requests.filter((q) => q.method !== "GET").map((q) => q.query)).toEqual([
      "?module=login&lang=en", // the preview's: the run with --yes reads on its session
    ]);
  });

  test("refused: a parcel not in the account, one not declared there, a line another parcel holds", async () => {
    const other = {
      at: "2026-11-01T00:00:00Z",
      forwarder: "boxette",
      parcel: 10000001,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 3900,
      lines: [{ ...LINE, paid: 3900, declared: 3900, categoryId: 190 }],
    };
    const s = setup([other]);
    expect((await s.run(["ledger-add", s.entry({ parcel: 20000009, lines: [LINE] }), "--yes"])).err).toContain(
      "camex: no parcel 20000009 in this account's tabs",
    );
    expect(
      (await s.run(["ledger-add", s.entry({ parcel: 20000002, lines: [{ ...LINE, key: "games.example #G0000001 /1" }] }), "--yes"])).err,
    ).toContain("camex: parcel 20000002 is not declared at Camex: declare it there first");
    expect((await s.run(["ledger-add", s.entry({ parcel: 20000001, lines: [LINE] }), "--yes"])).err).toContain(
      "camex: books.example #B0000001 /1 is already in the ledger on boxette:10000001",
    );
    expect(readFileSync(ledgerFile(s.dir), "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("ledger-add warns of an order the ledger holds under another site of its shop", async () => {
    const other = {
      at: "2026-11-01T00:00:00Z",
      forwarder: "boxette",
      parcel: 10000001,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 3900,
      lines: [{ ...LINE, key: LINE.key.replace("books.example", "books.test"), paid: 3900, declared: 3900, categoryId: 190 }],
    };
    const s = setup([other]);
    const r = await s.run(["ledger-add", s.entry({ parcel: 20000001, lines: [LINE] })]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "\nwarning: books.example #B0000001 may be filed already, as books.test #B0000001 on boxette:10000001: if they are one order, name its shop books.test here too; if they are two, go on\n",
    );
  });

  test("ledger-add does not warn a parcel of its own earlier entry, put right under another site of the shop", async () => {
    const own = {
      at: "2026-11-01T00:00:00Z",
      forwarder: "camex",
      parcel: 20000001,
      event: "backfill",
      trackCode: null,
      currency: "EUR",
      declared: 3900,
      lines: [{ ...LINE, key: LINE.key.replace("books.example", "books.test"), declared: null }],
    };
    const s = setup([own]);
    const r = await s.run(["ledger-add", s.entry({ parcel: 20000001, lines: [LINE] })]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.out).toContain("replaces the backfill of");
    expect(r.out).not.toContain("may be filed already");
  });

  test("ledger-add reads its file before it signs in: a file that is not there costs no sign-in", async () => {
    const s = setup();
    const r = await s.run(["ledger-add", join(s.dir, "none.json"), "--yes"]);
    expect(r.err).toContain("camex: cannot read");
    expect(s.fake.requests).toEqual([]);
  });

  test("a row still waiting for its declaration is refused even when it prints an amount", async () => {
    const fake = startFakeCamex(
      site([
        {
          id: 20000005,
          tab: 6,
          shop: "games.example",
          amount: "10",
          state: "needs-to-declared",
          freight: "",
          flight: "LON-TB000",
          origin: "gb",
          currency: "GBP",
        },
      ]),
    );
    const s = setup();
    stop?.();
    stop = fake.stop;
    writeFileSync(
      join(s.dir, "profile.toml"),
      readFileSync(join(s.dir, "profile.toml"), "utf8").replace(/api = ".*"/, `api = "${fake.url}"`),
    );
    const r = await s.run(["ledger-add", s.entry({ parcel: 20000005, lines: [{ ...LINE, paid: 10 }] }), "--yes"]);
    expect(r.err).toContain("camex: parcel 20000005 is not declared at Camex: declare it there first");
    expect(existsSync(ledgerFile(s.dir))).toBe(false);
  });

  test("the same parcel's own entry is replaced, not refused as a second holder", async () => {
    const s = setup();
    const path = s.entry({ parcel: 20000001, lines: [LINE] });
    await s.run(["ledger-add", path, "--yes"]);
    const again = await s.run(["ledger-add", path, "--yes"]);
    expect(again.out).toContain("replaces the backfill of");
    expect(again.code).toBe(0);
  });

  test("a handed-over parcel's currency is its flight's origin's, and the preview says so", async () => {
    const s = setup();
    const history = await s.run(["ledger-add", s.entry({ parcel: 20000004, lines: [{ ...LINE, key: "old.example #O0000001 /1" }] })]);
    expect(history.out).toContain("the history prints no currency: GBP is its flight's origin's. Check it against the invoice");
    expect((await s.run(["ledger-add", s.entry({ parcel: 20000001, lines: [LINE] })])).out).not.toContain("the history prints no currency");
  });
});
