// Offline tests for dashboard-data.ts: the seven datasets of the parcel dashboard, from plain facts,
// and the check that keeps identity out of them.

import { describe, expect, test } from "bun:test";
import { boxetteView, type Limits, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import type { Landing, ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import type { Loose } from "./specs.ts";
import {
  buildDashboard as whole,
  leaksIn,
  NO_EXTRAS,
  SCHEMA,
  STALE_HOURS,
  TIER,
  TODO_KINDS,
  type DashboardInput,
  type Extras,
  type Secret,
} from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { UnfiledOrder } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";

const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const WAREHOUSE = "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK";
const READY = "COMMON_STATUS_READY_FOR_PICKUP";
const DELIVERED = "COMMON_STATUS_DELIVERED";
const TRACK = "1Z999AA10000002075";
const LIMITS: Limits = { limitGel: 300, rates: { USD: 2.5 }, insuranceAboveUsd: 300, services: {} };

// What an add-on names a shop: the labels below read "MoMA".
const EXTRAS: Extras = { ...NO_EXTRAS, shops: new Map([["store.moma.org", "MoMA"]]) };

// A parcel as Boxette lists it, seen through the seam the dashboard reads.
const parcel = (over: Loose<ListedParcel> & Record<string, unknown>): ParcelView =>
  boxetteView({
    shipmentId: 1,
    commonStatusCode: EXPECTED,
    onlineShop: "store.moma.org",
    declaredUsd: "120.00",
    isDeclared: true,
    services: [113, 209],
    trCode: TRACK,
    description: "",
    shipmentTypeId: 3,
    ...over,
  } as ListedParcel);

const moma: LedgerEntry = {
  at: "2026-11-17T10:00:00Z",
  forwarder: "boxette",
  parcel: 1,
  event: "create",
  trackCode: TRACK,
  currency: "USD",
  declared: 12000,
  lines: [
    { key: "store.moma.org #M1 /1", title: "Umbrella", qty: 1, paid: 8000, declared: 8000, categoryId: 17 },
    { key: "store.moma.org #M1 /2", title: "Bag", qty: 2, paid: 4000, declared: 4000, categoryId: 244 },
  ],
};

const AT = "2026-11-17T18:00:00Z";
// What a row that is about no waiting order says of one.
const NO_ORDER = { shop: null, order: null, last: null, name: null, others: 0 };

function input(over: Partial<DashboardInput> = {}): DashboardInput {
  return {
    parcels: [parcel({})],
    forwarders: [
      { id: "boxette", name: "Boxette" },
      { id: "camex", name: "Camex" },
    ],
    line: LIMITS,
    ledger: new Map([["boxette:1", moma]]),
    dismissed: [],
    mail: { at: "2026-11-17T17:00:00Z", unfiled: [] },
    extras: EXTRAS,
    at: AT,
    ...over,
  };
}

// Most tests here are about one row's kind, label and words: its tier has tests of its own.
const buildDashboard = (i: DashboardInput): ReturnType<typeof whole> => {
  const d = whole(i);
  return {
    ...d,
    todo: { ...d.todo, rows: d.todo.rows.map((r) => ({ kind: r.kind ?? null, label: r.label ?? null, text: r.text ?? null })) },
  };
};

const rowOf = (rows: Record<string, unknown>[], id: number) => rows.find((r) => r.parcel === id)!;

describe("parcels", () => {
  test("delivered parcels are left out; stages are named", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({}),
          parcel({ shipmentId: 2, commonStatusCode: WAREHOUSE }),
          parcel({ shipmentId: 3, commonStatusCode: DELIVERED }),
        ],
      }),
    );
    expect(d.parcels.rows.map((r) => [r.parcel, r.stage, r.place])).toEqual([
      [2, "warehouse", "abroad"],
      [1, "expected", "abroad"],
    ]);
    expect(d.parcels.meta.map((m) => m.label)).toEqual(["Exported", "Inputs"]);
  });

  test("a row: its label, value in its currency and in GEL, where it stands against the line, and since when", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ commonStatusDate: { date: "2026-11-16 10:00:00" } }),
          parcel({ shipmentId: 2, onlineShop: "other.example", declaredUsd: "115.00" }),
          parcel({ shipmentId: 3, onlineShop: "third.example", declaredUsd: "20.00" }),
        ],
      }),
    );
    expect(rowOf(d.parcels.rows, 1)).toEqual({
      ref: "boxette:1",
      forwarder: "Boxette",
      parcel: 1,
      label: "MoMA …2075",
      stage: "expected",
      place: "abroad",
      station: "shipped",
      name: "Umbrella",
      others: 1,
      shop: "MoMA",
      since: "2026-11-16",
      currency: "$",
      declaredGel: 300,
      lineState: "pays",
      vatGel: 74,
      vatIf: null,
      groupGel: null,
      groupVat: null,
      group: null,
      groupWith: null,
      freightPaid: false,
      heldAtCustoms: false,
      notDeclared: false,
      inLedger: true,
      lane: null,
      hue: 0,
      landsFrom: null,
      landsBy: null,
      lastDayOnly: false,
      ahead: false,
      arrival: null,
      arrivalDays: null,
      mark: null,
    });
    expect(rowOf(d.parcels.rows, 2)).toMatchObject({
      label: "other.example …2075",
      declaredGel: 287.5,
      lineState: "near",
      vatGel: null,
      inLedger: false,
    });
    expect(rowOf(d.parcels.rows, 3)).toMatchObject({ declaredGel: 50, lineState: "under", vatGel: null });
  });

  // 18 % of the declared GEL plus the 20 GEL fee, in whole ₾: it is an estimate until the arrival day's rate.
  test("the VAT of a parcel over the line is 18 % plus the fee, in whole GEL", () => {
    expect(rowOf(buildDashboard(input({ parcels: [parcel({ declaredUsd: "200.00" })] })).parcels.rows, 1).vatGel).toBe(110);
    expect(rowOf(buildDashboard(input({ parcels: [parcel({ declaredUsd: "123.45" })] })).parcels.rows, 1).vatGel).toBe(76); // 308.625 × 0.18 + 20 = 75.55
    expect(rowOf(buildDashboard(input({ parcels: [parcel({ declaredUsd: "121.00" })] })).parcels.rows, 1).vatGel).toBe(74); // 302.5 × 0.18 + 20 = 74.45, rounded, not up
  });

  // The page draws the rows as they come.
  test("the rows come as the page groups them: a stage unknown here on top, then Tbilisi, in transit, abroad (the warehouse before expected); by number within one", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ shipmentId: 6, commonStatusCode: "COMMON_STATUS_SOMETHING_NEW" }),
          parcel({ shipmentId: 5 }),
          parcel({ shipmentId: 4, commonStatusCode: WAREHOUSE }),
          parcel({ shipmentId: 3, commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" }),
          parcel({ shipmentId: 2, commonStatusCode: READY }),
          parcel({ shipmentId: 1, commonStatusCode: READY }),
        ],
      }),
    );
    expect(d.parcels.rows.map((r) => [r.parcel, r.stage, r.place])).toEqual([
      [6, "something_new", "other"],
      [1, "arrived", "tbilisi"],
      [2, "arrived", "tbilisi"],
      [3, "transit", "transit"],
      [4, "warehouse", "abroad"],
      [5, "expected", "abroad"],
    ]);
  });

  // What is in the air reads as its flights do, whoever carries it; elsewhere one forwarder's parcels stand together.
  test("within a place: in the air by flight, the next to land first; else by forwarder as the profile lists them, the warehouse before expected, the earliest day first", () => {
    const at = (id: number, day: string | null, over: Record<string, unknown> = {}) =>
      parcel({
        shipmentId: id,
        commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY",
        ...(day ? { commonStatusDate: { date: `${day} 10:00:00` } } : {}),
        ...over,
      });
    const camex = (p: ParcelView): ParcelView => ({ ...p, forwarder: "camex" });
    const d = buildDashboard(
      input({
        parcels: [
          camex(at(1, "2026-11-01")),
          at(2, null),
          at(3, "2026-11-12"),
          at(4, "2026-11-10"),
          at(5, "2026-11-01", { commonStatusCode: EXPECTED }),
          at(6, "2026-11-15", { commonStatusCode: WAREHOUSE }),
        ],
      }),
    );
    expect(d.parcels.rows.map((r) => [r.forwarder, r.parcel])).toEqual([
      ["Camex", 1],
      ["Boxette", 4],
      ["Boxette", 3],
      ["Boxette", 2],
      ["Boxette", 6],
      ["Boxette", 5],
    ]);
    const due = (p: ParcelView, eta: string): ParcelView => ({ ...p, eta });
    const flown = buildDashboard(
      input({ parcels: [due(at(1, "2026-11-10"), "2026-11-25"), camex(due(at(2, "2026-11-12"), "2026-11-19")), at(3, "2026-11-01")] }),
    );
    expect(flown.parcels.rows.map((r) => [r.parcel, r.landsBy])).toEqual([
      [2, "2026-11-19"],
      [1, "2026-11-25"],
      [3, null],
    ]);
    expect(flown.flights.rows.map((f) => f.expected)).toEqual(["2026-11-19", "2026-11-25", null]);
    // A forwarder the profile does not name keeps its id and comes after those it names.
    const inStock = { commonStatusCode: WAREHOUSE };
    const odd = buildDashboard(input({ parcels: [{ ...at(9, "2026-11-01", inStock), forwarder: "zzz" }, at(2, null, inStock)] }));
    expect(odd.parcels.rows.map((r) => r.forwarder)).toEqual(["Boxette", "zzz"]);
  });

  // The arrival day's rate has decided: the forwarder's own flags say what it decided.
  test("an arrived parcel pays or is under, never near; one in transit may still be near", () => {
    const at = (code: string, usd: string) =>
      rowOf(buildDashboard(input({ parcels: [parcel({ commonStatusCode: code, declaredUsd: usd, isPaid: true })] })).parcels.rows, 1)
        .lineState;
    expect(at(READY, "115.00")).toBe("under");
    expect(at(READY, "120.00")).toBe("pays");
    expect(at("COMMON_STATUS_SHIPPED_FROM_FCOUNTRY", "115.00")).toBe("near");
    // Exactly 5 % under the line (285 ₾ at 2.5) is near already; a cent less is under.
    expect(at("COMMON_STATUS_SHIPPED_FROM_FCOUNTRY", "114.00")).toBe("near");
    expect(at("COMMON_STATUS_SHIPPED_FROM_FCOUNTRY", "113.99")).toBe("under");
  });

  test("a label without a track code is the shop's name alone", () => {
    const d = buildDashboard(input({ parcels: [parcel({ trCode: null })] }));
    expect(rowOf(d.parcels.rows, 1).label).toBe("MoMA");
  });

  test("no parcel in flight is no rows, and no rate", () => {
    const d = buildDashboard(input({ parcels: [] }));
    expect(d.parcels.rows).toEqual([]);
    expect(d.lines.rows).toEqual([]);
    expect(d.rates.rows).toEqual([]);
  });

  // Service 209 ships them on different flights, so customs never sums them (ruled 15-11-2026).
  test("a same-store group is shown only when one of its parcels lacks 209, with the others named", () => {
    const parcels = [
      parcel({ declaredUsd: "60.00" }),
      parcel({ shipmentId: 2, declaredUsd: "70.00", onlineShop: "www.store.moma.org", trCode: "1Z0000000000001111", services: [113] }),
      parcel({ shipmentId: 3, declaredUsd: null, isDeclared: false }),
      parcel({ shipmentId: 4, onlineShop: "other.example", declaredUsd: "60.00" }),
    ];
    const d = buildDashboard(input({ parcels }));
    expect(rowOf(d.parcels.rows, 1)).toMatchObject({ lineState: "group", groupGel: 325, groupWith: "MoMA …1111" });
    expect(rowOf(d.parcels.rows, 4)).toMatchObject({ lineState: "under", groupGel: null, groupWith: null });

    const allSplit = buildDashboard(input({ parcels: parcels.map((p) => ({ ...p, splitFlights: true })) }));
    expect(rowOf(allSplit.parcels.rows, 1)).toMatchObject({ lineState: "under", groupGel: null, groupWith: null });
  });

  // One brand's site per country: a euro and a pound parcel are one store's, and their sum is in GEL.
  test("a same-store group in two currencies is summed in GEL, each at its own rate", () => {
    const at = (id: number, shop: string, currency: "EUR" | "GBP", amount: string, origin = "eu"): ParcelView => ({
      ...parcel({ shipmentId: id, onlineShop: shop, declaredUsd: amount, services: [113] }),
      forwarder: "camex",
      currency,
      origin,
    });
    const line = { limitGel: 300, rates: { USD: 2.5, EUR: 3, GBP: 4 } };
    const d = buildDashboard(input({ parcels: [at(1, "amazon.de", "EUR", "40.00"), at(2, "amazon.co.uk", "GBP", "50.00")], line }));
    expect(d.parcels.rows.map((r) => [r.parcel, r.declaredGel, r.lineState, r.groupGel])).toEqual([
      [1, 120, "group", 320],
      [2, 200, "group", 320],
    ]);
    // 40 € + 20 £ is 200 GEL: 60 of either money alone would not say so.
    const clear = buildDashboard(input({ parcels: [at(1, "amazon.de", "EUR", "40.00"), at(2, "amazon.co.uk", "GBP", "20.00")], line }));
    expect(clear.parcels.rows.map((r) => [r.lineState, r.groupGel])).toEqual([
      ["under", 200],
      ["under", 200],
    ]);
    // Two warehouses of one forwarder fly apart: their parcels are never one flight's.
    const apart = buildDashboard(
      input({ parcels: [at(1, "amazon.de", "EUR", "40.00"), at(2, "amazon.co.uk", "GBP", "50.00", "gb")], line }),
    );
    expect(apart.parcels.rows.map((r) => [r.lineState, r.groupGel])).toEqual([
      ["under", null],
      ["under", null],
    ]);
    // One declared before it arrived names no origin yet, and may fly from either.
    const unknown = buildDashboard(
      input({ parcels: [at(1, "amazon.de", "EUR", "40.00", ""), at(2, "amazon.co.uk", "GBP", "50.00", "gb")], line }),
    );
    expect(unknown.parcels.rows.map((r) => [r.lineState, r.groupGel])).toEqual([
      ["group", 320],
      ["group", 320],
    ]);
    // Between a gb and an eu parcel it may take either flight, never both: its row shows the fuller
    // one (120 + 120 GEL), not all three (80 + 120 + 120), which would read as near the line.
    const between = buildDashboard(
      input({
        parcels: [at(1, "amazon.co.uk", "GBP", "20.00", "gb"), at(2, "amazon.de", "EUR", "40.00", ""), at(3, "amazon.de", "EUR", "40.00")],
        line,
      }),
    );
    expect(between.parcels.rows.map((r) => [r.parcel, r.lineState, r.groupGel])).toEqual([
      [1, "under", 200],
      [2, "under", 240],
      [3, "under", 240],
    ]);
    // Two of no origin may take either flight together: each is in both of the other's groups.
    const two = buildDashboard(
      input({
        parcels: [
          at(1, "amazon.co.uk", "GBP", "20.00", "gb"),
          at(2, "amazon.de", "EUR", "40.00", ""),
          at(3, "amazon.de", "EUR", "40.00", ""),
          at(4, "amazon.de", "EUR", "10.00"),
        ],
        line,
      }),
    );
    expect(two.parcels.rows.map((r) => [r.parcel, r.lineState, r.groupGel])).toEqual([
      [1, "group", 320],
      [2, "group", 320],
      [3, "group", 320],
      [4, "under", 270],
    ]);
  });

  test("a group whose sum stays clear of the line is shown, and the parcel stays under", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ declaredUsd: "20.00", services: [113] }),
          parcel({ shipmentId: 2, declaredUsd: "30.00", trCode: "1Z0000000000001111" }),
        ],
      }),
    );
    expect(rowOf(d.parcels.rows, 1)).toMatchObject({ lineState: "under", groupGel: 125 });
  });

  test("a group that only nears the line, within 5 % under it, is still a group", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ declaredUsd: "60.00", services: [113] }),
          parcel({ shipmentId: 2, declaredUsd: "55.00", trCode: "1Z0000000000001111" }),
        ],
      }),
    );
    expect(rowOf(d.parcels.rows, 1)).toMatchObject({ lineState: "group", groupGel: 287.5 });
  });

  // Seen 28-12-2026: 297.92 over 198.62 and 99.29.
  test("a sum is what its parts, as printed, add up to; one that reaches the limit says the limit at least", () => {
    const pair = (a: string, b: string, rate: number) =>
      buildDashboard(
        input({
          parcels: [parcel({ declaredUsd: a, services: [113] }), parcel({ shipmentId: 2, declaredUsd: b, trCode: "1Z0000000000001111" })],
          line: { ...LIMITS, rates: { USD: rate } },
        }),
      ).parcels.rows.map((r) => [r.declaredGel, r.groupGel, r.lineState]);
    // 290.0488 ₾ rounds to 290.05; its parts are cut to 81.23 and 208.81.
    expect(pair("30.00", "77.12", 2.7077)).toEqual([
      [81.23, 290.04, "group"],
      [208.81, 290.04, "group"],
    ]);
    // 300.00456 ₾, over parts of 82.97 and 217.02.
    expect(pair("30.58", "79.98", 2.7135)).toEqual([
      [82.97, 300, "group"],
      [217.02, 300, "group"],
    ]);
  });

  // 25.00 $ at 2.6912 is 67.28 ₾ exactly, and 67.2799… in floating point.
  test("a value that comes to whole tetri is not cut by one", () => {
    const d = buildDashboard(input({ parcels: [parcel({ declaredUsd: "25.00" })], line: { ...LIMITS, rates: { USD: 2.6912 } } }));
    expect(rowOf(d.parcels.rows, 1).declaredGel).toBe(67.28);
  });

  // Customs sums only parcels that may still share a flight: one already on its way flies alone.
  test("a parcel in transit neither has nor joins a same-store group", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ declaredUsd: "60.00", services: [113], commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" }),
          parcel({ shipmentId: 2, declaredUsd: "70.00", trCode: "1Z0000000000001111" }),
        ],
      }),
    );
    expect(rowOf(d.parcels.rows, 1)).toMatchObject({ lineState: "under", groupGel: null, groupWith: null });
    expect(rowOf(d.parcels.rows, 2)).toMatchObject({ lineState: "under", groupGel: null, groupWith: null });
  });

  // Seen 28-12-2026: the warning went as the parcels took off together, which is when it comes true.
  test("same-store parcels in one lane are summed still; in two lanes, or with no day to tell their flights by, they are not", () => {
    const flown = (shipmentId: number, declaredUsd: string, days: { since: string | null; eta?: string }): ParcelView => ({
      ...parcel({ shipmentId, declaredUsd, services: [113], commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" }),
      ...days,
    });
    const said = (...parcels: ParcelView[]) =>
      buildDashboard(input({ parcels })).parcels.rows.map((r) => [r.parcel, r.lineState, r.groupGel, r.group]);
    const day = { since: "2026-11-16", eta: "2026-11-27" };
    const both = "boxette:1 boxette:2";
    expect(said(flown(1, "60.00", day), flown(2, "70.00", day))).toEqual([
      [1, "group", 325, both],
      [2, "group", 325, both],
    ]);
    const alone = [
      [1, "under", null, null],
      [2, "under", null, null],
    ];
    expect(said(flown(1, "60.00", day), flown(2, "70.00", { ...day, eta: "2026-11-28" }))).toEqual(alone);
    expect(said(flown(1, "60.00", { since: null }), flown(2, "70.00", { since: null }))).toEqual(alone);
    // An estimate alone tells flights apart: Camex's London flights name no day they left.
    expect(said(flown(1, "60.00", { ...day, since: null }), flown(2, "70.00", { ...day, since: null })).map((r) => r[1])).toEqual([
      "group",
      "group",
    ]);
    const split = [flown(1, "60.00", day), flown(2, "70.00", day)].map((p) => ({ ...p, splitFlights: true }));
    expect(said(...split)).toEqual(alone);
  });

  // Two forwarders are two flights.
  test("same-store parcels at two forwarders are not one group", () => {
    const camex: ParcelView = { ...parcel({ shipmentId: 2, declaredUsd: "70.00", trCode: "1Z0000000000001111" }), forwarder: "camex" };
    const d = buildDashboard(input({ parcels: [parcel({ declaredUsd: "60.00", services: [113] }), camex] }));
    expect(d.parcels.rows.map((r) => [r.ref, r.lineState, r.groupGel])).toEqual([
      ["boxette:1", "under", null],
      ["camex:2", "under", null],
    ]);
  });

  test("a parcel the ledger lacks says so; an undeclared one has null amounts, no line state, and a declare to-do", () => {
    const d = buildDashboard(input({ parcels: [parcel({}), parcel({ shipmentId: 4, declaredUsd: null, isDeclared: false })] }));
    expect(rowOf(d.parcels.rows, 1).inLedger).toBe(true);
    expect(rowOf(d.parcels.rows, 4)).toMatchObject({
      inLedger: false,
      declaredGel: null,
      lineState: null,
      vatGel: null,
      notDeclared: true,
    });
    expect(d.todo.rows).toContainEqual({ kind: "declare", label: "MoMA …2075", text: "NOT DECLARED" });
  });
});

