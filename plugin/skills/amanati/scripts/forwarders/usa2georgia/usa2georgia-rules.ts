// usa2georgia-rules.ts — USA2Georgia's parcels as its API lists them (forwarders/usa2georgia.md):
// one list per stage, read into rows and then into the views every forwarder gives; and what a
// declaration there is made of: its product codes, its shops, the declaration it stores. Pure.
//
// A list that does not read as a whole is refused, never returned short: a parcel missing from it
// reads as "nothing on its way".

import { ParcelError } from "../../core/errors.ts";
import { CENTS, type Currency } from "../../core/money.ts";
import { type Landing, type ParcelView, type STAGES, UNSAID_ASK } from "../../core/parcel.ts";
import { normalizeStored, sameTrack } from "../../core/track.ts";
import { U2G_TABLE } from "./usa2georgia-profile.ts";

export const U2G_ID = "usa2georgia";
export const U2G_NAME = "USA2Georgia";

type Stage = (typeof STAGES)[number];

// `packages/<path>`, in the order a parcel passes them. The first two answer {packages}; from the
// flight on, {shipments: [{hawb, packages}]}, a shipment being one flight's parcels for one pick-up.
export const LISTS: readonly { path: string; stage: Stage }[] = [
  { path: "awaiting", stage: "expected" },
  { path: "warehouse", stage: "warehouse" },
  { path: "in-transit", stage: "transit" },
  { path: "arrived", stage: "arrived" },
  { path: "received", stage: "delivered" },
];

// The most rows one request is given, whatever it asks for (read live 19-11-2026).
export const PAGE = 100;

// The money a warehouse's parcels are declared in. Turkey's and China's are in currencies this
// skill holds no rate for: such a parcel is listed without a value.
const ORIGIN_CURRENCY: Readonly<Record<string, Currency>> = { DELAWARE: "USD", GREECE: "EUR" };
export const currencyOf = (origin: string): Currency | null => ORIGIN_CURRENCY[origin] ?? null;
// The warehouse an order in this money ships to, which a new parcel is added under.
export const originOf = (currency: Currency): string | null =>
  Object.keys(ORIGIN_CURRENCY).find((o) => ORIGIN_CURRENCY[o] === currency) ?? null;

export type U2gParcel = {
  id: number;
  stage: Stage;
  track: string | null;
  alias: string | null; // a second track code the site holds for some parcels, another carrier's (who gives it is not known)
  shop: string | null;
  comment: string | null; // the note its card shows
  priced: boolean; // a declared total is stored, whatever its money
  declared: number | null; // minor units of `currency`
  currency: Currency | null;
  origin: string; // the warehouse, as the API names it: "DELAWARE"
  flight: string | null; // its flight's number (hawb), once it is on one
  shipment: number | null; // its shipment there: the parcels cleared and picked up together, of which a flight may hold two
};

// Whether a parcel is on a flight, in the air or landed: from there on it is cleared by customs.
export const onFlight = (p: U2gParcel): boolean => p.stage === "transit" || p.stage === "arrived";

// Whether `code` is a parcel's: its track code, or its second one.
export const holdsTrack = (p: U2gParcel, code: string | null): boolean =>
  [p.track, p.alias].some((held) => sameTrack(code, normalizeStored(held)));

