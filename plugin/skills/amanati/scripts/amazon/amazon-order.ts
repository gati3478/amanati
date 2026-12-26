// amazon-order.ts — an Amazon order page as a spec's `orders` entry: what its summary rows mean
// for a declaration, and what is left for Claude to place. Pure; amazon-pages.ts reads the page.

import { OrderError, siteOf, SITES, type Item, type OrderPage, type Totals } from "./amazon-pages.ts";
import { CENTS, formatMinor } from "../core/money.ts";
import type { SpecOrder } from "../core/order.ts";

export type { SpecOrder };

function fail(msg: string): never {
  throw new OrderError(msg);
}

// Summary rows that are an order's discount or its paid credit; Amazon prints both negative.
// "Promotion applied::" is amazon.com's own wording, double colon included (17-11-2026); the gift
// card row has not been seen live. "Your Coupon Savings:" is a clipped coupon (seen 04-12-2026).
const DISCOUNT_ROWS = /^(promotions? applied|your coupon savings):+$/i;
const CREDIT_ROWS = /^gift card amount:+$/i;

// A shipment that was called off or went back: "Return complete" and "Refund issued" were seen
// (26-12-2026), each beside a refund; "Cancelled" only for a whole order, whose page is refused.
const NOT_COMING = /^(Cancell?ed|Return|Refund)/;

// A spec order, decimals as printed, from the page: every line of the order (the caller marks
// otherParcel on lines in another box), each priced unit × quantity. Rows with no known meaning come back as
// `unresolved`, for Claude to place before filing.
export function toOrder(host: string, page: OrderPage): { order: SpecOrder; unresolved: string[] } {
  const { currency, pricesIncludeTax } = siteOf(host);
  const t = page.totals;
  if (t.refund) {
    fail(`order page: Amazon refunded ${formatMinor(t.refund)} of ${formatMinor(t.grandTotal)}: the page does not say what for`);
  }

  const gone = page.shipments.find((s) => NOT_COMING.test(s.status));
  if (gone) {
    fail(`order page: a shipment's status is ${JSON.stringify(gone.status)}, so its items may not be in the box`);
  }

  const sum = page.items.reduce((s, i) => s + i.priceCents * i.qty, 0);
  // The tax the printed prices already hold: none where they are before tax, so the items must add
  // up to the subtotal; where they include VAT, anything from none of the order's VAT to all of it.
  // A quantity read as 1 falls short of the subtotal and stops here, unless prices include VAT and
  // the missed units cost less than the VAT in all the prices: then it passes as tax (docs/DECISIONS.md § The seam, Limits).
  const inPrices = sum - t.items;
  if (!pricesIncludeTax && inPrices !== 0) {
    fail(`order page: the items, each price × quantity, add up to ${formatMinor(sum)}, but Item(s) Subtotal is ${formatMinor(t.items)}`);
  }

  if (inPrices < 0) {
    fail(
      `order page: the items, each price × quantity, add up to ${formatMinor(sum)}, below the Item(s) Subtotal of ${formatMinor(t.items)} before VAT`,
    );
  }

  if (inPrices > t.tax) {
    fail(
      `order page: the items, each price × quantity, add up to ${formatMinor(sum)}: ${formatMinor(inPrices)} above the Item(s) Subtotal, more than the order's VAT of ${formatMinor(t.tax)}`,
    );
  }

  const sumOf = (row: RegExp): number => t.other.filter((o) => row.test(o.label)).reduce((s, o) => s - o.cents, 0);
  // Where prices include VAT a promotion row does too, and is as often the free postage as a
  // discount on the items; the page does not say which. One equal to the postage with its VAT is
  // the free postage and cancels both (ruled 19-11-2026); any other is left unresolved.
  const promotion = sumOf(DISCOUNT_ROWS);
  const postage = t.shipping - t.shippingDiscount;
  const outside = t.tax - inPrices;
  const freePostage = pricesIncludeTax && postage > 0 && promotion === postage + outside;
  const discount = pricesIncludeTax ? 0 : promotion;
  const credit = sumOf(CREDIT_ROWS);
  const unresolved = unresolvedRows(t, pricesIncludeTax && !freePostage);
  const dec = (minor: number): number => minor / CENTS;

  return {
    order: {
      shop: host,
      orderId: page.orderId,
      currency,
      lines: page.items.map((i, n) => ({ line: n + 1, title: i.title, qty: i.qty, price: dec(i.priceCents * i.qty) })),
      discount: dec(discount),
      tax: dec(freePostage ? 0 : outside),
      shipping: dec(freePostage ? 0 : postage),
      credit: dec(credit),
      total: dec(t.grandTotal + credit),
      ...(pricesIncludeTax ? { pricesIncludeTax } : {}),
    },
    unresolved,
  };
}

// Summary rows that are neither discount nor credit, as "label amount", for Claude to place.
function unresolvedRows(t: Totals, promotionsToo: boolean): string[] {
  return t.other
    .filter((o) => (promotionsToo || !DISCOUNT_ROWS.test(o.label)) && !CREDIT_ROWS.test(o.label))
    .map((o) => `${o.label} ${formatMinor(o.cents)}`);
}

// A shipment's items as amazon.ts's summary prints them, each under its number in the whole order.
export const itemLines = (items: Item[], shipment: number): string[] =>
  items.flatMap((item, i) => (item.shipmentIndex === shipment ? [itemLine(item, i + 1)] : []));

// The line number, the line total, then the unit price when the item was bought more than once.
function itemLine(item: Item, line: number): string {
  const each = item.qty > 1 ? ` ×${item.qty} at ${formatMinor(item.priceCents)}` : "";
  return `  /${line}  ${formatMinor(item.priceCents * item.qty).padStart(ITEM_TOTAL_WIDTH)}  ${item.title}${each} (sold by ${item.soldBy})`;
}

const ITEM_TOTAL_WIDTH = 9;

// toOrder, or null with the reason when the page cannot become an order (items short of the
// subtotal): the read's tracking ids are worth having either way.
export function orderOrWarning(host: string, page: OrderPage): { order: SpecOrder | null; unresolved: string[]; warning: string | null } {
  try {
    return { ...toOrder(host, page), warning: null };
  } catch (e) {
    if (!(e instanceof OrderError)) {
      throw e;
    }

    return { order: null, unresolved: unresolvedRows(page.totals, SITES[host]?.pricesIncludeTax ?? false), warning: e.message };
  }
}
