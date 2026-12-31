// ledger-entry.ts: the ledger's own rules, forwarder-neutral and pure — ledger-add's input, its
// refusals, and the check of an entry against the forwarder's view of its parcel.

import { describe, expect, test } from "bun:test";
import {
  arrivalEntries,
  ledgerAddRefusal,
  ledgerMismatches,
  otherSiteWarnings,
  parseLedgerInput,
} from "../plugin/skills/amanati/scripts/ledger/ledger-entry.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";

const view = (over: Partial<ParcelView> = {}): ParcelView => ({
  forwarder: "boxette",
  id: 7,
  track: "1Z9",
  shop: "a.com",
  stage: "expected",
  declared: 2000,
  currency: "USD",
  freightPaid: null,
  heldAtCustoms: false,
  notDeclared: false,
  splitFlights: true,
  readyForPickup: false,
  since: null,
  ...over,
});
const entry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  at: "2026-11-17T10:00:00Z",
  forwarder: "boxette",
  parcel: 7,
  event: "create",
  trackCode: "1Z9",
  currency: "USD",
  declared: 2000,
  lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared: 2000 }],
  ...over,
});

describe("parseLedgerInput", () => {
  test("lines in cents, titles trimmed, categories kept", () => {
    expect(
      parseLedgerInput(
        { parcel: 7, lines: [{ key: "a.com #1 /1", title: " x ", qty: 1, paid: 20, declared: 20, categoryId: 3 }] },
        "e.json",
      ),
    ).toEqual({
      parcel: 7,
      lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared: 2000, categoryId: 3 }],
      fromFiling: true,
    });
  });

  test("each malformed input is refused with the CLI's words", () => {
    expect(() => parseLedgerInput({ parcel: "7", lines: [] }, "e.json")).toThrow('e.json: needs {"parcel": <id>');
    expect(() => parseLedgerInput({ parcel: 7, lines: [] }, "e.json")).toThrow('e.json: needs {"parcel": <id>');
    expect(parseLedgerInput({ parcel: 7, lines: [] }, "e.json", true)).toEqual({ parcel: 7, lines: [], fromFiling: false });
    expect(() => parseLedgerInput({ parcel: 7, lines: [{ key: "a.com 1", title: "x", qty: 1, paid: 1 }] }, "e.json")).toThrow(
      'key "a.com 1" is not "shop #orderId /line"',
    );
    const line = { key: "a.com #1 /1", title: "x", qty: 1, paid: 1 };
    expect(() => parseLedgerInput({ parcel: 7, lines: [line, { ...line, key: "a.com #1 /2" }, line] }, "e.json")).toThrow(
      "lines[2]: a.com #1 /1 is listed twice: one order line is in a parcel once",
    );
    expect(() => parseLedgerInput({ parcel: 7, lines: [{ key: "a.com #1 /1", title: "", qty: 1, paid: 1 }] }, "e.json")).toThrow(
      "needs a title and a whole qty ≥ 1",
    );
    expect(() =>
      parseLedgerInput(
        {
          parcel: 7,
          lines: [
            { key: "a.com #1 /1", title: "x", qty: 1, paid: 1, declared: 1 },
            { key: "a.com #1 /2", title: "y", qty: 1, paid: 1 },
          ],
        },
        "e.json",
      ),
    ).toThrow("every line carries a declared value, or none does");
  });
});

const dropsOddCent = (sent: number): number => sent - (sent % 2);

