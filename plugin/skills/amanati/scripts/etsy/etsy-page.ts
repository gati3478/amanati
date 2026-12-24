// etsy-page.ts — what an Etsy purchase page says, from the blocks EXTRACT hands out of it: the
// order's id and day, each item, the order summary, and the status with its carrier and code. No
// I/O, so tests/etsy-page.test.ts runs it offline. Page shape: www.etsy.com/your/purchases/<id> as
// of 23-12-2026, seven orders of one item each, read in US dollars, and of 24-12-2026, one account's
// 19 orders: two items on three, a shop's discount on two, VAT on one. Its status block also holds the
// shipping address, after a progress bar (`.receipt-subway`): EXTRACT reads that block up to the
// bar, and after it only the line under "Shipping to" ("Shipped to" once delivered), the address as
// one line, which a spec's shipTo needs (four orders, 24-12-2026); the shipping updates after it
// stay on the page. A cancelled order's purchase page redirects to Etsy's cancelled orders (one
// order, 23-12-2026), which hold none of the blocks. The order as a spec entry is etsy-order.ts's.

import { ParcelError } from "../core/errors.ts";
import { CENTS, formatMinor } from "../core/money.ts";
import { normalizeTrack } from "../core/track.ts";

export class OrderError extends ParcelError {}

function fail(msg: string): never {
  throw new OrderError(msg);
}

const ORDER_ID = /^\d{6,12}$/; // ten digits on every order seen

export function checkOrderId(id: string): string {
  if (!ORDER_ID.test(id)) {
    fail(`orderId must be Etsy's digits, the number in the purchase mail's subject, got ${id}`);
  }

  return id;
}

export const purchaseUrl = (id: string): string => `https://www.etsy.com/your/purchases/${id}`;

// The path Etsy landed on, after its redirects; each block's lines as the page shows them; `links`
// are those of the status block's first part that leave Etsy (a carrier's tracker); `shipTo` the
// line under the status block's ship-to heading, or null.
export type Blocks = {
  path: string;
  info: string[];
  items: string[][];
  summary: string[];
  status: string[];
  links: { host: string; text: string }[];
  shipTo: string | null;
};

const CANCELED_PATH = "/your/purchases/canceled";
const SHIP_TO = ["Shipping to", "Shipped to"]; // before delivery, and once delivered

// Runs in the page. The status block is read through the path to its progress bar: at each level,
// only what comes before the bar's branch. Of the rest of the block, only the line under the
// ship-to heading leaves the page, and only where the bar is there.
export const EXTRACT = `(() => {
  const lines = (el) => (el ? (el.innerText || "").split("\\n").map((l) => l.trim()).filter(Boolean) : []);
  const box = document.querySelector(".order-tracking-details");
  const bar = box && box.querySelector(".receipt-subway");
  const head = [];
  for (let at = bar ? box : null; at && at !== bar; ) {
    const kids = [...at.children];
    const next = kids.find((k) => k.contains(bar));
    head.push(...kids.slice(0, kids.indexOf(next)));
    at = next;
  }
  const links = head.flatMap((e) => [...(e.matches("a[href]") ? [e] : []), ...e.querySelectorAll("a[href]")]);
  const all = bar ? lines(box) : [];
  const heading = all.findIndex((l) => ${JSON.stringify(SHIP_TO)}.includes(l));
  const shipTo = heading < 0 ? null : (all[heading + 1] ?? null);
  return {
    path: document.location.pathname,
    info: lines(document.querySelector(".receipt-print-order-info")),
    items: [...document.querySelectorAll(".receipt-product-details")].map(lines),
    summary: lines(document.querySelector(".receipt-order-summary")),
    status: head.flatMap(lines),
    links: links.map((a) => ({ host: new URL(a.href).host, text: (a.innerText || "").trim() })).filter((l) => !/(^|\\.)etsy\\.com$/.test(l.host)),
    shipTo,
  };
})()`;

// The purchase page is showing, or the order's cancelled: a signed-out browser, or Etsy's check,
// shows neither block and is elsewhere.
export const READY = `document.location.pathname === "${CANCELED_PATH}" || (document.querySelector(".receipt-order-summary") && document.querySelector(".receipt-product-details")) ? true : null`;
export const isPurchasePage = (b: Blocks): boolean => b.summary.length > 0 && b.items.length > 0;
export const isCanceled = (b: Blocks): boolean => b.path === CANCELED_PATH;

export type Item = { title: string; priceCents: number; qty: number; options: string[] };
export type Totals = {
  items: number;
  discount: number; // a shop's discount, as an amount ≥ 0
  shipping: number;
  tax: number;
  total: number;
  other: { label: string; cents: number }[];
};
export type PurchasePage = {
  orderId: string;
  orderDate: string; // YYYY-MM-DD
  state: string | null; // as Etsy words it: "In the works", "On the way", "Delivered"
  note: string | null; // the sentence under it: when it ships or shipped, and how
  carrier: string | null; // as the note names it: "USPS", "La Poste"
  trackCode: string | null; // the carrier link's code; null for a parcel shipped untracked or not yet shipped
  shipTo: string[] | null; // the ship-to address as the page prints it, one line; null when the page shows none
  items: Item[];
  totals: Totals;
};

const MONEY = /^(-)?\$([\d,]+)\.(\d{2})$/;

