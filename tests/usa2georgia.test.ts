// Offline tests for USA2Georgia's read side: usa2georgia-rules.ts on answers in the API's shapes
// (tests/fake-usa2georgia.ts says which were captured live), usa2georgia-client.ts and the command
// against the stand-in on loopback in the sealed harness, its profile table and its source.

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sourcesFor, u2gOpener, u2gSource } from "../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import type { Usa2Georgia } from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-client.ts";
import {
  customsAsks,
  LISTS,
  parseCustoms,
  parseFlights,
  parsePage,
  u2gView,
  type U2gParcel,
} from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-rules.ts";
import { startFakeU2g, type FakeRow, type FakeShipment, type FakeU2g } from "./fake-usa2georgia.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";
import { parcelItems, STAGE_AGE_DAYS } from "../plugin/skills/amanati/scripts/core/status-items.ts";
import { Usa2Georgia as Client } from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-client.ts";
import { TOKEN } from "./fake-usa2georgia.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const site = (over: Partial<FakeU2g> = {}): FakeU2g => ({ email: USER, password: PASSWORD, ...over });

const ROW = {
  packageId: 20000001,
  tracking: "TBA000000000001",
  aliasTracking: "",
  comment: "",
  country: "DELAWARE",
  transportMethod: "PLANE",
  shipperName: "books.example",
  price: "39.00",
};
const flat = (rows: unknown[], packageCount = rows.length) => ({ packages: rows, packageCount });
const grouped = (
  shipments: { shipmentId?: unknown; hawb: unknown; packages: object[] }[],
  packageCount = shipments.reduce((n, s) => n + s.packages.length, 0),
) => ({ shipments, shipmentCount: shipments.length, packageCount });

describe("a list's page", () => {
  test("a waiting parcel: id, track code, shop, its total in its warehouse's money; no flight yet", () => {
    expect(parsePage(flat([ROW]), "awaiting")).toEqual({
      parcels: [
        {
          id: 20000001,
          stage: "expected",
          track: "TBA000000000001",
          alias: null,
          shop: "books.example",
          comment: null,
          priced: true,
          declared: 3900,
          currency: "USD",
          origin: "DELAWARE",
          flight: null,
          shipment: null,
        },
      ],
      units: 1,
      unitCount: 1,
      parcelCount: 1,
    });
  });

  test("each list is its stage", () => {
    const page = (path: string) =>
      parsePage(path === "awaiting" || path === "warehouse" ? flat([ROW]) : grouped([{ hawb: "H0000001", packages: [ROW] }]), path);
    expect(LISTS.map(({ path }) => [path, page(path).parcels[0]!.stage])).toEqual([
      ["awaiting", "expected"],
      ["warehouse", "warehouse"],
      ["in-transit", "transit"],
      ["arrived", "arrived"],
      ["received", "delivered"],
    ]);
  });

  test("from the flight on, parcels come by shipment: each carries its flight and its shipment, and the page counts shipments", () => {
    const page = parsePage(
      grouped(
        [
          { shipmentId: 71, hawb: "H0000001", packages: [ROW, { ...ROW, packageId: 20000002 }] },
          { shipmentId: "72", hawb: " H0000002 ", packages: [{ ...ROW, packageId: 20000003 }] },
        ],
        7,
      ),
      "in-transit",
    );
    expect(page.parcels.map((p) => [p.id, p.flight, p.shipment])).toEqual([
      [20000001, "H0000001", 71],
      [20000002, "H0000001", 71],
      [20000003, "H0000002", null],
    ]);
    expect([page.units, page.unitCount, page.parcelCount]).toEqual([2, 2, 7]);
  });

  test("prices: two decimals, one, none, a number; null, empty or zero is no declaration", () => {
    const read = (price: unknown) => parsePage(flat([{ ...ROW, price }]), "awaiting").parcels[0]!;
    expect(["46.98", "109.8", "95", 12.5, "0.29", "1.15"].map((p) => read(p).declared)).toEqual([4698, 10980, 9500, 1250, 29, 115]);
    expect([null, "", "0", "0.00", undefined].map((p) => [read(p).priced, read(p).declared])).toEqual(Array(5).fill([false, null]));
  });

  test("Greece's parcels are in euros; a warehouse whose money this skill holds no rate for leaves the parcel listed, priced and without a value", () => {
    const read = (country: string) => parsePage(flat([{ ...ROW, country }]), "awaiting").parcels[0]!;
    expect([read("GREECE").currency, read("GREECE").declared]).toEqual(["EUR", 3900]);
    expect(["TURKEY", "CHINA", "ELSEWHERE"].map((c) => [read(c).origin, read(c).priced, read(c).declared, read(c).currency])).toEqual([
      ["TURKEY", true, null, null],
      ["CHINA", true, null, null],
      ["ELSEWHERE", true, null, null],
    ]);
  });

  test("a second track code and a comment are read where the row has them, none when empty, blank or absent", () => {
    const of = (over: object) => {
      const p = parsePage(flat([{ ...ROW, ...over }]), "awaiting").parcels[0]!;
      return [p.track, p.alias, p.comment];
    };
    expect(of({ aliasTracking: " 9400100000000000000017 ", comment: " for mum\n" })).toEqual([
      "TBA000000000001",
      "9400100000000000000017",
      "for mum",
    ]);
    expect(of({ aliasTracking: " ", comment: " " })).toEqual(["TBA000000000001", null, null]);
    expect(of({ aliasTracking: undefined, comment: undefined })).toEqual(["TBA000000000001", null, null]);
  });

  test("an empty track code or shop is none", () => {
    expect(parsePage(flat([{ ...ROW, tracking: " ", shipperName: null }]), "awaiting").parcels[0]).toMatchObject({
      track: null,
      shop: null,
    });
  });

  test("an answer in another shape is refused by what is wrong with it, never read short", () => {
    const refused = (data: unknown, path: string, what: string) =>
      expect(() => parsePage(data, path)).toThrow(`USA2Georgia's ${path} list did not read as expected (${what}): its API changed`);
    refused(flat([ROW]), "pending", "not a parcel list");
    refused({ packages: [ROW] }, "awaiting", "no parcel count");
    refused(null, "awaiting", "no parcel count");
    refused({ packageCount: 1 }, "awaiting", "neither parcels nor counted shipments");
    refused({ shipments: [], packageCount: 0 }, "arrived", "neither parcels nor counted shipments");
    refused(grouped([{ hawb: "H0000001", packages: "none" as unknown as object[] }], 0), "arrived", "a shipment without its parcels");
    refused(flat([{ ...ROW, packageId: "20000001" }]), "awaiting", "a parcel without its id or its warehouse");
    refused(flat([{ ...ROW, country: undefined }]), "awaiting", "a parcel without its id or its warehouse");
    refused(flat([null]), "awaiting", "a parcel without its id or its warehouse");
    refused(flat([{ ...ROW, price: "39,00" }]), "awaiting", 'a price given as "39,00"');
    refused(flat([{ ...ROW, price: "39.001" }]), "awaiting", 'a price given as "39.001"');
    refused(flat([{ ...ROW, price: "-1" }]), "awaiting", 'a price given as "-1"');
    refused(flat([{ ...ROW, price: "46." }]), "awaiting", 'a price given as "46."');
    refused(grouped([null as unknown as { hawb: unknown; packages: object[] }], 0), "arrived", "a shipment without its parcels");
  });
});

