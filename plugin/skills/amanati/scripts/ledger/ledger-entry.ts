// ledger-entry.ts — the ledger's own rules, the same for every forwarder: what `ledger-add` takes,
// when it must refuse, and how an entry is checked against the forwarder's view of its parcel. Pure.

import { isHandedOn, type Handoff } from "../core/carriers.ts";
import { ParcelError } from "../core/errors.ts";
import { ledgerId, type LedgerEntry, type LedgerLine } from "./ledger-format.ts";
import { formatMoney, toMinor, type Currency } from "../core/money.ts";
import { atAnotherSite, isObject, KEY, parseKey } from "../core/order.ts";
import type { ParcelView } from "../core/parcel.ts";
import { normalizeStored, sameTrack } from "../core/track.ts";

export type LedgerInput = { parcel: number; lines: LedgerLine[]; fromFiling: boolean };

function fail(msg: string): never {
  throw new ParcelError(msg);
}

// ledger-add's input: a backfill's lines (no declared values), or a filing's printed entry (all of
// them). `path` names the file in messages. `takesNone`: no line at all is an answer too, that nobody
// knows what the parcel holds, which `ledgerAddRefusal` takes for a parcel that is `closed`.
export function parseLedgerInput(raw: Record<string, unknown>, path: string, takesNone = false): LedgerInput {
  const parcel = raw.parcel;
  if (!Number.isInteger(parcel) || !Array.isArray(raw.lines) || (!raw.lines.length && !takesNone)) {
    fail(`${path}: needs {"parcel": <id>, "lines": [{"key", "title", "qty", "paid"}, …]}`);
  }

  const lines = (raw.lines as unknown[]).map((x, i): LedgerLine => {
    const l = isObject(x) ? x : {};
    if (typeof l.key !== "string" || !KEY.test(l.key)) {
      fail(`lines[${i}]: key ${JSON.stringify(l.key)} is not "shop #orderId /line"`);
    }

    if (typeof l.title !== "string" || !l.title.trim() || !Number.isInteger(l.qty) || (l.qty as number) < 1) {
      fail(`lines[${i}]: needs a title and a whole qty ≥ 1`);
    }

    if (l.categoryId !== undefined && !Number.isInteger(l.categoryId)) {
      fail(`lines[${i}]: categoryId must be a whole number`);
    }

    const declared = l.declared == null ? null : toMinor(l.declared, `lines[${i}].declared`);
    const line: LedgerLine = {
      key: l.key,
      title: l.title.trim(),
      qty: l.qty as number,
      paid: toMinor(l.paid, `lines[${i}].paid`),
      declared,
    };
    if (l.categoryId !== undefined) {
      line.categoryId = l.categoryId as number;
    }

    return line;
  });

  const twice = lines.findIndex((l, i) => lines.findIndex((x) => x.key === l.key) < i);
  if (twice >= 0) {
    fail(`lines[${twice}]: ${lines[twice]!.key} is listed twice: one order line is in a parcel once`);
  }

  const fromFiling = lines.length > 0 && lines.every((l) => l.declared !== null);
  if (!fromFiling && lines.some((l) => l.declared !== null)) {
    fail(`${path}: every line carries a declared value, or none does: a filing's entry has them all, a backfill none`);
  }

  return { parcel: parcel as number, lines, fromFiling };
}

// What a forwarder keeps of a total it is sent, in minor units, where that may not be the total.
export type Keeps = (sent: number) => number;
const WHOLE: Keeps = (sent) => sent;

// A forwarder's list shows a total as it was sent, or as that forwarder keeps it. `keeps` is
// asked of the total sent alone, never of the listed one.
const listsAs = (listed: number, sent: number, keeps: Keeps): boolean => listed === sent || listed === keeps(sent);

