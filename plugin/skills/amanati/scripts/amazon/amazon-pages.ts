// amazon-pages.ts — what Amazon's order and tracking pages say: an order read from the text of its
// details page, a tracking id from a tracking page. The sign-in steps are in amazon-signin.ts, the
// order as a spec entry in amazon-order.ts. No I/O, so tests/amazon-pages.test.ts runs it offline.
// Page shapes are amazon.com's as of 16-11-2026 and, in British English, amazon.co.uk's, amazon.de's
// and amazon.es's as of 19-11-2026; a marker that has moved stops the run with its name. Money is
// integer cents, read from the printed digits without passing through a float.

import { ParcelError } from "../core/errors.ts";
import { CENTS, CURRENCY_SYMBOL, formatMinor, type Currency } from "../core/money.ts";

export const DEFAULT_HOST = "amazon.com";

// Each mapped site: the money it prints, and whether the price under a title includes the tax
// (VAT) that its Item(s) Subtotal leaves out. The wording is not here: a page is read in either
// English Amazon prints (the account's language, not the site's), and its money tells the sites apart.
export type Site = { currency: Currency; pricesIncludeTax: boolean };
export const SITES: Readonly<Record<string, Site>> = {
  "amazon.com": { currency: "USD", pricesIncludeTax: false },
  "amazon.co.uk": { currency: "GBP", pricesIncludeTax: true },
  "amazon.de": { currency: "EUR", pricesIncludeTax: true },
  "amazon.es": { currency: "EUR", pricesIncludeTax: true },
};

export function siteOf(host: string): Site {
  return SITES[host] ?? fail(`${host} is not mapped: only ${Object.keys(SITES).join(", ")}`);
}

const HOST = /^amazon(\.[a-z]{2,3}){1,2}$/;
const ORDER_ID = /^[A-Z0-9]{3}-\d{7}-\d{7}$/;

export class OrderError extends ParcelError {}

function fail(msg: string): never {
  throw new OrderError(msg);
}

export function checkHost(host: string): string {
  if (!HOST.test(host)) {
    fail(`--host must be an Amazon domain such as ${DEFAULT_HOST}, got ${host}`);
  }

  siteOf(host);
  return host;
}

export function checkOrderId(id: string): string {
  if (!ORDER_ID.test(id)) {
    fail(`orderId must look like 123-1234567-1234567, got ${id}`);
  }

  return id;
}

export const siteHost = (host: string): string => `www.${host}`;

export const siteOrigin = (host: string): string => `https://${siteHost(host)}`;
// The order list: a page only a signed-in account is shown.
export const ordersUrl = (host: string): string => `${siteOrigin(host)}/your-orders/orders`;
export const orderUrl = (host: string, id: string): string => `${siteOrigin(host)}/your-orders/order-details?orderID=${id}`;
export const invoiceUrl = (host: string, id: string): string => `${siteOrigin(host)}/gp/css/summary/print.html?orderID=${id}`;

// --- the order details page --------------------------------------------------------------------

const TRACK_ACTION = "Track package";

export const TRACK_LINKS = `[...document.querySelectorAll("a")].filter((a) => a.innerText.trim() === ${JSON.stringify(TRACK_ACTION)}).map((a) => a.href)`;
export const PAGE_TEXT = "document.body.innerText";

const SHIP_TO = ["Ship to", "Dispatch to"]; // amazon.com's, the British wording
const PAYMENT = "Payment method";
// Under the address of an order not yet shipped (seen 19-11-2026): a link, not a line of it.
const CHANGE_ADDRESS = "Change shipping address";
const SUMMARY = "Order Summary";
const PAGE_END = "Items from Your List"; // recommendations follow, items of other people's orders among them

// A row's label, lowercased (the same row is printed "Total before VAT:" and "Total Before VAT:"),
// and what it is; each field's first label names it in messages.
type SummaryField = "items" | "shipping" | "shippingDiscount" | "tax" | "grandTotal";
const SUMMARY_FIELD: Record<string, SummaryField> = {
  "item(s) subtotal:": "items",
  "shipping & handling:": "shipping",
  "postage & packing:": "shipping",
  "free shipping:": "shippingDiscount",
  "estimated tax to be collected:": "tax",
  "estimated vat:": "tax",
  "vat:": "tax",
  "grand total:": "grandTotal",
};
const SUMMARY_SUBTOTALS = ["total before tax:", "total before vat:", "total:"]; // sums of other rows, not amounts of their own
const SUMMARY_REQUIRED = ["items", "shipping", "tax", "grandTotal"] as const;

