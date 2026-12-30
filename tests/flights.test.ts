// flights.ts: a forwarder's arrival record, and the flights the dashboard's timeline draws, from
// parcel views alone. Pure.

import { describe, expect, test } from "bun:test";
import { arrivalRecord, lanes, parcelLandings, RECORD_MIN, RECORD_SIZE } from "../plugin/skills/amanati/scripts/dashboard/flights.ts";
import type { Landing, ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { lacking, type Loose } from "./specs.ts";

const view = (id: number, over: Loose<ParcelView> = {}): ParcelView =>
  lacking<ParcelView>({
    forwarder: "boxette",
    id,
    track: null,
    shop: "a.com",
    stage: "transit",
    declared: 1000,
    currency: "USD",
    freightPaid: null,
    heldAtCustoms: false,
    notDeclared: false,
    splitFlights: true,
    readyForPickup: false,
    since: null,
    ...over,
  });

const plus = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Delivered parcels, each landed `diff` days after the day it was expected.
const landed = (diffs: number[], forwarder = "boxette", from = 1000): ParcelView[] =>
  diffs.map((diff, n) => {
    const eta = plus("2026-06-01", n);
    return view(from + n, { forwarder, stage: "delivered", eta, landed: plus(eta, diff) });
  });

// Flights that landed, as a forwarder's notes tell them: so many days after the expected day, or
// only that they arrived (null). One a day from 1 June.
const noted = (afters: (number | null)[], origin: string | null = "DELAWARE"): Landing[] =>
  afters.map((after, n) => ({
    forwarder: "usa2georgia",
    origin,
    of: "flight",
    day: plus("2026-06-01", n),
    after: after ?? 0,
    stated: after !== null,
  }));

// Sorted: -6 -4 -3 -2 -2 -2 -1 0 0 1. The 10th percentile is the second (-4), the median the sixth (-2);
// 8 of the 10 landed between -4 and 0.
const RECORD = [0, -2, -6, 1, -2, -4, 0, -3, -1, -2];

describe("arrivalRecord", () => {
  test("from the parcels that landed: how early they came against the day expected, at the 10th percentile and the median, and the share inside that window", () => {
    expect(arrivalRecord(parcelLandings(landed(RECORD)))).toEqual({
      basis: 10,
      early: -4,
      likely: -2,
      inside: 80,
      unstated: 0,
      of: "parcel",
    });
  });

  // Seen 28-12-2026: "2 Jan, likely 2 Jan" over a record of 17 %.
  test("the window ends on the expected day; a record most of which came after it says no day is likely", () => {
    const [lane] = lanes(
      [...landed([-2, -1, 1, 1, 1, 2, 2, 3, 1, 2]), view(99, { stage: "transit", since: "2026-11-19", eta: "2026-11-30" })],
      "2026-11-20",
    );
    expect(lane).toMatchObject({ earliest: "2026-11-29", likely: null, expected: "2026-11-30", state: "due", inside: 20 });
    expect(arrivalRecord(parcelLandings(landed([1, 2, 3, 1, 2, 3, 1, 2, 3, 5])))).toEqual({
      basis: 10,
      early: 0,
      likely: null,
      inside: 0,
      unstated: 0,
      of: "parcel",
    });
  });

  // Seen 28-12-2026: "by 2 Jan" over a record of 20 %, where 30 % had landed by the expected day.
  test("where only one day is given, what came before it was within it too", () => {
    // Two of ten early, so the window is the expected day alone: the two are not counted against it.
    expect(arrivalRecord(parcelLandings(landed([-3, 0, 1, 1, 2, 2, 1, 3, 1, 2])))).toMatchObject({ early: 0, inside: 20 });
  });

  test("the share inside is rounded to the nearest whole percent", () => {
    // 8 of 12 a day early, 4 a day late: 66.67 % inside.
    expect(arrivalRecord(parcelLandings(landed([-1, -1, -1, -1, -1, -1, -1, -1, 1, 1, 1, 1])))).toEqual({
      basis: 12,
      early: -1,
      likely: -1,
      inside: 67,
      unstated: 0,
      of: "parcel",
    });
  });

  test(`fewer than ${RECORD_MIN} landings is no record; a parcel missing either day is not one`, () => {
    expect(arrivalRecord(parcelLandings(landed(RECORD.slice(1))))).toBeNull();
    expect(
      arrivalRecord(
        parcelLandings([
          ...landed(RECORD.slice(1)),
          view(1, { stage: "delivered", eta: "2026-06-01" }),
          view(2, { stage: "delivered", landed: "2026-06-01" }),
        ]),
      ),
    ).toBeNull();
  });

  test(`only the last ${RECORD_SIZE} landings count, by the day they landed`, () => {
    const old = landed(
      Array.from({ length: 15 }, () => -20),
      "boxette",
      1,
    ).map((v) => ({ ...v, eta: plus(v.eta!, -400), landed: plus(v.landed!, -400) }));
    const recent = landed(Array.from({ length: RECORD_SIZE }, (_, n) => -(n % 3)));
    expect(arrivalRecord(parcelLandings([...old, ...recent]))).toMatchObject({ basis: RECORD_SIZE, early: -2 });
  });

  test("a landing that said only that it arrived is in the basis, as on the day, and never inside: the share is a floor", () => {
    // Sorted -6 -4 -3 -2 -2 -1 -1 0 0 0, the three zeros only "Arrived.": early -4, likely -1; six of
    // the seven that gave a number landed in the window, so at least 60 % did.
    expect(arrivalRecord(noted([-6, -4, -3, -2, -2, -1, -1, null, null, null]))).toEqual({
      basis: 10,
      early: -4,
      likely: -1,
      inside: 60,
      unstated: 3,
      of: "flight",
    });
  });

  test("a record no landing of which gave a number is none", () => {
    expect(arrivalRecord(noted(Array.from({ length: 12 }, () => null)))).toBeNull();
    expect(arrivalRecord(noted([...Array.from({ length: 11 }, () => null), -1]))).toEqual({
      basis: 12,
      early: 0,
      likely: 0,
      inside: 8,
      unstated: 11,
      of: "flight",
    });
  });
});

describe("lanes", () => {
  const TODAY = "2026-11-29";
  const flying = (id: number, over: Loose<ParcelView> = {}): ParcelView =>
    view(id, { stage: "transit", since: "2026-11-19", eta: "2026-11-30", ...over });

  test("a lane is a flight: one forwarder's parcels in transit sharing an origin, a flight day and an expected day", () => {
    const ls = lanes(
      [flying(1), flying(2), flying(3, { eta: "2026-12-02" }), flying(4, { origin: "eu" }), flying(5, { forwarder: "camex" })],
      TODAY,
    );
    expect(ls.map((l) => [l.forwarder, l.origin, l.flew, l.expected, l.parcels])).toEqual([
      ["boxette", null, "2026-11-19", "2026-11-30", 2],
      ["boxette", "eu", "2026-11-19", "2026-11-30", 1],
      ["camex", null, "2026-11-19", "2026-11-30", 1],
      ["boxette", null, "2026-11-19", "2026-12-02", 1],
    ]);
  });

  test("only parcels in the air: none still abroad, none in Tbilisi, none delivered", () => {
    expect(
      lanes(
        [
          flying(1, { stage: "expected" }),
          flying(2, { stage: "warehouse" }),
          flying(3, { stage: "arrived" }),
          flying(4, { stage: "delivered" }),
        ],
        TODAY,
      ),
    ).toEqual([]);
    // In transit by its stage, but landed: its status's day is not a flight day.
    expect(lanes([flying(5, { since: "2026-11-28", landed: "2026-11-28" })], TODAY)).toEqual([]);
  });

  test("with a record, a window from the record's early day to the expected day, and the likely day inside it", () => {
    const [l] = lanes([...landed(RECORD), flying(1)], TODAY);
    expect(l).toEqual({
      key: "boxette||2026-11-19|2026-11-30",
      forwarder: "boxette",
      ahead: false,
      origin: null,
      flew: "2026-11-19",
      parcels: 1,
      earliest: "2026-11-26",
      likely: "2026-11-28",
      expected: "2026-11-30",
      state: "due",
      days: null,
      basis: 10,
      inside: 80,
      unstated: 0,
      recordOf: "parcel",
    });
  });

  test("the state, day by day: before the likely day, on it, after it, on the expected day, and late by so many days", () => {
    const state = (today: string) => lanes([...landed(RECORD), flying(1)], today).map((l) => [l.state, l.days])[0];
    expect(["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-04"].map(state)).toEqual([
      ["ahead", null],
      ["likely", null],
      ["due", null],
      ["due-today", null],
      ["late", 1],
      ["late", 4],
    ]);
  });

  test("another forwarder's record is not this one's: without one, the expected day alone, no likely day", () => {
    const [l] = lanes([...landed(RECORD, "camex"), flying(1)], TODAY);
    expect(l).toMatchObject({
      earliest: "2026-11-30",
      likely: null,
      expected: "2026-11-30",
      state: "due",
      basis: null,
      inside: null,
      unstated: null,
      recordOf: null,
    });
    expect(lanes([flying(1, { eta: TODAY })], TODAY)[0]!.state).toBe("due-today");
    // A forwarder may date a flight ahead: it has flown no days yet, not minus one.
    expect(lanes([flying(1, { eta: undefined, since: "2026-11-30" })], TODAY)[0]).toMatchObject({ state: "open", days: 0 });
  });

  test("no expected day: open, counting the days since the flight; no flight day either: unknown", () => {
    expect(
      lanes(
        [
          flying(1, { forwarder: "usa2georgia", eta: undefined, since: "2026-11-17" }),
          flying(2, { forwarder: "camex", eta: undefined, since: null }),
        ],
        TODAY,
      ).map((l) => [l.forwarder, l.state, l.days, l.earliest, l.likely, l.expected]),
    ).toEqual([
      ["usa2georgia", "open", 12, null, null, null],
      ["camex", "unknown", null, null, null, null],
    ]);
  });

  test("in order: those with an expected day, the earliest first; then open ones, the oldest flight first; then unknown ones", () => {
    const ls = lanes(
      [
        flying(1, { forwarder: "camex", eta: undefined, since: null }),
        flying(2, { forwarder: "usa2georgia", eta: undefined, since: "2026-11-18" }),
        flying(3, { eta: "2026-12-07", since: "2026-11-26" }),
        flying(4, { forwarder: "usa2georgia", eta: undefined, since: "2026-11-17" }),
        flying(5, { eta: "2026-11-30" }),
      ],
      TODAY,
    );
    expect(ls.map((l) => [l.forwarder, l.flew])).toEqual([
      ["boxette", "2026-11-19"],
      ["boxette", "2026-11-26"],
      ["usa2georgia", "2026-11-17"],
      ["usa2georgia", "2026-11-18"],
      ["camex", null],
    ]);
  });

  // As the page's top names them: what lands next is the first lane.
  test("of two flights the one likely to land sooner comes first, though its last day is the later one; past its likely day a flight goes by its last", () => {
    const given = [...parcelLandings(landed(Array.from({ length: 10 }, () => 0))), ...noted(Array.from({ length: 10 }, () => -6))];
    const order = (today: string) =>
      lanes(
        [flying(1, { eta: "2026-12-01" }), flying(2, { forwarder: "usa2georgia", origin: "DELAWARE", eta: "2026-12-04" })],
        today,
        given,
      ).map((l) => [l.forwarder, l.likely]);
    expect(order("2026-11-25")).toEqual([
      ["usa2georgia", "2026-11-28"],
      ["boxette", "2026-12-01"],
    ]);
    expect(order("2026-11-29").map(([forwarder]) => forwarder)).toEqual(["boxette", "usa2georgia"]);
  });

  test("a flight's record is its origin's, from the landings its forwarder gives: another origin's is not its own", () => {
    const from = (id: number, origin: string) => flying(id, { forwarder: "usa2georgia", origin });
    const given = [
      ...noted([-6, -4, -3, -2, -2, -1, -1, null, null, null]),
      ...noted(
        Array.from({ length: 10 }, () => -2),
        "GREECE",
      ),
    ];
    const ls = lanes([from(1, "DELAWARE"), from(2, "GREECE"), from(3, "TURKEY")], TODAY, given);
    expect(ls.map((l) => [l.origin, l.earliest, l.likely, l.state, l.basis, l.inside, l.unstated, l.recordOf])).toEqual([
      ["DELAWARE", "2026-11-26", "2026-11-29", "likely", 10, 60, 3, "flight"],
      ["GREECE", "2026-11-28", "2026-11-28", "due", 10, 100, 0, "flight"],
      ["TURKEY", "2026-11-30", null, "due", null, null, null, null],
    ]);
  });

  test("a parcel's record is its origin's too: the parcels that landed from one origin give its lanes theirs", () => {
    const from = (origin: string) => landed(RECORD, "camex").map((v) => ({ ...v, origin }));
    const ls = lanes(
      [...from("gb"), flying(1, { forwarder: "camex", origin: "gb" }), flying(2, { forwarder: "camex", origin: "de" })],
      TODAY,
    );
    expect(Object.fromEntries(ls.map((l) => [l.origin, [l.basis, l.recordOf]]))).toEqual({ gb: [10, "parcel"], de: [null, null] });
  });
});