describe("review 17-11-2026", () => {
  // Boxette may keep an amount on a parcel it marks undeclared; parcelCents and boxette.ts treat
  // isDeclared false as no value, so the dashboard does too, and its groups agree with them.
  test("isDeclared false is undeclared whatever declaredUsd holds; groups leave it out on both sides", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ shipmentId: 1, isDeclared: false, declaredUsd: "0.00" }),
          parcel({ shipmentId: 2, isDeclared: false, declaredUsd: "50.00" }),
          parcel({ shipmentId: 3, declaredUsd: "100.00" }),
        ],
      }),
    );
    expect(rowOf(d.parcels.rows, 1)).toMatchObject({ declaredGel: null, groupGel: null, notDeclared: true });
    expect(rowOf(d.parcels.rows, 2)).toMatchObject({ declaredGel: null, groupGel: null });
    expect(rowOf(d.parcels.rows, 3)).toMatchObject({ declaredGel: 250, groupGel: null });
  });

  // As boxette-rules.ts parcelCents reads it, the filing code's one rule.
  test("a parcel with isDeclared absent has no value", () => {
    const row = buildDashboard(input({ parcels: [parcel({ isDeclared: undefined, declaredUsd: "40.00" })] })).parcels.rows[0]!;
    expect(row.declaredGel).toBeNull();
  });

  test("a non-numeric declared amount has no value, not NaN", () => {
    const row = buildDashboard(input({ parcels: [parcel({ declaredUsd: "abc" })] })).parcels.rows[0]!;
    expect(row.declaredGel).toBeNull();
  });

  test("a status the skill does not know keeps its parcel, named by its own stage", () => {
    const d = buildDashboard(input({ parcels: [parcel({ commonStatusCode: "COMMON_STATUS_SOMETHING_NEW", isDetainedAtCustoms: true })] }));
    expect(d.parcels.rows.map((r) => r.stage)).toEqual(["something_new"]);
    expect(d.todo.rows.map((r) => r.kind)).toContain("customs");
  });
});