const TAX_WORD = /\b(VAT|tax)\b/i;

// What may stand between the Grand Total and the first shipment, neither a row nor a status (seen
// 26-12-2026): what Amazon paid back, and how much of the order a US health account may pay.
const REFUND = "Refund Total";
const HEALTH_NOTE = "FSA or HSA eligible:";
const HEALTH_NOTE_LINES = 3; // the label, "(inc. tax and shipping)", the amount

// On the page of an order cancelled whole, in place of its address and its summary.
const CANCELLED = /^Cancell?ed$/;

// "GEL 27.00": an order charged in the card's money by Amazon's currency converter prints its
// summary in it, and its items in the site's.
const CONVERTED = /^([A-Z]{3}) \d/;

const MONEY = /^(-)?([$£€])(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})$/;
const SOLD_BY = /^Sold by: (.+)$/;
// Lines that may stand between "Sold by:" and the price: a supplier, an item's return window (open,
// as "Return or Replace Items", "Return items" or, on amazon.es since 20-11-2026, "Return or
// Withdraw"; or closed, for a return, a replacement or support), a used item's condition.
const ITEM_NOTES = [
  /^Supplied by: /,
  /^Return (items|or replace items|or withdraw): Eligible (through|until) /i,
  /^(Return|Replacement|Product support) window closed on /,
  /^Return and product support windows have closed$/,
  /^Condition: /,
];
const ITEM_TRAILERS = ["FSA or HSA eligible", "Buy it again"];
// An action under one item, not its shipment: seen 04-12-2026 between two items of one delivered box.
const ITEM_ACTIONS = ["Return or replace items"];
// A quantity above 1: a bare number on the line above the title, the item image's badge (seen
// 17-11-2026). The price under the title stays the unit price.
const QUANTITY_BADGE = /^[1-9]\d*$/;
const MIN_BADGE = 2;
const ZERO_WIDTH = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g; // invisible: trails some titles

// Only the first three of each list were seen live on 16-11-2026, and "Change Payment Method" on
// 20-11-2026; "Return complete", "Refund issued" and "Cancelled" on 26-12-2026; the rest are Amazon's wording elsewhere. A block that starts with neither stops the run, so a miss is loud.
const ACTIONS = [
  TRACK_ACTION,
  "Cancel items",
  "Return or replace items",
  "Return or Replace Items",
  "Return or Withdraw",
  "Return items",
  "Replace item",
  "Share gift receipt",
  "Write a product review",
  "Leave seller feedback",
  "Leave delivery feedback",
  "Get product support",
  "Ask Product Question",
  "Get help",
  "Change shipping speed",
  "Change Payment Method",
  "View or edit order",
  "Problem with order",
  "Archive order",
];
const STATUS =
  /^(Arriving|Delivered|Collected|Not yet shipped|Now arriving|Now expected|Shipped|Out for delivery|Preparing for shipment|On the way|Expected|Was expected|Delayed|Running late|Cancell?ed|Return|Refund|Replacement)/;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// "Order placed November 16, 2026" and "Order # <id>"; in British English "25 April 2026" and "Order No. <id>".
