// invoice.ts — from the orders of a spec, as printed, to the declared lines: discounts, tax and
// credits allocated in whole minor units. Pure; the declaring currency is the forwarder's.

import { SpecError } from "./errors.ts";
import { formatMinor, type Currency } from "./money.ts";
import { lineKey, type Order, type Spec } from "./order.ts";

// One line's way from the invoice to the declaration, in minor units.
export type Line = {
  index: number;
  at: string; // where the spec holds it, "orders[0].lines[1]", for messages
  key: string; // the order key, "shop #orderId /line"
  title: string;
  qty: number;
  categoryId: number | null; // the forwarder's own; its rules require it or not
  description: string | null;
  printed: number;
  discount: number;
  paid: number; // printed − discount: what the line cost before tax
  tax: number;
  shipping: number; // its share of the postage, when the profile declares postage
  credit: number;
  declared: number;
  otherParcel: boolean;
};

export type Declaration = {
  trackCode: string | null;
  shop: string;
  shipTo: string[] | null; // the order's ship-to lines as printed; the address gate reads them
  lines: Line[]; // every line of every order; otherParcel ones are not declared here
  declaredCents: number; // this parcel's lines only
};

// The profile's [declare]: whether postage (with its tax) and what a gift card, store credit or
// points paid count in the declared value. The law counts both; a user may rule otherwise.
export type DeclarePolicy = { shipping: boolean; giftCards: boolean };

function fail(msg: string): never {
  throw new SpecError(msg);
}

// Splits totalCents over the weights in proportion, in whole cents that add up exactly: each share
// is floored and the leftover cents go to the largest remainders, earlier lines winning ties.
// allocate(1000, [1999, 1999, 999]) -> [400, 400, 200]
export function allocate(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!Number.isInteger(totalCents) || totalCents < 0 || sum <= 0 || weights.some((w) => !Number.isInteger(w) || w < 0)) {
    fail(`allocate: needs whole cents ≥ 0 and positive weights, got ${totalCents} over ${JSON.stringify(weights)}`);
  }

  const shares = weights.map((w) => Math.floor((totalCents * w) / sum));
  const order = weights.map((w, i) => ({ i, rem: (totalCents * w) % sum })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  let left = totalCents - shares.reduce((s, x) => s + x, 0);
  for (const { i } of order) {
    if (left-- <= 0) {
      break;
    }

    shares[i]!++;
  }

  return shares;
}

// Integer a × b ÷ c, rounded half up.
const mulDiv = (a: number, b: number, c: number): number => Math.floor((2 * a * b + c) / (2 * c));

// From the invoice as printed to the declared lines:
//   printed − order discount (in proportion to price) = paid
//   + the items' share of sales tax (all of it, or items ÷ (items + shipping) when shipping was taxed;
//     none where the printed prices hold their tax already: the tax row is then the shipping's)
//   + with postage declared: the postage, and all of the tax, in proportion to paid
//   − unless gift cards are declared: gift card / store credit / points (in proportion) = declared
// One order across several parcels: the order-level amounts spread over every line, and only the
// lines without otherParcel are declared here. Several orders in one box: each order's amounts
// stay on its own lines. `currency` is the one the forwarder declares in; an order in another is
// refused, since no ruling converts it.
export function declare(spec: Spec, currency: Currency, policy: DeclarePolicy): Declaration {
  const lines = spec.orders.flatMap((order, i) => orderLines(order, `orders[${i}]`, currency, policy)).map((l, index) => ({ ...l, index }));

  const here = lines.filter((l) => !l.otherParcel);
  if (!here.length) {
    fail("every line is marked otherParcel: nothing in this parcel");
  }

  return {
    trackCode: spec.trackCode,
    shop: spec.shop,
    shipTo: spec.shipTo,
    lines,
    declaredCents: here.reduce((s, l) => s + l.declared, 0),
  };
}

// One order's lines, its amounts spread over its own lines only; `at` names it in messages.
function orderLines(order: Order, at: string, currency: Currency, policy: DeclarePolicy): Line[] {
  if (order.currency !== currency) {
    fail(
      `${at}: the invoice is in ${order.currency}, but this forwarder declares in ${currency} and Amanati converts no invoice: it needs the amounts in ${currency}`,
    );
  }

  order.lines.forEach((l, i) => {
    if (l.otherParcel !== undefined && typeof l.otherParcel !== "boolean") {
      fail(`${at}.lines[${i}]: otherParcel must be true or false`);
    }

    if (l.categoryId !== undefined && !Number.isInteger(l.categoryId)) {
      fail(`${at}.lines[${i}]: categoryId must be a whole number, got ${JSON.stringify(l.categoryId)}`);
    }

    if (l.price < 0) {
      fail(`${at}.lines[${i}]: price ${formatMinor(l.price)} is below 0 as printed; a refund or a credit goes in \`credit\``);
    }
  });

  const printed = order.lines.map((l) => l.price);
  const items = printed.reduce((s, c) => s + c, 0);
  const { discount, tax, shipping, credit } = order;
  if (discount >= items) {
    fail(`${at}: discount ${formatMinor(discount)} leaves nothing of the items' ${formatMinor(items)}`);
  }

  const discountShares = allocate(discount, printed);
  const net = printed.map((c, i) => c - discountShares[i]!);
  const netSum = items - discount;
  const declaredTax = policy.shipping
    ? tax
    : order.pricesIncludeTax
      ? 0
      : order.shippingTaxed
        ? mulDiv(tax, netSum, netSum + shipping)
        : tax;
  const taxShares = declaredTax ? allocate(declaredTax, net) : net.map(() => 0);
  const postage = policy.shipping ? shipping : 0;
  const shippingShares = postage ? allocate(postage, net) : net.map(() => 0);
  const gross = net.map((c, i) => c + taxShares[i]! + shippingShares[i]!);
  const grossSum = netSum + declaredTax + postage;
  const offCredit = policy.giftCards ? 0 : credit;
  if (offCredit >= grossSum) {
    fail(
      `${at}: credit ${formatMinor(credit)} covers all of the items'${postage ? " and postage's" : ""} ${formatMinor(grossSum)}: nothing left to declare`,
    );
  }

  const creditShares = offCredit ? allocate(offCredit, gross) : gross.map(() => 0);
  const lines: Line[] = order.lines.map((l, i) => ({
    index: i,
    at: `${at}.lines[${i}]`,
    key: lineKey(order, l),
    title: l.title,
    qty: l.qty,
    categoryId: Number.isInteger(l.categoryId) ? (l.categoryId as number) : null,
    description: typeof l.description === "string" ? l.description.trim() : null,
    printed: printed[i]!,
    discount: discountShares[i]!,
    paid: net[i]!,
    tax: taxShares[i]!,
    shipping: shippingShares[i]!,
    credit: creditShares[i]!,
    declared: gross[i]! - creditShares[i]!,
    otherParcel: l.otherParcel === true,
  }));

  return lines;
}