// "$1,103.96" -> 110396, "-$1.40" -> -140; Etsy shows the buyer's money, and only dollars are read.
function cents(printed: string, what: string): number {
  const m = MONEY.exec(printed);
  if (!m) {
    fail(`${what}: ${JSON.stringify(printed)} is not an amount like $12.34`);
  }

  const value = Number(m[2]!.replace(/,/g, "")) * CENTS + Number(m[3]);
  return m[1] ? -value : value;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PURCHASED = /^Purchased on ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/;
const ORDER_LINE = /^Order #(\d+)$/;

function orderDate(info: string[]): string {
  const m = info.map((l) => PURCHASED.exec(l)).find(Boolean);
  const month = m ? MONTHS.indexOf(m[1]!) + 1 : 0;
  if (!m || !month) {
    fail('purchase page: no "Purchased on <Mon D, YYYY>" line');
  }

  return `${m[3]}-${String(month).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
}

const QTY = /^Qty: (\d+)$/;
const TRANSACTION = /^Transaction #/;

// An item's lines: its title, its price, then "Qty: 1; Color: Teal" and more options, up to its
// transaction number; what follows (returns, buttons) is the page's, not the item's.
function item(lines: string[], n: number): Item {
  const what = `item ${n}`;
  const [title, price, ...rest] = lines;
  const end = rest.findIndex((l) => TRANSACTION.test(l));
  const parts = rest.slice(0, end < 0 ? rest.length : end).flatMap((l) => l.split("; "));
  const qty = parts.map((p) => QTY.exec(p)).find(Boolean);
  if (!qty) {
    fail(`${what}: no "Qty:" line`);
  }

  return {
    title: title!,
    priceCents: cents(price ?? "", `${what}'s price`),
    qty: Number(qty[1]),
    options: parts.filter((p) => !QTY.test(p)),
  };
}

const ROW = {
  "item(s) total": "items",
  "shop discount": "discount",
  shipping: "shipping",
  "sales tax": "tax",
  tax: "tax",
  total: "total",
} as const;
type Field = (typeof ROW)[keyof typeof ROW];

// Rows seen on 24-12-2026: a shop's discount is followed by "Subtotal", the rows above it restated,
// and VAT names its rate and the amount it is of ("VAT 20% of $60.00").
const SUBTOTAL = "subtotal";
const VAT = /^VAT \d+% of \$[\d,]+\.\d{2}$/;

// The summary's rows: a label, then its amount; a line that is neither (the shipping method, "part
// of a purchase from multiple shops") is the page's note. A Subtotal must restate the rows above
// it and is not one; every other row must add up to Total.
function totals(summary: string[]): Totals {
  const found = new Map<Field, number>();
  const other: Totals["other"] = [];
  let above = 0;
  for (let i = 0; i < summary.length - 1; i++) {
    const label = summary[i]!;
    if (MONEY.test(label) || !MONEY.test(summary[i + 1]!)) {
      continue;
    }

    const printed = summary[++i]!;
    const value = cents(printed, label);
    if (label.toLowerCase() === SUBTOTAL) {
      if (value !== above) {
        fail(`purchase page: Subtotal is ${formatMinor(value)}, but the rows above it add up to ${formatMinor(above)}`);
      }

      continue;
    }

    above += value;
    const field = VAT.test(label) ? "tax" : ROW[label.toLowerCase() as keyof typeof ROW];
    if (field === "discount" && value > 0) {
      fail(`purchase page: ${label}: ${printed} is no discount, which the page prints as a negative amount`);
    }

    if (field) {
      found.set(field, field === "discount" ? -value : value);
    } else {
      other.push({ label, cents: value });
    }
  }

  const need = (f: Field, label: string): number => found.get(f) ?? fail(`purchase page: no "${label}" row in the order summary`);
  const t = {
    items: need("items", "Item(s) total"),
    discount: found.get("discount") ?? 0,
    shipping: found.get("shipping") ?? 0,
    tax: found.get("tax") ?? 0,
    total: need("total", "Total"),
    other,
  };
  const sum = t.items - t.discount + t.shipping + t.tax + other.reduce((s, o) => s + o.cents, 0);
  if (sum !== t.total) {
    fail(`purchase page: the summary's rows add up to ${formatMinor(sum)}, but Total is ${formatMinor(t.total)}`);
  }

  return t;
}

const STATUS_HEAD = "Order status";
const VIA = /\bvia (.+?)(?: · .*|\.)?$/;
// A carrier's code once its spaces go: letters and digits, six digits at least, so a link's words
// ("App Store") are none.
const CODE = /^(?=(?:\D*\d){6})[A-Z0-9]{8,40}$/;

export function parsePage(b: Blocks, orderId: string): PurchasePage {
  const shown = b.info.map((l) => ORDER_LINE.exec(l)?.[1]).find(Boolean);
  if (shown !== orderId) {
    fail(`asked for order ${orderId}, but the page shows ${shown ?? "no order number"}`);
  }

  const [state = null, note = null] = b.status[0] === STATUS_HEAD ? b.status.slice(1) : b.status;
  const code = b.links.map((l) => normalizeTrack(l.text)).find((c) => c !== null && CODE.test(c));

  return {
    orderId,
    orderDate: orderDate(b.info),
    state,
    note,
    carrier: (note && VIA.exec(note)?.[1]) ?? null,
    trackCode: code ?? null,
    shipTo: b.shipTo ? [b.shipTo] : null,
    items: b.items.map((lines, i) => item(lines, i + 1)),
    totals: totals(b.summary),
  };
}
