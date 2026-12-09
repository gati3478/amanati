// ledger-format.ts — which orders each parcel holds: the one record of it, since forwarders store no
// order ids. Its entries, one JSON line per filing (ledger-store.ts reads and appends the file);
// the latest entry per parcel is its state, and a delete ends it. Pure.

import { DAY_MS } from "./calendar.ts";
import { ParcelError } from "./errors.ts";
import type { Currency } from "./money.ts";
import { isObject, parseKey } from "./order.ts";

export type LedgerLine = {
  key: string; // the sheet's order key, "shop #orderId /line"
  title: string;
  qty: number;
  paid: number; // minor units: the printed line less its share of order discounts
  declared: number | null; // minor units; null on a backfilled line
  categoryId?: number; // the forwarder's category; absent on a backfilled line or one filed before 17-11-2026
};

export type LedgerEntry = {
  at: string; // ISO time of the filing
  forwarder: string;
  parcel: number;
  event: "create" | "update" | "delete" | "backfill";
  trackCode: string | null;
  currency: Currency;
  declared: number; // the parcel's declared total, minor units
  lines: LedgerLine[];
};

// What a filing plan knows before the forwarder answers.
export type LedgerDraft = Omit<LedgerEntry, "at" | "parcel" | "event">;

// A parcel's id across forwarders, as the ledger keys it: "boxette:1000000".
export const ledgerId = (forwarder: string, parcel: number): string => `${forwarder}:${parcel}`;
const id = (e: Pick<LedgerEntry, "forwarder" | "parcel">): string => ledgerId(e.forwarder, e.parcel);

// The latest entry per parcel of the ledger's text, keyed "forwarder:parcel"; a parcel whose
// latest entry is a delete is gone. `path` names the file in messages.
// The ledger's lines, parsed; `path` names the file in messages.
function lines(text: string, path: string): Record<string, unknown>[] {
  return text.split("\n").flatMap((line, i) => {
    if (!line.trim()) {
      return [];
    }

    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      throw new ParcelError(`ledger ${path}: line ${i + 1} is not JSON — fix or remove it by hand`);
    }

    if (!isObject(e)) {
      throw new ParcelError(`ledger ${path}: line ${i + 1} is not a JSON object — fix or remove it by hand`);
    }

    return [e];
  });
}

const NOT_FILED = "not-filed";

export function latestEntries(text: string, path: string): Map<string, LedgerEntry> {
  const out = new Map<string, LedgerEntry>();
  for (const e of lines(text, path).filter((x) => x.event !== NOT_FILED) as LedgerEntry[]) {
    if (e.event === "delete") {
      out.delete(id(e));
    } else {
      out.set(id(e), e);
    }
  }

  return out;
}

// An order, a parcel or a sender that will not be filed through the ledger (another forwarder's, a
// home address abroad, a parcel from before the ledger, a shop whose mail is only digital receipts),
// so status stops raising it. `shop` is a sender's lowercased host: all of its mail and of its
// subdomains', whatever it names.
export type Dismissal = { at: string; event: "not-filed"; reason: string } & (
  | { order: string }
  | { forwarder: string; parcel: number }
  | { shop: string }
);

export function dismissals(text: string, path: string): Dismissal[] {
  return lines(text, path).filter((x) => x.event === NOT_FILED) as Dismissal[];
}

// The order ids of parcels recorded no more than `windowDays` before `since`, once each: what a
// later shipping mail names in its body whatever its subject. A key the sheet would refuse, or an
// entry or line edited by hand out of shape, is skipped: the mail search must not stop on it.
export function recentOrderIds(ledger: Map<string, LedgerEntry>, since: string, windowDays: number): string[] {
  const from = Date.parse(since) - windowDays * DAY_MS;
  const ids = new Set<string>();

  for (const e of ledger.values()) {
    if (Date.parse(e.at) < from) {
      continue;
    }

    for (const l of Array.isArray(e.lines) ? e.lines : []) {
      const id = typeof l?.key === "string" ? parseKey(l.key)?.orderId : undefined;
      if (id) {
        ids.add(id);
      }
    }
  }

  return [...ids];
}
