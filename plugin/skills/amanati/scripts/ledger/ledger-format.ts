// ledger-format.ts — which orders each parcel holds: the one record of it, since forwarders store no
// order ids. Its entries, one JSON line per filing (ledger-store.ts reads and appends the file);
// the latest entry per parcel is its state, and a delete ends it. Pure.

import { DAY_MS, tbilisiDay } from "../core/calendar.ts";
import { ParcelError } from "../core/errors.ts";
import type { Currency } from "../core/money.ts";
import { isObject, parseKey } from "../core/order.ts";

export type LedgerLine = {
  key: string; // the order key, "shop #orderId /line"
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

const NOT_FILED = "not-filed";
const EVENTS: readonly LedgerEntry["event"][] = ["create", "update", "delete", "backfill"];

const isText = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// Why `e` is not a ledger entry, or null when it is. A field beyond these is left as written, so a
// later version may add one.
function entryProblem(e: Record<string, unknown>): string | null {
  const text = ["at", "forwarder", "currency"].find((k) => !isText(e[k]));
  if (text) {
    return `${text} must be text`;
  }

  if (!Number.isInteger(e.parcel)) {
    return "parcel must be a whole number";
  }

  if (!EVENTS.some((event) => event === e.event)) {
    return `event must be ${EVENTS.slice(0, -1).join(", ")} or ${EVENTS.at(-1)}`;
  }

  if (e.trackCode !== null && !isText(e.trackCode)) {
    return "trackCode must be text or null";
  }

  if (!isNumber(e.declared)) {
    return "declared must be a number";
  }

  if (!Array.isArray(e.lines)) {
    return "lines must be a list";
  }

  for (const [i, l] of e.lines.entries()) {
    const at = `lines[${i}]`;
    if (!isObject(l)) {
      return `${at} must be an object`;
    }

    const lineText = ["key", "title"].find((k) => !isText(l[k]));
    if (lineText) {
      return `${at}.${lineText} must be text`;
    }

    const lineNumber = ["qty", "paid"].find((k) => !isNumber(l[k]));
    if (lineNumber) {
      return `${at}.${lineNumber} must be a number`;
    }

    if (l.declared !== null && !isNumber(l.declared)) {
      return `${at}.declared must be a number or null`;
    }

    if (l.categoryId !== undefined && !isNumber(l.categoryId)) {
      return `${at}.categoryId must be a number`;
    }
  }

  return null;
}

// An order, a parcel or a sender that will not be filed through the ledger (another forwarder's, a
// home address abroad, a parcel from before the ledger, a shop whose mail is only digital receipts),
// so status stops raising it. `shop` is a sender's lowercased host: all of its mail and of its
// subdomains', whatever it names.
// The reason setup gives a forwarder's parcel it found already there, which it leaves out of the to-dos.
export const BEFORE_SETUP = "filed before setup";

export type Dismissal = { at: string; event: "not-filed"; reason: string } & (
  | { order: string }
  | { forwarder: string; parcel: number }
  | { shop: string }
);

// Why `e` is not a dismissal, or null when it is.
function dismissalProblem(e: Record<string, unknown>): string | null {
  const text = ["at", "reason"].find((k) => !isText(e[k]));
  if (text) {
    return `${text} must be text`;
  }

  return isText(e.order) || isText(e.shop) || (isText(e.forwarder) && Number.isInteger(e.parcel))
    ? null
    : "it must name an order, a shop, or a forwarder and its parcel";
}

type Row = { entry: LedgerEntry } | { dismissal: Dismissal };

// The ledger's lines, each read as what it is or refused by its number: a reader past here takes an
// entry's fields as typed. `path` names the file in messages.
function rows(text: string, path: string): Row[] {
  const all = text.split("\n");

  return all.flatMap((line, i): Row[] => {
    if (!line.trim()) {
      return [];
    }

    const at = `ledger ${path}: line ${i + 1}`;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      // An append ends in a line end, so a last line without one is a write that stopped midway.
      throw new ParcelError(
        i === all.length - 1
          ? `${at}, its last, is cut short: a write that did not finish — remove that line by hand, then record its filing again`
          : `${at} is not JSON — fix or remove it by hand`,
      );
    }

    if (!isObject(e)) {
      throw new ParcelError(`${at} is not a JSON object — fix or remove it by hand`);
    }

    const dismissed = e.event === NOT_FILED;
    const problem = dismissed ? dismissalProblem(e) : entryProblem(e);
    if (problem) {
      throw new ParcelError(`${at} is not a ${dismissed ? "dismissal" : "ledger entry"} (${problem}) — fix or remove it by hand`);
    }

    return [dismissed ? { dismissal: e as Dismissal } : { entry: e as LedgerEntry }];
  });
}

