// camex-rules.ts — Camex's parcels as its web pages print them (forwarders/camex.md): one HTML tab
// per stage, read into rows and then into the views every forwarder gives. Pure.
//
// A tab that does not read as a whole is refused, never returned short: a parcel missing from the
// list reads as "nothing on its way".

import { isIsoDay } from "../../core/calendar.ts";
import { ParcelError } from "../../core/errors.ts";
import { CENTS, CURRENCIES, type Currency } from "../../core/money.ts";
import type { ParcelView, STAGES } from "../../core/parcel.ts";

export const CAMEX_ID = "camex";
export const CAMEX_NAME = "Camex";

type Stage = (typeof STAGES)[number];

// `?module=profile&t=<tab>`: the site's own tab numbers, in the order a parcel passes them.
export const TABS: readonly { tab: number; stage: Stage }[] = [
  { tab: 6, stage: "expected" }, // "On the way to our warehouse"
  { tab: 1, stage: "warehouse" }, // "In our warehouse"
  { tab: 2, stage: "transit" }, // "On the way"
  { tab: 3, stage: "arrived" }, // "Received"
  { tab: 7, stage: "delivered" }, // the history
];

// The class on a parcel's row: freight paid, freight owed, or waiting for its declaration.
const STATES = ["paid", "to-be-paid", "needs-to-declared"] as const;
// A parcel declared before Camex received it, whose row has no class.
const PRE_DECLARED = "pre-declared";
type RowState = (typeof STATES)[number] | typeof PRE_DECLARED;

// A flight's origin, the `cc` of its `countrys<cc>` class, where the history prints an amount
// without its currency. An origin not listed here leaves such an amount without one.
const ORIGIN_CURRENCY: Readonly<Record<string, Currency>> = { gb: "GBP", eu: "EUR", de: "EUR", gr: "EUR" };

export type CamexParcel = {
  id: number;
  stage: Stage;
  track: string | null;
  shop: string | null;
  declared: number | null; // minor units of `currency`
  currency: Currency | null;
  state: RowState;
  billed: boolean; // a freight figure is printed
  flight: string; // as printed: "LON-TB000", "DE 01.01.2026"
  origin: string; // the cc of its flight's countrys<cc> class
  day: string | null; // YYYY-MM-DD: a dated flight's day, or a history row's hand-over day
  estimate: string | null; // YYYY-MM-DD: the day Camex expects the flight in Tbilisi, where its heading says
};

const fail = (tab: number, what: string): never => {
  throw new ParcelError(
    `Camex's tab ${tab} did not read as expected (${what}): its site changed, and this version of Amanati cannot read it`,
  );
};

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", nbsp: " ", lt: "<", gt: ">", quot: '"' };
// "&#039;" is how PHP writes an apostrophe.
const entity = (all: string, name: string): string =>
  name.startsWith("#") ? String.fromCodePoint(Number(name.slice(1))) : (ENTITIES[name] ?? all);
const text = (html: string): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#\d+|\w+);/g, entity)
    .replace(/\s+/g, " ")
    .trim();

