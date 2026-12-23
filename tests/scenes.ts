// scenes.ts — the dashboard's stand-in days: what the export is handed on a busy day, with one
// parcel, and with none. Every shop, order and code here is made up. The page's tests run its
// views on the rows the export builds from these, and tests/live/render-page.ts draws them.

import type { Line300 } from "../plugin/skills/amanati/scripts/core/customs.ts";
import { tbilisiDay } from "../plugin/skills/amanati/scripts/core/calendar.ts";
import { NO_EXTRAS, type DashboardInput, type Extras } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { Landing, ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";

export const SCENES = ["busy", "one", "empty"] as const;
export type SceneName = (typeof SCENES)[number];

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const LINE: Line300 = { limitGel: 300, rates: { USD: 2.5, GBP: 3.4 } };
const FORWARDERS = [
  { id: "boxette", name: "Boxette" },
  { id: "usa2georgia", name: "USA2Georgia" },
  { id: "camex", name: "Camex" },
];
// A carrier's code no carrier issued, ending in the four digits a label shows.
const track = (tail: number): string => `1Z999AA1000000${tail}`;

const view = (over: Partial<ParcelView> & Pick<ParcelView, "id" | "shop" | "stage">): ParcelView => ({
  forwarder: "boxette",
  track: track(over.id),
  declared: null,
  currency: "USD",
  freightPaid: null,
  heldAtCustoms: false,
  notDeclared: false,
  splitFlights: false,
  readyForPickup: false,
  since: null,
  ...over,
});

const entry = (v: ParcelView, at: string, titles: [string, number, number][]): [string, LedgerEntry] => [
  `${v.forwarder}:${v.id}`,
  {
    at,
    forwarder: v.forwarder,
    parcel: v.id,
    event: "create",
    trackCode: v.track,
    currency: v.currency,
    declared: v.declared,
    lines: titles.map(([title, qty, paid], n) => ({
      key: `${v.shop} #S${v.id} /${n + 1}`,
      title,
      qty,
      paid,
      declared: paid,
      categoryId: 17,
    })),
  } as LedgerEntry,
];

// A forwarder's landings of the last weeks, each against the day it had expected: what a lane's
// window is read from. Most land a day or two early, two of the 24 a day late.
const landed = (day: (n: number) => string): ParcelView[] =>
  Array.from({ length: 24 }, (_, n) =>
    view({
      id: 900 + n,
      shop: "landed.example",
      stage: "delivered",
      eta: day(-20 - n),
      landed: day(-20 - n - (n % 12 === 5 ? -1 : n % 4)),
    }),
  );

// A forwarder's flights that landed, as their notes tell them (USA2Georgia's, from one warehouse):
// one to seven days early, every fifteenth saying only that it arrived.
const flown = (day: (n: number) => string): Landing[] =>
  Array.from({ length: 30 }, (_, n) => ({
    forwarder: "usa2georgia",
    origin: "DELAWARE",
    of: "flight",
    day: day(-3 - n),
    after: n % 15 === 7 ? 0 : -(1 + ((n * 3) % 7)),
    stated: n % 15 !== 7,
  }));

// A year of parcel money by month, for a page whose add-on reads a budget.
export const monthsFrom = (at: string): Extras["months"] => {
  const [year, month] = tbilisiDay(at).split("-").map(Number);
  return Array.from({ length: 12 }, (_, n) => {
    const m = new Date(Date.UTC(year!, month! - 1 + n, 1));
    const imports = n === 0 ? 8091.93 : n === 1 ? 3088.36 : 1009.94 + (n % 3) * 180;
    const [vat, freight] = [n === 0 ? 370.44 : 113.23, n === 0 ? 1074.65 : 135.15 + (n % 4) * 60];
    return {
      month: m.toISOString().slice(0, 7),
      imports,
      vat,
      freight,
      total: Math.round((imports + vat + freight) * 100) / 100,
      owed: n === 0 ? 2140.5 : null,
    };
  });
};
export const withMonths = (at: string): Extras => ({
  ...NO_EXTRAS,
  months: monthsFrom(at),
  inputs: { ...NO_EXTRAS.inputs, months: ["a budget"] },
});

// The export's input for a scene, as of `at`: every day in it is counted from that moment's day
// in Tbilisi, so a scene drawn today is today's picture.
export function scene(name: SceneName, at: string, extras: Extras = NO_EXTRAS): DashboardInput {
  const today = Date.parse(`${tbilisiDay(at)}T00:00:00Z`);
  const day = (n: number): string => new Date(today + n * DAY_MS).toISOString().slice(0, 10);
  const fresh = { at: new Date(Date.parse(at) - HOUR_MS).toISOString(), unfiled: [] };
  const base = { forwarders: FORWARDERS, line: LINE, dismissed: [], extras, at };
  if (name === "empty") {
    return { ...base, parcels: [], ledger: new Map(), mail: fresh };
  }

  if (name === "one") {
    const only = view({ id: 4335, shop: "store.moma.org", stage: "transit", declared: 5178, since: day(-5), eta: day(6) });
    return {
      ...base,
      parcels: [only, ...landed(day)],
      ledger: new Map([
        entry(only, at, [
          ["Sky Umbrella", 1, 3600],
          ["Tote bag", 2, 1578],
        ]),
      ]),
      mail: fresh,
    };
  }

  const moma = view({ id: 4335, shop: "store.moma.org", stage: "transit", declared: 5178, since: day(-6), eta: day(5) });
  const books = view({ id: 7866, shop: "amazon.com", stage: "transit", declared: 9303, since: day(-6), eta: day(5) });
  const scents = view({ id: 6781, shop: "decants.example", stage: "transit", declared: 3906, since: day(-14), eta: day(-2) });
  const lucky = view({
    forwarder: "usa2georgia",
    id: 5758,
    shop: "perfume.example",
    stage: "transit",
    declared: 8762,
    since: day(-7),
    eta: day(7),
    origin: "DELAWARE",
  });
  const coat = view({
    forwarder: "camex",
    id: 7568,
    shop: "uniqlo.example",
    stage: "transit",
    declared: 3500,
    currency: "GBP",
    since: day(-4),
    origin: "gb",
  });
  const lens = view({
    id: 2222,
    shop: "lens.example",
    stage: "arrived",
    declared: 16820,
    since: day(-2),
    heldAtCustoms: true,
    freightPaid: true,
  });
  const vinyl = view({ id: 1111, shop: "vinyl.example", stage: "arrived", declared: 6000, since: day(-1), freightPaid: false });
  const zines = view({
    forwarder: "camex",
    id: 4004,
    shop: "zines.example",
    stage: "arrived",
    declared: 2800,
    currency: "GBP",
    since: day(-3),
    freightPaid: true,
    readyForPickup: true,
    origin: "gb",
  });
  const crystals = view({ id: 3333, shop: "crystals.example", stage: "warehouse", declared: 11604, since: day(-3) });
  const hoodie = view({ id: 4235, shop: "apparel.example", stage: "warehouse", declared: 7200, since: day(-2) });
  const cap = view({ id: 4236, shop: "apparel.example", stage: "expected", declared: 4800 });
  // The one parcel no order is on record for.
  const keys = view({ id: 992, shop: "keycaps.example", stage: "expected", declared: 4505, since: day(-3), track: track(1992) });
  const pins = view({ forwarder: "usa2georgia", id: 6666, shop: "pins.example", stage: "expected", notDeclared: true });
  const parcels: ParcelView[] = [moma, books, scents, lucky, coat, lens, vinyl, zines, crystals, hoodie, cap, keys, pins, ...landed(day)];
  const mailed = (order: string, subject: string, ago: number) => ({
    order,
    from: `orders@${order.split(" #")[0]}`,
    fromName: order.split(" #")[0]!,
    subject,
    date: `${day(-ago)}T09:00:00Z`,
    account: "main",
  });
  return {
    ...base,
    parcels,
    landings: flown(day),
    ledger: new Map([
      entry(moma, at, [
        ["Sky Umbrella", 1, 3600],
        ["Tote bag", 2, 1578],
      ]),
      entry(books, at, [
        ["The Art of the Dune Films", 1, 5400],
        ["Field notes, 3-pack", 1, 3903],
      ]),
      entry(lucky, at, [["Fantosmia, 50 ml", 1, 8762]]),
      entry(scents, at, [["Sample set, 8 vials", 1, 3906]]),
      entry(coat, at, [["Puffer jacket", 1, 3500]]),
      entry(lens, at, [["35 mm lens", 1, 16820]]),
      entry(vinyl, at, [["Soundtrack, 2 LP", 1, 6000]]),
      entry(zines, at, [["Zine, issue 39", 2, 2800]]),
      entry(crystals, at, [["Quartz point", 3, 11604]]),
      entry(hoodie, at, [["Hoodie", 1, 7200]]),
      entry(cap, at, [["Cap", 2, 4800]]),
      entry(pins, at, [["Enamel pin set", 1, 2400]]),
    ]),
    mail: {
      at: fresh.at,
      unfiled: [
        mailed("prints.example #1000000423", "Your order has shipped", 3),
        mailed("cards.example #3000000255", "Shipping soon: your order", 9),
        mailed("records.example #6000000253", "Order confirmed", 20),
      ],
    },
  };
}