const fail = (list: string, what: string): never => {
  throw new ParcelError(
    `USA2Georgia's ${list} list did not read as expected (${what}): its API changed, and this version of Amanati cannot read it`,
  );
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

// "46.98" → 4698, "109.8" → 10980; null, empty or zero is no declaration.
function minor(price: unknown, list: string): number | null {
  if (price === null || price === undefined || price === "") {
    return null;
  }

  if (!/^\d+(\.\d{1,2})?$/.test(String(price))) {
    fail(list, `a price given as ${JSON.stringify(price)}`);
  }

  return Math.round(Number(price) * CENTS) || null;
}

type Shipment = Pick<U2gParcel, "flight" | "shipment">;
const shipmentIdOf = (row: Record<string, unknown>): number | null =>
  Number.isInteger(row.shipmentId) ? (row.shipmentId as number) : null;

function parcel(row: unknown, list: string, stage: Stage, on: Shipment): U2gParcel {
  if (!isObject(row) || !Number.isInteger(row.packageId) || typeof row.country !== "string") {
    fail(list, "a parcel without its id or its warehouse");
  }

  const r = row as {
    packageId: number;
    country: string;
    tracking?: unknown;
    aliasTracking?: unknown;
    shipperName?: unknown;
    comment?: unknown;
    price?: unknown;
  };
  const amount = minor(r.price, list);
  const currency = currencyOf(r.country);

  return {
    id: r.packageId,
    stage,
    track: text(r.tracking),
    alias: text(r.aliasTracking),
    shop: text(r.shipperName),
    comment: text(r.comment),
    priced: amount !== null,
    declared: currency ? amount : null,
    currency,
    origin: r.country,
    ...on,
  };
}

// One page of a list: its parcels, how many of the list's own units it held (parcels, or
// shipments from the flight on: what `offset` counts), and the two totals the answer states.
export type Page = { parcels: U2gParcel[]; units: number; unitCount: number; parcelCount: number };

export function parsePage(data: unknown, path: string): Page {
  const stage = LISTS.find((l) => l.path === path)?.stage ?? fail(path, "not a parcel list");
  if (!isObject(data) || !Number.isInteger(data.packageCount)) {
    fail(path, "no parcel count");
  }

  const d = data as { packages?: unknown; shipments?: unknown; packageCount: number; shipmentCount?: unknown };
  if (Array.isArray(d.packages)) {
    return {
      parcels: d.packages.map((row) => parcel(row, path, stage, { flight: null, shipment: null })),
      units: d.packages.length,
      unitCount: d.packageCount,
      parcelCount: d.packageCount,
    };
  }

  if (!Array.isArray(d.shipments) || !Number.isInteger(d.shipmentCount)) {
    fail(path, "neither parcels nor counted shipments");
  }

  const parcels = (d.shipments as unknown[]).flatMap((s) => {
    if (!isObject(s) || !Array.isArray(s.packages)) {
      fail(path, "a shipment without its parcels");
    }

    const row = s as { packages: unknown[]; hawb?: unknown; shipmentId?: unknown };
    const on = { flight: text(row.hawb), shipment: shipmentIdOf(row) };
    return row.packages.map((p) => parcel(p, path, stage, on));
  });

  return { parcels, units: (d.shipments as unknown[]).length, unitCount: d.shipmentCount as number, parcelCount: d.packageCount };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number | string): string => String(n).padStart(2, "0");

// "November 18, 2026" → 2026-11-18; a month it does not know is no day.
const DAY = /([A-Z][a-z]+) (\d{1,2}), (\d{4})/;
const dayOf = (m: RegExpExecArray | null): string | null => {
  const month = m ? MONTHS.indexOf(m[1]!) : -1;
  return m && month >= 0 ? `${m[3]}-${pad(month + 1)}-${pad(m[2]!)}` : null;
};

// A flight in the air says when it is expected in Tbilisi, in its comment: "Expected Arrival: December 2,
// 2026. ", or when late "… Expected package delivery date: December 10, 2026. ". A landed one says
// "Arrived …" and gives none (read 29-11-2026 across the list's 100 flights).
const EXPECTED = new RegExp(`(?:Expected Arrival|Expected package delivery date): ${DAY.source}\\.`);
// A landed one says how it came against that day, then the day its parcels are handed out: "Arrived
// 4 Day Earlier. Delivery of Parcels Will Start from December 16, 2026, at 4:00 PM.", or only
// "Arrived. Delivery …" (read 23-12-2026 across the list's 100 flights: 67 and 18, "Day" always singular).
const LANDED = new RegExp(`^Arrived(?: (\\d+) Days? Earlier)?\\. Delivery of Parcels Will Start from ${DAY.source},`);

// `landing`: a landed flight's, from its comment and the warehouse it flew from (`country`).
export type Flight = { left: string; eta: string | null; landing?: Landing };

function landingOf(comments: string, country: unknown): Landing | null {
  const m = LANDED.exec(comments);
  const day = m ? dayOf(DAY.exec(m[0])) : null;
  if (!m || !day || typeof country !== "string" || country.trim() === "") {
    return null;
  }

  const stated = m[1] !== undefined;
  return { forwarder: U2G_ID, origin: country, of: "flight", day, after: stated ? 0 - Number(m[1]) : 0, stated };
}

// `shipments/hawb/list`: the latest flights, the day each left and the day it is expected, or how it
// landed. A flight it does not name, or whose day of leaving is written another way, is not one.
export function parseFlights(data: unknown): Map<string, Flight> {
  const days = new Map<string, Flight>();
  const flights = isObject(data) && Array.isArray(data.shipments) ? data.shipments : [];
  for (const f of flights) {
    const left =
      isObject(f) && typeof f.hawb === "string" && typeof f.hawbDate === "string"
        ? dayOf(new RegExp(`^${DAY.source}$`).exec(f.hawbDate))
        : null;
    if (left) {
      const raw = (f as { comments?: unknown }).comments;
      const comments = typeof raw === "string" ? raw : "";
      const landing = landingOf(comments, (f as { country?: unknown }).country);
      days.set((f as { hawb: string }).hawb.trim(), { left, eta: dayOf(EXPECTED.exec(comments)), ...(landing ? { landing } : {}) });
    }
  }

  return days;
}

// What customs asks before it clears a parcel, in the site's words; `open` while the user has an answer
// to give, false while customs checks the one given.
export type Ask = { what: string; open: boolean };
// The asks about one shipment, each with the track code of the parcel it is about, null when it is about
// none in particular. `shipment` is null where the request does not say which.
export type CustomsRequest = { shipment: number | null; asks: (Ask & { track: string | null })[] };

// The page that shows what customs asks and takes the answers.
export const CUSTOMS_REQUESTS = `${U2G_TABLE.site}/customs-requests`;
const CHECKING = "checking";
export type CustomsGroup = "waiting" | typeof CHECKING;
const SETTLED = ["accepted", "closed"];
// "rejected" is to answer again, "ready" answered and not sent.
const UNSETTLED = ["waiting", "rejected", "ready", CHECKING];

// `customs/requests?group=waiting` or `checking`: {items: [{shipmentId, demands: [{title: {en}, tracking, state}]}]}.
// Only settled requests have been seen (26-12-2026), so one of another shape is still a request of its group.
export function parseCustoms(data: unknown, group: CustomsGroup): CustomsRequest[] {
  const items = isObject(data) && Array.isArray(data.items) ? data.items : changed("list of customs requests");
  return items.map((item: unknown) => {
    const r = isObject(item) ? item : {};
    const demands: unknown[] = Array.isArray(r.demands) && r.demands.length ? r.demands : [{}];
    return {
      shipment: shipmentIdOf(r),
      asks: demands
        .map((d) => (isObject(d) ? d : {}))
        .filter((d) => !SETTLED.includes(String(d.state)))
        .map((d) => ({
          what: (isObject(d.title) ? text(d.title.en) : null) ?? UNSAID_ASK,
          track: text(d.tracking),
          open: (UNSETTLED.includes(String(d.state)) ? d.state : group) !== CHECKING,
        })),
    };
  });
}

// What customs asks of each parcel on its way, by id. An ask that names no such parcel is of every one of
// its shipment, which is cleared as one. A request or a parcel that does not say its shipment may be of any.
export function customsAsks(parcels: readonly U2gParcel[], requests: readonly CustomsRequest[]): Map<number, Ask[]> {
  const out = new Map<number, Ask[]>();
  const live = parcels.filter((p) => p.stage !== "delivered");
  for (const { shipment, asks } of requests) {
    const together = live.filter((p) => onFlight(p) && (shipment === null || p.shipment === null || p.shipment === shipment));
    for (const { track, ...ask } of asks) {
      const named = live.filter((p) => holdsTrack(p, normalizeStored(track)));
      for (const p of named.length ? named : together) {
        out.set(p.id, [...(out.get(p.id) ?? []), ask]);
      }
    }
  }

  return out;
}

// What its lists cannot say stays false or null: split flights (forwarders/usa2georgia.md). `flights`
// dates a parcel in the air by the day its flight left and the day it is expected, and an arrived one
// by the day the flight's parcels are handed out from. `asks` is what customs asks of it (customsAsks): it
// is held while one is the user's to answer, and not handed over before each is settled. `unread` is why
// that could not be read, or not whole: a parcel on a flight is then not said to be ready.
// `settled` says the account owes nothing, which is all that is known of an arrived parcel's freight.
export function u2gView(
  p: U2gParcel,
  flights: ReadonlyMap<string, Flight> = new Map(),
  settled = false,
  { asks = [], unread = null }: { asks?: readonly Ask[] | undefined; unread?: string | null } = {},
): ParcelView {
  const open = [...new Set(asks.filter((a) => a.open).map((a) => a.what))];
  const flight = p.flight ? flights.get(p.flight) : undefined;
  return {
    forwarder: U2G_ID,
    id: p.id,
    track: p.track,
    ...(p.alias ? { alias: p.alias } : {}),
    shop: p.shop,
    stage: p.stage,
    declared: p.declared,
    // A parcel with no readable currency has no declared value; the field still needs one.
    currency: p.currency ?? "USD",
    // It hands a parcel over only once its freight is paid. Its lists carry no bill: an arrived
    // parcel's freight is paid when the account owes nothing, and unknown when it owes anything.
    freightPaid: p.stage === "delivered" || (p.stage === "arrived" && settled) ? true : null,
    heldAtCustoms: open.length > 0,
    ...(open.length ? { customsAsks: { what: open, where: CUSTOMS_REQUESTS } } : {}),
    ...(unread !== null && onFlight(p) ? { customsUnread: { where: CUSTOMS_REQUESTS, why: unread } } : {}),
    notDeclared: !p.priced,
    declareHint: p.currency
      ? `declare it with \`usa2georgia.ts update ${p.id} <spec.json>\``
      : `declare it at ${U2G_TABLE.site}: this skill holds no rate for its warehouse's money`,
    splitFlights: false,
    readyForPickup: p.stage === "arrived" && !asks.length && unread === null,
    since: (p.stage === "transit" ? flight?.left : p.stage === "arrived" ? flight?.landing?.day : null) ?? null,
    origin: p.origin,
    ...(p.stage === "transit" && flight?.eta ? { eta: flight.eta } : {}),
  };
}

// --- what a declaration is made of ---

const CODE_WIDTH = 4;

// A product code as the list names it. A stored declaration gives "0602" back as the number 602,
// and the web app's own script rebuilds it this way; a spec's categoryId is read the same.
export const codeOf = (code: unknown): string | null =>
  (Number.isInteger(code) && (code as number) >= 0) || (typeof code === "string" && code.trim() !== "")
    ? String(code).trim().padStart(CODE_WIDTH, "0")
    : null;

const changed = (what: string): never => {
  throw new ParcelError(`USA2Georgia's ${what} did not read as expected: its API changed, and this version of Amanati cannot read it`);
};

// `descriptions`: every product code with its name, [{code, description}].
export function parseCodes(data: unknown): Map<string, string> {
  const codes = new Map<string, string>();
  for (const row of Array.isArray(data) ? data : []) {
    const code = isObject(row) ? codeOf(row.code) : null;
    const name = isObject(row) ? text(row.description) : null;
    if (code === null || name === null) {
      changed("list of product codes");
    }

    codes.set(code as string, name as string);
  }

  return codes.size ? codes : changed("list of product codes");
}

export type Shop = { id: number; name: string };

// `shippers?filter=`: the shops whose name starts with the filter, at most 30, {shippers: [{id, name}]}.
export function parseShops(data: unknown): Shop[] {
  const rows = isObject(data) && Array.isArray(data.shippers) ? data.shippers : changed("list of shops");
  return rows.map((row: unknown) =>
    isObject(row) && Number.isInteger(row.id) && typeof row.name === "string"
      ? { id: row.id as number, name: row.name.trim() }
      : changed("list of shops"),
  );
}

// One declared item: a product code, a unit's price in minor units, how many.
export type Item = { code: string; unitPrice: number; unitCount: number };
export type Stored = { shop: string | null; items: Item[] };

// `packages/<id>/declaration`: {declaration: {shipper, products: [{code, unitPrice, unitCount}]}}.
// A parcel never declared has one with no shipper and no products (one read live 26-12-2026); none
// at all, not seen, reads the same.
export function parseStored(data: unknown): Stored {
  const d = isObject(data) ? data.declaration : changed("stored declaration");
  if (d === null || d === undefined) {
    return { shop: null, items: [] };
  }

  const products =
    isObject(d) && (d.products === undefined || d.products === null)
      ? []
      : isObject(d) && Array.isArray(d.products)
        ? d.products
        : changed("stored declaration");
  const items = products.map((row: unknown): Item => {
    const code = isObject(row) ? codeOf(row.code) : null;
    const price = isObject(row) && /^\d+(\.\d{1,2})?$/.test(String(row.unitPrice)) ? Math.round(Number(row.unitPrice) * CENTS) : null;
    if (!isObject(row) || code === null || price === null || !Number.isInteger(row.unitCount) || (row.unitCount as number) < 1) {
      changed("stored declaration");
    }

    return { code: code as string, unitPrice: price as number, unitCount: (row as { unitCount: number }).unitCount };
  });

  return { shop: text((d as { shipper?: unknown }).shipper), items };
}

// `packages/<id>`: {package: {comment}}, the comment a string, "" when there is none (read live
// 26-12-2026). Null for none or only spaces.
export function parseComment(data: unknown): string | null {
  const parcel = isObject(data) ? data.package : undefined;
  if (!isObject(parcel) || (parcel.comment !== undefined && parcel.comment !== null && typeof parcel.comment !== "string")) {
    changed("parcel");
  }

  return text((parcel as { comment?: unknown }).comment);
}

// What the site's AI read from an uploaded invoice: a category by its name, a unit's price in
// minor units (null when it gave none), a count.
export type Read = { category: string; unitPrice: number | null; unitCount: number };

// The answer to an invoice upload, as the web app's script reads it (never seen answered):
// `order.aiData` or `aiData`, [{products: [{category, price, quantity}]}]. Null when it carries
// no reading at all.
export function parseReading(data: unknown): Read[] | null {
  const ai = isObject(data) ? ((isObject(data.order) ? data.order.aiData : undefined) ?? data.aiData) : undefined;
  if (!Array.isArray(ai)) {
    return null;
  }

  return ai
    .flatMap((doc: unknown) => (isObject(doc) && Array.isArray(doc.products) ? doc.products : []))
    .filter(isObject)
    .map((p): Read => {
      const price = Number.parseFloat(String(p.price));
      const count = Number.parseInt(String(p.quantity), 10);
      return {
        category: text(p.category) ?? "?",
        unitPrice: Number.isFinite(price) && price >= 0 ? Math.round(price * CENTS) : null,
        // biome-ignore lint/complexity/useMathMinMax: Math.max gives NaN for an unparsed count; this gives 1
        unitCount: count >= 1 ? count : 1,
      };
    });
}