// Why ledger-add must not append `input` over `prior`, given the forwarder's declared total in minor
// units of `currency`; null when it may. A backfill would blank a filing's declared values, and
// `update` is what changes those. A parcel that takes no update any more (`closed`) is put right only
// here: other lines, or none where nobody knows what it holds, stand over whatever it was filed with.
// A filing's entry must add up to what the forwarder declares, as sent or as it `keeps` a total.
export function ledgerAddRefusal(
  input: LedgerInput,
  prior: LedgerEntry | undefined,
  declared: number,
  name: string,
  currency: Currency,
  keeps: Keeps = WHOLE,
  closed = false,
): string | null {
  if (!input.lines.length && !(closed && prior?.lines.length)) {
    return closed
      ? `the ledger has no order on parcel ${input.parcel}: there is none to take off it`
      : `parcel ${input.parcel} still takes an \`update\`: only a parcel past that is said to hold nothing known`;
  }

  const keys = new Set(input.lines.map((l) => l.key));
  const isCorrection = closed && !(prior?.lines.length === keys.size && prior.lines.every((l) => keys.has(l.key)));
  if (prior && !input.fromFiling && !isCorrection && prior.lines.some((l) => l.declared !== null)) {
    return prior.event === "backfill" || closed
      ? `parcel ${input.parcel}: input without declared values would blank the declared values its ledger entry of ${prior.at} recorded`
      : `parcel ${input.parcel} is in the ledger, recorded by its ${prior.event} of ${prior.at}: change it with \`update\`, which records again`;
  }

  const sum = input.lines.reduce((t, l) => t + (l.declared ?? 0), 0);
  if (input.fromFiling && !listsAs(declared, sum, keeps)) {
    return `the lines declare ${formatMoney(sum, currency)} in all, but ${name} has parcel ${input.parcel} at ${formatMoney(declared, currency)}: check the entry against the parcel there`;
  }

  return null;
}

// What no longer matches between an entry and its parcel as the forwarder lists it. A total
// listed as the forwarder `keeps` the entry's is the same total.
export function ledgerMismatches(e: LedgerEntry, v: ParcelView | undefined, name: string, keeps: Keeps = WHOLE): string[] {
  if (!v) {
    return [`parcel ${e.parcel} is no longer in the account (deleted in the web app?)`];
  }

  const out: string[] = [];
  if (v.track !== e.trackCode && ![v.track, v.alias ?? null].some((code) => sameTrack(code, e.trackCode))) {
    out.push(`parcel ${e.parcel}'s track code is ${v.track ?? "none"} on ${name}`);
  }

  if (v.declared !== null && !listsAs(v.declared, e.declared, keeps)) {
    out.push(`parcel ${e.parcel} is declared at ${formatMoney(v.declared, v.currency)} on ${name}`);
  }

  return out;
}

// A parcel declared in advance that its forwarder lists, once arrived, under another id (Camex,
// 21-11-2026): the advance id's lines on the arrived parcel `v`, as filed (its day and event, which
// an add-on may budget by), then the advance closed with none at `at`, in the order they are appended. Refused unless it is one parcel, declared alike, with lines to move.
export function arrivalEntries(
  ledger: Map<string, LedgerEntry>,
  v: ParcelView,
  advance: number,
  at: string,
  name: string,
): [LedgerEntry, LedgerEntry] {
  const from = ledger.get(ledgerId(v.forwarder, advance));
  if (!from?.lines.length) {
    fail(`${ledgerId(v.forwarder, advance)} holds no lines in the ledger: nothing to move`);
  }

  const prior = ledger.get(ledgerId(v.forwarder, v.id));
  if (prior?.lines.length) {
    fail(`${ledgerId(v.forwarder, v.id)} is in the ledger already, by its ${prior.event} of ${prior.at}`);
  }

  const track = normalizeStored(v.track);
  if (!sameTrack(from.trackCode, track)) {
    fail(`parcel ${v.id}'s track code is not ${ledgerId(v.forwarder, advance)}'s: they are two parcels`);
  }

  if (v.declared === null) {
    fail(`parcel ${v.id} is not declared at ${name}: declare it there first`);
  }

  if (v.declared !== from.declared || v.currency !== from.currency) {
    fail(
      `${name} declares parcel ${v.id} at ${formatMoney(v.declared, v.currency)}, the ledger ${ledgerId(v.forwarder, advance)} at ${formatMoney(from.declared, from.currency)}: if the declaration changed, \`update ${v.id}\` records it`,
    );
  }

  return [
    {
      at: from.at,
      forwarder: v.forwarder,
      parcel: v.id,
      event: from.event,
      trackCode: track,
      currency: v.currency,
      declared: v.declared,
      lines: from.lines,
    },
    {
      at,
      forwarder: v.forwarder,
      parcel: advance,
      event: "delete",
      trackCode: from.trackCode,
      currency: from.currency,
      declared: from.declared,
      lines: [],
    },
  ];
}