const pad = (n: string): string => n.padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "DE 14.11.2026" → 2026-11-14; a London flight ("LON-TB000") carries no day.
const flightDay = (flight: string): string | null => {
  const m = /\b(\d{2})\.(\d{2})\.(\d{4})\b/.exec(flight);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

// "(Estimated date 30/11/26)" → 2026-11-30; a day that does not exist is none.
const estimate = (heading: string): string | null => {
  const m = ESTIMATE.exec(heading);
  const day = m ? `${CENTURY}${m[3]}-${m[2]}-${m[1]}` : null;
  return day && isIsoDay(day) ? day : null;
};

// "Nov 3, 2026" → 2026-11-03, the day a history row was handed over.
const handedOver = (cell: string): string | null => {
  const m = /\b([A-Z][a-z]{2}) (\d{1,2}), (\d{4})\b/.exec(cell);
  const month = m ? MONTHS.indexOf(m[1]!) : -1;
  return m && month >= 0 ? `${m[3]}-${pad(String(month + 1))}-${pad(m[2]!)}` : null;
};

// "39" → 3900, "37.2" → 3720; an empty or zero amount is no declaration.
function minor(amount: string, tab: number): number | null {
  if (amount === "") {
    return null;
  }

  if (!/^\d+(\.\d{1,2})?$/.test(amount)) {
    fail(tab, `an amount printed as "${amount}"`);
  }

  return Math.round(Number(amount) * CENTS) || null;
}

const FLIGHT = /<div class="countrys(\w+)">\s*<span[^>]*>([^<]*)/;
const HEADING = /<div class="countrys\w+">([\s\S]*?)<\/div>/;
// A heading's note of the day Camex expects the flight in Tbilisi: "(Estimated date 30/11/26)" under
// lang=en (read 23-12-2026, on landed flights only), "(სავარაუდო ჩამოსვლის თარიღი 04/11/26)" in
// Georgian (captured 19-11-2026). Where a flight in the air prints it is unseen: the whole heading is read.
const ESTIMATE = /(?:Estimated date|სავარაუდო ჩამოსვლის თარიღი) (\d{2})\/(\d{2})\/(\d{2})\b/;
const CENTURY = "20"; // a two-digit year's first two digits
const ROW = /<div class="item ([^"]*)">\s*<div class="check-box">/g;
const ID = /module=tracking&(?:amp;)?order_id=(\d+)['"][^>]*class="trackorder"[^>]*>([^<]*)</;
const CELL = (n: number): RegExp => new RegExp(`<div class="box size${n}[^"]*"[^>]*>([\\s\\S]*?)</div>`);
// "modelkits.de (39 EUR)", and in the history "amazon.de (72.99 )".
const SHOP = /<\/a>\s*<\/span>\s*<span[^>]*>([^<]*)\(\s*([\d.]*)\s*([A-Z]{3})?\s*\)\s*<\/span>/;

// Parcels declared before Camex received them (seen 20-11-2026, in tab 6): a box of their own, whose
// `countryss` class names no origin and whose span is a time, the page's own clock (read 23-12-2026); rows of no class,
// the track code as plain text, the id only in the declaration link.
const PRE_BOX = /<div class="countryss">/;
const PRE_CELL = /<div class="box size1"[^>]*>\s*<span>([^<]*)<\/span>\s*<span>([^<]*)\(\s*([\d.]*)\s*([A-Z]{3})?\s*\)\s*<\/span>/;
const DECLARE_LINK = /id="declare" data-id="(\d+)"/;

function preDeclared(box: string, tab: number): CamexParcel[] {
  if (tab !== 6) {
    fail(tab, "parcels declared in advance");
  }

  const rows = [...box.matchAll(ROW)];
  return rows.map((row, n) => {
    if (row[1]!.trim() !== "") {
      fail(tab, `a parcel row of class "${row[1]}" among parcels declared in advance`);
    }

    const body = box.slice(row.index, rows[n + 1]?.index);
    const id = DECLARE_LINK.exec(body) ?? fail(tab, "a parcel declared in advance without its declaration link");
    const cell = PRE_CELL.exec(body) ?? fail(tab, `parcel ${id[1]} without its track code, shop and amount`);
    const currency = (CURRENCIES as readonly string[]).includes(cell[4] ?? "") ? (cell[4] as Currency) : null;
    return {
      id: Number(id[1]),
      stage: "expected",
      track: text(cell[1]!) || null,
      shop: text(cell[2]!) || null,
      declared: currency ? minor(cell[3]!, tab) : null,
      currency,
      state: PRE_DECLARED,
      billed: false,
      flight: "",
      origin: "",
      day: null,
      estimate: null,
    };
  });
}

// One tab of the profile page. `tab` must be one of TABS; the page must be a signed-in profile page.
export function parseTab(html: string, tab: number): CamexParcel[] {
  const stage = TABS.find((t) => t.tab === tab)?.stage ?? fail(tab, "not a parcel tab");
  if (!html.includes('class="status-box"')) {
    throw new ParcelError(`Camex's tab ${tab} is not a signed-in profile page: the session ended, or the sign-in was refused`);
  }

  const parcels: CamexParcel[] = [];
  let linked = 0; // parcels read off a tracking link
  const boxes = html.split(/<div class="arrival-box[ "]/).slice(1);
  for (const box of boxes) {
    if (PRE_BOX.test(box)) {
      parcels.push(...preDeclared(box, tab));
      continue;
    }

    const flight = FLIGHT.exec(box) ?? fail(tab, "a flight without a name");
    const origin = flight[1]!;
    // A heading may add Camex's estimate after the name: the name is what precedes it.
    const name = text(flight[2]!).replace(/\s*\(.*$/, "");
    const expected = estimate(HEADING.exec(box)![1]!);
    const rows = [...box.matchAll(ROW)];
    rows.forEach((row, n) => {
      const state = (STATES as readonly string[]).includes(row[1]!.trim())
        ? (row[1]!.trim() as RowState)
        : fail(tab, `a parcel row of class "${row[1]}"`);
      const body = box.slice(row.index, rows[n + 1]?.index);
      // A parcel declared in advance keeps its row's shape once received (seen 21-11-2026, tab 1):
      // the track code as plain text, the id (a received parcel's, not the advance one's) only in
      // its declaration link.
      const link = ID.exec(body);
      const plain = link ? null : PRE_CELL.exec(body);
      const declared = plain ? DECLARE_LINK.exec(body) : null;
      const id = link?.[1] ?? declared?.[1] ?? fail(tab, "a parcel without its tracking link");
      linked += link ? 1 : 0;
      const shop = plain ? ["", plain[2], plain[3], plain[4]] : (SHOP.exec(body) ?? fail(tab, `parcel ${id} without its shop and amount`));
      const printed = shop[3] ?? ORIGIN_CURRENCY[origin];
      const currency = (CURRENCIES as readonly string[]).includes(printed ?? "") ? (printed as Currency) : null;
      const freight = /([\d.]+)\s*₾/.exec(text(CELL(4).exec(body)?.[1] ?? ""));

      parcels.push({
        id: Number(id),
        stage,
        track: text(link?.[2] ?? plain![1]!) || null,
        shop: text(shop[1]!) || null,
        declared: currency ? minor(shop[2]!, tab) : null,
        currency,
        state,
        billed: freight !== null && /[1-9]/.test(freight[1]!),
        flight: name,
        origin,
        // A dated flight's day is when it left: a parcel still waiting for it has no day yet.
        day:
          stage === "delivered"
            ? handedOver(text(CELL(6).exec(body)?.[1] ?? ""))
            : stage === "transit" || stage === "arrived"
              ? flightDay(name)
              : null,
        estimate: expected,
      });
    });
  }

  // Two counts the page itself gives: every tracking link became a parcel (one declared in advance
  // has none), and a stage tab's own counter (the history has none) says how many there are.
  const links = (html.match(/class="trackorder"/g) ?? []).length;
  if (links !== linked) {
    fail(tab, `${links} tracking links, ${linked} parcels read`);
  }

  const counter = new RegExp(`[?&](?:amp;)?t=${tab}"[^>]*>\\s*<span>[^<]*</span>\\s*<span class="num">\\s*(\\d+)\\s*</span>`).exec(html);
  if (stage !== "delivered" && Number(counter?.[1] ?? fail(tab, "no counter on its tab")) !== parcels.length) {
    fail(tab, `its counter says ${counter![1]}, ${parcels.length} parcels read`);
  }

  return parcels;
}

// What Camex cannot say stays false or null: held at customs, split flights (forwarders/camex.md).
export function camexView(p: CamexParcel): ParcelView {
  return {
    forwarder: CAMEX_ID,
    id: p.id,
    track: p.track,
    shop: p.shop,
    stage: p.stage,
    declared: p.declared,
    // A parcel with no readable currency has no declared value; the field still needs one.
    currency: p.currency ?? "EUR",
    // Camex hands over a parcel only once its freight is paid; before a weight there is no bill,
    // whatever the row's class says.
    freightPaid: p.stage === "delivered" ? true : p.billed ? p.state === "paid" : null,
    heldAtCustoms: false,
    notDeclared: p.state === "needs-to-declared",
    declareHint: `declare it with \`camex.ts update ${p.id} <spec.json>\``,
    arrivalCommand: "camex.ts ledger-move",
    splitFlights: false,
    readyForPickup: p.stage === "arrived",
    since: p.day,
    origin: p.origin,
    ...(p.estimate ? { eta: p.estimate } : {}),
  };
}

// The declaration form every profile tab carries (`<form id="decl">`), as read on 19-11-2026. The
// site's script sends these fields urlencoded to `?module=predeclare`; the two file inputs and the
// submit button are not among them.
export const DECL_FIELDS = ["tracking", "shop", "product_type", "price", "currency", "quantity", "comment", "id"] as const;
const NOT_SENT = ["invoice", "receipt_file", "submit"];
// The package type "Other": the form requires a comment with it.
export const OTHER_TYPE = 9;

export type DeclForm = { types: Map<number, string>; currencies: string[] };

const formFail = (what: string): never => {
  throw new ParcelError(
    `Camex's declaration form did not read as expected (${what}): its site changed, and this version of Amanati cannot read it`,
  );
};

const options = (form: string, select: string): [string, string][] => {
  const body = new RegExp(`<select[^>]*\\bname="${select}"[^>]*>([\\s\\S]*?)</select>`).exec(form)?.[1] ?? formFail(`no ${select} list`);
  return [...body.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)/g)].map((m) => [m[1]!, text(m[2]!)]);
};