describe("ledgerAddRefusal", () => {
  const input = (declared: number | null) => ({
    parcel: 7,
    lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared }],
    fromFiling: declared !== null,
  });

  test("a backfill over a filing's entry, or over a pasted one with declared values, is refused", () => {
    expect(ledgerAddRefusal(input(null), entry(), 2000, "Boxette", "USD")).toContain("recorded by its create");
    expect(ledgerAddRefusal(input(null), entry({ event: "backfill" }), 2000, "Boxette", "USD")).toContain(
      "would blank the declared values",
    );
  });

  test("another order over a filing's entry, or none, is taken only for a parcel that takes no update", () => {
    const other = { ...input(null), lines: [{ ...input(null).lines[0]!, key: "a.com #2 /1" }] };
    const none = { ...input(null), lines: [] };
    const of = (given: typeof other, closed: boolean, prior: LedgerEntry | undefined = entry()) =>
      ledgerAddRefusal(given, prior, 2000, "Boxette", "USD", undefined, closed);
    expect([of(other, true), of(none, true)]).toEqual([null, null]);
    expect(of(other, false)).toContain("change it with `update`");
    expect(of(none, false)).toContain("parcel 7 still takes an `update`");
    expect(of(input(null), true)).toContain("would blank the declared values");
    expect(of({ ...other, lines: [...input(null).lines, ...other.lines] }, true)).toBeNull();
    // One line of two is another answer too; nothing on record leaves nothing to take off.
    expect(of(input(null), true, entry({ lines: [...entry().lines, { ...entry().lines[0]!, key: "a.com #1 /2" }] }))).toBeNull();
    expect(of(none, true, entry({ event: "delete", lines: [] }))).toContain("no order on parcel 7");
    expect(ledgerAddRefusal(none, undefined, 2000, "Boxette", "USD", undefined, true)).toContain("no order on parcel 7");
  });

  test("declared values must add up to the forwarder's total", () => {
    expect(ledgerAddRefusal(input(1900), undefined, 2000, "Boxette", "USD")).toContain("$19.00 in all, but Boxette has parcel 7 at $20.00");
    expect(ledgerAddRefusal(input(2000), undefined, 2000, "Boxette", "USD")).toBeNull();
  });

  // A forwarder that keeps less of a total than it was sent (Boxette, of some, by a cent): its
  // rule, here "the last cent of an odd total is dropped", says what its list may show instead.
  test("a filing's lines add up to the forwarder's total as sent, or as that forwarder keeps it", () => {
    expect(ledgerAddRefusal(input(3691), undefined, 3690, "Boxette", "USD", dropsOddCent)).toBeNull();
    expect(ledgerAddRefusal(input(3691), undefined, 3691, "Boxette", "USD", dropsOddCent)).toBeNull();
    expect(ledgerAddRefusal(input(3691), undefined, 3689, "Boxette", "USD", dropsOddCent)).toContain(
      "$36.91 in all, but Boxette has parcel 7 at $36.89",
    );
    expect(ledgerAddRefusal(input(3690), undefined, 3691, "Boxette", "USD", dropsOddCent)).toContain(
      "$36.90 in all, but Boxette has parcel 7 at $36.91",
    );
    expect(ledgerAddRefusal(input(3691), undefined, 3690, "Camex", "EUR")).toContain("€36.91 in all, but Camex has parcel 7 at €36.90");
  });
});

describe("ledgerMismatches", () => {
  test("a parcel gone, a track code changed, a declared total changed", () => {
    expect(ledgerMismatches(entry(), undefined, "Boxette")).toEqual(["parcel 7 is no longer in the account (deleted in the web app?)"]);
    expect(ledgerMismatches(entry(), view({ track: "1Z8" }), "Boxette")).toEqual(["parcel 7's track code is 1Z8 on Boxette"]);
    // Either of a parcel's two codes is its own; an entry without one does not match a parcel without a second.
    expect(ledgerMismatches(entry(), view({ track: "1Z8", alias: "1Z9" }), "Boxette")).toEqual([]);
    expect(ledgerMismatches(entry({ trackCode: null }), view({ track: "1Z8" }), "Boxette")).toHaveLength(1);
    expect(ledgerMismatches(entry(), view({ declared: 2100 }), "Boxette")).toEqual(["parcel 7 is declared at $21.00 on Boxette"]);
    expect(ledgerMismatches(entry(), view(), "Boxette")).toEqual([]);
  });

  test("a total the forwarder keeps a cent short of what it was sent is no mismatch; any other difference is", () => {
    const sent = entry({ declared: 3691 });
    expect(ledgerMismatches(sent, view({ declared: 3690 }), "Boxette", dropsOddCent)).toEqual([]);
    expect(ledgerMismatches(sent, view({ declared: 3691 }), "Boxette", dropsOddCent)).toEqual([]);
    expect(ledgerMismatches(sent, view({ declared: 3689 }), "Boxette", dropsOddCent)).toEqual([
      "parcel 7 is declared at $36.89 on Boxette",
    ]);
    expect(ledgerMismatches(sent, view({ declared: 3692 }), "Boxette", dropsOddCent)).toEqual([
      "parcel 7 is declared at $36.92 on Boxette",
    ]);
    // The rule is the forwarder's: where none is given, a cent is a mismatch.
    expect(ledgerMismatches(sent, view({ declared: 3690 }), "Camex")).toEqual(["parcel 7 is declared at $36.90 on Camex"]);
    // Asked of the entry's figure alone: the list at $36.90 does not excuse an entry of $36.89.
    expect(ledgerMismatches(entry({ declared: 3689 }), view({ declared: 3690 }), "Boxette", dropsOddCent)).toEqual([
      "parcel 7 is declared at $36.90 on Boxette",
    ]);
  });
});

test("a first filing's entry at another forwarder is checked in its own currency", () => {
  const input = { parcel: 7, lines: [{ key: "a.de #1 /1", title: "x", qty: 1, paid: 1900, declared: 1900 }], fromFiling: true };
  expect(ledgerAddRefusal(input, undefined, 2000, "Camex", "EUR")).toContain("€19.00 in all, but Camex has parcel 7 at €20.00");
});