describe("the flights' days", () => {
  test("the day a flight left, by its number; a day written another way, or a month it does not know, dates nothing", () => {
    const flights = parseFlights({
      shipments: [
        { hawb: "H0000001", hawbDate: "November 18, 2026" },
        { hawb: "H0000002", hawbDate: "January 2, 2026" },
        { hawb: "H0000003", hawbDate: "18.11.2026" },
        { hawb: "H0000004", hawbDate: "Novembre 18, 2026" },
        { hawb: "H0000005" },
        { hawb: "H0000006", hawbDate: "Left November 18, 2026" },
        { hawb: "H0000007", hawbDate: "November 18, 2026 (late)" },
        { hawb: "H0000008", hawbDate: "November 123, 2026" },
        { hawbDate: "November 18, 2026" },
        null,
      ],
    });
    expect([...flights]).toEqual([
      ["H0000001", { left: "2026-11-18", eta: null }],
      ["H0000002", { left: "2026-01-02", eta: null }],
    ]);
    expect([...parseFlights({ shipments: [{ hawb: " H0000001 ", hawbDate: "November 18, 2026" }] })]).toEqual([
      ["H0000001", { left: "2026-11-18", eta: null }],
    ]);
    expect([...parseFlights(null), ...parseFlights({ shipments: "none" })]).toEqual([]);
  });

  // The flight list's comment, as read on 29-11-2026 across its 100 flights: in the air, landed, or late and re-dated.
  test("the day a flight is expected in Tbilisi, from its comment; a landed flight, or a comment of another kind, gives none", () => {
    const eta = (comments: unknown) =>
      parseFlights({ shipments: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments }] }).get("H0000001")!.eta;
    expect([
      eta("Expected Arrival: December 2, 2026. "),
      eta(
        "Unfortunately, there has been a delay in transit shipping, which is causing the cargo to be late. We apologize for any inconvenience caused. Expected package delivery date: December 10, 2026. ",
      ),
      eta("Arrived 1 Day Earlier. Delivery of Parcels Will Start from November 25, 2026, at 5:00 PM."),
      eta("Arrived. Delivery of Parcels Will Start from November 25, 2026, at 5:00 PM."),
      eta("Expected Arrival: Decembre 2, 2026. "),
      eta("Expected Arrival: soon. "),
      eta("Expected Arrival: December 2, 20261. "),
      eta(""),
      eta(undefined),
      eta(42),
    ]).toEqual(["2026-12-02", "2026-12-10", null, null, null, null, null, null, null, null]);
  });

  // Read on 23-12-2026 across the list's 100 flights: 67 landed saying how many days early ("Arrived
  // 4 Day Earlier", the day always singular), 18 saying only "Arrived.", 15 in the air.
  test("a landed flight says how it came against the day it was expected: so many days early, or only that it arrived; its day is the delivery's, its origin the flight's", () => {
    const landing = (comments: unknown, country: unknown = "DELAWARE") =>
      parseFlights({ shipments: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments, country }] }).get("H0000001")!.landing ??
      null;
    const at = (day: string) => `Delivery of Parcels Will Start from ${day}, at 4:00 PM.`;
    expect([
      landing(`Arrived 4 Day Earlier. ${at("December 16, 2026")}`),
      landing(`Arrived 2 Days Earlier. ${at("December 1, 2026")}`),
      landing(`Arrived. ${at("November 25, 2026")}`, "GREECE"),
    ]).toEqual([
      { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-12-16", after: -4, stated: true },
      { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-12-01", after: -2, stated: true },
      { forwarder: "usa2georgia", origin: "GREECE", of: "flight", day: "2026-11-25", after: 0, stated: false },
    ]);
    // Anything else is no landing: in the air, another wording, no day it is handed out, no origin.
    expect([
      landing("Expected Arrival: December 2, 2026. "),
      landing(`Arrived 2 Days Later. ${at("December 1, 2026")}`),
      landing(`Arrived Earlier. ${at("December 1, 2026")}`),
      landing(`Not Arrived. ${at("December 1, 2026")}`),
      landing("Arrived 4 Day Earlier. "),
      landing(`Arrived 4 Day Earlier. ${at("Decembre 16, 2026")}`),
      landing(`Arrived 4 Day Earlier. ${at("December 16, 2026")}`, null),
      landing(`Arrived 4 Day Earlier. ${at("December 16, 2026")}`, " "),
      landing(undefined),
    ]).toEqual([null, null, null, null, null, null, null, null, null]);
  });
});