describe("lines, months and rates", () => {
  test("rates: one row per currency a parcel on its way is declared in", () => {
    const euro: ParcelView = { ...parcel({ shipmentId: 9, onlineShop: "shop.de" }), forwarder: "camex", currency: "EUR" };
    const d = buildDashboard(
      input({ parcels: [parcel({}), parcel({ shipmentId: 2 }), euro], line: { ...LIMITS, rates: { USD: 2.5, EUR: 2.9, GBP: 3.4 } } }),
    );
    expect(d.rates.rows).toEqual([
      { currency: "$", rate: 2.5 },
      { currency: "€", rate: 2.9 },
    ]);
  });

  test("a delivered parcel adds no rate and no lines", () => {
    const euro: ParcelView = {
      ...parcel({ shipmentId: 9, onlineShop: "shop.de", commonStatusCode: DELIVERED }),
      forwarder: "camex",
      currency: "EUR",
    };
    const d = buildDashboard(
      input({ parcels: [parcel({ commonStatusCode: DELIVERED }), euro], line: { ...LIMITS, rates: { USD: 2.5, EUR: 2.9 } } }),
    );
    expect(d.rates.rows).toEqual([]);
    expect(d.lines.rows).toEqual([]);
  });
});

describe("limits", () => {
  test("one row: the customs line, the VAT rate and fee, when it was exported and how long it stays fresh, whether or not a parcel is on its way", () => {
    const expected = [
      { line: 300, vatPercent: 18, feeGel: 20, nearPercent: 5, exportedAt: AT, staleHours: STALE_HOURS, budget: false, schema: SCHEMA },
    ];
    expect(buildDashboard(input()).limits.rows).toEqual(expected);
    expect(buildDashboard(input({ parcels: [] })).limits.rows).toEqual(expected);
    expect(STALE_HOURS).toBe(48);
  });
});