// Camex lists a parcel declared before it arrived under one id, and the arrived parcel under another
// (583322 → 2339899 on 21-11-2026), the declaration carried over.
describe("arrivalEntries", () => {
  const AT = "2026-11-30T10:00:00Z";
  const advance = entry({
    forwarder: "camex",
    parcel: 500,
    trackCode: "GN000000001GB",
    currency: "GBP",
    declared: 4499,
    lines: [{ key: "s.co.uk #1 /1", title: "Book", qty: 1, paid: 4499, declared: 4499, categoryId: 8 }],
  });
  const arrived = view({ forwarder: "camex", id: 20000001, track: "gn 000000001 gb", stage: "warehouse", declared: 4499, currency: "GBP" });
  const ledger = (...es: LedgerEntry[]) => new Map(es.map((e) => [`${e.forwarder}:${e.parcel}`, e]));

  // The moved lines keep the advance's day and event: an add-on may budget by the day a line was filed.
  test("the lines move to the arrived parcel as they were filed, then the advance is closed with none", () => {
    expect(arrivalEntries(ledger(advance), arrived, 500, AT, "Camex")).toEqual([
      {
        at: advance.at,
        forwarder: "camex",
        parcel: 20000001,
        event: "create",
        trackCode: "GN000000001GB",
        currency: "GBP",
        declared: 4499,
        lines: advance.lines,
      },
      { at: AT, forwarder: "camex", parcel: 500, event: "delete", trackCode: "GN000000001GB", currency: "GBP", declared: 4499, lines: [] },
    ]);
  });

  test("refused unless it is the same parcel, declared alike, with lines to move and none yet on the arrived id", () => {
    const refusal =
      (l: Map<string, LedgerEntry>, v: ParcelView, from = 500) =>
      () =>
        arrivalEntries(l, v, from, AT, "Camex");
    expect(refusal(ledger(advance), arrived, 501)).toThrow("camex:501 holds no lines in the ledger: nothing to move");
    expect(refusal(ledger({ ...advance, event: "delete", lines: [] }), arrived)).toThrow(
      "camex:500 holds no lines in the ledger: nothing to move",
    );
    expect(refusal(ledger(advance, entry({ forwarder: "camex", parcel: 20000001 })), arrived)).toThrow(
      "camex:20000001 is in the ledger already, by its create of 2026-11-17T10:00:00Z",
    );
    expect(refusal(ledger(advance), { ...arrived, track: "GN000000002GB" })).toThrow(
      "parcel 20000001's track code is not camex:500's: they are two parcels",
    );
    expect(refusal(ledger(advance), { ...arrived, track: null })).toThrow(
      "parcel 20000001's track code is not camex:500's: they are two parcels",
    );
    expect(refusal(ledger(advance), { ...arrived, declared: 4999 })).toThrow(
      "Camex declares parcel 20000001 at £49.99, the ledger camex:500 at £44.99: if the declaration changed, `update 20000001` records it",
    );
    expect(refusal(ledger(advance), { ...arrived, currency: "EUR" })).toThrow(
      "Camex declares parcel 20000001 at €44.99, the ledger camex:500 at £44.99",
    );
    expect(refusal(ledger(advance), { ...arrived, declared: null })).toThrow(
      "parcel 20000001 is not declared at Camex: declare it there first",
    );
  });

  test("a closed entry on the arrived id is no obstacle: a delete holds no lines", () => {
    const closed = entry({ forwarder: "camex", parcel: 20000001, event: "delete", lines: [] });
    expect(arrivalEntries(ledger(advance, closed), arrived, 500, AT, "Camex")[0].parcel).toBe(20000001);
  });
});

describe("otherSiteWarnings", () => {
  const line = (key: string) => ({ key, title: "x", qty: 1, paid: 1000, declared: 1000 });
  const ledger = new Map([
    ["boxette:7", entry({ lines: [line("shop.com #1 /1"), line("shop.com #1 /2")] })],
    ["camex:8", entry({ forwarder: "camex", parcel: 8, lines: [line("shop.com #1 /3"), line("no key")] })],
    ["camex:9", entry({ forwarder: "camex", parcel: 9, lines: [line("other.com #1 /1"), line("shop.com #2 /1")] })],
  ]);

  test("one for each parcel that holds the number under another site, however many lines it has there or here", () => {
    const said = (id: string): string =>
      `shop.eu #1 may be filed already, as shop.com #1 on ${id}: if they are one order, name its shop shop.com here too; if they are two, go on`;
    expect(otherSiteWarnings(ledger, ["shop.eu #1 /1", "shop.eu #1 /2"], null)).toEqual([said("boxette:7"), said("camex:8")]);
    expect(otherSiteWarnings(ledger, ["shop.eu #1 /1"], "boxette:7")).toEqual([said("camex:8")]);
  });

  test("none for an order the ledger has under this very site, or for a key that is not one", () => {
    expect(otherSiteWarnings(ledger, ["shop.com #1 /4"], null)).toEqual([]);
    expect(otherSiteWarnings(ledger, ["no key"], null)).toEqual([]);
  });
});