describe("a parcel's view", () => {
  const parcel = (over: Partial<U2gParcel> = {}): U2gParcel => ({
    id: 20000001,
    stage: "transit",
    track: "TBA000000000001",
    alias: null,
    shop: "books.example",
    comment: null,
    priced: true,
    declared: 3900,
    currency: "USD",
    origin: "DELAWARE",
    flight: "H0000001",
    shipment: 1,
    ...over,
  });
  const LANDING = { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-11-30", after: -2, stated: true } as const;
  const FLIGHTS = new Map([
    ["H0000001", { left: "2026-11-18", eta: null }],
    ["H0000002", { left: "2026-11-18", eta: null, landing: LANDING }],
  ]);

  test("what every forwarder's parcel says, and what this one's lists cannot", () => {
    expect(u2gView(parcel(), FLIGHTS)).toEqual({
      forwarder: "usa2georgia",
      id: 20000001,
      track: "TBA000000000001",
      shop: "books.example",
      stage: "transit",
      declared: 3900,
      currency: "USD",
      freightPaid: null,
      heldAtCustoms: false,
      notDeclared: false,
      declareHint: "declare it with `usa2georgia.ts update 20000001 <spec.json>`",
      splitFlights: false,
      readyForPickup: false,
      since: "2026-11-18",
      origin: "DELAWARE",
    });
  });

  test("in the air since its flight left, in Tbilisi since that flight's parcels are handed out; a flight that does not say, or is unknown, dates nothing", () => {
    const since = (over: Partial<U2gParcel>) => u2gView(parcel(over), FLIGHTS).since;
    expect([
      since({ stage: "transit" }),
      since({ stage: "transit", flight: "H0000002" }),
      since({ stage: "arrived", flight: "H0000002" }),
      since({ stage: "arrived" }),
      since({ stage: "delivered", flight: "H0000002" }),
      since({ stage: "warehouse", flight: "H0000002" }),
      since({ flight: "H0000009" }),
      since({ flight: null }),
    ]).toEqual(["2026-11-18", "2026-11-18", "2026-11-30", null, null, null, null, null]);
    expect(u2gView(parcel()).since).toBeNull();
  });

  test("a parcel in the air takes its flight's expected day; one landed, or on a flight that gives none, takes none", () => {
    const flights = new Map([
      ["H0000001", { left: "2026-11-18", eta: "2026-12-02" }],
      ["H0000002", { left: "2026-11-18", eta: null }],
    ]);
    expect(u2gView(parcel(), flights).eta).toBe("2026-12-02");
    expect(u2gView(parcel({ stage: "arrived" }), flights)).not.toContainKey("eta");
    expect(u2gView(parcel({ flight: "H0000002" }), flights)).not.toContainKey("eta");
  });

  test("arrived is ready for pick-up; freight is paid once handed over, or once arrived with nothing owed on the account", () => {
    const freight = (settled: boolean) =>
      (["expected", "warehouse", "transit", "arrived", "delivered"] as const).map((stage) => [
        u2gView(parcel({ stage }), FLIGHTS, settled).readyForPickup,
        u2gView(parcel({ stage }), FLIGHTS, settled).freightPaid,
      ]);
    expect(freight(false)).toEqual([
      [false, null],
      [false, null],
      [false, null],
      [true, null],
      [false, true],
    ]);
    expect(freight(true)).toEqual([
      [false, null],
      [false, null],
      [false, null],
      [true, true],
      [false, true],
    ]);
  });

  // status calls an arrived parcel unpaid unless its freight is known paid: both wordings must be true.
  test("in status an arrived parcel is ready for pick-up when nothing is owed, and unpaid when the account owes", () => {
    const kinds = (settled: boolean) =>
      parcelItems([u2gView(parcel({ stage: "arrived" }), FLIGHTS, settled)], new Map(), Date.now(), STAGE_AGE_DAYS).map((i) => i.kind);
    expect([kinds(true), kinds(false)]).toEqual([["pick-up"], ["pay-freight"]]);
  });

  test("status says the day an arrived parcel is handed out from, never the day its flight left", () => {
    const said = (flight: string) =>
      parcelItems(
        [u2gView(parcel({ stage: "arrived", flight }), FLIGHTS, true)],
        new Map(),
        Date.parse("2026-12-01T09:00:00Z"),
        STAGE_AGE_DAYS,
      ).map((i) => i.text);
    expect([said("H0000002"), said("H0000001")]).toEqual([["ready for pick-up since 30 Nov"], ["ready for pick-up"]]);
  });

  test("a parcel at a warehouse whose money has no rate is to be declared at the site: `update` would refuse it", () => {
    const hint = (over: Partial<U2gParcel>) => u2gView(parcel({ priced: false, declared: null, ...over })).declareHint;
    expect([hint({ origin: "GREECE", currency: "EUR" }), hint({ origin: "TURKEY", currency: null })]).toEqual([
      "declare it with `usa2georgia.ts update 20000001 <spec.json>`",
      "declare it at usa2georgia.com: this skill holds no rate for its warehouse's money",
    ]);
  });

  test("no stored total is not declared; a total in money without a rate is declared, with no value", () => {
    expect(u2gView(parcel({ priced: false, declared: null }))).toMatchObject({ notDeclared: true, declared: null, currency: "USD" });
    expect(u2gView(parcel({ declared: null, currency: null, origin: "TURKEY" }))).toMatchObject({
      notDeclared: false,
      declared: null,
      currency: "USD",
      origin: "TURKEY",
    });
  });
});

describe("what customs asks", () => {
  const demand = (over: object = {}) => ({
    title: { ka: "x", en: "Revenue Service fee" },
    tracking: "TBA000000000001",
    state: "waiting",
    ...over,
  });
  const request = (demands: object[], over: object = {}) => ({
    items: [{ shipmentId: 1, hawb: "H0000001", group: "waiting", demands, ...over }],
  });
  const parcel = (over: Partial<U2gParcel>): U2gParcel => ({
    id: 20000001,
    stage: "transit",
    track: "TBA000000000001",
    alias: null,
    shop: "books.example",
    comment: null,
    priced: true,
    declared: 3900,
    currency: "USD",
    origin: "DELAWARE",
    flight: "H0000001",
    shipment: 1,
    ...over,
  });

  test("each request's shipment and its asks: the user's to answer, or being checked; one accepted or closed is left out", () => {
    const states = ["waiting", "rejected", "ready", "checking", "accepted", "closed"];
    expect(parseCustoms(request(states.map((state) => demand({ state, title: { en: ` ${state} ` }, tracking: null }))), "waiting")).toEqual(
      [
        {
          shipment: 1,
          asks: [
            { what: "waiting", track: null, open: true },
            { what: "rejected", track: null, open: true },
            { what: "ready", track: null, open: true },
            { what: "checking", track: null, open: false },
          ],
        },
      ],
    );
    expect(parseCustoms({ items: [] }, "waiting")).toEqual([]);
    // A state of its own decides, and one the site's script does not name leaves it to the group.
    const open = (state: unknown, group: "waiting" | "checking") =>
      parseCustoms(request([demand({ state })]), group)[0]!.asks.map((a) => a.open);
    expect([open("waiting", "checking"), open("checking", "waiting")]).toEqual([[true], [false]]);
    expect([open("in_review", "waiting"), open("in_review", "checking"), open("", "checking")]).toEqual([[true], [false], [false]]);
  });

  // A request not settled yet has not been seen: one of another shape is still a request, in its group's state.
  test("a request or an ask without its words, its state or its shape is still one; a list that is none is a changed API", () => {
    const unsaid = { what: "a question", track: null };
    expect(parseCustoms(request([demand({ title: null, state: undefined })]), "waiting")[0]!.asks).toEqual([
      { ...unsaid, track: "TBA000000000001", open: true },
    ]);
    for (const [items, shipment] of [
      [[null], null],
      [[{ hawb: "H0000001" }], null],
      [[{ shipmentId: 1, demands: {} }], 1],
      [[{ shipmentId: 1, demands: [] }], 1],
      [[{ shipmentId: "1", demands: [7] }], null],
    ] as const) {
      expect(parseCustoms({ items }, "waiting")).toEqual([{ shipment, asks: [{ ...unsaid, open: true }] }]);
      expect(parseCustoms({ items }, "checking")).toEqual([{ shipment, asks: [{ ...unsaid, open: false }] }]);
    }

    for (const bad of [null, {}, { items: {} }]) {
      expect(() => parseCustoms(bad, "waiting")).toThrow("USA2Georgia's list of customs requests did not read as expected");
    }
  });

  // One flight can carry two shipments of the account, each a pick-up of its own (about 1 in 5 of its flights did, read 26-12-2026).
  test("an ask is of the parcel whose code it names, either code; one that names none, or none on its way, is of every parcel of its shipment", () => {
    const parcels = [
      parcel({ id: 1 }),
      parcel({ id: 2, track: "TBA000000000002", alias: "9400100000000000000017" }),
      parcel({ id: 3, track: "TBA000000000003", shipment: 2 }),
      parcel({ id: 4, track: "TBA000000000004", stage: "delivered" }),
      parcel({ id: 5, track: "TBA000000000005", stage: "warehouse", flight: null, shipment: null }),
    ];
    const of = (track: string | null, shipment: number | null = 1) => [
      ...customsAsks(parcels, [{ shipment, asks: [{ what: "a fee", track, open: true }] }]),
    ];
    const fee = [{ what: "a fee", open: true }];
    expect(of("TBA000000000001")).toEqual([[1, fee]]);
    expect(of("9400100000000000000017")).toEqual([[2, fee]]);
    // The parcel's own code says which it is, whatever shipment the request names.
    expect(of("TBA000000000003")).toEqual([[3, fee]]);
    const both = [
      [1, fee],
      [2, fee],
    ];
    expect([of(null), of("TBA000000000009"), of("TBA000000000004")]).toEqual([both, both, both] as never);
    expect(of(null, 9)).toEqual([]);
    // A request that names no shipment may be about any of those on a flight, and one that names its own
    // about a parcel whose row does not say which it is in.
    expect(of(null, null)).toEqual([...both, [3, fee]] as never);
    parcels[2]!.shipment = null;
    expect(of(null)).toEqual([...both, [3, fee]] as never);
    const two = {
      shipment: 1,
      asks: [
        { what: "a fee", track: "TBA000000000001", open: true },
        { what: "an invoice", track: null, open: false },
      ],
    };
    expect(customsAsks(parcels, [two]).get(1)).toEqual([...fee, { what: "an invoice", open: false }]);
  });

  test("a parcel customs asks of is held, says what for and where it is answered, and is not ready for pick-up", () => {
    const flights = new Map();
    const fee = { what: "a fee", open: true };
    const asks = [fee, { what: "an invoice", open: true }, { what: "an ID card", open: false }, fee];
    const held = u2gView(parcel({ stage: "arrived" }), flights, true, { asks });
    expect(held).toMatchObject({
      heldAtCustoms: true,
      readyForPickup: false,
      customsAsks: { what: ["a fee", "an invoice"], where: "usa2georgia.com/customs-requests" },
    });
    expect(parcelItems([held], new Map(), Date.now(), STAGE_AGE_DAYS).map((i) => i.kind)).toEqual(["customs"]);
    expect(u2gView(parcel({ stage: "arrived" }), flights, true)).not.toContainKey("customsAsks");
  });

  test("a parcel whose answer customs is checking is not ready for pick-up, and asks nothing of the user", () => {
    const checked = u2gView(parcel({ stage: "arrived" }), new Map(), true, { asks: [{ what: "a fee", open: false }] });
    expect(checked).toMatchObject({ heldAtCustoms: false, readyForPickup: false });
    expect(checked).not.toContainKey("customsAsks");
    expect(parcelItems([checked], new Map(), Date.now(), STAGE_AGE_DAYS)).toEqual([]);
  });

  test("where what customs asks could not be read, a parcel on a flight says so and is not ready; any other has nothing to say", () => {
    const of = (stage: U2gParcel["stage"]) => {
      const v = u2gView(parcel({ stage }), new Map(), true, { unread: "HTTP 500" });
      return [v.customsUnread, v.heldAtCustoms, v.readyForPickup];
    };
    const unread = { where: "usa2georgia.com/customs-requests", why: "HTTP 500" };
    expect([of("arrived"), of("transit")]).toEqual(Array(2).fill([unread, false, false]));
    expect([of("expected"), of("warehouse"), of("delivered")]).toEqual(Array(3).fill([undefined, false, false]));
  });
});

describe("the profile's table", () => {
  const profile = (table: string) =>
    parseProfile(
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\n${table}\n`,
      "/x",
    );

  test("name, login and room codes; the API's address by default", () => {
    const p = profile('name = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]');
    expect(u2gOpener.client(p)?.settings).toEqual({
      name: "USA2Georgia",
      roomCodes: ["UG0000"],
      login: "Test/U2G",
      api: "https://core.usa2georgia.com/api/client/v1/",
    });
    expect(p.forwarders).toEqual([{ id: "usa2georgia", name: "USA2Georgia", roomCodes: ["UG0000"] }]);
  });

  test("the login is required; the address is https, or loopback; another key is refused", () => {
    expect(() => profile('name = "USA2Georgia"\nroom_codes = ["UG0000"]')).toThrow(/forwarders\.usa2georgia\.login is missing/);
    expect(() => profile('name = "USA2Georgia"\nlogin = "Test/U2G"\napi = "http://core.usa2georgia.com"')).toThrow(
      /forwarders\.usa2georgia\.api must be https/,
    );
    expect(u2gOpener.client(profile('name = "USA2Georgia"\nlogin = "Test/U2G"\napi = "http://127.0.0.1:9"'))?.settings.api).toBe(
      "http://127.0.0.1:9/",
    );
    expect(() => profile('name = "USA2Georgia"\nlogin = "Test/U2G"\nhanded_over = [1]')).toThrow(/unknown key "handed_over"/);
  });
});

describe("the source", () => {
  const client = (parcels: U2gParcel[], calls: string[] = []) =>
    ({
      parcels: async () => parcels,
      customsRequests: async () => {
        calls.push("customs");
        return { requests: [{ shipment: 1, asks: [{ what: "a fee", track: null, open: true }] }], unread: null };
      },
      flights: async () => {
        calls.push("flights");
        return new Map([["H0000001", { left: "2026-11-18", eta: null }]]);
      },
      owes: async () => {
        calls.push("owes");
        return false;
      },
      roomCode: async () => "UG0000",
    }) as unknown as Usa2Georgia;
  const parcel = (over: Partial<U2gParcel>): U2gParcel => ({
    id: 20000001,
    stage: "transit",
    track: null,
    alias: null,
    shop: null,
    comment: null,
    priced: true,
    declared: 3900,
    currency: "USD",
    origin: "DELAWARE",
    flight: "H0000001",
    shipment: 1,
    ...over,
  });

  test("its line is the law's 300 GEL at NBG's rates; its room code is its secret; its list drops old parcels", async () => {
    const source = u2gSource(client([parcel({})]), async () => ({ USD: 2.7 }));
    expect(await source.line()).toEqual({ limitGel: 300, rates: { USD: 2.7 } });
    expect((await source.parcels()).map((v) => [v.forwarder, v.id, v.since])).toEqual([["usa2georgia", 20000001, "2026-11-18"]]);
    expect([await source.secrets(), source.keepsDelivered]).toEqual([["UG0000"], false]);
  });

  test("the flights, and what customs asks, are asked for only when a parcel is on a flight", async () => {
    const asked = async (parcels: U2gParcel[]) => {
      const calls: string[] = [];
      await u2gSource(client(parcels, calls)).parcels();
      return calls.sort().join(" ");
    };
    expect([
      await asked([parcel({})]),
      await asked([parcel({ stage: "arrived" })]),
      await asked([parcel({ stage: "delivered" }), parcel({ stage: "expected", flight: null })]),
      await asked([]),
    ]).toEqual(["customs flights", "customs flights owes", "", ""]);
  });

  test("a parcel customs asks something of is held in the view it gives", async () => {
    const views = await u2gSource(client([parcel({}), parcel({ id: 20000002, shipment: 2 })])).parcels();
    expect(views.map((v) => [v.id, v.heldAtCustoms, v.customsAsks?.what])).toEqual([
      [20000001, true, ["a fee"]],
      [20000002, false, undefined],
    ]);
  });

  test("its landings are its landed flights', from the one read of the flight list its parcels made", async () => {
    const landing = { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-11-30", after: -2, stated: true } as const;
    const calls: string[] = [];
    const source = u2gSource({
      ...client([parcel({})]),
      flights: async () => {
        calls.push("flights");
        return new Map([
          ["H0000001", { left: "2026-11-18", eta: "2026-12-02" }],
          ["H0000000", { left: "2026-11-16", eta: null, landing }],
        ]);
      },
    } as unknown as Usa2Georgia);
    await source.parcels();
    expect(await source.landings!()).toEqual([landing]);
    expect(calls).toEqual(["flights"]);
  });

  test("an arrived parcel's freight is paid when the account owes nothing", async () => {
    const paid = async (owes: boolean) =>
      (await u2gSource({ ...client([parcel({ stage: "arrived" })]), owes: async () => owes } as unknown as Usa2Georgia).parcels())[0]!
        .freightPaid;
    expect([await paid(false), await paid(true)]).toEqual([true, null]);
  });

  // Left out of this list, a forwarder vanishes from status, the dashboard and any add-on without a word.
  test("the profile's table makes it a source, after the others", () => {
    const tables =
      '[forwarders.camex]\nname = "Camex"\nlogin = "Test/C"\nroom_codes = ["CX0000"]\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]\n';
    expect(
      sourcesFor(
        parseProfile(`[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n${tables}`, "/x"),
      ).map((s) => s.forwarder),
    ).toEqual(["camex", "usa2georgia"]);
  });
});

const shipments = (from: number, n: number, hawb = (i: number) => `H${String(i).padStart(7, "0")}`): FakeShipment[] =>
  Array.from({ length: n }, (_, i) => ({ hawb: hawb(from + i), packages: [{ packageId: 20000000 + from + i }] }));

describe("the client", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  // The password manager on the sealed PATH answers the login and the password; `password` is
  // what it gives, right or wrong.
  async function withClient(state: FakeU2g, call = "parcels", password = PASSWORD) {
    const fake = startFakeU2g(state);
    stop = fake.stop;
    const home = tempDir();
    fakeBin(home, "pass-cli", `echo '${passItem({ email: USER, password: password, urls: ["https://usa2georgia.com/"] })}'`);
    const settings = JSON.stringify({ name: "USA2Georgia", roomCodes: ["UG0000"], login: "Test/U2G", api: fake.url });
    const r = await runScript(
      "-e",
      [
        `import { Usa2Georgia } from "./scripts/forwarders/usa2georgia/usa2georgia-client.ts";
       import { ParcelError } from "./scripts/core/errors.ts";
       const ug = new Usa2Georgia(${settings}, { manager: "proton-pass", token: null });
       try {
         const got = await ug.${call}();
         console.log(JSON.stringify(got instanceof Map ? { map: [...got] } : ${call === "parcels"} ? { ids: got.map((p) => [p.id, p.stage]) } : { got }));
       } catch (e) {
         console.log(JSON.stringify({ error: e.message, parcelError: e instanceof ParcelError }));
       }`,
      ],
      { HOME: home, PATH: `${home}:/bin:/usr/bin` },
    );
    return {
      ...(JSON.parse(r.out) as {
        ids?: [number, string][];
        map?: [string, unknown][];
        got?: unknown;
        error?: string;
        parcelError?: boolean;
      }),
      err: r.err,
      requests: fake.requests,
    };
  }

  test("every list in a parcel's order, after one sign-in; nothing but the sign-in is not a GET", async () => {
    const r = await withClient(
      site({
        awaiting: [{ packageId: 20000001 }],
        warehouse: [{ packageId: 20000002 }],
        inTransit: [{ hawb: "H0000001", packages: [{ packageId: 20000003 }, { packageId: 20000004 }] }],
        arrived: [{ hawb: "H0000002", packages: [{ packageId: 20000005 }] }],
        received: [{ hawb: "H0000003", packages: [{ packageId: 20000006 }] }],
      }),
    );
    expect(r.ids).toEqual([
      [20000001, "expected"],
      [20000002, "warehouse"],
      [20000003, "transit"],
      [20000004, "transit"],
      [20000005, "arrived"],
      [20000006, "delivered"],
    ]);
    expect(r.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      "POST auth/login",
      ...["awaiting", "warehouse", "in-transit", "arrived", "received"].map((l) => `GET packages/${l}?offset=0&limit=100`),
    ]);
  });

  test("a list longer than a page is read to its end, by the list's own unit", async () => {
    const rows: FakeRow[] = Array.from({ length: 205 }, (_, i) => ({ packageId: 20000001 + i }));
    // Two parcels to a flight: the offset counts flights, not parcels.
    const flights = shipments(1001, 101).map((s) => ({ ...s, packages: [...s.packages, { packageId: s.packages[0]!.packageId + 1000 }] }));
    const r = await withClient(site({ awaiting: rows, inTransit: flights }));
    expect(r.ids!.length).toBe(407);
    expect(r.requests.map((q) => q.path).filter((p) => /awaiting|in-transit/.test(p))).toEqual([
      "packages/awaiting?offset=0&limit=100",
      "packages/awaiting?offset=100&limit=100",
      "packages/awaiting?offset=200&limit=100",
      "packages/in-transit?offset=0&limit=100",
      "packages/in-transit?offset=100&limit=100",
    ]);
  });

  test("the received list is read only as far as its first page", async () => {
    const r = await withClient(site({ received: shipments(1, 250) }));
    expect(r.ids!.length).toBe(100);
    expect(r.requests.filter((q) => q.path.includes("received")).length).toBe(1);
  });

  test("a list that states another count than was read is refused; the received list's count is not held to its page", async () => {
    const r = await withClient(site({ awaiting: [{ packageId: 20000001 }], miscount: 1 }));
    expect(r).toMatchObject({
      error:
        "USA2Georgia's awaiting list says 2 parcels, 1 were read: run it again; if it repeats, its API changed and this version of Amanati cannot read it",
      parcelError: true,
    });
    const short = await withClient(site({ inTransit: [{ hawb: "H0000001", packages: [{ packageId: 20000001 }] }], miscount: -1 }));
    expect(short.error).toBe(
      "USA2Georgia's awaiting list says -1 parcels, 0 were read: run it again; if it repeats, its API changed and this version of Amanati cannot read it",
    );
  });

  test("a refused sign-in names the login item and what the site said, and reads nothing", async () => {
    const r = await withClient(site(), "parcels", "wrong-0000");
    expect(r).toMatchObject({
      error: "USA2Georgia refused the sign-in (HTTP 401 Invalid email or password): check the login item Test/U2G",
      parcelError: true,
    });
    expect(r.requests.length).toBe(1);
    expect(JSON.stringify(r) + r.err).not.toContain("wrong-0000");
  });

  test("a session ended midway, and an answer that is not a success, stop the run with what was asked", async () => {
    expect((await withClient(site({ endSessionAt: "packages/warehouse" }))).error).toBe(
      "USA2Georgia ended the session before packages/warehouse: run it again",
    );
    expect((await withClient(site({ fail: "packages/arrived" }))).error).toBe("USA2Georgia's packages/arrived: HTTP 500 Internal error");
  });

  test("a sign-in the site could not answer is not a refused password", async () => {
    expect((await withClient(site({ down: true }))).error).toBe("USA2Georgia's sign-in: HTTP 503");
    expect((await withClient(site({ token: "" }))).error).toBe("USA2Georgia's sign-in: HTTP 200");
  });

  // A client already signed in, in this process: what the lists do between two reads is the test's.
  const signedIn = (url: string, timeoutMs?: number): Client => {
    const ug = new Client(
      { name: "USA2Georgia", roomCodes: ["UG0000"], login: "Test/U2G", api: url },
      { manager: "proton-pass", token: null },
      timeoutMs,
    );
    (ug as unknown as { token: string }).token = TOKEN;
    return ug;
  };
  const failure = (ug: Client) =>
    ug.parcels().then(
      () => "read",
      (e: Error) => e.message,
    );

  test("a list that changes between its pages is refused: a parcel that left would hide another", async () => {
    const rows: FakeRow[] = Array.from({ length: 101 }, (_, i) => ({ packageId: 20000001 + i }));
    let fake!: ReturnType<typeof startFakeU2g>;
    const reads = () => fake.requests.filter((r) => r.path.startsWith("packages/awaiting")).length;
    fake = startFakeU2g({
      email: USER,
      password: PASSWORD,
      get awaiting() {
        return reads() <= 1 ? rows : rows.slice(1);
      },
    } as FakeU2g);
    stop = fake.stop;
    expect(await failure(signedIn(fake.url))).toBe(
      "USA2Georgia's awaiting list changed while it was read (101 parcels, then 100): run it again",
    );
  });

  test("a parcel in two lists, moved on between their reads, is refused", async () => {
    const fake = startFakeU2g(site({ awaiting: [{ packageId: 20000001 }], warehouse: [{ packageId: 20000001 }] }));
    stop = fake.stop;
    expect(await failure(signedIn(fake.url))).toBe(
      "USA2Georgia's lists changed while they were read (parcel 20000001 is in two): run it again",
    );
  });

  test("an answer whose body never ends is said to be late; a redirect is an answer, never followed", async () => {
    const stalled = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"success":')) }), {
          headers: { "Content-Type": "application/json" },
        }),
    });
    const elsewhere = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("", { status: 307, headers: { Location: `http://127.0.0.1:${stalled.port}/` } }),
    });
    stop = () => {
      stalled.stop(true);
      elsewhere.stop(true);
    };
    expect(await failure(signedIn(`http://127.0.0.1:${stalled.port}/`, 200))).toBe(
      "USA2Georgia did not answer packages/awaiting within 0.2 s",
    );
    expect(await failure(signedIn(`http://127.0.0.1:${elsewhere.port}/`, 200))).toBe("USA2Georgia's packages/awaiting: HTTP 307");
  });

  test("the invoice's upload waits longer than any other request: the site's AI reads it first", async () => {
    const slow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async () => {
        await Bun.sleep(400);
        return Response.json({ success: true, data: {} });
      },
    });
    stop = () => slow.stop(true);
    const ug = signedIn(`http://127.0.0.1:${slow.port}/`, 100);
    expect(await ug.uploadInvoice(20000001, new Uint8Array([1]), "pdf")).toBeNull();
    expect(
      await ug.declare(20000001, { shipper: 108, shipperName: "books.example", country: "DELAWARE", items: [] }).then(
        () => "stored",
        (e: Error) => e.message,
      ),
    ).toBe("USA2Georgia did not answer packages/20000001/declare within 0.1 s: the declaration may or may not have been stored");
  });

  test("an answer that is not JSON, and a success said with another status, stop the run", async () => {
    const page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<html>Bad Gateway</html>", { status: 502 }) });
    const odd = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ success: true, data: { packages: [], packageCount: 0 } }, { status: 203 }),
    });
    stop = () => {
      page.stop(true);
      odd.stop(true);
    };
    expect(await failure(signedIn(`http://127.0.0.1:${page.port}/`))).toBe("USA2Georgia's packages/awaiting: HTTP 502");
    expect(await failure(signedIn(`http://127.0.0.1:${odd.port}/`))).toBe("USA2Georgia's packages/awaiting: HTTP 203");
  });

  test("what the account owes", async () => {
    expect([(await withClient(site(), "owes")).got, (await withClient(site({ payable: "10.88" }), "owes")).got]).toEqual([false, true]);
    expect((await withClient(site({ payable: "soon" }), "owes")).error).toBe("USA2Georgia's balance did not say what is owed");
  });

  test("the flights' days, and how one landed", async () => {
    expect(
      (
        await withClient(
          site({ flights: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments: "Expected Arrival: December 2, 2026. " }] }),
          "flights",
        )
      ).map,
    ).toEqual([["H0000001", { left: "2026-11-18", eta: "2026-12-02" }]]);
    const landed = {
      hawb: "H0000002",
      hawbDate: "November 16, 2026",
      comments: "Arrived 2 Day Earlier. Delivery of Parcels Will Start from November 28, 2026, at 4:00 PM.",
      country: "GREECE",
    };
    expect((await withClient(site({ flights: [landed] }), "flights")).map).toEqual([
      [
        "H0000002",
        {
          left: "2026-11-16",
          eta: null,
          landing: { forwarder: "usa2georgia", origin: "GREECE", of: "flight", day: "2026-11-28", after: -2, stated: true },
        },
      ],
    ]);
  });

  test("what customs waits for, of an account that has the page for it; one without is not asked", async () => {
    const customs = [{ demands: [{ tracking: null }] }];
    const asked = await withClient(site({ customs }), "customsRequests");
    const fee = { what: "Revenue Service fee", track: null };
    expect(asked.got).toEqual({ requests: [{ shipment: 1, asks: [{ ...fee, open: true }] }], unread: null });
    expect(asked.requests.map((q) => q.path).slice(-2)).toEqual(["features", "customs/requests?group=waiting&offset=0&limit=50"]);
    // Those being checked are asked for unless the first answer counts none, and are so by their group.
    const checking = { shipment: 2, group: "checking", demands: [{ tracking: null, state: "in_review" }] };
    for (const noCounts of [false, true]) {
      const both = await withClient(site({ customs: [...customs, checking], noCounts }), "customsRequests");
      expect(both.got).toEqual({
        requests: [
          { shipment: 1, asks: [{ ...fee, open: true }] },
          { shipment: 2, asks: [{ ...fee, open: false }] },
        ],
        unread: null,
      });
      expect(both.requests.at(-1)!.path).toBe("customs/requests?group=checking&offset=0&limit=50");
    }

    // Features that say nothing of the page do not say it is missing.
    expect((await withClient(site({ customs, features: {} }), "customsRequests")).got).toEqual(asked.got);
    // One that fails takes back nothing read before it.
    const later = await withClient(site({ customs: [...customs, checking], customsBroken: { checking: "fails" } }), "customsRequests");
    expect(later.got).toEqual({ requests: (asked.got as { requests: unknown }).requests, unread: expect.stringContaining("Server error") });
    const without = await withClient(site({ customs, features: { customsRequests: false } }), "customsRequests");
    expect([without.got, without.requests.at(-1)!.path]).toEqual([{ requests: [], unread: null }, "features"]);
  });

  test("the account's room code", async () => {
    expect((await withClient(site({ suite: " UG0000 " }), "roomCode")).got).toBe("UG0000");
    expect((await withClient(site({ suite: " " }), "roomCode")).error).toBe("USA2Georgia's account data has no room code");
  });
});