const ORDER_PLACED = /Order placed (?:(?<month>[A-Za-z]+) (?<day>\d{1,2}),|(?<gbDay>\d{1,2}) (?<gbMonth>[A-Za-z]+)) (?<year>\d{4})/;
const ORDER_NUMBER = /Order (?:# ?|No\. )([A-Z0-9]{3}-\d{7}-\d{7})/;

export type Totals = {
  items: number;
  shipping: number;
  shippingDiscount: number; // "Free Shipping: -$6.99" is 699
  tax: number;
  grandTotal: number;
  refund: number; // paid back since, so no part of the grand total
  other: { label: string; cents: number }[]; // rows this script has no name for, signed as printed
};

// priceCents is the unit price, as printed under the title; qty is 1 unless the page shows a badge.
export type Item = { title: string; soldBy: string; priceCents: number; qty: number; shipmentIndex: number };
export type ParsedShipment = { status: string; hasTrackLink: boolean };
// sharedWith: the other orders Amazon packed into the same box, under the same tracking id.
export type Shipment = { status: string; trackingId: string | null; sharedWith: string[] };

// The order details page, as read.
export type OrderPage = {
  orderId: string;
  orderDate: string; // YYYY-MM-DD
  shipTo: string[];
  totals: Totals;
  items: Item[];
  shipments: ParsedShipment[];
};

// "$1,103.96" -> 110396, "-$6.99" -> -699; an amount in another site's money is no amount here.
export function moneyCents(printed: string, what: string, currency: Currency = "USD"): number {
  const m = MONEY.exec(printed);
  if (!m || m[2] !== CURRENCY_SYMBOL[currency]) {
    fail(`${what}: ${JSON.stringify(printed)} is not an amount like ${CURRENCY_SYMBOL[currency]}12.34`);
  }

  const cents = Number(m[3]!.replace(/,/g, "")) * CENTS + Number(m[4]);
  return m[1] && cents ? -cents : cents;
}

// The first line that is one of `markers`, from `from` on.
function indexAfter(lines: string[], markers: string[], from: number): number {
  const at = lines.findIndex((l, i) => i >= from && markers.includes(l));
  if (at < 0) {
    fail(`order page: no ${markers.map((m) => `"${m}"`).join(" or ")} line${from ? ` after "${lines[from - 1]}"` : ""}`);
  }

  return at;
}

function orderDate(text: string): string {
  const g = ORDER_PLACED.exec(text)?.groups;
  if (!g) {
    fail('order page: no "Order placed <Month D, YYYY>" or "<D Month YYYY>"');
  }

  const named = g.month ?? g.gbMonth!;
  const month = MONTHS.indexOf(named) + 1;
  if (!month) {
    fail(`order page: unknown month ${named}`);
  }

  return `${g.year}-${String(month).padStart(2, "0")}-${(g.day ?? g.gbDay!).padStart(2, "0")}`;
}

// The label/value rows under "Order Summary", and the index of the first line after them.
function readTotals(lines: string[], from: number, { currency, pricesIncludeTax }: Site): { totals: Totals; end: number } {
  const seen = new Map<string, string>(); // a row's field, or its own lowercased label → the label as printed
  const byField = new Map<SummaryField, number>();
  const other: Totals["other"] = [];

  let at = from;
  while (lines[at]?.endsWith(":") && MONEY.test(lines[at + 1] ?? "")) {
    const label = lines[at]!;
    const cents = moneyCents(lines[at + 1]!, label, currency);
    const field = SUMMARY_FIELD[label.toLowerCase()];
    const row = field ?? label.toLowerCase();
    if (seen.has(row)) {
      fail(`order page: "${seen.get(row)}" appears twice in the Order Summary${seen.get(row) === label ? "" : ` (as "${label}")`}`);
    }

    seen.set(row, label);
    if (field) {
      byField.set(field, cents);
    } else if (!SUMMARY_SUBTOTALS.includes(row)) {
      other.push({ label, cents });
    }

    at += 2;
  }

  const converted = CONVERTED.exec(lines[from + 1] ?? "");
  if (converted && converted[1] !== currency) {
    fail(
      `order page: the Order Summary is in ${converted[1]}, not ${currency}: Amazon's currency converter charged it, and nothing of the page is read`,
    );
  }

  // Where prices include VAT, the summary of a seller who charges none names no tax at all.
  if (pricesIncludeTax && ![...seen.values()].some((label) => TAX_WORD.test(label))) {
    byField.set("tax", 0);
  }

  const missing = SUMMARY_REQUIRED.filter((f) => byField.get(f) === undefined);
  if (missing.length) {
    fail(`order page: the Order Summary has no ${missing.join(", ")} row (found: ${[...seen.values()].join(" ") || "nothing"})`);
  }

  const printedDiscount = byField.get("shippingDiscount") ?? 0;
  if (printedDiscount > 0) {
    fail(`order page: "Free Shipping:" is printed as a charge of ${formatMinor(printedDiscount)}, not a discount`);
  }

  const skipHealthNote = (): void => {
    const [label, aside = "", amount = ""] = lines.slice(at, at + HEALTH_NOTE_LINES);
    if (label === HEALTH_NOTE && aside.startsWith("(") && MONEY.test(amount)) {
      at += HEALTH_NOTE_LINES;
    }
  };

  let refund = 0;
  skipHealthNote();
  if (lines[at] === REFUND) {
    refund = moneyCents(lines[at + 1] ?? "", REFUND, currency);
    at += 2;
    skipHealthNote();
  }

  const totals: Totals = {
    items: byField.get("items")!,
    shipping: byField.get("shipping")!,
    shippingDiscount: Math.abs(printedDiscount),
    tax: byField.get("tax")!,
    grandTotal: byField.get("grandTotal")!,
    refund,
    other,
  };

  const sum = totals.items + totals.shipping - totals.shippingDiscount + totals.tax + other.reduce((s, o) => s + o.cents, 0);
  if (sum !== totals.grandTotal) {
    fail(`order page: the Order Summary rows add up to ${formatMinor(sum)}, but its Grand Total is ${formatMinor(totals.grandTotal)}`);
  }

  return { totals, end: at };
}

// One block per shipment: a status line, the items (title, "Sold by", price), then action lines.
// Items are found by their "Sold by:" line; what lies between two items says whether a new
// shipment starts there.
function readShipments(body: string[], currency: Currency): { items: Item[]; shipments: ParsedShipment[] } {
  const items: Item[] = [];
  const shipments: ParsedShipment[] = [];
  let consumed = 0;

  const between = (gap: string[]): void => {
    const actionsEnd = gap.findLastIndex((l) => ACTIONS.includes(l)) + 1;
    const last = shipments.at(-1);
    if (last && gap.slice(0, actionsEnd).includes(TRACK_ACTION)) {
      last.hasTrackLink = true;
    }

    const next = gap.slice(actionsEnd).find((l) => !ITEM_TRAILERS.includes(l));
    const status = next !== undefined && STATUS.test(next) ? next : null;
    if (!last && !status) {
      fail(`order page: expected a shipment status above the first item, found ${JSON.stringify(next ?? null)}`);
    }

    const itemActionsOnly =
      next === undefined && gap.slice(0, actionsEnd).every((l) => ITEM_TRAILERS.includes(l) || ITEM_ACTIONS.includes(l));
    if (actionsEnd > 0 && !status && !itemActionsOnly) {
      fail(
        `order page: expected a shipment status after the previous shipment's actions, found ${JSON.stringify(next ?? null)} — a new action or status wording`,
      );
    }

    if (status) {
      shipments.push({ status, hasTrackLink: false });
    }
  };

  for (let i = 0; i < body.length; i++) {
    const sold = SOLD_BY.exec(body[i]!);
    if (!sold) {
      continue;
    }

    const titleAt = i - 1;
    if (titleAt < consumed) {
      fail(`order page: "${body[i]}" has no title line above it`);
    }

    const badge = titleAt - 1 >= consumed && QUANTITY_BADGE.test(body[titleAt - 1]!) ? Number(body[titleAt - 1]) : 1;
    const qty = badge >= MIN_BADGE ? badge : 1;
    between(body.slice(consumed, qty > 1 ? titleAt - 1 : titleAt));

    let priceAt = i + 1;
    while (ITEM_NOTES.some((note) => note.test(body[priceAt] ?? ""))) {
      priceAt++;
    }

    const title = body[titleAt]!;
    if (!MONEY.test(body[priceAt] ?? "")) {
      fail(`order page: no price under "${title}", found ${JSON.stringify(body[priceAt] ?? null)}`);
    }

    items.push({
      title,
      soldBy: sold[1]!,
      priceCents: moneyCents(body[priceAt]!, title, currency),
      qty,
      shipmentIndex: shipments.length - 1,
    });

    // Amazon prints the price twice.
    let end = priceAt + 1;
    while (body[end] === body[priceAt]) {
      end++;
    }

    consumed = end;
    i = end - 1;
  }

  if (!items.length) {
    fail('order page: no items (no "Sold by:" line after the Order Summary)');
  }

  if (body.slice(consumed).includes(TRACK_ACTION)) {
    shipments.at(-1)!.hasTrackLink = true;
  }

  return { items, shipments };
}

// Amazon lists an order's shipments, and the items in one, in an order that changes from one read to
// the next (seen 26-12-2026), and a line's number is its key in the ledger. So the items come in an
// order of their own: the dearest unit first, then by title, then the larger quantity (one item's,
// split over two boxes). Two equal halves of a quantity cannot be told apart.
const inFixedOrder = (a: Item, b: Item): number =>
  b.priceCents - a.priceCents || (a.title < b.title ? -1 : Number(a.title > b.title)) || b.qty - a.qty;

// An order from document.body.innerText of its details page on `host`.
export function parseOrder(text: string, host: string): OrderPage {
  const site = siteOf(host);
  const all = text
    .split(/[\n\t]/)
    .map((l) => l.replace(ZERO_WIDTH, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const cut = all.indexOf(PAGE_END);
  const lines = cut < 0 ? all : all.slice(0, cut);
  const flat = lines.join("\n");

  const id = ORDER_NUMBER.exec(flat);
  if (!id) {
    fail('order page: no "Order # <id>"');
  }

  if (!lines.some((l) => l === SUMMARY || SHIP_TO.includes(l)) && lines.some((l) => CANCELLED.test(l))) {
    fail(`order ${id[1]} was cancelled: nothing to file`);
  }

  const shipToAt = indexAfter(lines, SHIP_TO, 0);
  const paymentAt = indexAfter(lines, [PAYMENT], shipToAt + 1);
  const shipTo = lines.slice(shipToAt + 1, paymentAt).filter((l) => l !== CHANGE_ADDRESS);
  if (!shipTo.length) {
    fail(`order page: no address between "${lines[shipToAt]}" and "${PAYMENT}"`);
  }

  const { totals, end } = readTotals(lines, indexAfter(lines, [SUMMARY], paymentAt + 1) + 1, site);
  const { items, shipments } = readShipments(lines.slice(end), site.currency);

  return { orderId: id[1]!, orderDate: orderDate(flat), shipTo, totals, items: items.sort(inFixedOrder), shipments };
}

// --- tracking ----------------------------------------------------------------------------------

const TRACKING_ID = /Tracking ID: ?([A-Z0-9]+)/;

// A box holding several orders says so ("4 orders in this package") and lists each "Order ID",
// or, once delivered, links each ("View order details", the id in the address); a box of one
// order shows neither.
const PACKAGE_COUNT = /(\d+) orders in this package/;
const PACKAGE_ORDER = /Order ID:? ([A-Z0-9]{3}-\d{7}-\d{7})/g;
const LINKED_ORDER = /[?&]orderI[Dd]=([A-Z0-9]{3}-\d{7}-\d{7})/;
export const ORDER_LINKS = `[...document.querySelectorAll("a")].filter((a) => a.innerText.trim() === "View order details").map((a) => a.href)`;

export type TrackPage = { trackingId: string | null; orders: string[] };

// From document.body.innerText of a "Track package" page and its ORDER_LINKS: the tracking id
// (null while the page shows none) and every order in the box, this one included ([] for a box of
// one order). A list that differs from the count the page states stops the run, rather than miss
// an order.
export function readTrackPage(text: string, links: string[] = []): TrackPage {
  const trackingId = TRACKING_ID.exec(text)?.[1] ?? null;
  const count = PACKAGE_COUNT.exec(text);
  if (!count) {
    return { trackingId, orders: [] };
  }

  const listed = [...text.slice(count.index).matchAll(PACKAGE_ORDER)].map((m) => m[1]!);
  const linked = links.flatMap((l) => LINKED_ORDER.exec(l)?.[1] ?? []);
  const orders = [...new Set([...listed, ...linked])];
  if (orders.length !== Number(count[1])) {
    fail(`track page: "${count[0]}", but ${orders.length} order id(s) listed`);
  }

  return { trackingId, orders };
}

// The page's Track links in page order belong to the shipments that show one, in the same order.
// A count that differs would pin an id on the wrong parcel, so it stops the run; so does a box
// whose order list leaves out the order being read.
export function withTracking(orderId: string, shipments: ParsedShipment[], pages: TrackPage[]): Shipment[] {
  const linked = shipments.filter((s) => s.hasTrackLink).length;
  if (linked !== pages.length) {
    fail(`order page: ${pages.length} "${TRACK_ACTION}" link(s) for ${linked} shipment(s) that show one`);
  }

  const stray = pages.find((p) => p.orders.length && !p.orders.includes(orderId));
  if (stray) {
    fail(`track page of ${stray.trackingId ?? "a shipment"} lists orders ${stray.orders.join(", ")}, not ${orderId}`);
  }

  let next = 0;
  return shipments.map((s) => {
    const page = s.hasTrackLink ? pages[next++] : null;

    return { status: s.status, trackingId: page?.trackingId ?? null, sharedWith: page?.orders.filter((o) => o !== orderId) ?? [] };
  });
}