// The order a parcel's track code was last filed under, by a parcel deleted since (`filing`), and
// where the ledger has that order now: `holder`, a parcel of the same forwarder that came under
// another code and holds that order whole and nothing else, so one it was put on by mistake; null
// when no parcel has any of it. Null whole where the ledger does not settle whose the order is: a
// part of it elsewhere is an order sent in two boxes, and a holder whose code a carrier handed the old
// one on as (`handoffs`) is that order's own box. `listed` is every parcel the forwarder lists,
// delivered ones included: an order on one it no longer lists is on none.
export type FiledBefore = { filing: LedgerEntry; holder: LedgerEntry | null };
export function filedBefore(
  of: Pick<ParcelView, "forwarder" | "id" | "track">,
  listed: readonly Pick<ParcelView, "forwarder" | "id">[],
  ledger: ReadonlyMap<string, LedgerEntry>,
  ended: readonly LedgerEntry[],
  handoffs: readonly Handoff[],
): FiledBefore | null {
  const track = normalizeStored(of.track);
  const isIt = (e: LedgerEntry): boolean => e.forwarder === of.forwarder && e.parcel === of.id;
  const filing = ended.findLast((e) => e.forwarder === of.forwarder && !isIt(e) && sameTrack(e.trackCode, track));
  if (!filing) {
    return null;
  }

  const keys = new Set(filing.lines.map((l) => l.key));
  const isListed = (e: LedgerEntry): boolean => listed.some((v) => v.forwarder === e.forwarder && v.id === e.parcel);
  const holders = [...ledger.values()].filter(
    (e) => !isIt(e) && e.lines.some((l) => keys.has(l.key)) && (e.forwarder !== of.forwarder || isListed(e)),
  );
  const holder = holders[0] ?? null;
  const settled =
    holder === null ||
    (holders.length === 1 &&
      holder.forwarder === of.forwarder &&
      holder.lines.length === keys.size &&
      holder.lines.every((l) => keys.has(l.key)) &&
      !sameTrack(holder.trackCode, track) &&
      !isHandedOn(handoffs, track, holder.trackCode));
  return settled ? { filing, holder } : null;
}

// An order filed under one of a shop's sites and again under another shares no key with itself, so no
// check of keys sees it. Two orders may share a number, so it is said, and the user decides.
export function otherSiteWarnings(ledger: ReadonlyMap<string, LedgerEntry>, keys: string[], own: string | null): string[] {
  const orders = new Map(keys.flatMap((key) => [parseKey(key)].filter((k) => k !== null)).map((k) => [k.order, k]));
  const warnings = [...ledger]
    .filter(([id]) => id !== own)
    .flatMap(([id, entry]) =>
      entry.lines.flatMap((l) => {
        const held = parseKey(l.key);
        return [...orders.values()]
          .filter((k) => held && atAnotherSite(held, k))
          .map(
            (k) =>
              `${k.order} may be filed already, as ${held!.order} on ${id}: if they are one order, name its shop ${held!.host} here too; if they are two, go on`,
          );
      }),
    );
  return [...new Set(warnings)];
}