describe("the command", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  const SITE = site({
    awaiting: [{ packageId: 20000001, tracking: "TBA000000000001", shipperName: "games.example", price: null }],
    inTransit: [
      {
        hawb: "H0000001",
        packages: [
          { packageId: 20000002, tracking: "tba000000000002", price: "46.98" },
          { packageId: 20000003, tracking: "TBA000000000003", price: "30000", country: "TURKEY" },
        ],
      },
    ],
    arrived: [{ hawb: "H0000009", packages: [{ packageId: 20000004, tracking: "TBA000000000004", price: "9.5", country: "GREECE" }] }],
    received: [{ hawb: "H0000000", packages: [{ packageId: 20000005, tracking: "TBA000000000005", shipperName: "old.example" }] }],
    flights: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments: "Expected Arrival: December 2, 2026. " }],
  });

  function setup(ledger: object[] = [], state: FakeU2g = SITE) {
    const fake = startFakeU2g(state);
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://usa2georgia.com/"] })}'`);
    writeFileSync(
      join(dir, "profile.toml"),
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]\napi = "${fake.url}"\n`,
    );
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), `${ledger.map((e) => JSON.stringify(e)).join("\n")}\n`);
    }

    const entry = (body: object) => {
      writeFileSync(join(dir, "entry.json"), JSON.stringify(body));
      return join(dir, "entry.json");
    };
    return { dir, fake, entry, run: (args: string[]) => runScript("usa2georgia.ts", args, env) };
  }

  const LINES = [{ key: "books.example #A-0001 /1", title: "A book", qty: 1, paid: 46.98 }];

  test("list: parcels on their way, each with its stage, value, warehouse, flight and its day; --all adds the latest received", async () => {
    const s = setup();
    expect((await s.run(["list"])).out.trim().split("\n")).toEqual([
      "4 parcels on their way",
      "20000001  expected  TBA000000000001  games.example  -  DELAWARE  -  NOT DECLARED",
      "20000002  transit  tba000000000002  books.example  $46.98  DELAWARE  H0000001 (2026-11-18, due 2026-12-02)",
      "20000003  transit  TBA000000000003  books.example  -  TURKEY  H0000001 (2026-11-18, due 2026-12-02)",
      "20000004  arrived  TBA000000000004  books.example  €9.50  GREECE  H0000009",
    ]);
    const all = (await s.run(["list", "--all"])).out.trim().split("\n");
    expect([all[0], all.at(-1)]).toEqual(["5 parcels", "20000005  delivered  TBA000000000005  old.example  $39.00  DELAWARE  H0000000"]);
  });

  test("list asks for the flights only when it shows a parcel on one", async () => {
    const s = setup([], site({ awaiting: SITE.awaiting!, received: SITE.received!, fail: "shipments/hawb/list" }));
    const r = await s.run(["list"]);
    expect([r.code, r.err, r.out.split("\n")[0]]).toEqual([0, "", "1 parcel on their way"]);
    expect(s.fake.requests.some((q) => q.path === "shipments/hawb/list")).toBe(false);
    expect((await s.run(["list", "--all"])).err).toContain("USA2Georgia's shipments/hawb/list: HTTP 500");
  });

  test("ledger-add previews the entry with the site's track code, currency and total, and appends only with --yes", async () => {
    const s = setup();
    const path = s.entry({ parcel: 20000002, lines: LINES });
    const preview = await s.run(["ledger-add", path]);
    expect(preview.out).toContain('"forwarder": "usa2georgia"');
    expect(preview.out).toContain("not appended: run again with --yes once the entry is right");
    expect(() => readFileSync(ledgerFile(s.dir), "utf8")).toThrow();
    const done = await s.run(["ledger-add", path, "--yes"]);
    expect(done.code).toBe(0);
    const stored = JSON.parse(readFileSync(ledgerFile(s.dir), "utf8").trim());
    // A backfill keeps its milliseconds, as the ledger has held each since its first.
    expect(stored.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(stored).toMatchObject({
      forwarder: "usa2georgia",
      parcel: 20000002,
      event: "backfill",
      trackCode: "TBA000000000002",
      currency: "USD",
      declared: 4698,
      lines: [{ key: "books.example #A-0001 /1", title: "A book", qty: 1, paid: 4698, declared: null }],
    });
  });

  test("ledger-add refuses a parcel the lists do not show, one not declared, one in money without a rate, and a line another parcel holds", async () => {
    const s = setup([
      {
        at: "2026-01-01T00:00:00Z",
        forwarder: "boxette",
        parcel: 10000001,
        event: "create",
        trackCode: "TBA000000000009",
        currency: "USD",
        declared: 1000,
        lines: [{ key: "books.example #A-0002 /1", title: "Held", qty: 1, paid: 10, declared: null }],
      },
    ]);
    const refused = async (body: object) => (await s.run(["ledger-add", s.entry(body), "--yes"])).err.trim();
    expect(await refused({ parcel: 20000009, lines: LINES })).toBe(
      "usa2georgia: no parcel 20000009 in this account's lists (of the received, only the latest are read)",
    );
    expect(await refused({ parcel: 20000001, lines: LINES })).toBe(
      "usa2georgia: parcel 20000001 is not declared at USA2Georgia: declare it there first",
    );
    expect(await refused({ parcel: 20000003, lines: LINES })).toBe(
      "usa2georgia: parcel 20000003 is declared in a currency this skill holds no rate for (its warehouse is TURKEY)",
    );
    expect(await refused({ parcel: 20000002, lines: [{ ...LINES[0], key: "books.example #A-0002 /1" }] })).toBe(
      "usa2georgia: books.example #A-0002 /1 is already in the ledger on boxette:10000001: one order line is in one parcel",
    );
    expect(readFileSync(ledgerFile(s.dir), "utf8").trim().split("\n").length).toBe(1);
  });

  test("a malformed entry stops before the sign-in", async () => {
    const s = setup();
    const r = await s.run(["ledger-add", join(s.dir, "missing.json")]);
    expect(r.err).toContain("cannot read");
    expect((await s.run(["ledger-add", s.entry([{ parcel: 20000002 }])])).err.trim()).toMatch(/entry\.json is not a JSON object$/);
    expect(s.fake.requests).toEqual([]);
  });
});