// Every entry a parcel was given, oldest first, by parcel, keyed "forwarder:parcel"; a delete ends a
// parcel and what came before it. The latest is what the parcel holds; an earlier one still says what
// a filing sent then.
export function entryHistory(text: string, path: string): Map<string, LedgerEntry[]> {
  const out = new Map<string, LedgerEntry[]>();
  for (const row of rows(text, path)) {
    if (!("entry" in row)) {
      continue;
    }

    const key = id(row.entry);
    const before = out.get(key);
    if (row.entry.event === "delete") {
      out.delete(key);
    } else if (before) {
      before.push(row.entry);
    } else {
      out.set(key, [row.entry]);
    }
  }

  return out;
}

// The latest entry per parcel, keyed as entryHistory; a parcel whose latest entry is a delete is gone.
export const latestEntries = (text: string, path: string): Map<string, LedgerEntry> =>
  new Map([...entryHistory(text, path)].map(([key, entries]) => [key, entries.at(-1)!]));

// The last filing of each parcel a delete ended, in the order they were deleted: the track code and
// order lines it was filed with, which entryHistory drops. A box may still arrive under that code.
export function endedFilings(text: string, path: string): LedgerEntry[] {
  const last = new Map<string, LedgerEntry>();
  const out: LedgerEntry[] = [];
  for (const row of rows(text, path)) {
    if (!("entry" in row)) {
      continue;
    }

    const key = id(row.entry);
    if (row.entry.event !== "delete") {
      last.set(key, row.entry);
      continue;
    }

    const filing = last.get(key);
    last.delete(key);
    if (filing?.trackCode && filing.lines.length) {
      out.push(filing);
    }
  }

  return out;
}

// The day in Tbilisi each parcel was first recorded, keyed as latestEntries. An update since does not
// move it, nor does a new id: `arrivalEntries` copies the old one's `at` to the millisecond, so an
// entry at a time already met is the same parcel's. A delete ends it, and so does a dismissal. An
// `at` that is no date, written by hand, gives none.
export function recordedDays(text: string, path: string): Map<string, string> {
  const out = new Map<string, string>();
  const byTime = new Map<string, string>();
  for (const row of rows(text, path)) {
    const of = "entry" in row ? row.entry : row.dismissal;
    if (!("parcel" in of)) {
      continue;
    }

    if (of.event === "delete" || of.event === NOT_FILED) {
      out.delete(id(of));
      continue;
    }

    const time = `${of.forwarder} ${of.at}`;
    const day = out.get(id(of)) ?? byTime.get(time) ?? (Number.isFinite(Date.parse(of.at)) ? tbilisiDay(of.at) : null);
    if (day) {
      out.set(id(of), day);
      byTime.set(time, day);
    }
  }

  return out;
}

export function dismissals(text: string, path: string): Dismissal[] {
  return rows(text, path).flatMap((row) => ("dismissal" in row ? [row.dismissal] : []));
}

// The order ids of parcels recorded no more than `windowDays` before `since`, once each: what a
// later shipping mail names in its body whatever its subject. A key that is no order key, or an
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