// The form is read on every filing and must be the one this file knows: a field added or gone
// would be a declaration sent short, so it is refused like a tab that does not read whole.
export function parseDeclForm(html: string): DeclForm {
  const form = /<form id="decl"[^>]*>([\s\S]*?)<\/form>/.exec(html)?.[1] ?? formFail("no form");
  const names = [...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bname="([^"]+)"/g)]
    .map((m) => m[1]!)
    .filter((n) => !NOT_SENT.includes(n));
  if ([...names].sort().join() !== [...DECL_FIELDS].sort().join()) {
    // a field named twice is a change too
    formFail(`its fields are ${names.join(", ")}`);
  }

  const types = new Map(
    options(form, "product_type")
      .filter(([value]) => value !== "")
      .map(([value, name]) => [Number(value), name]),
  );
  if (!types.size || [...types.keys()].some((id) => !Number.isInteger(id))) {
    formFail("its package types");
  }

  return { types, currencies: options(form, "currency").map(([value]) => value) };
}

// A parcel's declaration as Camex holds it: `GET ?module=predeclare&id=<id>`, the fields the form
// is filled from. Amounts and counts stay as the site prints them.
export type StoredDeclaration = {
  track: string | null;
  shop: string;
  price: string;
  currency: string;
  type: string;
  quantity: string;
  comment: string;
  invoice: boolean;
};

const printed = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

export function parseStored(body: string, id: number): StoredDeclaration {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    j = null;
  }

  const o = (typeof j === "object" && j !== null ? j : {}) as Record<string, unknown>;
  if (String(o.id) !== String(id)) {
    throw new ParcelError(`Camex did not give parcel ${id}'s declaration: it answers only for a parcel not yet handed over`);
  }

  // `item_count` is "0" or null while none was given.
  const quantity = Number(o.item_count) > 0 ? printed(o.item_count) : "";
  return {
    track: printed(o.track) || null,
    shop: printed(o.shop),
    price: printed(o.shen),
    currency: printed(o.invoice_ccy),
    type: printed(o.package_type_id),
    quantity,
    comment: printed(o.comment),
    invoice: Boolean(o.invoice_file),
  };
}
