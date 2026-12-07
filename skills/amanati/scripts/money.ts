// money.ts — amounts are integers in minor units throughout; decimals exist only at the JSON
// edges (the spec in, a forwarder's body out). Every currency here has 2 decimals.

import { SpecError } from "./errors.ts";

export type Currency = "USD" | "EUR" | "GBP";
export const CURRENCIES: readonly Currency[] = ["USD", "EUR", "GBP"];

export const CENTS = 100;

// A spec number must be a JSON number with at most 2 decimals: "87.20" and 10.004 are refused,
// not coerced, so what is filed is exactly what the user approved.
export function toMinor(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new SpecError(`${field} must be a number, got ${JSON.stringify(v)}`);
  }

  const minor = Math.round(v * CENTS);
  if (Math.abs(v * CENTS - minor) > 1e-6) {
    throw new SpecError(`${field} ${v} has more than 2 decimals`);
  }

  return minor;
}

export const formatMinor = (minor: number): string => (minor / CENTS).toFixed(2);

// How the sheet and the messages write each currency.
export const CURRENCY_SYMBOL: Record<Currency, string> = { USD: "$", EUR: "€", GBP: "£" };

export const formatMoney = (minor: number, currency: Currency): string => `${CURRENCY_SYMBOL[currency]}${formatMinor(minor)}`;

