// customs.ts — Georgian customs: a parcel's value in GEL against the 300 GEL line, and the
// same-store parcels customs sums with it. Pure.

import { SpecError } from "./errors.ts";
import { CENTS, formatMoney, type Currency } from "./money.ts";
import { shopBrand } from "./shop.ts";

// The line in law (reference/customs.md), for a forwarder whose site does not state it.
export const CUSTOMS_LINE_GEL = 300;

// The customs line and the rates it is read at: 300 GEL, each currency at NBG's rate for it.
export type Line300 = { limitGel: number; rates: Partial<Record<Currency, number>> };

export function rateOf(l: Line300, currency: Currency): number {
  const rate = l.rates[currency];
  if (rate === undefined) {
    throw new SpecError(`no NBG rate for ${currency}: the forwarder's limits gave none`);
  }

  return rate;
}

// Another parcel of the same recipient, as customs sees it: `declared` in minor units, null while
// undeclared; `waiting` while it has not yet left the origin warehouse, so it may share a flight.
export type Neighbour = { id: number; shop: string; declared: number | null; currency: Currency; waiting: boolean; splitFlights: boolean };

// Customs converts at the NBG rate of the arrival day, not today's: warn this close to the line.
export const NEAR_LIMIT_MARGIN = 0.05;

// What a parcel at or over the line pays the Revenue Service: VAT on its declared value (Tax Code
// Art. 169, 18 %) and a fixed fee (20 GEL, treasury code 707017021; seen on a paid VAT bill, 16-11-2026).
export const VAT_RATE = 0.18;
export const REVENUE_FEE_GEL = 20;

// NBG publishes 4 decimals; scaling by this keeps the 300 GEL comparison in integers.
export const RATE_SCALE = 10_000;

export const gel = (minor: number, currency: Currency, l: Line300): number => (minor * rateOf(l, currency)) / CENTS;

// A parcel's value in GEL as printed beside the line, the dashboard's rule: under the line it is
// cut to the tetri, in integers, so 299.997 reads 299.99 and never the line itself; at or over it,
// rounded.
export function gelText(minor: number, currency: Currency, l: Line300): string {
  if (reachesLimit(minor, currency, l)) {
    return gel(minor, currency, l).toFixed(2);
  }

  const tetri = Math.floor((minor * Math.round(rateOf(l, currency) * RATE_SCALE)) / RATE_SCALE);
  return (tetri / CENTS).toFixed(2);
}

// ≥, in integers: 120.00 USD at 2.5 is exactly 300 GEL and counts as over (the web app refuses
// 208 only below the line).
export function reachesLimit(minor: number, currency: Currency, l: Line300): boolean {
  return sumReachesLimit([{ declared: minor, currency }], l);
}

// Amounts customs would sum, each in its own currency: their total in GEL, and whether it reaches
// the line (in integers, each amount at its own rate).
export type Amount = { declared: number; currency: Currency };
export const sumGel = (amounts: Amount[], l: Line300): number => amounts.reduce((s, a) => s + gel(a.declared, a.currency, l), 0);

export function sumReachesLimit(amounts: Amount[], l: Line300): boolean {
  return amounts.reduce((s, a) => s + a.declared * Math.round(rateOf(l, a.currency) * RATE_SCALE), 0) >= l.limitGel * CENTS * RATE_SCALE;
}

export function nearLimitWarning(declared: number, currency: Currency, l: Line300): string | null {
  const value = gel(declared, currency, l);
  if (reachesLimit(declared, currency, l) || value < l.limitGel * (1 - NEAR_LIMIT_MARGIN)) {
    return null;
  }

  return `${gelText(declared, currency, l)} GEL today is within ${NEAR_LIMIT_MARGIN * 100}% of ${l.limitGel}; customs uses the NBG rate of the arrival day`;
}

// Customs sums one recipient's parcels from the same store on the same flight (the law; the
// 290-parcel backtest confirmed only that different stores are not summed). Splitting them over
// flights keeps them apart; this names the neighbours so the declaration shown to the user does too.
export function neighbourWarnings(
  shop: string,
  declared: number,
  currency: Currency,
  splitFlights: boolean,
  l: Line300,
  all: Neighbour[],
  selfId?: number,
): string[] {
  const same = all.filter((p) => p.id !== selfId && p.waiting && shopBrand(p.shop) === shopBrand(shop));
  const warnings: string[] = [];

  const unknown = same.filter((p) => p.declared == null);
  if (unknown.length) {
    warnings.push(
      `same-store parcel(s) ${unknown.map((p) => p.id).join(", ")} have no declared value yet; the same-store total below leaves them out`,
    );
  }

  const known = same.filter((p): p is Neighbour & Amount => p.declared != null);
  const together = [{ declared, currency }, ...known];
  if (known.length && sumReachesLimit(together, l)) {
    const split = (on: boolean): string => (on ? "split flights" : "NO split flights");
    const names = known.map((p) => `${p.id} (${formatMoney(p.declared, p.currency)}, ${split(p.splitFlights)})`).join(", ");
    // One currency: the total in it, as the declaration is; several: in GEL, the one money they share.
    const total = known.every((p) => p.currency === currency)
      ? formatMoney(
          together.reduce((s, a) => s + a.declared, 0),
          currency,
        )
      : `${sumGel(together, l).toFixed(2)} GEL`;
    warnings.push(
      `with ${names} from ${shop}, the same-store total is ${total} ≥ ${l.limitGel} GEL if they share a flight; this parcel has ${split(splitFlights)}`,
    );
  }

  return warnings;
}