describe("what needs the user: status's whole list", () => {
  const order = (id: string, over: Record<string, string> = {}) => ({
    order: `brandname.com #${id}`,
    from: "orders@brandname.com",
    fromName: "Brand Name",
    subject: `Jane, your order #${id} shipped`,
    date: "2026-11-12T08:00:00Z",
    account: "gmail",
    ...over,
  });

  test("ready for pick-up and stuck, in status's words without the name, which is the label", () => {
    const d = buildDashboard(
      input({
        parcels: [
          parcel({ shipmentId: 1, commonStatusCode: READY, isPaid: true, commonStatusDate: { date: "2026-11-16 10:00:00" } }),
          parcel({
            shipmentId: 2,
            commonStatusCode: WAREHOUSE,
            trCode: "1Z999AA10000000002",
            commonStatusDate: { date: "2026-11-05 10:00:00" },
          }),
        ],
        ledger: new Map([
          ["boxette:1", moma],
          ["boxette:2", { ...moma, parcel: 2, trackCode: "1Z999AA10000000002" }],
        ]),
      }),
    );
    expect(d.todo.rows).toEqual([
      { kind: "pick-up", label: "MoMA …2075", text: "ready for pick-up since 16 Nov" },
      { kind: "stuck", label: "MoMA …0002", text: "at the forwarder's warehouse for 12 days (since 5 Nov): ask the forwarder" },
    ]);
  });

  test("a pick-up day still to come is from that day, and its parcel is not in Tbilisi since then", () => {
    const of = (date: string) => {
      const d = whole(input({ parcels: [parcel({ shipmentId: 1, commonStatusCode: READY, isPaid: true, commonStatusDate: { date } })] }));
      return [d.todo.rows.find((r) => r.kind === "pick-up")!.detail, d.parcels.rows[0]!.since];
    };
    expect([of("2026-11-16 10:00:00"), of("2026-11-17 10:00:00"), of("2026-11-20 10:00:00")]).toEqual([
      ["since 16 Nov", "2026-11-16"],
      ["since 17 Nov", "2026-11-17"],
      ["from 20 Nov", null],
    ]);
  });

  test("a parcel its forwarder does not date is stuck by the day it was recorded, in status's words", () => {
    const d = buildDashboard(
      input({
        parcels: [parcel({ shipmentId: 1 })],
        ledger: new Map([["boxette:1", moma]]),
        recorded: new Map([["boxette:1", "2026-10-26"]]),
      }),
    );
    expect(d.todo.rows).toEqual([
      { kind: "stuck", label: "MoMA …2075", text: "on record for 22 days (since 26 Oct) and still expected: ask the shop where it is" },
    ]);
  });

  test("a live parcel its carrier handed on is said as what it arrived as, from the hand-offs status keeps", () => {
    const YT = "YT2600000000000001";
    const SWX = "SWX260000000000000099";
    const parcels = [
      parcel({ shipmentId: 1, trCode: YT }),
      parcel({
        shipmentId: 2,
        trCode: SWX,
        commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
        isDeclared: false,
        declaredUsd: null,
        onlineShop: "",
      }),
    ];
    const ledger = new Map([["boxette:1", { ...moma, trackCode: YT }]]);
    const gap = (over: Partial<DashboardInput>) =>
      whole(input({ parcels, ledger, ...over })).todo.rows.find((r) => r.ref === "boxette:2" && r.kind !== "declare")!;
    expect(gap({})).toMatchObject({ kind: "ledger-gap", text: "no order on record", detail: "no order on record" });
    const stuck = (over: Partial<DashboardInput>) =>
      buildDashboard(input({ parcels, ledger, recorded: new Map([["boxette:1", "2026-10-01"]]), ...over })).todo.rows.filter(
        (r) => r.kind === "stuck",
      ).length;
    expect([stuck({}), stuck({ handoffs: [{ code: YT, carrier: "YunExpress", next: SWX, nextCarrier: "US SWIFTX" }] })]).toEqual([1, 0]);
    // Its order is on record, so the page asks for it to be moved and not what the parcel is.
    expect(gap({ handoffs: [{ code: YT, carrier: "YunExpress", next: SWX, nextCarrier: "US SWIFTX" }] })).toMatchObject({
      kind: "renumbered",
      text: "arrived as boxette:1 (store.moma.org #M1), which YunExpress handed to US SWIFTX under this code",
      detail: "filed as Boxette parcel 1",
    });
  });

  test("a live parcel under a code its order was filed with before asks for that order to be moved", () => {
    const CODE = "9300120111400000001234";
    const parcels = [
      parcel({ shipmentId: 6, trCode: "BXN0000000001", commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" }),
      parcel({
        shipmentId: 5,
        trCode: `42019720${CODE}`,
        commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
        isDeclared: false,
        declaredUsd: null,
        onlineShop: "",
      }),
    ];
    const ledger = new Map([["boxette:6", { ...moma, parcel: 6, trackCode: "BXN0000000001" }]]);
    // The box it was put on is found once delivered too, though the page draws no delivered parcel.
    for (const box of [parcels[0]!, parcel({ shipmentId: 6, trCode: "BXN0000000001", commonStatusCode: DELIVERED })]) {
      const rows = whole(input({ parcels: [box, parcels[1]!], ledger, ended: [{ ...moma, parcel: 4, trackCode: CODE }] })).todo.rows;
      expect(rows.find((r) => r.ref === "boxette:5" && r.kind !== "declare")).toMatchObject({
        kind: "renumbered",
        detail: "filed as Boxette parcel 6",
      });
    }
  });

  test("a live parcel the ledger lacks is a to-do, by its label, unless dismissed; no command reaches the page", () => {
    const parcels = [parcel({ shipmentId: 3 }), parcel({ shipmentId: 4, trCode: "1Z999AA10000004444" })];
    const d = buildDashboard(
      input({ parcels, ledger: new Map(), dismissed: [{ at: "x", event: "not-filed", forwarder: "boxette", parcel: 4, reason: "r" }] }),
    );
    expect(d.todo.rows).toEqual([{ kind: "ledger-gap", label: "MoMA …2075", text: "no order on record" }]);
    expect(JSON.stringify(d.todo.rows)).not.toMatch(/`|ledger-add|dismiss|update \d/);
  });

  // Nobody can act on it: it is a row under Customs, drawn from the parcel's own line state.
  test("a parcel near the line, alone or with its group, is no to-do", () => {
    expect(buildDashboard(input({ parcels: [parcel({ declaredUsd: "115.00" })] })).todo.rows).toEqual([]);
    const group = buildDashboard(
      input({
        parcels: [
          parcel({ declaredUsd: "60.00", services: [113] }),
          parcel({ shipmentId: 2, declaredUsd: "70.00", trCode: "1Z0000000000001111" }),
        ],
        ledger: new Map([
          ["boxette:1", moma],
          ["boxette:2", { ...moma, parcel: 2 }],
        ]),
      }),
    );
    expect(group.parcels.rows.map((r) => r.lineState)).toEqual(["group", "group"]);
    expect(group.todo.rows).toEqual([]);
  });

  test("order mail with no parcel is a to-do naming the order and its mail's day, never its subject; one filed or dismissed since is not", () => {
    const mail = { at: "2026-11-17T17:00:00Z", unfiled: [order("1001"), order("1002"), order("1003")] };
    const filed: LedgerEntry = { ...moma, parcel: 7, lines: [{ ...moma.lines[0]!, key: "brandname.com #1002 /1" }] };
    const d = buildDashboard(
      input({
        mail,
        ledger: new Map([
          ["boxette:1", moma],
          ["boxette:7", filed],
        ]),
        dismissed: [{ at: "x", event: "not-filed", order: "brandname.com #1003", reason: "digital" }],
      }),
    );
    expect(d.todo.rows).toEqual([{ kind: "unfiled-mail", label: "brandname.com #1001", text: "shipped, not filed (mail of 12 Nov)" }]);
    expect(JSON.stringify(d)).not.toContain("Jane");
  });

  test("an order is a to-do however old its mail, and one added by hand says no day", () => {
    const old = { ...order("1004"), date: "2026-08-01 09:00+00:00" };
    const added = { ...order("1005"), from: "@brandname.com", fromName: "", subject: "added by hand", date: "", account: "" };
    const d = buildDashboard(input({ mail: { at: "2026-11-17T17:00:00Z", unfiled: [old, added] } }));
    expect(d.todo.rows).toEqual([
      { kind: "unfiled-mail", label: "brandname.com #1004", text: "shipped, not filed (mail of 1 Aug)" },
      { kind: "unshipped", label: "brandname.com #1005", text: "not shipped yet" },
    ]);
  });

  test("a mail search older than a day, or never run, is itself a to-do, so nothing is claimed over mail not read", () => {
    const stale = (mail: DashboardInput["mail"]) => buildDashboard(input({ mail })).todo.rows;
    expect(stale({ at: "2026-11-14T17:00:00Z", unfiled: [] })).toEqual([
      { kind: "stale", label: null, text: "Order mail was last searched 3 days ago" },
    ]);
    expect(stale({ at: "2026-11-16T12:00:00Z", unfiled: [] })).toEqual([
      { kind: "stale", label: null, text: "Order mail was last searched 1 day ago" },
    ]);
    expect(stale(null)).toEqual([{ kind: "stale", label: null, text: "Order mail has never been searched" }]);
    expect(stale({ at: "2026-11-16T19:00:00Z", unfiled: [] })).toEqual([]);
    // Exactly a day old is not yet stale; 1.6 days is still "1 day".
    expect(stale({ at: "2026-11-16T18:00:00Z", unfiled: [] })).toEqual([]);
    expect(stale({ at: "2026-11-16T03:36:00Z", unfiled: [] })).toEqual([
      { kind: "stale", label: null, text: "Order mail was last searched 1 day ago" },
    ]);
  });

  test("nothing waiting is an empty list", () => {
    expect(buildDashboard(input()).todo.rows).toEqual([]);
  });

  test("no errand counts days, which would be false the next morning: it names the day", () => {
    const old = parcel({
      shipmentId: 1,
      commonStatusDate: { date: "2026-10-26 00:00:00.000000" },
      commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
    });
    const d = whole(input({ parcels: [old], ledger: new Map(), mail: { at: "2026-11-14T10:00:00Z", unfiled: [] } }));
    expect(d.todo.rows.map((r) => [r.kind, r.detail])).toEqual([
      ["stuck", "at the forwarder's warehouse since 26 Oct: ask the forwarder"],
      ["ledger-gap", "no order on record"],
      ["stale", "last searched 14 Nov"],
    ]);
  });

  test("every kind the list can carry is named in TODO_KINDS", () => {
    expect(TODO_KINDS).toEqual([
      "customs",
      "declare",
      "pay-freight",
      "pick-up",
      "stuck",
      "ledger-gap",
      "unfiled-mail",
      "unshipped",
      "fix-record",
      "import",
      "answer",
      "check",
      "sync",
      "customs-unread",
      "renumbered",
      "stale",
    ]);
  });

  // "you": the user's own errand. "yes": done for the user, on the user's word. "wait": nobody's move but a shop's.
  test("every kind has its tier: what the user does, what waits for the user's yes, what waits on a shop", () => {
    expect(TIER).toEqual({
      customs: "you",
      "customs-unread": "you",
      "pay-freight": "you",
      "pick-up": "you",
      stuck: "you",
      answer: "you",
      check: "you",
      declare: "yes",
      "ledger-gap": "yes",
      renumbered: "yes",
      "unfiled-mail": "yes",
      "fix-record": "yes",
      import: "yes",
      sync: "yes",
      stale: "yes",
      unshipped: "wait",
    });
    expect(Object.keys(TIER).sort()).toEqual([...TODO_KINDS].sort());
  });
});

describe("two forwarders", () => {
  // Seen 28-12-2026: £29.00 said as €29.00, since a Camex parcel whose currency cannot be read is taken for a euro one.
  test("what an item cost is in its order's own currency, whatever the forwarder's list says", () => {
    const d = whole(
      input({ parcels: [parcel({ shipmentId: 1 })], ledger: new Map([["boxette:1", { ...moma, parcel: 1, currency: "GBP" }]]) }),
    );
    expect(d.parcels.rows[0]!.currency).toBe("$");
    expect(d.lines.rows.map((l) => l.currency)).toEqual(["£", "£"]);
  });

  test("one parcel number at two forwarders: each its own to-do, label, row and lines, with its currency", () => {
    const camex: ParcelView = {
      ...parcel({ shipmentId: 100, commonStatusCode: READY, isPaid: false, onlineShop: "shop.de", trCode: "LZ9999" }),
      forwarder: "camex",
      currency: "EUR",
    };
    const box = parcel({ shipmentId: 100, commonStatusCode: READY, isPaid: false });
    const ledger = new Map([
      ["boxette:100", { ...moma, parcel: 100 }],
      [
        "camex:100",
        {
          ...moma,
          forwarder: "camex",
          parcel: 100,
          currency: "EUR" as const,
          lines: [{ ...moma.lines[0]!, key: "shop.de #D1 /1", title: "Lampe" }],
        },
      ],
    ]);
    const d = buildDashboard(input({ parcels: [box, camex], ledger, line: { ...LIMITS, rates: { USD: 2.5, EUR: 2.9 } } }));
    expect(
      d.todo.rows
        .filter((r) => r.kind === "pay-freight")
        .map((r) => r.label)
        .sort(),
    ).toEqual(["MoMA …2075", "shop.de …9999"]);
    expect(d.parcels.rows.map((r) => [r.ref, r.forwarder, r.currency]).sort()).toEqual([
      ["boxette:100", "Boxette", "$"],
      ["camex:100", "Camex", "€"],
    ]);
    expect(d.lines.rows.filter((l) => l.ref === "camex:100")).toEqual([
      { id: "camex:100/1", ref: "camex:100", title: "Lampe", qty: 1, paid: 80, currency: "€", month: null, state: null },
    ]);
  });
});

// The timeline's lanes (flights.ts), the forwarder by its name and its place in the profile, and
// the day the export calls today: the page computes no day.
describe("flights", () => {
  const FLYING = "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY";
  const flying = (id: number) =>
    parcel({
      shipmentId: id,
      commonStatusCode: FLYING,
      commonStatusDate: { date: "2026-11-10 08:00:00" },
      receiveTcountryExpectedDate: { date: "2026-11-21 00:00:00.000000" },
    });

  test("a flight dated ahead has not flown: its lane and its parcels say so, until the day comes", () => {
    const ahead = (at: string) => {
      const d = whole(input({ parcels: [flying(1)], at }));
      return [d.flights.rows[0]!.ahead, d.parcels.rows[0]!.ahead];
    };
    expect(ahead("2026-11-09T10:00:00Z")).toEqual([true, true]);
    expect(ahead("2026-11-09T21:00:00Z")).toEqual([false, false]); // the 10th in Tbilisi
  });

  test("a row per flight, with the export's day in Tbilisi", () => {
    // 18:00 UTC on the 17th is 22:00 in Tbilisi: still the 17th; 21:00 UTC is the 18th there.
    const rows = (at: string) => whole(input({ parcels: [flying(1), flying(2), parcel({ shipmentId: 3 })], at })).flights.rows;
    expect(rows(AT)).toEqual([
      {
        lane: "boxette||2026-11-10|2026-11-21",
        forwarder: "Boxette",
        hue: 0,
        flew: "2026-11-10",
        ahead: false,
        parcels: 2,
        earliest: "2026-11-21",
        likely: null,
        expected: "2026-11-21",
        state: "due",
        days: null,
        basis: null,
        inside: null,
        unstated: null,
        recordOf: null,
        lastDayOnly: true,
        recordFrom: null,
        today: "2026-11-17",
      },
    ]);
    expect(rows("2026-11-17T21:00:00Z")[0]!.today).toBe("2026-11-18");
  });

  test("only the last day is left once the first has passed, or where the forwarder has no record; a flight and its parcels say so alike", () => {
    const early: Landing[] = Array.from({ length: 10 }, (_, n) => ({
      forwarder: "boxette",
      origin: null,
      of: "parcel",
      day: `2026-10-${String(10 + n)}`,
      after: -4,
      stated: true,
    }));
    const said = (at: string, landings: Landing[]) => {
      const { flights, parcels } = whole(input({ parcels: [flying(1)], landings, at }));
      return [flights.rows[0]!.earliest, flights.rows[0]!.lastDayOnly, parcels.rows[0]!.lastDayOnly];
    };
    expect(said("2026-11-17T10:00:00Z", early)).toEqual(["2026-11-17", false, false]); // 17–21, on its first day
    expect(said("2026-11-18T10:00:00Z", early)).toEqual(["2026-11-17", true, true]);
    expect(said("2026-11-17T10:00:00Z", [])).toEqual(["2026-11-21", true, true]);
  });

  test("elsewhere than in the air the longest in its stage comes first, and one of no day last", () => {
    const at = (id: number, since: string | null) => ({ ...parcel({ shipmentId: id }), since });
    const rows = whole(input({ parcels: [at(1, null), at(2, "2026-11-12"), at(3, "2026-11-03")] })).parcels.rows;
    expect(rows.map((r) => r.ref)).toEqual(["boxette:3", "boxette:2", "boxette:1"]);
  });

  // USA2Georgia's flights land from several warehouses, each with its own record.
  test("a record of flights says the place it rests on, as a word; one of parcels, and a lane with no record, none", () => {
    const at = (n: number, stated = true): Landing => ({
      forwarder: "usa2georgia",
      origin: "DELAWARE",
      of: "flight",
      day: `2026-10-${String(10 + n).padStart(2, "0")}`,
      after: stated ? -2 : 0,
      stated,
    });
    const u2g = { ...flying(1), forwarder: "usa2georgia", origin: "DELAWARE" };
    const landings = [...Array.from({ length: 9 }, (_, n) => at(n)), at(9, false)];
    const [row] = whole(input({ parcels: [u2g], landings })).flights.rows;
    expect(row).toMatchObject({
      earliest: "2026-11-19",
      likely: "2026-11-19",
      basis: 10,
      inside: 90,
      unstated: 1,
      recordOf: "flight",
      recordFrom: "Delaware",
    });
    const named = (origin: string) =>
      whole(input({ parcels: [{ ...u2g, origin }], landings: landings.map((l) => ({ ...l, origin })) })).flights.rows[0]!.recordFrom;
    expect([named("NEW JERSEY"), named("Hong Kong"), named("uk")]).toEqual(["New Jersey", "Hong Kong", "uk"]);
    expect(whole(input({ parcels: [{ ...u2g, origin: "TURKEY" }], landings })).flights.rows[0]!.recordFrom).toBeNull();
  });

  test("a forwarder's hue is its place in the profile; one the profile does not name comes after", () => {
    const camex = { ...flying(1), forwarder: "camex" };
    const odd = { ...flying(2), forwarder: "zzz" };
    expect(whole(input({ parcels: [camex, odd] })).flights.rows.map((r) => [r.forwarder, r.hue])).toEqual([
      ["Camex", 1],
      ["zzz", 2],
    ]);
  });

  // So a lane can unfold onto its parcels, and they onto their order lines.
  test("a parcel in the air names its lane; one still abroad, or landed, none", () => {
    const office = parcel({
      shipmentId: 3,
      commonStatusCode: "COMMON_STATUS_RECEIVED_OUTSTOCK",
      commonStatusDate: { date: "2026-11-16 08:00:00" },
    });
    const d = whole(input({ parcels: [flying(1), parcel({ shipmentId: 2 }), office] }));
    expect(d.parcels.rows.map((r) => [r.parcel, r.lane])).toEqual([
      [1, "boxette||2026-11-10|2026-11-21"],
      [3, null],
      [2, null],
    ]);
    expect(d.flights.rows.map((r) => r.lane)).toEqual(["boxette||2026-11-10|2026-11-21"]);
  });

  test("no parcel in the air: no row", () => {
    expect(whole(input()).flights.rows).toEqual([]);
  });
});

// What a page from 4.8.0 on reads beside the fields an older deployed page does. A refresh must
// still draw on that older page, so these are only ever added: no older field changes its meaning.
describe("what a newer page reads", () => {
  const FLYING = "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY";
  const flying = (id: number, expected: string) =>
    parcel({
      shipmentId: id,
      commonStatusCode: FLYING,
      commonStatusDate: { date: "2026-11-10 08:00:00" },
      receiveTcountryExpectedDate: { date: `${expected} 00:00:00.000000` },
    });
  const all = (over: Partial<DashboardInput>) => whole(input(over));

  test("the limits row says which shape the export has, so an older page can say it is older than its data", () => {
    expect(all({}).limits.rows[0]!.schema).toBe(SCHEMA);
    expect(SCHEMA).toBe(6);
  });

  test("a parcel's station: shipped and at the warehouse are two places, where `place` has one", () => {
    const at = (shipmentId: number, commonStatusCode: string) => parcel({ shipmentId, commonStatusCode });
    const d = all({ parcels: [at(1, EXPECTED), at(2, WAREHOUSE), flying(3, "2026-11-21"), at(4, READY), at(5, "COMMON_STATUS_NEW")] });
    const said = new Map(d.parcels.rows.map((r) => [r.parcel, [r.station, r.place]]));
    expect(said).toEqual(
      new Map([
        [1, ["shipped", "abroad"]],
        [2, ["warehouse", "abroad"]],
        [3, ["air", "transit"]],
        [4, ["tbilisi", "tbilisi"]],
        [5, ["other", "other"]],
      ]),
    );
  });

  test("a parcel is called by its dearest item, with how many others it holds, and its shop as the add-on names it", () => {
    const dearest = { ...moma, lines: [...moma.lines, { ...moma.lines[0]!, key: "store.moma.org #M1 /3", title: "Lamp", paid: 9000 }] };
    const said = (ledger: DashboardInput["ledger"], over = {}) => {
      const { name, others, shop } = all({ ledger, parcels: [parcel(over)] }).parcels.rows[0]!;
      return [name, others, shop];
    };
    expect(said(new Map([["boxette:1", moma]]))).toEqual(["Umbrella", 1, "MoMA"]);
    expect(said(new Map([["boxette:1", dearest]]))).toEqual(["Lamp", 2, "MoMA"]);
    expect(said(new Map())).toEqual([null, 0, "MoMA"]);
    expect(said(new Map(), { onlineShop: "https://www.shop.example/" })).toEqual([null, 0, "shop.example"]);
    expect(said(new Map(), { onlineShop: "" })).toEqual([null, 0, null]);
  });

  test("parcels customs could sum say which they are, and what VAT and the fee would be if they reached the line", () => {
    const d = all({
      parcels: [
        parcel({ shipmentId: 1, declaredUsd: "80.00", services: [113] }),
        parcel({ shipmentId: 2, declaredUsd: "60.00", services: [113] }),
        parcel({ shipmentId: 3, declaredUsd: "116.00", onlineShop: "near.example" }),
        parcel({ shipmentId: 4, declaredUsd: "20.00", onlineShop: "under.example" }),
        parcel({ shipmentId: 5, declaredUsd: "200.00", onlineShop: "over.example" }),
      ],
    });
    // 140 USD at 2.5 is 350 GEL: 63 of VAT and the fee of 20. 116 USD is 290 and pays nothing: reaching
    // the line it pays that of 300, 54 and 20.
    expect(d.parcels.rows.map((r) => [r.parcel, r.lineState, r.group, r.vatIf, r.vatGel])).toEqual([
      [1, "group", "boxette:1 boxette:2", 83, null],
      [2, "group", "boxette:1 boxette:2", 83, null],
      [3, "near", null, 74, null],
      [4, "under", null, null, null],
      [5, "pays", null, null, 110],
    ]);
  });

  test("what a sum would pay is the sum's own, also where one of its parcels nears the line or pays by itself", () => {
    const vatOf = (first: string, second: string) =>
      all({
        parcels: [
          parcel({ shipmentId: 1, declaredUsd: first, services: [113] }),
          parcel({ shipmentId: 2, declaredUsd: second, services: [113] }),
        ],
      }).parcels.rows.map((r) => [r.lineState, r.vatIf, r.groupVat]);
    // 232 USD at 2.5 is 580 GEL: 104.4 of VAT and the fee of 20. 256 USD is 640: 115.2 and 20.
    expect(vatOf("116.00", "116.00")).toEqual([
      ["near", 74, 124],
      ["near", 74, 124],
    ]);
    expect(vatOf("140.00", "116.00")).toEqual([
      ["pays", null, 135],
      ["near", 74, 135],
    ]);
    expect(vatOf("80.00", "60.00")).toEqual([
      ["group", 83, 83],
      ["group", 83, 83],
    ]);
    expect(vatOf("20.00", "20.00")).toEqual([
      ["under", null, null],
      ["under", null, null],
    ]);
  });

  test("a group that stays clear of the line says its members and no VAT", () => {
    const small = (shipmentId: number) => parcel({ shipmentId, declaredUsd: "20.00", services: [113] });
    const d = all({ parcels: [small(1), small(2)] });
    expect(d.parcels.rows.map((r) => [r.group, r.vatIf])).toEqual([
      ["boxette:1 boxette:2", null],
      ["boxette:1 boxette:2", null],
    ]);
  });

  describe("an order with no parcel", () => {
    const mailed = (order: string, over: Partial<UnfiledOrder> = {}): UnfiledOrder => ({
      order,
      from: `orders@${order.split(" #")[0]}`,
      fromName: "",
      subject: "Thank you",
      date: "2026-11-12T10:00:00Z",
      account: "mail",
      ...over,
    });
    const said = (unfiled: UnfiledOrder[], over: Partial<DashboardInput> = {}) =>
      all({ mail: { at: input().at, unfiled }, ...over })
        .todo.rows.filter((r) => r.kind === "unshipped" || r.kind === "unfiled-mail")
        .map((r) => [r.shop, r.order, r.last, r.name, r.others]);
    const named = (...names: [string, { name: string; others: number }][]): Partial<DashboardInput> => ({
      extras: { ...EXTRAS, names: new Map(names) },
    });
    const lamp = { name: "Brass lamp", others: 2 };

    test("says its shop, its number and the day of its last mail", () => {
      expect(said([mailed("mail.shop.example #AB1001")])).toEqual([["shop.example", "AB1001", "2026-11-12", null, 0]]);
      expect(said([mailed("news.moma.org #AB1001")])).toEqual([["MoMA", "AB1001", "2026-11-12", null, 0]]);
      expect(said([mailed("shop.example #AB1001", { date: "", account: "" })])).toEqual([["shop.example", "AB1001", null, null, 0]]);
    });

    test("through a relay, says the shop the mail names, or none", () => {
      const relayed = (fromName: string) => said([mailed("shopifyemail.com #AB1001", { fromName })])[0]![0];
      expect(relayed("ZEB Store via Shopify")).toBe("ZEB Store");
      expect(relayed("orders@zeb.example")).toBeNull();
      expect(relayed("")).toBeNull();
    });

    test("is called by its items where an add-on holds the order, whichever of the shop's hosts mailed", () => {
      expect(said([mailed("mail.shop.example #AB1001")], named(["store.shop.example #AB1001", lamp]))[0]!.slice(3)).toEqual([
        "Brass lamp",
        2,
      ]);
      expect(said([mailed("amazon.co.uk #111-0000001-0000001")], named(["amazon.com #111-0000001-0000001", lamp]))[0]!.slice(3)).toEqual([
        "Brass lamp",
        2,
      ]);
      const zeb = mailed("shopifyemail.com #AB1001", { fromName: "ZEB" });
      expect(said([zeb], named(["zebtec.example #AB1001", lamp]))[0]!.slice(3)).toEqual(["Brass lamp", 2]);
    });

    // Seen 28-12-2026: uniqlo.eu mails an order placed at another of the shop's sites.
    test("is called by its items where the shop mails from another of its sites", () => {
      expect(said([mailed("brandname.eu #AB1001")], named(["brandname.com #AB1001", lamp]))[0]!.slice(3)).toEqual(["Brass lamp", 2]);
    });

    test("is not called by another order of its shop, nor another shop's of the same number", () => {
      expect(said([mailed("shop.example #AB1001")], named(["shop.example #AB1002", lamp]))[0]!.slice(3)).toEqual([null, 0]);
      expect(said([mailed("shop.example #AB1001")], named(["other.example #AB1001", lamp]))[0]!.slice(3)).toEqual([null, 0]);
    });

    test("is called by the user's word where no add-on holds it", () => {
      const typed = mailed("shop.example #AB1001", { name: "Zine, issue 40" });
      expect(said([typed])[0]!.slice(3)).toEqual(["Zine, issue 40", 0]);
      expect(said([typed], named(["shop.example #AB1001", lamp]))[0]!.slice(3)).toEqual(["Brass lamp", 2]);
    });

    // One name must not stop the page, as one order's number must not.
    test("shows no name, shop or number that holds a secret, and the export stays clean", () => {
      const secrets: Secret[] = [
        { kind: "track code", value: TRACK },
        { kind: "mailbox login", value: "janeroe" },
      ];
      const unfiled = [
        mailed(`shop.example #${TRACK}`, { name: "for jane.roe@mail.example" }),
        mailed("janeroe.example #AB1001", { name: `box ${TRACK}` }),
        mailed("fine.example #AB1002"),
      ];
      const over = { ...named(["fine.example #AB1002", { name: "Jane Roe's lamp", others: 1 }]), secrets };
      expect(said(unfiled, over)).toEqual([
        ["shop.example", null, "2026-11-12", null, 0],
        [null, "AB1001", "2026-11-12", null, 0],
        ["fine.example", "AB1002", "2026-11-12", null, 0],
      ]);
      expect(leaksIn(all({ mail: { at: input().at, unfiled }, ...over }), secrets)).toEqual([]);
    });

    test("a name of an add-on's that holds a secret gives way to the user's own", () => {
      const typed = mailed("shop.example #AB1001", { name: "Zine, issue 40" });
      const over = named(["shop.example #AB1001", { name: "for a@mail.example", others: 3 }]);
      expect(said([typed], over)[0]!.slice(3)).toEqual(["Zine, issue 40", 0]);
    });

    test("a name is one line, with nothing that could pass for a command", () => {
      expect(said([mailed("shop.example #AB1001", { name: 'A "12in" LP\n`rm`' })])[0]![3]).toBe('A "12in" LP rm');
    });

    test("a row about a parcel says none of these: its parcel does", () => {
      const row = all({ parcels: [parcel({ commonStatusCode: READY, isPaid: true })] }).todo.rows.find((r) => r.kind === "pick-up")!;
      expect([row.shop, row.order, row.last, row.name, row.others]).toEqual([null, null, null, null, 0]);
    });
  });

  test("a parcel in the air says when it lands, as its lane does; one not in the air says nothing", () => {
    const d = all({ parcels: [flying(1, "2026-11-21"), flying(2, "2026-11-15"), parcel({ shipmentId: 3 })] });
    expect(d.parcels.rows.map((r) => [r.parcel, r.landsFrom, r.landsBy, r.arrival, r.arrivalDays])).toEqual([
      [2, "2026-11-15", "2026-11-15", "late", 2],
      [1, "2026-11-21", "2026-11-21", "due", null],
      [3, null, null, null, null],
    ]);
    const lane = d.flights.rows.find((r) => r.lane === rowOf(d.parcels.rows, 1).lane)!;
    expect([lane.earliest, lane.expected, lane.state, lane.days]).toEqual(["2026-11-21", "2026-11-21", "due", null]);
  });

  test("a parcel that has landed and is not yet handed over says the day it landed, is in no lane, and is in Tbilisi", () => {
    const office = parcel({
      shipmentId: 4,
      commonStatusCode: "COMMON_STATUS_RECEIVED_OUTSTOCK",
      commonStatusDate: { date: "2026-11-16 08:00:00" },
    });
    const row = all({ parcels: [office] }).parcels.rows[0]!;
    expect([row.place, row.station, row.lane, row.landsFrom, row.landsBy, row.arrival, row.arrivalDays]).toEqual([
      "transit",
      "tbilisi",
      null,
      "2026-11-16",
      "2026-11-16",
      "landed",
      null,
    ]);
  });

  test("a parcel that has landed is never near the limit: the rate of its landing day has decided", () => {
    const near = { declaredUsd: "116.00", commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" };
    const landed = { ...near, commonStatusCode: "COMMON_STATUS_RECEIVED_OUTSTOCK", commonStatusDate: { date: "2026-11-16 08:00:00" } };
    const state = (over: Record<string, unknown>) => all({ parcels: [parcel(over)] }).parcels.rows[0]!.lineState;
    expect([state(near), state(landed), state({ ...landed, declaredUsd: "140.00" })]).toEqual(["near", "under", "pays"]);
  });

  test("a parcel ready to pick up is past landing: it says no day and no arrival", () => {
    const ready = parcel({ shipmentId: 5, commonStatusCode: READY, readyForPickupDate: { date: "2026-11-16 08:00:00" } });
    const row = all({ parcels: [ready] }).parcels.rows[0]!;
    expect([row.place, row.landsFrom, row.landsBy, row.arrival]).toEqual(["tbilisi", null, null, null]);
  });

  test("a parcel carries its forwarder's hue, the one its lane is drawn in", () => {
    const camex = { ...flying(1, "2026-11-21"), forwarder: "camex" };
    const d = all({ parcels: [camex, parcel({ shipmentId: 2 })] });
    expect(d.parcels.rows.map((r) => [r.forwarder, r.hue])).toEqual([
      ["Camex", 1],
      ["Boxette", 0],
    ]);
    expect(d.flights.rows.map((r) => r.hue)).toEqual([1]);
  });

  test("a to-do row: the mark it is drawn with, the parcel it is about, and only what its verb does not say", () => {
    const d = all({
      parcels: [
        parcel({ shipmentId: 1, commonStatusCode: READY, isPaid: true, commonStatusDate: { date: "2026-11-16 10:00:00" } }),
        parcel({ shipmentId: 2, commonStatusCode: "COMMON_STATUS_DELIVERY_REQUEST", trCode: "1Z999AA10000000002", isPaid: false }),
        parcel({ shipmentId: 3, trCode: "1Z999AA10000000003", isDeclared: false }),
        parcel({
          shipmentId: 4,
          commonStatusCode: WAREHOUSE,
          trCode: "1Z999AA10000000004",
          commonStatusDate: { date: "2026-11-05 10:00:00" },
        }),
      ],
      ledger: new Map([
        ["boxette:1", moma],
        ["boxette:2", { ...moma, parcel: 2 }],
        ["boxette:4", { ...moma, parcel: 4 }],
      ]),
      mail: {
        at: "2026-11-17T17:00:00Z",
        unfiled: [
          {
            order: "a.example #1001",
            from: "o@a.example",
            fromName: "A",
            subject: "Your order shipped",
            date: "2026-11-12T08:00:00Z",
            account: "m",
          },
          {
            order: "b.example #1002",
            from: "o@b.example",
            fromName: "B",
            subject: "Order confirmed",
            date: "2026-11-13T08:00:00Z",
            account: "m",
          },
        ],
      },
    });
    expect(d.todo.rows.map((r) => [r.kind, r.mark, r.ref, r.detail])).toEqual([
      ["pay-freight", "move", "boxette:2", null],
      ["pick-up", "move", "boxette:1", "since 16 Nov"],
      ["stuck", "blocked", "boxette:4", "at the forwarder's warehouse since 5 Nov: ask the forwarder"],
      ["declare", "yes", "boxette:3", null],
      ["ledger-gap", "yes", "boxette:3", "no order on record"],
      ["unfiled-mail", "yes", null, "mail of 12 Nov"],
      ["unshipped", "wait", null, "mail of 13 Nov"],
    ]);
    // An older page reads `text`, which says what it always said.
    expect(d.todo.rows.map((r) => r.text)).toEqual([
      "in Tbilisi with freight unpaid",
      "ready for pick-up since 16 Nov",
      "at the forwarder's warehouse for 12 days (since 5 Nov): ask the forwarder",
      "NOT DECLARED",
      "no order on record",
      "shipped, not filed (mail of 12 Nov)",
      "not shipped yet (mail of 13 Nov)",
    ]);
  });

  test("a parcel held at customs is blocked, and says nothing more: its verb has said it", () => {
    const held = parcel({ commonStatusCode: "COMMON_STATUS_DELIVERY_REQUEST", isPaid: true, isDetainedAtCustoms: true });
    const row = all({ parcels: [held] }).todo.rows.find((r) => r.kind === "customs");
    expect(row && [row.mark, row.ref, row.detail]).toEqual(["blocked", "boxette:1", null]);
  });

  test("a parcel customs asks something of says what, and where to answer it", () => {
    const held = {
      ...parcel({ shipmentId: 1, commonStatusCode: READY, isPaid: true }),
      heldAtCustoms: true,
      customsAsks: { what: ["Revenue Service fee"], where: "shop.example/customs" },
    };
    const row = all({ parcels: [held] }).todo.rows.find((r) => r.kind === "customs");
    expect(row && [row.mark, row.text, row.detail]).toEqual([
      "blocked",
      "held at customs: Revenue Service fee (answer it at shop.example/customs)",
      "Revenue Service fee (answer it at shop.example/customs)",
    ]);
  });

  test("a parcel whose customs page could not be read says so, without the reason", () => {
    const customsUnread = { where: "shop.example/customs", why: "HTTP 500" };
    const unread = { ...parcel({ commonStatusCode: READY, isPaid: true }), customsUnread, readyForPickup: false };
    const d = all({ parcels: [unread] });
    const said = "what customs asks could not be read: look at shop.example/customs";
    // Nothing says customs holds it, so it is not the page's red one: the user looks.
    const [row] = d.todo.rows;
    expect([row?.kind, row?.tier, row?.mark, row?.text, row?.detail]).toEqual(["customs-unread", "you", "move", said, said]);
    expect(d.parcels.rows.map((p) => [p.heldAtCustoms, p.mark])).toEqual([[false, "move"]]);
    expect(all({ parcels: [{ ...unread, heldAtCustoms: true }] }).todo.rows[0]).toMatchObject({ kind: "customs", mark: "blocked" });
  });

  test("a declared parcel whose value cannot be read is the user's to check, not one to declare", () => {
    const unread = { ...parcel({ commonStatusCode: WAREHOUSE }), declared: null };
    const [row] = all({ parcels: [unread] }).todo.rows;
    expect([row?.kind, row?.tier, row?.mark, row?.detail]).toEqual([
      "check",
      "you",
      "move",
      "its declared value cannot be read: check it against the 300 GEL limit by hand",
    ]);
    const undeclared = all({ parcels: [{ ...unread, notDeclared: true }] }).todo.rows;
    expect(undeclared.map((r) => [r.kind, r.tier, r.detail])).toEqual([["declare", "yes", null]]);
  });

  // One failed read of a forwarder's customs page is a row for each parcel it has on the way.
  test("what could not be read comes after the errands that are known", () => {
    const customsUnread = { where: "shop.example/customs", why: "HTTP 500" };
    const unread = [1, 2, 3].map((shipmentId) => ({
      ...parcel({ shipmentId, commonStatusCode: READY, isPaid: true }),
      customsUnread,
      readyForPickup: false,
    }));
    const pickUp = parcel({ shipmentId: 4, commonStatusCode: READY, isPaid: true });
    const held = { ...parcel({ shipmentId: 5, commonStatusCode: READY, isPaid: true }), heldAtCustoms: true, readyForPickup: false };
    const rows = all({ parcels: [...unread, pickUp, held], ledger: new Map() }).todo.rows.filter((r) => r.tier === "you");
    expect(rows.map((r) => r.kind)).toEqual(["customs", "pick-up", "customs-unread", "customs-unread", "customs-unread"]);
  });

  test("an add-on's row is drawn with its kind's mark and says what the add-on wrote", () => {
    const extras: Extras = { ...EXTRAS, todo: () => [{ kind: "answer", tier: TIER.answer, label: "MoMA …2075", text: "Which month?" }] };
    expect(all({ extras }).todo.rows).toEqual([
      {
        kind: "answer",
        tier: "you",
        label: "MoMA …2075",
        text: "Which month?",
        detail: "Which month?",
        mark: "move",
        ref: null,
        ...NO_ORDER,
      },
    ]);
  });

  test("an add-on is told a parcel's dearest item, or its forwarder's number for one the ledger lacks; a row about one marks it", () => {
    const told: string[] = [];
    const extras: Extras = {
      ...EXTRAS,
      todo: (labelOf) => {
        told.push(labelOf.get("boxette:1")!, labelOf.get("boxette:2")!);
        return [{ kind: "answer", tier: TIER.answer, label: labelOf.get("boxette:1")!, text: "Which month?", ref: "boxette:1" }];
      },
    };
    const d = all({ extras, parcels: [parcel({}), parcel({ shipmentId: 2, trCode: "1Z999AA10000000002" })] });
    const [first, second] = d.parcels.rows as [Record<string, unknown>, Record<string, unknown>];
    expect(told).toEqual(["Umbrella", "Boxette parcel 2"]);
    expect(second.name).toBeNull();
    expect([first.mark, d.todo.rows.find((r) => r.kind === "answer")!.ref]).toEqual(["move", "boxette:1"]);
  });

  test("a flagged parcel carries its most urgent row's mark; one nothing waits on carries none", () => {
    const d = all({
      parcels: [
        parcel({ shipmentId: 1 }),
        parcel({ shipmentId: 2, commonStatusCode: READY, isPaid: true, trCode: "1Z999AA10000000002" }),
        parcel({ shipmentId: 3, trCode: "1Z999AA10000000003", isDeclared: false }),
      ],
      ledger: new Map([
        ["boxette:1", moma],
        ["boxette:3", { ...moma, parcel: 3 }],
      ]),
    });
    expect(d.parcels.rows.map((r) => [r.parcel, r.mark])).toEqual([
      [2, "move"],
      [1, null],
      [3, "yes"],
    ]);
  });
});

describe("nothing identifying leaves in the file", () => {
  const SECRETS: Secret[] = [
    { kind: "track code", value: TRACK },
    { kind: "room code", value: "BX5555" },
    { kind: "mailbox login", value: "jane.roe" },
  ];
  const hits = (over: Partial<DashboardInput>) => leaksIn(buildDashboard(input(over)), SECRETS);

  test("the fixture's own export is clean: labels carry four digits, never the code", () => {
    expect(hits({})).toEqual([]);
  });

  test("in an item's title, in another case, with a space or hyphens inside", () => {
    const titled = (code: string) =>
      hits({ ledger: new Map([["boxette:1", { ...moma, lines: [{ ...moma.lines[0]!, title: `Umbrella ${code}` }] }]]) });
    expect(titled(`${TRACK.toLowerCase().slice(0, 6)} ${TRACK.toLowerCase().slice(6)}`)).toEqual([
      "parcels row 1 name: a full track code (…2075)",
      "lines row 1 title: a full track code (…2075)",
    ]);
    expect(titled(TRACK.replace(/(.{4})/g, "$1-"))).toEqual([
      "parcels row 1 name: a full track code (…2075)",
      "lines row 1 title: a full track code (…2075)",
    ]);
  });

  // An order's number and its sender's name are a stranger's words, and one mail must not stop the page.
  test("an order whose name holds a secret is shown without its number, or without its shop too", () => {
    const from = (order: string, fromName = ""): UnfiledOrder => ({
      order,
      from: `x@${order.split(" #")[0]}`,
      fromName,
      subject: "Your order",
      date: "2026-11-20T10:00:00Z",
      account: "mail",
    });
    const unfiled = [
      from(`shop.example #${TRACK}`),
      from("janeroe.example #AB1001"),
      from("shopifyemail.com #AB1002", "jane.roe@mail.example"),
    ];
    const over = { mail: { at: input().at, unfiled }, secrets: SECRETS };
    const labels = (o: Partial<DashboardInput>) =>
      buildDashboard(input(o))
        .todo.rows.filter((r) => r.kind === "unshipped")
        .map((r) => r.label);
    expect(labels(over)).toEqual(["shop.example", "an order", "the shop #AB1002 (via shopifyemail.com)"]);
    expect(hits(over)).toEqual([]);
    expect(hits({ mail: over.mail })).toHaveLength(2);
    expect(labels({ mail: { ...over.mail, unfiled: [from("shop.example #AB1001")] }, secrets: SECRETS })).toEqual(["shop.example #AB1001"]);
  });

  test("every column is read, one the export gains later included", () => {
    const d = buildDashboard(input());
    const grown = { ...d, parcels: { ...d.parcels, rows: d.parcels.rows.map((r) => ({ ...r, comment: `left at ${TRACK}` })) } };
    expect(leaksIn(grown, SECRETS)).toEqual(["parcels row 1 comment: a full track code (…2075)"]);
  });

  // "…2075" is a label's own tail, and "MoMA 2" would be found in "MoMA …2075" if five characters counted.
  test("a code is looked for from six letters and digits on", () => {
    expect(
      leaksIn(buildDashboard(input()), [
        { kind: "room code", value: "MoMA2" },
        { kind: "track code", value: "" },
      ]),
    ).toEqual([]);
    expect(leaksIn(buildDashboard(input()), [{ kind: "room code", value: "MoMA20" }])).toEqual(["parcels row 1 label: a room code"]);
  });

  test("a parcel with no shop is named by its number, never by a blank", () => {
    const d = buildDashboard(input({ parcels: [parcel({ onlineShop: null, trCode: null })], ledger: new Map() }));
    expect(d.todo.rows).toEqual([{ kind: "ledger-gap", label: "parcel 1", text: "no order on record" }]);
  });

  test("a value just under the line never prints as the line", () => {
    const d = buildDashboard(input({ parcels: [parcel({ declaredUsd: "109.99" })], line: { ...LIMITS, rates: { USD: 2.7275 } } }));
    expect(rowOf(d.parcels.rows, 1)).toMatchObject({ declaredGel: 299.99, lineState: "near" });
  });

  test("an order whose stored mail date does not parse is still listed", () => {
    const mail = {
      at: "2026-11-17T17:00:00Z",
      unfiled: [
        {
          order: "brandname.com #1001",
          from: "orders@brandname.com",
          fromName: "Brand Name",
          subject: "Order #1001",
          date: "",
          account: "gmail",
        },
      ],
    };
    expect(buildDashboard(input({ mail })).todo.rows).toEqual([
      { kind: "unshipped", label: "brandname.com #1001", text: "not shipped yet" },
    ]);
  });
});
