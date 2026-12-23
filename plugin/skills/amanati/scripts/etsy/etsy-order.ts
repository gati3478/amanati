// etsy-order.ts — an Etsy purchase page as a spec's `orders` entry, or the reason it cannot be
// one. Pure; etsy-page.ts reads the page.

import { CENTS, formatMinor } from "../core/money.ts";
import type { SpecOrder } from "../core/order.ts";
import type { PurchasePage, Totals } from "./etsy-page.ts";

// Etsy mails about every seller's order from its own host, so the spec's shop is Etsy's.
export const ETSY_SHOP = "etsy.com";

// Rows with no known meaning (a shop's discount, a gift card: neither seen), as "label amount",
// for Claude to place before filing; the order's total leaves them in, so the spec is refused
// until each is placed.
const unresolvedRows = (t: Totals): string[] => t.other.map((o) => `${o.label} ${formatMinor(o.cents)}`);

// The order's lines as printed, each item's price its line's. Refused: a quantity above 1, since
// no page with one has been seen and its price may be the unit's or the line's; and items that do
// not add up to Item(s) total, which a quantity read wrong would also show.
function refusal(page: PurchasePage): string | null {
  const many = page.items.findIndex((i) => i.qty !== 1);
  if (many >= 0) {
    return `item ${many + 1} is bought ${page.items[many]!.qty} times, which no Etsy page read so far showed: write its line from the shipped mail, which names the quantity`;
  }

  const sum = page.items.reduce((s, i) => s + i.priceCents, 0);
  if (sum !== page.totals.items) {
    return `the items add up to ${formatMinor(sum)}, but Item(s) total is ${formatMinor(page.totals.items)}`;
  }

  return null;
}

export function orderOrWarning(page: PurchasePage): { order: SpecOrder | null; unresolved: string[]; warning: string | null } {
  const unresolved = unresolvedRows(page.totals);
  const warning = refusal(page);
  if (warning) {
    return { order: null, unresolved, warning };
  }

  const dec = (minor: number): number => minor / CENTS;
  const t = page.totals;
  return {
    order: {
      shop: ETSY_SHOP,
      orderId: page.orderId,
      currency: "USD",
      lines: page.items.map((i, n) => ({ line: n + 1, title: i.title, qty: i.qty, price: dec(i.priceCents) })),
      discount: 0,
      tax: dec(t.tax),
      shipping: dec(t.shipping),
      credit: 0,
      total: dec(t.total),
    },
    unresolved,
    warning: null,
  };
}
